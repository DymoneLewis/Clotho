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


def test_desktop_local_proxies_admin_config_to_cloud_hub(feedback_client, monkeypatch):
    """Configuring GitHub repo once from Desktop local mode proxies directly to the cloud hub so mobile/web share it."""
    import backend.services.feedback_hub_proxy as hub_proxy
    import backend.services.cloud_sync_service as sync_svc
    from backend.config import settings

    admin_headers = _login_owner(feedback_client)
    member_headers = _register_member(feedback_client, "alice_local")

    # Simulate desktop local user connected to https://clotho-server.top
    monkeypatch.setattr(
        hub_proxy,
        "_load_raw_cloud_config",
        lambda: {
            "server_url": "https://clotho-server.top",
            "username": "Dymone",
            "token_enc": settings.encrypt_secret("cloud-admin-jwt"),
        },
    )

    proxied_calls = []

    class _FakeResp:
        def __init__(self, status_code: int, payload: Any):
            self.status_code = status_code
            self._payload = payload
            self.content = b"1"
            self.text = str(payload)

        def json(self):
            return self._payload

    class _FakeCloudClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def request(self, method, url, params=None, json=None, headers=None):
            proxied_calls.append((method, url, json, headers))
            assert headers.get("Authorization") == "Bearer cloud-admin-jwt"
            if method == "PUT" and url == "https://clotho-server.top/api/feedback/config":
                return _FakeResp(
                    200,
                    {
                        "config": {
                            "enabled": True,
                            "repo": (json or {}).get("repo", "DymoneLewis/Clotho"),
                            "configured": True,
                            "has_token": True,
                            "token_source": "db",
                            "token_masked": "ghp_****9999",
                            "default_labels": ["clotho-feedback"],
                        }
                    },
                )
            return _FakeResp(200, {"ok": True})

    monkeypatch.setattr(hub_proxy, "_build_async_client", lambda timeout=20.0: _FakeCloudClient())

    # Regular non-admin member still cannot access config endpoint
    r_forb = feedback_client.put(
        "/api/feedback/config",
        headers={**member_headers, "Host": "127.0.0.1:8000"},
        json={"repo": "DymoneLewis/Clotho", "token": "ghp_should_fail"},
    )
    assert r_forb.status_code == 403

    # Admin saves config from Desktop (Host: 127.0.0.1:8000) -> forwarded to https://clotho-server.top
    r_ok = feedback_client.put(
        "/api/feedback/config",
        headers={**admin_headers, "Host": "127.0.0.1:8000"},
        json={"repo": "DymoneLewis/Clotho", "token": "ghp_global_once_9999", "enabled": True},
    )
    assert r_ok.status_code == 200, r_ok.text
    cfg = r_ok.json()["config"]
    assert cfg["config_scope"] == "cloud_global"
    assert cfg["hub_url"] == "https://clotho-server.top"
    assert cfg["configured"] is True
    assert len(proxied_calls) == 1
    assert proxied_calls[0][1] == "https://clotho-server.top/api/feedback/config"


def test_public_relay_enables_pure_local_users_without_local_token(feedback_client, monkeypatch):
    """Central cloud relay exposes zero secrets and lets pure-local desktop users submit & track feedback."""
    admin_headers = _login_owner(feedback_client)
    # Admin configures GitHub once on the central server
    cfg_r = feedback_client.put(
        "/api/feedback/config",
        headers=admin_headers,
        json={"repo": "DymoneLewis/Clotho", "token": "ghp_central_secret_1234", "enabled": True},
    )
    assert cfg_r.status_code == 200

    # Public relay status exposes readiness WITHOUT any token/secret
    st = feedback_client.get("/api/feedback/relay/status")
    assert st.status_code == 200
    st_json = st.json()
    assert st_json["configured"] is True
    assert st_json["repo"] == "DymoneLewis/Clotho"
    assert "token" not in str(st_json).lower()
    assert "ghp_central_secret_1234" not in str(st_json)

    # Mock outbound GitHub Issue creation
    class _FakeResp:
        def __init__(self, status_code: int, payload: Any):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self):
            return self._payload

    class _FakeGhClient:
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
                    {"number": 109, "html_url": "https://github.com/DymoneLewis/Clotho/issues/109", "state": "open"},
                )
            if url.endswith("/issues/109/comments"):
                return _FakeResp(
                    201,
                    {"id": 5001, "user": {"login": "DymoneLewis"}, "body": (json or {}).get("body", ""), "created_at": "2026-12-18T06:00:00Z"},
                )
            return _FakeResp(404, {})

        async def get(self, url, headers=None):
            if "/issues/109/comments" in url:
                return _FakeResp(200, [])
            if url.endswith("/issues/109"):
                return _FakeResp(
                    200,
                    {"number": 109, "html_url": "https://github.com/DymoneLewis/Clotho/issues/109", "state": "open", "labels": []},
                )
            return _FakeResp(404, {})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeGhClient)

    # Pure-local desktop user submits feedback via central relay (no GitHub PAT on user machine!)
    sub = feedback_client.post(
        "/api/feedback/relay/submit",
        json={
            "category": "feature",
            "module_name": "桌面端",
            "title": "希望支持全局快捷键唤起",
            "description": "在任意应用按 Option+Space 快速唤起 Clotho。",
            "reporter_name": "纯本地用户",
        },
    )
    assert sub.status_code == 200, sub.text
    sub_data = sub.json()
    relay_id = sub_data["relay_id"]
    relay_token = sub_data["relay_token"]
    assert sub_data["item"]["github_issue_number"] == 109
    assert "_relay_token_hash" not in str(sub_data["item"])

    # Missing or wrong relay token is rejected
    assert feedback_client.get(f"/api/feedback/relay/item/{relay_id}").status_code == 401
    assert feedback_client.get(
        f"/api/feedback/relay/item/{relay_id}", headers={"X-Clotho-Relay-Token": "wrong"}
    ).status_code == 403

    # Valid relay token fetches progress and posts follow-up comment cleanly
    item_r = feedback_client.get(
        f"/api/feedback/relay/item/{relay_id}", headers={"X-Clotho-Relay-Token": relay_token}
    )
    assert item_r.status_code == 200
    assert item_r.json()["item"]["github_issue_number"] == 109

    cm_r = feedback_client.post(
        f"/api/feedback/relay/item/{relay_id}/comments",
        headers={"X-Clotho-Relay-Token": relay_token},
        json={"body": "补充：最好能自定义快捷键", "author_name": "纯本地用户"},
    )
    assert cm_r.status_code == 200
    assert cm_r.json()["item"]["comments_count"] == 1
