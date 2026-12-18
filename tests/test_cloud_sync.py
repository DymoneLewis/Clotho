from __future__ import annotations

from typing import Any, Dict, List

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.config import settings
from backend.database import Database
import backend.database as db_mod
import backend.main as main_mod
import backend.services.cloud_sync_service as sync_svc


@pytest.fixture()
def sync_client(tmp_path, monkeypatch):
    test_db = Database(tmp_path / "sync_test.db")
    test_db.init_db()
    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr("backend.routers.auth_router.db", test_db)
    monkeypatch.setattr("backend.routers.providers_router.db", test_db, raising=False)
    monkeypatch.setattr("backend.services.llm_router.db", test_db, raising=False)
    monkeypatch.setattr("backend.services.memory_service.db", test_db, raising=False)

    client = TestClient(main_mod.app)
    res = client.post(
        "/api/auth/register",
        json={"username": "syncuser", "password": "password123", "display_name": "Sync User"},
    )
    assert res.status_code == 200
    token = res.json()["token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client, test_db


def test_remote_sync_rejects_self_loop(sync_client):
    client, _ = sync_client
    res = client.post(
        "/api/sync/remote/connect",
        headers={"Host": "127.0.0.1:8000"},
        json={
            "server_url": "http://127.0.0.1:8000",
            "username": "syncuser",
            "password": "password123",
        },
    )
    assert res.status_code == 400
    assert "本地服务" in res.json()["detail"]


def test_remote_connect_pull_lww_and_bidirectional_sync(sync_client, monkeypatch):
    client, test_db = sync_client
    pushed_payloads: List[Dict[str, Any]] = []

    remote_snapshot = {
        "ok": True,
        "schema_version": 2,
        "server_time": "2026-12-18T12:00:00+00:00",
        "counts": {"tasks": 2, "goals": 2, "llm_providers": 1, "user_memories": 1},
        "settings": {
            "timezone": "Asia/Tokyo",
            "work_start": "09:30",
        },
        "data": {
            "goals": [
                {
                    "id": "g_parent",
                    "title": "年度核心目标",
                    "description": "云端父目标",
                    "level": "year",
                    "period_key": "2026",
                    "parent_id": None,
                    "status": "active",
                    "progress": 45,
                    "is_draft": 0,
                    "tag": "写作",
                    "deleted_at": "",
                    "created_at": "2026-12-01T00:00:00+00:00",
                    "updated_at": "2026-12-18T10:00:00+00:00",
                },
                {
                    "id": "g_child",
                    "title": "12月周目标",
                    "description": "云端自引用子目标",
                    "level": "month",
                    "period_key": "2026-12",
                    "parent_id": "g_parent",
                    "status": "active",
                    "progress": 60,
                    "is_draft": 0,
                    "tag": "写作",
                    "deleted_at": "",
                    "created_at": "2026-12-02T00:00:00+00:00",
                    "updated_at": "2026-12-18T10:00:00+00:00",
                },
            ],
            "tasks": [
                {
                    "id": "t_cloud_1",
                    "title": "云端同步下来的任务",
                    "description": "来自 clotho-server.top",
                    "priority": "P0",
                    "plan_level": "day",
                    "scheduled_date": "2026-12-18",
                    "start_time": "10:00",
                    "end_time": "11:00",
                    "duration_minutes": 60,
                    "status": "todo",
                    "is_locked": 0,
                    "deleted_at": "",
                    "goal_id": "g_child",
                    "created_at": "2026-12-18T01:00:00+00:00",
                    "updated_at": "2026-12-18T10:00:00+00:00",
                },
                {
                    "id": "t_conflict",
                    "title": "云端旧版本标题",
                    "description": "",
                    "priority": "P1",
                    "plan_level": "day",
                    "scheduled_date": "2026-12-18",
                    "start_time": "14:00",
                    "end_time": "15:00",
                    "duration_minutes": 60,
                    "status": "todo",
                    "is_locked": 0,
                    "deleted_at": "",
                    "created_at": "2026-12-18T01:00:00+00:00",
                    "updated_at": "2026-12-18T08:00:00+00:00",
                },
            ],
            "user_memories": [
                {
                    "id": "mem_cloud_1",
                    "category": "buffer",
                    "scope": "schedule",
                    "trigger_tags_json": '["健身"]',
                    "rule_text": "健身前后各预留 15 分钟路程",
                    "structured_rule_json": '{"before_minutes":15,"after_minutes":15}',
                    "source_type": "auto",
                    "source_text": "",
                    "is_active": 1,
                    "hit_count": 3,
                    "last_used_at": "",
                    "deleted_at": "",
                    "created_at": "2026-12-10T00:00:00+00:00",
                    "updated_at": "2026-12-18T09:00:00+00:00",
                }
            ],
            "llm_providers": [
                {
                    "id": "prov_cloud_1",
                    "name": "Cloud DeepSeek",
                    "provider_type": "openai",
                    "base_url": "https://api.deepseek.com/v1",
                    "api_key_enc": "",
                    "api_key_plain": "sk-cloud-secret-123456",
                    "model_name": "deepseek-chat",
                    "is_default": 1,
                    "role": "general",
                    "extra_json": "{}",
                    "created_at": "2026-12-10T00:00:00+00:00",
                    "updated_at": "2026-12-18T09:00:00+00:00",
                }
            ],
        },
    }

    def mock_handler(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL("https://clotho-server.top/api/auth/login") and request.method == "POST":
            return httpx.Response(
                200,
                json={
                    "token": "cloud-jwt-token-xyz",
                    "user": {"username": "Dymone", "display_name": "Dymone"},
                },
            )
        if request.url.path == "/api/sync/snapshot" and request.method == "GET":
            assert request.headers.get("Authorization") == "Bearer cloud-jwt-token-xyz"
            assert request.url.params.get("include_secrets") == "1"
            return httpx.Response(200, json=remote_snapshot)
        if request.url.path == "/api/sync/merge_snapshot" and request.method == "POST":
            assert request.headers.get("Authorization") == "Bearer cloud-jwt-token-xyz"
            import json as _json

            payload = _json.loads(request.content.decode("utf-8"))
            pushed_payloads.append(payload)
            total_rows = sum(len(v) for v in (payload.get("data") or {}).values())
            return httpx.Response(200, json={"ok": True, "applied": total_rows, "skipped": 0, "settings_applied": 1})
        return httpx.Response(404, json={"detail": "not found"})

    monkeypatch.setattr(
        sync_svc,
        "_build_http_client",
        lambda timeout=30.0: httpx.Client(transport=httpx.MockTransport(mock_handler), timeout=timeout),
    )

    # Seed a newer local version of t_conflict and a local-only task before pulling
    with test_db.session() as conn:
        # Locate current user's DB context via API so we write to syncuser's DB!
        pass

    # Create local tasks via merge_snapshot endpoint so it runs under syncuser's DB context
    seed_res = client.post(
        "/api/sync/merge_snapshot",
        json={
            "data": {
                "tasks": [
                    {
                        "id": "t_conflict",
                        "title": "本地更新后的标题（应保留）",
                        "priority": "P0",
                        "plan_level": "day",
                        "scheduled_date": "2026-12-18",
                        "start_time": "14:00",
                        "end_time": "15:00",
                        "duration_minutes": 60,
                        "status": "done",
                        "deleted_at": "",
                        "created_at": "2026-12-18T01:00:00+00:00",
                        "updated_at": "2026-12-18T11:30:00+00:00",
                    },
                    {
                        "id": "t_local_only",
                        "title": "本地新建任务（双向同步需推送上云）",
                        "priority": "P1",
                        "plan_level": "day",
                        "scheduled_date": "2026-12-18",
                        "start_time": "16:00",
                        "end_time": "17:00",
                        "duration_minutes": 60,
                        "status": "todo",
                        "deleted_at": "",
                        "created_at": "2026-12-18T11:40:00+00:00",
                        "updated_at": "2026-12-18T11:40:00+00:00",
                    },
                ]
            }
        },
    )
    assert seed_res.status_code == 200

    # 1. Connect to remote cloud https://clotho-server.top
    conn_res = client.post(
        "/api/sync/remote/connect",
        headers={"Host": "127.0.0.1:8000"},
        json={
            "server_url": "https://clotho-server.top",
            "username": "Dymone",
            "password": "cloud-password",
        },
    )
    assert conn_res.status_code == 200
    conn_data = conn_res.json()
    assert conn_data["connected"] is True
    assert conn_data["server_url"] == "https://clotho-server.top"
    assert conn_data["username"] == "Dymone"
    assert "token_enc" not in conn_data
    assert "cloud-jwt-token-xyz" not in str(conn_data)

    # 2. Pull full history from cloud directly into local SQLite
    pull_res = client.post(
        "/api/sync/remote/pull",
        headers={"Host": "127.0.0.1:8000"},
        json={"replace_existing": False},
    )
    assert pull_res.status_code == 200
    pull_data = pull_res.json()
    assert pull_data["server_url"] == "https://clotho-server.top"
    assert pull_data["applied"] >= 5  # 2 goals + 1 new cloud task + 1 memory + 1 provider
    assert pull_data["skipped"] == 1  # older cloud version of t_conflict skipped!
    assert pull_data["local_counts"]["tasks"] == 3
    assert pull_data["local_counts"]["goals"] == 2
    assert pull_data["local_counts"]["llm_providers"] == 1

    # Verify pulled data is genuinely in local SQLite & LWW preserved newer local edit
    snap_after = client.get("/api/sync/snapshot", params={"include_secrets": "1"}).json()
    tasks_by_id = {t["id"]: t for t in snap_after["data"]["tasks"]}
    assert tasks_by_id["t_cloud_1"]["title"] == "云端同步下来的任务"
    assert tasks_by_id["t_conflict"]["title"] == "本地更新后的标题（应保留）"
    assert tasks_by_id["t_conflict"]["status"] == "done"
    assert tasks_by_id["t_local_only"]["title"] == "本地新建任务（双向同步需推送上云）"

    # Verify provider API key was re-encrypted with local Fernet key and decrypts cleanly
    provs = snap_after["data"]["llm_providers"]
    assert len(provs) == 1
    assert provs[0]["api_key_plain"] == "sk-cloud-secret-123456"

    # 3. Bidirectional sync pushes local-only & merged records back to https://clotho-server.top
    bi_res = client.post("/api/sync/remote/sync", headers={"Host": "127.0.0.1:8000"})
    assert bi_res.status_code == 200
    assert len(pushed_payloads) >= 1
    all_pushed_task_ids = {
        t["id"]
        for p in pushed_payloads
        for t in (p.get("data") or {}).get("tasks", [])
    }
    assert {"t_cloud_1", "t_conflict", "t_local_only"}.issubset(all_pushed_task_ids)

    # 4. Disconnect clears remote cloud token without touching local SQLite data
    disc_res = client.post("/api/sync/remote/disconnect", headers={"Host": "127.0.0.1:8000"})
    assert disc_res.status_code == 200
    assert disc_res.json()["connected"] is False
    assert disc_res.json()["local_counts"]["tasks"] == 3
