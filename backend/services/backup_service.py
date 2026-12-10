from __future__ import annotations

import re
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from backend.database import Database, db, get_current_user_id, utc_now_iso
from backend.services.crypto_vault import crypto_vault
from backend.services.runtime_logger import runtime_log_manager

backup_logger = runtime_log_manager.get_logger("clotho.backup")

_SAFE_BACKUP_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]+\.(?:db|db\.enc)$")
_VALID_DOW = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


class BackupService:
    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db

    def _user_backup_dir(self, user_id: Optional[str] = None) -> Path:
        uid = re.sub(r"[^a-zA-Z0-9_-]", "", (user_id or get_current_user_id()).strip()) or "usr_owner"
        bdir = self.db.db_path.parent / "backups" / uid
        bdir.mkdir(parents=True, exist_ok=True)
        return bdir

    def get_config(self) -> Dict[str, Any]:
        raw = self.db.get_setting("backup_config", {}) or {}
        return {
            "enabled": bool(raw.get("enabled", True)),
            "frequency": raw.get("frequency") if raw.get("frequency") in ("daily", "weekly") else "daily",
            "day_of_week": raw.get("day_of_week") if raw.get("day_of_week") in _VALID_DOW else "sun",
            "hour": max(0, min(23, int(raw.get("hour", 3)))),
            "minute": max(0, min(59, int(raw.get("minute", 0)))),
            "retain_count": max(1, min(90, int(raw.get("retain_count", 14)))),
            "encrypt_backup": bool(raw.get("encrypt_backup", False)),
            "last_backup_at": str(raw.get("last_backup_at") or ""),
            "last_scheduled_slot": str(raw.get("last_scheduled_slot") or ""),
        }

    def save_config(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        cur = self.get_config()
        if "enabled" in patch and patch["enabled"] is not None:
            cur["enabled"] = bool(patch["enabled"])
        if patch.get("frequency") in ("daily", "weekly"):
            cur["frequency"] = patch["frequency"]
        if patch.get("day_of_week") in _VALID_DOW:
            cur["day_of_week"] = patch["day_of_week"]
        if "hour" in patch and patch["hour"] is not None:
            cur["hour"] = max(0, min(23, int(patch["hour"])))
        if "minute" in patch and patch["minute"] is not None:
            cur["minute"] = max(0, min(59, int(patch["minute"])))
        if "retain_count" in patch and patch["retain_count"] is not None:
            cur["retain_count"] = max(1, min(90, int(patch["retain_count"])))
        if "encrypt_backup" in patch and patch["encrypt_backup"] is not None:
            enc_flag = bool(patch["encrypt_backup"])
            if enc_flag and not crypto_vault.get_active_key():
                raise ValueError("启用加密备份前，请先在「安全与加密」中设置自定义加密密文。")
            cur["encrypt_backup"] = enc_flag
        self.db.set_setting("backup_config", cur)
        backup_logger.info(
            "Updated backup config for user=%s: enabled=%s %s %02d:%02d retain=%d encrypt=%s",
            get_current_user_id(),
            cur["enabled"],
            cur["frequency"],
            cur["hour"],
            cur["minute"],
            cur["retain_count"],
            cur["encrypt_backup"],
        )
        return cur

    def run_backup(self, *, trigger: str = "manual", encrypt_override: Optional[bool] = None) -> Dict[str, Any]:
        cfg = self.get_config()
        uid = get_current_user_id()
        src_path = self.db.resolve_db_path(uid)
        self.db.connect().close()  # ensure DB exists

        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        try:
            now_local = datetime.now(ZoneInfo(tz_name))
        except Exception:
            now_local = datetime.now()
        stamp = now_local.strftime("%Y%m%d_%H%M%S")
        bdir = self._user_backup_dir(uid)

        use_enc = cfg["encrypt_backup"] if encrypt_override is None else bool(encrypt_override)
        if use_enc and not crypto_vault.get_active_key():
            raise ValueError("启用加密备份前，请先在「安全与加密」中设置自定义加密密文。")

        # Use SQLite online backup API so WAL databases are snapshotted atomically without corruption
        with tempfile.NamedTemporaryFile(dir=str(bdir), prefix=".tmp_bkp_", suffix=".db", delete=False) as tmp:
            tmp_path = Path(tmp.name)

        src_conn = sqlite3.connect(str(src_path), check_same_thread=False)
        dst_conn = sqlite3.connect(str(tmp_path), check_same_thread=False)
        try:
            src_conn.backup(dst_conn)
            dst_conn.commit()
        finally:
            dst_conn.close()
            src_conn.close()

        try:
            if use_enc:
                filename = f"clotho_{uid}_{stamp}.db.enc"
                final_path = bdir / filename
                enc_payload = crypto_vault.encrypt_bytes_for_backup(tmp_path.read_bytes())
                final_path.write_bytes(enc_payload)
                tmp_path.unlink(missing_ok=True)
            else:
                filename = f"clotho_{uid}_{stamp}.db"
                final_path = bdir / filename
                tmp_path.replace(final_path)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

        # Enforce retention count
        pruned = self._prune_old_backups(bdir, cfg["retain_count"])

        cfg["last_backup_at"] = utc_now_iso()
        if trigger == "scheduled":
            cfg["last_scheduled_slot"] = now_local.strftime("%Y-%m-%d %H:%M")
        self.db.set_setting("backup_config", cfg)

        size_bytes = final_path.stat().st_size
        backup_logger.info(
            "Database backup completed user=%s trigger=%s file=%s size=%d encrypted=%s pruned=%d",
            uid,
            trigger,
            filename,
            size_bytes,
            use_enc,
            pruned,
        )
        return {
            "filename": filename,
            "size_bytes": size_bytes,
            "encrypted": use_enc,
            "trigger": trigger,
            "created_at": cfg["last_backup_at"],
            "pruned_count": pruned,
        }

    def _prune_old_backups(self, bdir: Path, retain_count: int) -> int:
        files = sorted(
            [p for p in bdir.iterdir() if p.is_file() and _SAFE_BACKUP_NAME_RE.match(p.name)],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        pruned = 0
        for old in files[retain_count:]:
            try:
                old.unlink()
                pruned += 1
            except OSError:
                pass
        return pruned

    def list_backups(self) -> List[Dict[str, Any]]:
        bdir = self._user_backup_dir()
        files = sorted(
            [p for p in bdir.iterdir() if p.is_file() and _SAFE_BACKUP_NAME_RE.match(p.name)],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        out: List[Dict[str, Any]] = []
        for p in files:
            st = p.stat()
            out.append(
                {
                    "filename": p.name,
                    "size_bytes": st.st_size,
                    "encrypted": p.name.endswith(".enc"),
                    "modified_at": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
                }
            )
        return out

    def resolve_backup_file(self, filename: str) -> Path:
        name = (filename or "").strip()
        if not _SAFE_BACKUP_NAME_RE.match(name) or "/" in name or "\\" in name or ".." in name:
            raise ValueError("非法的备份文件名。")
        bdir = self._user_backup_dir().resolve()
        target = (bdir / name).resolve()
        if target.parent != bdir or not target.exists():
            raise FileNotFoundError("未找到指定的备份文件。")
        return target

    def delete_backup(self, filename: str) -> bool:
        target = self.resolve_backup_file(filename)
        target.unlink()
        backup_logger.info("Deleted backup file user=%s file=%s", get_current_user_id(), filename)
        return True

    def maybe_run_scheduled_backup_for_current_user(self) -> Optional[Dict[str, Any]]:
        cfg = self.get_config()
        if not cfg["enabled"]:
            return None
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        try:
            now_local = datetime.now(ZoneInfo(tz_name))
        except Exception:
            now_local = datetime.now()

        if now_local.hour != cfg["hour"] or now_local.minute != cfg["minute"]:
            return None
        if cfg["frequency"] == "weekly":
            dow_map = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
            if dow_map[now_local.weekday()] != cfg["day_of_week"]:
                return None

        slot = now_local.strftime("%Y-%m-%d %H:%M")
        if cfg.get("last_scheduled_slot") == slot:
            return None

        return self.run_backup(trigger="scheduled")


backup_service = BackupService()
