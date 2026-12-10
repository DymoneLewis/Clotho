from __future__ import annotations

import os
import re
import secrets
import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict, Optional, Tuple
from urllib.parse import unquote, urlparse

from backend.services.runtime_logger import runtime_log_manager

sec_logger = runtime_log_manager.get_logger("clotho.security")

# Suspicious scanner / traversal probes commonly sent by bots against public servers
_BLOCKED_PATH_PATTERNS = (
    re.compile(r"(?:\.\.|%2e%2e|%252e)", re.IGNORECASE),
    re.compile(r"(?:/\.env|/\.git|/\.ssh|/\.htaccess|/wp-admin|/wp-login|/phpinfo|/cgi-bin|/actuator)", re.IGNORECASE),
    re.compile(r"(?:\x00|%00)"),
)

# SQLi / XSS probe heuristics strictly for query string path-probe defense (never blocks normal JSON task notes)
_SUSPICIOUS_QUERY_RE = re.compile(
    r"(?:<\s*script\b|javascript:|vbscript:|onerror\s*=|onload\s*=|\bunion\s+select\b|\bdrop\s+table\b)",
    re.IGNORECASE,
)


def extract_client_ip(headers: Dict[str, str], direct_host: str = "") -> str:
    xff = (headers.get("x-forwarded-for") or "").strip()
    if xff:
        return xff.split(",")[0].strip()[:64]
    xri = (headers.get("x-real-ip") or "").strip()
    if xri:
        return xri[:64]
    return (direct_host or "unknown")[:64]


def is_suspicious_request_path(path: str, query: str = "") -> Optional[str]:
    decoded_path = unquote(path or "")
    for candidate in (path or "", decoded_path):
        for pat in _BLOCKED_PATH_PATTERNS:
            if pat.search(candidate):
                return "blocked_path_probe"
    if query:
        decoded_q = unquote(query)
        if _SUSPICIOUS_QUERY_RE.search(query) or _SUSPICIOUS_QUERY_RE.search(decoded_q):
            return "blocked_query_injection"
    return None


def verify_same_origin(origin: str, referer: str, host: str) -> bool:
    """Validate Origin / Referer against Host header for cookie-authenticated mutations."""
    if not host:
        return True
    target_host = host.split(":")[0].lower().strip()
    for candidate in (origin, referer):
        if not candidate:
            continue
        try:
            parsed = urlparse(candidate)
            cand_host = (parsed.hostname or "").lower().strip()
            if not cand_host:
                continue
            if cand_host == target_host:
                return True
            if cand_host in ("localhost", "127.0.0.1") and target_host in ("localhost", "127.0.0.1"):
                return True
            return False
        except Exception:
            return False
    return True


def build_security_headers(is_https: bool = False) -> Dict[str, str]:
    headers = {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-XSS-Protection": "1; mode=block",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Content-Security-Policy": (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob: https:; "
            "connect-src 'self' https:; "
            "font-src 'self' data:; "
            "worker-src 'self'; "
            "manifest-src 'self'; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "frame-ancestors 'none'"
        ),
    }
    if is_https:
        headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return headers


class SecurityGuard:
    """In-memory sliding-window rate limiter + brute-force login lockout guard."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._login_failures: Dict[str, Deque[float]] = defaultdict(deque)
        self._lockouts: Dict[str, float] = {}
        self.general_limit_per_min = int(os.getenv("CLOTHO_RATE_LIMIT_PER_MIN", "240"))
        self.auth_limit_per_min = int(os.getenv("CLOTHO_AUTH_RATE_LIMIT_PER_MIN", "20"))
        self.max_login_failures = int(os.getenv("CLOTHO_MAX_LOGIN_FAILURES", "8"))
        self.lockout_seconds = int(os.getenv("CLOTHO_LOCKOUT_SECONDS", "300"))
        self.max_body_bytes = int(os.getenv("CLOTHO_MAX_BODY_BYTES", str(2 * 1024 * 1024)))
        self.enabled_in_tests = False

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self._login_failures.clear()
            self._lockouts.clear()

    def _is_active(self) -> bool:
        if os.environ.get("PYTEST_CURRENT_TEST") and not self.enabled_in_tests:
            return False
        return True

    def check_rate_limit(self, key: str, *, is_auth: bool = False) -> Tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        if not self._is_active():
            return True, 0
        now = time.monotonic()
        limit = self.auth_limit_per_min if is_auth else self.general_limit_per_min
        bucket_key = f"{'auth' if is_auth else 'api'}:{key}"
        window = 60.0
        with self._lock:
            q = self._hits[bucket_key]
            cutoff = now - window
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, int(window - (now - q[0])) + 1)
                return False, retry_after
            q.append(now)
        return True, 0

    def check_login_lockout(self, ip: str, username: str = "") -> Tuple[bool, int]:
        """Return (allowed, remaining_lockout_seconds)."""
        if not self._is_active():
            return True, 0
        now = time.monotonic()
        keys = [f"ip:{ip}"]
        if username:
            keys.append(f"user:{username.lower().strip()}")
        with self._lock:
            for k in keys:
                until = self._lockouts.get(k, 0.0)
                if until > now:
                    return False, max(1, int(until - now))
                elif k in self._lockouts:
                    del self._lockouts[k]
        return True, 0

    def record_login_failure(self, ip: str, username: str = "") -> int:
        """Record a failed login attempt; returns current failure count in window."""
        if not self._is_active():
            return 0
        now = time.monotonic()
        window = 600.0
        keys = [f"ip:{ip}"]
        if username:
            keys.append(f"user:{username.lower().strip()}")
        max_cnt = 0
        with self._lock:
            for k in keys:
                q = self._login_failures[k]
                cutoff = now - window
                while q and q[0] < cutoff:
                    q.popleft()
                q.append(now)
                cnt = len(q)
                max_cnt = max(max_cnt, cnt)
                if cnt >= self.max_login_failures:
                    self._lockouts[k] = now + self.lockout_seconds
                    sec_logger.warning("Brute-force lockout triggered for %s (%d failures)", k, cnt)
        return max_cnt

    def clear_login_failures(self, ip: str, username: str = "") -> None:
        with self._lock:
            self._login_failures.pop(f"ip:{ip}", None)
            self._lockouts.pop(f"ip:{ip}", None)
            if username:
                u = f"user:{username.lower().strip()}"
                self._login_failures.pop(u, None)
                self._lockouts.pop(u, None)

    @staticmethod
    def generate_csrf_token() -> str:
        return secrets.token_urlsafe(24)

    def get_runtime_stats(self) -> Dict[str, int]:
        now = time.monotonic()
        with self._lock:
            active_lockouts = sum(1 for v in self._lockouts.values() if v > now)
            tracked_buckets = len(self._hits)
        return {
            "general_limit_per_min": self.general_limit_per_min,
            "auth_limit_per_min": self.auth_limit_per_min,
            "max_login_failures": self.max_login_failures,
            "lockout_seconds": self.lockout_seconds,
            "active_lockouts": active_lockouts,
            "tracked_rate_buckets": tracked_buckets,
        }


security_guard = SecurityGuard()
