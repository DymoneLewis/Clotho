from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend import database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.router_helpers import try_notion
from backend.services.execution_log_service import (
    attach_execution_logs_to_tasks,
    create_execution_logs,
    delete_execution_log,
    list_execution_logs_by_range,
    list_task_execution_logs,
    update_execution_log,
)
from backend.services.notifier import notifier
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import get_local_now
from backend.services.sop_utils import parse_hhmm
from backend.services.task_lifecycle_service import (
    build_continuation_title,
    expire_overdue_todo_tasks,
    is_completion_mismatched_with_plan,
)
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["tasks"], dependencies=[Depends(require_auth)])


VALID_RECURRENCE_RULES = ("", "daily", "weekdays", "weekends", "weekly")
VALID_SCHEDULE_MODES = ("exact", "loose")
VALID_TASK_KINDS = ("must", "goal_advance", "optional", "maintenance")


def _normalize_depends_on(raw: Any) -> List[str]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except Exception:
            raw = []
    if not isinstance(raw, list):
        return []
    out: List[str] = []
    seen = set()
    for x in raw:
        s = str(x or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out[:12]


def _normalize_sub_items(raw: Any) -> List[Dict[str, Any]]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except Exception:
            raw = []
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    for item in raw:
        if isinstance(item, str):
            t = item.strip()
            if t:
                out.append({"id": new_id("si"), "title": t[:160], "done": False})
        elif isinstance(item, dict):
            t = str(item.get("title") or "").strip()
            if not t:
                continue
            sid = str(item.get("id") or "").strip() or new_id("si")
            out.append({"id": sid, "title": t[:160], "done": bool(item.get("done", False))})
    return out[:30]


def _serialize_task_row(row: Any) -> Dict[str, Any]:
    d = dict(row)
    d["recurrence_rule"] = str(d.get("recurrence_rule") or "")
    d["recurrence_series_id"] = str(d.get("recurrence_series_id") or "")
    d["recurrence_end_date"] = str(d.get("recurrence_end_date") or "")
    d["schedule_mode"] = d.get("schedule_mode") if d.get("schedule_mode") in VALID_SCHEDULE_MODES else "exact"
    d["time_slot_label"] = str(d.get("time_slot_label") or "")
    d["sub_items"] = _normalize_sub_items(d.get("sub_items_json") or "[]")
    d["cognitive_load"] = str(d.get("cognitive_load") or "")
    d["due_date"] = str(d.get("due_date") or "")
    tk = str(d.get("task_kind") or "goal_advance").strip().lower()
    d["task_kind"] = tk if tk in VALID_TASK_KINDS else "goal_advance"
    d["allow_split"] = bool(int(d.get("allow_split") or 0))
    d["depends_on"] = _normalize_depends_on(d.get("depends_on_json") or "[]")
    d["is_fixed_event"] = bool(int(d.get("is_fixed_event") or 0))
    d["is_all_day"] = bool(int(d.get("is_all_day") or 0))
    d["progress_pct"] = max(0, min(100, int(d.get("progress_pct") or 0)))
    d["next_action"] = str(d.get("next_action") or "")
    return d


def _matches_recurrence(rule: str, origin_dt: date, target_dt: date) -> bool:
    if target_dt < origin_dt:
        return False
    if rule == "daily":
        return True
    if rule == "weekdays":
        return target_dt.weekday() < 5
    if rule == "weekends":
        return target_dt.weekday() >= 5
    if rule == "weekly":
        return target_dt.weekday() == origin_dt.weekday()
    return False


def _ensure_recurring_tasks_for_range(conn: Any, start_str: str, end_str: str) -> None:
    """Materialize recurring task occurrences on-demand within [start_str, end_str] (max 62 days)."""
    try:
        d_start = datetime.strptime(start_str[:10], "%Y-%m-%d").date()
        d_end = datetime.strptime(end_str[:10], "%Y-%m-%d").date()
    except ValueError:
        return
    if d_end < d_start:
        return
    if (d_end - d_start).days > 62:
        d_end = d_start + timedelta(days=62)

    series_rows = conn.execute(
        """
        SELECT * FROM tasks
        WHERE recurrence_rule != ''
          AND recurrence_series_id != ''
          AND deleted_at = ''
          AND status != 'cancelled'
          AND scheduled_date != ''
        ORDER BY scheduled_date DESC, updated_at DESC
        """
    ).fetchall()
    if not series_rows:
        return

    # Pick latest template row & earliest origin date per recurrence_series_id
    templates: Dict[str, Dict[str, Any]] = {}
    origin_dates: Dict[str, date] = {}
    for r in series_rows:
        sid = r["recurrence_series_id"]
        if sid not in templates:
            templates[sid] = dict(r)
        try:
            rd = datetime.strptime(str(r["scheduled_date"])[:10], "%Y-%m-%d").date()
            if sid not in origin_dates or rd < origin_dates[sid]:
                origin_dates[sid] = rd
        except ValueError:
            continue

    existing_pairs = {
        (r["recurrence_series_id"], r["scheduled_date"])
        for r in conn.execute(
            """
            SELECT recurrence_series_id, scheduled_date FROM tasks
            WHERE recurrence_series_id != ''
              AND scheduled_date >= ? AND scheduled_date <= ?
            """,
            (d_start.isoformat(), d_end.isoformat()),
        ).fetchall()
    }

    now_iso = utc_now_iso()
    for sid, tpl in templates.items():
        rule = str(tpl.get("recurrence_rule") or "").strip()
        if rule not in ("daily", "weekdays", "weekends", "weekly"):
            continue
        origin_dt = origin_dates.get(sid)
        if not origin_dt:
            continue
        end_limit: Optional[date] = None
        raw_end = str(tpl.get("recurrence_end_date") or "").strip()
        if raw_end:
            try:
                end_limit = datetime.strptime(raw_end[:10], "%Y-%m-%d").date()
            except ValueError:
                end_limit = None

        # Reset sub_items done flags for fresh daily occurrences
        tpl_subs = _normalize_sub_items(tpl.get("sub_items_json") or "[]")
        fresh_subs_json = json.dumps(
            [{"id": new_id("si"), "title": s["title"], "done": False} for s in tpl_subs],
            ensure_ascii=False,
        )

        cur = max(d_start, origin_dt)
        stop = min(d_end, end_limit) if end_limit else d_end
        while cur <= stop:
            cur_iso = cur.isoformat()
            if (sid, cur_iso) not in existing_pairs and _matches_recurrence(rule, origin_dt, cur):
                new_tid = new_id("tsk")
                rem_before = tpl.get("remind_before_minutes")
                rem_at = compute_remind_at(cur_iso, tpl.get("start_time") or "", rem_before) if rem_before is not None else ""
                conn.execute(
                    """
                    INSERT INTO tasks (
                        id, title, description, priority, plan_level, scheduled_date,
                        start_time, end_time, duration_minutes, remind_before_minutes,
                        remind_at, reminder_sent_at, status, is_locked, defer_reason,
                        progress_note, completed_at, deleted_at,
                        recurrence_rule, recurrence_series_id, recurrence_end_date,
                        schedule_mode, time_slot_label, sub_items_json,
                        goal_id, notion_page_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', '', '', '', ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
                    """,
                    (
                        new_tid,
                        tpl["title"],
                        tpl.get("description") or "",
                        tpl.get("priority") or "P1",
                        tpl.get("plan_level") or "day",
                        cur_iso,
                        tpl.get("start_time") or "",
                        tpl.get("end_time") or "",
                        int(tpl.get("duration_minutes") or 45),
                        rem_before,
                        rem_at,
                        int(tpl.get("is_locked") or 0),
                        rule,
                        sid,
                        raw_end,
                        tpl.get("schedule_mode") or "exact",
                        tpl.get("time_slot_label") or "",
                        fresh_subs_json,
                        tpl.get("goal_id"),
                        now_iso,
                        now_iso,
                    ),
                )
                existing_pairs.add((sid, cur_iso))
            cur += timedelta(days=1)


# ---------- Tasks ----------
class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    priority: str = Field(default="P1", pattern="^(P0|P1|P2)$")
    plan_level: str = Field(default="day", pattern="^(day|week|month|year)$")
    scheduled_date: str = ""
    start_time: str = ""
    end_time: str = ""
    duration_minutes: int = Field(default=45, ge=5, le=720)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: str = ""
    progress_note: str = ""
    completed_at: str = ""
    is_locked: bool = False
    goal_id: Optional[str] = None
    recurrence_rule: str = Field(default="", pattern="^(|daily|weekdays|weekends|weekly)$")
    recurrence_end_date: str = ""
    schedule_mode: str = Field(default="exact", pattern="^(exact|loose)$")
    time_slot_label: str = ""
    sub_items: List[Dict[str, Any]] = Field(default_factory=list)
    cognitive_load: str = Field(default="", pattern="^(|low|medium|high)$")
    due_date: str = ""
    task_kind: str = Field(default="goal_advance", pattern="^(must|goal_advance|optional|maintenance)$")
    allow_split: bool = False
    depends_on: List[str] = Field(default_factory=list)
    is_fixed_event: bool = False
    is_all_day: bool = False
    progress_pct: int = Field(default=0, ge=0, le=100)
    next_action: str = ""
    sync_targets: Optional[List[str]] = None


class TaskParseRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    default_date: str = ""
    reference_date: str = ""


class TaskPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    plan_level: Optional[str] = None
    scheduled_date: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = None
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    remind_at: Optional[str] = None
    clear_reminder: bool = False
    status: Optional[str] = None
    is_locked: Optional[bool] = None
    defer_reason: Optional[str] = None
    progress_note: Optional[str] = None
    completed_at: Optional[str] = None
    goal_id: Optional[str] = None
    recurrence_rule: Optional[str] = Field(default=None, pattern="^(|daily|weekdays|weekends|weekly)$")
    recurrence_end_date: Optional[str] = None
    apply_to_series: bool = False
    schedule_mode: Optional[str] = Field(default=None, pattern="^(exact|loose)$")
    time_slot_label: Optional[str] = None
    sub_items: Optional[List[Dict[str, Any]]] = None
    cognitive_load: Optional[str] = Field(default=None, pattern="^(|low|medium|high)$")
    due_date: Optional[str] = None
    task_kind: Optional[str] = Field(default=None, pattern="^(must|goal_advance|optional|maintenance)$")
    allow_split: Optional[bool] = None
    depends_on: Optional[List[str]] = None
    is_fixed_event: Optional[bool] = None
    is_all_day: Optional[bool] = None
    progress_pct: Optional[int] = Field(default=None, ge=0, le=100)
    next_action: Optional[str] = None
    continue_date: Optional[str] = None
    continue_start_time: Optional[str] = None
    continue_end_time: Optional[str] = None
    auto_classify_completion: bool = True
    sync_notion: bool = False
    sync_targets: Optional[List[str]] = None


class LooseCheckinRequest(BaseModel):
    sub_items: List[Dict[str, Any]] = Field(default_factory=list)
    quick_tag: str = ""
    note: str = ""
    carry_over_unfinished: bool = False


def normalize_completed_at(val: str) -> str:
    raw = (val or "").strip().replace("T", " ")[:16]
    if not raw:
        return ""
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw, fmt)
            return dt.strftime("%Y-%m-%d %H:%M") if fmt == "%Y-%m-%d %H:%M" else dt.strftime("%Y-%m-%d 00:00")
        except ValueError:
            continue
    raise HTTPException(status_code=400, detail="实际完成时间格式无效，请使用 YYYY-MM-DD HH:MM。")


def compute_remind_at(
    scheduled_date: str,
    start_time: str = "",
    remind_before_minutes: Optional[int] = None,
    custom_remind_at: str = "",
) -> str:
    """Compute local reminder wall-clock string 'YYYY-MM-DD HH:MM' from preset lead minutes or custom time."""
    custom = (custom_remind_at or "").strip().replace("T", " ")[:16]
    if custom:
        try:
            dt = datetime.strptime(custom, "%Y-%m-%d %H:%M")
            return dt.strftime("%Y-%m-%d %H:%M")
        except ValueError:
            raise HTTPException(status_code=400, detail="自定义提醒时间格式无效，请使用 YYYY-MM-DD HH:MM。")

    if remind_before_minutes is not None and remind_before_minutes >= 0 and scheduled_date:
        anchor_time = (start_time or "").strip() or "09:00"
        try:
            anchor = datetime.strptime(f"{scheduled_date.strip()} {anchor_time}", "%Y-%m-%d %H:%M")
        except ValueError:
            return ""
        target = anchor - timedelta(minutes=int(remind_before_minutes))
        return target.strftime("%Y-%m-%d %H:%M")
    return ""


@router.get("/tasks")
def list_tasks(
    scheduled_date: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    status: Optional[str] = None,
):
    expire_overdue_todo_tasks()
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if scheduled_date:
        clauses.append("scheduled_date = ?")
        params.append(scheduled_date)
    if date_from:
        clauses.append("scheduled_date >= ?")
        params.append(date_from)
    if date_to:
        clauses.append("scheduled_date <= ?")
        params.append(date_to)
    if status:
        clauses.append("status = ?")
        params.append(status)
    else:
        clauses.append("status != 'cancelled'")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _db_mod.db.session() as conn:
        if scheduled_date:
            _ensure_recurring_tasks_for_range(conn, scheduled_date, scheduled_date)
        elif date_from and date_to:
            _ensure_recurring_tasks_for_range(conn, date_from, date_to)
        rows = conn.execute(
            f"SELECT * FROM tasks {where} ORDER BY scheduled_date ASC, CASE WHEN start_time = '' THEN '99:99' ELSE start_time END ASC, priority ASC",
            params,
        ).fetchall()
        tasks_out = [_serialize_task_row(r) for r in rows]
        attach_execution_logs_to_tasks(tasks_out, conn=conn)
    return {"tasks": tasks_out}


async def _execute_task_sync_targets(
    task_id: str,
    eff_date: str,
    sync_targets: Optional[List[str]],
    *,
    legacy_sync_notion: bool = False,
) -> Dict[str, Any]:
    notion_synced = False
    warning: Optional[str] = None
    sync_results: Dict[str, Any] = {}
    cfg = notion_sync.get_config(include_token=False)

    if sync_targets is not None:
        from backend.services.integrations_service import integrations_service

        targets = [str(t).strip().lower() for t in sync_targets if str(t).strip()]
        if "notion" in targets:
            if cfg["enabled"] and cfg["has_token"]:
                try:
                    page_id = await notion_sync.sync_task(task_id)
                    notion_synced = bool(page_id)
                    sync_results["notion"] = {"synced": notion_synced}
                except Exception as exc:
                    warning = str(exc)
                    sync_results["notion"] = {"synced": False, "warning": warning}
            else:
                sync_results["notion"] = {"synced": False, "warning": "Notion 尚未完成配置"}

        if "obsidian" in targets:
            obs_cfg = integrations_service.get_obsidian_config()
            if obs_cfg["enabled"] and obs_cfg["vault_path"]:
                try:
                    obs_res = integrations_service.sync_to_obsidian_vault()
                    sync_results["obsidian"] = {
                        "synced": True,
                        "mode": "vault_dir",
                        "written_files": obs_res.get("written_files", 0),
                    }
                except Exception as exc:
                    sync_results["obsidian"] = {"synced": False, "warning": str(exc)}
            elif obs_cfg["enabled"] and obs_cfg["vault_name"]:
                try:
                    target_day = eff_date or get_local_now(_db_mod.db.get_setting("timezone", "Asia/Shanghai")).strftime("%Y-%m-%d")
                    uri_res = integrations_service.build_obsidian_daily_uri(target_day)
                    sync_results["obsidian"] = {"synced": True, "mode": "uri", "uri": uri_res.get("uri", "")}
                except Exception as exc:
                    sync_results["obsidian"] = {"synced": False, "warning": str(exc)}
            else:
                sync_results["obsidian"] = {"synced": False, "warning": "Obsidian 尚未完成配置"}

        if "apple_calendar" in targets:
            ac_cfg = integrations_service.get_apple_calendar_config(include_secret=False)
            ac_ready = bool(
                ac_cfg["enabled"]
                and (
                    ac_cfg["mode"] in ("ics_feed", "both")
                    or (ac_cfg["caldav_username"] and ac_cfg["has_caldav_password"])
                )
            )
            if ac_ready:
                raw_ac = dict(_db_mod.db.get_setting("apple_calendar_config", {}) or {})
                raw_ac["last_synced_at"] = utc_now_iso()
                _db_mod.db.set_setting("apple_calendar_config", raw_ac)
                sync_results["apple_calendar"] = {"synced": True, "mode": ac_cfg["mode"]}
            else:
                sync_results["apple_calendar"] = {"synced": False, "warning": "苹果日历尚未完成配置"}
    elif cfg["enabled"] and (cfg["auto_sync"] or legacy_sync_notion):
        try:
            page_id = await notion_sync.sync_task(task_id)
            notion_synced = bool(page_id)
            sync_results["notion"] = {"synced": notion_synced}
        except Exception as exc:
            warning = str(exc)
            sync_results["notion"] = {"synced": False, "warning": warning}

    return {
        "notion_synced": notion_synced,
        "notion_warning": warning,
        "sync_results": sync_results,
    }


def _heuristic_parse_natural_task(text: str, base_date: date) -> Dict[str, Any]:
    raw = text.strip()
    sched_date = base_date
    if "后天" in raw:
        sched_date = base_date + timedelta(days=2)
    elif "明天" in raw:
        sched_date = base_date + timedelta(days=1)
    else:
        dm = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", raw)
        if dm:
            try:
                sched_date = date(int(dm.group(1)), int(dm.group(2)), int(dm.group(3)))
            except ValueError:
                pass

    priority = "P1"
    if re.search(r"(?<![A-Za-z0-9])P0(?![A-Za-z0-9])|最高优|高优|紧急|必须|核心", raw, re.IGNORECASE):
        priority = "P0"
    elif re.search(r"(?<![A-Za-z0-9])P2(?![A-Za-z0-9])|低优|顺延|有空", raw, re.IGNORECASE):
        priority = "P2"

    recur = ""
    if re.search(r"每天|每日", raw):
        recur = "daily"
    elif re.search(r"工作日|周一到周五|周一至周五", raw):
        recur = "weekdays"
    elif re.search(r"每周末|周末", raw):
        recur = "weekends"
    elif re.search(r"每周", raw):
        recur = "weekly"

    start_time = ""
    end_time = ""
    slot_label = ""
    is_loose = bool(re.search(r"松散|大块|弹性|批量|几件事", raw))

    # Match explicit time range like 14:00-17:00 or 下午2点到5点
    hm_range = re.search(r"(\d{1,2}):(\d{2})\s*(?:-|–|~|到|至)\s*(\d{1,2}):(\d{2})", raw)
    cn_range = re.search(r"(上午|下午|晚上|晚间)?\s*(\d{1,2})\s*点(?:(\d{1,2})分?|半)?\s*(?:-|–|~|到|至)\s*(上午|下午|晚上|晚间)?\s*(\d{1,2})\s*点(?:(\d{1,2})分?|半)?", raw)
    if hm_range:
        sh, sm, eh, em = int(hm_range.group(1)), int(hm_range.group(2)), int(hm_range.group(3)), int(hm_range.group(4))
        if 0 <= sh <= 23 and 0 <= eh <= 23:
            start_time = f"{sh:02d}:{sm:02d}"
            end_time = f"{eh:02d}:{em:02d}"
    elif cn_range:
        p1, sh_s, sm_s, p2, eh_s, em_s = cn_range.groups()
        sh, eh = int(sh_s), int(eh_s)
        sm = 30 if "半" in cn_range.group(0).split("到")[0] else int(sm_s or 0)
        em = 30 if ("半" in cn_range.group(0) and not em_s and cn_range.group(0).endswith("半")) else int(em_s or 0)
        if p1 in ("下午", "晚上", "晚间") and sh < 12:
            sh += 12
        if (p2 or p1) in ("下午", "晚上", "晚间") and eh < 12:
            eh += 12
        if eh <= sh and eh < 12:
            eh += 12
        if 0 <= sh <= 23 and 0 <= eh <= 23 and eh > sh:
            start_time = f"{sh:02d}:{sm:02d}"
            end_time = f"{eh:02d}:{em:02d}"
        if p1:
            slot_label = "晚间" if p1 in ("晚上", "晚间") else p1

    if not start_time:
        if "上午" in raw or "早上" in raw:
            slot_label = "上午"
            start_time, end_time = ("09:00", "12:00") if is_loose else ("09:30", "10:30")
        elif "下午" in raw:
            slot_label = "下午"
            start_time, end_time = ("14:00", "18:00") if is_loose else ("14:00", "15:00")
        elif "晚上" in raw or "晚间" in raw:
            slot_label = "晚间"
            start_time, end_time = ("19:00", "22:00") if is_loose else ("20:00", "21:00")
        else:
            start_time, end_time = "09:30", "10:30"

    sub_items: List[Dict[str, Any]] = []
    if is_loose:
        colon_m = re.search(r"[：:]\s*(.+)$", raw)
        candidate = colon_m.group(1) if colon_m else raw
        candidate = re.sub(r"(P[012]|每天|工作日|周末|每周|重复|松散排布|松散安排|松散)", "", candidate, flags=re.IGNORECASE)
        pieces = [p.strip(" ，,。.;；") for p in re.split(r"[、，,;；\n]", candidate) if p.strip(" ，,。.;；")]
        if len(pieces) >= 2:
            sub_items = [{"id": new_id("si"), "title": p[:120], "done": False} for p in pieces[:10]]

    # Clean concise title
    clean_title = re.sub(
        r"(今天|明天|后天|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}:\d{2}\s*[-–~到至]\s*\d{1,2}:\d{2}|(上午|下午|晚上|晚间)?\s*\d{1,2}\s*点(半|\d{1,2}分?)?\s*[-–~到至]\s*(上午|下午|晚上|晚间)?\s*\d{1,2}\s*点(半|\d{1,2}分?)?|每天重复|每日重复|每天|工作日重复|每周末重复|每周重复|松散安排|松散排布|锁定时段|锁定该?时间块|固定时段|(?<![A-Za-z0-9])P[012](?:最高优|高优|重要|常规|低优)?(?![A-Za-z0-9]))",
        " ",
        raw,
        flags=re.IGNORECASE,
    )
    clean_title = re.sub(r"^[\s，,：:；;、]+|[\s，,：:；;、]+$", "", clean_title)
    clean_title = re.sub(r"\s{2,}", " ", clean_title).strip()
    if len(clean_title) > 48:
        clean_title = clean_title[:48].rstrip("，,、 ")
    if not clean_title:
        clean_title = f"{slot_label or '今日'}专注时段" if is_loose else raw[:40]

    is_locked = bool(re.search(r"锁定|固定|不可移动", raw))
    s_m = parse_hhmm(start_time) or 570
    e_m = parse_hhmm(end_time) or (s_m + 60)
    dur = max(15, e_m - s_m) if e_m > s_m else 60
    return {
        "title": clean_title,
        "description": raw if raw != clean_title else "",
        "priority": priority,
        "scheduled_date": sched_date.isoformat(),
        "start_time": start_time,
        "end_time": end_time,
        "duration_minutes": dur,
        "is_locked": is_locked,
        "schedule_mode": "loose" if is_loose else "exact",
        "time_slot_label": slot_label if is_loose else "",
        "sub_items": sub_items,
        "recurrence_rule": recur,
        "goal_id": None,
        "source": "heuristic",
    }


@router.post("/tasks/parse-natural")
async def parse_natural_task(payload: TaskParseRequest):
    """Parse a natural-language sentence into structured Create Task form fields (AI-first with smart heuristic fallback)."""
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    today_dt = get_local_now(tz_name).date()
    base_dt = today_dt
    ref_raw = (payload.default_date or payload.reference_date or "").strip()
    if ref_raw:
        try:
            base_dt = datetime.strptime(ref_raw[:10], "%Y-%m-%d").date()
        except ValueError:
            base_dt = today_dt

    fallback = _heuristic_parse_natural_task(payload.text, base_dt)

    with _db_mod.db.session() as conn:
        goals = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, level, tag FROM goals WHERE status = 'active' AND deleted_at = '' AND is_draft = 0 ORDER BY updated_at DESC LIMIT 20"
            ).fetchall()
        ]

    from backend.services.llm_router import llm_router

    def _extract_json_obj(raw_txt: str) -> Optional[Dict[str, Any]]:
        s = str(raw_txt or "").strip()
        if not s:
            return None
        fenced = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", s)
        if fenced:
            s = fenced.group(1)
        start_i = s.find("{")
        end_i = s.rfind("}")
        if start_i != -1 and end_i > start_i:
            try:
                obj = json.loads(s[start_i : end_i + 1])
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None
        return None

    goals_brief = "\n".join(f"- id={g['id']} [{g['level']}] {g['title']} (tag={g.get('tag') or ''})" for g in goals) or "暂无活跃目标"
    sys_prompt = (
        "你是 Clotho 的日程表单结构化解析助手。把用户的一段自然语言拆解为严格的 JSON 对象，用于自动填充新建日程表单。\n"
        f"当前基准日期为 {base_dt.isoformat()}（今天是 {today_dt.isoformat()}）。\n"
        "严格输出 JSON，不要输出多余说明文字，字段格式：\n"
        "{\n"
        '  "title": "精简清晰的日程标题（不超过30字，不带[标签:]前缀）",\n'
        '  "description": "补充执行要点或上下文，无则空字符串",\n'
        '  "priority": "P0|P1|P2",\n'
        '  "scheduled_date": "YYYY-MM-DD",\n'
        '  "schedule_mode": "exact|loose",\n'
        '  "time_slot_label": "若为 loose 则填 上午/下午/晚间/自定义，否则空字符串",\n'
        '  "start_time": "HH:MM（全天待办则留空）",\n'
        '  "end_time": "HH:MM（全天待办则留空）",\n'
        '  "duration_minutes": 60,\n'
        '  "sub_items": [{"title": "松散时段内的具体事项", "done": false}],\n'
        '  "recurrence_rule": "|daily|weekdays|weekends|weekly",\n'
        '  "goal_id": "最匹配的活跃目标 id 或 null"\n'
        "}\n"
        f"用户活跃目标列表：\n{goals_brief}"
    )

    try:
        resp = await llm_router.chat(
            [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": payload.text.strip()},
            ],
            scene="reschedule",
            temperature=0.2,
            max_tokens=900,
        )
        parsed = _extract_json_obj(resp.content)
        if isinstance(parsed, dict) and str(parsed.get("title") or "").strip():
            valid_goal_ids = {g["id"] for g in goals}
            g_id = parsed.get("goal_id") if parsed.get("goal_id") in valid_goal_ids else None
            st = str(parsed.get("start_time") or "").strip()
            et = str(parsed.get("end_time") or "").strip()
            if st and parse_hhmm(st) is None:
                st = fallback["start_time"]
            if et and parse_hhmm(et) is None:
                et = fallback["end_time"]
            s_m = parse_hhmm(st)
            e_m = parse_hhmm(et)
            dur = int(parsed.get("duration_minutes") or fallback["duration_minutes"] or 60)
            if s_m is not None and e_m is not None and e_m > s_m:
                dur = e_m - s_m
            prio = str(parsed.get("priority") or "P1").upper()
            if prio not in ("P0", "P1", "P2"):
                prio = fallback["priority"]
            smode = str(parsed.get("schedule_mode") or "exact").lower()
            if smode not in ("exact", "loose"):
                smode = fallback["schedule_mode"]
            rec = str(parsed.get("recurrence_rule") or "").lower()
            if rec not in VALID_RECURRENCE_RULES:
                rec = fallback["recurrence_rule"]
            sdate = str(parsed.get("scheduled_date") or fallback["scheduled_date"]).strip()[:10]
            try:
                datetime.strptime(sdate, "%Y-%m-%d")
            except ValueError:
                sdate = fallback["scheduled_date"]
            return {
                "engine": "llm",
                "parsed": {
                    "title": str(parsed.get("title")).strip()[:160],
                    "description": str(parsed.get("description") or "").strip(),
                    "priority": prio,
                    "scheduled_date": sdate,
                    "start_time": st,
                    "end_time": et,
                    "duration_minutes": max(5, min(720, dur)),
                    "is_locked": bool(parsed.get("is_locked", fallback["is_locked"])),
                    "schedule_mode": smode,
                    "time_slot_label": str(parsed.get("time_slot_label") or "").strip()[:40],
                    "sub_items": _normalize_sub_items(parsed.get("sub_items") or []),
                    "recurrence_rule": rec,
                    "goal_id": g_id,
                    "source": "ai",
                    "model_used": resp.model_used,
                },
            }
    except Exception:
        pass

    return {"engine": "heuristic", "parsed": fallback}


@router.post("/tasks")
async def create_task(payload: TaskCreate):
    tid = new_id("tsk")
    now = utc_now_iso()
    start_val = payload.start_time.strip()
    end_val = payload.end_time.strip()
    dur_val = payload.duration_minutes
    if start_val and end_val:
        s_min = parse_hhmm(start_val)
        e_min = parse_hhmm(end_val)
        if s_min is None or e_min is None:
            raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
        if e_min <= s_min:
            raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
        dur_val = e_min - s_min

    remind_before = payload.remind_before_minutes
    if payload.remind_at.strip():
        remind_before = None
    remind_at_val = compute_remind_at(
        payload.scheduled_date,
        start_val,
        remind_before,
        payload.remind_at,
    )

    completed_at_val = normalize_completed_at(payload.completed_at)
    rec_rule = (payload.recurrence_rule or "").strip()
    rec_series_id = new_id("rec") if rec_rule else ""
    rec_end = (payload.recurrence_end_date or "").strip()[:10]
    sched_mode = payload.schedule_mode if payload.schedule_mode in VALID_SCHEDULE_MODES else "exact"
    slot_label = (payload.time_slot_label or "").strip()[:40]
    sub_items_norm = _normalize_sub_items(payload.sub_items)
    sub_items_str = json.dumps(sub_items_norm, ensure_ascii=False)
    depends_on_str = json.dumps(_normalize_depends_on(payload.depends_on), ensure_ascii=False)
    due_date_val = (payload.due_date or "").strip()[:10]
    task_kind_val = payload.task_kind if payload.task_kind in VALID_TASK_KINDS else "goal_advance"
    is_fixed_val = 1 if payload.is_fixed_event else 0
    is_locked_val = 1 if (payload.is_locked or payload.is_fixed_event) else 0
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO tasks (
                id, title, description, priority, plan_level, scheduled_date,
                start_time, end_time, duration_minutes, remind_before_minutes,
                remind_at, reminder_sent_at, status, is_locked, defer_reason,
                progress_note, completed_at,
                recurrence_rule, recurrence_series_id, recurrence_end_date,
                schedule_mode, time_slot_label, sub_items_json, cognitive_load,
                due_date, task_kind, allow_split, depends_on_json,
                is_fixed_event, is_all_day, progress_pct, next_action,
                goal_id, notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
            """,
            (
                tid,
                payload.title.strip(),
                payload.description,
                payload.priority,
                payload.plan_level,
                payload.scheduled_date,
                start_val,
                end_val,
                dur_val,
                remind_before,
                remind_at_val,
                is_locked_val,
                payload.progress_note.strip(),
                completed_at_val,
                rec_rule,
                rec_series_id,
                rec_end,
                sched_mode,
                slot_label,
                sub_items_str,
                (payload.cognitive_load or "").strip(),
                due_date_val,
                task_kind_val,
                1 if payload.allow_split else 0,
                depends_on_str,
                is_fixed_val,
                1 if payload.is_all_day else 0,
                max(0, min(100, int(payload.progress_pct or 0))),
                (payload.next_action or "").strip()[:240],
                payload.goal_id,
                now,
                now,
            ),
        )
    sync_out = await _execute_task_sync_targets(tid, payload.scheduled_date, payload.sync_targets, legacy_sync_notion=False)
    with _db_mod.db.session() as conn:
        row = _serialize_task_row(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
        attach_execution_logs_to_tasks([row], conn=conn)
    return {
        "task": row,
        "notion_synced": sync_out["notion_synced"],
        "notion_warning": sync_out["notion_warning"],
        "sync_results": sync_out["sync_results"],
    }


@router.patch("/tasks/{task_id}")
async def update_task(task_id: str, payload: TaskPatch):
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        existing = dict(row)
        updates: Dict[str, Any] = {}
        for field in (
            "title",
            "description",
            "priority",
            "plan_level",
            "scheduled_date",
            "start_time",
            "end_time",
            "duration_minutes",
            "status",
            "defer_reason",
            "progress_note",
            "completed_at",
            "goal_id",
            "recurrence_rule",
            "recurrence_end_date",
            "schedule_mode",
            "time_slot_label",
            "cognitive_load",
            "due_date",
            "task_kind",
            "progress_pct",
            "next_action",
        ):
            val = getattr(payload, field)
            if val is not None:
                if field == "completed_at":
                    updates[field] = normalize_completed_at(val)
                elif field in ("recurrence_end_date", "due_date"):
                    updates[field] = str(val).strip()[:10]
                elif field == "next_action":
                    updates[field] = str(val).strip()[:240]
                else:
                    updates[field] = val.strip() if isinstance(val, str) else val
        if payload.is_locked is not None:
            updates["is_locked"] = 1 if payload.is_locked else 0
        if payload.allow_split is not None:
            updates["allow_split"] = 1 if payload.allow_split else 0
        if payload.is_fixed_event is not None:
            updates["is_fixed_event"] = 1 if payload.is_fixed_event else 0
            if payload.is_fixed_event and payload.is_locked is None:
                updates["is_locked"] = 1
        if payload.is_all_day is not None:
            updates["is_all_day"] = 1 if payload.is_all_day else 0
        if payload.depends_on is not None:
            updates["depends_on_json"] = json.dumps(_normalize_depends_on(payload.depends_on), ensure_ascii=False)
        if payload.sub_items is not None:
            updates["sub_items_json"] = json.dumps(_normalize_sub_items(payload.sub_items), ensure_ascii=False)
        if "recurrence_rule" in updates:
            if updates["recurrence_rule"] and not existing.get("recurrence_series_id"):
                updates["recurrence_series_id"] = new_id("rec")
            elif not updates["recurrence_rule"]:
                updates["recurrence_series_id"] = ""

        # Validate & auto-recalculate duration when start/end time changes
        eff_date = updates.get("scheduled_date", existing.get("scheduled_date") or "")
        eff_start = updates.get("start_time", existing.get("start_time") or "")
        eff_end = updates.get("end_time", existing.get("end_time") or "")
        if "start_time" in updates or "end_time" in updates:
            if eff_start and eff_end:
                s_min = parse_hhmm(eff_start)
                e_min = parse_hhmm(eff_end)
                if s_min is None or e_min is None:
                    raise HTTPException(status_code=400, detail="时间格式无效，请使用 HH:MM。")
                if e_min <= s_min:
                    raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间。")
                if payload.duration_minutes is None:
                    updates["duration_minutes"] = e_min - s_min
            elif eff_start:
                if parse_hhmm(eff_start) is None:
                    raise HTTPException(status_code=400, detail="开始时间格式无效，请使用 HH:MM。")
            elif eff_end:
                if parse_hhmm(eff_end) is None:
                    raise HTTPException(status_code=400, detail="结束时间格式无效，请使用 HH:MM。")

        # Reminder update / auto-recomputation when schedule changes
        if payload.clear_reminder:
            updates["remind_before_minutes"] = None
            updates["remind_at"] = ""
            updates["reminder_sent_at"] = ""
        elif payload.remind_before_minutes is not None:
            updates["remind_before_minutes"] = payload.remind_before_minutes
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, payload.remind_before_minutes)
            updates["reminder_sent_at"] = ""
        elif payload.remind_at is not None:
            custom_val = payload.remind_at.strip()
            if not custom_val:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = ""
                updates["reminder_sent_at"] = ""
            else:
                updates["remind_before_minutes"] = None
                updates["remind_at"] = compute_remind_at(eff_date, eff_start, None, custom_val)
                updates["reminder_sent_at"] = ""
        elif ("scheduled_date" in updates or "start_time" in updates) and existing.get("remind_before_minutes") is not None:
            updates["remind_at"] = compute_remind_at(eff_date, eff_start, existing["remind_before_minutes"])
            updates["reminder_sent_at"] = ""

        # Auto-classify completion: if user marks 'done' outside planned completion schedule, classify as 'deferred_done'
        auto_deferred_done = False
        completion_mismatch_reason = ""
        if (
            payload.auto_classify_completion
            and updates.get("status") == "done"
            and existing.get("status") not in ("done", "deferred_done")
        ):
            tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
            now_local = get_local_now(tz_name)
            snap = {
                "scheduled_date": eff_date,
                "start_time": eff_start,
                "end_time": eff_end,
                "duration_minutes": updates.get("duration_minutes", existing.get("duration_minutes")),
            }
            mismatched, reason_cn = is_completion_mismatched_with_plan(snap, now_local)
            if mismatched:
                updates["status"] = "deferred_done"
                auto_deferred_done = True
                completion_mismatch_reason = reason_cn
                if not updates.get("completed_at") and not existing.get("completed_at"):
                    updates["completed_at"] = now_local.strftime("%Y-%m-%d %H:%M")

        # Validate optional continuation slot when marking task as 'interrupted'
        cont_date = (payload.continue_date or "").strip()[:10]
        cont_start = (payload.continue_start_time or "").strip()
        cont_end = (payload.continue_end_time or "").strip()
        cont_dur = 0
        if updates.get("status") == "interrupted" and (cont_date or cont_start or cont_end):
            if not cont_date or not cont_start or not cont_end:
                raise HTTPException(status_code=400, detail="请完整选择继续执行的日期、开始时间与结束时间。")
            cs_m = parse_hhmm(cont_start)
            ce_m = parse_hhmm(cont_end)
            if cs_m is None or ce_m is None:
                raise HTTPException(status_code=400, detail="继续执行时间格式无效，请使用 HH:MM。")
            if ce_m <= cs_m:
                raise HTTPException(status_code=400, detail="继续执行的结束时间必须晚于开始时间。")
            cont_dur = ce_m - cs_m

        updates["updated_at"] = utc_now_iso()
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE tasks SET {set_sql} WHERE id = ?", list(updates.values()) + [task_id])

        continuation_task_id = ""
        if updates.get("status") == "interrupted" and cont_date and cont_start and cont_end and cont_dur > 0:
            continuation_task_id = new_id("tsk")
            cont_title = build_continuation_title(updates.get("title", existing.get("title") or ""))
            orig_desc = str(updates.get("description", existing.get("description") or "") or "").strip()
            cont_desc_prefix = f"承接被打断日程「{existing.get('title') or ''}」继续执行"
            cont_desc = f"{cont_desc_prefix}\n{orig_desc}" if orig_desc else cont_desc_prefix
            rem_before = existing.get("remind_before_minutes")
            cont_rem_at = compute_remind_at(cont_date, cont_start, rem_before) if rem_before is not None else ""
            now_cont = updates["updated_at"]
            conn.execute(
                """
                INSERT INTO tasks (
                    id, title, description, priority, plan_level, scheduled_date,
                    start_time, end_time, duration_minutes, remind_before_minutes,
                    remind_at, reminder_sent_at, status, is_locked, defer_reason,
                    progress_note, completed_at, deleted_at,
                    recurrence_rule, recurrence_series_id, recurrence_end_date,
                    schedule_mode, time_slot_label, sub_items_json, cognitive_load,
                    goal_id, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', 0, '', '', '', '', '', '', '', 'exact', '', '[]', ?, ?, '', ?, ?)
                """,
                (
                    continuation_task_id,
                    cont_title,
                    cont_desc,
                    updates.get("priority", existing.get("priority") or "P1"),
                    existing.get("plan_level") or "day",
                    cont_date,
                    cont_start,
                    cont_end,
                    cont_dur,
                    rem_before,
                    cont_rem_at,
                    updates.get("cognitive_load", existing.get("cognitive_load") or ""),
                    updates.get("goal_id", existing.get("goal_id")),
                    now_cont,
                    now_cont,
                ),
            )

        # Optionally propagate template changes to future uncompleted occurrences in the same recurring series
        series_id = updates.get("recurrence_series_id", existing.get("recurrence_series_id") or "")
        if payload.apply_to_series and series_id:
            prop_fields = {
                k: updates[k]
                for k in (
                    "title",
                    "description",
                    "priority",
                    "start_time",
                    "end_time",
                    "duration_minutes",
                    "recurrence_rule",
                    "recurrence_end_date",
                    "schedule_mode",
                    "time_slot_label",
                    "sub_items_json",
                    "goal_id",
                )
                if k in updates
            }
            if prop_fields:
                prop_fields["updated_at"] = updates["updated_at"]
                p_sql = ", ".join(f"{k} = ?" for k in prop_fields.keys())
                conn.execute(
                    f"""
                    UPDATE tasks SET {p_sql}
                    WHERE recurrence_series_id = ?
                      AND id != ?
                      AND scheduled_date > ?
                      AND status = 'todo'
                      AND deleted_at = ''
                    """,
                    list(prop_fields.values()) + [series_id, task_id, existing.get("scheduled_date") or ""],
                )

    sync_out = await _execute_task_sync_targets(task_id, eff_date, payload.sync_targets, legacy_sync_notion=payload.sync_notion)

    growth_events: Dict[str, Any] = {}
    if updates.get("status") in ("done", "deferred_done") and existing.get("status") not in ("done", "deferred_done"):
        try:
            from backend.services.growth_service import handle_task_completed_growth
            growth_events = handle_task_completed_growth(task_id)
        except Exception:
            growth_events = {}

    continuation_task = None
    with _db_mod.db.session() as conn:
        updated = _serialize_task_row(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())
        attach_execution_logs_to_tasks([updated], conn=conn)
        if continuation_task_id:
            crow = conn.execute("SELECT * FROM tasks WHERE id = ?", (continuation_task_id,)).fetchone()
            if crow:
                continuation_task = _serialize_task_row(crow)
                attach_execution_logs_to_tasks([continuation_task], conn=conn)
    return {
        "task": updated,
        "continuation_task": continuation_task,
        "auto_deferred_done": auto_deferred_done,
        "completion_mismatch_reason": completion_mismatch_reason,
        "notion_synced": sync_out["notion_synced"],
        "notion_warning": sync_out["notion_warning"],
        "sync_results": sync_out["sync_results"],
        "growth_events": growth_events,
    }


@router.post("/tasks/{task_id}/loose-checkin")
async def loose_task_checkin(task_id: str, payload: LooseCheckinRequest):
    """Low-friction check-in for loose time-block tasks: toggle sub-items, auto-build progress_note, optionally carry over remaining items."""
    now_iso = utc_now_iso()
    carried_task: Optional[Dict[str, Any]] = None
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        existing = _serialize_task_row(row)
        subs = _normalize_sub_items(payload.sub_items if payload.sub_items else existing["sub_items"])
        done_items = [s for s in subs if s["done"]]
        todo_items = [s for s in subs if not s["done"]]

        note_parts: List[str] = []
        qtag = (payload.quick_tag or "").strip()
        if qtag:
            note_parts.append(f"[{qtag}]")
        if subs:
            note_parts.append(f"完成 {len(done_items)}/{len(subs)} 项")
            if done_items:
                note_parts.append("已完成：" + "、".join(s["title"] for s in done_items))
            if todo_items:
                note_parts.append("待继续：" + "、".join(s["title"] for s in todo_items))
        user_note = (payload.note or "").strip()
        if user_note:
            note_parts.append(user_note)
        progress_note = "；".join(note_parts) if note_parts else (existing.get("progress_note") or "已完成时段结算")

        if subs and len(todo_items) == 0:
            next_status = "done"
        elif qtag in ("全部搞定", "已收尾"):
            next_status = "done"
        elif qtag == "临时被打断":
            next_status = "interrupted"
        elif payload.carry_over_unfinished and len(done_items) == 0:
            next_status = "deferred"
        elif len(done_items) > 0:
            next_status = "done" if payload.carry_over_unfinished else "in_progress"
        else:
            next_status = existing.get("status") or "todo"

        was_done = existing.get("status") in ("done", "deferred_done")
        next_completed_at = now_iso if (next_status == "done" and not existing.get("completed_at")) else (existing.get("completed_at") or "")
        conn.execute(
            """
            UPDATE tasks
            SET sub_items_json = ?, progress_note = ?, status = ?, completed_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (json.dumps(subs, ensure_ascii=False), progress_note, next_status, next_completed_at, now_iso, task_id),
        )

        if payload.carry_over_unfinished and todo_items:
            base_date = existing.get("scheduled_date") or get_local_now(_db_mod.db.get_setting("timezone", "Asia/Shanghai")).strftime("%Y-%m-%d")
            try:
                next_day = (datetime.strptime(base_date[:10], "%Y-%m-%d").date() + timedelta(days=1)).isoformat()
            except ValueError:
                next_day = base_date
            new_tid = new_id("tsk")
            carry_subs = [{"id": new_id("si"), "title": s["title"], "done": False} for s in todo_items]
            conn.execute(
                """
                INSERT INTO tasks (
                    id, title, description, priority, plan_level, scheduled_date,
                    start_time, end_time, duration_minutes, remind_before_minutes,
                    remind_at, reminder_sent_at, status, is_locked, defer_reason,
                    progress_note, completed_at, deleted_at,
                    recurrence_rule, recurrence_series_id, recurrence_end_date,
                    schedule_mode, time_slot_label, sub_items_json,
                    goal_id, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', 'todo', 0, '', '', '', '', '', '', '', 'loose', ?, ?, ?, '', ?, ?)
                """,
                (
                    new_tid,
                    existing["title"],
                    existing.get("description") or "",
                    existing.get("priority") or "P1",
                    existing.get("plan_level") or "day",
                    next_day,
                    existing.get("start_time") or "",
                    existing.get("end_time") or "",
                    int(existing.get("duration_minutes") or 120),
                    existing.get("time_slot_label") or "",
                    json.dumps(carry_subs, ensure_ascii=False),
                    existing.get("goal_id"),
                    now_iso,
                    now_iso,
                ),
            )
            carried_task = _serialize_task_row(conn.execute("SELECT * FROM tasks WHERE id = ?", (new_tid,)).fetchone())

        updated = _serialize_task_row(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())

    growth_events: Dict[str, Any] = {}
    if next_status == "done" and not was_done:
        try:
            from backend.services.growth_service import handle_task_completed_growth
            growth_events = handle_task_completed_growth(task_id)
        except Exception:
            growth_events = {}

    return {"task": updated, "carried_task": carried_task, "growth_events": growth_events}


class BatchReminderRequest(BaseModel):
    scheduled_date: str = Field(..., min_length=8, max_length=20)
    remind_before_minutes: Optional[int] = Field(default=None, ge=0, le=43200)
    clear_reminder: bool = False


@router.post("/tasks/batch-reminder")
def batch_set_task_reminders(payload: BatchReminderRequest):
    """Apply (or clear) a reminder lead-time across all active tasks on a given date."""
    now_iso = utc_now_iso()
    updated_count = 0
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, scheduled_date, start_time
            FROM tasks
            WHERE scheduled_date = ? AND status IN ('todo', 'in_progress')
            """,
            (payload.scheduled_date.strip(),),
        ).fetchall()
        for r in rows:
            if payload.clear_reminder or payload.remind_before_minutes is None:
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = NULL, remind_at = '', reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (now_iso, r["id"]),
                )
            else:
                rem_at = compute_remind_at(r["scheduled_date"], r["start_time"], payload.remind_before_minutes)
                conn.execute(
                    "UPDATE tasks SET remind_before_minutes = ?, remind_at = ?, reminder_sent_at = '', updated_at = ? WHERE id = ?",
                    (payload.remind_before_minutes, rem_at, now_iso, r["id"]),
                )
            updated_count += 1
    return {"ok": True, "updated_count": updated_count}


@router.get("/mobile/upcoming-reminders")
def get_mobile_upcoming_reminders(request: Request, days: int = Query(default=7, ge=1, le=30)):
    """Return upcoming local schedule reminders for iOS/Android native local notification scheduling."""
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "")
    if client_ip:
        notifier.record_mobile_heartbeat(
            client_ip,
            device_name=request.headers.get("user-agent", "")[:60],
            client_type="mobile_app",
        )
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now_local = get_local_now(tz_name).replace(tzinfo=None, second=0, microsecond=0)
    end_local = now_local + timedelta(days=days)
    items: List[Dict[str, Any]] = []

    with _db_mod.db.session() as conn:
        rows = conn.execute(
            """
            SELECT id, title, description, priority, plan_level, scheduled_date,
                   start_time, end_time, remind_before_minutes, remind_at, status
            FROM tasks
            WHERE status IN ('todo', 'in_progress')
              AND remind_at != ''
            ORDER BY remind_at ASC
            """
        ).fetchall()

    for r in rows:
        raw_at = (r["remind_at"] or "").strip()[:16]
        try:
            rdt = datetime.strptime(raw_at, "%Y-%m-%d %H:%M")
        except ValueError:
            continue
        if rdt < now_local or rdt > end_local:
            continue
        items.append(
            {
                "id": r["id"],
                "title": r["title"],
                "description": r["description"] or "",
                "priority": r["priority"],
                "plan_level": r["plan_level"] or "day",
                "scheduled_date": r["scheduled_date"] or "",
                "start_time": r["start_time"] or "",
                "end_time": r["end_time"] or "",
                "remind_before_minutes": r["remind_before_minutes"],
                "remind_at": raw_at,
            }
        )

    return {
        "timezone": tz_name,
        "server_time": now_local.strftime("%Y-%m-%d %H:%M"),
        "reminders": items,
    }


def _build_mobile_widget_summary(target_date: Optional[str] = None) -> Dict[str, Any]:
    """Build compact (< 4 KB) JSON snapshot tailored for iOS WidgetKit (30 MB RAM budget)."""
    expire_overdue_todo_tasks()
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now_local = get_local_now(tz_name)
    day_str = (target_date or "").strip()[:10] or now_local.strftime("%Y-%m-%d")
    now_mins = now_local.hour * 60 + now_local.minute

    with _db_mod.db.session() as conn:
        raw_rows = [
            _serialize_task_row(r)
            for r in conn.execute(
                """
                SELECT * FROM tasks
                WHERE deleted_at = '' AND status != 'cancelled' AND scheduled_date = ?
                ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC, created_at ASC
                """,
                (day_str,),
            ).fetchall()
        ]
        attach_execution_logs_to_tasks(raw_rows, conn=conn)

    day_execs = list_execution_logs_by_range(day_str, day_str)
    actual_minutes_today = sum(int(x.get("duration_minutes") or 0) for x in day_execs)

    total = len(raw_rows)
    done_rows = [t for t in raw_rows if t["status"] in ("done", "deferred_done")]
    rem_rows = [t for t in raw_rows if t["status"] in ("todo", "in_progress")]
    p0_rows = [t for t in raw_rows if t["priority"] == "P0"]
    p0_done = [t for t in p0_rows if t["status"] in ("done", "deferred_done")]

    def _compact_task(t: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": str(t["id"]),
            "title": str(t.get("title") or "")[:64],
            "priority": str(t.get("priority") or "P1"),
            "status": str(t.get("status") or "todo"),
            "start_time": str(t.get("start_time") or ""),
            "end_time": str(t.get("end_time") or ""),
            "duration_minutes": int(t.get("duration_minutes") or 30),
            "actual_duration_minutes": int(t.get("actual_duration_minutes") or 0),
        }

    # Pick "now_task": in_progress first, else first upcoming todo, else first remaining todo
    now_task_raw = next((t for t in rem_rows if t["status"] == "in_progress"), None)
    if now_task_raw is None and rem_rows:
        for cand in rem_rows:
            em = parse_hhmm(cand.get("end_time") or "")
            if em is None or em >= now_mins:
                now_task_raw = cand
                break
        if now_task_raw is None:
            now_task_raw = rem_rows[0]

    life_state_out: Dict[str, Any] = {
        "has_today_state": False,
        "latest_time": "",
        "summary": "",
        "strategy_mode": "normal",
        "strategy_label": "正常模式",
    }
    try:
        from backend.services.life_state_decision import evaluate_life_state_strategy
        from backend.services.life_state_service import build_state_context_for_prompt, summarize_log_compact

        ls_ctx = build_state_context_for_prompt(target_date=day_str, lookback_days=7)
        strat = evaluate_life_state_strategy(target_date=day_str, state_ctx=ls_ctx)
        latest = ls_ctx.get("latest_today")
        life_state_out = {
            "has_today_state": bool(ls_ctx.get("has_today_state") and latest),
            "latest_time": str((latest or {}).get("recorded_at") or "")[11:16],
            "summary": summarize_log_compact(latest) if latest else "",
            "strategy_mode": str(strat.get("mode") or "normal"),
            "strategy_label": str(strat.get("label") or "正常模式"),
        }
    except Exception:
        pass

    active_focus_out = None
    try:
        from backend.services.focus_service import get_focus_status

        fs = get_focus_status().get("active_session")
        if fs:
            active_focus_out = {
                "id": str(fs.get("id") or ""),
                "task_id": str(fs.get("task_id") or ""),
                "task_title": str(fs.get("task_title") or "")[:48],
                "mode": str(fs.get("mode") or "pomodoro"),
                "planned_minutes": int(fs.get("planned_minutes") or 25),
                "started_at": str(fs.get("started_at") or ""),
            }
    except Exception:
        pass

    return {
        "ok": True,
        "date": day_str,
        "timezone": tz_name,
        "generated_at": now_local.replace(microsecond=0).isoformat(),
        "progress": {
            "total": total,
            "done": len(done_rows),
            "remaining": len(rem_rows),
            "p0_total": len(p0_rows),
            "p0_done": len(p0_done),
            "actual_minutes_today": actual_minutes_today,
        },
        "now_task": _compact_task(now_task_raw) if now_task_raw else None,
        "upcoming_tasks": [_compact_task(t) for t in rem_rows[:6]],
        "recent_done_tasks": [_compact_task(t) for t in done_rows[-2:]],
        "life_state": life_state_out,
        "active_focus": active_focus_out,
    }


@router.get("/mobile/widget-summary")
def get_mobile_widget_summary(date: Optional[str] = Query(default=None)):
    """Lightweight single-round-trip snapshot for iOS Home Screen & Lock Screen widgets."""
    return _build_mobile_widget_summary(target_date=date)


class WidgetQuickCompleteRequest(BaseModel):
    task_id: str = Field(..., min_length=1, max_length=80)
    note: str = Field(default="桌面小组件快捷完成", max_length=240)


@router.post("/mobile/widget-complete-task")
def post_mobile_widget_complete_task(body: WidgetQuickCompleteRequest):
    """One-tap task completion from iOS 17+ Interactive Widget; returns fresh widget summary in 1 RTT."""
    now_iso = utc_now_iso()
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    completed_local = get_local_now(tz_name).strftime("%Y-%m-%d %H:%M")

    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT * FROM tasks WHERE id = ? AND deleted_at = ''",
            (body.task_id.strip(),),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在或已删除。")
        existing = dict(row)
        next_note = (existing.get("progress_note") or "").strip() or (body.note or "桌面小组件快捷完成").strip()
        conn.execute(
            """
            UPDATE tasks
            SET status = 'done', progress_note = ?, completed_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (next_note, completed_local, now_iso, existing["id"]),
        )
        sched_date = str(existing.get("scheduled_date") or "")

    try:
        from backend.services.growth_service import handle_task_completed_growth
        handle_task_completed_growth(existing["id"])
    except Exception:
        pass

    return {
        "ok": True,
        "task_id": existing["id"],
        "summary": _build_mobile_widget_summary(target_date=sched_date or None),
    }


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str, delete_series: bool = Query(default=False)):
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id, recurrence_series_id, scheduled_date FROM tasks WHERE id = ? AND deleted_at = ''",
            (task_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在。")
        conn.execute("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, task_id))
        if delete_series and row["recurrence_series_id"]:
            conn.execute(
                """
                UPDATE tasks
                SET recurrence_rule = '', updated_at = ?
                WHERE recurrence_series_id = ? AND deleted_at = ''
                """,
                (now, row["recurrence_series_id"]),
            )
            conn.execute(
                """
                UPDATE tasks
                SET deleted_at = ?, updated_at = ?
                WHERE recurrence_series_id = ?
                  AND scheduled_date >= ?
                  AND status = 'todo'
                  AND deleted_at = ''
                """,
                (now, now, row["recurrence_series_id"], row["scheduled_date"] or ""),
            )
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


# ---------- Actual Execution Time Logs (Multi-segment & Past-date Support) ----------


class ExecutionLogItemBody(BaseModel):
    execution_date: Optional[str] = Field(default=None, max_length=20)
    start_time: Optional[str] = Field(default="", max_length=10)
    end_time: Optional[str] = Field(default="", max_length=10)
    duration_minutes: Optional[int] = Field(default=None, ge=1, le=720)
    source: str = Field(default="manual", pattern="^(manual|focus_clock|agent)$")
    note: str = Field(default="", max_length=500)


class ExecutionLogCreateRequest(BaseModel):
    execution_date: Optional[str] = Field(default=None, max_length=20)
    start_time: Optional[str] = Field(default="", max_length=10)
    end_time: Optional[str] = Field(default="", max_length=10)
    duration_minutes: Optional[int] = Field(default=None, ge=1, le=720)
    source: str = Field(default="manual", pattern="^(manual|focus_clock|agent)$")
    note: str = Field(default="", max_length=500)
    entries: Optional[List[ExecutionLogItemBody]] = Field(default=None, max_length=30)


class ExecutionLogPatchRequest(BaseModel):
    execution_date: Optional[str] = Field(default=None, max_length=20)
    start_time: Optional[str] = Field(default=None, max_length=10)
    end_time: Optional[str] = Field(default=None, max_length=10)
    duration_minutes: Optional[int] = Field(default=None, ge=1, le=720)
    note: Optional[str] = Field(default=None, max_length=500)


@router.get("/tasks/{task_id}/executions")
def api_list_task_executions(task_id: str):
    try:
        return list_task_execution_logs(task_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/tasks/{task_id}/executions")
def api_create_task_executions(task_id: str, payload: ExecutionLogCreateRequest):
    if payload.entries:
        entries = [e.model_dump() for e in payload.entries]
    else:
        entries = [
            {
                "execution_date": payload.execution_date,
                "start_time": payload.start_time,
                "end_time": payload.end_time,
                "duration_minutes": payload.duration_minutes,
                "source": payload.source,
                "note": payload.note,
            }
        ]
    try:
        return create_execution_logs(task_id, entries, default_source=payload.source)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.patch("/tasks/{task_id}/executions/{log_id}")
def api_update_task_execution(task_id: str, log_id: str, payload: ExecutionLogPatchRequest):
    try:
        return update_execution_log(task_id, log_id, payload.model_dump(exclude_unset=True))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/tasks/{task_id}/executions/{log_id}")
def api_delete_task_execution(task_id: str, log_id: str):
    try:
        return delete_execution_log(task_id, log_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/executions")
def api_list_executions_by_range(
    date: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    today_s = get_local_now(tz_name).strftime("%Y-%m-%d")
    s_date = (start_date or date or today_s).strip()
    e_date = (end_date or date or s_date).strip()
    try:
        items = list_execution_logs_by_range(s_date, e_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    total_minutes = sum(int(x.get("duration_minutes") or 0) for x in items)
    return {
        "start_date": s_date,
        "end_date": e_date,
        "total_minutes": total_minutes,
        "count": len(items),
        "executions": items,
    }


