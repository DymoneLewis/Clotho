from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.routers.router_helpers import spawn_background_task
from backend import database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.routers.router_helpers import spawn_background_task, try_notion
from backend.services.llm_router import LLMError
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import compute_objective_progress, get_local_now, sop_engine
from backend.services.trash_service import trash_service

router = APIRouter(prefix="/api", tags=["goals"], dependencies=[Depends(require_auth)])


# ---------- OKR Goals & Key Results ----------
class KeyResultInput(BaseModel):
    id: Optional[str] = None
    title: str = Field(..., min_length=1, max_length=240)
    tag: str = ""
    metric_name: str = ""
    criteria: str = ""
    target_value: float = 100.0
    current_value: float = 0.0
    unit: str = "%"
    weight: int = Field(default=0, ge=0, le=100)
    progress: int = Field(default=0, ge=0, le=100)


class KeyResultPatch(BaseModel):
    title: Optional[str] = None
    tag: Optional[str] = None
    metric_name: Optional[str] = None
    criteria: Optional[str] = None
    target_value: Optional[float] = None
    current_value: Optional[float] = None
    unit: Optional[str] = None
    weight: Optional[int] = Field(default=None, ge=0, le=100)
    progress: Optional[int] = Field(default=None, ge=0, le=100)


class ExtractKRRequest(BaseModel):
    raw_text: str = Field(..., min_length=2, max_length=3000)
    objective_title: str = ""
    level: str = Field(default="month", pattern="^(year|month|week)$")
    period_key: str = ""
    goal_id: Optional[str] = None
    provider_id: Optional[str] = None


class DecomposeWeeklyRequest(BaseModel):
    week_period_key: str = Field(..., min_length=6, max_length=20)
    user_focus: str = ""
    provider_id: Optional[str] = None


class AnnualWizardStepRequest(BaseModel):
    period_key: str = Field(default="", max_length=20)
    user_input: str = Field(..., min_length=1, max_length=3000)
    current_draft: Optional[Dict[str, Any]] = None
    answers: List[Dict[str, Any]] = Field(default_factory=list)
    round_num: int = Field(default=1, ge=1, le=20)
    provider_id: Optional[str] = None


class DecomposeMonthlyRequest(BaseModel):
    month_period_keys: List[str] = Field(default_factory=list)
    month_period_key: Optional[str] = None
    user_focus: str = ""
    provider_id: Optional[str] = None


class GoalCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    tag: str = ""
    level: str = Field(..., pattern="^(year|month|week)$")
    period_key: str = Field(..., min_length=4, max_length=20)
    parent_id: Optional[str] = None
    progress: int = Field(default=0, ge=0, le=100)
    is_draft: bool = False
    key_results: List[KeyResultInput] = Field(default_factory=list)


class GoalPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    tag: Optional[str] = None
    level: Optional[str] = None
    period_key: Optional[str] = None
    status: Optional[str] = None
    is_draft: Optional[bool] = None
    progress: Optional[int] = Field(default=None, ge=0, le=100)
    parent_id: Optional[str] = None
    key_results: Optional[List[KeyResultInput]] = None


class GoalTagCreate(BaseModel):
    year_key: str = Field(..., min_length=4, max_length=10)
    name: str = Field(..., min_length=1, max_length=16)


class GoalTagPatch(BaseModel):
    name: str = Field(..., min_length=1, max_length=16)


class GoalTagBackfillRequest(BaseModel):
    year_key: str = Field(default="", max_length=10)
    force: bool = False
    provider_id: Optional[str] = None


def _attach_krs(conn, goals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not goals:
        return []
    ids = [g["id"] for g in goals]
    placeholders = ",".join("?" for _ in ids)
    rows = conn.execute(
        f"SELECT * FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC, created_at ASC",
        ids,
    ).fetchall()
    by_goal: Dict[str, List[Dict[str, Any]]] = {}
    for r in rows:
        by_goal.setdefault(r["goal_id"], []).append(dict(r))
    for g in goals:
        krs = by_goal.get(g["id"], [])
        g["key_results"] = krs
        g["weight_total"] = sum(int(k.get("weight", 0) or 0) for k in krs)
    return goals


def _recalculate_goal_progress(conn, goal_id: str) -> None:
    krs = [
        dict(r)
        for r in conn.execute("SELECT weight, progress FROM key_results WHERE goal_id = ?", (goal_id,)).fetchall()
    ]
    rolled = compute_objective_progress(krs)
    if rolled is None:
        return
    status = "completed" if rolled >= 100 else "active"
    conn.execute(
        "UPDATE goals SET progress = ?, status = CASE WHEN status IN ('paused','archived') THEN status ELSE ? END, updated_at = ? WHERE id = ?",
        (rolled, status, utc_now_iso(), goal_id),
    )


@router.post("/goals/extract-krs")
async def extract_goal_krs(payload: ExtractKRRequest):
    try:
        result = await sop_engine.extract_okr_krs(
            raw_text=payload.raw_text,
            objective_title=payload.objective_title,
            level=payload.level,
            period_key=payload.period_key,
            provider_id=payload.provider_id,
        )
        return result
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/goals/extract-krs-async")
async def extract_goal_krs_async(payload: ExtractKRRequest):
    """Create (or update) a draft OKR immediately and extract KRs asynchronously in background."""
    now = utc_now_iso()
    user_title = payload.objective_title.strip()
    auto_title = False
    if not user_title:
        auto_title = True
        snippet = payload.raw_text.strip().splitlines()[0][:24]
        user_title = f"{snippet}…" if len(payload.raw_text.strip()) > 24 else snippet
    period = payload.period_key.strip() or "2026-12"

    with _db_mod.db.session() as conn:
        if payload.goal_id:
            existing = conn.execute("SELECT * FROM goals WHERE id = ?", (payload.goal_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="目标不存在。")
            gid = payload.goal_id
            conn.execute(
                """
                UPDATE goals
                SET title = ?, description = ?, level = ?, period_key = ?,
                    extraction_status = 'pending', extraction_progress = 10,
                    extraction_step = '已加入后台队列，准备调用 AI 提炼…',
                    extraction_error = '', updated_at = ?
                WHERE id = ?
                """,
                (user_title, payload.raw_text.strip(), payload.level, period, now, gid),
            )
        else:
            gid = new_id("gol")
            conn.execute(
                """
                INSERT INTO goals (
                    id, title, description, level, period_key, parent_id, status, progress,
                    is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                    extraction_error, extraction_model, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, NULL, 'active', 0, 1, '', 'pending', '已创建 OKR 草稿，准备启动后台 AI 提炼…', 10, '', '', '', ?, ?)
                """,
                (gid, user_title, payload.raw_text.strip(), payload.level, period, now, now),
            )
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (gid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]

    spawn_background_task(
        sop_engine.run_okr_extraction_job(
            goal_id=gid,
            raw_text=payload.raw_text,
            objective_title="" if auto_title else user_title,
            level=payload.level,
            period_key=period,
            provider_id=payload.provider_id,
            replace_title_if_auto=auto_title,
        )
    )

    return {"ok": True, "goal": enriched}


@router.get("/goals/extraction-jobs")
def list_goal_extraction_jobs():
    with _db_mod.db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM goals
                WHERE deleted_at = '' AND (extraction_status != 'idle' OR is_draft = 1)
                ORDER BY CASE WHEN extraction_status IN ('pending', 'running') THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 20
                """
            ).fetchall()
        ]
        enriched = _attach_krs(conn, rows)
    active_count = sum(1 for g in enriched if g.get("extraction_status") in ("pending", "running"))
    return {"jobs": enriched, "active_count": active_count}


@router.post("/goals/annual-wizard/step")
async def annual_goal_wizard_step(payload: AnnualWizardStepRequest):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    now = get_local_now(tz_name)
    period_key = (payload.period_key or "").strip() or str(now.year)
    try:
        result = await sop_engine.run_annual_goal_wizard_step(
            period_key=period_key,
            user_input=payload.user_input,
            current_draft=payload.current_draft,
            answers=payload.answers,
            round_num=payload.round_num,
            provider_id=payload.provider_id,
        )
        return {"ok": True, **result}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/goals/{goal_id}/decompose-monthly-async")
async def decompose_annual_goal_to_monthly_async(goal_id: str, payload: DecomposeMonthlyRequest):
    """Create draft Monthly OKR(s) linked to an Annual OKR and decompose KRs asynchronously."""
    now = utc_now_iso()
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    keys = [k.strip() for k in (payload.month_period_keys or []) if k.strip()]
    if not keys and payload.month_period_key and payload.month_period_key.strip():
        keys = [payload.month_period_key.strip()]
    if not keys:
        keys = [f"{local_now.year}-{local_now.month:02d}"]
    keys = keys[:4]

    created_goals: List[Dict[str, Any]] = []
    with _db_mod.db.session() as conn:
        yg = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not yg:
            raise HTTPException(status_code=404, detail="未找到对应的年度 OKR。")
        if yg["level"] != "year":
            raise HTTPException(status_code=400, detail="仅支持从年度 OKR 拆解生成月度 OKR。")

        for mk in keys:
            mid = new_id("gol")
            placeholder_title = f"{mk} 推进「{yg['title'][:18]}」"
            conn.execute(
                """
                INSERT INTO goals (
                    id, title, description, level, period_key, parent_id, status, progress,
                    is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                    extraction_error, extraction_model, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, 'month', ?, ?, 'active', 0, 1, '', 'pending', '已创建月度 OKR 草稿，正在按年度目标拆解…', 10, '', '', '', ?, ?)
                """,
                (mid, placeholder_title, f"拆解自年度 OKR：{yg['title']}", mk, goal_id, now, now),
            )
            row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (mid,)).fetchone())
            created_goals.append(_attach_krs(conn, [row])[0])

    for g_obj in created_goals:
        spawn_background_task(
            sop_engine.run_monthly_okr_decomposition_job(
                month_goal_id=g_obj["id"],
                year_goal_id=goal_id,
                month_period_key=g_obj["period_key"],
                user_focus=payload.user_focus.strip(),
                provider_id=payload.provider_id,
            )
        )

    return {"ok": True, "goals": created_goals, "goal": created_goals[0]}


@router.post("/goals/{goal_id}/decompose-weekly-async")
async def decompose_monthly_goal_to_weekly_async(goal_id: str, payload: DecomposeWeeklyRequest):
    """Create a draft Weekly OKR linked to a Monthly OKR and decompose its KRs asynchronously."""
    now = utc_now_iso()
    week_key = payload.week_period_key.strip()
    with _db_mod.db.session() as conn:
        mg = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not mg:
            raise HTTPException(status_code=404, detail="未找到对应的月度 OKR。")
        if mg["level"] != "month":
            raise HTTPException(status_code=400, detail="仅支持从月度 OKR 拆解生成周度 OKR。")

        wid = new_id("gol")
        placeholder_title = f"{week_key} 推进「{mg['title'][:20]}」"
        conn.execute(
            """
            INSERT INTO goals (
                id, title, description, level, period_key, parent_id, status, progress,
                is_draft, ai_rationale, extraction_status, extraction_step, extraction_progress,
                extraction_error, extraction_model, notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, 'week', ?, ?, 'active', 0, 1, '', 'pending', '已创建周度 OKR 草稿，正在按月度 OKR 缺口拆解…', 10, '', '', '', ?, ?)
            """,
            (wid, placeholder_title, f"拆解自月度 OKR：{mg['title']}", week_key, goal_id, now, now),
        )
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (wid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]

    spawn_background_task(
        sop_engine.run_weekly_okr_decomposition_job(
            week_goal_id=wid,
            month_goal_id=goal_id,
            week_period_key=week_key,
            user_focus=payload.user_focus.strip(),
            provider_id=payload.provider_id,
        )
    )
    return {"ok": True, "goal": enriched}


@router.post("/goals/{goal_id}/publish")
async def publish_draft_goal(goal_id: str):
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标不存在。")
        conn.execute("UPDATE goals SET is_draft = 0, updated_at = ? WHERE id = ?", (now, goal_id))
        updated = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated])[0]
    warning = await try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.get("/goals")
def list_goals(level: Optional[str] = None, period_key: Optional[str] = None, status: Optional[str] = None):
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if level:
        clauses.append("level = ?")
        params.append(level)
    if period_key:
        clauses.append("period_key = ?")
        params.append(period_key)
    if status:
        clauses.append("status = ?")
        params.append(status)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _db_mod.db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT * FROM goals {where} ORDER BY level ASC, period_key DESC, created_at ASC", params
            ).fetchall()
        ]
        enriched = _attach_krs(conn, rows)
        if enriched:
            agent_goal_ids = {
                r["adopted_entity_id"]
                for r in conn.execute(
                    "SELECT adopted_entity_id FROM agent_sessions WHERE adopted_entity_type = 'goal' AND adopted_entity_id != ''"
                ).fetchall()
            }
            for g in enriched:
                if g["id"] in agent_goal_ids:
                    g["source"] = "agent_chat"
    return {"goals": enriched}


@router.post("/goals")
async def create_goal(payload: GoalCreate):
    gid = new_id("gol")
    now = utc_now_iso()
    yk = sop_engine._year_key_from_period(payload.period_key)
    need_auto_tag = False
    with _db_mod.db.session() as conn:
        if payload.level == "year":
            sop_engine.register_annual_tags(conn, yk, [payload.tag] + [kr.tag for kr in payload.key_results])
        pool = sop_engine._list_year_tag_names_conn(conn, yk)
        goal_tag = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True)
        conn.execute(
            """
            INSERT INTO goals (id, title, description, tag, level, period_key, parent_id, status, progress, is_draft, notion_page_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '', ?, ?)
            """,
            (gid, payload.title.strip(), payload.description, goal_tag, payload.level, payload.period_key, payload.parent_id, payload.progress, 1 if payload.is_draft else 0, now, now),
        )
        for idx, kr in enumerate(payload.key_results):
            kr_id = new_id("kr")
            kr_tag = sop_engine._enforce_tag_pool(kr.tag or goal_tag, pool, allow_empty=True)
            if payload.level == "year" and not kr_tag:
                need_auto_tag = True
            conn.execute(
                """
                INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    kr_id,
                    gid,
                    kr.title.strip(),
                    kr.metric_name.strip(),
                    kr.criteria.strip(),
                    kr_tag,
                    kr.target_value,
                    kr.current_value,
                    kr.unit.strip() or "%",
                    kr.weight,
                    kr.progress,
                    idx,
                    now,
                    now,
                ),
            )
        if payload.key_results:
            _recalculate_goal_progress(conn, gid)
        elif payload.level == "year" and not goal_tag:
            need_auto_tag = True
        row = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (gid,)).fetchone())
        enriched = _attach_krs(conn, [row])[0]
    if need_auto_tag:
        spawn_background_task(sop_engine.auto_tag_annual_goal(gid))
    warning = await try_notion(notion_sync.sync_goal(gid))
    return {"goal": enriched, "notion_warning": warning}


@router.patch("/goals/{goal_id}")
async def update_goal(goal_id: str, payload: GoalPatch):
    if payload.progress is not None:
        raise HTTPException(
            status_code=400,
            detail="OKR 目标进度不允许手动修改，请前往「周期复盘」生成复盘报告自动评估回写。",
        )
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标不存在。")
        eff_level = payload.level if (payload.level in ("year", "month", "week")) else row["level"]
        eff_period = payload.period_key.strip() if payload.period_key is not None else row["period_key"]
        yk = sop_engine._year_key_from_period(eff_period)
        if eff_level == "year":
            cand_tags = ([payload.tag] if payload.tag else []) + ([kr.tag for kr in (payload.key_results or []) if kr.tag])
            if cand_tags:
                sop_engine.register_annual_tags(conn, yk, cand_tags)
        pool = sop_engine._list_year_tag_names_conn(conn, yk)

        updates: Dict[str, Any] = {}
        if payload.title is not None:
            updates["title"] = payload.title.strip()
        if payload.description is not None:
            updates["description"] = payload.description
        if payload.tag is not None:
            updates["tag"] = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True) if payload.tag.strip() else ""
        if payload.level is not None and payload.level in ("year", "month", "week"):
            updates["level"] = payload.level
        if payload.period_key is not None:
            updates["period_key"] = payload.period_key.strip()
        if payload.status is not None:
            updates["status"] = payload.status
        if payload.is_draft is not None:
            updates["is_draft"] = 1 if payload.is_draft else 0
        if payload.parent_id is not None:
            updates["parent_id"] = payload.parent_id or None
        updates["updated_at"] = now
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE goals SET {set_sql} WHERE id = ?", list(updates.values()) + [goal_id])

        if payload.key_results is not None:
            # Preserve existing review-written progress & current_value for matched KR IDs
            existing_krs = {
                r["id"]: dict(r)
                for r in conn.execute("SELECT id, current_value, progress FROM key_results WHERE goal_id = ?", (goal_id,)).fetchall()
            }
            conn.execute("DELETE FROM key_results WHERE goal_id = ?", (goal_id,))
            for idx, kr in enumerate(payload.key_results):
                kr_id = kr.id if (kr.id and kr.id.startswith("kr_")) else new_id("kr")
                prev = existing_krs.get(kr_id)
                cur_val = prev["current_value"] if prev else 0.0
                pct_val = prev["progress"] if prev else 0
                kr_tag = sop_engine._enforce_tag_pool(kr.tag, pool, allow_empty=True) if kr.tag.strip() else ""
                conn.execute(
                    """
                    INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        kr_id,
                        goal_id,
                        kr.title.strip(),
                        kr.metric_name.strip(),
                        kr.criteria.strip(),
                        kr_tag,
                        kr.target_value,
                        cur_val,
                        kr.unit.strip() or "%",
                        kr.weight,
                        pct_val,
                        idx,
                        now,
                        now,
                    ),
                )
            _recalculate_goal_progress(conn, goal_id)

        updated = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated])[0]

    warning = await try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.patch("/goals/{goal_id}/krs/{kr_id}")
async def update_key_result(goal_id: str, kr_id: str, payload: KeyResultPatch):
    if payload.progress is not None or payload.current_value is not None:
        raise HTTPException(
            status_code=400,
            detail="KR 进度与当前值不允许手动修改，请通过「周期复盘」生成复盘报告自动评估回写。",
        )
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        kr = conn.execute("SELECT * FROM key_results WHERE id = ? AND goal_id = ?", (kr_id, goal_id)).fetchone()
        if not kr:
            raise HTTPException(status_code=404, detail="未找到该关键结果（KR）。")
        g_row = conn.execute("SELECT level, period_key FROM goals WHERE id = ?", (goal_id,)).fetchone()
        updates: Dict[str, Any] = {}
        for field in ("title", "metric_name", "criteria", "target_value", "unit", "weight"):
            val = getattr(payload, field)
            if val is not None:
                updates[field] = val.strip() if isinstance(val, str) else val
        if payload.tag is not None:
            yk = sop_engine._year_key_from_period(g_row["period_key"] if g_row else "")
            if g_row and g_row["level"] == "year" and payload.tag.strip():
                sop_engine.register_annual_tags(conn, yk, [payload.tag])
            pool = sop_engine._list_year_tag_names_conn(conn, yk)
            updates["tag"] = sop_engine._enforce_tag_pool(payload.tag, pool, allow_empty=True) if payload.tag.strip() else ""
        updates["updated_at"] = now
        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE key_results SET {set_sql} WHERE id = ?", list(updates.values()) + [kr_id])
        _recalculate_goal_progress(conn, goal_id)
        updated_goal = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated_goal])[0]

    warning = await try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


# ---------- Annual Goal Tags Management (Max 12 per Year + AI Backfill) ----------
@router.get("/tags")
def list_goal_tags(year_key: Optional[str] = None):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    yk = sop_engine._year_key_from_period(year_key or str(get_local_now(tz_name).year))
    with _db_mod.db.session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, year_key, name, created_at, updated_at FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC, name ASC",
                (yk,),
            ).fetchall()
        ]
        # Aggregate KR/goal usage & progress stats per tag within this year
        kr_rows = conn.execute(
            """
            SELECT kr.tag, kr.progress, kr.weight, g.level
            FROM key_results kr
            JOIN goals g ON g.id = kr.goal_id
            WHERE g.period_key LIKE ? AND g.deleted_at = '' AND g.is_draft = 0 AND g.status != 'archived' AND kr.tag != ''
            """,
            (f"{yk}%",),
        ).fetchall()
        stats: Dict[str, Dict[str, Any]] = {}
        for r in kr_rows:
            tname = r["tag"]
            st = stats.setdefault(tname, {"kr_count": 0, "pct_sum": 0.0})
            st["kr_count"] += 1
            st["pct_sum"] += float(r["progress"] or 0)
        for row in rows:
            st = stats.get(row["name"], {"kr_count": 0, "pct_sum": 0.0})
            row["kr_count"] = st["kr_count"]
            row["avg_progress"] = int(round(st["pct_sum"] / st["kr_count"])) if st["kr_count"] else 0
        rows.sort(key=lambda r: (-int(r.get("kr_count") or 0), str(r.get("name") or "")))
    return {"year_key": yk, "max_tags": sop_engine.MAX_ANNUAL_TAGS, "tags": rows}


@router.post("/tags")
def create_goal_tag(payload: GoalTagCreate):
    yk = sop_engine._year_key_from_period(payload.year_key)
    name = sop_engine._clean_tag_name(payload.name)
    if not name:
        raise HTTPException(status_code=400, detail="标签名称不能为空。")
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        existing = sop_engine._list_year_tag_names_conn(conn, yk)
        if name in existing:
            raise HTTPException(status_code=400, detail=f"{yk} 年已存在标签「{name}」。")
        if len(existing) >= sop_engine.MAX_ANNUAL_TAGS:
            raise HTTPException(status_code=400, detail=f"每个年度最多设置 {sop_engine.MAX_ANNUAL_TAGS} 个标签，请先删减或修改现有标签。")
        # If previously deprecated with same name, cleanly restore it instead of failing UNIQUE constraint
        prev_del = conn.execute(
            "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND deleted_at != ''",
            (yk, name),
        ).fetchone()
        if prev_del:
            tid = prev_del["id"]
            conn.execute("UPDATE goal_tags SET deleted_at = '', updated_at = ? WHERE id = ?", (now, tid))
        else:
            tid = new_id("tag")
            conn.execute(
                "INSERT INTO goal_tags (id, year_key, name, deleted_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
                (tid, yk, name, now, now),
            )
        row = dict(conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tid,)).fetchone())
    return {"ok": True, "tag": row}


@router.patch("/tags/{tag_id}")
def update_goal_tag(tag_id: str, payload: GoalTagPatch):
    new_name = sop_engine._clean_tag_name(payload.name)
    if not new_name:
        raise HTTPException(status_code=400, detail="标签名称不能为空。")
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tag_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="标签不存在。")
        yk = row["year_key"]
        old_name = row["name"]
        if new_name != old_name:
            dup = conn.execute(
                "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND id != ?",
                (yk, new_name, tag_id),
            ).fetchone()
            if dup:
                raise HTTPException(status_code=400, detail=f"{yk} 年已存在同名标签「{new_name}」。")
            conn.execute("UPDATE goal_tags SET name = ?, updated_at = ? WHERE id = ?", (new_name, now, tag_id))
            # Cascade rename across goals & KRs in the same year
            conn.execute(
                "UPDATE goals SET tag = ?, updated_at = ? WHERE period_key LIKE ? AND tag = ?",
                (new_name, now, f"{yk}%", old_name),
            )
            conn.execute(
                """
                UPDATE key_results SET tag = ?, updated_at = ?
                WHERE tag = ? AND goal_id IN (SELECT id FROM goals WHERE period_key LIKE ?)
                """,
                (new_name, now, old_name, f"{yk}%"),
            )
        updated = dict(conn.execute("SELECT * FROM goal_tags WHERE id = ?", (tag_id,)).fetchone())
    return {"ok": True, "tag": updated}


@router.delete("/tags/{tag_id}")
def delete_goal_tag(tag_id: str):
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM goal_tags WHERE id = ? AND deleted_at = ''", (tag_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="标签不存在。")
        old_name = row["name"]
        conn.execute("UPDATE goal_tags SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, tag_id))
    return {"ok": True, "deleted": old_name, "deprecated": True, "retention_days": trash_service.get_retention_days()}


@router.post("/tags/backfill")
async def backfill_goal_tags(payload: GoalTagBackfillRequest):
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    yk = sop_engine._year_key_from_period(payload.year_key or str(get_local_now(tz_name).year))
    try:
        result = await sop_engine.backfill_goal_tags(
            year_key=yk,
            force=payload.force,
            provider_id=payload.provider_id,
        )
        return {"ok": True, **result}
    except (LLMError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/goals/{goal_id}/krs/{kr_id}")
async def delete_key_result(goal_id: str, kr_id: str):
    with _db_mod.db.session() as conn:
        cur = conn.execute("DELETE FROM key_results WHERE id = ? AND goal_id = ?", (kr_id, goal_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该关键结果（KR）。")
        _recalculate_goal_progress(conn, goal_id)
        updated_goal = dict(conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone())
        enriched = _attach_krs(conn, [updated_goal])[0]
    warning = await try_notion(notion_sync.sync_goal(goal_id))
    return {"goal": enriched, "notion_warning": warning}


@router.delete("/goals/{goal_id}")
def delete_goal(goal_id: str):
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        cur = conn.execute("UPDATE goals SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (now, now, goal_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="目标不存在。")
    return {"ok": True, "deprecated": True, "retention_days": trash_service.get_retention_days()}


