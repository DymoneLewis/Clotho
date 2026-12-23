"""Unit & integration tests for Clotho Life State Management (V1.0)."""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

import backend.database as db_mod
import backend.main as main_mod
from backend.database import Database, utc_now_iso
from backend.services.sop_engine import sop_engine


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    """Run each test against a clean temporary SQLite database."""
    test_db = Database(tmp_path / "life_state_test.db")
    test_db.init_db()

    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr(sop_engine, "db", test_db)
    for mod_path in (
        "backend.routers.auth_router",
        "backend.routers.tasks_router",
        "backend.routers.sync_router",
        "backend.routers.analytics_router",
        "backend.routers.life_state_router",
        "backend.services.life_state_service",
        "backend.services.life_state_decision",
        "backend.services.execution_log_service",
        "backend.services.companion_agent",
        "backend.services.cloud_sync_service",
        "backend.services.memory_service",
        "backend.services.schedule_version_service",
        "backend.services.sop_reviews",
        "backend.services.sop_engine",
    ):
        monkeypatch.setattr(f"{mod_path}.db", test_db, raising=False)

    yield test_db


def _seed_task(
    test_db: Database,
    task_id: str,
    title: str,
    scheduled_date: str,
    start_time: str = "10:00",
    end_time: str = "11:00",
    duration_minutes: int = 60,
    priority: str = "P1",
    status: str = "todo",
    is_locked: int = 0,
    cognitive_load: str = "",
) -> None:
    now = utc_now_iso()
    with test_db.session() as conn:
        conn.execute(
            """
            INSERT INTO tasks (
                id, title, scheduled_date, start_time, end_time,
                duration_minutes, priority, status, is_locked, cognitive_load,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                title,
                scheduled_date,
                start_time,
                end_time,
                duration_minutes,
                priority,
                status,
                is_locked,
                cognitive_load,
                now,
                now,
            ),
        )


def test_deterministic_extraction_preserves_null_and_provenance(isolated_env):
    from backend.services.life_state_service import extract_life_state_deterministic

    # Exact proposal example: "今天睡得不太好，精神有点疲惫，但是很想画画。"
    ex = extract_life_state_deterministic("今天睡得不太好，精神有点疲惫，但是很想画画。")
    assert ex["energy"] == 2
    assert ex["field_provenance"]["energy"] == "explicit"
    assert ex["recovery"] == 2
    assert ex["field_provenance"]["recovery"] == "inferred"
    # Unmentioned dimensions MUST remain strictly None (NEVER defaulted to 3!)
    assert ex["focus"] is None
    assert ex["stress"] is None
    assert ex["fulfillment"] is None
    assert ex["mood_tags"] == [] or "疲惫" in ex["mood_tags"]
    assert any("画画" in w for w in ex["wishes"])


def test_crud_multi_records_per_day_and_user_correction(isolated_env):
    from backend.services.life_state_service import (
        create_life_state_log,
        delete_life_state_log,
        get_life_state_overview,
        list_life_state_logs,
        update_life_state_log,
    )

    today = date.today().isoformat()
    l1 = create_life_state_log(
        {
            "record_date": today,
            "period_slot": "morning",
            "raw_text": "早上有点困",
            "energy": 2,
            "recovery": 2,
            "field_provenance": {"energy": "explicit", "recovery": "inferred"},
        }
    )
    l2 = create_life_state_log(
        {
            "record_date": today,
            "period_slot": "afternoon",
            "raw_text": "下午缓过来了，挺专注",
            "energy": 4,
            "focus": 4,
            "mood_tags": ["平静"],
        }
    )
    assert len(list_life_state_logs(record_date=today)) == 2

    # User clears inferred recovery back to None & edits energy -> marks user_corrected=True
    upd = update_life_state_log(l1["id"], {"recovery": None, "energy": 3})
    assert upd["recovery"] is None
    assert upd["energy"] == 3
    assert upd["user_corrected"] is True
    assert upd["field_provenance"]["energy"] == "user_edited"
    assert "recovery" not in upd["field_provenance"]

    # Overview preserves missing days strictly as None (no fake 3s)
    ov = get_life_state_overview(target_date=today, days=7)
    assert ov["has_today_state"] is True
    missing_days = [d for d in ov["daily_series"] if d["date"] != today]
    assert all(d["energy"] is None and d["has_state"] is False for d in missing_days)

    delete_life_state_log(l2["id"])
    assert len(list_life_state_logs(record_date=today)) == 1


def test_strategy_engine_non_mechanical_and_non_destructive_proposal(isolated_env):
    from backend.services.life_state_decision import (
        apply_state_decision,
        evaluate_life_state_strategy,
        generate_state_schedule_proposal,
    )
    from backend.services.life_state_service import create_life_state_log
    from backend.services.schedule_version_service import list_schedule_versions

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-lock", "团队评审会", today, "10:00", "11:00", 60, priority="P0", is_locked=1)
    _seed_task(isolated_env, "t-deep", "系统架构设计", today, "14:00", "16:00", 120, priority="P0", cognitive_load="high")
    _seed_task(isolated_env, "t-opt", "整理归档文档", today, "16:30", "17:30", 60, priority="P2", cognitive_load="low")

    # 1. Missing state -> stays conservatively normal
    st0 = evaluate_life_state_strategy(target_date=today)
    assert st0["mode"] == "normal"

    # 2. Single mild low focus does NOT trigger recovery (only light)
    create_life_state_log({"record_date": today, "focus": 2, "raw_text": "今天有点容易分心"})
    st1 = evaluate_life_state_strategy(target_date=today)
    assert st1["mode"] == "light"
    assert st1["needs_reevaluation"] is True

    # 3. Generate non-destructive proposal -> tasks in DB MUST remain completely untouched!
    prop = generate_state_schedule_proposal(target_date=today)
    audit_id = prop["audit"]["id"]
    assert prop["audit"]["user_decision"] == "pending"
    assert any(p["action"] == "rest" for p in prop["proposals"])
    assert any(p["task_id"] == "t-lock" and p["action"] == "keep" for p in prop["proposals"])
    with isolated_env.session() as conn:
        deep_row = conn.execute("SELECT duration_minutes, status FROM tasks WHERE id = 't-deep'").fetchone()
        assert deep_row["duration_minutes"] == 120
        assert deep_row["status"] == "todo"

    # 4. Rejecting proposal keeps tasks untouched and records rejected audit
    rej = apply_state_decision(audit_id, decision="rejected", feedback_note="我还是想按原计划试试")
    assert rej["audit"]["user_decision"] == "rejected"
    assert rej["applied_count"] == 0

    # 5. Accepting a fresh proposal applies edits AND creates a schedule version snapshot!
    prop2 = generate_state_schedule_proposal(target_date=today, strategy_override="recovery")
    acc = apply_state_decision(prop2["audit"]["id"], decision="accepted")
    assert acc["audit"]["user_decision"] == "accepted"
    assert acc["applied_count"] >= 2
    assert acc["audit"]["schedule_version_id"] != ""
    assert len(list_schedule_versions(today)) >= 2
    with isolated_env.session() as conn:
        opt_row = conn.execute("SELECT status FROM tasks WHERE id = 't-opt'").fetchone()
        assert opt_row["status"] == "deferred"


def test_companion_chat_captures_life_state_without_silently_rewriting_tasks(isolated_env):
    from backend.services.companion_agent import try_handle_today_companion_turn
    from backend.services.life_state_service import list_life_state_logs

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-chat", "核心研发任务", today, "14:00", "16:30", 150, priority="P0")

    res = try_handle_today_companion_turn(
        session={"id": "sess-ls", "draft": {}},
        user_text="今天睡得不太好，精神有点疲惫，但是很想画画。",
    )
    assert res is not None
    assert res["intent"] == "companion_life_state_captured"
    assert res["companion_card"]["type"] == "life_state_captured"
    assert res["companion_card"]["log"]["energy"] == 2
    assert "画画" in res["companion_card"]["log"]["wishes"]
    assert len(list_life_state_logs(record_date=today)) == 1

    # Crucially, approved task must NOT have been silently overwritten!
    with isolated_env.session() as conn:
        row = conn.execute("SELECT duration_minutes, status FROM tasks WHERE id = 't-chat'").fetchone()
        assert row["duration_minutes"] == 150
        assert row["status"] == "todo"


def test_daily_joint_review_and_cloud_sync_and_http_api(isolated_env):
    from backend.services.cloud_sync_service import (
        export_workspace_snapshot,
        get_local_workspace_counts,
        merge_workspace_snapshot,
    )

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-rev", "完成方案原型", today, "09:30", "10:30", 60, priority="P0", status="done")

    client = TestClient(main_mod.app)
    reg = client.post(
        "/api/auth/register",
        json={"username": "ls_tester", "password": "secret123", "display_name": "Life State Tester"},
    )
    assert reg.status_code == 200
    headers = {"Authorization": f"Bearer {reg.json()['token']}"}

    # 1. POST /api/life-state/logs (natural language extraction without LLM falls back deterministically)
    post_res = client.post(
        "/api/life-state/logs",
        json={
            "record_date": today,
            "raw_text": "今天睡得不太好，精神有点疲惫，但是很想画画。",
            "use_llm": False,
        },
        headers=headers,
    )
    assert post_res.status_code == 200
    log_id = post_res.json()["log"]["id"]
    assert post_res.json()["log"]["energy"] == 2
    assert post_res.json()["log"]["focus"] is None

    # 2. PATCH allows explicitly clearing a field back to null
    patch_res = client.patch(
        f"/api/life-state/logs/{log_id}",
        json={"recovery": None, "energy": 3},
        headers=headers,
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["log"]["recovery"] is None
    assert patch_res.json()["log"]["energy"] == 3
    assert patch_res.json()["log"]["user_corrected"] is True

    # 3. GET /api/life-state/overview
    ov_res = client.get(f"/api/life-state/overview?date={today}&days=7", headers=headers)
    assert ov_res.status_code == 200
    assert ov_res.json()["has_today_state"] is True

    # 4. POST /api/reviews/generate with level='day' (Daily Task + State Joint Review, works offline!)
    rev_res = client.post(
        "/api/reviews/generate",
        json={
            "level": "day",
            "period_key": today,
            "reflection_text": "下午画了一会儿速写挺开心，明天想排轻松一点。",
        },
        headers=headers,
    )
    assert rev_res.status_code == 200
    rev = rev_res.json()["review"]
    assert rev["level"] == "day"
    assert "今日客观执行事实" in rev["markdown_content"]
    assert "今日生活状态与主观感受" in rev["markdown_content"]
    assert "推测" in rev["markdown_content"]

    # 5. Cloud Sync HTTP snapshot & LWW merge includes life_state_logs & state_decision_audits
    snap_res = client.get("/api/sync/snapshot", headers=headers)
    assert snap_res.status_code == 200
    snap = snap_res.json()
    assert snap["counts"]["life_state_logs"] >= 2  # initial active + review log
    assert len(snap["data"]["life_state_logs"]) >= 2

    remote_copy = dict(snap["data"]["life_state_logs"][0])
    remote_copy["id"] = "lst_remote_001"
    merge_res = client.post(
        "/api/sync/merge_snapshot",
        json={"data": {"life_state_logs": [remote_copy]}},
        headers=headers,
    )
    assert merge_res.status_code == 200
    assert merge_res.json()["tables"].get("life_state_logs", 0) >= 1

    # 6. iOS Widget summary & one-tap quick-complete endpoints
    ct = client.post(
        "/api/tasks",
        json={
            "title": "小组件测试日程",
            "scheduled_date": today,
            "start_time": "16:00",
            "end_time": "16:45",
            "duration_minutes": 45,
            "priority": "P0",
        },
        headers=headers,
    )
    assert ct.status_code == 200
    wt_id = ct.json()["task"]["id"]

    ws = client.get(f"/api/mobile/widget-summary?date={today}", headers=headers)
    assert ws.status_code == 200
    wdata = ws.json()
    assert wdata["ok"] is True
    assert wdata["progress"]["total"] >= 1
    assert wdata["now_task"]["id"] == wt_id
    assert wdata["life_state"]["has_today_state"] is True

    qc = client.post("/api/mobile/widget-complete-task", json={"task_id": wt_id}, headers=headers)
    assert qc.status_code == 200
    assert qc.json()["ok"] is True
    assert qc.json()["summary"]["progress"]["done"] >= 1
    assert all(t["id"] != wt_id for t in qc.json()["summary"]["upcoming_tasks"])
