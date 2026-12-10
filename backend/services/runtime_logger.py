from __future__ import annotations

import logging
import re
import threading
from collections import deque
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional

from backend.config import settings

_SENSITIVE_PATTERNS = [
    (re.compile(r"(Bearer\s+)[A-Za-z0-9\-_\.=]+", re.IGNORECASE), r"\1***REDACTED***"),
    (re.compile(r"(sk-[A-Za-z0-9\-_]{8,})"), "***REDACTED_KEY***"),
    (re.compile(r"(secret_[A-Za-z0-9\-_]{8,})"), "***REDACTED_SECRET***"),
    (re.compile(r'("(?:password|api_key|token|passphrase|secret|caldav_password)"\s*:\s*")([^"]+)(")', re.IGNORECASE), r'\1***REDACTED***\3'),
]


def redact_sensitive(text: str) -> str:
    out = str(text or "")
    for pat, repl in _SENSITIVE_PATTERNS:
        out = pat.sub(repl, out)
    return out


class RingBufferHandler(logging.Handler):
    """Thread-safe in-memory log ring buffer for instant Settings Log Viewer inspection."""

    def __init__(self, maxlen: int = 800) -> None:
        super().__init__()
        self._lock = threading.Lock()
        self._entries: Deque[Dict[str, Any]] = deque(maxlen=maxlen)

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = redact_sensitive(self.format(record))
            raw_msg = redact_sensitive(record.getMessage())
            entry = {
                "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).replace(microsecond=0).isoformat(),
                "level": record.levelname,
                "logger": record.name,
                "message": raw_msg,
                "formatted": msg,
                "request_id": getattr(record, "request_id", ""),
                "user_id": getattr(record, "user_id", ""),
            }
            with self._lock:
                self._entries.append(entry)
        except Exception:
            self.handleError(record)

    def query(
        self,
        *,
        level: str = "ALL",
        keyword: str = "",
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        lvl = (level or "ALL").upper().strip()
        kw = (keyword or "").strip().lower()
        lim = max(1, min(800, int(limit or 200)))
        with self._lock:
            items = list(self._entries)
        items.reverse()  # newest first
        out: List[Dict[str, Any]] = []
        for item in items:
            if lvl != "ALL" and item["level"] != lvl:
                continue
            if kw and kw not in item["message"].lower() and kw not in item["logger"].lower() and kw not in item.get("request_id", "").lower():
                continue
            out.append(item)
            if len(out) >= lim:
                break
        return out

    def clear(self) -> int:
        with self._lock:
            count = len(self._entries)
            self._entries.clear()
            return count


class RuntimeLogManager:
    def __init__(self) -> None:
        self.ring_handler = RingBufferHandler(maxlen=800)
        self.log_dir: Path = settings.data_dir / "logs"
        self.log_file: Path = self.log_dir / "clotho.log"
        self._configured = False
        self._lock = threading.Lock()

    def configure(self) -> logging.Logger:
        with self._lock:
            root_logger = logging.getLogger("clotho")
            if self._configured:
                return root_logger

            self.log_dir.mkdir(parents=True, exist_ok=True)
            root_logger.setLevel(logging.INFO)
            formatter = logging.Formatter(
                fmt="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
                datefmt="%Y-%m-%d %H:%M:%S",
            )

            self.ring_handler.setFormatter(formatter)
            root_logger.addHandler(self.ring_handler)

            try:
                file_handler = RotatingFileHandler(
                    str(self.log_file),
                    maxBytes=5 * 1024 * 1024,
                    backupCount=5,
                    encoding="utf-8",
                )
                file_handler.setFormatter(formatter)
                root_logger.addHandler(file_handler)
            except OSError:
                pass

            if not any(isinstance(h, logging.StreamHandler) and not isinstance(h, RotatingFileHandler) for h in root_logger.handlers):
                stream_handler = logging.StreamHandler()
                stream_handler.setFormatter(formatter)
                root_logger.addHandler(stream_handler)

            root_logger.propagate = False
            self._configured = True
            root_logger.info("Clotho runtime logger initialized (file=%s)", self.log_file)
            return root_logger

    def get_logger(self, name: str = "clotho") -> logging.Logger:
        self.configure()
        return logging.getLogger(name if name.startswith("clotho") else f"clotho.{name}")

    def read_recent(self, *, level: str = "ALL", keyword: str = "", limit: int = 200) -> List[Dict[str, Any]]:
        self.configure()
        return self.ring_handler.query(level=level, keyword=keyword, limit=limit)

    def clear_buffer(self) -> int:
        self.configure()
        return self.ring_handler.clear()

    def read_log_file_tail(self, max_bytes: int = 256_000) -> str:
        self.configure()
        if not self.log_file.exists():
            entries = self.ring_handler.query(limit=500)
            return "\n".join(e["formatted"] for e in reversed(entries))
        size = self.log_file.stat().st_size
        with self.log_file.open("rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
            raw = f.read().decode("utf-8", errors="replace")
        return redact_sensitive(raw)


runtime_log_manager = RuntimeLogManager()
logger = runtime_log_manager.get_logger("clotho.runtime")
