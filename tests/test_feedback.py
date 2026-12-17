from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, Dict, List

import httpx
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def feedback_client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("GITHUB_FEEDBACK_REPO", "DymoneLewis/Clotho")
    monkeypatch.setenv("GITHUB_FEEDBACK_TOKEN", "")

    from backend.config import settings
    from backend.database import db
    from backend.main import app

    old_data_dir = settings.data_dir
    old_db_path = settings.db_path
    old_gh_repo = settings.github_feedback_repo
    old_gh_tok = settings.github_feedback_token
    old_db_obj_path = db.db_path

    settings.data_dir = tmp_path
    settings.db_path = tmp_path / "clotho.db"
    settings.github_feedback_repo = "DymoneLewis/Clotho"
    settings.github_feedback_token = ""
    db.db_path = settings.db_path
    db._initialized_paths.clear()
    db.init_db()

    with TestClient(app) as client:
        yield client

    settings.data_dir = old_data_dir
    settings.db_path = old_db_path
    settings.github_feedback_repo = old_gh_repo
    settings.github_feedback_token = old_gh_tok
    db.db_path = old_db_obj_path
    db._initialized_paths.clear()


def _login_owner(client: TestClient) -> Dict[str, str]:
    r = client.post("/api/auth/login", json={"username": "owner", "password": os.getenv("APP_PASSWORD", "tempo1234")})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def _register_member(client: TestClient, username: str) -> Dict[str, str]:
    r = client.post("/api/auth/register", json={"username": username, "password": "memberpass123"})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_feedback_saved_locally_when_token_unconfigured(feedback_client: TestClient):
    headers = _register_member(feedback_client, "alice_fb")

    r = feedback_client.post(
        "/api/feedback",
        headers=headers,
        json={
            "category": "feature",
            "module_name": "专注时钟",
            "title": "希望支持自定义白噪音",
            "description": "专注时钟打开后可以勾选雨声或壁炉声。",
            "contact": "@alice",
            "client_meta": {"theme": "深色", "bg_effect": "snow", "platform": "macOS"},
        },
    )
    assert r.status_code == 200, r.text
    item = r.json()["item"]
    assert item["sync_status"] == "pending_config"
    assert item["github_issue_number"] == 0
    assert item["github_repo"] == "DymoneLewis/Clotho"
    assert "github.com/DymoneLewis/Clotho/issues/new?" in item["manual_github_url"]

    # Non-admin cannot access admin config
    cfg_r = feedback_client.get("/api/feedback/config", headers=headers)
    assert cfg_r.status_code == 403


def test_feedback_creates_github_issue_and_syncs_state(feedback_client: TestClient, monkeypatch):
    admin_headers = _login_owner(feedback_client)
    member_headers = _register_member(feedback_client, "bob_fb")

    # Admin configures encrypted GitHub token
    put_r = feedback_client.put(
        "/api/feedback/config",
        headers=admin_headers,
        json={
            "repo": "https://github.com/DymoneLewis/Clotho.git",
            "token": "ghp_testSecretToken1234567890",
            "enabled": True,
            "default_labels": ["clotho-feedback"],
        },
    )
    assert put_r.status_code == 200, put_r.text
    cfg = put_r.json()["config"]
    assert cfg["repo"] == "DymoneLewis/Clotho"
    assert cfg["configured"] is True
    assert cfg["has_token"] is True
    assert "SecretToken" not in cfg["token_masked"]

    calls: List[Dict[str, Any]] = []

    class _FakeResp:
        def __init__(self, status_code: int, payload: Dict[str, Any]):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self):
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, headers=None, json=None):
            calls.append({"method": "POST", "url": url, "headers": headers, "json": json})
            # First call simulates 422 label error to verify automatic fallback without labels!
            if len(calls) == 1 and json and "labels" in json:
                return _FakeResp(422, {"message": "Validation Failed"})
            return _FakeResp(
                201,
                {
                    "number": 42,
                    "html_url": "https://github.com/DymoneLewis/Clotho/issues/42",
                    "state": "open",
                },
            )

        async def get(self, url, headers=None):
            calls.append({"method": "GET", "url": url, "headers": headers})
            if url.endswith("/issues/42"):
                return _FakeResp(
                    200,
                    {
                        "number": 42,
                        "html_url": "https://github.com/DymoneLewis/Clotho/issues/42",
                        "state": "closed",
                    },
                )
            return _FakeResp(200, {"full_name": "DymoneLewis/Clotho", "has_issues": True, "open_issues_count": 3})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    # Admin tests connection
    test_r = feedback_client.post("/api/feedback/config/test", headers=admin_headers, json={})
    assert test_r.status_code == 200
    assert test_r.json()["ok"] is True

    calls.clear()
    # Member submits bug feedback -> automatically creates GitHub Issue #42 (with 422 label fallback!)
    create_r = feedback_client.post(
        "/api/feedback",
        headers=member_headers,
        json={
            "category": "bug",
            "module_name": "日程安排",
            "title": "时间轴滚轮卡顿",
            "description": "在日程安排时间轴快速上下滚动时偶尔卡顿。",
            "contact": "bob@example.com",
            "client_meta": {"interaction_mode": "对话模式", "theme": "深色"},
        },
    )
    assert create_r.status_code == 200, create_r.text
    item = create_r.json()["item"]
    assert item["sync_status"] == "synced"
    assert item["github_issue_number"] == 42
    assert item["github_issue_url"] == "https://github.com/DymoneLewis/Clotho/issues/42"
    assert item["github_issue_state"] == "open"
    assert len(calls) == 2
    assert calls[0]["url"] == "https://api.github.com/repos/DymoneLewis/Clotho/issues"
    assert calls[0]["json"]["title"] == "[Bug] 时间轴滚轮卡顿"
    assert "日程安排" in calls[0]["json"]["body"]
    assert "对话模式" in calls[0]["json"]["body"]

    # Retry sync on already-synced item must NOT create duplicate issue
    retry_r = feedback_client.post(f"/api/feedback/{item['id']}/sync", headers=member_headers)
    assert retry_r.status_code == 200
    assert len(calls) == 2

    # Refresh state pulls "closed" from GitHub
    sync_r = feedback_client.post("/api/feedback/sync-status", headers=member_headers)
    assert sync_r.status_code == 200
    assert sync_r.json()["sync"]["updated"] == 1
    assert sync_r.json()["items"][0]["github_issue_state"] == "closed"

    # Admin can see all users' feedback via scope=all
    all_r = feedback_client.get("/api/feedback?scope=all", headers=admin_headers)
    assert all_r.status_code == 200
    assert any(x["id"] == item["id"] for x in all_r.json()["items"])

    # Another member cannot delete Bob's feedback
    other_headers = _register_member(feedback_client, "carol_fb")
    del_forbidden = feedback_client.delete(f"/api/feedback/{item['id']}", headers=other_headers)
    assert del_forbidden.status_code == 403

    # Bob can delete his own local record
    del_ok = feedback_client.delete(f"/api/feedback/{item['id']}", headers=member_headers)
    assert del_ok.status_code == 200


def test_feedback_in_app_detail_reply_and_admin_resolve(feedback_client: TestClient, monkeypatch):
    admin_headers = _login_owner(feedback_client)
    member_headers = _register_member(feedback_client, "dora_fb")

    feedback_client.put(
        "/api/feedback/config",
        headers=admin_headers,
        json={"repo": "DymoneLewis/Clotho", "token": "ghp_mockTokenForInAppFlow", "enabled": True},
    )

    gh_comments: List[Dict[str, Any]] = [
        {
            "id": 9001,
            "user": {"login": "DymoneLewis"},
            "body": "已复现该问题，计划今晚发版修复。",
            "created_at": "2026-12-17T14:00:00Z",
        }
    ]
    gh_issue_state = {"state": "open", "state_reason": "", "closed_at": ""}

    class _FakeResp:
        def __init__(self, status_code: int, payload: Any):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self):
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, headers=None, json=None):
            if url.endswith("/issues"):
                return _FakeResp(
                    201,
                    {
                        "number": 88,
                        "html_url": "https://github.com/DymoneLewis/Clotho/issues/88",
                        "state": "open",
                    },
                )
            if url.endswith("/issues/88/comments"):
                new_c = {
                    "id": 9000 + len(gh_comments) + 1,
                    "user": {"login": "DymoneLewis"},
                    "body": (json or {}).get("body", ""),
                    "created_at": "2026-12-17T14:10:00Z",
                }
                gh_comments.append(new_c)
                return _FakeResp(201, new_c)
            return _FakeResp(404, {"message": "Not Found"})

        async def get(self, url, headers=None):
            if "/issues/88/comments" in url:
                return _FakeResp(200, gh_comments)
            if url.endswith("/issues/88"):
                return _FakeResp(
                    200,
                    {
                        "number": 88,
                        "html_url": "https://github.com/DymoneLewis/Clotho/issues/88",
                        "state": gh_issue_state["state"],
                        "state_reason": gh_issue_state["state_reason"],
                        "closed_at": gh_issue_state["closed_at"],
                        "labels": [{"name": "bug"}],
                    },
                )
            return _FakeResp(404, {"message": "Not Found"})

        async def patch(self, url, headers=None, json=None):
            if url.endswith("/issues/88"):
                gh_issue_state["state"] = (json or {}).get("state", "closed")
                gh_issue_state["state_reason"] = (json or {}).get("state_reason", "completed")
                gh_issue_state["closed_at"] = "2026-12-17T14:20:00Z" if gh_issue_state["state"] == "closed" else ""
                return _FakeResp(200, {"number": 88, **gh_issue_state})
            return _FakeResp(404, {"message": "Not Found"})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    # User creates feedback
    c_r = feedback_client.post(
        "/api/feedback",
        headers=member_headers,
        json={"category": "bug", "module_name": "意见反馈", "title": "确认弹窗背景透明", "description": "看不清删除确认弹窗里的文字。"},
    )
    assert c_r.status_code == 200
    fid = c_r.json()["item"]["id"]

    # User fetches detail -> receives developer reply & "in_progress" status without leaving Clotho
    d_r = feedback_client.get(f"/api/feedback/{fid}?refresh=true", headers=member_headers)
    assert d_r.status_code == 200, d_r.text
    detail = d_r.json()["item"]
    assert detail["progress_stage"] == "in_progress"
    assert detail["comments_count"] == 1
    assert detail["comments"][0]["author_role"] == "developer"
    assert "今晚发版修复" in detail["comments"][0]["body"]

    # User posts follow-up reply in-app -> synced to GitHub comments with clean reporter role
    rep_r = feedback_client.post(
        f"/api/feedback/{fid}/comments",
        headers=member_headers,
        json={"body": "补充：深色星空主题下尤其明显"},
    )
    assert rep_r.status_code == 200, rep_r.text
    rep_item = rep_r.json()["item"]
    assert rep_item["comments_count"] == 2
    assert rep_item["comments"][-1]["author_role"] == "reporter"
    assert rep_item["comments"][-1]["body"] == "补充：深色星空主题下尤其明显"

    # Regular member cannot resolve
    forb = feedback_client.post(
        f"/api/feedback/{fid}/resolve",
        headers=member_headers,
        json={"action": "completed", "resolution_note": "done"},
    )
    assert forb.status_code == 403

    # Admin resolves in-app with conclusion -> user sees completed stage + conclusion summary
    res_r = feedback_client.post(
        f"/api/feedback/{fid}/resolve",
        headers=admin_headers,
        json={"action": "completed", "resolution_note": "已修复确认弹窗背景不透明度，刷新页面生效。"},
    )
    assert res_r.status_code == 200, res_r.text
    resolved = res_r.json()["item"]
    assert resolved["progress_stage"] == "completed"
    assert resolved["progress_label"] == "已解决"
    assert "不透明度" in resolved["resolution_summary"]
    assert resolved["comments_count"] == 3
