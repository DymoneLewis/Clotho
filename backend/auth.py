from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from fastapi import Cookie, Depends, Header, HTTPException, status

from backend.config import settings

JWT_ALGORITHM = "HS256"
TOKEN_EXPIRE_DAYS = 30
PBKDF2_ITERATIONS = 120_000


def verify_password(password: str) -> bool:
    return hmac.compare_digest(password.encode("utf-8"), settings.app_password.encode("utf-8"))


def hash_user_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_user_password(password: str, stored_hash: str) -> bool:
    if not stored_hash:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    try:
        iterations = int(parts[1])
        salt = parts[2]
        expected_hex = parts[3]
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), iterations)
    return hmac.compare_digest(dk.hex(), expected_hex)


def create_access_token(subject: str = "owner", user_id: Optional[str] = None) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": subject,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(days=TOKEN_EXPIRE_DAYS)).timestamp()),
    }
    if user_id:
        payload["uid"] = user_id
    return jwt.encode(payload, settings.secret_key, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, settings.secret_key, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None


def _extract_token(
    authorization: Optional[str] = Header(default=None),
    temposop_token: Optional[str] = Cookie(default=None),
) -> dict:
    token: Optional[str] = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
    elif temposop_token:
        token = temposop_token.strip()

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未登录或登录已过期，请先登录。",
        )

    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录凭证无效或已过期，请重新登录。",
        )
    return payload


def require_auth_payload(payload: dict = Depends(_extract_token)) -> dict:
    return payload


def require_auth(payload: dict = Depends(_extract_token)) -> str:
    return str(payload.get("sub", "owner"))


import json
from typing import List, Optional, Set

ADMIN_ROSTER_SETTING_KEY = "admin_usernames"


def get_configured_admin_usernames() -> Optional[Set[str]]:
    """Return explicitly saved lowercase admin usernames from central DB, or None if not configured yet."""
    from backend.database import db

    try:
        with db.auth_session() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = ?",
                (ADMIN_ROSTER_SETTING_KEY,),
            ).fetchone()
            if row and row["value"]:
                parsed = json.loads(row["value"])
                if isinstance(parsed, list):
                    names = {str(x).strip().lower() for x in parsed if str(x).strip()}
                    names.add("owner")
                    return names
    except Exception:
        pass
    return None


def get_effective_admin_usernames() -> Set[str]:
    configured = get_configured_admin_usernames()
    if configured is not None:
        return configured
    return set(settings.admin_usernames) | {"owner"}


def is_admin_identity(username: Optional[str], role: Optional[str] = None) -> bool:
    uname = (username or "").strip().lower()
    if not uname:
        return False
    if uname == "owner":
        return True
    configured = get_configured_admin_usernames()
    if configured is not None:
        return uname in configured
    if (role or "").strip().lower() == "admin":
        return True
    return uname in settings.admin_usernames


def is_current_context_user_admin() -> bool:
    from backend.database import OWNER_USER_ID, db, get_current_user_id

    uid = get_current_user_id()
    if uid == OWNER_USER_ID:
        return True
    try:
        with db.auth_session() as conn:
            row = conn.execute("SELECT username, role FROM users WHERE id = ?", (uid,)).fetchone()
        if row:
            return is_admin_identity(row["username"], row["role"])
    except Exception:
        pass
    return False


def require_admin(payload: dict = Depends(_extract_token)) -> dict:
    from backend.database import db

    uid = str(payload.get("uid") or "").strip()
    sub = str(payload.get("sub") or "").strip()
    row = None
    with db.auth_session() as conn:
        if uid:
            row = conn.execute("SELECT id, username, role FROM users WHERE id = ?", (uid,)).fetchone()
        if not row and sub:
            row = conn.execute("SELECT id, username, role FROM users WHERE lower(username) = lower(?)", (sub,)).fetchone()
    if not row or not is_admin_identity(row["username"], row["role"]):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="权限不足：仅管理员账号可访问或操作此功能。",
        )
    return payload
