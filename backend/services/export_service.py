from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from backend.database import Database, db, utc_now_iso

LEVEL_CN = {"year": "年度", "month": "月度", "week": "周度", "day": "每日"}
STATUS_CN = {
    "todo": "未开始",
    "in_progress": "进行中",
    "interrupted": "被打断",
    "done": "已完成",
    "deferred_done": "延期完成",
    "deferred": "已延期",
    "cancelled": "已取消",
}


def safe_filename(text: str, max_len: int = 48) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n]+', "-", str(text or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-")
    return (cleaned[:max_len] or "untitled").strip()


def _yaml_escape(val: Any) -> str:
    s = str(val if val is not None else "").replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
    return f'"{s}"'


class ExportService:
    """Exports user data into Notion-ready (CSV+Markdown) and Obsidian-ready (YAML+Wikilinks) ZIP packages."""

    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db

    def collect_user_snapshot(self) -> Dict[str, Any]:
        with self.db.session() as conn:
            goals = [dict(r) for r in conn.execute("SELECT * FROM goals ORDER BY period_key DESC, created_at DESC").fetchall()]
            krs = [dict(r) for r in conn.execute("SELECT * FROM key_results ORDER BY created_at ASC").fetchall()]
            tasks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM tasks ORDER BY scheduled_date DESC, start_time ASC, created_at ASC"
                ).fetchall()
            ]
            drafts = [dict(r) for r in conn.execute("SELECT * FROM plan_drafts ORDER BY updated_at DESC").fetchall()]
            versions = [dict(r) for r in conn.execute("SELECT * FROM draft_versions ORDER BY version DESC").fetchall()]
            reviews = [dict(r) for r in conn.execute("SELECT * FROM reviews ORDER BY created_at DESC").fetchall()]

        kr_by_goal: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for kr in krs:
            kr_by_goal[kr["goal_id"]].append(kr)
        for g in goals:
            g["key_results"] = kr_by_goal.get(g["id"], [])

        latest_ver_by_draft: Dict[str, Dict[str, Any]] = {}
        for v in versions:
            did = v["draft_id"]
            if did not in latest_ver_by_draft:
                latest_ver_by_draft[did] = v
        for d in drafts:
            lv = latest_ver_by_draft.get(d["id"])
            d["markdown_content"] = lv["markdown_content"] if lv else ""
            d["model_used"] = lv["model_used"] if lv else ""

        return {
            "exported_at": utc_now_iso(),
            "goals": goals,
            "tasks": tasks,
            "drafts": drafts,
            "reviews": reviews,
        }

    def build_obsidian_files(
        self,
        snapshot: Dict[str, Any],
        *,
        include_tasks: bool = True,
        include_goals: bool = True,
        include_drafts: bool = True,
        include_reviews: bool = True,
    ) -> Dict[str, str]:
        """Return mapping of relative_path -> markdown_content ready for an Obsidian Vault."""
        files: Dict[str, str] = {}
        goals = snapshot["goals"] if include_goals else []
        tasks = snapshot["tasks"] if include_tasks else []
        drafts = snapshot["drafts"] if include_drafts else []
        reviews = snapshot["reviews"] if include_reviews else []

        goal_note_names: Dict[str, str] = {}
        goal_links: List[str] = []
        for g in goals:
            note_stem = f"{safe_filename(g.get('period_key') or 'OKR')}-{safe_filename(g['title'])}"
            goal_note_names[g["id"]] = note_stem
            goal_links.append(f"- [[01-Goals/{note_stem}|{g['title']}]] ({LEVEL_CN.get(g['level'], g['level'])} · {g.get('progress', 0)}%)")

            kr_lines = []
            for idx, kr in enumerate(g.get("key_results") or [], 1):
                done_mark = "x" if int(kr.get("progress") or 0) >= 100 else " "
                metric = f" ({kr.get('current_value', 0)}/{kr.get('target_value', 100)}{kr.get('unit', '%')})" if kr.get("unit") else ""
                kr_lines.append(
                    f"- [{done_mark}] **KR{idx}**: {kr['title']} — 进度 `{kr.get('progress', 0)}%`{metric} · 权重 `{kr.get('weight', 0)}%`"
                )
                if kr.get("criteria"):
                    kr_lines.append(f"  - 验收标准：{kr['criteria']}")

            md = "\n".join(
                [
                    "---",
                    f"id: {_yaml_escape(g['id'])}",
                    "type: clotho-okr",
                    f"level: {_yaml_escape(g['level'])}",
                    f"period: {_yaml_escape(g.get('period_key', ''))}",
                    f"status: {_yaml_escape(g.get('status', 'active'))}",
                    f"progress: {int(g.get('progress') or 0)}",
                    f"tags: [clotho, okr, {g.get('level', 'month')}]",
                    "---",
                    "",
                    f"# {g['title']}",
                    "",
                    f"> 维度：{LEVEL_CN.get(g['level'], g['level'])} · 周期：`{g.get('period_key', '')}` · 当前进度：**{g.get('progress', 0)}%**",
                    "",
                    (g.get("description") or "").strip(),
                    "",
                    "## 关键结果 (Key Results)",
                    "",
                    *(kr_lines or ["- 暂无关键结果"]),
                    "",
                ]
            )
            files[f"01-Goals/{note_stem}.md"] = md

        # Daily notes grouped by scheduled_date
        tasks_by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for t in tasks:
            dk = (t.get("scheduled_date") or "").strip() or "Unscheduled"
            tasks_by_date[dk].append(t)

        daily_links: List[str] = []
        for dk in sorted(tasks_by_date.keys(), reverse=True):
            day_list = tasks_by_date[dk]
            done_n = sum(1 for x in day_list if x.get("status") in ("done", "deferred_done"))
            daily_links.append(f"- [[02-Daily/{dk}|{dk}]]（完成 {done_n}/{len(day_list)}）")

            lines = [
                "---",
                "type: clotho-daily",
                f"date: {_yaml_escape(dk)}",
                f"total_tasks: {len(day_list)}",
                f"done_tasks: {done_n}",
                "tags: [clotho, daily]",
                "---",
                "",
                f"# {dk} 日程记录",
                "",
            ]
            for t in day_list:
                st = t.get("status") or "todo"
                mark = "x" if st in ("done", "deferred_done") else ("-" if st == "cancelled" else " ")
                time_part = f"`{t['start_time']}–{t['end_time']}` " if t.get("start_time") else ""
                goal_link = (
                    f" [[01-Goals/{goal_note_names[t['goal_id']]}]]"
                    if t.get("goal_id") and t["goal_id"] in goal_note_names
                    else ""
                )
                prio_tag = f"#{t.get('priority', 'P1')}"
                status_note = f"（{STATUS_CN.get(st, st)}）" if st not in ("todo", "done") else ""
                lines.append(f"- [{mark}] {time_part}**{t['title']}** {prio_tag}{status_note}{goal_link}")
                if (t.get("description") or "").strip():
                    lines.append(f"  - 说明：{t['description'].strip()}")
                if (t.get("progress_note") or "").strip():
                    lines.append(f"  - 进展：{t['progress_note'].strip()}")
                if (t.get("completed_at") or "").strip():
                    lines.append(f"  - 实际完成：`{t['completed_at']}`")
                if (t.get("defer_reason") or "").strip():
                    lines.append(f"  - 延期/变更原因：{t['defer_reason'].strip()}")
            lines.append("")
            files[f"02-Daily/{dk}.md"] = "\n".join(lines)

        draft_links: List[str] = []
        for d in drafts:
            stem = f"{safe_filename(d.get('period_key') or d['level'])}-{safe_filename(d['title'])}"
            draft_links.append(f"- [[03-Drafts/{stem}|{d['title']}]] ({LEVEL_CN.get(d['level'], d['level'])} · v{d.get('current_version', 1)})")
            md = "\n".join(
                [
                    "---",
                    f"id: {_yaml_escape(d['id'])}",
                    "type: clotho-draft",
                    f"level: {_yaml_escape(d['level'])}",
                    f"period: {_yaml_escape(d.get('period_key', ''))}",
                    f"status: {_yaml_escape(d.get('status', 'draft'))}",
                    f"version: {int(d.get('current_version') or 1)}",
                    "tags: [clotho, plan-draft]",
                    "---",
                    "",
                    f"# {d['title']}",
                    "",
                    (d.get("markdown_content") or d.get("summary") or "暂无正文").strip(),
                    "",
                ]
            )
            files[f"03-Drafts/{stem}.md"] = md

        review_links: List[str] = []
        for rv in reviews:
            stem = f"{safe_filename(rv.get('period_key') or rv['level'])}-{safe_filename(rv['title'])}"
            review_links.append(
                f"- [[04-Reviews/{stem}|{rv['title']}]]（完成率 {rv.get('completion_rate', 0)}% · P0 {rv.get('p0_rate', 0)}%）"
            )
            md = "\n".join(
                [
                    "---",
                    f"id: {_yaml_escape(rv['id'])}",
                    "type: clotho-review",
                    f"level: {_yaml_escape(rv['level'])}",
                    f"period: {_yaml_escape(rv.get('period_key', ''))}",
                    f"completion_rate: {rv.get('completion_rate', 0)}",
                    f"p0_rate: {rv.get('p0_rate', 0)}",
                    "tags: [clotho, review]",
                    "---",
                    "",
                    f"# {rv['title']}",
                    "",
                    (rv.get("markdown_content") or "").strip(),
                    "",
                ]
            )
            files[f"04-Reviews/{stem}.md"] = md

        moc = "\n".join(
            [
                "---",
                "type: clotho-moc",
                f"exported_at: {_yaml_escape(snapshot['exported_at'])}",
                "tags: [clotho, moc]",
                "---",
                "",
                "# Clotho 工作区索引 (Obsidian MOC)",
                "",
                f"> 导出时间：`{snapshot['exported_at']}` · 目标 {len(goals)} 项 · 日程 {len(tasks)} 项 · 草案 {len(drafts)} 份 · 复盘 {len(reviews)} 份",
                "",
                "## 🎯 OKR 目标",
                *(goal_links or ["- 暂无"]),
                "",
                "## 📅 每日日程",
                *(daily_links[:60] or ["- 暂无"]),
                "",
                "## 📝 计划草案",
                *(draft_links or ["- 暂无"]),
                "",
                "## 📋 周期复盘",
                *(review_links or ["- 暂无"]),
                "",
            ]
        )
        files["00-Dashboard/Clotho-MOC.md"] = moc
        files["README_Import_Obsidian.md"] = (
            "# 导入到 Obsidian 指南\n\n"
            "1. 解压本 ZIP 文件；\n"
            "2. 将解压后的整个文件夹直接复制/拖入你的 Obsidian Vault 目录（例如 `MyVault/Clotho/`）；\n"
            "3. 在 Obsidian 中打开 `00-Dashboard/Clotho-MOC.md` 即可通过双向链接 `[[...]]` 浏览全部 OKR、每日日程、计划草案与复盘报告。\n"
        )
        return files

    def build_notion_files(
        self,
        snapshot: Dict[str, Any],
        *,
        include_tasks: bool = True,
        include_goals: bool = True,
        include_drafts: bool = True,
        include_reviews: bool = True,
    ) -> Dict[str, bytes]:
        """Return mapping of relative_path -> bytes ready for Notion `Import -> Markdown & CSV`."""
        files: Dict[str, bytes] = {}
        goals = snapshot["goals"] if include_goals else []
        tasks = snapshot["tasks"] if include_tasks else []
        drafts = snapshot["drafts"] if include_drafts else []
        reviews = snapshot["reviews"] if include_reviews else []
        goal_title_map = {g["id"]: g["title"] for g in snapshot["goals"]}

        if include_tasks:
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(
                [
                    "Name",
                    "Status",
                    "Priority",
                    "PlanLevel",
                    "Date",
                    "StartTime",
                    "EndTime",
                    "DurationMin",
                    "Goal",
                    "Description",
                    "ProgressNote",
                    "DeferReason",
                    "CompletedAt",
                ]
            )
            for t in tasks:
                writer.writerow(
                    [
                        t.get("title", ""),
                        STATUS_CN.get(t.get("status", "todo"), t.get("status", "todo")),
                        t.get("priority", "P1"),
                        LEVEL_CN.get(t.get("plan_level", "day"), t.get("plan_level", "day")),
                        t.get("scheduled_date", ""),
                        t.get("start_time", ""),
                        t.get("end_time", ""),
                        t.get("duration_minutes", 30),
                        goal_title_map.get(t.get("goal_id") or "", ""),
                        t.get("description", ""),
                        t.get("progress_note", ""),
                        t.get("defer_reason", ""),
                        t.get("completed_at", ""),
                    ]
                )
            # UTF-8 with BOM ensures Notion & Excel display Chinese flawlessly
            files["Tasks.csv"] = buf.getvalue().encode("utf-8-sig")

        if include_goals:
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["Name", "Level", "Period", "Status", "Progress(%)", "Description", "KeyResults"])
            for g in goals:
                kr_summary = "; ".join(
                    f"{kr['title']} ({kr.get('progress', 0)}%, 权重{kr.get('weight', 0)}%)"
                    for kr in (g.get("key_results") or [])
                )
                writer.writerow(
                    [
                        g.get("title", ""),
                        LEVEL_CN.get(g.get("level", "month"), g.get("level", "")),
                        g.get("period_key", ""),
                        g.get("status", "active"),
                        g.get("progress", 0),
                        g.get("description", ""),
                        kr_summary,
                    ]
                )
            files["Goals_OKR.csv"] = buf.getvalue().encode("utf-8-sig")

        if include_drafts:
            for d in drafts:
                stem = f"{safe_filename(d.get('period_key') or d['level'])}_{safe_filename(d['title'])}"
                content = f"# {d['title']}\n\n> 维度：{LEVEL_CN.get(d['level'], d['level'])} · 周期：{d.get('period_key', '')} · 版本：v{d.get('current_version', 1)}\n\n{d.get('markdown_content') or d.get('summary') or ''}\n"
                files[f"Drafts/{stem}.md"] = content.encode("utf-8")

        if include_reviews:
            for rv in reviews:
                stem = f"{safe_filename(rv.get('period_key') or rv['level'])}_{safe_filename(rv['title'])}"
                content = f"# {rv['title']}\n\n> 周期：{rv.get('period_key', '')} · 完成率：{rv.get('completion_rate', 0)}% · P0 达成率：{rv.get('p0_rate', 0)}%\n\n{rv.get('markdown_content') or ''}\n"
                files[f"Reviews/{stem}.md"] = content.encode("utf-8")

        files["README_Import_Notion.md"] = (
            "# 导入到 Notion 指南\n\n"
            "1. 在 Notion 左侧栏点击 **Settings → Import → Markdown & CSV**；\n"
            "2. 直接选择本 ZIP 文件上传，Notion 会自动将 `Tasks.csv` 与 `Goals_OKR.csv` 转为原生数据库，并将 `Drafts/` 与 `Reviews/` 中的 Markdown 文档转为页面。\n"
        ).encode("utf-8")
        return files

    def build_export_zip(
        self,
        *,
        export_format: str = "bundle",
        include_tasks: bool = True,
        include_goals: bool = True,
        include_drafts: bool = True,
        include_reviews: bool = True,
    ) -> Tuple[str, bytes]:
        fmt = (export_format or "bundle").lower().strip()
        if fmt not in ("notion", "obsidian", "bundle"):
            raise ValueError("export_format 必须为 notion / obsidian / bundle。")

        snapshot = self.collect_user_snapshot()
        stamp = datetime.now().strftime("%Y%m%d_%H%M")
        mem = io.BytesIO()
        with zipfile.ZipFile(mem, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            if fmt in ("obsidian", "bundle"):
                prefix = "Obsidian-Vault/" if fmt == "bundle" else ""
                obs_files = self.build_obsidian_files(
                    snapshot,
                    include_tasks=include_tasks,
                    include_goals=include_goals,
                    include_drafts=include_drafts,
                    include_reviews=include_reviews,
                )
                for rel, text in obs_files.items():
                    zf.writestr(f"{prefix}{rel}", text.encode("utf-8"))

            if fmt in ("notion", "bundle"):
                prefix = "Notion-Import/" if fmt == "bundle" else ""
                notion_files = self.build_notion_files(
                    snapshot,
                    include_tasks=include_tasks,
                    include_goals=include_goals,
                    include_drafts=include_drafts,
                    include_reviews=include_reviews,
                )
                for rel, raw in notion_files.items():
                    zf.writestr(f"{prefix}{rel}", raw)

            if fmt == "bundle":
                zf.writestr(
                    "clotho-raw-export.json",
                    json.dumps(snapshot, ensure_ascii=False, indent=2).encode("utf-8"),
                )

        filename = f"clotho-export-{fmt}-{stamp}.zip"
        return filename, mem.getvalue()


export_service = ExportService()
