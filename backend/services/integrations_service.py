from __future__ import annotations

import secrets
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx

from backend.config import settings
from backend.database import Database, db, get_current_user_id, user_db_context, utc_now_iso
from backend.services.export_service import export_service, safe_filename
from backend.services.runtime_logger import runtime_log_manager

int_logger = runtime_log_manager.get_logger("clotho.integrations")


def _ics_escape(text: str) -> str:
    return (
        str(text or "")
        .replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def _fold_ics_line(line: str) -> str:
    """Fold RFC 5545 lines cleanly at 74 chars."""
    if len(line) <= 74:
        return line
    parts = [line[:74]]
    rest = line[74:]
    while rest:
        parts.append(" " + rest[:73])
        rest = rest[73:]
    return "\r\n".join(parts)


class IntegrationsService:
    """User-configurable ecosystem integrations: Obsidian (Vault + URI) & Apple Calendar (ICS Feed + iCloud CalDAV)."""

    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db

    # ---------- Obsidian Integration ----------
    def get_obsidian_config(self) -> Dict[str, Any]:
        raw = self.db.get_setting("obsidian_config", {}) or {}
        return {
            "enabled": bool(raw.get("enabled", False)),
            "vault_name": str(raw.get("vault_name") or "").strip(),
            "vault_path": str(raw.get("vault_path") or "").strip(),
            "subfolder": str(raw.get("subfolder") or "Clotho").strip().strip("/\\") or "Clotho",
            "auto_sync": bool(raw.get("auto_sync", False)),
            "last_synced_at": str(raw.get("last_synced_at") or ""),
        }

    def save_obsidian_config(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        cur = self.get_obsidian_config()
        if "enabled" in patch and patch["enabled"] is not None:
            cur["enabled"] = bool(patch["enabled"])
        if "vault_name" in patch and patch["vault_name"] is not None:
            cur["vault_name"] = str(patch["vault_name"]).strip()[:120]
        if "vault_path" in patch and patch["vault_path"] is not None:
            cur["vault_path"] = str(patch["vault_path"]).strip()[:400]
        if "subfolder" in patch and patch["subfolder"] is not None:
            sub = str(patch["subfolder"]).strip().strip("/\\")
            if ".." in sub:
                raise ValueError("子目录路径不能包含 `..`。")
            cur["subfolder"] = sub or "Clotho"
        if "auto_sync" in patch and patch["auto_sync"] is not None:
            cur["auto_sync"] = bool(patch["auto_sync"])
        self.db.set_setting("obsidian_config", cur)
        int_logger.info("Saved Obsidian config user=%s enabled=%s vault=%s", get_current_user_id(), cur["enabled"], cur["vault_name"])
        return cur

    def sync_to_obsidian_vault(self) -> Dict[str, Any]:
        cfg = self.get_obsidian_config()
        if not cfg["enabled"]:
            raise ValueError("尚未启用 Obsidian 联动，请先开启开关。")
        vault_path_str = cfg["vault_path"]
        if not vault_path_str:
            raise ValueError("尚未填写 Obsidian Vault 本地/挂载目录路径；如果服务部署在云端，请使用下方的「Obsidian URI 写入」或「导出 Obsidian Vault 压缩包」。")
        base = Path(vault_path_str).expanduser().resolve()
        if not base.exists() or not base.is_dir():
            raise ValueError(f"指定的 Obsidian Vault 目录不存在或不可访问：{base}")

        target_root = (base / cfg["subfolder"]).resolve()
        if base not in target_root.parents and target_root != base:
            raise ValueError("非法的子目录路径。")
        target_root.mkdir(parents=True, exist_ok=True)

        snapshot = export_service.collect_user_snapshot()
        obs_files = export_service.build_obsidian_files(snapshot)
        written = 0
        for rel, content in obs_files.items():
            dest = (target_root / rel).resolve()
            if target_root not in dest.parents:
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(content, encoding="utf-8")
            written += 1

        cfg["last_synced_at"] = utc_now_iso()
        self.db.set_setting("obsidian_config", cfg)
        int_logger.info("Synced %d notes to Obsidian vault=%s", written, target_root)
        return {"ok": True, "written_files": written, "target_dir": str(target_root), "synced_at": cfg["last_synced_at"]}

    def build_obsidian_daily_uri(self, target_date: str) -> Dict[str, str]:
        cfg = self.get_obsidian_config()
        snapshot = export_service.collect_user_snapshot()
        day_tasks = [t for t in snapshot["tasks"] if t.get("scheduled_date") == target_date]
        obs_files = export_service.build_obsidian_files(
            {**snapshot, "tasks": day_tasks, "goals": snapshot["goals"], "drafts": [], "reviews": []},
            include_goals=False,
            include_drafts=False,
            include_reviews=False,
        )
        content = obs_files.get(f"02-Daily/{target_date}.md") or f"# {target_date} 日程记录\n\n- 暂无日程\n"
        rel_file = f"{cfg['subfolder']}/02-Daily/{target_date}"
        vault_param = f"vault={quote(cfg['vault_name'])}&" if cfg["vault_name"] else ""
        uri = f"obsidian://new?{vault_param}file={quote(rel_file)}&content={quote(content)}&overwrite=true"
        return {"uri": uri, "file": f"{rel_file}.md", "task_count": str(len(day_tasks))}

    # ---------- Apple Calendar Integration (ICS Live Subscription + iCloud CalDAV) ----------
    def get_apple_calendar_config(self, *, include_secret: bool = False) -> Dict[str, Any]:
        raw = self.db.get_setting("apple_calendar_config", {}) or {}
        token = str(raw.get("feed_token") or "").strip()
        if not token:
            token = secrets.token_urlsafe(24)
            raw = dict(raw)
            raw["feed_token"] = token
            self.db.set_setting("apple_calendar_config", raw)

        pw_enc = str(raw.get("caldav_password_enc") or "").strip()
        out: Dict[str, Any] = {
            "enabled": bool(raw.get("enabled", False)),
            "mode": raw.get("mode") if raw.get("mode") in ("ics_feed", "caldav", "both") else "ics_feed",
            "calendar_name": str(raw.get("calendar_name") or "Clotho 日程").strip() or "Clotho 日程",
            "feed_token": token,
            "user_id": get_current_user_id(),
            "include_done": bool(raw.get("include_done", False)),
            "caldav_url": str(raw.get("caldav_url") or "https://caldav.icloud.com").strip() or "https://caldav.icloud.com",
            "caldav_username": str(raw.get("caldav_username") or "").strip(),
            "has_caldav_password": bool(pw_enc),
            "last_synced_at": str(raw.get("last_synced_at") or ""),
        }
        if include_secret:
            out["caldav_password"] = settings.decrypt_secret(pw_enc) if pw_enc else ""
        return out

    def save_apple_calendar_config(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        raw = dict(self.db.get_setting("apple_calendar_config", {}) or {})
        if not raw.get("feed_token"):
            raw["feed_token"] = secrets.token_urlsafe(24)
        if "enabled" in patch and patch["enabled"] is not None:
            raw["enabled"] = bool(patch["enabled"])
        if patch.get("mode") in ("ics_feed", "caldav", "both"):
            raw["mode"] = patch["mode"]
        if "calendar_name" in patch and patch["calendar_name"] is not None:
            raw["calendar_name"] = str(patch["calendar_name"]).strip()[:80] or "Clotho 日程"
        if "include_done" in patch and patch["include_done"] is not None:
            raw["include_done"] = bool(patch["include_done"])
        if "caldav_url" in patch and patch["caldav_url"] is not None:
            url = str(patch["caldav_url"]).strip()
            if url and not (url.startswith("https://") or url.startswith("http://")):
                raise ValueError("CalDAV 地址必须以 https:// 开头。")
            raw["caldav_url"] = url or "https://caldav.icloud.com"
        if "caldav_username" in patch and patch["caldav_username"] is not None:
            raw["caldav_username"] = str(patch["caldav_username"]).strip()[:160]
        if "caldav_password" in patch and patch["caldav_password"] is not None:
            pw = str(patch["caldav_password"]).strip()
            if pw:
                raw["caldav_password_enc"] = settings.encrypt_secret(pw)
        self.db.set_setting("apple_calendar_config", raw)
        int_logger.info("Saved Apple Calendar config user=%s enabled=%s mode=%s", get_current_user_id(), raw.get("enabled"), raw.get("mode"))
        return self.get_apple_calendar_config(include_secret=False)

    def rotate_apple_feed_token(self) -> Dict[str, Any]:
        raw = dict(self.db.get_setting("apple_calendar_config", {}) or {})
        raw["feed_token"] = secrets.token_urlsafe(24)
        self.db.set_setting("apple_calendar_config", raw)
        int_logger.info("Rotated Apple Calendar ICS feed token for user=%s", get_current_user_id())
        return self.get_apple_calendar_config(include_secret=False)

    def build_ics_calendar(self, *, include_done: Optional[bool] = None) -> str:
        cfg = self.get_apple_calendar_config(include_secret=False)
        tz_name = str(self.db.get_setting("timezone", "Asia/Shanghai") or "Asia/Shanghai")
        inc_done = cfg["include_done"] if include_done is None else bool(include_done)

        with self.db.session() as conn:
            tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tasks WHERE status != 'cancelled' AND scheduled_date != '' ORDER BY scheduled_date ASC, start_time ASC"
                ).fetchall()
            ]

        now_stamp = datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")
        lines: List[str] = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Clotho//Weave Your Ideas Into Every Day//CN",
            "CALSCALE:GREGORIAN",
            "METHOD:PUBLISH",
            f"X-WR-CALNAME:{_ics_escape(cfg['calendar_name'])}",
            f"X-WR-TIMEZONE:{_ics_escape(tz_name)}",
            "REFRESH-INTERVAL;VALUE=DURATION:PT15M",
            "X-PUBLISHED-TTL:PT15M",
        ]

        for t in tasks:
            st = t.get("status") or "todo"
            if not inc_done and st in ("done", "deferred_done"):
                continue
            d_str = (t.get("scheduled_date") or "").strip()
            if len(d_str) != 10:
                continue
            try:
                day_dt = datetime.strptime(d_str, "%Y-%m-%d")
            except ValueError:
                continue

            uid = f"{t['id']}@clotho-server.top"
            summary_prefix = "✅ " if st in ("done", "deferred_done") else f"[{t.get('priority', 'P1')}] "
            summary = f"{summary_prefix}{t['title']}"
            desc_parts = []
            if (t.get("description") or "").strip():
                desc_parts.append(t["description"].strip())
            if (t.get("progress_note") or "").strip():
                desc_parts.append(f"进展：{t['progress_note'].strip()}")
            if (t.get("defer_reason") or "").strip():
                desc_parts.append(f"延期原因：{t['defer_reason'].strip()}")
            desc_text = "\n".join(desc_parts)

            lines.append("BEGIN:VEVENT")
            lines.append(f"UID:{uid}")
            lines.append(f"DTSTAMP:{now_stamp}")
            lines.append(_fold_ics_line(f"SUMMARY:{_ics_escape(summary)}"))
            if desc_text:
                lines.append(_fold_ics_line(f"DESCRIPTION:{_ics_escape(desc_text)}"))

            s_time = (t.get("start_time") or "").strip()
            e_time = (t.get("end_time") or "").strip()
            if s_time and ":" in s_time:
                try:
                    sh, sm = map(int, s_time.split(":")[:2])
                    start_dt = day_dt.replace(hour=sh, minute=sm)
                    if e_time and ":" in e_time:
                        eh, em = map(int, e_time.split(":")[:2])
                        end_dt = day_dt.replace(hour=eh, minute=em)
                        if end_dt <= start_dt:
                            end_dt = start_dt + timedelta(minutes=max(15, int(t.get("duration_minutes") or 30)))
                    else:
                        end_dt = start_dt + timedelta(minutes=max(15, int(t.get("duration_minutes") or 30)))
                    lines.append(f"DTSTART;TZID={tz_name}:{start_dt.strftime('%Y%m%dT%H%M%S')}")
                    lines.append(f"DTEND;TZID={tz_name}:{end_dt.strftime('%Y%m%dT%H%M%S')}")
                except ValueError:
                    lines.append(f"DTSTART;VALUE=DATE:{day_dt.strftime('%Y%m%d')}")
                    lines.append(f"DTEND;VALUE=DATE:{(day_dt + timedelta(days=1)).strftime('%Y%m%d')}")
            else:
                lines.append(f"DTSTART;VALUE=DATE:{day_dt.strftime('%Y%m%d')}")
                lines.append(f"DTEND;VALUE=DATE:{(day_dt + timedelta(days=1)).strftime('%Y%m%d')}")

            rem_mins = t.get("remind_before_minutes")
            if rem_mins is not None and st in ("todo", "in_progress"):
                m = max(0, int(rem_mins))
                lines.extend(
                    [
                        "BEGIN:VALARM",
                        "ACTION:DISPLAY",
                        _fold_ics_line(f"DESCRIPTION:{_ics_escape(summary)}"),
                        f"TRIGGER:-PT{m}M",
                        "END:VALARM",
                    ]
                )
            lines.append("END:VEVENT")

        lines.append("END:VCALENDAR")
        return "\r\n".join(lines) + "\r\n"

    def build_ics_for_feed_token(self, user_id: str, feed_token: str) -> Optional[str]:
        with user_db_context(user_id):
            cfg = self.get_apple_calendar_config(include_secret=False)
            if not cfg["enabled"]:
                return None
            if not feed_token or not secrets.compare_digest(cfg["feed_token"], feed_token):
                return None
            return self.build_ics_calendar()

    async def test_caldav_connection(self) -> Dict[str, Any]:
        cfg = self.get_apple_calendar_config(include_secret=True)
        if not cfg["caldav_username"] or not cfg["caldav_password"]:
            raise ValueError("请先填写 Apple ID 邮箱与 App 专用密码（在 appleid.apple.com 生成）。")
        url = cfg["caldav_url"].rstrip("/") + "/"
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.request(
                "PROPFIND",
                url,
                auth=(cfg["caldav_username"], cfg["caldav_password"]),
                headers={"Depth": "0", "Content-Type": "application/xml; charset=utf-8"},
                content=b'<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>',
            )
        if resp.status_code in (200, 207):
            return {"ok": True, "status_code": resp.status_code, "message": "iCloud CalDAV 连接认证成功！"}
        if resp.status_code in (401, 403):
            raise ValueError("CalDAV 认证失败，请确认填写的是 Apple ID 邮箱及在 appleid.apple.com 生成的「App 专用密码」。")
        raise ValueError(f"CalDAV 服务返回状态码 {resp.status_code}。")


integrations_service = IntegrationsService()
