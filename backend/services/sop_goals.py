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


class GoalsMixin:
    MAX_ANNUAL_TAGS = 12

    def _year_key_from_period(self, period_key: str) -> str:
        pk = str(period_key or "").strip()
        m = re.match(r"^(\d{4})", pk)
        if m:
            return m.group(1)
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        return str(get_local_now(tz_name).year)

    @staticmethod
    def _clean_tag_name(raw: Any) -> str:
        s = str(raw or "").strip()
        s = re.sub(r"^[#＃\s]+", "", s)
        s = re.sub(r"[\r\n\t]+", " ", s).strip()
        return s[:16]

    def _list_year_tag_names_conn(self, conn, year_key: str) -> List[str]:
        rows = conn.execute(
            "SELECT name FROM goal_tags WHERE year_key = ? AND deleted_at = '' ORDER BY created_at ASC, name ASC",
            (year_key,),
        ).fetchall()
        return [r["name"] for r in rows]

    def list_year_tag_names(self, year_key: str) -> List[str]:
        with self.db.session() as conn:
            return self._list_year_tag_names_conn(conn, year_key)

    def register_annual_tags(self, conn, year_key: str, candidates: List[Any]) -> List[str]:
        """Insert cleaned unique tag names into goal_tags for year_key, strictly capped at MAX_ANNUAL_TAGS (12)."""
        existing = self._list_year_tag_names_conn(conn, year_key)
        existing_set = set(existing)
        now = utc_now_iso()
        for raw in candidates:
            name = self._clean_tag_name(raw)
            if not name or name in existing_set:
                continue
            if len(existing_set) >= self.MAX_ANNUAL_TAGS:
                break
            prev_del = conn.execute(
                "SELECT id FROM goal_tags WHERE year_key = ? AND name = ? AND deleted_at != ''",
                (year_key, name),
            ).fetchone()
            if prev_del:
                conn.execute("UPDATE goal_tags SET deleted_at = '', updated_at = ? WHERE id = ?", (now, prev_del["id"]))
            else:
                conn.execute(
                    "INSERT OR IGNORE INTO goal_tags (id, year_key, name, deleted_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
                    (new_id("tag"), year_key, name, now, now),
                )
            existing_set.add(name)
            existing.append(name)
        return existing

    @staticmethod
    def _match_existing_tag(raw_tag: str, pool: List[str]) -> str:
        if not pool:
            return ""
        cand = str(raw_tag or "").strip()
        if not cand:
            return ""
        if cand in pool:
            return cand
        for t in pool:
            if cand in t or t in cand:
                return t
        # Overlap by character similarity
        cand_chars = set(cand)
        best = ""
        best_score = 0
        for t in pool:
            score = len(cand_chars & set(t))
            if score > best_score:
                best_score = score
                best = t
        return best if best_score >= 1 else ""

    def _enforce_tag_pool(self, raw_tag: Any, pool: List[str], *, allow_empty: bool = True) -> str:
        cleaned = self._clean_tag_name(raw_tag)
        if not cleaned:
            return ""
        if not pool:
            return cleaned if not allow_empty else ""
        if cleaned in pool:
            return cleaned
        return self._match_existing_tag(cleaned, pool)

    async def auto_tag_annual_goal(self, goal_id: str, provider_id: Optional[str] = None) -> Dict[str, Any]:
        """Generate concise abstract domain tags via AI for an annual goal's KRs (adding to that year's pool up to 12)."""
        with self.db.session() as conn:
            g = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
            if not g or g["level"] != "year":
                return {"updated": 0}
            goal_dict = dict(g)
            krs = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, metric_name, criteria, tag FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                    (goal_id,),
                ).fetchall()
            ]
            yk = self._year_key_from_period(goal_dict.get("period_key", ""))
            existing_tags = self._list_year_tag_names_conn(conn, yk)

        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

请你为用户的【{yk} 年度 OKR 及其各条 KR】提炼高度抽象、简洁直观的**领域标签（tag，2-6个汉字）**。
示例：
- 「完成色彩作业 / 每周临摹速写」 → 「画画」
- 「跳舞、健身、每天饮水、控制体脂」 → 「身体健康」
- 「独立主导核心项目上线 / 考取专业认证」 → 「职业发展」

严格规则：
1. 当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（最多还可新增 {remaining_slots} 个）。
2. 优先复用语义一致的已有标签；若已有标签池已满，则必须全部从已有标签池中选择。
3. 标签必须是高度抽象的大类关键词（2-6字），严禁太具体，严禁包含 emoji。

请严格输出合法 JSON：
{{
  "objective_tag": "目标标签",
  "kr_tags": [
    {{"kr_id": "原样返回kr_id", "tag": "高度抽象领域标签"}}
  ]
}}"""

        payload = {
            "year_key": yk,
            "existing_tags": existing_tags,
            "remaining_new_tag_slots": remaining_slots,
            "goal": {"title": goal_dict["title"], "description": goal_dict["description"]},
            "key_results": [{"kr_id": k["id"], "title": k["title"], "metric_name": k["metric_name"], "criteria": k["criteria"]} for k in krs],
        }
        try:
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
                ],
                role="planning",
                temperature=0.2,
                expect_json=True,
                provider_id=provider_id,
                timeout=45.0,
                max_retries=1,
                allow_fallback=self._allow_model_fallback(),
            )
            parsed = extract_json_payload(llm_res.content)
        except Exception:
            return {"updated": 0}

        kr_tag_map = {}
        for item in (parsed.get("kr_tags") or []):
            kid = str(item.get("kr_id") or "").strip()
            tname = self._clean_tag_name(item.get("tag"))
            if kid and tname:
                kr_tag_map[kid] = tname
        obj_tag_raw = self._clean_tag_name(parsed.get("objective_tag") or (next(iter(kr_tag_map.values()), "")))

        now_iso = utc_now_iso()
        updated = 0
        with self.db.session() as conn:
            self.register_annual_tags(conn, yk, [obj_tag_raw] + list(kr_tag_map.values()))
            pool = self._list_year_tag_names_conn(conn, yk)
            obj_tag = self._enforce_tag_pool(obj_tag_raw, pool, allow_empty=True)
            if obj_tag and not goal_dict.get("tag"):
                conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ?", (obj_tag, now_iso, goal_id))
            for k in krs:
                if k.get("tag"):
                    continue
                chosen = self._enforce_tag_pool(kr_tag_map.get(k["id"], "") or obj_tag, pool, allow_empty=True)
                if chosen:
                    conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ?", (chosen, now_iso, k["id"]))
                    updated += 1
        return {"updated": updated, "year_key": yk}

    async def backfill_goal_tags(
        self,
        year_key: str,
        *,
        force: bool = False,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """AI backfill concise abstract tags for existing legacy goals & KRs in year_key (max 12 tags per year)."""
        yk = self._year_key_from_period(year_key)
        with self.db.session() as conn:
            goals = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, title, description, level, period_key, tag FROM goals WHERE period_key LIKE ? AND deleted_at = '' AND status != 'archived' ORDER BY CASE level WHEN 'year' THEN 0 WHEN 'month' THEN 1 ELSE 2 END, period_key DESC",
                    (f"{yk}%",),
                ).fetchall()
            ]
            goal_ids = [g["id"] for g in goals]
            krs_by_goal: Dict[str, List[Dict[str, Any]]] = {gid: [] for gid in goal_ids}
            if goal_ids:
                placeholders = ",".join("?" for _ in goal_ids)
                for kr in conn.execute(
                    f"SELECT id, goal_id, title, metric_name, criteria, tag FROM key_results WHERE goal_id IN ({placeholders}) ORDER BY sort_order ASC",
                    goal_ids,
                ).fetchall():
                    krs_by_goal.setdefault(kr["goal_id"], []).append(dict(kr))
            existing_tags = self._list_year_tag_names_conn(conn, yk)

        target_goals = []
        for g in goals:
            g_krs = krs_by_goal.get(g["id"], [])
            need_krs = [k for k in g_krs if force or not (k.get("tag") or "").strip()]
            need_goal = force or not (g.get("tag") or "").strip()
            if need_goal or need_krs:
                target_goals.append(
                    {
                        "goal_id": g["id"],
                        "level": g["level"],
                        "period_key": g["period_key"],
                        "title": g["title"],
                        "description": (g.get("description") or "")[:120],
                        "current_tag": g.get("tag") or "",
                        "key_results": [
                            {"kr_id": k["id"], "title": k["title"], "metric_name": k["metric_name"], "current_tag": k.get("tag") or ""}
                            for k in g_krs
                        ],
                    }
                )

        if not target_goals:
            return {
                "year_key": yk,
                "tags": existing_tags,
                "updated_goals": 0,
                "updated_krs": 0,
                "model_used": "",
            }

        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

请你为用户的【{yk} 年历史 OKR 目标与 KR】统一梳理并补充高度抽象的**领域标签（tag，2-6个汉字）**，以便生成简洁直观的目标关键词云图。

示例：
- 「完成色彩作业 / 素描临摹」 → 「画画」
- 「跳舞、健身、每天饮水、控制体脂」 → 「身体健康」
- 「阅读技术书籍 / 考取专业证书」 → 「学习成长」
- 「主导核心项目上线 / 推进系统架构」 → 「职业发展」

严格规则：
1. 本年度（{yk}）标签总数绝对不能超过 **{self.MAX_ANNUAL_TAGS} 个**。
2. 已有标签池：{existing_tags or '（暂无）'}（最多还可新增 {remaining_slots} 个新标签）。
3. 先合并语义相近的目标为少量高度抽象的大类标签（通常 4–10 个即可，不超过 12 个），再将所有年度、月度、周度目标和每条 KR 精准映射到这些标签上。
4. 严禁使用 emoji，标签长度严格控制在 2–6 个汉字。

请严格输出合法 JSON：
{{
  "tags": ["画画", "身体健康", "职业发展"],
  "goal_mappings": [
    {{
      "goal_id": "原样返回goal_id",
      "tag": "所属标签",
      "kr_tags": [
        {{"kr_id": "原样返回kr_id", "tag": "所属标签"}}
      ]
    }}
  ]
}}"""

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "year_key": yk,
                            "existing_tags": existing_tags,
                            "max_total_tags": self.MAX_ANNUAL_TAGS,
                            "goals": target_goals[:50],
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                },
            ],
            role="planning",
            temperature=0.2,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )
        parsed = extract_json_payload(llm_res.content)
        proposed_tags = [self._clean_tag_name(t) for t in (parsed.get("tags") or []) if self._clean_tag_name(t)]
        mappings = parsed.get("goal_mappings") or []
        for gm in mappings:
            if gm.get("tag"):
                proposed_tags.append(self._clean_tag_name(gm.get("tag")))
            for kt in (gm.get("kr_tags") or []):
                if kt.get("tag"):
                    proposed_tags.append(self._clean_tag_name(kt.get("tag")))

        now_iso = utc_now_iso()
        updated_goals = 0
        updated_krs = 0
        with self.db.session() as conn:
            pool = self.register_annual_tags(conn, yk, proposed_tags)
            for gm in mappings:
                gid = str(gm.get("goal_id") or "").strip()
                if not gid:
                    continue
                g_tag = self._enforce_tag_pool(gm.get("tag"), pool, allow_empty=True)
                if g_tag:
                    if force:
                        cur = conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ?", (g_tag, now_iso, gid))
                    else:
                        cur = conn.execute("UPDATE goals SET tag = ?, updated_at = ? WHERE id = ? AND tag = ''", (g_tag, now_iso, gid))
                    updated_goals += cur.rowcount
                for kt in (gm.get("kr_tags") or []):
                    kid = str(kt.get("kr_id") or "").strip()
                    k_tag = self._enforce_tag_pool(kt.get("tag") or g_tag, pool, allow_empty=True)
                    if kid and k_tag:
                        if force:
                            cur = conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ?", (k_tag, now_iso, kid))
                        else:
                            cur = conn.execute("UPDATE key_results SET tag = ?, updated_at = ? WHERE id = ? AND tag = ''", (k_tag, now_iso, kid))
                        updated_krs += cur.rowcount
            final_tags = self._list_year_tag_names_conn(conn, yk)

        return {
            "year_key": yk,
            "tags": final_tags,
            "updated_goals": updated_goals,
            "updated_krs": updated_krs,
            "model_used": llm_res.model_used,
        }

    async def extract_okr_krs(
        self,
        raw_text: str,
        objective_title: str = "",
        level: str = "month",
        period_key: str = "",
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Extract structured OKR Key Results (metrics, criteria, target/unit, weights summing to 100%, and abstract category tags) from prose."""
        level_cn = {"year": "年度", "month": "月度", "week": "周度"}.get(level, "周期")
        yk = self._year_key_from_period(period_key)
        existing_tags = self.list_year_tag_names(yk)
        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))

        if level == "year":
            tag_rule = (
                f"4. 为每条 KR 和 Objective 提炼一个高度抽象的**领域标签（tag，2-6个汉字，不要太具体）**，例如：「完成色彩作业」→「画画」，「跳舞、健身、每天饮水」→「身体健康」，「主导核心版本上线」→「职业发展」。"
                f"当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，本年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（还可新增 {remaining_slots} 个）。优先复用语义相同的已有标签；若需要新类别且未超上限则新增，严禁超过上限。"
            )
        else:
            if existing_tags:
                tag_rule = (
                    f"4. 为每条 KR 和 Objective 从 {yk} 年**现有标签池**中选择最贴切的标签自动回填：`{existing_tags}`。"
                    f"严禁自造池外新标签；请务必从上述列表中精准匹配。"
                )
            else:
                tag_rule = (
                    "4. 当前年度尚未建立标签池，请为每条 KR 提炼一个简洁的 2-6 字高度抽象标签（如「画画」「身体健康」「职业发展」），若无法归类可留空。"
                )

        system_prompt = f"""{self._get_persona()}

你是一位精通 OKR 方法论（Objectives & Key Results）的个人效率专家。
用户会输入一段关于【{level_cn}目标】的自然语言想法（周期：{period_key or '当前周期'}）。
请你从中提炼出一个清晰的 Objective 标题（若用户已提供则可保留或适度凝练），以及 **2 到 5 条可量化、可验收的关键结果（Key Results）**，并为每条 KR 分配合理的**整数权重（所有权重之和必须等于 100）**以及**高度凝练的目标标签（tag）**。

请严格输出一个合法 JSON 对象：
{{
  "objective_title": "清晰有力的 Objective 标题",
  "objective_tag": "高度抽象的领域标签（2-6字）",
  "rationale": "用 1-2 句话解释你为什么这样拆解 KR 以及核心权重分配的依据",
  "key_results": [
    {{
      "title": "KR 简短标题（例如：核心产品顺利上线并稳定运行）",
      "tag": "抽象领域标签（如：画画 / 身体健康 / 职业发展）",
      "metric_name": "量化指标名（例如：连续稳定运行天数 / 体重 / 深度产出篇数）",
      "criteria": "清晰可验收的衡量标准（包含基线、目标与验收方式）",
      "target_value": 100,
      "current_value": 0,
      "unit": "%",
      "weight": 40
    }}
  ]
}}

要求：
1. 每条 KR 必须是**结果导向**而非待办清单，包含具体数字或明确可判定的验收标准。
2. 权重分配应体现优先级差异（最重要、最核心的 KR 权重更高），所有 KR 权重之和必须等于 100。
3. target_value 必须是正数（如无显式数字则用 100 搭配单位 "%"）。
{tag_rule}"""

        user_prompt = (
            f"用户已填写的 Objective 标题：{objective_title or '（尚未填写，请帮我提炼）'}\n"
            f"目标层级与周期：{level_cn} / {period_key or '未指定'}\n"
            f"{yk} 年现有标签池：{existing_tags}\n\n"
            f"用户输入的原始描述：\n{raw_text.strip()}"
        )

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            role="planning",
            temperature=0.3,
            expect_json=True,
            provider_id=provider_id,
            timeout=60.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )

        parsed = extract_json_payload(llm_res.content)
        raw_krs = parsed.get("key_results") or []
        cleaned_krs: List[Dict[str, Any]] = []
        pool_set = set(existing_tags)
        for idx, kr in enumerate(raw_krs):
            title = str(kr.get("title") or "").strip()
            if not title:
                continue
            try:
                target_val = float(kr.get("target_value", 100) or 100)
                if target_val <= 0:
                    target_val = 100.0
            except (TypeError, ValueError):
                target_val = 100.0
            try:
                curr_val = float(kr.get("current_value", 0) or 0)
            except (TypeError, ValueError):
                curr_val = 0.0
            raw_tag = self._clean_tag_name(kr.get("tag") or parsed.get("objective_tag") or "")
            if level != "year" and existing_tags:
                final_tag = raw_tag if raw_tag in pool_set else self._match_existing_tag(raw_tag, existing_tags)
            else:
                final_tag = raw_tag
            cleaned_krs.append(
                {
                    "title": title,
                    "tag": final_tag,
                    "metric_name": str(kr.get("metric_name") or "").strip(),
                    "criteria": str(kr.get("criteria") or "").strip(),
                    "target_value": target_val,
                    "current_value": max(0.0, curr_val),
                    "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                    "weight": kr.get("weight", 0),
                    "progress": 0,
                    "sort_order": idx,
                }
            )

        if not cleaned_krs:
            raise ValueError("AI 未能从输入文本中提炼出有效的 Key Results，请补充更多具体细节后再试。")

        normalized_krs = normalize_kr_weights(cleaned_krs)
        obj_tag_raw = self._clean_tag_name(parsed.get("objective_tag") or (normalized_krs[0].get("tag") if normalized_krs else ""))
        if level != "year" and existing_tags:
            obj_tag = obj_tag_raw if obj_tag_raw in pool_set else self._match_existing_tag(obj_tag_raw, existing_tags)
        else:
            obj_tag = obj_tag_raw

        return {
            "objective_title": (parsed.get("objective_title") or objective_title or "").strip(),
            "objective_tag": obj_tag,
            "rationale": (parsed.get("rationale") or "").strip(),
            "key_results": normalized_krs,
            "weight_total": sum(k["weight"] for k in normalized_krs),
            "model_used": llm_res.model_used,
        }

    def _set_goal_extraction_state(
        self,
        goal_id: str,
        *,
        status: str,
        progress: int,
        step: str,
        error: str = "",
        model: Optional[str] = None,
        rationale: Optional[str] = None,
    ) -> None:
        now_iso = utc_now_iso()
        fields = {
            "extraction_status": status,
            "extraction_progress": max(0, min(100, progress)),
            "extraction_step": step,
            "extraction_error": error,
            "updated_at": now_iso,
        }
        if model is not None:
            fields["extraction_model"] = model
        if rationale is not None:
            fields["ai_rationale"] = rationale
        set_sql = ", ".join(f"{k} = ?" for k in fields.keys())
        with self.db.session() as conn:
            conn.execute(f"UPDATE goals SET {set_sql} WHERE id = ?", list(fields.values()) + [goal_id])

    async def run_okr_extraction_job(
        self,
        goal_id: str,
        raw_text: str,
        objective_title: str = "",
        level: str = "month",
        period_key: str = "",
        provider_id: Optional[str] = None,
        replace_title_if_auto: bool = False,
    ) -> None:
        """Background async worker: extract KRs -> update OKR DB & Notion -> push notification."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=25,
                step="正在调用 AI 模型提炼 KR 指标、衡量标准与权重…",
            )
            result = await self.extract_okr_krs(
                raw_text=raw_text,
                objective_title=objective_title,
                level=level,
                period_key=period_key,
                provider_id=provider_id,
            )

            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=75,
                step="已获取提炼结果，正在写入 OKR 与关键结果数据…",
                model=result["model_used"],
                rationale=result["rationale"],
            )

            krs = result["key_results"]
            now_iso = utc_now_iso()
            final_title = objective_title.strip()
            if replace_title_if_auto or not final_title:
                final_title = result["objective_title"] or final_title or "未命名 OKR"

            # 1. Update OKR & KRs in database first (auto-register annual tags up to 12/year)
            yk = self._year_key_from_period(period_key)
            with self.db.session() as conn:
                existing = conn.execute("SELECT id, level FROM goals WHERE id = ?", (goal_id,)).fetchone()
                if not existing:
                    return
                g_level = existing["level"] or level
                if g_level == "year":
                    self.register_annual_tags(conn, yk, [result.get("objective_tag", "")] + [kr.get("tag", "") for kr in krs])
                pool = self._list_year_tag_names_conn(conn, yk)
                obj_tag = self._enforce_tag_pool(result.get("objective_tag", ""), pool, allow_empty=True)
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?, extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (final_title, raw_text.strip(), obj_tag, result["rationale"], result["model_used"], now_iso, goal_id),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (goal_id,))
                for idx, kr in enumerate(krs):
                    kr_tag = self._enforce_tag_pool(kr.get("tag", "") or obj_tag, pool, allow_empty=True)
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            goal_id,
                            kr["title"],
                            kr.get("metric_name", ""),
                            kr.get("criteria", ""),
                            kr_tag,
                            float(kr.get("target_value", 100.0)),
                            float(kr.get("current_value", 0.0)),
                            kr.get("unit", "%") or "%",
                            int(kr.get("weight", 0)),
                            int(kr.get("progress", 0)),
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )
                rolled = compute_objective_progress(krs)
                if rolled is not None:
                    conn.execute("UPDATE goals SET progress = ? WHERE id = ?", (rolled, goal_id))

            # 2. Best-effort Notion sync if enabled
            self._set_goal_extraction_state(
                goal_id,
                status="running",
                progress=90,
                step="OKR 数据已更新，正在同步留痕（如已开启 Notion）…",
                model=result["model_used"],
                rationale=result["rationale"],
            )
            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_goal(goal_id)
                except Exception:
                    pass

            # 3. Mark completed BEFORE notifying user
            self._set_goal_extraction_state(
                goal_id,
                status="done",
                progress=100,
                step=f"提炼完成（共 {len(krs)} 条 KR，权重合计 100%），可审核调整后发布",
                model=result["model_used"],
                rationale=result["rationale"],
            )

            # 4. Push notification to user
            await notifier.notify(
                title=f"Clotho：OKR 提炼完成 — {final_title}",
                body=f"已为你提炼出 {len(krs)} 条关键结果并分配权重（{result['model_used']}），可打开「年/月/周目标」审阅并二次调整。",
                url="/#goals",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_goal_extraction_state(
                goal_id,
                status="failed",
                progress=0,
                step="AI 提炼失败，请查看报错详情或切换模型后重试",
                error=err_msg,
            )
            try:
                await notifier.notify(
                    title="Clotho：OKR 后台提炼失败",
                    body=f"目标《{objective_title or '草稿 OKR'}》提炼失败：{err_msg[:140]}",
                    url="/#goals",
                )
            except Exception:
                pass

    async def run_weekly_okr_decomposition_job(
        self,
        week_goal_id: str,
        month_goal_id: str,
        week_period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
    ) -> None:
        """Decompose a Monthly OKR into a concrete, weighted Weekly OKR draft asynchronously."""
        from backend.services.notifier import notifier
        from backend.services.notion_sync import notion_sync

        try:
            self._set_goal_extraction_state(
                week_goal_id,
                status="running",
                progress=20,
                step="正在读取月度 OKR 与各 KR 进度缺口…",
            )
            with self.db.session() as conn:
                mg = conn.execute("SELECT * FROM goals WHERE id = ?", (month_goal_id,)).fetchone()
                if not mg:
                    raise ValueError("未找到对应的月度 OKR。")
                month_goal = dict(mg)
                month_krs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT title, tag, metric_name, criteria, target_value, current_value, unit, weight, progress FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC",
                        (month_goal_id,),
                    ).fetchall()
                ]
                sibling_weeks = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT title, period_key, progress FROM goals WHERE parent_id = ? AND id != ? ORDER BY period_key ASC",
                        (month_goal_id, week_goal_id),
                    ).fetchall()
                ]
                yk = self._year_key_from_period(week_period_key or month_goal.get("period_key", ""))
                existing_tags = self._list_year_tag_names_conn(conn, yk)

            self._set_goal_extraction_state(
                week_goal_id,
                status="running",
                progress=45,
                step=f"正在调用 AI 将月度 OKR 拆解为 {week_period_key} 周度 OKR 与权重…",
            )

            tag_instruction = (
                f"4. 必须从 {yk} 年现有标签池 {existing_tags} 中为每条周度 KR 精准选择最匹配的 `tag` 回填（严禁自造池外新标签）。"
                if existing_tags
                else "4. 若父级月度 KR 已有 tag 则沿用其 tag，否则可留空。"
            )
            system_prompt = f"""{self._get_persona()}

你正在将用户的【月度 OKR】拆解为【{week_period_key} 周度 OKR】。
要求：
1. 必须紧扣月度 OKR 中高权重或进度滞后的 KR，提出本周一周内可落地、可验收的周度 Objective 和 2–4 条周度 KR。
2. 所有周度 KR 的整数权重之和必须等于 100。
3. 语言客观精炼，不要空话。
{tag_instruction}

请严格输出合法 JSON：
{{
  "objective_title": "清晰的周度 Objective 标题",
  "objective_tag": "从现有标签池选择的标签",
  "rationale": "1-2 句话说明本周聚焦哪些月度 KR 缺口及权重分配依据",
  "key_results": [
    {{
      "title": "周度 KR 标题",
      "tag": "从现有标签池选择的标签",
      "metric_name": "量化指标名",
      "criteria": "本周可验收的明确衡量标准",
      "target_value": 100,
      "current_value": 0,
      "unit": "%",
      "weight": 50
    }}
  ]
}}"""

            user_prompt = json.dumps(
                {
                    "target_week": week_period_key,
                    "available_tags": existing_tags,
                    "month_okr": {
                        "title": month_goal["title"],
                        "tag": month_goal.get("tag", ""),
                        "period_key": month_goal["period_key"],
                        "progress": month_goal["progress"],
                        "description": month_goal["description"],
                        "key_results": month_krs,
                    },
                    "other_weeks_under_this_month": sibling_weeks,
                    "user_focus": user_focus or "无额外指定，请优先补齐高权重与滞后月度 KR。",
                },
                ensure_ascii=False,
                indent=2,
            )

            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.25,
                expect_json=True,
                provider_id=provider_id,
                timeout=60.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )

            parsed = extract_json_payload(llm_res.content)
            raw_krs = parsed.get("key_results") or []
            cleaned_krs: List[Dict[str, Any]] = []
            for idx, kr in enumerate(raw_krs):
                t = str(kr.get("title") or "").strip()
                if not t:
                    continue
                try:
                    tv = float(kr.get("target_value", 100) or 100)
                    if tv <= 0:
                        tv = 100.0
                except (TypeError, ValueError):
                    tv = 100.0
                cleaned_krs.append(
                    {
                        "title": t,
                        "tag": self._enforce_tag_pool(kr.get("tag") or parsed.get("objective_tag") or month_goal.get("tag", ""), existing_tags, allow_empty=True),
                        "metric_name": str(kr.get("metric_name") or "").strip(),
                        "criteria": str(kr.get("criteria") or "").strip(),
                        "target_value": tv,
                        "current_value": 0.0,
                        "unit": str(kr.get("unit") or "%").strip()[:16] or "%",
                        "weight": kr.get("weight", 0),
                        "progress": 0,
                        "sort_order": idx,
                    }
                )
            if not cleaned_krs:
                raise ValueError("AI 未生成有效的周度 KR，请重试。")

            norm_krs = normalize_kr_weights(cleaned_krs)
            final_title = (parsed.get("objective_title") or f"{week_period_key} 推进「{month_goal['title']}」").strip()
            final_tag = self._enforce_tag_pool(
                parsed.get("objective_tag") or (norm_krs[0].get("tag") if norm_krs else "") or month_goal.get("tag", ""),
                existing_tags,
                allow_empty=True,
            )
            rationale = (parsed.get("rationale") or "").strip()
            now_iso = utc_now_iso()

            with self.db.session() as conn:
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?, extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (final_title, f"拆解自月度 OKR：{month_goal['title']}", final_tag, rationale, llm_res.model_used, now_iso, week_goal_id),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (week_goal_id,))
                for idx, kr in enumerate(norm_krs):
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            week_goal_id,
                            kr["title"],
                            kr["metric_name"],
                            kr["criteria"],
                            kr.get("tag", ""),
                            kr["target_value"],
                            0.0,
                            kr["unit"],
                            kr["weight"],
                            0,
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )

            cfg = notion_sync.get_config(include_token=False)
            if cfg.get("enabled") and cfg.get("auto_sync"):
                try:
                    await notion_sync.sync_goal(week_goal_id)
                except Exception:
                    pass

            self._set_goal_extraction_state(
                week_goal_id,
                status="done",
                progress=100,
                step=f"周度 OKR 拆解完成（{len(norm_krs)} 条 KR，权重 100%），请审阅发布",
                model=llm_res.model_used,
                rationale=rationale,
            )
            await notifier.notify(
                title=f"Clotho：{week_period_key} 周度 OKR 拆解完成",
                body=f"已根据月度 OKR《{month_goal['title']}》拆解生成《{final_title}》（{len(norm_krs)} 条 KR），请审阅并发布。",
                url="/#goals",
            )
        except Exception as exc:
            err_msg = str(exc)
            self._set_goal_extraction_state(
                week_goal_id,
                status="failed",
                progress=0,
                step="周度 OKR 拆解失败，请查看报错后重试",
                error=err_msg,
            )

    async def run_annual_goal_wizard_step(
        self,
        *,
        period_key: str,
        user_input: str,
        current_draft: Optional[Dict[str, Any]] = None,
        answers: Optional[List[Dict[str, Any]]] = None,
        round_num: int = 1,
        provider_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Interactive AI Annual Goal Wizard: generates/refines an annual OKR + open-ended multiple-choice decision questions."""
        answers_list = answers or []
        is_refine = bool(current_draft)
        yk = self._year_key_from_period(period_key)
        existing_tags = self.list_year_tag_names(yk)
        remaining_slots = max(0, self.MAX_ANNUAL_TAGS - len(existing_tags))
        system_prompt = f"""{self._get_persona()}

你正在通过【交互式开放选择题】帮用户共创并打磨一份高度可落地的【{period_key} 年度 OKR 目标】。

工作流规则（严格遵守）：
1. 根据用户的原始诉求{ '以及上一版草案和用户的最新决策回答' if is_refine else '' }，产出一版清晰、有定量 KR 且权重和严格等于 100 的年度目标草案（`draft`）。
2. 同时为每条 KR 提炼一个高度抽象的**领域标签（tag，2-6个汉字）**，例如：「完成色彩作业」→「画画」，「跳舞/健身/饮水」→「身体健康」，「主导项目上线」→「职业发展」。当前 {yk} 年已有标签池：{existing_tags or '（暂无）'}，本年度标签上限为 {self.MAX_ANNUAL_TAGS} 个（剩余可新增 {remaining_slots} 个），优先复用语义一致的已有标签。
3. 同时识别当前年度目标中**最需要用户拍板决策的 2–3 个关键分歧点**（例如：核心投入重心、目标激进程度、量化交付标准、时间/精力边界），转化为**开放性选择题**（`questions`），每题给出 3–4 个具体、有区分度的候选选项（前端也会提供自定义输入框让用户自由补充）。
4. 严禁空洞鸡汤、严禁在标题或选项中使用任何 emoji。
5. 若当前已是第 2 轮及以上且目标边界、指标和节奏已经非常清晰，可将 `ready_to_confirm` 设为 `true`（同时仍可给出 1–2 个可选微调问题）。

请严格输出合法 JSON：
{{
  "draft": {{
    "title": "年度核心目标（Objective，简洁有力，20字以内）",
    "tag": "核心领域标签（2-6字）",
    "description": "年度目标背景与核心边界说明（2-3句话）",
    "period_key": "{period_key}",
    "rationale": "本轮目标设计与调整逻辑（1-2句话）",
    "key_results": [
      {{
        "title": "关键结果名称",
        "tag": "抽象领域标签（如：画画 / 身体健康 / 职业发展）",
        "metric_name": "核心衡量指标（如：产出篇数/上线版本数/营收/考试分数）",
        "criteria": "明确验收标准",
        "target_value": 100,
        "unit": "%",
        "weight": 40
      }}
    ]
  }},
  "questions": [
    {{
      "id": "q1",
      "question": "需要用户拍板的决策问题（具体明确）",
      "hint": "简短说明不同选择的取舍影响",
      "allow_multi": false,
      "options": ["选项A：具体方向或标准", "选项B：具体方向或标准", "选项C：具体方向或标准"]
    }}
  ],
  "ready_to_confirm": false
}}"""

        user_payload: Dict[str, Any] = {
            "period_key": period_key,
            "round_num": round_num,
            "user_input": user_input.strip(),
        }
        if current_draft:
            user_payload["previous_draft"] = current_draft
        if answers_list:
            user_payload["user_decision_answers"] = answers_list

        llm_res = await self.llm.chat(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False, indent=2)},
            ],
            role="planning",
            temperature=0.35,
            expect_json=True,
            provider_id=provider_id,
            timeout=90.0,
            max_retries=2,
            allow_fallback=self._allow_model_fallback(),
        )
        parsed = extract_json_payload(llm_res.content)
        raw_draft = parsed.get("draft") if isinstance(parsed.get("draft"), dict) else {}
        raw_krs = raw_draft.get("key_results") or []
        norm_krs: List[Dict[str, Any]] = []
        for idx, kr in enumerate(raw_krs[:6]):
            k_title = str(kr.get("title") or "").strip()
            if not k_title:
                continue
            try:
                t_val = float(kr.get("target_value", 100) or 100)
            except (TypeError, ValueError):
                t_val = 100.0
            try:
                wt = max(1, int(round(float(kr.get("weight", 0) or 0))))
            except (TypeError, ValueError):
                wt = 25
            norm_krs.append(
                {
                    "title": k_title,
                    "tag": self._clean_tag_name(kr.get("tag") or raw_draft.get("tag") or ""),
                    "metric_name": str(kr.get("metric_name") or "达成度").strip(),
                    "criteria": str(kr.get("criteria") or "达到目标值").strip(),
                    "target_value": t_val,
                    "current_value": 0.0,
                    "unit": str(kr.get("unit") or "%").strip() or "%",
                    "weight": wt,
                }
            )
        if not norm_krs:
            norm_krs = [
                {
                    "title": f"完成「{user_input.strip()[:18]}」核心年度里程碑",
                    "metric_name": "核心里程碑完成率",
                    "criteria": "按季度节点完成全部关键交付物",
                    "target_value": 100.0,
                    "current_value": 0.0,
                    "unit": "%",
                    "weight": 100,
                }
            ]
        # Normalize KR weights strictly to 100
        w_sum = sum(k["weight"] for k in norm_krs)
        if w_sum != 100 and w_sum > 0:
            scaled = [max(1, int(round(k["weight"] * 100 / w_sum))) for k in norm_krs]
            diff = 100 - sum(scaled)
            scaled[0] = max(1, scaled[0] + diff)
            for k, sw in zip(norm_krs, scaled):
                k["weight"] = sw

        norm_questions: List[Dict[str, Any]] = []
        for idx, q in enumerate((parsed.get("questions") or [])[:4]):
            q_text = str(q.get("question") or "").strip()
            opts = [str(o).strip() for o in (q.get("options") or []) if str(o).strip()][:5]
            if not q_text:
                continue
            norm_questions.append(
                {
                    "id": str(q.get("id") or f"q{idx + 1}"),
                    "question": q_text,
                    "hint": str(q.get("hint") or "").strip(),
                    "allow_multi": bool(q.get("allow_multi", False)),
                    "options": opts,
                }
            )

        draft_out = {
            "title": str(raw_draft.get("title") or raw_draft.get("objective_title") or user_input.strip()[:24] or f"{period_key} 年度核心目标").strip(),
            "tag": self._clean_tag_name(raw_draft.get("tag") or (norm_krs[0].get("tag") if norm_krs else "")),
            "description": str(raw_draft.get("description") or user_input.strip()).strip(),
            "period_key": period_key,
            "rationale": str(raw_draft.get("rationale") or "").strip(),
            "key_results": norm_krs,
        }
        return {
            "draft": draft_out,
            "questions": norm_questions,
            "round_num": round_num,
            "ready_to_confirm": bool(parsed.get("ready_to_confirm", round_num >= 2)),
            "model_used": llm_res.model_used,
        }

    async def run_monthly_okr_decomposition_job(
        self,
        *,
        month_goal_id: str,
        year_goal_id: str,
        month_period_key: str,
        user_focus: str = "",
        provider_id: Optional[str] = None,
    ) -> None:
        """Async background worker: decompose an Annual OKR into a concrete Monthly OKR draft."""
        from backend.services.notifier import notifier

        try:
            self._set_goal_extraction_state(
                month_goal_id,
                status="running",
                progress=22,
                step=f"正在读取年度 OKR 及当前各月推进情况…",
            )
            with self.db.session() as conn:
                yg_row = conn.execute("SELECT * FROM goals WHERE id = ?", (year_goal_id,)).fetchone()
                if not yg_row:
                    raise ValueError("未找到对应的年度 OKR。")
                yg = dict(yg_row)
                year_krs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC", (year_goal_id,)
                    ).fetchall()
                ]
                sibling_months = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT id, title, period_key, progress FROM goals WHERE parent_id = ? AND level = 'month' AND id != ? ORDER BY period_key ASC",
                        (year_goal_id, month_goal_id),
                    ).fetchall()
                ]
                yk = self._year_key_from_period(month_period_key or yg.get("period_key", ""))
                existing_tags = self._list_year_tag_names_conn(conn, yk)

            self._set_goal_extraction_state(
                month_goal_id,
                status="running",
                progress=50,
                step=f"正在调用 AI 拆解 {month_period_key} 月度 OKR 与定量 KR…",
            )
            tag_rule_m = (
                f"4. 必须从 {yk} 年现有标签池 {existing_tags} 中为每条月度 KR 和 Objective 选择最匹配的 `tag` 回填（严禁自造池外新标签）。"
                if existing_tags
                else "4. 若年度 KR 已有 tag 则沿用其 tag，否则可留空。"
            )
            system_prompt = f"""{self._get_persona()}

你正在将用户的【年度 OKR】拆解为【{month_period_key} 月度 OKR 草案】。
规则：
1. 必须紧扣年度 Objective 和进度滞后/高权重的年度 KR，制定本月切实可完成的月度 Objective 与 2–4 条可量化月度 KR。
2. 所有月度 KR 权重之和必须严格等于 100。
3. 严禁使用 emoji，语言客观精炼。
{tag_rule_m}

请严格输出合法 JSON：
{{
  "objective_title": "{month_period_key} 月度聚焦目标标题（20字以内）",
  "objective_tag": "从现有标签池选择的标签",
  "description": "本月推进范围与承接年度 KR 说明",
  "rationale": "拆解逻辑与权重分配理由（1-2句话）",
  "key_results": [
    {{
      "title": "月度关键结果名称",
      "tag": "从现有标签池选择的标签",
      "metric_name": "衡量指标",
      "criteria": "明确验收标准",
      "target_value": 100,
      "unit": "%",
      "weight": 40
    }}
  ]
}}"""
            user_prompt = json.dumps(
                {
                    "month_period_key": month_period_key,
                    "available_tags": existing_tags,
                    "annual_goal": yg,
                    "annual_key_results": year_krs,
                    "other_monthly_goals": sibling_months,
                    "user_focus": user_focus or "请结合年度 KR 权重与当前缺口给出务实月度里程碑。",
                },
                ensure_ascii=False,
                indent=2,
            )
            llm_res = await self.llm.chat(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                role="planning",
                temperature=0.3,
                expect_json=True,
                provider_id=provider_id,
                timeout=90.0,
                max_retries=2,
                allow_fallback=self._allow_model_fallback(),
            )
            parsed = extract_json_payload(llm_res.content)
            raw_krs = parsed.get("key_results") or []
            norm_krs = []
            for kr in raw_krs[:5]:
                kt = str(kr.get("title") or "").strip()
                if not kt:
                    continue
                try:
                    tv = float(kr.get("target_value", 100) or 100)
                except (TypeError, ValueError):
                    tv = 100.0
                try:
                    wt = max(1, int(round(float(kr.get("weight", 25) or 25))))
                except (TypeError, ValueError):
                    wt = 25
                norm_krs.append(
                    {
                        "title": kt,
                        "tag": self._enforce_tag_pool(kr.get("tag") or parsed.get("objective_tag") or yg.get("tag", ""), existing_tags, allow_empty=True),
                        "metric_name": str(kr.get("metric_name") or "完成度").strip(),
                        "criteria": str(kr.get("criteria") or "达到月度目标").strip(),
                        "target_value": tv,
                        "unit": str(kr.get("unit") or "%").strip() or "%",
                        "weight": wt,
                    }
                )
            if not norm_krs:
                raise ValueError("AI 未返回有效的月度 KR 列表。")
            w_sum = sum(k["weight"] for k in norm_krs)
            if w_sum != 100 and w_sum > 0:
                scaled = [max(1, int(round(k["weight"] * 100 / w_sum))) for k in norm_krs]
                scaled[0] = max(1, scaled[0] + (100 - sum(scaled)))
                for k, sw in zip(norm_krs, scaled):
                    k["weight"] = sw

            now_iso = utc_now_iso()
            obj_title = str(parsed.get("objective_title") or f"{month_period_key} 推进「{yg['title'][:18]}」").strip()
            obj_tag = self._enforce_tag_pool(
                parsed.get("objective_tag") or (norm_krs[0].get("tag") if norm_krs else "") or yg.get("tag", ""),
                existing_tags,
                allow_empty=True,
            )
            obj_desc = str(parsed.get("description") or f"拆解自年度 OKR：{yg['title']}").strip()
            rationale = str(parsed.get("rationale") or "").strip()
            with self.db.session() as conn:
                conn.execute(
                    """
                    UPDATE goals
                    SET title = ?, description = ?, tag = ?, ai_rationale = ?,
                        extraction_status = 'done', extraction_progress = 100,
                        extraction_step = ?, extraction_error = '', extraction_model = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        obj_title,
                        obj_desc,
                        obj_tag,
                        rationale,
                        f"已从年度 OKR 拆解生成 {len(norm_krs)} 条月度 KR，待审阅发布",
                        llm_res.model_used,
                        now_iso,
                        month_goal_id,
                    ),
                )
                conn.execute("DELETE FROM key_results WHERE goal_id = ?", (month_goal_id,))
                for idx, kr in enumerate(norm_krs):
                    conn.execute(
                        """
                        INSERT INTO key_results (id, goal_id, title, metric_name, criteria, tag, target_value, current_value, unit, weight, progress, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)
                        """,
                        (
                            new_id("kr"),
                            month_goal_id,
                            kr["title"],
                            kr["metric_name"],
                            kr["criteria"],
                            kr.get("tag", ""),
                            kr["target_value"],
                            kr["unit"],
                            kr["weight"],
                            idx,
                            now_iso,
                            now_iso,
                        ),
                    )
            try:
                await notifier.notify(
                    title=f"月度 OKR 拆解完成：{obj_title}",
                    body=f"已生成 {len(norm_krs)} 条月度 KR，请前往目标制定页审阅发布。",
                    category="okr",
                )
            except Exception:
                pass
        except Exception as exc:
            err_msg = str(exc) or "月度 OKR 拆解异常"
            self._set_goal_extraction_state(
                month_goal_id,
                status="failed",
                progress=0,
                step="月度 OKR 拆解失败，请查看报错后重试",
                error=err_msg,
            )

