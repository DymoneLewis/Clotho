from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

import httpx

from backend.config import settings
from backend.database import Database, db

NOTION_API_BASE = "https://api.notion.com/v1"
NOTION_VERSION = "2022-06-28"


class NotionSyncError(RuntimeError):
    """Raised when Notion API calls fail."""


def _parse_inline_rich_text(text: str) -> List[Dict[str, Any]]:
    """Convert basic Markdown bold (**text**) into Notion rich_text spans within 1900-char safety."""
    clipped = (text or "")[:1900]
    parts = re.split(r"(\*\*[^*]+\*\*)", clipped)
    spans: List[Dict[str, Any]] = []
    for part in parts:
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            spans.append(
                {
                    "type": "text",
                    "text": {"content": part[2:-2]},
                    "annotations": {"bold": True},
                }
            )
        else:
            spans.append({"type": "text", "text": {"content": part}})
    return spans or [{"type": "text", "text": {"content": ""}}]


def _is_md_table_row(line: str) -> bool:
    s = line.strip()
    return s.startswith("|") and s.endswith("|") and s.count("|") >= 2


def _is_md_table_sep(line: str) -> bool:
    s = line.strip()
    if not _is_md_table_row(s):
        return False
    inner = [c.strip() for c in s.strip("|").split("|")]
    return all(bool(re.match(r"^:?-{2,}:?$", c)) for c in inner if c != "")


def _split_md_table_cells(line: str) -> List[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def _chunk_text_blocks(markdown_text: str) -> List[Dict[str, Any]]:
    """
    Convert Markdown text into Notion blocks including native Notion `table` + `table_row` blocks,
    headings, bulleted lists, and paragraphs (respecting Notion's 100-block / 2000-char limits).
    """
    blocks: List[Dict[str, Any]] = []
    lines = (markdown_text or "").splitlines()
    i = 0
    total = len(lines)

    while i < total and len(blocks) < 90:
        line = lines[i].rstrip()
        if not line.strip():
            i += 1
            continue

        # Detect Markdown table: header row + separator row (|---|---|) + body rows
        if _is_md_table_row(line) and (i + 1 < total) and _is_md_table_sep(lines[i + 1]):
            header_cells = _split_md_table_cells(line)
            i += 2
            raw_rows: List[List[str]] = [header_cells]
            while i < total and _is_md_table_row(lines[i]):
                if not _is_md_table_sep(lines[i]):
                    raw_rows.append(_split_md_table_cells(lines[i]))
                i += 1

            col_width = max(1, max(len(r) for r in raw_rows))
            table_rows: List[Dict[str, Any]] = []
            for row_cells in raw_rows[:50]:
                padded = row_cells[:col_width] + [""] * max(0, col_width - len(row_cells))
                table_rows.append(
                    {
                        "object": "block",
                        "type": "table_row",
                        "table_row": {
                            "cells": [_parse_inline_rich_text(cell) for cell in padded],
                        },
                    }
                )

            blocks.append(
                {
                    "object": "block",
                    "type": "table",
                    "table": {
                        "table_width": col_width,
                        "has_column_header": True,
                        "has_row_header": False,
                        "children": table_rows,
                    },
                }
            )
            continue

        if line.startswith("### "):
            blocks.append(
                {
                    "object": "block",
                    "type": "heading_3",
                    "heading_3": {"rich_text": _parse_inline_rich_text(line[4:])},
                }
            )
        elif line.startswith("## "):
            blocks.append(
                {
                    "object": "block",
                    "type": "heading_2",
                    "heading_2": {"rich_text": _parse_inline_rich_text(line[3:])},
                }
            )
        elif line.startswith("# "):
            blocks.append(
                {
                    "object": "block",
                    "type": "heading_1",
                    "heading_1": {"rich_text": _parse_inline_rich_text(line[2:])},
                }
            )
        elif line.startswith("- ") or line.startswith("* "):
            blocks.append(
                {
                    "object": "block",
                    "type": "bulleted_list_item",
                    "bulleted_list_item": {"rich_text": _parse_inline_rich_text(line[2:])},
                }
            )
        else:
            for idx in range(0, len(line), 1900):
                blocks.append(
                    {
                        "object": "block",
                        "type": "paragraph",
                        "paragraph": {"rich_text": _parse_inline_rich_text(line[idx : idx + 1900])},
                    }
                )
        i += 1

    return blocks


def format_notion_date_property(
    scheduled_date: str,
    start_time: str = "",
    end_time: str = "",
    tz_name: str = "Asia/Shanghai",
) -> Optional[Dict[str, Any]]:
    """
    Build a Notion Date property payload.
    When start_time is present, emit ISO-8601 datetime with timezone offset so Notion Calendar
    displays exact time blocks and native reminders.
    """
    if not scheduled_date:
        return None
    if not start_time:
        return {"start": scheduled_date}

    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")

    try:
        start_dt = datetime.strptime(f"{scheduled_date} {start_time}", "%Y-%m-%d %H:%M").replace(tzinfo=tz)
        date_val: Dict[str, Any] = {"start": start_dt.isoformat()}
        if end_time:
            end_dt = datetime.strptime(f"{scheduled_date} {end_time}", "%Y-%m-%d %H:%M").replace(tzinfo=tz)
            if end_dt > start_dt:
                date_val["end"] = end_dt.isoformat()
        return date_val
    except ValueError:
        return {"start": scheduled_date}


class NotionSyncService:
    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db

    def get_config(self, include_token: bool = False) -> Dict[str, Any]:
        cfg = self.db.get_setting("notion_config", {}) or {}
        plain_token = settings.decrypt_secret(cfg.get("token_enc", ""))
        out = {
            "enabled": bool(cfg.get("enabled", False)),
            "has_token": bool(plain_token),
            "token_masked": settings.mask_secret(plain_token),
            "parent_page_id": cfg.get("parent_page_id", ""),
            "goals_db_id": cfg.get("goals_db_id", ""),
            "tasks_db_id": cfg.get("tasks_db_id", ""),
            "deadlines_db_id": cfg.get("deadlines_db_id", ""),
            "drafts_db_id": cfg.get("drafts_db_id", ""),
            "reviews_db_id": cfg.get("reviews_db_id", ""),
            "auto_sync": bool(cfg.get("auto_sync", True)),
        }
        if include_token:
            out["token"] = plain_token
        return out

    def save_config(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        current = self.db.get_setting("notion_config", {}) or {}
        if "token" in updates and updates["token"] is not None and updates["token"] != "":
            current["token_enc"] = settings.encrypt_secret(updates["token"].strip())
        for field in (
            "enabled",
            "parent_page_id",
            "goals_db_id",
            "tasks_db_id",
            "deadlines_db_id",
            "drafts_db_id",
            "reviews_db_id",
            "auto_sync",
        ):
            if field in updates and updates[field] is not None:
                current[field] = updates[field].strip() if isinstance(updates[field], str) else updates[field]
        self.db.set_setting("notion_config", current)
        return self.get_config(include_token=False)

    @staticmethod
    def _headers(token: str) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        }

    async def _request(
        self, method: str, path: str, token: str, payload: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        url = f"{NOTION_API_BASE}{path}"
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.request(method, url, headers=self._headers(token), json=payload)
        if resp.status_code >= 400:
            raise NotionSyncError(f"Notion API 错误 [{resp.status_code}]: {resp.text[:400]}")
        return resp.json()

    async def test_connection(self, token: Optional[str] = None) -> Dict[str, Any]:
        cfg = self.get_config(include_token=True)
        tok = (token or cfg.get("token", "")).strip()
        if not tok:
            raise NotionSyncError("尚未填写 Notion Integration Token。")
        data = await self._request("GET", "/users/me", tok)
        return {
            "ok": True,
            "bot_name": data.get("name", "Notion Integration"),
            "workspace_name": (data.get("bot") or {}).get("workspace_name", ""),
        }

    async def bootstrap_workspace(self, parent_page_id: Optional[str] = None, token: Optional[str] = None) -> Dict[str, Any]:
        """Auto-create the 4 relational SOP databases under a Notion parent page."""
        cfg = self.get_config(include_token=True)
        tok = (token or cfg.get("token", "")).strip()
        parent_id = (parent_page_id or cfg.get("parent_page_id", "")).strip()
        if not tok or not parent_id:
            raise NotionSyncError("一键初始化需要同时提供 Notion Token 和 Parent Page ID。")

        # 1. Goals DB
        goals_db = await self._request(
            "POST",
            "/databases",
            tok,
            {
                "parent": {"type": "page_id", "page_id": parent_id},
                "title": [{"type": "text", "text": {"content": "SOP Goals（目标库）"}}],
                "properties": {
                    "Name": {"title": {}},
                    "Level": {"select": {"options": [{"name": "year"}, {"name": "month"}, {"name": "week"}]}},
                    "Period": {"rich_text": {}},
                    "Status": {"select": {"options": [{"name": "active"}, {"name": "completed"}, {"name": "paused"}, {"name": "archived"}]}},
                    "Progress": {"number": {"format": "percent"}},
                    "TempoID": {"rich_text": {}},
                },
            },
        )
        goals_db_id = goals_db["id"]

        # 2. Tasks & Schedule DB (Date property feeds Notion Calendar directly!)
        tasks_db = await self._request(
            "POST",
            "/databases",
            tok,
            {
                "parent": {"type": "page_id", "page_id": parent_id},
                "title": [{"type": "text", "text": {"content": "SOP Tasks & Schedule（任务与日程库）"}}],
                "properties": {
                    "Name": {"title": {}},
                    "Description": {"rich_text": {}},
                    "Schedule": {"date": {}},
                    "Priority": {"select": {"options": [{"name": "P0", "color": "red"}, {"name": "P1", "color": "yellow"}, {"name": "P2", "color": "gray"}]}},
                    "Status": {"select": {"options": [{"name": "todo"}, {"name": "in_progress"}, {"name": "interrupted", "color": "orange"}, {"name": "done"}, {"name": "deferred_done", "color": "yellow"}, {"name": "deferred"}, {"name": "cancelled"}]}},
                    "DurationMin": {"number": {"format": "number"}},
                    "Locked": {"checkbox": {}},
                    "DeferReason": {"rich_text": {}},
                    "ProgressNote": {"rich_text": {}},
                    "Goal": {"relation": {"database_id": goals_db_id, "single_property": {}}},
                    "TempoID": {"rich_text": {}},
                },
            },
        )
        tasks_db_id = tasks_db["id"]

        # 3. Plan Drafts DB
        drafts_db = await self._request(
            "POST",
            "/databases",
            tok,
            {
                "parent": {"type": "page_id", "page_id": parent_id},
                "title": [{"type": "text", "text": {"content": "SOP Plan Drafts（计划草案与审阅库）"}}],
                "properties": {
                    "Name": {"title": {}},
                    "Level": {"select": {"options": [{"name": "year"}, {"name": "month"}, {"name": "week"}, {"name": "day"}]}},
                    "Period": {"rich_text": {}},
                    "Version": {"number": {"format": "number"}},
                    "Status": {"select": {"options": [{"name": "draft"}, {"name": "approved"}, {"name": "archived"}]}},
                    "TempoID": {"rich_text": {}},
                },
            },
        )
        drafts_db_id = drafts_db["id"]

        # 4. Reviews DB
        reviews_db = await self._request(
            "POST",
            "/databases",
            tok,
            {
                "parent": {"type": "page_id", "page_id": parent_id},
                "title": [{"type": "text", "text": {"content": "SOP Reviews（周月年复盘库）"}}],
                "properties": {
                    "Name": {"title": {}},
                    "Level": {"select": {"options": [{"name": "week"}, {"name": "month"}, {"name": "year"}]}},
                    "Period": {"rich_text": {}},
                    "CompletionRate": {"number": {"format": "percent"}},
                    "P0Rate": {"number": {"format": "percent"}},
                    "TempoID": {"rich_text": {}},
                },
            },
        )
        reviews_db_id = reviews_db["id"]

        # 5. Year & Month Plan Deadlines (DDL) DB
        deadlines_db_id = await self._create_deadlines_db_raw(tok, parent_id, goals_db_id)

        saved = self.save_config(
            {
                "enabled": True,
                "token": tok,
                "parent_page_id": parent_id,
                "goals_db_id": goals_db_id,
                "tasks_db_id": tasks_db_id,
                "deadlines_db_id": deadlines_db_id,
                "drafts_db_id": drafts_db_id,
                "reviews_db_id": reviews_db_id,
            }
        )
        return {"ok": True, "config": saved}

    async def _create_deadlines_db_raw(self, tok: str, parent_id: str, goals_db_id: str = "") -> str:
        props: Dict[str, Any] = {
            "Name": {"title": {}},
            "Description": {"rich_text": {}},
            "Deadline": {"date": {}},
            "Level": {
                "select": {
                    "options": [
                        {"name": "year", "color": "purple"},
                        {"name": "month", "color": "blue"},
                    ]
                }
            },
            "Priority": {
                "select": {
                    "options": [
                        {"name": "P0", "color": "red"},
                        {"name": "P1", "color": "yellow"},
                        {"name": "P2", "color": "gray"},
                    ]
                }
            },
            "Status": {
                "select": {
                    "options": [
                        {"name": "todo"},
                        {"name": "in_progress"},
                        {"name": "interrupted", "color": "orange"},
                        {"name": "done"},
                        {"name": "deferred_done", "color": "yellow"},
                        {"name": "deferred"},
                        {"name": "cancelled"},
                    ]
                }
            },
            "TempoID": {"rich_text": {}},
        }
        if goals_db_id:
            props["Goal"] = {"relation": {"database_id": goals_db_id, "single_property": {}}}

        deadlines_db = await self._request(
            "POST",
            "/databases",
            tok,
            {
                "parent": {"type": "page_id", "page_id": parent_id},
                "title": [{"type": "text", "text": {"content": "Clotho Deadlines（年月计划 DDL 库）"}}],
                "properties": props,
            },
        )
        return deadlines_db["id"]

    async def create_deadlines_database(
        self, parent_page_id: Optional[str] = None, token: Optional[str] = None
    ) -> Dict[str, Any]:
        """Create the dedicated Year/Month DDL Notion database for an already-initialized workspace."""
        cfg = self.get_config(include_token=True)
        tok = (token or cfg.get("token", "")).strip()
        parent_id = (parent_page_id or cfg.get("parent_page_id", "")).strip()
        if not tok or not parent_id:
            raise NotionSyncError("创建年月计划 DDL 库需要同时提供 Notion Token 和 Parent Page ID。")
        deadlines_db_id = await self._create_deadlines_db_raw(tok, parent_id, cfg.get("goals_db_id", ""))
        saved = self.save_config({"deadlines_db_id": deadlines_db_id})
        return {"ok": True, "deadlines_db_id": deadlines_db_id, "config": saved}

    @staticmethod
    def _is_archived_or_missing_page(exc: Exception) -> bool:
        msg = str(exc).lower()
        return (
            "archived" in msg
            or "in_trash" in msg
            or "object_not_found" in msg
            or "could not find page" in msg
        )

    async def archive_page(self, page_id: str) -> None:
        """Best-effort archive a Notion page (e.g. when a task is deleted locally)."""
        if not page_id:
            return
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"]:
            return
        try:
            await self._request("PATCH", f"/pages/{page_id}", cfg["token"], {"archived": True})
        except Exception:
            pass

    async def sync_goal(self, goal_id: str) -> Optional[str]:
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"] or not cfg["goals_db_id"]:
            return None
        with self.db.session() as conn:
            g = conn.execute("SELECT * FROM goals WHERE id = ?", (goal_id,)).fetchone()
            krs = (
                conn.execute(
                    "SELECT * FROM key_results WHERE goal_id = ? ORDER BY sort_order ASC, created_at ASC",
                    (goal_id,),
                ).fetchall()
                if g
                else []
            )
        if not g:
            return None

        props: Dict[str, Any] = {
            "Name": {"title": [{"text": {"content": g["title"][:200]}}]},
            "Level": {"select": {"name": g["level"]}},
            "Period": {"rich_text": [{"text": {"content": g["period_key"]}}]},
            "Status": {"select": {"name": g["status"]}},
            "Progress": {"number": round((g["progress"] or 0) / 100.0, 2)},
            "TempoID": {"rich_text": [{"text": {"content": g["id"]}}]},
        }

        okr_md_lines: List[str] = []
        if g["description"]:
            okr_md_lines.append(g["description"])
        if krs:
            okr_md_lines.append("## Key Results (OKR 关键结果)")
            for idx, kr in enumerate(krs, 1):
                metric_part = f" | 指标：{kr['metric_name']}" if kr["metric_name"] else ""
                criteria_part = f" | 衡量标准：{kr['criteria']}" if kr["criteria"] else ""
                okr_md_lines.append(
                    f"- **KR{idx} ({kr['weight']}% 权重 · 进度 {kr['progress']}%)**：{kr['title']}{metric_part}{criteria_part}"
                )
        okr_md = "\n".join(okr_md_lines)

        if g["notion_page_id"]:
            try:
                await self._request("PATCH", f"/pages/{g['notion_page_id']}", cfg["token"], {"properties": props})
                return g["notion_page_id"]
            except NotionSyncError as exc:
                if not self._is_archived_or_missing_page(exc):
                    raise

        payload: Dict[str, Any] = {
            "parent": {"database_id": cfg["goals_db_id"]},
            "properties": props,
        }
        if okr_md:
            payload["children"] = _chunk_text_blocks(okr_md)
        created = await self._request("POST", "/pages", cfg["token"], payload)
        page_id = created["id"]
        with self.db.session() as conn:
            conn.execute("UPDATE goals SET notion_page_id = ? WHERE id = ?", (page_id, goal_id))
        return page_id

    async def _ensure_tasks_extra_properties(self, token: str, tasks_db_id: str, include_progress: bool = False) -> None:
        """Auto-add `Description` (and optionally `ProgressNote`) rich_text properties to an existing Notion DB."""
        props: Dict[str, Any] = {"Description": {"rich_text": {}}}
        if include_progress:
            props["ProgressNote"] = {"rich_text": {}}
        await self._request("PATCH", f"/databases/{tasks_db_id}", token, {"properties": props})

    async def sync_task(self, task_id: str) -> Optional[str]:
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"]:
            return None
        tz_name = self.db.get_setting("timezone", "Asia/Shanghai")
        with self.db.session() as conn:
            t = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            goal_notion_id = ""
            if t and t["goal_id"]:
                gr = conn.execute("SELECT notion_page_id FROM goals WHERE id = ?", (t["goal_id"],)).fetchone()
                if gr:
                    goal_notion_id = gr["notion_page_id"] or ""
        if not t:
            return None

        plan_level = (t["plan_level"] if "plan_level" in t.keys() else "day") or "day"

        # Week plans serve ONLY as day-plan reference and are never synced to Notion Calendar
        if plan_level == "week":
            return None

        # Year & Month plan DDLs sync to the dedicated Deadlines database instead of Tasks & Schedule (Calendar)
        if plan_level in ("year", "month"):
            deadlines_db_id = cfg.get("deadlines_db_id", "").strip()
            if not deadlines_db_id and cfg.get("parent_page_id"):
                res = await self.create_deadlines_database(cfg["parent_page_id"], cfg["token"])
                deadlines_db_id = res["deadlines_db_id"]
            if not deadlines_db_id:
                return None

            desc_text = (t["description"] or "").strip()[:2000]
            dl_props: Dict[str, Any] = {
                "Name": {"title": [{"text": {"content": t["title"][:200]}}]},
                "Description": {"rich_text": [{"text": {"content": desc_text}}] if desc_text else []},
                "Level": {"select": {"name": plan_level}},
                "Priority": {"select": {"name": t["priority"]}},
                "Status": {"select": {"name": t["status"]}},
                "TempoID": {"rich_text": [{"text": {"content": t["id"]}}]},
            }
            if t["scheduled_date"]:
                dl_props["Deadline"] = {"date": {"start": t["scheduled_date"]}}
            if goal_notion_id:
                dl_props["Goal"] = {"relation": [{"id": goal_notion_id}]}

            if t["notion_page_id"]:
                try:
                    await self._request("PATCH", f"/pages/{t['notion_page_id']}", cfg["token"], {"properties": dl_props})
                    return t["notion_page_id"]
                except NotionSyncError as exc:
                    if not self._is_archived_or_missing_page(exc):
                        raise

            dl_payload: Dict[str, Any] = {
                "parent": {"database_id": deadlines_db_id},
                "properties": dl_props,
            }
            if desc_text:
                dl_payload["children"] = _chunk_text_blocks(desc_text)
            created = await self._request("POST", "/pages", cfg["token"], dl_payload)
            page_id = created["id"]
            with self.db.session() as conn:
                conn.execute("UPDATE tasks SET notion_page_id = ? WHERE id = ?", (page_id, task_id))
            return page_id

        # Daily schedule tasks sync to Tasks & Schedule DB (Notion Calendar)
        if not cfg["tasks_db_id"]:
            return None

        date_prop = format_notion_date_property(t["scheduled_date"], t["start_time"], t["end_time"], tz_name)
        desc_text = (t["description"] or "").strip()[:2000]
        prog_text = (t["progress_note"] if "progress_note" in t.keys() else "" or "").strip()[:2000]
        props: Dict[str, Any] = {
            "Name": {"title": [{"text": {"content": t["title"][:200]}}]},
            "Description": {"rich_text": [{"text": {"content": desc_text}}] if desc_text else []},
            "Priority": {"select": {"name": t["priority"]}},
            "Status": {"select": {"name": t["status"]}},
            "DurationMin": {"number": int(t["duration_minutes"] or 30)},
            "Locked": {"checkbox": bool(t["is_locked"])},
            "DeferReason": {"rich_text": [{"text": {"content": (t["defer_reason"] or "")[:500]}}]},
            "TempoID": {"rich_text": [{"text": {"content": t["id"]}}]},
        }
        if prog_text:
            props["ProgressNote"] = {"rich_text": [{"text": {"content": prog_text}}]}
        if date_prop:
            props["Schedule"] = {"date": date_prop}
        if goal_notion_id:
            props["Goal"] = {"relation": [{"id": goal_notion_id}]}

        existing_page_id = t["notion_page_id"]

        async def _write_page() -> str:
            nonlocal existing_page_id
            if existing_page_id:
                try:
                    await self._request("PATCH", f"/pages/{existing_page_id}", cfg["token"], {"properties": props})
                    return existing_page_id
                except NotionSyncError as exc:
                    if not self._is_archived_or_missing_page(exc):
                        raise
                    # Old page was archived/deleted in Notion -> recreate cleanly in current DB
                    existing_page_id = ""

            payload: Dict[str, Any] = {
                "parent": {"database_id": cfg["tasks_db_id"]},
                "properties": props,
            }
            if desc_text:
                payload["children"] = _chunk_text_blocks(desc_text)
            created = await self._request("POST", "/pages", cfg["token"], payload)
            page_id = created["id"]
            with self.db.session() as conn:
                conn.execute("UPDATE tasks SET notion_page_id = ? WHERE id = ?", (page_id, task_id))
            return page_id

        try:
            return await _write_page()
        except NotionSyncError as exc:
            # Auto-migrate existing Notion Tasks databases missing `Description` or `ProgressNote`
            err_s = str(exc)
            if "[400]" in err_s and ("Description" in err_s or "ProgressNote" in err_s):
                await self._ensure_tasks_extra_properties(
                    cfg["token"], cfg["tasks_db_id"], include_progress=("ProgressNote" in props)
                )
                return await _write_page()
            raise

    async def sync_draft(self, draft_id: str) -> Optional[str]:
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"] or not cfg["drafts_db_id"]:
            return None
        with self.db.session() as conn:
            d = conn.execute("SELECT * FROM plan_drafts WHERE id = ?", (draft_id,)).fetchone()
            v = conn.execute(
                "SELECT * FROM draft_versions WHERE draft_id = ? ORDER BY version DESC LIMIT 1", (draft_id,)
            ).fetchone()
            comments = conn.execute(
                "SELECT version, content, created_at FROM draft_comments WHERE draft_id = ? ORDER BY created_at ASC",
                (draft_id,),
            ).fetchall()
        if not d or not v:
            return None

        props = {
            "Name": {"title": [{"text": {"content": d["title"][:200]}}]},
            "Level": {"select": {"name": d["level"]}},
            "Period": {"rich_text": [{"text": {"content": d["period_key"]}}]},
            "Version": {"number": int(d["current_version"])},
            "Status": {"select": {"name": d["status"]}},
            "TempoID": {"rich_text": [{"text": {"content": d["id"]}}]},
        }

        body_md = f"# {d['title']} (v{v['version']})\n\n"
        if v["diff_notes"]:
            body_md += f"## 版本变更说明\n{v['diff_notes']}\n\n"
        body_md += v["markdown_content"]
        if comments:
            body_md += "\n\n## 用户审阅评论记录\n"
            for c in comments:
                body_md += f"- [v{c['version']}] {c['content']}\n"

        if d["notion_page_id"]:
            try:
                await self._request("PATCH", f"/pages/{d['notion_page_id']}", cfg["token"], {"properties": props})
                blocks = _chunk_text_blocks(f"## v{v['version']} 更新\n{v['diff_notes']}\n\n{v['markdown_content']}")
                if blocks:
                    await self._request("PATCH", f"/blocks/{d['notion_page_id']}/children", cfg["token"], {"children": blocks[:40]})
                return d["notion_page_id"]
            except NotionSyncError as exc:
                if not self._is_archived_or_missing_page(exc):
                    raise

        created = await self._request(
            "POST",
            "/pages",
            cfg["token"],
            {
                "parent": {"database_id": cfg["drafts_db_id"]},
                "properties": props,
                "children": _chunk_text_blocks(body_md),
            },
        )
        page_id = created["id"]
        with self.db.session() as conn:
            conn.execute("UPDATE plan_drafts SET notion_page_id = ? WHERE id = ?", (page_id, draft_id))
        return page_id

    async def sync_review(self, review_id: str) -> Optional[str]:
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"] or not cfg["reviews_db_id"]:
            return None
        with self.db.session() as conn:
            r = conn.execute("SELECT * FROM reviews WHERE id = ?", (review_id,)).fetchone()
        if not r:
            return None

        props = {
            "Name": {"title": [{"text": {"content": r["title"][:200]}}]},
            "Level": {"select": {"name": r["level"]}},
            "Period": {"rich_text": [{"text": {"content": r["period_key"]}}]},
            "CompletionRate": {"number": round((r["completion_rate"] or 0.0) / 100.0, 3)},
            "P0Rate": {"number": round((r["p0_rate"] or 0.0) / 100.0, 3)},
            "TempoID": {"rich_text": [{"text": {"content": r["id"]}}]},
        }

        if r["notion_page_id"]:
            try:
                await self._request("PATCH", f"/pages/{r['notion_page_id']}", cfg["token"], {"properties": props})
                return r["notion_page_id"]
            except NotionSyncError as exc:
                if not self._is_archived_or_missing_page(exc):
                    raise

        created = await self._request(
            "POST",
            "/pages",
            cfg["token"],
            {
                "parent": {"database_id": cfg["reviews_db_id"]},
                "properties": props,
                "children": _chunk_text_blocks(r["markdown_content"]),
            },
        )
        page_id = created["id"]
        with self.db.session() as conn:
            conn.execute("UPDATE reviews SET notion_page_id = ? WHERE id = ?", (page_id, review_id))
        return page_id

    async def sync_all(self) -> Dict[str, Any]:
        cfg = self.get_config(include_token=True)
        if not cfg["enabled"] or not cfg["token"]:
            raise NotionSyncError("Notion 同步尚未启用或未配置 Token。")

        counts = {"goals": 0, "tasks": 0, "drafts": 0, "reviews": 0, "errors": []}
        with self.db.session() as conn:
            goal_ids = [r["id"] for r in conn.execute("SELECT id FROM goals").fetchall()]
            task_ids = [r["id"] for r in conn.execute("SELECT id FROM tasks").fetchall()]
            draft_ids = [r["id"] for r in conn.execute("SELECT id FROM plan_drafts").fetchall()]
            review_ids = [r["id"] for r in conn.execute("SELECT id FROM reviews").fetchall()]

        for gid in goal_ids:
            try:
                if await self.sync_goal(gid):
                    counts["goals"] += 1
            except Exception as exc:
                counts["errors"].append(f"goal {gid}: {exc}")

        for tid in task_ids:
            try:
                if await self.sync_task(tid):
                    counts["tasks"] += 1
            except Exception as exc:
                counts["errors"].append(f"task {tid}: {exc}")

        for did in draft_ids:
            try:
                if await self.sync_draft(did):
                    counts["drafts"] += 1
            except Exception as exc:
                counts["errors"].append(f"draft {did}: {exc}")

        for rid in review_ids:
            try:
                if await self.sync_review(rid):
                    counts["reviews"] += 1
            except Exception as exc:
                counts["errors"].append(f"review {rid}: {exc}")

        return counts


notion_sync = NotionSyncService()
