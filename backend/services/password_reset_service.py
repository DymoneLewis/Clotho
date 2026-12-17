from __future__ import annotations

import secrets
import smtplib
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any, Dict, Optional, Tuple
from urllib.parse import quote

import httpx

from backend.auth import hash_user_password, verify_password, verify_user_password
from backend.config import settings
from backend.database import db, new_id, user_db_context, utc_now_iso
from backend.services.runtime_logger import runtime_log_manager
from backend.services.security import security_guard

auth_logger = runtime_log_manager.get_logger("clotho.auth")

_RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_RESET_CODE_TTL_MINUTES = 10
_RESET_COOLDOWN_SECONDS = 60
_RESET_MAX_ATTEMPTS = 5


def generate_recovery_key() -> str:
    """Generate a high-entropy, human-readable Recovery Key (e.g. CLTH-7K3M-9P2Q-4W8N)."""
    groups = ["".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(4)) for _ in range(3)]
    return f"CLTH-{'-'.join(groups)}"


def normalize_recovery_key(raw: str) -> str:
    return "".join(ch for ch in (raw or "").upper() if ch.isalnum())


def hash_recovery_key(plain_key: str) -> str:
    return hash_user_password(normalize_recovery_key(plain_key))


def verify_recovery_key(plain_key: str, stored_hash: str) -> bool:
    norm = normalize_recovery_key(plain_key)
    if not norm or not stored_hash:
        return False
    return verify_user_password(norm, stored_hash)


def _send_reset_email(to_email: str, username: str, code: str) -> Tuple[bool, str]:
    host = (settings.smtp_host or "").strip()
    if not host:
        return False, "SMTP 未配置"
    port = int(settings.smtp_port or 587)
    sender = (settings.smtp_from or settings.smtp_user or "noreply@clotho.local").strip()

    msg = EmailMessage()
    msg["Subject"] = f"[Clotho] 密码重置验证码：{code}"
    msg["From"] = sender
    msg["To"] = to_email
    msg.set_content(
        f"你好，{username}：\n\n"
        f"你正在重置 Clotho 账号密码，本次验证码为：{code}\n"
        f"验证码将在 {_RESET_CODE_TTL_MINUTES} 分钟内有效，请勿泄露给他人。\n\n"
        f"如果这不是你的本人操作，请忽略此邮件。\n"
        f"— Clotho"
    )

    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=12) as server:
                if settings.smtp_user and settings.smtp_password:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=12) as server:
                server.ehlo()
                if settings.smtp_use_tls:
                    server.starttls()
                    server.ehlo()
                if settings.smtp_user and settings.smtp_password:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
        return True, "email"
    except Exception as exc:
        auth_logger.warning("SMTP password reset mail failed to=%s err=%s", to_email, exc)
        return False, f"邮件发送失败：{exc}"


async def _send_reset_bark(user_id: str, username: str, code: str) -> Tuple[bool, str]:
    try:
        with user_db_context(user_id):
            notif_cfg = db.get_setting("notification_config", {}) or {}
        if not notif_cfg.get("bark_enabled"):
            return False, "Bark 未开启"
        bark_url = str(notif_cfg.get("bark_url") or "").strip().rstrip("/")
        if not bark_url:
            return False, "Bark URL 未配置"
        title = quote("Clotho 密码重置验证码")
        body = quote(f"账号 {username} 的重置验证码：{code}（{_RESET_CODE_TTL_MINUTES} 分钟内有效）")
        target = f"{bark_url}/{title}/{body}?group=ClothoSecurity"
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(target)
        if 200 <= resp.status_code < 300:
            return True, "bark"
        return False, f"Bark 推送返回 HTTP {resp.status_code}"
    except Exception as exc:
        auth_logger.warning("Bark password reset push failed uid=%s err=%s", user_id, exc)
        return False, f"Bark 推送失败：{exc}"


def _mask_email(email: str) -> str:
    clean = (email or "").strip()
    if "@" not in clean:
        return "***"
    local, domain = clean.split("@", 1)
    if len(local) <= 2:
        masked_local = local[:1] + "***"
    else:
        masked_local = local[:2] + "***" + local[-1:]
    return f"{masked_local}@{domain}"


async def request_password_reset_code(username: str, email: str, client_ip: str) -> Dict[str, Any]:
    uname = (username or "").strip()
    clean_email = (email or "").strip().lower()
    if not uname or not clean_email:
        raise ValueError("请填写用户名和账号绑定的邮箱。")

    lock_key = f"pwreset:{uname.lower()}"
    allowed, remain = security_guard.check_login_lockout(client_ip, lock_key)
    if not allowed:
        raise PermissionError(f"重置请求过于频繁，请 {remain} 秒后重试。")

    with db.auth_session() as conn:
        row = conn.execute("SELECT * FROM users WHERE lower(username) = lower(?)", (uname,)).fetchone()
        if not row:
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("用户名或绑定邮箱不匹配，请核对后再试。")
        stored_email = str(row["email"] or "").strip().lower()
        if not stored_email:
            raise ValueError("该账号未绑定邮箱，请切换到「恢复密钥」方式重置密码。")
        if stored_email != clean_email:
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("用户名或绑定邮箱不匹配，请核对后再试。")

        # Cooldown check (60s)
        latest = conn.execute(
            "SELECT created_at FROM password_reset_codes WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        if latest and latest["created_at"]:
            try:
                last_dt = datetime.fromisoformat(str(latest["created_at"]).replace("Z", "+00:00"))
                elapsed = (datetime.now(timezone.utc) - last_dt).total_seconds()
                if elapsed < _RESET_COOLDOWN_SECONDS:
                    wait_s = max(1, int(_RESET_COOLDOWN_SECONDS - elapsed))
                    raise PermissionError(f"验证码已发送，请 {wait_s} 秒后再重新获取。")
            except PermissionError:
                raise
            except Exception:
                pass

    code = f"{secrets.randbelow(1_000_000):06d}"
    channel = ""
    sent_ok, err_email = _send_reset_email(clean_email, row["username"], code)
    if sent_ok:
        channel = "email"
    else:
        bark_ok, err_bark = await _send_reset_bark(row["id"], row["username"], code)
        if bark_ok:
            channel = "bark"
        else:
            raise RuntimeError(
                "当前服务端尚未配置 SMTP 发信邮箱（且你的账号未开启 Bark 推送），暂时无法发送验证码。"
                "请切换到「恢复密钥」方式重置密码，或联系管理员配置 SMTP 服务。"
            )

    now_dt = datetime.now(timezone.utc).replace(microsecond=0)
    exp_dt = now_dt + timedelta(minutes=_RESET_CODE_TTL_MINUTES)
    rid = new_id("pwr")
    with db.auth_session() as conn:
        conn.execute(
            """
            INSERT INTO password_reset_codes (id, user_id, username, channel, code_hash, attempts, expires_at, used_at, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, '', ?)
            """,
            (rid, row["id"], row["username"], channel, hash_user_password(code), exp_dt.isoformat(), now_dt.isoformat()),
        )

    security_guard.clear_login_failures(client_ip, lock_key)
    auth_logger.info("Password reset code sent user=%s channel=%s ip=%s", row["username"], channel, client_ip)
    return {
        "ok": True,
        "channel": channel,
        "expires_minutes": _RESET_CODE_TTL_MINUTES,
        "masked_target": _mask_email(clean_email) if channel == "email" else "Bark 推送设备",
        "detail": (
            f"6 位验证码已发送至邮箱 {_mask_email(clean_email)}，{_RESET_CODE_TTL_MINUTES} 分钟内有效。"
            if channel == "email"
            else f"服务端未配置邮件发信，已将 6 位验证码安全推送至你的 Bark 设备，{_RESET_CODE_TTL_MINUTES} 分钟内有效。"
        ),
    }


def confirm_password_reset_by_code(username: str, code: str, new_password: str, client_ip: str) -> Dict[str, Any]:
    uname = (username or "").strip()
    clean_code = "".join(ch for ch in (code or "").strip() if ch.isdigit())
    if not uname or len(clean_code) != 6:
        raise ValueError("请填写用户名和 6 位数字验证码。")
    if len(new_password or "") < 4:
        raise ValueError("新密码至少需要 4 位字符。")

    lock_key = f"pwreset:{uname.lower()}"
    allowed, remain = security_guard.check_login_lockout(client_ip, lock_key)
    if not allowed:
        raise PermissionError(f"验证失败次数过多，请 {remain} 秒后重试。")

    now_iso = utc_now_iso()
    with db.auth_session() as conn:
        user_row = conn.execute("SELECT * FROM users WHERE lower(username) = lower(?)", (uname,)).fetchone()
        if not user_row:
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("验证码无效或已过期，请重新获取。")

        code_row = conn.execute(
            """
            SELECT * FROM password_reset_codes
            WHERE user_id = ? AND used_at = ''
            ORDER BY created_at DESC LIMIT 1
            """,
            (user_row["id"],),
        ).fetchone()
        if not code_row:
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("验证码无效或已过期，请重新获取。")

        if str(code_row["expires_at"]) < now_iso or int(code_row["attempts"] or 0) >= _RESET_MAX_ATTEMPTS:
            conn.execute("UPDATE password_reset_codes SET used_at = ? WHERE id = ?", (now_iso, code_row["id"]))
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("验证码已过期或尝试次数超限，请重新获取。")

        if not verify_user_password(clean_code, code_row["code_hash"]):
            next_attempts = int(code_row["attempts"] or 0) + 1
            used_mark = now_iso if next_attempts >= _RESET_MAX_ATTEMPTS else ""
            conn.execute(
                "UPDATE password_reset_codes SET attempts = ?, used_at = ? WHERE id = ?",
                (next_attempts, used_mark, code_row["id"]),
            )
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("验证码不正确，请检查后重试。")

        conn.execute("UPDATE password_reset_codes SET used_at = ? WHERE user_id = ? AND used_at = ''", (now_iso, user_row["id"]))
        conn.execute(
            "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
            (hash_user_password(new_password), now_iso, user_row["id"]),
        )

    security_guard.clear_login_failures(client_ip, lock_key)
    security_guard.clear_login_failures(client_ip, uname)
    auth_logger.info("Password reset succeeded via code user=%s ip=%s", user_row["username"], client_ip)
    return {"ok": True, "username": user_row["username"], "detail": "密码已重置，请使用新密码登录。"}


def reset_password_by_recovery_key(username: str, recovery_key: str, new_password: str, client_ip: str) -> Dict[str, Any]:
    uname = (username or "").strip()
    raw_key = (recovery_key or "").strip()
    if not uname or not raw_key:
        raise ValueError("请填写用户名和账号恢复密钥。")
    if len(new_password or "") < 4:
        raise ValueError("新密码至少需要 4 位字符。")

    lock_key = f"pwreset:{uname.lower()}"
    allowed, remain = security_guard.check_login_lockout(client_ip, lock_key)
    if not allowed:
        raise PermissionError(f"重置验证失败次数过多，请 {remain} 秒后重试。")

    now_iso = utc_now_iso()
    with db.auth_session() as conn:
        user_row = conn.execute("SELECT * FROM users WHERE lower(username) = lower(?)", (uname,)).fetchone()
        if not user_row:
            security_guard.record_login_failure(client_ip, lock_key)
            raise ValueError("用户名或恢复密钥不正确。")

        stored_rk = str(user_row["recovery_key_hash"] or "")
        verified = verify_recovery_key(raw_key, stored_rk)
        # Allow self-hosted owner account recovery via server APP_PASSWORD if no recovery key has been set yet
        if not verified and user_row["id"] == "usr_owner" and not stored_rk and verify_password(raw_key):
            verified = True

        if not verified:
            security_guard.record_login_failure(client_ip, lock_key)
            auth_logger.warning("Failed password reset via recovery key user=%s ip=%s", uname, client_ip)
            raise ValueError("用户名或恢复密钥不正确。")

        new_recovery_key = generate_recovery_key()
        conn.execute(
            "UPDATE users SET password_hash = ?, recovery_key_hash = ?, updated_at = ? WHERE id = ?",
            (hash_user_password(new_password), hash_recovery_key(new_recovery_key), now_iso, user_row["id"]),
        )

    security_guard.clear_login_failures(client_ip, lock_key)
    security_guard.clear_login_failures(client_ip, uname)
    auth_logger.info("Password reset succeeded via recovery key user=%s ip=%s", user_row["username"], client_ip)
    return {
        "ok": True,
        "username": user_row["username"],
        "new_recovery_key": new_recovery_key,
        "detail": "密码已成功重置！系统已为你签发新的恢复密钥，请妥善保存。",
    }
