from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from backend.auth import (
    ADMIN_ROSTER_SETTING_KEY,
    create_access_token,
    hash_user_password,
    is_admin_identity,
    require_admin,
    require_auth_payload,
    verify_password,
    verify_user_password,
)
from backend.database import db, new_id, utc_now_iso
from backend.services.password_reset_service import (
    confirm_password_reset_by_code,
    generate_recovery_key,
    hash_recovery_key,
    request_password_reset_code,
    reset_password_by_recovery_key,
)
from backend.services.runtime_logger import runtime_log_manager
from backend.services.security import extract_client_ip, security_guard

auth_logger = runtime_log_manager.get_logger("clotho.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

USERNAME_RE = re.compile(r"^[A-Za-z0-9_\-\u4e00-\u9fff]{2,32}$")
AVATAR_COLORS = ("#007AFF", "#34C759", "#AF52DE", "#FF9500", "#FF3B30", "#5856D6", "#00C7BE", "#1D1D1F")


def _serialize_user(row: Any) -> Dict[str, Any]:
    d = dict(row)
    raw_role = d.get("role") or "member"
    admin_flag = is_admin_identity(d.get("username"), raw_role)
    return {
        "id": d["id"],
        "username": d["username"],
        "display_name": d.get("display_name") or d["username"],
        "email": d.get("email") or "",
        "bio": d.get("bio") or "",
        "avatar_url": d.get("avatar_url") or "",
        "avatar_color": d.get("avatar_color") or "#007AFF",
        "role": "admin" if admin_flag else raw_role,
        "is_admin": admin_flag,
        "has_recovery_key": bool(d.get("recovery_key_hash")),
        "created_at": d.get("created_at") or "",
        "updated_at": d.get("updated_at") or "",
    }


def _resolve_user_from_payload(payload: dict) -> Dict[str, Any]:
    uid = payload.get("uid")
    sub = str(payload.get("sub", "owner"))
    with db.auth_session() as conn:
        row = None
        if uid:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        if not row:
            row = conn.execute("SELECT * FROM users WHERE lower(username) = lower(?)", (sub,)).fetchone()
        if not row and sub == "owner":
            row = conn.execute("SELECT * FROM users WHERE id = 'usr_owner'").fetchone()
    if not row:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户账号不存在或已被删除，请重新登录。")
    return _serialize_user(row)


def _set_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key="temposop_token",
        value=token,
        httponly=True,
        samesite="lax",
        max_age=30 * 24 * 3600,
    )
    response.set_cookie(
        key="clotho_csrf",
        value=security_guard.generate_csrf_token(),
        httponly=False,
        samesite="lax",
        max_age=30 * 24 * 3600,
    )


class LoginRequest(BaseModel):
    username: Optional[str] = None
    password: str = Field(..., min_length=1)


class RegisterRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=4, max_length=128)
    display_name: str = Field(default="", max_length=60)
    email: str = Field(default="", max_length=120)
    bio: str = Field(default="", max_length=300)
    avatar_url: str = Field(default="", max_length=600_000)
    avatar_color: str = Field(default="#007AFF", max_length=24)


class ProfileUpdateRequest(BaseModel):
    username: Optional[str] = Field(default=None, min_length=2, max_length=32)
    display_name: Optional[str] = Field(default=None, max_length=60)
    email: Optional[str] = Field(default=None, max_length=120)
    bio: Optional[str] = Field(default=None, max_length=300)
    avatar_url: Optional[str] = Field(default=None, max_length=600_000)
    avatar_color: Optional[str] = Field(default=None, max_length=24)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=4, max_length=128)


class RecoveryKeyRegenerateRequest(BaseModel):
    current_password: str = Field(..., min_length=1)


class PasswordResetRequestCodeBody(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    email: str = Field(..., min_length=3, max_length=120)


class PasswordResetConfirmCodeBody(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    code: str = Field(..., min_length=6, max_length=12)
    new_password: str = Field(..., min_length=4, max_length=128)


class PasswordResetByRecoveryKeyBody(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    recovery_key: str = Field(..., min_length=4, max_length=128)
    new_password: str = Field(..., min_length=4, max_length=128)


@router.post("/register")
def register(payload: RegisterRequest, response: Response):
    username = payload.username.strip()
    if not USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="用户名需为 2–32 位中英文、数字、下划线或短横线。")

    with db.auth_session() as conn:
        dup = conn.execute("SELECT id FROM users WHERE lower(username) = lower(?)", (username,)).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="该用户名已被注册，请换一个用户名。")

        uid = new_id("usr")
        now = utc_now_iso()
        display_name = payload.display_name.strip() or username
        color = payload.avatar_color.strip() or AVATAR_COLORS[0]
        plain_recovery_key = generate_recovery_key()
        conn.execute(
            """
            INSERT INTO users (id, username, display_name, email, bio, avatar_url, avatar_color, password_hash, recovery_key_hash, role, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                uid,
                username,
                display_name,
                payload.email.strip(),
                payload.bio.strip(),
                payload.avatar_url.strip(),
                color,
                hash_user_password(payload.password),
                hash_recovery_key(plain_recovery_key),
                "admin" if is_admin_identity(username) else "member",
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()

    # Initialize a brand-new, completely isolated SQLite database for this registered user
    db.init_user_db(uid)
    profile = _serialize_user(row)
    token = create_access_token(subject=profile["username"], user_id=profile["id"])
    _set_auth_cookie(response, token)
    return {
        "ok": True,
        "token": token,
        "user": profile["username"],
        "profile": profile,
        "recovery_key": plain_recovery_key,
    }


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response):
    raw_user = (payload.username or "").strip()
    client_ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "")
    allowed, remain = security_guard.check_login_lockout(client_ip, raw_user)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"登录失败次数过多，已触发防暴力破解保护，请 {remain} 秒后重试。",
        )

    with db.auth_session() as conn:
        if raw_user:
            row = conn.execute("SELECT * FROM users WHERE lower(username) = lower(?)", (raw_user,)).fetchone()
            if not row:
                security_guard.record_login_failure(client_ip, raw_user)
                auth_logger.warning("Failed login for unknown user=%s ip=%s", raw_user, client_ip)
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码不正确。")
            ok = verify_user_password(payload.password, row["password_hash"])
            if not ok and row["id"] == "usr_owner" and verify_password(payload.password):
                ok = True
            if not ok:
                security_guard.record_login_failure(client_ip, raw_user)
                auth_logger.warning("Failed login password mismatch user=%s ip=%s", raw_user, client_ip)
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码不正确。")
        else:
            # Backwards-compatible workspace password login (resolves owner account)
            row = conn.execute("SELECT * FROM users WHERE id = 'usr_owner'").fetchone()
            if row and verify_user_password(payload.password, row["password_hash"]):
                pass
            elif verify_password(payload.password):
                if not row:
                    now = utc_now_iso()
                    conn.execute(
                        """
                        INSERT INTO users (id, username, display_name, email, bio, avatar_url, avatar_color, password_hash, role, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        ("usr_owner", "owner", "Clotho Owner", "", "", "", "#007AFF", hash_user_password(payload.password), "owner", now, now),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = 'usr_owner'").fetchone()
            else:
                security_guard.record_login_failure(client_ip, "owner")
                auth_logger.warning("Failed workspace password login ip=%s", client_ip)
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="访问密码不正确。")

    security_guard.clear_login_failures(client_ip, raw_user or "owner")
    profile = _serialize_user(row)
    auth_logger.info("User login success user=%s uid=%s ip=%s", profile["username"], profile["id"], client_ip)
    token = create_access_token(subject=profile["username"], user_id=profile["id"])
    _set_auth_cookie(response, token)
    return {"ok": True, "token": token, "user": profile["username"], "profile": profile}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie("temposop_token")
    response.delete_cookie("clotho_csrf")
    return {"ok": True}


@router.get("/me")
def me(payload: dict = Depends(require_auth_payload)):
    profile = _resolve_user_from_payload(payload)
    return {"ok": True, "user": profile["username"], "profile": profile}


@router.put("/profile")
def update_profile(body: ProfileUpdateRequest, response: Response, payload: dict = Depends(require_auth_payload)):
    current = _resolve_user_from_payload(payload)
    new_username = current["username"]
    if body.username is not None:
        cand = body.username.strip()
        if not USERNAME_RE.match(cand):
            raise HTTPException(status_code=400, detail="用户名需为 2–32 位中英文、数字、下划线或短横线。")
        new_username = cand

    new_display = current["display_name"] if body.display_name is None else (body.display_name.strip() or new_username)
    new_email = current["email"] if body.email is None else body.email.strip()
    new_bio = current["bio"] if body.bio is None else body.bio.strip()
    new_avatar = current["avatar_url"] if body.avatar_url is None else body.avatar_url.strip()
    new_color = current["avatar_color"] if body.avatar_color is None else (body.avatar_color.strip() or "#007AFF")

    with db.auth_session() as conn:
        if new_username.lower() != current["username"].lower():
            dup = conn.execute(
                "SELECT id FROM users WHERE lower(username) = lower(?) AND id != ?",
                (new_username, current["id"]),
            ).fetchone()
            if dup:
                raise HTTPException(status_code=409, detail="该用户名已被其他账号占用。")
        now = utc_now_iso()
        conn.execute(
            """
            UPDATE users
            SET username = ?, display_name = ?, email = ?, bio = ?, avatar_url = ?, avatar_color = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_username, new_display, new_email, new_bio, new_avatar, new_color, now, current["id"]),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (current["id"],)).fetchone()

    profile = _serialize_user(row)
    token = create_access_token(subject=profile["username"], user_id=profile["id"])
    _set_auth_cookie(response, token)
    return {"ok": True, "token": token, "user": profile["username"], "profile": profile}


@router.put("/password")
def change_password(body: PasswordChangeRequest, payload: dict = Depends(require_auth_payload)):
    current = _resolve_user_from_payload(payload)
    with db.auth_session() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (current["id"],)).fetchone()
        ok = verify_user_password(body.current_password, row["password_hash"])
        if not ok and row["id"] == "usr_owner" and verify_password(body.current_password):
            ok = True
        if not ok:
            raise HTTPException(status_code=400, detail="当前密码不正确。")
        conn.execute(
            "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
            (hash_user_password(body.new_password), utc_now_iso(), current["id"]),
        )
    return {"ok": True}


@router.post("/recovery-key/regenerate")
def regenerate_recovery_key(body: RecoveryKeyRegenerateRequest, payload: dict = Depends(require_auth_payload)):
    current = _resolve_user_from_payload(payload)
    with db.auth_session() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (current["id"],)).fetchone()
        ok = verify_user_password(body.current_password, row["password_hash"])
        if not ok and row["id"] == "usr_owner" and verify_password(body.current_password):
            ok = True
        if not ok:
            raise HTTPException(status_code=400, detail="当前密码不正确。")
        new_rk = generate_recovery_key()
        conn.execute(
            "UPDATE users SET recovery_key_hash = ?, updated_at = ? WHERE id = ?",
            (hash_recovery_key(new_rk), utc_now_iso(), current["id"]),
        )
    return {"ok": True, "recovery_key": new_rk}


@router.post("/password-reset/request")
async def api_request_password_reset_code(body: PasswordResetRequestCodeBody, request: Request):
    client_ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "")
    try:
        return await request_password_reset_code(body.username, body.email, client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


@router.post("/password-reset/confirm")
def api_confirm_password_reset_code(body: PasswordResetConfirmCodeBody, request: Request):
    client_ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "")
    try:
        return confirm_password_reset_by_code(body.username, body.code, body.new_password, client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/password-reset/by-recovery-key")
def api_reset_password_by_recovery_key(body: PasswordResetByRecoveryKeyBody, request: Request):
    client_ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "")
    try:
        return reset_password_by_recovery_key(body.username, body.recovery_key, body.new_password, client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


class AdminRosterUpdateRequest(BaseModel):
    usernames: List[str] = Field(default_factory=list)


@router.get("/admins", dependencies=[Depends(require_admin)])
def get_admin_roster(payload: dict = Depends(require_auth_payload)):
    actor = _resolve_user_from_payload(payload)
    actor_uname_lower = actor["username"].strip().lower()
    with db.auth_session() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at ASC").fetchall()
    users = []
    admins: List[str] = []
    for r in rows:
        u = _serialize_user(r)
        uname_l = u["username"].strip().lower()
        locked = uname_l == "owner" or uname_l == actor_uname_lower
        if u["is_admin"]:
            admins.append(u["username"])
        users.append(
            {
                "id": u["id"],
                "username": u["username"],
                "display_name": u["display_name"],
                "is_admin": u["is_admin"],
                "is_locked": locked,
                "lock_reason": "内置主管理员" if uname_l == "owner" else ("当前登录账号" if uname_l == actor_uname_lower else ""),
            }
        )
    return {"admins": admins, "users": users}


@router.put("/admins", dependencies=[Depends(require_admin)])
def update_admin_roster(body: AdminRosterUpdateRequest, payload: dict = Depends(require_auth_payload)):
    actor = _resolve_user_from_payload(payload)
    actor_uname_lower = actor["username"].strip().lower()
    requested_lower = {str(u).strip().lower() for u in (body.usernames or []) if str(u).strip()}
    # Always preserve root owner and currently acting admin to prevent self-lockout
    requested_lower.add("owner")
    requested_lower.add(actor_uname_lower)

    now = utc_now_iso()
    with db.auth_session() as conn:
        rows = conn.execute("SELECT id, username, role FROM users ORDER BY created_at ASC").fetchall()
        valid_by_lower = {str(r["username"]).strip().lower(): r for r in rows}
        selected_usernames: List[str] = []
        for uname_l, row in valid_by_lower.items():
            is_sel = uname_l in requested_lower
            if is_sel:
                selected_usernames.append(str(row["username"]))
            cur_role = str(row["role"] or "member").strip().lower()
            if row["id"] == "usr_owner" or uname_l == "owner":
                target_role = "owner"
            else:
                target_role = "admin" if is_sel else "member"
            if target_role != cur_role:
                conn.execute("UPDATE users SET role = ?, updated_at = ? WHERE id = ?", (target_role, now, row["id"]))

        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (ADMIN_ROSTER_SETTING_KEY, json.dumps(selected_usernames, ensure_ascii=False), now),
        )

    auth_logger.info("Admin roster updated by=%s admins=%s", actor["username"], selected_usernames)
    return get_admin_roster(payload)


@router.get("/users")
def list_users(payload: dict = Depends(require_auth_payload)):
    _resolve_user_from_payload(payload)
    with db.auth_session() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at ASC").fetchall()
    return {"users": [_serialize_user(r) for r in rows]}
