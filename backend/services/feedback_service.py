from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx

from backend.config import settings
from backend.database import db, new_id, utc_now_iso
from backend.services.runtime_logger import runtime_log_manager

logger = runtime_log_manager.get_logger("clotho.feedback")

GITHUB_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
GITHUB_API_BASE = "https://api.github.com"
CONFIG_SETTING_KEY = "github_feedback_config"

CATEGORY_META: Dict[str, Dict[str, str]] = {
    "bug": {"label": "Bug 反馈", "gh_label": "bug", "prefix": "[Bug]"},
    "feature": {"label": "功能建议", "gh_label": "enhancement", "prefix": "[建议]"},
    "ux": {"label": "体验优化", "gh_label": "ux", "prefix": "[体验]"},
    "question": {"label": "使用疑问", "gh_label": "question", "prefix": "[疑问]"},
}


def validate_github_repo(repo: str) -> str:
    clean = (repo or "").strip()
    if clean.startswith("https://github.com/"):
        clean = clean[len("https://github.com/") :].strip("/")
    elif clean.startswith("http://github.com/"):
        clean = clean[len("http://github.com/") :].strip("/")
    if clean.endswith(".git"):
        clean = clean[:-4]
    if not clean or not GITHUB_REPO_RE.match(clean):
        raise ValueError("GitHub 仓库格式不正确，应为 owner/repo（例如 DymoneLewis/Clotho）。")
    return clean


def _load_raw_config() -> Dict[str, Any]:
    try:
        with db.auth_session() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (CONFIG_SETTING_KEY,)).fetchone()
            if row and row["value"]:
                data = json.loads(row["value"])
                if isinstance(data, dict):
                    return data
    except Exception:
        pass
    return {}


def get_github_feedback_config(include_secret: bool = False) -> Dict[str, Any]:
    raw = _load_raw_config()
    repo = (raw.get("repo") or settings.github_feedback_repo or "DymoneLewis/Clotho").strip()
    if not GITHUB_REPO_RE.match(repo):
        repo = "DymoneLewis/Clotho"

    token_enc = str(raw.get("token_enc") or "")
    db_token = settings.decrypt_secret(token_enc) if token_enc else ""
    env_token = (settings.github_feedback_token or "").strip()

    effective_token = db_token or env_token
    token_source = "db" if db_token else ("env" if env_token else "none")
    enabled = bool(raw.get("enabled", True))
    default_labels = raw.get("default_labels")
    if not isinstance(default_labels, list):
        default_labels = ["clotho-feedback"]
    clean_labels = [str(x).strip() for x in default_labels if str(x).strip()][:6]

    out: Dict[str, Any] = {
        "enabled": enabled,
        "repo": repo,
        "repo_url": f"https://github.com/{repo}",
        "issues_url": f"https://github.com/{repo}/issues",
        "configured": bool(enabled and effective_token and GITHUB_REPO_RE.match(repo)),
        "has_token": bool(effective_token),
        "token_source": token_source,
        "token_masked": settings.mask_secret(effective_token) if effective_token else "",
        "default_labels": clean_labels,
    }
    if include_secret:
        out["token"] = effective_token
    return out


def save_github_feedback_config(
    *,
    repo: Optional[str] = None,
    token: Optional[str] = None,
    clear_token: bool = False,
    enabled: Optional[bool] = None,
    default_labels: Optional[List[str]] = None,
) -> Dict[str, Any]:
    raw = _load_raw_config()
    if repo is not None:
        raw["repo"] = validate_github_repo(repo)
    elif not raw.get("repo"):
        raw["repo"] = settings.github_feedback_repo or "DymoneLewis/Clotho"

    if clear_token:
        raw["token_enc"] = ""
    elif token is not None and token.strip():
        raw["token_enc"] = settings.encrypt_secret(token.strip())

    if enabled is not None:
        raw["enabled"] = bool(enabled)
    elif "enabled" not in raw:
        raw["enabled"] = True

    if default_labels is not None:
        raw["default_labels"] = [str(x).strip() for x in default_labels if str(x).strip()][:6]
    elif "default_labels" not in raw:
        raw["default_labels"] = ["clotho-feedback"]

    now = utc_now_iso()
    with db.auth_session() as conn:
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (CONFIG_SETTING_KEY, json.dumps(raw, ensure_ascii=False), now),
        )
    return get_github_feedback_config(include_secret=False)


def _github_headers(token: str) -> Dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Clotho-Feedback/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def build_issue_title_and_body(item: Dict[str, Any]) -> Tuple[str, str, List[str]]:
    cat = str(item.get("category") or "bug")
    meta = CATEGORY_META.get(cat, CATEGORY_META["bug"])
    raw_title = str(item.get("title") or "").strip()
    issue_title = raw_title if raw_title.startswith("[") else f"{meta['prefix']} {raw_title}"

    module_name = str(item.get("module_name") or "").strip() or "未指定"
    display_name = str(item.get("display_name") or item.get("username") or "Clotho 用户").strip()
    username = str(item.get("username") or "").strip()
    reporter = f"{display_name} (`{username}`)" if username and username != display_name else display_name
    contact = str(item.get("contact") or "").strip()
    description = str(item.get("description") or "").strip()

    client_meta = item.get("client_meta")
    if isinstance(client_meta, str):
        try:
            client_meta = json.loads(client_meta)
        except Exception:
            client_meta = {}
    if not isinstance(client_meta, dict):
        client_meta = {}

    lines = [
        "### 反馈详情",
        "",
        description or "（未填写详细描述）",
        "",
        "---",
        "### 上下文信息",
        "",
        "| 字段 | 内容 |",
        "| --- | --- |",
        f"| 反馈类型 | {meta['label']} |",
        f"| 涉及模块 | {module_name} |",
        f"| 提交用户 | {reporter} |",
    ]
    if contact:
        lines.append(f"| 联系方式 | {contact} |")
    if client_meta:
        env_parts = []
        for k, label in (
            ("interaction_mode", "交互模式"),
            ("theme", "主题"),
            ("bg_effect", "动态背景"),
            ("viewport", "视口"),
            ("platform", "平台"),
            ("language", "语言"),
        ):
            val = str(client_meta.get(k) or "").strip()
            if val:
                env_parts.append(f"{label}: `{val}`")
        if env_parts:
            lines.append(f"| 客户端环境 | {' · '.join(env_parts)} |")

    lines.extend(["", f"_由 Clotho 应用内意见反馈自动创建（ID: `{item.get('id', '')}`）_"])
    labels = [meta["gh_label"]]
    return issue_title, "\n".join(lines), labels


def build_manual_github_issue_url(item: Dict[str, Any], repo: str) -> str:
    issue_title, issue_body, labels = build_issue_title_and_body(item)
    params = f"title={quote(issue_title)}&body={quote(issue_body[:3500])}"
    if labels:
        params += f"&labels={quote(','.join(labels))}"
    return f"https://github.com/{repo}/issues/new?{params}"


async def test_github_connection(repo: Optional[str] = None, token: Optional[str] = None) -> Dict[str, Any]:
    cfg = get_github_feedback_config(include_secret=True)
    target_repo = validate_github_repo(repo) if repo else cfg["repo"]
    target_token = (token or "").strip() or cfg.get("token") or ""
    if not target_token:
        return {"ok": False, "detail": "尚未配置 GitHub Personal Access Token。", "repo": target_repo}

    url = f"{GITHUB_API_BASE}/repos/{target_repo}"
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get(url, headers=_github_headers(target_token))
        if resp.status_code == 200:
            data = resp.json()
            has_issues = bool(data.get("has_issues", True))
            if not has_issues:
                return {"ok": False, "detail": f"仓库 {target_repo} 未开启 Issues 功能，请先在 GitHub 仓库设置中启用 Issues。", "repo": target_repo}
            perms = data.get("permissions") or {}
            # Fine-grained PATs scoped to "Public Repositories (read-only)" return push=false/triage=false
            note = ""
            if isinstance(perms, dict) and not perms.get("push") and not perms.get("admin") and not perms.get("triage"):
                note = "（提醒：若使用 Fine-grained Token，请确保已选择 Only select repositories 勾选该仓库，且 Repository permissions → Issues 设为 Read and write，否则提交会报 403。）"
            return {
                "ok": True,
                "repo": data.get("full_name") or target_repo,
                "private": bool(data.get("private", False)),
                "open_issues_count": int(data.get("open_issues_count") or 0),
                "detail": f"已连通仓库 {data.get('full_name') or target_repo}。{note}",
            }
        if resp.status_code in (401, 403):
            return {"ok": False, "detail": f"GitHub Token 鉴权失败（HTTP {resp.status_code}），请确认 Token 未过期且具备该仓库 Issues: Read and write 权限。", "repo": target_repo}
        if resp.status_code == 404:
            return {"ok": False, "detail": f"未找到仓库 {target_repo}（HTTP 404），请检查仓库名或 Token 权限。", "repo": target_repo}
        return {"ok": False, "detail": f"GitHub 返回 HTTP {resp.status_code}：{resp.text[:160]}", "repo": target_repo}
    except Exception as exc:
        return {"ok": False, "detail": f"连接 GitHub 失败：{exc}", "repo": target_repo}


async def _push_item_to_github(item: Dict[str, Any], cfg: Dict[str, Any]) -> Dict[str, Any]:
    repo = cfg["repo"]
    token = cfg.get("token") or ""
    if not cfg.get("enabled") or not token:
        return {"ok": False, "sync_status": "pending_config", "error": "管理员尚未配置 GitHub Token，反馈已暂存在本地。"}

    issue_title, issue_body, cat_labels = build_issue_title_and_body(item)
    merged_labels: List[str] = []
    for lb in (cfg.get("default_labels") or []) + cat_labels:
        if lb and lb not in merged_labels:
            merged_labels.append(lb)

    url = f"{GITHUB_API_BASE}/repos/{repo}/issues"
    payload: Dict[str, Any] = {"title": issue_title, "body": issue_body}
    if merged_labels:
        payload["labels"] = merged_labels

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(url, headers=_github_headers(token), json=payload)
            # Some fine-grained PATs can create issues but fail with 422 if a label cannot be created/assigned
            if resp.status_code == 422 and "labels" in payload:
                payload_no_labels = {"title": issue_title, "body": issue_body}
                resp = await client.post(url, headers=_github_headers(token), json=payload_no_labels)

        if resp.status_code in (200, 201):
            data = resp.json()
            return {
                "ok": True,
                "sync_status": "synced",
                "issue_number": int(data.get("number") or 0),
                "issue_url": str(data.get("html_url") or ""),
                "issue_state": str(data.get("state") or "open"),
                "error": "",
            }
        err_msg = ""
        try:
            err_msg = str(resp.json().get("message") or "")
        except Exception:
            err_msg = resp.text[:160]
        if resp.status_code == 403 and "not accessible by personal access token" in err_msg.lower():
            err_msg = (
                "Token 缺少该仓库的 Issues 写入权限（HTTP 403）。"
                "请在 GitHub Fine-grained Token 设置中：① Repository access 选择「Only select repositories」并勾选目标仓库（不能选 Public Repositories read-only）；"
                "② Repository permissions → Issues 改为「Read and write」。"
            )
            return {"ok": False, "sync_status": "failed", "error": err_msg}
        return {
            "ok": False,
            "sync_status": "failed",
            "error": f"GitHub API HTTP {resp.status_code}: {err_msg or '创建 Issue 失败'}",
        }
    except Exception as exc:
        logger.warning("Failed to create GitHub issue for feedback %s: %s", item.get("id"), exc)
        return {
            "ok": False,
            "sync_status": "failed",
            "error": f"网络请求失败：{exc}",
        }


def _serialize_row(row: Any, default_repo: str) -> Dict[str, Any]:
    d = dict(row)
    try:
        client_meta = json.loads(d.get("client_meta_json") or "{}")
    except Exception:
        client_meta = {}
    if not isinstance(client_meta, dict):
        client_meta = {}
    cat = d.get("category") or "bug"
    cat_meta = CATEGORY_META.get(cat, CATEGORY_META["bug"])
    repo = d.get("github_repo") or default_repo
    out = {
        "id": d["id"],
        "user_id": d["user_id"],
        "username": d.get("username") or "",
        "display_name": d.get("display_name") or d.get("username") or "",
        "category": cat,
        "category_label": cat_meta["label"],
        "module_name": d.get("module_name") or "",
        "title": d.get("title") or "",
        "description": d.get("description") or "",
        "contact": d.get("contact") or "",
        "client_meta": client_meta,
        "github_repo": repo,
        "github_issue_number": int(d.get("github_issue_number") or 0),
        "github_issue_url": d.get("github_issue_url") or "",
        "github_issue_state": d.get("github_issue_state") or "",
        "sync_status": d.get("sync_status") or "pending_config",
        "sync_error": d.get("sync_error") or "",
        "created_at": d.get("created_at") or "",
        "updated_at": d.get("updated_at") or "",
    }
    if not out["github_issue_url"]:
        out["manual_github_url"] = build_manual_github_issue_url(out, repo)
    else:
        out["manual_github_url"] = out["github_issue_url"]
    return out


async def submit_feedback(
    *,
    user_id: str,
    username: str,
    display_name: str,
    category: str,
    module_name: str,
    title: str,
    description: str,
    contact: str = "",
    client_meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cat = category if category in CATEGORY_META else "bug"
    clean_title = (title or "").strip()[:160]
    clean_desc = (description or "").strip()[:8000]
    if not clean_title:
        raise ValueError("请填写问题或建议的标题。")
    if not clean_desc:
        raise ValueError("请填写详细描述。")

    cfg = get_github_feedback_config(include_secret=True)
    fid = new_id("fb")
    now = utc_now_iso()
    meta_dict = client_meta if isinstance(client_meta, dict) else {}

    item_for_gh = {
        "id": fid,
        "user_id": user_id,
        "username": username,
        "display_name": display_name or username,
        "category": cat,
        "module_name": (module_name or "").strip()[:48],
        "title": clean_title,
        "description": clean_desc,
        "contact": (contact or "").strip()[:120],
        "client_meta": meta_dict,
    }

    with db.auth_session() as conn:
        conn.execute(
            """
            INSERT INTO feedback_items (
                id, user_id, username, display_name, category, module_name,
                title, description, contact, client_meta_json,
                github_repo, github_issue_number, github_issue_url, github_issue_state,
                sync_status, sync_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', 'pending_config', '', ?, ?)
            """,
            (
                fid,
                user_id,
                username,
                display_name or username,
                cat,
                item_for_gh["module_name"],
                clean_title,
                clean_desc,
                item_for_gh["contact"],
                json.dumps(meta_dict, ensure_ascii=False),
                cfg["repo"],
                now,
                now,
            ),
        )

    push_res = await _push_item_to_github(item_for_gh, cfg)
    updated_at = utc_now_iso()
    with db.auth_session() as conn:
        conn.execute(
            """
            UPDATE feedback_items
            SET github_repo = ?,
                github_issue_number = ?,
                github_issue_url = ?,
                github_issue_state = ?,
                sync_status = ?,
                sync_error = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                cfg["repo"],
                int(push_res.get("issue_number") or 0),
                str(push_res.get("issue_url") or ""),
                str(push_res.get("issue_state") or ""),
                str(push_res.get("sync_status") or "pending_config"),
                str(push_res.get("error") or ""),
                updated_at,
                fid,
            ),
        )
        row = conn.execute("SELECT * FROM feedback_items WHERE id = ?", (fid,)).fetchone()
    return _serialize_row(row, cfg["repo"])


async def retry_sync_feedback(feedback_id: str, requester_uid: str, is_admin: bool) -> Dict[str, Any]:
    cfg = get_github_feedback_config(include_secret=True)
    with db.auth_session() as conn:
        row = conn.execute("SELECT * FROM feedback_items WHERE id = ?", (feedback_id,)).fetchone()
    if not row:
        raise LookupError("未找到该反馈记录。")
    if not is_admin and row["user_id"] != requester_uid:
        raise PermissionError("无权操作他人的反馈记录。")
    if int(row["github_issue_number"] or 0) > 0 and row["github_issue_url"]:
        return _serialize_row(row, cfg["repo"])

    item = _serialize_row(row, cfg["repo"])
    push_res = await _push_item_to_github(item, cfg)
    now = utc_now_iso()
    with db.auth_session() as conn:
        conn.execute(
            """
            UPDATE feedback_items
            SET github_repo = ?,
                github_issue_number = ?,
                github_issue_url = ?,
                github_issue_state = ?,
                sync_status = ?,
                sync_error = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                cfg["repo"],
                int(push_res.get("issue_number") or 0),
                str(push_res.get("issue_url") or ""),
                str(push_res.get("issue_state") or ""),
                str(push_res.get("sync_status") or "pending_config"),
                str(push_res.get("error") or ""),
                now,
                feedback_id,
            ),
        )
        updated = conn.execute("SELECT * FROM feedback_items WHERE id = ?", (feedback_id,)).fetchone()
    return _serialize_row(updated, cfg["repo"])


def list_feedback(
    *,
    requester_uid: str,
    is_admin: bool,
    scope: str = "mine",
    category: Optional[str] = None,
) -> List[Dict[str, Any]]:
    cfg = get_github_feedback_config(include_secret=False)
    where_clauses: List[str] = []
    params: List[Any] = []
    if not (is_admin and scope == "all"):
        where_clauses.append("user_id = ?")
        params.append(requester_uid)
    if category and category in CATEGORY_META:
        where_clauses.append("category = ?")
        params.append(category)

    sql = "SELECT * FROM feedback_items"
    if where_clauses:
        sql += " WHERE " + " AND ".join(where_clauses)
    sql += " ORDER BY created_at DESC LIMIT 100"

    with db.auth_session() as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()
    return [_serialize_row(r, cfg["repo"]) for r in rows]


async def refresh_feedback_issue_states(
    *,
    requester_uid: str,
    is_admin: bool,
    scope: str = "mine",
) -> Dict[str, Any]:
    cfg = get_github_feedback_config(include_secret=True)
    token = cfg.get("token") or ""
    where = "github_issue_number > 0"
    params: List[Any] = []
    if not (is_admin and scope == "all"):
        where += " AND user_id = ?"
        params.append(requester_uid)

    with db.auth_session() as conn:
        rows = conn.execute(
            f"SELECT id, github_repo, github_issue_number, github_issue_state FROM feedback_items WHERE {where} ORDER BY created_at DESC LIMIT 20",
            tuple(params),
        ).fetchall()

    updated_count = 0
    if not rows:
        return {"checked": 0, "updated": 0}

    headers = _github_headers(token)
    now = utc_now_iso()
    async with httpx.AsyncClient(timeout=10.0) as client:
        for r in rows:
            repo = r["github_repo"] or cfg["repo"]
            num = int(r["github_issue_number"] or 0)
            if not num or not GITHUB_REPO_RE.match(repo):
                continue
            try:
                resp = await client.get(f"{GITHUB_API_BASE}/repos/{repo}/issues/{num}", headers=headers)
                if resp.status_code == 200:
                    data = resp.json()
                    new_state = str(data.get("state") or r["github_issue_state"] or "open")
                    new_url = str(data.get("html_url") or "")
                    if new_state != r["github_issue_state"] or new_url:
                        with db.auth_session() as conn:
                            conn.execute(
                                "UPDATE feedback_items SET github_issue_state = ?, github_issue_url = COALESCE(NULLIF(?, ''), github_issue_url), updated_at = ? WHERE id = ?",
                                (new_state, new_url, now, r["id"]),
                            )
                        if new_state != r["github_issue_state"]:
                            updated_count += 1
            except Exception:
                continue

    return {"checked": len(rows), "updated": updated_count}


def delete_feedback(feedback_id: str, requester_uid: str, is_admin: bool) -> None:
    with db.auth_session() as conn:
        row = conn.execute("SELECT id, user_id FROM feedback_items WHERE id = ?", (feedback_id,)).fetchone()
        if not row:
            raise LookupError("未找到该反馈记录。")
        if not is_admin and row["user_id"] != requester_uid:
            raise PermissionError("无权删除他人的反馈记录。")
        conn.execute("DELETE FROM feedback_items WHERE id = ?", (feedback_id,))
