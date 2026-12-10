from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import sqlite3
import threading
from typing import Any, Dict, List, Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backend.config import settings
from backend.database import Database, db, get_current_user_id, utc_now_iso
from backend.services.runtime_logger import runtime_log_manager

vault_logger = runtime_log_manager.get_logger("clotho.crypto")

ENC_PREFIX = "enc:v1:"
PBKDF2_ITERATIONS = 100_000

# Tables & sensitive columns encrypted at rest when user enables storage encryption
SENSITIVE_TABLE_COLUMNS: Dict[str, Tuple[str, ...]] = {
    "tasks": ("title", "description", "progress_note", "defer_reason"),
    "goals": ("title", "description"),
    "key_results": ("title", "criteria"),
    "draft_versions": ("markdown_content", "diff_notes"),
    "draft_comments": ("content",),
    "reviews": ("title", "markdown_content"),
}


def derive_aes_key(passphrase: str, salt_bytes: bytes, iterations: int = PBKDF2_ITERATIONS) -> bytes:
    """Derive a 256-bit AES key using PBKDF2-HMAC-SHA256 (100% byte-compatible with browser WebCrypto)."""
    return hashlib.pbkdf2_hmac("sha256", passphrase.encode("utf-8"), salt_bytes, iterations, dklen=32)


def aes_gcm_encrypt_bytes(key: bytes, plaintext: bytes) -> Tuple[str, str]:
    iv = os.urandom(12)
    ct = AESGCM(key).encrypt(iv, plaintext, None)
    return base64.b64encode(iv).decode("ascii"), base64.b64encode(ct).decode("ascii")


def aes_gcm_decrypt_bytes(key: bytes, iv_b64: str, ct_b64: str) -> bytes:
    iv = base64.b64decode(iv_b64)
    ct = base64.b64decode(ct_b64)
    return AESGCM(key).decrypt(iv, ct, None)


def key_fingerprint(key: bytes) -> str:
    return hashlib.sha256(key).hexdigest()[:12].upper()


class CryptoVault:
    """Per-user custom-passphrase AES-256-GCM encryption engine for transport & at-rest storage."""

    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db
        self._lock = threading.Lock()
        # Cache keyed by (db_path_str, uid) -> {"cfg": dict, "key": Optional[bytes], "salt": bytes}
        self._cache: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._local = threading.local()

    def _cache_key(self) -> Tuple[str, str]:
        return (str(self.db.db_path.resolve()), get_current_user_id())

    def invalidate_cache(self, uid: Optional[str] = None) -> None:
        with self._lock:
            if uid is None:
                self._cache.pop(self._cache_key(), None)
            else:
                self._cache.pop((str(self.db.db_path.resolve()), uid), None)

    def _read_raw_security_config(self) -> Dict[str, Any]:
        """Read `security_config` directly via raw SQLite connection to avoid any recursion."""
        path = self.db.resolve_db_path()
        if not path.exists():
            return {}
        conn = sqlite3.connect(str(path), check_same_thread=False)
        try:
            row = conn.execute("SELECT value FROM settings WHERE key = 'security_config'").fetchone()
            if not row:
                return {}
            return json.loads(row[0] or "{}")
        except Exception:
            return {}
        finally:
            conn.close()

    def _load_state(self) -> Dict[str, Any]:
        ck = self._cache_key()
        with self._lock:
            cached = self._cache.get(ck)
            if cached is not None:
                return cached

        raw_cfg = self._read_raw_security_config()
        salt_b64 = str(raw_cfg.get("salt_b64") or "").strip()
        if not salt_b64:
            salt_bytes = secrets.token_bytes(16)
            salt_b64 = base64.b64encode(salt_bytes).decode("ascii")
        else:
            try:
                salt_bytes = base64.b64decode(salt_b64)
            except Exception:
                salt_bytes = secrets.token_bytes(16)
                salt_b64 = base64.b64encode(salt_bytes).decode("ascii")

        pass_enc = str(raw_cfg.get("custom_passphrase_enc") or "").strip()
        passphrase = settings.decrypt_secret(pass_enc) if pass_enc else ""
        key_bytes = derive_aes_key(passphrase, salt_bytes) if passphrase else None

        entry = {
            "transport_encryption_enabled": bool(raw_cfg.get("transport_encryption_enabled", False) and key_bytes),
            "storage_encryption_enabled": bool(raw_cfg.get("storage_encryption_enabled", False) and key_bytes),
            "salt_b64": salt_b64,
            "salt_bytes": salt_bytes,
            "has_custom_key": bool(key_bytes),
            "key_fingerprint": key_fingerprint(key_bytes) if key_bytes else "",
            "key_bytes": key_bytes,
            "updated_at": str(raw_cfg.get("updated_at") or ""),
        }
        with self._lock:
            self._cache[ck] = entry
        return entry

    def get_public_config(self) -> Dict[str, Any]:
        st = self._load_state()
        return {
            "transport_encryption_enabled": st["transport_encryption_enabled"],
            "storage_encryption_enabled": st["storage_encryption_enabled"],
            "has_custom_key": st["has_custom_key"],
            "key_fingerprint": st["key_fingerprint"],
            "salt_b64": st["salt_b64"],
            "pbkdf2_iterations": PBKDF2_ITERATIONS,
            "algorithm": "AES-256-GCM",
            "updated_at": st["updated_at"],
        }

    def is_transport_encryption_enabled(self) -> bool:
        return bool(self._load_state()["transport_encryption_enabled"])

    def is_storage_encryption_enabled(self) -> bool:
        return bool(self._load_state()["storage_encryption_enabled"])

    def get_active_key(self) -> Optional[bytes]:
        return self._load_state().get("key_bytes")

    def encrypt_transport_json(self, payload_bytes: bytes) -> Dict[str, str]:
        key = self.get_active_key()
        if not key:
            raise ValueError("尚未配置自定义加密密钥。")
        iv_b64, ct_b64 = aes_gcm_encrypt_bytes(key, payload_bytes)
        return {"_enc": "v1", "iv": iv_b64, "ct": ct_b64}

    def decrypt_transport_json(self, envelope: Dict[str, Any]) -> bytes:
        key = self.get_active_key()
        if not key:
            raise ValueError("服务端尚未配置自定义加密密钥。")
        iv_b64 = str(envelope.get("iv") or "")
        ct_b64 = str(envelope.get("ct") or "")
        if not iv_b64 or not ct_b64:
            raise ValueError("加密传输报文缺少 iv 或密文。")
        return aes_gcm_decrypt_bytes(key, iv_b64, ct_b64)

    def encrypt_storage_value(self, plaintext: str, key_override: Optional[bytes] = None) -> str:
        if not plaintext or plaintext.startswith(ENC_PREFIX):
            return plaintext
        key = key_override or self.get_active_key()
        if not key:
            return plaintext
        iv_b64, ct_b64 = aes_gcm_encrypt_bytes(key, plaintext.encode("utf-8"))
        return f"{ENC_PREFIX}{iv_b64}:{ct_b64}"

    def decrypt_storage_value(self, value: str, key_override: Optional[bytes] = None) -> str:
        if not isinstance(value, str) or not value.startswith(ENC_PREFIX):
            return value
        body = value[len(ENC_PREFIX) :]
        if ":" not in body:
            return value
        iv_b64, ct_b64 = body.split(":", 1)
        key = key_override or self.get_active_key()
        if not key:
            return value
        try:
            return aes_gcm_decrypt_bytes(key, iv_b64, ct_b64).decode("utf-8")
        except Exception:
            return value

    def encrypt_bytes_for_backup(self, raw_bytes: bytes) -> bytes:
        key = self.get_active_key()
        if not key:
            raise ValueError("请先在「安全与加密」中设置自定义加密密文，才能生成加密备份。")
        iv_b64, ct_b64 = aes_gcm_encrypt_bytes(key, raw_bytes)
        header = json.dumps(
            {
                "magic": "CLOTHO_ENC_BACKUP_V1",
                "alg": "AES-256-GCM",
                "kdf": "PBKDF2-SHA256",
                "iterations": PBKDF2_ITERATIONS,
                "salt_b64": self._load_state()["salt_b64"],
                "iv": iv_b64,
                "ct": ct_b64,
            },
            ensure_ascii=False,
        )
        return header.encode("utf-8")

    def decrypt_backup_bytes(self, enc_bytes: bytes, passphrase: Optional[str] = None) -> bytes:
        data = json.loads(enc_bytes.decode("utf-8"))
        if data.get("magic") != "CLOTHO_ENC_BACKUP_V1":
            raise ValueError("不是有效的 Clotho 加密备份文件。")
        if passphrase:
            salt = base64.b64decode(data["salt_b64"])
            key = derive_aes_key(passphrase, salt, int(data.get("iterations") or PBKDF2_ITERATIONS))
        else:
            key = self.get_active_key()
            if not key:
                raise ValueError("缺少解密密钥。")
        return aes_gcm_decrypt_bytes(key, data["iv"], data["ct"])

    def encrypt_pending_rows_on_conn(self, conn: sqlite3.Connection) -> int:
        """Encrypt any plaintext sensitive fields in the active user's DB when storage encryption is ON."""
        if getattr(self._local, "reentrant", False):
            return 0
        st = self._load_state()
        if not st["storage_encryption_enabled"] or not st["key_bytes"]:
            return 0
        key = st["key_bytes"]
        self._local.reentrant = True
        updated_cells = 0
        prev_factory = conn.row_factory
        try:
            conn.row_factory = None
            for table, cols in SENSITIVE_TABLE_COLUMNS.items():
                col_csv = ", ".join(cols)
                rows = conn.execute(f"SELECT id, {col_csv} FROM {table}").fetchall()
                for r in rows:
                    rid = r[0]
                    updates: Dict[str, str] = {}
                    for idx, col in enumerate(cols):
                        val = r[idx + 1]
                        if isinstance(val, str) and val and not val.startswith(ENC_PREFIX):
                            updates[col] = self.encrypt_storage_value(val, key_override=key)
                    if updates:
                        set_clause = ", ".join(f"{c} = ?" for c in updates.keys())
                        conn.execute(
                            f"UPDATE {table} SET {set_clause} WHERE id = ?",
                            list(updates.values()) + [rid],
                        )
                        updated_cells += len(updates)
        finally:
            conn.row_factory = prev_factory
            self._local.reentrant = False
        return updated_cells

    def update_config(
        self,
        *,
        custom_passphrase: Optional[str] = None,
        transport_encryption_enabled: Optional[bool] = None,
        storage_encryption_enabled: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """Update user's custom encryption passphrase and/or toggle transport & storage encryption (re-keying DB safely)."""
        old_state = self._load_state()
        old_key = old_state["key_bytes"]
        raw_cfg = self._read_raw_security_config()

        salt_b64 = old_state["salt_b64"]
        salt_bytes = old_state["salt_bytes"]
        pass_enc = str(raw_cfg.get("custom_passphrase_enc") or "").strip()
        new_key = old_key
        key_changed = False

        if custom_passphrase is not None:
            cleaned = custom_passphrase.strip()
            if len(cleaned) < 6:
                raise ValueError("自定义加密密文/密钥长度至少 6 位。")
            salt_bytes = secrets.token_bytes(16)
            salt_b64 = base64.b64encode(salt_bytes).decode("ascii")
            new_key = derive_aes_key(cleaned, salt_bytes)
            pass_enc = settings.encrypt_secret(cleaned)
            key_changed = True

        eff_transport = (
            bool(transport_encryption_enabled)
            if transport_encryption_enabled is not None
            else bool(old_state["transport_encryption_enabled"])
        )
        eff_storage = (
            bool(storage_encryption_enabled)
            if storage_encryption_enabled is not None
            else bool(old_state["storage_encryption_enabled"])
        )

        if (eff_transport or eff_storage) and not new_key:
            raise ValueError("启用加密传输或加密存储前，请先设置自定义加密密文（至少 6 位）。")

        now_iso = utc_now_iso()
        new_cfg = {
            "transport_encryption_enabled": eff_transport,
            "storage_encryption_enabled": eff_storage,
            "salt_b64": salt_b64,
            "custom_passphrase_enc": pass_enc,
            "updated_at": now_iso,
        }

        # Atomically re-key / encrypt / decrypt sensitive DB fields on disk
        rekeyed_rows = 0
        path = self.db.resolve_db_path()
        self.db.connect().close()  # ensure schema initialized
        conn = sqlite3.connect(str(path), check_same_thread=False)
        try:
            if key_changed or eff_storage != old_state["storage_encryption_enabled"]:
                for table, cols in SENSITIVE_TABLE_COLUMNS.items():
                    col_csv = ", ".join(cols)
                    rows = conn.execute(f"SELECT id, {col_csv} FROM {table}").fetchall()
                    for r in rows:
                        rid = r[0]
                        updates: Dict[str, str] = {}
                        for idx, col in enumerate(cols):
                            raw_val = r[idx + 1]
                            if not isinstance(raw_val, str) or not raw_val:
                                continue
                            plain = (
                                self.decrypt_storage_value(raw_val, key_override=old_key)
                                if raw_val.startswith(ENC_PREFIX)
                                else raw_val
                            )
                            target_val = self.encrypt_storage_value(plain, key_override=new_key) if eff_storage else plain
                            if target_val != raw_val:
                                updates[col] = target_val
                        if updates:
                            set_clause = ", ".join(f"{c} = ?" for c in updates.keys())
                            conn.execute(
                                f"UPDATE {table} SET {set_clause} WHERE id = ?",
                                list(updates.values()) + [rid],
                            )
                            rekeyed_rows += 1

            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES ('security_config', ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (json.dumps(new_cfg, ensure_ascii=False), now_iso),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

        self.invalidate_cache()
        vault_logger.info(
            "Updated crypto config for user=%s (transport=%s, storage=%s, key_changed=%s, rekeyed_rows=%d)",
            get_current_user_id(),
            eff_transport,
            eff_storage,
            key_changed,
            rekeyed_rows,
        )
        out = self.get_public_config()
        out["rekeyed_rows"] = rekeyed_rows
        return out


crypto_vault = CryptoVault()
