"""Markdown Document Import & Batch Goal/Plan/Task Generation Service.

Pipeline:
1. Deterministic AST pre-parser & heading-aware chunking (`md_parser.py`)
2. Chunked AI semantic extraction (with graceful offline/rule fallback)
3. Post-LLM guard: multi-O domain separation, KR weight normalization (sum=100%), tag pool guard
4. Workspace deduplication against existing active goals, plan drafts, tasks & memories
5. Single-transaction atomic commit (`goals`, `key_results`, `plan_drafts`, `tasks`, `user_memories`, optional `weekly_planner_profile`)
6. One-click lossless batch revert (soft-deletes created entities into Trash)
"""

from __future__ import annotations

import asyncio
import copy
import json
import re
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.services.llm_router import extract_json_payload, llm_router
from backend.services.md_parser import (
    _infer_concise_tag,
    chunk_markdown_for_llm,
    parse_markdown_ast,
    rule_parse_markdown,
)
from backend.services.sop_engine import sop_engine
from backend.services.sop_utils import (
    current_period_key,
    get_local_now,
    normalize_kr_weights,
    parse_hhmm,
    task_titles_highly_similar,
)
from backend.services.weekly_planner_engine import save_weekly_planner_profile

VALID_IMPORT_SCOPES = ("all", "goals_only", "plans_only")
VALID_PARSE_MODES = ("ai", "rule")
VALID_TASK_KINDS = ("must", "goal_advance", "maintenance", "optional")

_ACTIVE_IMPORT_TASKS: Dict[str, asyncio.Task] = {}


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def _norm_title_cmp(text: str) -> str:
    return re.sub(r"[\s\-—–_｜|:：,，.。()（）【】\[\]「」《》]+", "", str(text or "").strip().lower())


def _serialize_job(row: Any, *, include_payload: bool = True) -> Dict[str, Any]:
    d = dict(row)
    out = {
        "id": d["id"],
        "title": d["title"],
        "source_files": _safe_json(d.get("source_files_json"), []),
        "raw_excerpt": d.get("raw_excerpt") or "",
        "options": _safe_json(d.get("options_json"), {}),
        "status": d.get("status") or "pending",
        "progress": int(d.get("progress") or 0),
        "step": d.get("step") or "",
        "error": d.get("error") or "",
        "model_used": d.get("model_used") or "",
        "commit_result": _safe_json(d.get("commit_result_json"), {}),
        "created_at": d.get("created_at") or "",
        "updated_at": d.get("updated_at") or "",
    }
    if include_payload:
        out["parsed_payload"] = _safe_json(d.get("parsed_payload_json"), {})
    else:
        payload = _safe_json(d.get("parsed_payload_json"), {})
        out["counts"] = {
            "goals": len(payload.get("goals") or []),
            "plan_drafts": len(payload.get("plan_drafts") or []),
            "tasks": len(payload.get("tasks") or []),
            "memories": len(payload.get("memory_suggestions") or []),
        }
    return out


def _update_job_progress(job_id: str, *, status: Optional[str] = None, progress: Optional[int] = None, step: Optional[str] = None, error: Optional[str] = None) -> None:
    fields = ["updated_at = ?"]
    vals: List[Any] = [utc_now_iso()]
    if status is not None:
        fields.append("status = ?")
        vals.append(status)
    if progress is not None:
        fields.append("progress = ?")
        vals.append(max(0, min(100, int(progress))))
    if step is not None:
        fields.append("step = ?")
        vals.append(step[:160])
    if error is not None:
        fields.append("error = ?")
        vals.append(error[:500])
    vals.append(job_id)
    with _db_mod.db.session() as conn:
        conn.execute(f"UPDATE md_import_jobs SET {', '.join(fields)} WHERE id = ?", vals)


def create_import_job(
    *,
    files_data: List[Dict[str, str]],
    options: Dict[str, Any],
) -> Dict[str, Any]:
    if not files_data:
        raise ValueError("请至少上传一份 Markdown 文档或粘贴 Markdown 内容。")
    if len(files_data) > 10:
        raise ValueError("单次最多同时导入 10 份文档。")

    source_files_meta = []
    combined_excerpt = ""
    for f in files_data:
        content = str(f.get("content") or "")
        if not content.strip():
            continue
        if len(content.encode("utf-8")) > 600_000:
            raise ValueError(f"文档「{f.get('filename', 'document.md')}」超过 500KB 大小限制，请拆分后导入。")
        source_files_meta.append(
            {
                "filename": str(f.get("filename") or "pasted.md")[:120],
                "size_bytes": len(content.encode("utf-8")),
                "char_count": len(content),
            }
        )
        if not combined_excerpt:
            combined_excerpt = content.strip()[:500]

    if not source_files_meta:
        raise ValueError("文档内容为空，无法解析。")

    title = (
        source_files_meta[0]["filename"].rsplit(".", 1)[0]
        if len(source_files_meta) == 1
        else f"{source_files_meta[0]['filename'].rsplit('.', 1)[0]} 等 {len(source_files_meta)} 份文档"
    )
    clean_opts = {
        "import_scope": options.get("import_scope") if options.get("import_scope") in VALID_IMPORT_SCOPES else "all",
        "parse_mode": options.get("parse_mode") if options.get("parse_mode") in VALID_PARSE_MODES else "ai",
        "default_period_key": str(options.get("default_period_key") or "").strip()[:20],
        "extra_instruction": str(options.get("extra_instruction") or "").strip()[:600],
        "provider_id": str(options.get("provider_id") or "").strip(),
    }

    jid = new_id("mdi")
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO md_import_jobs (
                id, title, source_files_json, raw_excerpt, options_json,
                status, progress, step, error, model_used,
                parsed_payload_json, commit_result_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'pending', 5, '正在读取文档结构…', '', '', '{}', '{}', ?, ?)
            """,
            (
                jid,
                title[:120],
                json.dumps(source_files_meta, ensure_ascii=False),
                combined_excerpt,
                json.dumps(clean_opts, ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM md_import_jobs WHERE id = ?", (jid,)).fetchone()
    return _serialize_job(row, include_payload=False)


def _post_process_and_guard(
    raw_payload: Dict[str, Any],
    *,
    rule_baseline: Dict[str, Any],
    import_scope: str,
    default_period: str,
    fallback_year: str,
) -> Dict[str, Any]:
    """Enforce multi-O separation, KR weights summing to 100%, clean fields, and merge with rule baseline."""
    eff_period = (default_period or raw_payload.get("detected_period_hint") or rule_baseline.get("detected_period_hint") or fallback_year).strip()
    def_goal_lvl = "week" if "-W" in eff_period.upper() else ("month" if re.match(r"^\d{4}-\d{2}$", eff_period) else "year")

    # 1. Normalize goals + apply Multi-O Domain Split Guard
    raw_goals = raw_payload.get("goals") if isinstance(raw_payload.get("goals"), list) else []
    norm_goals: List[Dict[str, Any]] = []
    seen_goal_keys = set()
    g_seq = 0

    for g in raw_goals:
        if not isinstance(g, dict):
            continue
        title = str(g.get("title") or "").strip()
        if not title:
            continue
        lvl = str(g.get("level") or def_goal_lvl).strip().lower()
        if lvl not in ("year", "month", "week"):
            lvl = def_goal_lvl
        pk = str(g.get("period_key") or eff_period).strip()
        if lvl == "year" and len(pk) >= 4 and pk[:4].isdigit():
            pk = pk[:4]
        desc = str(g.get("description") or "").strip()
        g_tag = str(g.get("tag") or "").strip()[:16] or _infer_concise_tag(title, desc)

        raw_krs = g.get("key_results") if isinstance(g.get("key_results"), list) else []
        cleaned_krs: List[Dict[str, Any]] = []
        for idx, kr in enumerate(raw_krs[:6]):
            if not isinstance(kr, dict):
                continue
            kt = str(kr.get("title") or "").strip()
            if not kt:
                continue
            try:
                tv = float(kr.get("target_value", 100) or 100)
                if tv <= 0:
                    tv = 100.0
            except (TypeError, ValueError):
                tv = 100.0
            kr_tag = str(kr.get("tag") or g_tag).strip()[:16] or g_tag
            cleaned_krs.append(
                {
                    "title": kt[:200],
                    "tag": kr_tag,
                    "metric_name": str(kr.get("metric_name") or "达成度").strip()[:60],
                    "criteria": str(kr.get("criteria") or "按期达成阶段标准").strip()[:200],
                    "target_value": tv,
                    "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                    "weight": kr.get("weight", 0),
                    "sort_order": idx,
                }
            )
        if not cleaned_krs:
            cleaned_krs = [
                {
                    "title": f"完成「{title}」核心阶段交付",
                    "tag": g_tag,
                    "metric_name": "达成度",
                    "criteria": desc[:100] or "按期完成阶段目标",
                    "target_value": 100.0,
                    "unit": "%",
                    "weight": 100,
                    "sort_order": 0,
                }
            ]

        # Post-LLM Multi-O Split Guard: if only 1 goal was returned overall AND its KRs mix >= 2 distinct domain tags, split!
        if len(raw_goals) == 1:
            grouped_krs: Dict[str, List[Dict[str, Any]]] = {}
            for k in cleaned_krs:
                grouped_krs.setdefault(k["tag"], []).append(k)
            if len(grouped_krs) >= 2:
                for sub_tag, sub_krs in grouped_krs.items():
                    g_seq += 1
                    sub_title = f"{sub_tag}方向核心目标"
                    norm_goals.append(
                        {
                            "temp_id": f"tmp_g{g_seq}",
                            "parent_temp_id": g.get("parent_temp_id"),
                            "title": sub_title,
                            "level": lvl,
                            "period_key": pk,
                            "tag": sub_tag,
                            "description": desc,
                            "rationale": f"检测到多方向混合，已自动按「{sub_tag}」独立拆分 Objective。",
                            "source_section": str(g.get("source_section") or ""),
                            "confidence": str(g.get("confidence") or "high"),
                            "selected": True,
                            "key_results": normalize_kr_weights(sub_krs),
                        }
                    )
                continue

        dedup_k = (lvl, pk, _norm_title_cmp(title))
        if dedup_k in seen_goal_keys:
            continue
        seen_goal_keys.add(dedup_k)
        g_seq += 1
        norm_goals.append(
            {
                "temp_id": str(g.get("temp_id") or f"tmp_g{g_seq}"),
                "parent_temp_id": g.get("parent_temp_id"),
                "title": title[:160],
                "level": lvl,
                "period_key": pk,
                "tag": g_tag,
                "description": desc[:600],
                "rationale": str(g.get("rationale") or "").strip()[:300],
                "source_section": str(g.get("source_section") or "")[:140],
                "confidence": str(g.get("confidence") or "high") if str(g.get("confidence") or "high") in ("high", "medium", "low") else "high",
                "selected": bool(g.get("selected", True)),
                "key_results": normalize_kr_weights(cleaned_krs),
            }
        )

    if import_scope == "plans_only":
        norm_goals = []

    valid_goal_tmp_ids = {g["temp_id"] for g in norm_goals}

    # 2. Normalize plan drafts
    raw_drafts = raw_payload.get("plan_drafts") if isinstance(raw_payload.get("plan_drafts"), list) else []
    norm_drafts: List[Dict[str, Any]] = []
    if import_scope != "goals_only":
        seen_draft_keys = set()
        for idx, d in enumerate(raw_drafts[:12], start=1):
            if not isinstance(d, dict):
                continue
            dt = str(d.get("title") or "").strip()
            if not dt:
                continue
            dlvl = str(d.get("level") or "week").strip().lower()
            if dlvl not in ("year", "month", "week", "day"):
                dlvl = "week"
            dpk = str(d.get("period_key") or "").strip()
            if not dpk:
                dpk = eff_period if dlvl == "year" else ""
            dk = (dlvl, _norm_title_cmp(dt))
            if dk in seen_draft_keys:
                continue
            seen_draft_keys.add(dk)
            norm_drafts.append(
                {
                    "temp_id": str(d.get("temp_id") or f"tmp_d{idx}"),
                    "title": dt[:120],
                    "level": dlvl,
                    "period_key": dpk,
                    "summary": str(d.get("summary") or "").strip()[:400],
                    "markdown": str(d.get("markdown") or d.get("summary") or "").strip()[:8000],
                    "source_section": str(d.get("source_section") or "")[:140],
                    "confidence": str(d.get("confidence") or "high"),
                    "selected": bool(d.get("selected", True)),
                }
            )

    # 3. Normalize tasks
    raw_tasks = raw_payload.get("tasks") if isinstance(raw_payload.get("tasks"), list) else []
    norm_tasks: List[Dict[str, Any]] = []
    if import_scope != "goals_only":
        seen_task_keys = set()
        for idx, t in enumerate(raw_tasks[:80], start=1):
            if not isinstance(t, dict):
                continue
            tt = str(t.get("title") or "").strip()
            if not tt:
                continue
            dk = _norm_title_cmp(tt)
            if dk in seen_task_keys:
                continue
            seen_task_keys.add(dk)
            prio = str(t.get("priority") or "P1").upper()
            if prio not in ("P0", "P1", "P2"):
                prio = "P1"
            tkind = str(t.get("task_kind") or "goal_advance").lower()
            if tkind not in VALID_TASK_KINDS:
                tkind = "goal_advance"
            plvl = str(t.get("plan_level") or "week").lower()
            if plvl not in ("day", "week", "month", "year"):
                plvl = "week"
            try:
                dur = max(15, min(360, int(t.get("duration_minutes") or 45)))
            except (TypeError, ValueError):
                dur = 45
            st = str(t.get("start_time") or "").strip()
            et = str(t.get("end_time") or "").strip()
            if st and parse_hhmm(st) is None:
                st = ""
            if et and parse_hhmm(et) is None:
                et = ""
            gtid = str(t.get("goal_temp_id") or "").strip()
            if gtid not in valid_goal_tmp_ids:
                gtid = None
            rec = str(t.get("recurrence_rule") or "").strip().lower()
            if rec not in ("", "daily", "weekdays", "weekends", "weekly"):
                rec = ""
            norm_tasks.append(
                {
                    "temp_id": str(t.get("temp_id") or f"tmp_t{idx}"),
                    "goal_temp_id": gtid,
                    "title": tt[:160],
                    "description": str(t.get("description") or "").strip()[:400],
                    "priority": prio,
                    "task_kind": tkind,
                    "plan_level": plvl,
                    "scheduled_date": str(t.get("scheduled_date") or "").strip()[:10],
                    "start_time": st,
                    "end_time": et,
                    "duration_minutes": dur,
                    "due_date": str(t.get("due_date") or "").strip()[:10],
                    "allow_split": bool(t.get("allow_split", dur >= 60)),
                    "is_fixed_event": bool(t.get("is_fixed_event", False)),
                    "recurrence_rule": rec,
                    "source_section": str(t.get("source_section") or "")[:140],
                    "confidence": str(t.get("confidence") or "high"),
                    "selected": bool(t.get("selected", True)),
                }
            )

    # 4. Normalize memory suggestions & profile suggestion (merge rule baseline if LLM omitted them)
    raw_mems = raw_payload.get("memory_suggestions") if isinstance(raw_payload.get("memory_suggestions"), list) else []
    if not raw_mems and rule_baseline.get("memory_suggestions"):
        raw_mems = rule_baseline["memory_suggestions"]
    norm_mems: List[Dict[str, Any]] = []
    seen_mems = set()
    for idx, m in enumerate(raw_mems[:15], start=1):
        if not isinstance(m, dict):
            continue
        rt = str(m.get("rule_text") or "").strip()
        if len(rt) < 4:
            continue
        mk = _norm_title_cmp(rt)[:32]
        if mk in seen_mems:
            continue
        seen_mems.add(mk)
        cat = str(m.get("category") or "habit_constraint").strip().lower()
        if cat not in ("buffer", "energy_window", "block_rule", "habit_constraint", "general"):
            cat = "habit_constraint"
        norm_mems.append(
            {
                "temp_id": f"tmp_m{idx}",
                "category": cat,
                "rule_text": rt[:200],
                "trigger_tags": [str(x).strip()[:16] for x in (m.get("trigger_tags") or []) if str(x).strip()][:5],
                "source_section": str(m.get("source_section") or "")[:140],
                "selected": bool(m.get("selected", True)),
            }
        )

    prof_sug = raw_payload.get("profile_suggestion") if isinstance(raw_payload.get("profile_suggestion"), dict) else {}
    if not prof_sug and isinstance(rule_baseline.get("profile_suggestion"), dict):
        prof_sug = copy.deepcopy(rule_baseline["profile_suggestion"])

    return {
        "doc_summary": str(raw_payload.get("doc_summary") or rule_baseline.get("doc_summary") or "文档解析完成").strip(),
        "detected_period_hint": eff_period,
        "goals": norm_goals,
        "plan_drafts": norm_drafts,
        "tasks": norm_tasks,
        "memory_suggestions": norm_mems,
        "profile_suggestion": prof_sug,
        "apply_profile_suggestion": False,
        "already_done": rule_baseline.get("already_done") or [],
    }


def _annotate_duplicates(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Compare extracted goals, drafts, tasks & memories against existing DB rows to prevent duplicate pollution."""
    with _db_mod.db.session() as conn:
        ex_goals = [
            dict(r)
            for r in conn.execute("SELECT id, title, level, period_key, tag FROM goals WHERE deleted_at = '' AND is_draft = 0").fetchall()
        ]
        ex_drafts = [
            dict(r)
            for r in conn.execute("SELECT id, title, level, period_key FROM plan_drafts WHERE deleted_at = ''").fetchall()
        ]
        ex_tasks = [
            dict(r)
            for r in conn.execute("SELECT id, title, scheduled_date, status FROM tasks WHERE deleted_at = '' AND status NOT IN ('cancelled')").fetchall()
        ]
        ex_mems = [
            dict(r)
            for r in conn.execute("SELECT id, rule_text FROM user_memories WHERE deleted_at = '' AND is_active = 1").fetchall()
        ]

    dup_count = 0

    for g in payload.get("goals") or []:
        g_norm = _norm_title_cmp(g["title"])
        match_status = "none"
        match_id = ""
        match_title = ""
        for eg in ex_goals:
            if eg["level"] != g["level"] or (g["period_key"] and eg["period_key"] != g["period_key"]):
                continue
            e_norm = _norm_title_cmp(eg["title"])
            if e_norm == g_norm:
                match_status = "exact"
                match_id = eg["id"]
                match_title = eg["title"]
                break
            if task_titles_highly_similar(g["title"], eg["title"]):
                match_status = "similar"
                match_id = eg["id"]
                match_title = eg["title"]
        g["duplicate_status"] = match_status
        g["matched_existing_id"] = match_id
        g["matched_existing_title"] = match_title
        if match_status == "exact":
            g["conflict_action"] = "skip"
            g["selected"] = False
            dup_count += 1
        elif match_status == "similar":
            g["conflict_action"] = "create_new"
            dup_count += 1
        else:
            g["conflict_action"] = "create_new"

    for d in payload.get("plan_drafts") or []:
        d_norm = _norm_title_cmp(d["title"])
        match_status = "none"
        match_id = ""
        match_title = ""
        for ed in ex_drafts:
            if ed["level"] == d["level"] and _norm_title_cmp(ed["title"]) == d_norm:
                match_status = "exact"
                match_id = ed["id"]
                match_title = ed["title"]
                break
        d["duplicate_status"] = match_status
        d["matched_existing_id"] = match_id
        d["matched_existing_title"] = match_title
        if match_status == "exact":
            d["selected"] = False
            dup_count += 1

    for t in payload.get("tasks") or []:
        t_norm = _norm_title_cmp(t["title"])
        match_status = "none"
        match_id = ""
        match_title = ""
        for et in ex_tasks:
            e_norm = _norm_title_cmp(et["title"])
            if e_norm == t_norm:
                match_status = "exact"
                match_id = et["id"]
                match_title = et["title"]
                break
            if task_titles_highly_similar(t["title"], et["title"]):
                match_status = "similar"
                match_id = et["id"]
                match_title = et["title"]
        t["duplicate_status"] = match_status
        t["matched_existing_id"] = match_id
        t["matched_existing_title"] = match_title
        if match_status == "exact":
            t["selected"] = False
            dup_count += 1

    for m in payload.get("memory_suggestions") or []:
        m_norm = _norm_title_cmp(m["rule_text"])
        is_dup = any(_norm_title_cmp(em["rule_text"]) == m_norm for em in ex_mems)
        m["duplicate_status"] = "exact" if is_dup else "none"
        if is_dup:
            m["selected"] = False

    payload["duplicate_count"] = dup_count
    return payload


async def _llm_extract_chunks(
    *,
    job_id: str,
    global_outline: str,
    chunks: List[Dict[str, Any]],
    import_scope: str,
    default_period: str,
    extra_instruction: str,
    provider_id: str,
) -> Tuple[Optional[Dict[str, Any]], str]:
    """Run chunked AI extraction with strict multi-O JSON schema and graceful failure handling."""
    sys_prompt = (
        "你是 Clotho 个人规划系统的 Markdown 文档结构化解析引擎。\n"
        "请从用户导入的 Markdown 文档片段中，忠实、完整地提炼出结构化 JSON（目标 OKR、宏观计划草案、可执行任务/固定日程、长期作息/习惯约束）。\n\n"
        "核心解析铁律：\n"
        "1. **多方向独立拆 O 铁律**：文档中如果包含多个独立方向（例如 G1..G7，或绘画、内容运营、健康、商业学习等），必须拆分为各自独立的 Objective（每个 O 放在 goals 数组里单独一项），严禁合并成一个大杂烩 O！\n"
        "2. **阶段拆解转 KR**：若某目标下有季度/阶段安排表（Q1/Q2/Q3/Q4）或目标拆解清单，将其提炼为该目标下 2–4 条清晰可验收的 Key Results（权重总和 100）。\n"
        "3. **严禁伪造未设定的硬数字**：若文档明确说明「具体数量/收入尚未设定」，则用阶段成果标准作为验收准则（target_value=100, unit='%'），切勿编造 KPI 数字。\n"
        "4. **忽略已完成项**：文档中 `- [x]` 已勾选完成项不要建成新待办。\n"
        "5. **可执行任务归类**：区分 `must`（必须完成）、`goal_advance`（目标推进）、`maintenance`（维护性如规律运动）、`optional`（可选），并尽可能通过 `goal_temp_id` 关联到对应目标。\n"
        "6. **提取长期约束与偏好**：如文档描述了作息时间、工作时长上限、用餐/运动时段、不熬夜原则等，整理到 `memory_suggestions`（不强行变成任务）。\n\n"
        "严格输出合法 JSON 对象（不要输出多余解释）：\n"
        "{\n"
        '  "doc_summary": "一句话概括本片段主题",\n'
        '  "detected_period_hint": "如 2027 / 2026-12 / 2026-W52",\n'
        '  "goals": [{"temp_id": "tmp_g1", "parent_temp_id": null, "title": "单一方向目标标题", "level": "year|month|week", "period_key": "2027", "tag": "2-6字领域标签", "description": "简述", "source_section": "章节路径", "confidence": "high", "key_results": [{"title": "KR标题", "metric_name": "指标", "criteria": "验收标准", "target_value": 100, "unit": "%", "weight": 25, "tag": "同O标签"}]}],\n'
        '  "plan_drafts": [{"temp_id": "tmp_d1", "title": "计划标题", "level": "year|month|week|day", "period_key": "2027", "summary": "核心策略", "markdown": "要点Markdown", "source_section": "章节路径"}],\n'
        '  "tasks": [{"temp_id": "tmp_t1", "goal_temp_id": "tmp_g1", "title": "具体可执行任务", "description": "要点", "priority": "P0|P1|P2", "task_kind": "must|goal_advance|maintenance|optional", "plan_level": "week|day", "scheduled_date": "", "start_time": "", "end_time": "", "duration_minutes": 60, "due_date": "", "allow_split": true, "is_fixed_event": false, "recurrence_rule": "", "source_section": "章节路径"}],\n'
        '  "memory_suggestions": [{"category": "buffer|energy_window|block_rule|habit_constraint|general", "rule_text": "长期偏好规则", "trigger_tags": [], "source_section": "章节路径"}]\n'
        "}"
    )

    merged_goals: List[Dict[str, Any]] = []
    merged_drafts: List[Dict[str, Any]] = []
    merged_tasks: List[Dict[str, Any]] = []
    merged_mems: List[Dict[str, Any]] = []
    summaries: List[str] = []
    period_hint = default_period
    model_used = ""
    any_ok = False

    total_c = max(1, len(chunks))
    for idx, ch in enumerate(chunks):
        pct = 30 + int(((idx + 1) / total_c) * 48)
        _update_job_progress(job_id, progress=pct, step=f"AI 正在深度解析第 {idx + 1}/{total_c} 个文档片段…")
        user_payload = {
            "import_scope": import_scope,
            "default_period_key": default_period,
            "extra_instruction": extra_instruction,
            "global_document_outline": global_outline[:2000],
            "chunk_index": f"{idx + 1}/{total_c}",
            "chunk_sections": ch["sections"],
            "markdown_content": ch["content"],
        }
        try:
            res = await llm_router.chat(
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
                ],
                role="planning",
                temperature=0.2,
                expect_json=True,
                provider_id=provider_id or None,
                timeout=85.0,
                max_retries=1,
                allow_fallback=True,
            )
            parsed = extract_json_payload(res.content)
            if isinstance(parsed, dict):
                any_ok = True
                model_used = res.model_used or model_used
                if parsed.get("doc_summary"):
                    summaries.append(str(parsed["doc_summary"]).strip())
                if not period_hint and parsed.get("detected_period_hint"):
                    period_hint = str(parsed["detected_period_hint"]).strip()
                # Namespace temp_ids per chunk so multiple chunks never collide
                g_remap: Dict[str, str] = {}
                for gi, g in enumerate(parsed.get("goals") or []):
                    if not isinstance(g, dict):
                        continue
                    old_tid = str(g.get("temp_id") or f"g{gi + 1}")
                    new_tid = f"c{idx + 1}_{old_tid}"
                    g_remap[old_tid] = new_tid
                    gc = dict(g)
                    gc["temp_id"] = new_tid
                    if gc.get("parent_temp_id") in g_remap:
                        gc["parent_temp_id"] = g_remap[gc["parent_temp_id"]]
                    merged_goals.append(gc)
                for d in parsed.get("plan_drafts") or []:
                    if isinstance(d, dict):
                        merged_drafts.append(d)
                for t in parsed.get("tasks") or []:
                    if not isinstance(t, dict):
                        continue
                    tc = dict(t)
                    if tc.get("goal_temp_id") in g_remap:
                        tc["goal_temp_id"] = g_remap[tc["goal_temp_id"]]
                    merged_tasks.append(tc)
                for m in parsed.get("memory_suggestions") or []:
                    if isinstance(m, dict):
                        merged_mems.append(m)
        except asyncio.CancelledError:
            raise
        except Exception:
            continue

    if not any_ok:
        return None, ""

    return (
        {
            "doc_summary": "；".join(summaries[:2]) if summaries else "AI 已完成文档结构化解析",
            "detected_period_hint": period_hint,
            "goals": merged_goals,
            "plan_drafts": merged_drafts,
            "tasks": merged_tasks,
            "memory_suggestions": merged_mems,
        },
        model_used or "llm-planning",
    )


async def run_import_job(job_id: str, files_data: List[Dict[str, str]], options: Dict[str, Any]) -> Dict[str, Any]:
    """Execute full MD parsing pipeline for `job_id` and persist preview payload."""
    try:
        _update_job_progress(job_id, status="running", progress=12, step="正在解析 Markdown 标题树与表格结构…")
        tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
        fallback_year = str(get_local_now(tz_name).year)

        docs = [parse_markdown_ast(f["content"], f.get("filename") or "document.md") for f in files_data if str(f.get("content") or "").strip()]
        import_scope = options.get("import_scope") if options.get("import_scope") in VALID_IMPORT_SCOPES else "all"
        parse_mode = options.get("parse_mode") if options.get("parse_mode") in VALID_PARSE_MODES else "ai"
        default_period = str(options.get("default_period_key") or "").strip()
        extra_instruction = str(options.get("extra_instruction") or "").strip()
        provider_id = str(options.get("provider_id") or "").strip()

        _update_job_progress(job_id, progress=24, step="正在执行确定性结构预提炼…")
        rule_baseline = rule_parse_markdown(
            docs,
            default_period_key=default_period,
            import_scope=import_scope,
            fallback_year=fallback_year,
        )

        raw_result = rule_baseline
        model_used = "local-md-rules"

        if parse_mode == "ai":
            global_outline, chunks = chunk_markdown_for_llm(docs, max_chunk_chars=3800)
            llm_out, llm_model = await _llm_extract_chunks(
                job_id=job_id,
                global_outline=global_outline,
                chunks=chunks,
                import_scope=import_scope,
                default_period=default_period or rule_baseline.get("detected_period_hint", ""),
                extra_instruction=extra_instruction,
                provider_id=provider_id,
            )
            if llm_out and (llm_out["goals"] or llm_out["plan_drafts"] or llm_out["tasks"]):
                raw_result = llm_out
                model_used = f"{llm_model} + rule-guard"
            else:
                model_used = "local-md-rules (AI 不可用自动降级)"

        _update_job_progress(job_id, progress=85, step="正在执行多方向拆 O 校验、权重归一化与去重检测…")
        guarded = _post_process_and_guard(
            raw_result,
            rule_baseline=rule_baseline,
            import_scope=import_scope,
            default_period=default_period,
            fallback_year=fallback_year,
        )
        final_payload = _annotate_duplicates(guarded)

        now = utc_now_iso()
        with _db_mod.db.session() as conn:
            conn.execute(
                """
                UPDATE md_import_jobs
                SET status = 'ready', progress = 100, step = '解析完成，请在预览工作台审阅后批量导入',
                    model_used = ?, parsed_payload_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (model_used, json.dumps(final_payload, ensure_ascii=False), now, job_id),
            )
            row = conn.execute("SELECT * FROM md_import_jobs WHERE id = ?", (job_id,)).fetchone()
        return _serialize_job(row, include_payload=True)
    except asyncio.CancelledError:
        _update_job_progress(job_id, status="cancelled", step="已由用户取消解析")
        raise
    except Exception as exc:
        _update_job_progress(job_id, status="failed", step="解析失败", error=str(exc))
        raise
    finally:
        _ACTIVE_IMPORT_TASKS.pop(job_id, None)


def list_import_jobs(limit: int = 20) -> List[Dict[str, Any]]:
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            "SELECT * FROM md_import_jobs ORDER BY updated_at DESC LIMIT ?",
            (max(1, min(50, limit)),),
        ).fetchall()
    return [_serialize_job(r, include_payload=False) for r in rows]


def get_import_job(job_id: str) -> Dict[str, Any]:
    with _db_mod.db.session() as conn:
        row = conn.execute("SELECT * FROM md_import_jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise KeyError("未找到该文档导入任务。")
    return _serialize_job(row, include_payload=True)


def update_import_job_preview(job_id: str, parsed_payload: Dict[str, Any]) -> Dict[str, Any]:
    job = get_import_job(job_id)
    if job["status"] in ("committed", "reverted"):
        raise ValueError("该批次已落盘或已撤销，无法修改预览数据。")
    now = utc_now_iso()
    with _db_mod.db.session() as conn:
        conn.execute(
            "UPDATE md_import_jobs SET parsed_payload_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(parsed_payload, ensure_ascii=False), now, job_id),
        )
        row = conn.execute("SELECT * FROM md_import_jobs WHERE id = ?", (job_id,)).fetchone()
    return _serialize_job(row, include_payload=True)


def cancel_import_job(job_id: str) -> Dict[str, Any]:
    t = _ACTIVE_IMPORT_TASKS.get(job_id)
    if t and not t.done():
        t.cancel()
    _update_job_progress(job_id, status="cancelled", step="已取消解析")
    return get_import_job(job_id)


def commit_import_job(job_id: str, payload_override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Atomically write user-confirmed goals, KRs, plan drafts, tasks, memories & optional profile update."""
    job = get_import_job(job_id)
    if job["status"] == "committed":
        raise ValueError("该批次已确认导入，请勿重复提交。")
    if job["status"] not in ("ready",):
        raise ValueError("当前导入任务尚未就绪，无法落盘。")

    payload = payload_override if isinstance(payload_override, dict) else (job.get("parsed_payload") or {})
    sel_goals = [g for g in (payload.get("goals") or []) if g.get("selected", True) and g.get("conflict_action") != "skip"]
    sel_drafts = [d for d in (payload.get("plan_drafts") or []) if d.get("selected", True)]
    sel_tasks = [t for t in (payload.get("tasks") or []) if t.get("selected", True)]
    sel_mems = [m for m in (payload.get("memory_suggestions") or []) if m.get("selected", True)]
    apply_profile = bool(payload.get("apply_profile_suggestion")) and isinstance(payload.get("profile_suggestion"), dict) and bool(payload.get("profile_suggestion"))

    if not (sel_goals or sel_drafts or sel_tasks or sel_mems or apply_profile):
        raise ValueError("请至少勾选 1 项要导入的目标、计划、任务或偏好建议。")

    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    now = utc_now_iso()

    created_goal_ids: List[str] = []
    merged_goal_ids: List[str] = []
    created_draft_ids: List[str] = []
    created_task_ids: List[str] = []
    created_memory_ids: List[str] = []
    temp_goal_map: Dict[str, str] = {}

    # Order goals parent-first: year -> month -> week
    lvl_order = {"year": 0, "month": 1, "week": 2}
    ordered_goals = sorted(sel_goals, key=lambda x: lvl_order.get(str(x.get("level") or "year"), 9))

    with _db_mod.db.session() as conn:
        # 1. Pre-register annual tags by year
        tags_by_year: Dict[str, List[str]] = {}
        for g in ordered_goals:
            if g.get("level") == "year":
                yk = sop_engine._year_key_from_period(str(g.get("period_key") or local_now.year))
                tags_by_year.setdefault(yk, []).append(str(g.get("tag") or ""))
                for kr in g.get("key_results") or []:
                    tags_by_year[yk].append(str(kr.get("tag") or ""))
        for yk, cand_tags in tags_by_year.items():
            sop_engine.register_annual_tags(conn, yk, cand_tags)

        # 2. Insert or merge Goals + KRs
        for g in ordered_goals:
            lvl = g.get("level") if g.get("level") in ("year", "month", "week") else "year"
            pk = str(g.get("period_key") or current_period_key(lvl, local_now)).strip()
            yk = sop_engine._year_key_from_period(pk)
            pool = sop_engine._list_year_tag_names_conn(conn, yk)
            g_tag = sop_engine._enforce_tag_pool(g.get("tag", ""), pool, allow_empty=True) or str(g.get("tag") or "").strip()[:16]
            krs = normalize_kr_weights(g.get("key_results") or [])

            if g.get("conflict_action") == "merge_update" and g.get("matched_existing_id"):
                ex_id = str(g["matched_existing_id"])
                ex_row = conn.execute("SELECT id FROM goals WHERE id = ? AND deleted_at = ''", (ex_id,)).fetchone()
                if ex_row:
                    temp_goal_map[str(g.get("temp_id") or "")] = ex_id
                    merged_goal_ids.append(ex_id)
                    existing_krs_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM key_results WHERE goal_id = ?", (ex_id,)).fetchone()["c"])
                    for idx, kr in enumerate(krs):
                        kr_tag = sop_engine._enforce_tag_pool(kr.get("tag", "") or g_tag, pool, allow_empty=True)
                        conn.execute(
                            """
                            INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)
                            """,
                            (
                                new_id("kr"),
                                ex_id,
                                str(kr.get("title") or "").strip(),
                                str(kr.get("metric_name") or "").strip(),
                                str(kr.get("criteria") or "").strip(),
                                kr_tag,
                                float(kr.get("target_value", 100) or 100),
                                str(kr.get("unit") or "%").strip() or "%",
                                int(kr.get("weight", 0) or 0),
                                existing_krs_cnt + idx,
                                now,
                                now,
                            ),
                        )
                    continue

            gid = new_id("gol")
            parent_tmp = str(g.get("parent_temp_id") or "")
            parent_id = temp_goal_map.get(parent_tmp) if parent_tmp else None
            conn.execute(
                """
                INSERT INTO goals (
                    id, title, description, tag, level, period_key, parent_id,
                    status, progress, is_draft, ai_rationale, extraction_model,
                    deleted_at, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, ?, ?, '', '', ?, ?)
                """,
                (
                    gid,
                    str(g.get("title") or "未命名目标").strip()[:160],
                    str(g.get("description") or "").strip(),
                    g_tag,
                    lvl,
                    pk,
                    parent_id,
                    str(g.get("rationale") or f"从 Markdown 导入（{g.get('source_section') or job['title']}）"),
                    job.get("model_used") or "md-import",
                    now,
                    now,
                ),
            )
            for idx, kr in enumerate(krs):
                kr_tag = sop_engine._enforce_tag_pool(kr.get("tag", "") or g_tag, pool, allow_empty=True) or g_tag
                conn.execute(
                    """
                    INSERT INTO key_results (
                        id, goal_id, title, metric_name, criteria, tag,
                        target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)
                    """,
                    (
                        new_id("kr"),
                        gid,
                        str(kr.get("title") or "").strip(),
                        str(kr.get("metric_name") or "").strip(),
                        str(kr.get("criteria") or "").strip(),
                        kr_tag,
                        float(kr.get("target_value", 100) or 100),
                        str(kr.get("unit") or "%").strip() or "%",
                        int(kr.get("weight", 0) or 0),
                        idx,
                        now,
                        now,
                    ),
                )
            temp_goal_map[str(g.get("temp_id") or "")] = gid
            created_goal_ids.append(gid)

        # 3. Insert Plan Drafts (+ initial draft_versions v1)
        for d in sel_drafts:
            dlvl = d.get("level") if d.get("level") in ("year", "month", "week", "day") else "week"
            dpk = str(d.get("period_key") or current_period_key(dlvl, local_now)).strip()
            did = new_id("drf")
            conn.execute(
                """
                INSERT INTO plan_drafts (
                    id, title, level, period_key, status, current_version,
                    gen_status, gen_step, gen_progress, gen_error, user_focus,
                    deleted_at, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, 'draft', 1, 'done', '由 Markdown 导入生成', 100, '', ?, '', '', ?, ?)
                """,
                (
                    did,
                    str(d.get("title") or "导入计划草案").strip()[:120],
                    dlvl,
                    dpk,
                    f"源自 Markdown 文档：{job['title']}",
                    now,
                    now,
                ),
            )
            conn.execute(
                """
                INSERT INTO draft_versions (
                    id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at
                )
                VALUES (?, ?, 1, ?, '由 Markdown 导入创建初始版本', ?, ?, ?, ?)
                """,
                (
                    new_id("dv"),
                    did,
                    str(d.get("summary") or "").strip(),
                    str(d.get("markdown") or d.get("summary") or "").strip(),
                    json.dumps({"source": "markdown_import", "job_id": job_id}, ensure_ascii=False),
                    job.get("model_used") or "md-import",
                    now,
                ),
            )
            created_draft_ids.append(did)

        # 4. Insert Tasks (with automatic goal_id linkage + Weekly Planner fields!)
        for t in sel_tasks:
            tid = new_id("tsk")
            gtid = str(t.get("goal_temp_id") or "")
            real_goal_id = temp_goal_map.get(gtid) if gtid else (str(t.get("existing_goal_id") or "") or None)
            prio = str(t.get("priority") or "P1").upper()
            if prio not in ("P0", "P1", "P2"):
                prio = "P1"
            plvl = str(t.get("plan_level") or "week").lower()
            if plvl not in ("day", "week", "month", "year"):
                plvl = "week"
            tkind = str(t.get("task_kind") or "goal_advance").lower()
            if tkind not in VALID_TASK_KINDS:
                tkind = "goal_advance"
            is_fix = 1 if t.get("is_fixed_event") else 0
            rec_rule = str(t.get("recurrence_rule") or "").strip().lower()
            if rec_rule not in ("", "daily", "weekdays", "weekends", "weekly"):
                rec_rule = ""
            rec_series = new_id("rec") if rec_rule else ""
            conn.execute(
                """
                INSERT INTO tasks (
                    id, title, description, priority, plan_level, scheduled_date,
                    start_time, end_time, duration_minutes, status, is_locked,
                    recurrence_rule, recurrence_series_id,
                    due_date, task_kind, allow_split, is_fixed_event,
                    goal_id, deleted_at, notion_page_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
                """,
                (
                    tid,
                    str(t.get("title") or "导入任务").strip()[:160],
                    str(t.get("description") or "").strip(),
                    prio,
                    plvl,
                    str(t.get("scheduled_date") or "").strip()[:10],
                    str(t.get("start_time") or "").strip(),
                    str(t.get("end_time") or "").strip(),
                    max(15, min(360, int(t.get("duration_minutes") or 45))),
                    is_fix,
                    rec_rule,
                    rec_series,
                    str(t.get("due_date") or "").strip()[:10],
                    tkind,
                    1 if t.get("allow_split") else 0,
                    is_fix,
                    real_goal_id,
                    now,
                    now,
                ),
            )
            created_task_ids.append(tid)

        # 5. Insert Memory Suggestions into user_memories
        for m in sel_mems:
            mid = new_id("mem")
            cat = str(m.get("category") or "habit_constraint").strip().lower()
            if cat not in ("buffer", "energy_window", "block_rule", "habit_constraint", "general"):
                cat = "habit_constraint"
            conn.execute(
                """
                INSERT INTO user_memories (
                    id, category, scope, trigger_tags_json, rule_text, structured_rule_json,
                    source_type, source_text, is_active, hit_count, last_used_at, deleted_at, created_at, updated_at
                )
                VALUES (?, ?, 'all', ?, ?, '{}', 'manual', ?, 1, 0, '', '', ?, ?)
                """,
                (
                    mid,
                    cat,
                    json.dumps(m.get("trigger_tags") or [], ensure_ascii=False),
                    str(m.get("rule_text") or "").strip()[:200],
                    f"从 Markdown 导入：{m.get('source_section') or job['title']}",
                    now,
                    now,
                ),
            )
            created_memory_ids.append(mid)

        commit_res = {
            "goal_ids": created_goal_ids,
            "merged_goal_ids": merged_goal_ids,
            "draft_ids": created_draft_ids,
            "task_ids": created_task_ids,
            "memory_ids": created_memory_ids,
            "profile_updated": False,
            "committed_at": now,
        }

        conn.execute(
            """
            UPDATE md_import_jobs
            SET status = 'committed', parsed_payload_json = ?, commit_result_json = ?,
                step = '已成功批量落盘', updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(payload, ensure_ascii=False),
                json.dumps(commit_res, ensure_ascii=False),
                now,
                job_id,
            ),
        )

    # 6. Optional Weekly Planner Profile update (outside transaction safely via settings helper)
    if apply_profile:
        save_weekly_planner_profile(payload["profile_suggestion"])
        commit_res["profile_updated"] = True
        with _db_mod.db.session() as conn:
            conn.execute(
                "UPDATE md_import_jobs SET commit_result_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(commit_res, ensure_ascii=False), utc_now_iso(), job_id),
            )

    return {
        "job": get_import_job(job_id),
        "commit_result": commit_res,
    }


def revert_import_job(job_id: str) -> Dict[str, Any]:
    """One-click lossless undo: soft-delete every entity created in this import batch into Trash."""
    job = get_import_job(job_id)
    if job["status"] != "committed":
        raise ValueError("只有已落盘的导入批次支持一键撤回。")
    cr = job.get("commit_result") or {}
    now = utc_now_iso()
    reverted_counts = {"goals": 0, "drafts": 0, "tasks": 0, "memories": 0}

    with _db_mod.db.session() as conn:
        for tbl, key, cnt_key in (
            ("goals", "goal_ids", "goals"),
            ("plan_drafts", "draft_ids", "drafts"),
            ("tasks", "task_ids", "tasks"),
            ("user_memories", "memory_ids", "memories"),
        ):
            ids = [str(x) for x in (cr.get(key) or []) if str(x)]
            if not ids:
                continue
            placeholders = ", ".join("?" for _ in ids)
            cur = conn.execute(
                f"UPDATE {tbl} SET deleted_at = ?, updated_at = ? WHERE id IN ({placeholders}) AND deleted_at = ''",
                [now, now] + ids,
            )
            reverted_counts[cnt_key] = cur.rowcount

        conn.execute(
            "UPDATE md_import_jobs SET status = 'reverted', step = '已撤销本批次导入（已移入废弃箱）', updated_at = ? WHERE id = ?",
            (now, job_id),
        )

    return {
        "job": get_import_job(job_id),
        "reverted_counts": reverted_counts,
    }
