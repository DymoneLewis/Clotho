from __future__ import annotations

import gzip
import json
import os
import platform
import secrets
import shutil
import subprocess
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.auth import decode_access_token
from backend.config import PROJECT_ROOT, settings
from backend.database import OWNER_USER_ID, db, reset_current_user_id, set_current_user_id
from backend.routers import agent_router, analytics_router, auth_router, companion_router, feedback_router, life_state_router, md_import_router, planning_router, providers_router, security_ops_router, sync_router, weekly_planner_router
from backend.services.crypto_vault import crypto_vault
from backend.services.runtime_logger import runtime_log_manager
from backend.services.scheduler import sop_scheduler
from backend.services.security import (
    build_security_headers,
    extract_client_ip,
    is_suspicious_request_path,
    security_guard,
    verify_same_origin,
)

http_logger = runtime_log_manager.get_logger("clotho.http")
sec_logger = runtime_log_manager.get_logger("clotho.security")

_env_frontend_dir = os.getenv("CLOTHO_FRONTEND_DIR", "").strip()
FRONTEND_DIR = Path(_env_frontend_dir).resolve() if _env_frontend_dir else (PROJECT_ROOT / "frontend")
_BONJOUR_PROC: Optional[subprocess.Popen] = None


def _start_bonjour_advertiser() -> None:
    """Advertise `_clotho._tcp` on macOS LAN via built-in `dns-sd` so iOS/Android clients auto-discover Mac."""
    global _BONJOUR_PROC
    if _BONJOUR_PROC is not None:
        return
    if os.environ.get("PYTEST_CURRENT_TEST") or platform.system() != "Darwin":
        return
    dns_sd = shutil.which("dns-sd")
    if not dns_sd:
        return
    port = str(settings.port)
    try:
        _BONJOUR_PROC = subprocess.Popen(
            [dns_sd, "-R", "Clotho", "_clotho._tcp", "local", port, "app=Clotho", "api=/api/health"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        _BONJOUR_PROC = None


def _stop_bonjour_advertiser() -> None:
    global _BONJOUR_PROC
    if _BONJOUR_PROC is not None:
        try:
            _BONJOUR_PROC.terminate()
            _BONJOUR_PROC.wait(timeout=1.5)
        except Exception:
            try:
                _BONJOUR_PROC.kill()
            except Exception:
                pass
        _BONJOUR_PROC = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    sop_scheduler.start()
    _start_bonjour_advertiser()
    try:
        yield
    finally:
        _stop_bonjour_advertiser()
        sop_scheduler.shutdown()


app = FastAPI(
    title="Clotho — 把想法，织进每一天的日程",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=500)


_TRANSPORT_CRYPTO_EXCLUDED_PATHS = (
    "/api/health",
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/logout",
    "/api/auth/password-reset/",
    "/api/security/config",
    "/api/security/verify-passphrase",
    "/api/export/download",
    "/api/system/logs/download",
)


@app.middleware("http")
async def bind_user_db_context(request: Request, call_next):
    """Unified security guardrails, runtime logging, per-user DB binding, and optional AES-256-GCM transport crypto."""
    t0 = time.perf_counter()
    req_id = secrets.token_hex(6)
    req_path = request.url.path
    req_query = request.url.query or ""
    client_ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "")
    is_https = (request.headers.get("x-forwarded-proto") or request.url.scheme or "").lower() == "https"
    sec_headers = build_security_headers(is_https=is_https)

    def _finalize(resp):
        for hk, hv in sec_headers.items():
            resp.headers.setdefault(hk, hv)
        resp.headers["X-Request-ID"] = req_id
        return resp

    # 1. Block malicious scanner / path-traversal / query-injection probes
    probe_reason = is_suspicious_request_path(req_path, req_query)
    if probe_reason:
        sec_logger.warning("Blocked %s ip=%s path=%s req_id=%s", probe_reason, client_ip, req_path, req_id)
        return _finalize(JSONResponse({"detail": "请求已被安全策略拦截。"}, status_code=403))

    # 2. Payload size guard (prevents memory exhaustion DoS)
    content_length = request.headers.get("content-length")
    if content_length and content_length.isdigit() and int(content_length) > security_guard.max_body_bytes:
        sec_logger.warning("Blocked oversized body (%s bytes) ip=%s path=%s", content_length, client_ip, req_path)
        return _finalize(JSONResponse({"detail": "请求体过大，已拒绝处理。"}, status_code=413))

    # 3. Sliding-window rate limiting on /api/*
    if req_path.startswith("/api/"):
        is_auth_ep = req_path in ("/api/auth/login", "/api/auth/register") or req_path.startswith("/api/auth/password-reset/")
        allowed, retry_after = security_guard.check_rate_limit(client_ip, is_auth=is_auth_ep)
        if not allowed:
            sec_logger.warning("Rate limit exceeded ip=%s path=%s retry=%ds", client_ip, req_path, retry_after)
            return _finalize(
                JSONResponse(
                    {"detail": f"请求过于频繁，请 {retry_after} 秒后再试。"},
                    status_code=429,
                    headers={"Retry-After": str(retry_after)},
                )
            )

    # 4. CSRF / Same-Origin check for cookie-only state-changing requests
    auth_header = request.headers.get("authorization") or ""
    has_bearer = auth_header.lower().startswith("bearer ")
    if (
        req_path.startswith("/api/")
        and request.method in ("POST", "PUT", "PATCH", "DELETE")
        and not has_bearer
        and request.cookies.get("temposop_token")
    ):
        origin = request.headers.get("origin") or ""
        referer = request.headers.get("referer") or ""
        host = request.headers.get("host") or ""
        if (origin or referer) and not verify_same_origin(origin, referer, host):
            sec_logger.warning("Blocked cross-origin cookie mutation ip=%s origin=%s host=%s", client_ip, origin, host)
            return _finalize(JSONResponse({"detail": "跨站请求校验失败（CSRF 拦截）。"}, status_code=403))

    # 5. Resolve authenticated user ID and bind per-user isolated SQLite DB context
    token_str: Optional[str] = None
    if has_bearer:
        token_str = auth_header.split(" ", 1)[1].strip()
    elif request.cookies.get("temposop_token"):
        token_str = (request.cookies.get("temposop_token") or "").strip()

    resolved_uid = OWNER_USER_ID
    if token_str:
        payload = decode_access_token(token_str)
        if payload:
            uid = str(payload.get("uid") or "").strip()
            if uid:
                resolved_uid = uid
            else:
                sub = str(payload.get("sub") or "owner").strip()
                if sub and sub.lower() != "owner":
                    try:
                        with db.auth_session() as conn:
                            row = conn.execute(
                                "SELECT id FROM users WHERE lower(username) = lower(?)", (sub,)
                            ).fetchone()
                            if row:
                                resolved_uid = str(row["id"])
                    except Exception:
                        pass

    ctx_token = set_current_user_id(resolved_uid)
    try:
        # 6. Transparent AES-256-GCM transport decryption for incoming encrypted JSON payloads
        if (
            req_path.startswith("/api/")
            and request.headers.get("x-clotho-encrypted") == "1"
            and request.method in ("POST", "PUT", "PATCH", "DELETE")
            and not any(req_path.startswith(p) for p in _TRANSPORT_CRYPTO_EXCLUDED_PATHS)
        ):
            try:
                raw_body = await request.body()
                envelope = json.loads(raw_body.decode("utf-8"))
                plain_bytes = crypto_vault.decrypt_transport_json(envelope)
                request._body = plain_bytes

                async def _receive():
                    return {"type": "http.request", "body": plain_bytes, "more_body": False}

                request._receive = _receive  # type: ignore[attr-defined]
            except Exception as exc:
                sec_logger.warning("Transport decrypt failed uid=%s path=%s err=%s", resolved_uid, req_path, exc)
                return _finalize(JSONResponse({"detail": "传输密文解密失败，请确认自定义加密密文一致。"}, status_code=400))

        response = await call_next(request)

        # 7. Transparent AES-256-GCM transport encryption for outgoing JSON responses when requested
        if (
            req_path.startswith("/api/")
            and request.headers.get("x-clotho-accept-encrypted") == "1"
            and not any(req_path.startswith(p) for p in _TRANSPORT_CRYPTO_EXCLUDED_PATHS)
            and not req_path.endswith("/download")
            and not req_path.endswith(".ics")
            and crypto_vault.is_transport_encryption_enabled()
            and "application/json" in (response.headers.get("content-type") or "")
        ):
            body_chunks = []
            async for chunk in response.body_iterator:
                body_chunks.append(chunk)
            plain_resp = b"".join(body_chunks)
            if (response.headers.get("content-encoding") or "").lower() == "gzip":
                plain_resp = gzip.decompress(plain_resp)
            enc_env = crypto_vault.encrypt_transport_json(plain_resp)
            enc_resp = JSONResponse(enc_env, status_code=response.status_code)
            for k, v in response.headers.items():
                kl = k.lower()
                if kl not in ("content-length", "content-type", "content-encoding"):
                    enc_resp.headers[k] = v
            enc_resp.headers["X-Clotho-Encrypted"] = "1"
            response = enc_resp

        if req_path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
            response.headers["Pragma"] = "no-cache"
        elif request.query_params.get("v") and (
            req_path.startswith("/css/") or req_path.startswith("/js/") or req_path.startswith("/icons/")
        ):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"

        dur_ms = round((time.perf_counter() - t0) * 1000, 1)
        if req_path.startswith("/api/") and req_path != "/api/health" and not req_path.startswith("/api/system/logs"):
            log_fn = http_logger.warning if response.status_code >= 400 else http_logger.info
            log_fn(
                "%s %s -> %d (%.1fms) uid=%s ip=%s req_id=%s",
                request.method,
                req_path,
                response.status_code,
                dur_ms,
                resolved_uid,
                client_ip,
                req_id,
            )
        return _finalize(response)
    except Exception as exc:
        dur_ms = round((time.perf_counter() - t0) * 1000, 1)
        http_logger.exception(
            "Unhandled error on %s %s (%.1fms) uid=%s req_id=%s: %s",
            request.method,
            req_path,
            dur_ms,
            resolved_uid,
            req_id,
            exc,
        )
        return _finalize(JSONResponse({"detail": "服务器内部错误，请查看系统运行日志排查。", "request_id": req_id}, status_code=500))
    finally:
        reset_current_user_id(ctx_token)


app.include_router(auth_router.router)
app.include_router(providers_router.router)
app.include_router(planning_router.router)
app.include_router(weekly_planner_router.router)
app.include_router(md_import_router.router)
app.include_router(agent_router.router)
app.include_router(companion_router.router)
app.include_router(life_state_router.router)
app.include_router(sync_router.router)
app.include_router(analytics_router.router)
app.include_router(feedback_router.router)
app.include_router(security_ops_router.router)
app.include_router(security_ops_router.public_router)


@app.get("/api/health")
def health():
    return {"ok": True, "app": "Clotho", "version": "1.0.0", "bonjour_service": "_clotho._tcp"}


@app.get("/manifest.json")
def manifest():
    return FileResponse(FRONTEND_DIR / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
def service_worker():
    return FileResponse(FRONTEND_DIR / "sw.js", media_type="application/javascript")


if (FRONTEND_DIR / "css").exists():
    app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
if (FRONTEND_DIR / "js").exists():
    app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")
if (FRONTEND_DIR / "icons").exists():
    app.mount("/icons", StaticFiles(directory=str(FRONTEND_DIR / "icons")), name="icons")


@app.get("/")
def index():
    return FileResponse(FRONTEND_DIR / "index.html")
