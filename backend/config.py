from __future__ import annotations

import base64
import hashlib
import os
import secrets
import sys
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken
from dotenv import load_dotenv

if os.getenv("CLOTHO_PROJECT_ROOT"):
    PROJECT_ROOT = Path(os.getenv("CLOTHO_PROJECT_ROOT", "")).resolve()
elif getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    PROJECT_ROOT = Path(sys._MEIPASS).resolve()
else:
    PROJECT_ROOT = Path(__file__).resolve().parent.parent

load_dotenv(PROJECT_ROOT / ".env")
if os.getenv("DATA_DIR"):
    load_dotenv(Path(os.getenv("DATA_DIR", "")) / ".env", override=False)


class Settings:
    def __init__(self) -> None:
        raw_data_dir = os.getenv("DATA_DIR", str(PROJECT_ROOT / "data"))
        self.data_dir = Path(raw_data_dir)
        if not self.data_dir.is_absolute():
            self.data_dir = (PROJECT_ROOT / self.data_dir).resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)

        legacy_db = self.data_dir / "temposop.db"
        self.db_path = legacy_db if legacy_db.exists() else (self.data_dir / "clotho.db")
        self.app_password = os.getenv("APP_PASSWORD", "tempo1234")
        self.default_timezone = os.getenv("DEFAULT_TIMEZONE", "Asia/Shanghai")
        self.host = os.getenv("HOST", "0.0.0.0")
        self.port = int(os.getenv("PORT", "8000"))
        self.vapid_public_key = os.getenv("VAPID_PUBLIC_KEY", "").strip()
        self.vapid_private_key = os.getenv("VAPID_PRIVATE_KEY", "").strip()
        self.vapid_email = os.getenv("VAPID_EMAIL", "mailto:notifications@clotho-server.top").strip()
        raw_admins = os.getenv("ADMIN_USERNAMES", "Dymone,owner")
        self.admin_usernames = {u.strip().lower() for u in raw_admins.split(",") if u.strip()} or {"dymone", "owner"}
        self.github_feedback_repo = os.getenv("GITHUB_FEEDBACK_REPO", "DymoneLewis/Clotho").strip() or "DymoneLewis/Clotho"
        self.github_feedback_token = os.getenv("GITHUB_FEEDBACK_TOKEN", "").strip()
        self.smtp_host = os.getenv("SMTP_HOST", "").strip()
        self.smtp_port = int(os.getenv("SMTP_PORT", "587") or "587")
        self.smtp_user = os.getenv("SMTP_USER", "").strip()
        self.smtp_password = os.getenv("SMTP_PASSWORD", "").strip()
        self.smtp_from = os.getenv("SMTP_FROM", "").strip() or self.smtp_user
        self.smtp_use_tls = os.getenv("SMTP_USE_TLS", "true").strip().lower() not in ("0", "false", "no")

        self.secret_key = self._load_or_create_secret_key()
        self._fernet = self._build_fernet(self.secret_key)

    def _load_or_create_secret_key(self) -> str:
        env_secret = os.getenv("SECRET_KEY", "").strip()
        if env_secret:
            return env_secret
        key_file = self.data_dir / ".secret_key"
        if key_file.exists():
            stored = key_file.read_text(encoding="utf-8").strip()
            if stored:
                return stored
        generated = secrets.token_urlsafe(48)
        key_file.write_text(generated, encoding="utf-8")
        try:
            os.chmod(key_file, 0o600)
        except OSError:
            pass
        return generated

    @staticmethod
    def _build_fernet(secret: str) -> Fernet:
        digest = hashlib.sha256(secret.encode("utf-8")).digest()
        fernet_key = base64.urlsafe_b64encode(digest)
        return Fernet(fernet_key)

    def get_effective_vapid_email(self) -> str:
        """Apple APNs rejects `.local` VAPID subjects; always return a standards-compliant mailto/https subject."""
        raw = (self.vapid_email or "").strip()
        if not raw or raw.lower().endswith(".local"):
            return "mailto:notifications@clotho-server.top"
        if not (raw.startswith("mailto:") or raw.startswith("https://")):
            return f"mailto:{raw}"
        return raw

    def encrypt_secret(self, plain: Optional[str]) -> str:
        if not plain:
            return ""
        return self._fernet.encrypt(plain.encode("utf-8")).decode("utf-8")

    def decrypt_secret(self, token: Optional[str]) -> str:
        if not token:
            return ""
        try:
            return self._fernet.decrypt(token.encode("utf-8")).decode("utf-8")
        except InvalidToken:
            return ""

    @staticmethod
    def mask_secret(plain: Optional[str]) -> str:
        if not plain:
            return ""
        if len(plain) <= 8:
            return "*" * len(plain)
        return f"{plain[:4]}{'*' * (len(plain) - 8)}{plain[-4:]}"


settings = Settings()
