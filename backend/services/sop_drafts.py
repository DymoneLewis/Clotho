from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.database import new_id, utc_now_iso
from backend.services.llm_router import extract_json_payload
from backend.services.sop_utils import (
    PRIORITY_RANK,
    RESCHEDULE_CATEGORY_CN,
    _merge_ddl_description,
    classify_reschedule_event,
    compute_objective_progress,
    current_period_key,
    format_hhmm,
    get_local_now,
    next_period_key,
    normalize_kr_weights,
    parse_hhmm,
    period_date_range,
    task_titles_highly_similar,
    validate_and_fix_schedule,
)


class DraftsMixin:
    @staticmethod
    def _pacing_mode_meta(mode: str) -> Dict[str, str]:
        table = {
            "hardcore": {
                "key": "hardcore",
                "label": "硬核模式",
                "intensity": "高强度 · 高密度推进",
                "desc": "最大化推进核心目标，排满高价值专注块，压缩缓冲，全力冲刺里程碑",
            },
            "normal": {
                "key": "normal",
                "label": "普通模式",
                "intensity": "均衡节奏 · 稳步推进",
                "desc": "兼顾核心 P0 目标与必要弹性缓冲，保持可持续稳定产出",
            },
            "relaxed": {
                "key": "relaxed",
                "label": "休闲模式",
                "intensity": "轻量低压力 · 仅保核心",
                "desc": "低密度轻量安排，仅保留最关键的 1–2 项核心事项，预留充裕休息与留白",
            },
        }
        return table.get(mode, table["normal"])

    @staticmethod
    def _normalize_forecast_items(raw_val: Any, fallback_list: List[str]) -> List[str]:
        items: List[str] = []
        if isinstance(raw_val, list):
            for x in raw_val:
                s = str(x or "").strip().lstrip("-*•· ")
                if s:
                    items.append(s)
        elif isinstance(raw_val, str) and raw_val.strip():
            text = raw_val.strip()
            parts = [p.strip().lstrip("-*•· ") for p in re.split(r"[\r\n]+|[；;]+", text) if p.strip()]
            if len(parts) == 1 and "、" in parts[0]:
                parts = [p.strip().lstrip("-*•· ") for p in parts[0].split("、") if p.strip()]
            items = [p for p in parts if p]
        return items or list(fallback_list)

    def _ensure_three_mode_variants(
        self,
        *,
        level: str,
        period_key: str,
        parsed: Dict[str, Any],
        default_mode: str,
    ) -> Dict[str, Dict[str, Any]]:
        """Normalize LLM `mode_variants` into guaranteed 3-tier variants (hardcore / normal / relaxed) with non-empty tasks."""
        raw_variants = parsed.get("mode_variants") if isinstance(parsed.get("mode_variants"), dict) else {}
        base_goals = parsed.get("goals") if isinstance(parsed.get("goals"), list) else []
        base_summary = str(parsed.get("summary") or "").strip()
        base_md = str(parsed.get("markdown") or base_summary).strip()

        # Gather base tasks from top-level -> any non-empty variant -> markdown fallback
        base_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(parsed))
        if not base_tasks:
            for mk in (default_mode, "normal", "hardcore", "relaxed"):
                rv_probe = raw_variants.get(mk)
                cand = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(rv_probe))
                if cand:
                    base_tasks = cand
                    break
        if not base_tasks:
            # Last resort: parse tasks directly out of Markdown content
            md_candidates = [base_md] + [
                str((raw_variants.get(mk) or {}).get("markdown") or "")
                for mk in ("normal", "hardcore", "relaxed")
                if isinstance(raw_variants.get(mk), dict)
            ]
            for md_cand in md_candidates:
                parsed_md_tasks = self._extract_tasks_from_markdown_fallback(level, period_key, md_cand)
                if parsed_md_tasks:
                    base_tasks = self._normalize_draft_tasks(level, period_key, parsed_md_tasks)
                    break

        period_unit = {"day": "天", "week": "周", "month": "月", "year": "年"}.get(level, "周期")
        defaults_forecast = {
            "hardcore": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}强力推进 +25%~35%"],
                "estimated_completion_time": f"按此硬核节奏约 2–3 个{period_unit}即可达成主要阶段目标",
            },
            "normal": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}稳步推进 +15%~22%"],
                "estimated_completion_time": f"按此均衡节奏约 4–5 个{period_unit}达成全部阶段目标",
            },
            "relaxed": {
                "goal_progress_forecast": [f"核心高优目标：预计本{period_unit}轻量推进 +8%~12%"],
                "estimated_completion_time": f"按此休闲节奏约 6–8 个{period_unit}稳妥达成阶段目标",
            },
        }

        variants: Dict[str, Dict[str, Any]] = {}
        for mk in ("hardcore", "normal", "relaxed"):
            meta = self._pacing_mode_meta(mk)
            rv = raw_variants.get(mk) if isinstance(raw_variants.get(mk), dict) else {}
            v_md = str(rv.get("markdown") or base_md).strip()
            v_summary = str(rv.get("summary") or (f"【{meta['label']}】{base_summary}" if base_summary else meta["desc"])).strip()
            v_goals = rv.get("goals") if (isinstance(rv.get("goals"), list) and len(rv.get("goals")) > 0) else list(base_goals)

            # Strictly prefer variant's own non-empty tasks; if empty, extract from variant's own markdown; else derive from base_tasks!
            v_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(rv))
            if not v_tasks and v_md and v_md != base_md:
                v_tasks = self._normalize_draft_tasks(
                    level, period_key, self._extract_tasks_from_markdown_fallback(level, period_key, v_md)
                )
            if not v_tasks and base_tasks:
                if mk == "relaxed":
                    v_tasks = [t for t in base_tasks if t.get("priority") == "P0"][:3] or base_tasks[: max(1, len(base_tasks) // 2)]
                elif mk == "hardcore":
                    v_tasks = list(base_tasks)
                else:
                    v_tasks = [t for t in base_tasks if t.get("priority") in ("P0", "P1")] or list(base_tasks)

            forecast_items = self._normalize_forecast_items(
                rv.get("goal_progress_forecast"),
                defaults_forecast[mk]["goal_progress_forecast"],
            )
            variants[mk] = {
                "mode": mk,
                "label": meta["label"],
                "intensity": str(rv.get("intensity") or meta["intensity"]).strip(),
                "goal_progress_forecast": forecast_items,
                "estimated_completion_time": str(rv.get("estimated_completion_time") or defaults_forecast[mk]["estimated_completion_time"]).strip(),
                "summary": v_summary,
                "markdown": v_md,
                "goals": v_goals,
                "tasks": v_tasks,
            }
        return variants

    def _build_draft_prompts(
        self,
        level: str,
        resolved_period: str,
        context: Dict[str, Any],
        user_focus: str,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> Tuple[str, str]:
        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        parent_cn_map = {"day": "周计划", "week": "月计划", "month": "年计划", "year": "长期方向"}
        parent_cn = parent_cn_map[level]
        t_range = context.get("target_date_range") or {}
        range_desc = f"{t_range.get('start', resolved_period)} ~ {t_range.get('end', resolved_period)}"
        mode_meta = self._pacing_mode_meta(pacing_mode)
        kw_list = [str(k).strip() for k in (priority_keywords or []) if str(k).strip()]
        kw_note = (
            "用户按重要度依次点选的本周期核心目标关键词（排在越前越优先）："
            + " > ".join(f"{i + 1}.{k}" for i, k in enumerate(kw_list))
            if kw_list
            else ""
        )

        if level == "day":
            task_schema_block = f"""  "tasks": [
    {{
      "title": "具体可执行任务名称",
      "description": "执行要点与验收标准（注明关联的周计划/KR；若承接当日 DDL，必须保留原 DDL 的交付与进展要求，将同步至 Notion Calendar 描述）",
      "priority": "P0 或 P1 或 P2",
      "scheduled_date": "{resolved_period}",
      "start_time": "HH:MM（日计划必须填具体开始时间，如 09:30）",
      "end_time": "HH:MM（日计划必须填具体结束时间，如 11:00）",
      "duration_minutes": 60,
      "is_locked": false,
      "goal_title": "所属目标标题（可为空）",
      "merge_ddl_task_id": "若本任务对应 same_day_ddl_tasks 或 existing_target_tasks 中已有的同日事务/DDL，填其 id 以便合并排期避免重复，否则留空字符串"
    }}
  ]"""
            granularity_rules = f"""1. **先承接上级周计划与本周已度过日期的进展**：重点阅读 `parent_plan`（本周计划）与 `elapsed_progress`（本周已度过日期已完成/未完成任务及 `progress_note`），避免重复安排已完成事项，优先补齐本周进度滞后或未闭环的高优项。
2. **精确到日时间块**：确保所有 `start_time` / `end_time` 精确、不重叠，并尊重作息、午休与晚休（{context['work_start']}~{context['work_end']}，午休 {context['lunch_start']}~{context['lunch_end']}，晚休 {context['evening_break_start']}~{context['evening_break_end']}）。
3. **紧扣 OKR 缺口与用户点选优先级**：优先推进用户点选的高优关键词与当周/当月高权重 KR。
4. **同日 DDL 严禁重复排重（保留 DDL 进展要求）**：仔细检查 `same_day_ddl_tasks` 和 `existing_target_tasks`！若当天已有某事务的 DDL 或高度相似的日程，**绝对不要为同一件事生成两条相似日程**——应只输出一条正常带起止时间块的日程，通过 `merge_ddl_task_id` 关联原 DDL，并在 `description` 中完整保留原 DDL 要求的交付标准与既有进展。
5. **参考近 1 周动态重排数据自校准排期**：重点分析 `recent_7d_reschedule_dataset`，自适应控制缓冲。
6. **必须遵守用户长期偏好记忆（`user_long_term_memories`）**：严格落实路程缓冲、连续时间块粒度、精力时段与作息禁忌规则。
7. **严防重蹈历史废弃反馈（`recent_discard_redlines` / `recent_discard_feedback`）**：仔细避开用户过往废弃计划草案时写下的排期/节奏/粒度雷区。"""
            section3_title = "## 三、今日精确时间块排期（含起止时间与优先级）"
        else:
            task_schema_block = f"""  "tasks": [
    {{
      "title": "具体可执行任务或阶段交付物名称",
      "description": "交付标准与执行要点（注明关联的上级{parent_cn}/KR）",
      "priority": "P0 或 P1 或 P2",
      "due_date": "YYYY-MM-DD（必须是截止日期，落在 {range_desc} 内，不要安排具体几点几分）",
      "scheduled_date": "YYYY-MM-DD（同 due_date）",
      "start_time": "",
      "end_time": "",
      "duration_minutes": 60,
      "is_locked": false,
      "goal_title": "所属目标标题（可为空）"
    }}
  ]"""
            granularity_rules = f"""1. **必须参考高维度上级计划与已度过日期的实际进展**：重点阅读 `parent_plan`（上级{parent_cn}）、`elapsed_progress` 与 `prior_sibling_plans`，明确本周期应承接的上级拆解目标与待补齐缺口。
2. **严禁精确到某天几点几分**：{level_cn}计划只定**目标、交付物、优先级与截止日期（due_date）**，所有任务的 `start_time` 和 `end_time` 必须为空字符串 `""`，只需设定合理的 `due_date`（落在 `{range_desc}` 范围内）。
3. **紧扣 OKR 高权重 KR 与用户点选优先级**：Markdown 与任务清单都要清晰列出每项交付物的截止日期与验收标准。
4. **参考近 1 周动态重排数据控制排期负荷**：检查 `recent_7d_reschedule_dataset`，自适应留出弹性冗余。
5. **遵守用户长期偏好记忆（`user_long_term_memories`）**：严格遵循用户的作息禁忌、精力高峰与时间块粒度偏好。
6. **参考用户历史废弃反馈（`recent_discard_redlines` / `recent_discard_feedback`）**：仔细避开用户曾明确废弃草案的排期痛点与雷区。"""
            section3_title = f"## 三、本周期关键交付物与截止日期清单（仅定截止日，不排具体时段）"

        system_prompt = f"""{self._get_persona()}

你正在为用户拟定【{level_cn}目标与执行计划草案】（目标周期：{resolved_period}，日期范围：{range_desc}，用户偏好主模式：{mode_meta['label']}）。
核心要求：
- **必须同时生成三档推进模式（`mode_variants`）供用户对比选择**：
  1. `hardcore`（硬核模式）：高强度高密度，尽可能排满核心推进与延伸冲刺任务；
  2. `normal`（普通模式）：均衡稳健节奏，兼顾 P0/P1 推进与合理缓冲；
  3. `relaxed`（休闲模式）：轻量低压力，仅保最关键的 1–2 项 P0 核心事项，留足休息空间。
- 每一档模式都必须明确给出：
  - `goal_progress_forecast`：如果采用该模式，本周期各项目标预计可推进多少（具体量化描述）；
  - `estimated_completion_time`：按该模式节奏，达成当前阶段全部目标预计需要多久；
  - 对应密度的独立 `tasks` 列表和精炼 `markdown`。
- 顶层的 `summary` / `markdown` / `goals` / `tasks` 应与用户偏好的 `{pacing_mode}`（{mode_meta['label']}）保持一致。
- 严禁在标题或文案中使用多余 emoji。

请严格输出一个合法 JSON 对象，字段如下：
{{
  "title": "草案标题，例如 {resolved_period} {level_cn}执行计划草案",
  "summary": "2-3句话客观总结上级{parent_cn}要求、已度过日期进展差距与本周期核心推进策略",
  "markdown": "面向用户的清晰 Markdown 计划书（对应 {mode_meta['label']}），包含：\\n## 一、上级{parent_cn}、已度过进展与 OKR 盘点\\n## 二、本周期核心推进策略与优先级\\n{section3_title}\\n## 四、待你审阅拍板的问题",
  "goals": [
    {{
      "title": "目标名称",
      "description": "可衡量的交付标准/KR",
      "level": "year 或 month 或 week（当 target_level 为 day 时本数组可为空）",
      "period_key": "{resolved_period}",
      "parent_goal_title": "对应的上级目标标题（可为空）"
    }}
  ],
{task_schema_block},
  "mode_variants": {{
    "hardcore": {{
      "intensity": "高强度 · 高密度冲刺",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +30%", "目标B/标签B：预计本周期推进 +20%"],
      "estimated_completion_time": "按硬核模式达成目标预计所需时长",
      "summary": "硬核模式摘要",
      "markdown": "硬核模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "硬核模式必填的具体结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }},
    "normal": {{
      "intensity": "均衡节奏 · 稳步推进",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +20%", "目标B/标签B：预计本周期推进 +15%"],
      "estimated_completion_time": "按普通模式达成目标预计所需时长",
      "summary": "普通模式摘要",
      "markdown": "普通模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "普通模式必填的具体结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }},
    "relaxed": {{
      "intensity": "轻量低压力 · 仅保核心",
      "goal_progress_forecast": ["目标A/标签A：预计本周期推进 +10%"],
      "estimated_completion_time": "按休闲模式达成目标预计所需时长",
      "summary": "休闲模式摘要",
      "markdown": "休闲模式精炼计划书",
      "goals": [],
      "tasks": [{{ "title": "休闲模式必填的核心保底结构化任务（字段格式同顶层 tasks，严禁留空数组）", "priority": "P0", "scheduled_date": "{resolved_period}", "start_time": "", "end_time": "", "duration_minutes": 60 }}]
    }}
  }}
}}

核心原则：
{granularity_rules}"""

        user_parts = [
            f"当前工作区上下文（含上级{parent_cn}、已度过日期进展、关联 OKR 与未完成任务，JSON）：\n{json.dumps(context, ensure_ascii=False, indent=2)}",
            f"用户偏好的推进模式：{mode_meta['label']}（{mode_meta['desc']}），请同时生成 hardcore / normal / relaxed 三档完整对比方案。",
        ]
        if kw_note:
            user_parts.append(kw_note)
        user_parts.append(
            f"用户补充的特别诉求：{user_focus or f'无额外指定，请结合上级{parent_cn}、已度过日期进展和当期 OKR 进度给出务实推进计划。'}"
        )
        return system_prompt, "\n\n".join(user_parts)

    def _set_draft_gen_state(
        self,
        draft_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
    ) -> None:
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE plan_drafts
                SET gen_status = ?, gen_progress = ?, gen_step = ?, gen_error = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, max(0, min(100, progress)), step, error, utc_now_iso(), draft_id),
            )

    async def run_draft_generation_job(
        self,
        draft_id: str,
        level: str,
        period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> None:
        """Async background worker for Plan Draft generation summarizing relevant OKRs & progress (with 3 pacing modes)."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        norm_mode = pacing_mode if pacing_mode in ("hardcore", "normal", "relaxed") else "normal"
        try:
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=20,
                step=f"正在汇总 {period_key} 关联的 OKR 与当前进度…",
            )
            context = self._gather_planning_context(level, period_key)
            matched_cnt = len(context.get("matched_okrs") or [])
            system_prompt, user_prompt = self._build_draft_prompts(
                level,
                period_key,
                context,
                user_focus,
                pacing_mode=norm_mode,
                priority_keywords=priority_keywords,
            )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=45,
                step=f"已读取 {matched_cnt} 条关联 OKR，正在调用 AI 生成硬核/普通/休闲三档{level_cn}计划方案…",
            )
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.4,
                expect_json=True,
                provider_id=provider_id,
                timeout=110.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=80,
                step="已产出三档计划方案，正在写入草案版本与结构化任务清单…",
            )
            parsed = extract_json_payload(llm_res.content)
            title = parsed.get("title") or f"{period_key} {level_cn}计划草案"
            mode_variants = self._ensure_three_mode_variants(
                level=level,
                period_key=period_key,
                parsed=parsed,
                default_mode=norm_mode,
            )
            active_var = mode_variants[norm_mode]
            summary = parsed.get("summary") or active_var["summary"]
            markdown = parsed.get("markdown") or active_var["markdown"]
            top_tasks = self._normalize_draft_tasks(level, period_key, self._extract_raw_task_list(parsed)) or active_var["tasks"]
            structured = {
                "goals": parsed.get("goals") or active_var["goals"],
                "tasks": top_tasks,
                "summary": summary,
                "pacing_mode": norm_mode,
                "default_pacing_mode": norm_mode,
                "selected_mode": norm_mode,
                "priority_keywords": priority_keywords or [],
                "mode_variants": mode_variants,
            }

            now_iso = utc_now_iso()
            with self.db.session() as conn:
                existing = conn.execute("SELECT current_version FROM plan_drafts WHERE id = ?", (draft_id,)).fetchone()
                if not existing:
                    return
                next_ver = max(1, int(existing["current_version"] or 0) + 1) if int(existing["current_version"] or 0) > 0 else 1
                conn.execute(
                    """
                    INSERT OR REPLACE INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id("ver"),
                        draft_id,
                        next_ver,
                        summary,
                        f"基于当期 OKR 与进度生成 (v{next_ver})",
                        markdown,
                        json.dumps(structured, ensure_ascii=False),
                        llm_res.model_used,
                        now_iso,
                    ),
                )
                conn.execute(
                    "UPDATE plan_drafts SET title = ?, current_version = ?, updated_at = ? WHERE id = ?",
                    (title, next_ver, now_iso, draft_id),
                )

            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=92,
                step="草案已保存，正在同步留痕至 Notion…",
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_draft(draft_id)
                except Exception:
                    pass

            self._set_draft_gen_state(
                draft_id,
                status="done",
                progress=100,
                step="草案已生成，请审阅正文并留下调整建议",
            )
            await notifier.notify(
                title=f"Clotho：{level_cn}计划草案已生成（{period_key}）",
                body=f"AI 已结合当期 OKR 进度为你起草《{title}》，请打开审阅并提出调整意见。",
                url="/#drafts",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_draft_gen_state(
                draft_id,
                status="failed",
                progress=0,
                step="计划草案生成失败，请查看报错或重试",
                error=err_msg,
            )
            try:
                await notifier.notify(
                    title=f"Clotho：{level_cn}计划草案生成失败",
                    body=f"周期 {period_key} 草案生成失败：{err_msg[:140]}",
                    url="/#drafts",
                )
            except Exception:
                pass

    async def run_draft_revision_job(
        self,
        draft_id: str,
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker for revising an existing plan draft from user comments."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=30,
                step="正在阅读你的审阅评论并重新编排计划草案…",
            )
            updated = await self.revise_plan_draft(draft_id=draft_id, new_comment=None, provider_id=provider_id)
            self._set_draft_gen_state(
                draft_id,
                status="running",
                progress=90,
                step=f"已生成新版 v{updated['current_version']}，正在同步 Notion…",
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_draft(draft_id)
                except Exception:
                    pass
            self._set_draft_gen_state(
                draft_id,
                status="done",
                progress=100,
                step=f"已根据你的建议修订为 v{updated['current_version']}，请继续审阅或采纳",
            )
            await notifier.notify(
                title=f"Clotho：草案已修订为 v{updated['current_version']}",
                body=f"《{updated['title']}》已按你的评论完成调整，请打开确认是否采纳。",
                url="/#drafts",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_draft_gen_state(
                draft_id,
                status="failed",
                progress=0,
                step="草案修订失败，请查看报错后重试",
                error=err_msg,
            )

    async def generate_plan_draft(
        self,
        level: str,
        period_key: Optional[str] = None,
        user_focus: str = "",
        provider_id: Optional[str] = None,
        pacing_mode: str = "normal",
        priority_keywords: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        resolved_period = period_key or next_period_key(level, now)
        norm_mode = pacing_mode if pacing_mode in ("hardcore", "normal", "relaxed") else "normal"
        context = self._gather_planning_context(level, resolved_period)

        # Inject Life State context & strategy for day/week plan generation
        ls_ctx: Optional[Dict[str, Any]] = None
        ls_strategy: Optional[Dict[str, Any]] = None
        if level in ("day", "week"):
            try:
                from backend.services.life_state_decision import evaluate_life_state_strategy
                from backend.services.life_state_service import build_state_context_for_prompt

                target_d = resolved_period if level == "day" else now.strftime("%Y-%m-%d")
                ls_ctx = build_state_context_for_prompt(target_date=target_d, lookback_days=7)
                ls_strategy = evaluate_life_state_strategy(target_date=target_d, state_ctx=ls_ctx)
                context["life_state_context"] = {
                    "has_today_state": ls_ctx["has_today_state"],
                    "summary": ls_ctx["prompt_text"],
                    "recommended_strategy": ls_strategy["mode"],
                    "strategy_label": ls_strategy["label"],
                    "strategy_rationale": ls_strategy["rationale"],
                    "wishes_today": ls_ctx["wishes_today"],
                    "constraints_today": ls_ctx["constraints_today"],
                    "facts_used": ls_strategy["facts_used"],
                    "inferences_used": ls_strategy["inferences_used"],
                }
            except Exception:
                ls_ctx = None
                ls_strategy = None

        level_cn = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}[level]
        system_prompt, user_prompt = self._build_draft_prompts(
            level,
            resolved_period,
            context,
            user_focus,
            pacing_mode=norm_mode,
            priority_keywords=priority_keywords,
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.4,
            expect_json=True,
            provider_id=provider_id,
            timeout=110.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        title = parsed.get("title") or f"{resolved_period} {level_cn}计划草案"
        mode_variants = self._ensure_three_mode_variants(
            level=level,
            period_key=resolved_period,
            parsed=parsed,
            default_mode=norm_mode,
        )
        active_var = mode_variants[norm_mode]
        summary = parsed.get("summary") or active_var["summary"]
        markdown = parsed.get("markdown") or active_var["markdown"]
        top_tasks = self._normalize_draft_tasks(level, resolved_period, self._extract_raw_task_list(parsed)) or active_var["tasks"]
        structured = {
            "goals": parsed.get("goals") or active_var["goals"],
            "tasks": top_tasks,
            "summary": summary,
            "pacing_mode": norm_mode,
            "default_pacing_mode": norm_mode,
            "selected_mode": norm_mode,
            "priority_keywords": priority_keywords or [],
            "mode_variants": mode_variants,
        }
        if ls_ctx and ls_strategy:
            structured["life_state_decision"] = {
                "strategy_mode": ls_strategy["mode"],
                "strategy_label": ls_strategy["label"],
                "strategy_rationale": ls_strategy["rationale"],
                "has_today_state": ls_ctx["has_today_state"],
                "state_log_ids": [x["id"] for x in (ls_ctx.get("today_logs") or [])],
                "facts_used": ls_strategy.get("facts_used") or [],
                "inferences_used": ls_strategy.get("inferences_used") or [],
            }
            if ls_ctx["has_today_state"]:
                state_callout = (
                    f"> **生活状态决策依据（{ls_strategy['label']}）**：{ls_strategy['rationale']}\n>\n"
                    f"> 状态参考：{ls_ctx['prompt_text'].splitlines()[0]}\n\n"
                )
                markdown = state_callout + markdown

        now_iso = utc_now_iso()
        draft_id = new_id("drf")
        ver_id = new_id("ver")
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO plan_drafts (id, title, level, period_key, status, current_version, notion_page_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'draft', 1, '', ?, ?)
                """,
                (draft_id, title, level, resolved_period, now_iso, now_iso),
            )
            conn.execute(
                """
                INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                VALUES (?, ?, 1, ?, '初始版本 (v1)', ?, ?, ?, ?)
                """,
                (
                    ver_id,
                    draft_id,
                    summary,
                    markdown,
                    json.dumps(structured, ensure_ascii=False),
                    llm_res.model_used,
                    now_iso,
                ),
            )

        # Auto-deal 3 switchable plan-linked micro-challenges whenever a new plan draft is generated
        try:
            from backend.services.growth_service import generate_plan_challenges
            plan_tags: List[str] = []
            for t in (structured.get("tasks") or []):
                gt = str(t.get("goal_tag") or "").strip()
                if gt and gt not in plan_tags:
                    plan_tags.append(gt)
            generate_plan_challenges(
                plan_draft_id=draft_id,
                preferred_tags=plan_tags or None,
                count=3,
                replace_unclaimed=True,
            )
        except Exception:
            pass

        # Record auditable life-state decision for daily/weekly plan draft
        if ls_ctx and ls_strategy:
            try:
                from backend.services.life_state_decision import record_plan_draft_state_audit

                record_plan_draft_state_audit(
                    target_date=ls_ctx["target_date"],
                    plan_draft_id=draft_id,
                    strategy=ls_strategy,
                    state_ctx=ls_ctx,
                )
            except Exception:
                pass

        return self.get_draft_detail(draft_id)

    async def revise_plan_draft(
        self,
        draft_id: str,
        new_comment: Optional[str] = None,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        draft = self.get_draft_detail(draft_id)
        if not draft:
            raise ValueError("未找到指定计划草案。")
        if draft.get("status") == "approved":
            raise ValueError("该计划草案已采纳入库，不再支持评论或修订。")

        now_iso = utc_now_iso()
        if new_comment and new_comment.strip():
            with self.db.session() as conn:
                conn.execute(
                    """
                    INSERT INTO draft_comments (id, draft_id, version, author, content, resolved, created_at)
                    VALUES (?, ?, ?, 'user', ?, 0, ?)
                    """,
                    (new_id("cmt"), draft_id, draft["current_version"], new_comment.strip(), now_iso),
                )
            draft = self.get_draft_detail(draft_id)

        unresolved = [c for c in draft["comments"] if not c["resolved"]]
        if not unresolved:
            raise ValueError("请先添加至少一条审阅评论，再让 AI 修订草案。")

        latest = draft["latest_version"]
        comments_text = "\n".join(f"- [v{c['version']}] {c['content']}" for c in unresolved)
        granularity_hint = (
            "注意：本草案为周/月/年计划，每项任务只需设定截止日期 `due_date`（同 `scheduled_date`），严禁精确到具体几点几分，`start_time` 与 `end_time` 必须为空字符串 `\"\"`。"
            if draft["level"] in ("week", "month", "year")
            else "注意：本草案为日计划，需保留清晰且不重叠的起止时间块 `start_time` / `end_time`。"
        )

        system_prompt = f"""{self._get_persona()}

你正在根据用户的审阅评论修订一份【{draft['level']} 计划草案】（周期：{draft['period_key']}，当前版本 v{draft['current_version']}）。
{granularity_hint}
请严格响应用户的每一条评论，输出更新后的完整 JSON 对象：
{{
  "title": "草案标题",
  "summary": "新版核心摘要",
  "diff_notes": "逐条说明相对于 v{draft['current_version']} 做了哪些具体调整以及如何回应用户评论",
  "markdown": "修订后的完整 Markdown 计划书",
  "goals": [ ... ],
  "tasks": [ ... ]
}}"""

        user_prompt = (
            f"当前版本 v{draft['current_version']} 结构化内容：\n{json.dumps(latest['structured'], ensure_ascii=False, indent=2)}\n\n"
            f"当前版本 Markdown：\n{latest['markdown_content']}\n\n"
            f"用户的审阅评论与修改意见：\n{comments_text}"
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.15,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        next_ver = draft["current_version"] + 1
        title = parsed.get("title") or draft["title"]
        summary = parsed.get("summary") or latest["summary"]
        diff_notes = parsed.get("diff_notes") or "已根据用户评论更新草案。"
        markdown = parsed.get("markdown") or latest["markdown_content"]
        prev_struct = latest.get("structured") or {}
        raw_tasks = self._extract_raw_task_list(parsed)
        norm_tasks = self._normalize_draft_tasks(draft["level"], draft["period_key"], raw_tasks)
        if not norm_tasks:
            norm_tasks = self._normalize_draft_tasks(
                draft["level"],
                draft["period_key"],
                self._extract_tasks_from_markdown_fallback(draft["level"], draft["period_key"], markdown),
            )
        if not norm_tasks:
            norm_tasks = self._normalize_draft_tasks(draft["level"], draft["period_key"], prev_struct.get("tasks") or [])
        parsed_for_modes = dict(parsed)
        parsed_for_modes["tasks"] = norm_tasks
        parsed_for_modes["markdown"] = markdown
        parsed_for_modes["summary"] = summary
        if "goals" not in parsed_for_modes:
            parsed_for_modes["goals"] = prev_struct.get("goals") or []
        norm_mode = str(prev_struct.get("pacing_mode") or "normal")
        mode_variants = self._ensure_three_mode_variants(
            level=draft["level"],
            period_key=draft["period_key"],
            parsed=parsed_for_modes,
            default_mode=norm_mode,
        )
        structured = {
            "goals": parsed_for_modes["goals"],
            "tasks": norm_tasks,
            "summary": summary,
            "pacing_mode": norm_mode,
            "default_pacing_mode": norm_mode,
            "selected_mode": norm_mode,
            "mode_variants": mode_variants,
        }

        updated_iso = utc_now_iso()
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("ver"),
                    draft_id,
                    next_ver,
                    summary,
                    diff_notes,
                    markdown,
                    json.dumps(structured, ensure_ascii=False),
                    llm_res.model_used,
                    updated_iso,
                ),
            )
            conn.execute(
                "UPDATE plan_drafts SET title = ?, current_version = ?, updated_at = ? WHERE id = ?",
                (title, next_ver, updated_iso, draft_id),
            )
            conn.execute(
                "UPDATE draft_comments SET resolved = 1 WHERE draft_id = ? AND resolved = 0",
                (draft_id,),
            )

        # Auto-deal 3 switchable plan-linked micro-challenges whenever a new plan draft is generated
        try:
            from backend.services.growth_service import generate_plan_challenges
            plan_tags: List[str] = []
            for t in (structured.get("tasks") or []):
                gt = str(t.get("goal_tag") or "").strip()
                if gt and gt not in plan_tags:
                    plan_tags.append(gt)
            generate_plan_challenges(
                plan_draft_id=draft_id,
                preferred_tags=plan_tags or None,
                count=3,
                replace_unclaimed=True,
            )
        except Exception:
            pass

        return self.get_draft_detail(draft_id)

    def approve_plan_draft(self, draft_id: str, selected_mode: Optional[str] = None) -> Dict[str, Any]:
        draft = self.get_draft_detail(draft_id)
        if not draft:
            raise ValueError("未找到指定计划草案。")
        if draft.get("status") == "approved":
            raise ValueError("该计划草案已采纳入库，请勿重复采纳。")

        latest = draft["latest_version"]
        structured = dict(latest.get("structured") or {})
        variants = structured.get("mode_variants") if isinstance(structured.get("mode_variants"), dict) else {}
        chosen_mode = selected_mode if (selected_mode and selected_mode in variants) else None
        if chosen_mode:
            var_obj = variants[chosen_mode]
            proposed_goals = var_obj.get("goals") or structured.get("goals") or []
            proposed_tasks = self._normalize_draft_tasks(
                draft["level"], draft["period_key"], var_obj.get("tasks") or structured.get("tasks") or []
            )
            structured["selected_mode"] = chosen_mode
            with self.db.session() as conn:
                conn.execute(
                    "UPDATE draft_versions SET structured_json = ?, markdown_content = ? WHERE id = ?",
                    (
                        json.dumps(structured, ensure_ascii=False),
                        var_obj.get("markdown") or latest.get("markdown_content") or "",
                        latest["id"],
                    ),
                )
        else:
            proposed_goals = structured.get("goals") or []
            proposed_tasks = self._normalize_draft_tasks(
                draft["level"], draft["period_key"], structured.get("tasks") or []
            )
        now_iso = utc_now_iso()

        created_goals: List[Dict[str, Any]] = []
        created_tasks: List[Dict[str, Any]] = []
        title_to_goal_id: Dict[str, str] = {}

        with self.db.session() as conn:
            # Load existing goals for parent/title mapping
            for row in conn.execute("SELECT id, title FROM goals").fetchall():
                title_to_goal_id[row["title"].strip()] = row["id"]

            for g in proposed_goals:
                g_title = (g.get("title") or "").strip()
                g_level = g.get("level") or (draft["level"] if draft["level"] in ("year", "month", "week") else "week")
                if not g_title or g_level not in ("year", "month", "week"):
                    continue
                parent_id = title_to_goal_id.get((g.get("parent_goal_title") or "").strip())
                gid = new_id("gol")
                period = g.get("period_key") or draft["period_key"]
                conn.execute(
                    """
                    INSERT INTO goals (id, title, description, level, period_key, parent_id, status, progress, notion_page_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'active', 0, '', ?, ?)
                    """,
                    (gid, g_title, g.get("description") or "", g_level, period, parent_id, now_iso, now_iso),
                )
                title_to_goal_id[g_title] = gid
                created_goals.append({"id": gid, "title": g_title, "level": g_level, "period_key": period})

            # Week plans serve ONLY as day-plan reference — do NOT push them into tasks / Notion Calendar
            ntf_cfg = self.db.get_setting("notification_config", {}) or {}
            default_rem_mins = ntf_cfg.get("default_remind_before_minutes", 15)
            if draft["level"] != "week":
                for t in proposed_tasks:
                    t_title = (t.get("title") or "").strip()
                    if not t_title:
                        continue
                    priority = t.get("priority", "P1")
                    if priority not in ("P0", "P1", "P2"):
                        priority = "P1"
                    sched_date = t.get("due_date") or t.get("scheduled_date") or (draft["period_key"] if draft["level"] == "day" else "")
                    start_t = t.get("start_time") or "" if draft["level"] == "day" else ""
                    end_t = t.get("end_time") or "" if draft["level"] == "day" else ""
                    duration = max(15, int(t.get("duration_minutes") or 45))
                    if start_t and not end_t:
                        s_min = parse_hhmm(start_t)
                        if s_min is not None:
                            end_t = format_hhmm(s_min + duration)
                    # Auto-attach default reminder so approved day schedules / year-month DDLs actually push on time
                    rem_mins: Optional[int] = None
                    rem_at = ""
                    if draft["level"] == "day" and sched_date and start_t and default_rem_mins is not None and int(default_rem_mins) >= 0:
                        rem_mins = int(default_rem_mins)
                        try:
                            anchor = datetime.strptime(f"{sched_date} {start_t}", "%Y-%m-%d %H:%M")
                            rem_at = (anchor - timedelta(minutes=rem_mins)).strftime("%Y-%m-%d %H:%M")
                        except ValueError:
                            rem_mins, rem_at = None, ""
                    elif draft["level"] in ("month", "year") and sched_date and default_rem_mins is not None and int(default_rem_mins) >= 0:
                        # Default DDL reminder: 1 day before at 09:00
                        rem_mins = 1440
                        try:
                            anchor = datetime.strptime(f"{sched_date} 09:00", "%Y-%m-%d %H:%M")
                            rem_at = (anchor - timedelta(minutes=rem_mins)).strftime("%Y-%m-%d %H:%M")
                        except ValueError:
                            rem_mins, rem_at = None, ""

                    goal_id = title_to_goal_id.get((t.get("goal_title") or "").strip())
                    new_desc = (t.get("description") or t.get("notes") or "").strip()

                    # Deduplicate same-day DDL or highly similar existing task on the same date:
                    # keep normal day schedule slot while preserving the DDL's deliverable requirement & existing progress_note!
                    matched_existing = None
                    explicit_merge_id = str(t.get("merge_ddl_task_id") or t.get("existing_task_id") or "").strip()
                    if sched_date:
                        same_day_rows = [
                            dict(r)
                            for r in conn.execute(
                                """
                                SELECT * FROM tasks
                                WHERE scheduled_date = ? AND status != 'cancelled'
                                ORDER BY CASE WHEN plan_level IN ('year', 'month') THEN 0 ELSE 1 END, created_at ASC
                                """,
                                (sched_date,),
                            ).fetchall()
                        ]
                        if explicit_merge_id:
                            for r in same_day_rows:
                                if r["id"] == explicit_merge_id:
                                    matched_existing = r
                                    break
                        if matched_existing is None:
                            for r in same_day_rows:
                                if task_titles_highly_similar(r["title"], t_title):
                                    matched_existing = r
                                    break

                    if matched_existing is not None:
                        ex_id = matched_existing["id"]
                        ex_level = matched_existing.get("plan_level") or "day"
                        merged_desc = _merge_ddl_description(
                            matched_existing.get("description") or "",
                            new_desc,
                            ex_level,
                        )
                        # Preserve higher priority between existing DDL and day task
                        ex_prio = matched_existing.get("priority") or "P1"
                        eff_prio = priority if PRIORITY_RANK.get(priority, 1) < PRIORITY_RANK.get(ex_prio, 1) else ex_prio
                        eff_goal_id = matched_existing.get("goal_id") or goal_id
                        # Schedule concrete time block when day plan merges a DDL (or keep existing slot if incoming is empty)
                        eff_start = start_t or matched_existing.get("start_time") or ""
                        eff_end = end_t or matched_existing.get("end_time") or ""
                        eff_dur = duration if start_t else int(matched_existing.get("duration_minutes") or duration)
                        eff_level = "day" if draft["level"] == "day" else ex_level
                        eff_rem_mins = rem_mins if rem_mins is not None else matched_existing.get("remind_before_minutes")
                        eff_rem_at = rem_at or matched_existing.get("remind_at") or ""
                        eff_locked = 1 if (matched_existing.get("is_locked") or (draft["level"] == "day" and t.get("is_locked"))) else 0

                        conn.execute(
                            """
                            UPDATE tasks
                            SET title = ?, description = ?, priority = ?, plan_level = ?,
                                start_time = ?, end_time = ?, duration_minutes = ?,
                                remind_before_minutes = ?, remind_at = ?, reminder_sent_at = '',
                                is_locked = ?, goal_id = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                t_title if draft["level"] == "day" else matched_existing["title"],
                                merged_desc,
                                eff_prio,
                                eff_level,
                                eff_start,
                                eff_end,
                                eff_dur,
                                eff_rem_mins,
                                eff_rem_at,
                                eff_locked,
                                eff_goal_id,
                                now_iso,
                                ex_id,
                            ),
                        )
                        created_tasks.append(
                            {
                                "id": ex_id,
                                "title": t_title if draft["level"] == "day" else matched_existing["title"],
                                "priority": eff_prio,
                                "plan_level": eff_level,
                                "scheduled_date": sched_date,
                                "remind_at": eff_rem_at,
                                "merged_from_existing": True,
                                "merged_from_ddl": ex_level in ("month", "year"),
                            }
                        )
                        continue

                    tid = new_id("tsk")
                    conn.execute(
                        """
                        INSERT INTO tasks (id, title, description, priority, plan_level, scheduled_date, start_time, end_time, duration_minutes, remind_before_minutes, remind_at, reminder_sent_at, status, is_locked, defer_reason, goal_id, notion_page_id, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'todo', ?, '', ?, '', ?, ?)
                        """,
                        (
                            tid,
                            t_title,
                            new_desc,
                            priority,
                            draft["level"],
                            sched_date,
                            start_t,
                            end_t,
                            duration,
                            rem_mins,
                            rem_at,
                            1 if (draft["level"] == "day" and t.get("is_locked")) else 0,
                            goal_id,
                            now_iso,
                            now_iso,
                        ),
                    )
                    created_tasks.append(
                        {
                            "id": tid,
                            "title": t_title,
                            "priority": priority,
                            "plan_level": draft["level"],
                            "scheduled_date": sched_date,
                            "remind_at": rem_at,
                        }
                    )

            conn.execute(
                "UPDATE plan_drafts SET status = 'approved', updated_at = ? WHERE id = ?",
                (now_iso, draft_id),
            )

        # Ensure 3 plan-linked micro-challenges are ready when user adopts a plan
        try:
            from backend.services.growth_service import generate_plan_challenges
            plan_tags_app: List[str] = []
            for t in (structured.get("tasks") or []):
                gt = str(t.get("goal_tag") or "").strip()
                if gt and gt not in plan_tags_app:
                    plan_tags_app.append(gt)
            generate_plan_challenges(
                plan_draft_id=draft_id,
                preferred_tags=plan_tags_app or None,
                count=3,
                replace_unclaimed=True,
            )
        except Exception:
            pass

        return {
            "draft": self.get_draft_detail(draft_id),
            "created_goals": created_goals,
            "created_tasks": created_tasks,
        }

    def get_draft_detail(self, draft_id: str) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            d = conn.execute("SELECT * FROM plan_drafts WHERE id = ?", (draft_id,)).fetchone()
            if not d:
                return None
            versions_rows = conn.execute(
                "SELECT * FROM draft_versions WHERE draft_id = ? ORDER BY version DESC", (draft_id,)
            ).fetchall()
            comments_rows = conn.execute(
                "SELECT * FROM draft_comments WHERE draft_id = ? ORDER BY created_at ASC", (draft_id,)
            ).fetchall()

        versions = []
        for vr in versions_rows:
            versions.append(
                {
                    "id": vr["id"],
                    "version": vr["version"],
                    "summary": vr["summary"],
                    "diff_notes": vr["diff_notes"],
                    "markdown_content": vr["markdown_content"],
                    "structured": json.loads(vr["structured_json"] or "{}"),
                    "model_used": vr["model_used"],
                    "created_at": vr["created_at"],
                }
            )
        comments = [
            {
                "id": c["id"],
                "version": c["version"],
                "author": c["author"],
                "content": c["content"],
                "resolved": bool(c["resolved"]),
                "created_at": c["created_at"],
            }
            for c in comments_rows
        ]
        return {
            "id": d["id"],
            "title": d["title"],
            "level": d["level"],
            "period_key": d["period_key"],
            "status": d["status"],
            "current_version": d["current_version"],
            "gen_status": d["gen_status"],
            "gen_step": d["gen_step"],
            "gen_progress": d["gen_progress"],
            "gen_error": d["gen_error"],
            "user_focus": d["user_focus"],
            "notion_page_id": d["notion_page_id"],
            "created_at": d["created_at"],
            "updated_at": d["updated_at"],
            "latest_version": versions[0] if versions else None,
            "versions": versions,
            "comments": comments,
        }

