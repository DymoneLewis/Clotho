from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.database import db, utc_now_iso

DEFAULT_RETENTION_DAYS = 14
MIN_RETENTION_DAYS = 1
MAX_RETENTION_DAYS = 90

ENTITY_META: Dict[str, Dict[str, str]] = {
    "task": {"table": "tasks", "label": "日程任务"},
    "goal": {"table": "goals", "label": "OKR 目标"},
    "draft": {"table": "plan_drafts", "label": "计划草案"},
    "review": {"table": "reviews", "label": "周期复盘"},
    "tag": {"table": "goal_tags", "label": "目标标签"},
}


def _parse_iso_utc(iso_str: str) -> Optional[datetime]:
    if not iso_str:
        return None
    try:
        s = iso_str.strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


class TrashService:
    def __init__(self, database=db) -> None:
        self.db = database

    def get_retention_days(self) -> int:
        raw = self.db.get_setting("trash_retention_days", DEFAULT_RETENTION_DAYS)
        try:
            val = int(raw)
        except (TypeError, ValueError):
            val = DEFAULT_RETENTION_DAYS
        return max(MIN_RETENTION_DAYS, min(MAX_RETENTION_DAYS, val))

    def set_retention_days(self, days: int) -> int:
        val = max(MIN_RETENTION_DAYS, min(MAX_RETENTION_DAYS, int(days)))
        self.db.set_setting("trash_retention_days", val)
        return val

    def _clear_tag_references(self, conn, year_key: str, tag_name: str, now: str) -> None:
        conn.execute(
            "UPDATE goals SET tag = '', updated_at = ? WHERE period_key LIKE ? AND tag = ?",
            (now, f"{year_key}%", tag_name),
        )
        conn.execute(
            """
            UPDATE key_results SET tag = '', updated_at = ?
            WHERE tag = ? AND goal_id IN (SELECT id FROM goals WHERE period_key LIKE ?)
            """,
            (now, tag_name, f"{year_key}%"),
        )

    def purge_expired_for_current_user(self) -> int:
        retention_days = self.get_retention_days()
        cutoff_dt = datetime.now(timezone.utc) - timedelta(days=retention_days)
        cutoff_iso = cutoff_dt.replace(microsecond=0).isoformat()
        now = utc_now_iso()
        purged = 0
        with self.db.session() as conn:
            # 1) Expired tags: clear goal/KR references before deleting
            exp_tags = conn.execute(
                "SELECT id, year_key, name FROM goal_tags WHERE deleted_at != '' AND deleted_at <= ?",
                (cutoff_iso,),
            ).fetchall()
            for t in exp_tags:
                self._clear_tag_references(conn, t["year_key"], t["name"], now)
                conn.execute("DELETE FROM goal_tags WHERE id = ?", (t["id"],))
                purged += 1

            # 2) Other soft-deleted entities
            for table in ("tasks", "goals", "plan_drafts", "reviews"):
                cur = conn.execute(
                    f"DELETE FROM {table} WHERE deleted_at != '' AND deleted_at <= ?",
                    (cutoff_iso,),
                )
                purged += cur.rowcount
        return purged

    def list_trash(self, entity_type: Optional[str] = None) -> Dict[str, Any]:
        self.purge_expired_for_current_user()
        retention_days = self.get_retention_days()
        now_utc = datetime.now(timezone.utc)
        items: List[Dict[str, Any]] = []
        counts: Dict[str, int] = {k: 0 for k in ENTITY_META.keys()}

        def _build_entry(etype: str, row_id: str, title: str, meta: str, deleted_at: str) -> Dict[str, Any]:
            dt = _parse_iso_utc(deleted_at) or now_utc
            exp_dt = dt + timedelta(days=retention_days)
            rem_sec = max(0.0, (exp_dt - now_utc).total_seconds())
            days_left = max(0, int((rem_sec + 86399) // 86400))
            return {
                "entity_type": etype,
                "entity_label": ENTITY_META[etype]["label"],
                "id": row_id,
                "title": title,
                "meta": meta,
                "deleted_at": deleted_at,
                "expires_at": exp_dt.replace(microsecond=0).isoformat(),
                "days_left": days_left,
            }

        with self.db.session() as conn:
            for r in conn.execute(
                "SELECT id, title, priority, scheduled_date, start_time, end_time, deleted_at FROM tasks WHERE deleted_at != '' ORDER BY deleted_at DESC"
            ).fetchall():
                counts["task"] += 1
                if not entity_type or entity_type == "task":
                    time_part = f"{r['scheduled_date']} {r['start_time']}-{r['end_time']}".strip(" -")
                    items.append(_build_entry("task", r["id"], r["title"], f"{r['priority']} · {time_part or '未排期'}", r["deleted_at"]))

            level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}
            for r in conn.execute(
                "SELECT id, title, level, period_key, progress, deleted_at FROM goals WHERE deleted_at != '' ORDER BY deleted_at DESC"
            ).fetchall():
                counts["goal"] += 1
                if not entity_type or entity_type == "goal":
                    items.append(
                        _build_entry("goal", r["id"], r["title"], f"{level_cn.get(r['level'], r['level'])} · {r['period_key']} · 进度 {r['progress']}%", r["deleted_at"])
                    )

            for r in conn.execute(
                "SELECT id, title, level, period_key, current_version, deleted_at FROM plan_drafts WHERE deleted_at != '' ORDER BY deleted_at DESC"
            ).fetchall():
                counts["draft"] += 1
                if not entity_type or entity_type == "draft":
                    items.append(
                        _build_entry("draft", r["id"], r["title"], f"{level_cn.get(r['level'], r['level'])}计划 · {r['period_key']} · v{r['current_version']}", r["deleted_at"])
                    )

            for r in conn.execute(
                "SELECT id, title, level, period_key, completion_rate, deleted_at FROM reviews WHERE deleted_at != '' ORDER BY deleted_at DESC"
            ).fetchall():
                counts["review"] += 1
                if not entity_type or entity_type == "review":
                    items.append(
                        _build_entry("review", r["id"], r["title"], f"{level_cn.get(r['level'], r['level'])}复盘 · {r['period_key']} · 完成率 {r['completion_rate']}%", r["deleted_at"])
                    )

            for r in conn.execute(
                "SELECT id, year_key, name, deleted_at FROM goal_tags WHERE deleted_at != '' ORDER BY deleted_at DESC"
            ).fetchall():
                counts["tag"] += 1
                if not entity_type or entity_type == "tag":
                    items.append(_build_entry("tag", r["id"], r["name"], f"{r['year_key']} 年目标标签", r["deleted_at"]))

        items.sort(key=lambda x: x["deleted_at"], reverse=True)
        counts["all"] = sum(v for k, v in counts.items() if k != "all")
        return {
            "retention_days": retention_days,
            "counts": counts,
            "items": items,
        }

    def get_item_detail(self, entity_type: str, entity_id: str) -> Dict[str, Any]:
        if entity_type not in ENTITY_META:
            raise ValueError("不支持的废弃对象类型。")
        table = ENTITY_META[entity_type]["table"]
        retention_days = self.get_retention_days()
        now_utc = datetime.now(timezone.utc)
        with self.db.session() as conn:
            row = conn.execute(f"SELECT * FROM {table} WHERE id = ? AND deleted_at != ''", (entity_id,)).fetchone()
            if not row:
                raise KeyError("未找到该废弃记录，可能已被还原或清理。")
            rec = dict(row)
            dt = _parse_iso_utc(rec.get("deleted_at", "")) or now_utc
            exp_dt = dt + timedelta(days=retention_days)
            rem_sec = max(0.0, (exp_dt - now_utc).total_seconds())
            days_left = max(0, int((rem_sec + 86399) // 86400))

            extra: Dict[str, Any] = {}
            if entity_type == "goal":
                extra["key_results"] = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                        (entity_id,),
                    ).fetchall()
                ]
            elif entity_type == "draft":
                ver = conn.execute(
                    "SELECT * FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1",
                    (entity_id,),
                ).fetchone()
                if ver:
                    vdict = dict(ver)
                    import json as _json
                    try:
                        vdict["structured"] = _json.loads(vdict.get("structured_json") or "{}")
                    except Exception:
                        vdict["structured"] = {}
                    extra["latest_version"] = vdict
            elif entity_type == "tag":
                extra["linked_krs"] = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT kr.id, kr.title, kr.progress, kr.weight, g.title AS goal_title, g.level, g.period_key
                        FROM key_results kr
                        JOIN goals g ON g.id = kr.goal_id
                        WHERE kr.tag = ? AND g.period_key LIKE ? AND g.deleted_at = ''
                        ORDER BY g.period_key DESC, kr.sort_order ASC
                        """,
                        (rec["name"], f"{rec['year_key']}%"),
                    ).fetchall()
                ]

        return {
            "entity_type": entity_type,
            "entity_label": ENTITY_META[entity_type]["label"],
            "id": entity_id,
            "deleted_at": rec.get("deleted_at", ""),
            "expires_at": exp_dt.replace(microsecond=0).isoformat(),
            "days_left": days_left,
            "retention_days": retention_days,
            "record": rec,
            **extra,
        }

    def restore_item(self, entity_type: str, entity_id: str) -> Dict[str, Any]:
        if entity_type not in ENTITY_META:
            raise ValueError("不支持的废弃对象类型。")
        table = ENTITY_META[entity_type]["table"]
        now = utc_now_iso()
        with self.db.session() as conn:
            row = conn.execute(f"SELECT * FROM {table} WHERE id = ? AND deleted_at != ''", (entity_id,)).fetchone()
            if not row:
                raise KeyError("未找到该废弃记录，可能已被还原或自动清理。")
            if entity_type == "tag":
                yk = row["year_key"]
                name = row["name"]
                active_rows = conn.execute(
                    "SELECT name FROM goal_tags WHERE year_key = ? AND deleted_at = ''",
                    (yk,),
                ).fetchall()
                active_names = [r["name"] for r in active_rows]
                if name in active_names:
                    raise ValueError(f"{yk} 年已存在同名活跃标签「{name}」，无法重复还原。")
                if len(active_names) >= 12:
                    raise ValueError(f"{yk} 年活跃标签已达 12 个上限，请先调整现有标签后再还原。")
            if entity_type == "review":
                conn.execute(f"UPDATE {table} SET deleted_at = '' WHERE id = ?", (entity_id,))
            else:
                conn.execute(f"UPDATE {table} SET deleted_at = '', updated_at = ? WHERE id = ?", (now, entity_id))
        return {"ok": True, "entity_type": entity_type, "id": entity_id}

    def purge_item(self, entity_type: str, entity_id: str) -> Dict[str, Any]:
        if entity_type not in ENTITY_META:
            raise ValueError("不支持的废弃对象类型。")
        table = ENTITY_META[entity_type]["table"]
        now = utc_now_iso()
        with self.db.session() as conn:
            row = conn.execute(f"SELECT * FROM {table} WHERE id = ? AND deleted_at != ''", (entity_id,)).fetchone()
            if not row:
                raise KeyError("未找到该废弃记录。")
            if entity_type == "tag":
                self._clear_tag_references(conn, row["year_key"], row["name"], now)
            conn.execute(f"DELETE FROM {table} WHERE id = ?", (entity_id,))
        return {"ok": True, "entity_type": entity_type, "id": entity_id}

    def purge_all(self) -> int:
        now = utc_now_iso()
        purged = 0
        with self.db.session() as conn:
            tags = conn.execute("SELECT id, year_key, name FROM goal_tags WHERE deleted_at != ''").fetchall()
            for t in tags:
                self._clear_tag_references(conn, t["year_key"], t["name"], now)
                conn.execute("DELETE FROM goal_tags WHERE id = ?", (t["id"],))
                purged += 1
            for table in ("tasks", "goals", "plan_drafts", "reviews"):
                cur = conn.execute(f"DELETE FROM {table} WHERE deleted_at != ''")
                purged += cur.rowcount
        return purged


trash_service = TrashService()
