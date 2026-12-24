from __future__ import annotations

import asyncio
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

import backend.database as db_mod
import backend.main as main_mod
from backend.database import Database
from backend.services.companion_agent import try_handle_today_companion_turn
from backend.services.sop_engine import sop_engine
from backend.services.sop_utils import get_local_now
from backend.services.task_lifecycle_service import (
    build_continuation_title,
    expire_overdue_todo_tasks,
    is_completion_mismatched_with_plan,
)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    test_db = Database(tmp_path / "lifecycle_test.db")
    test_db.init_db()

    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr(sop_engine, "db", test_db)
    for mod_path in (
        "backend.routers.auth_router",
        "backend.routers.tasks_router",
        "backend.routers.life_state_router",
        "backend.services.life_state_service",
        "backend.services.life_state_decision",
        "backend.services.execution_log_service",
        "backend.services.companion_agent",
        "backend.services.task_lifecycle_service",
        "backend.services.sop_reviews",
        "backend.services.sop_engine",
        "backend.services.memory_service",
        "backend.services.schedule_version_service",
    ):
        monkeypatch.setattr(f"{mod_path}.db", test_db, raising=False)

    with TestClient(main_mod.app) as c:
        reg = c.post("/api/auth/register", json={"username": "lc_user", "password": "pw1234", "display_name": "LC"})
        assert reg.status_code == 200
        tok = reg.json()["token"]
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


def test_req1_pure_life_state_update_does_not_modify_schedule(client: TestClient):
    """Requirement 1: Reporting low energy / bad state in chat records Life State ONLY and never mutates tasks."""
    tz_name = db_mod.db.get_setting("timezone", "Asia/Shanghai")
    today_str = get_local_now(tz_name).strftime("%Y-%m-%d")

    c1 = client.post(
        "/api/tasks",
        json={
            "title": "写架构文档",
            "priority": "P0",
            "scheduled_date": today_str,
            "start_time": "10:00",
            "end_time": "11:30",
            "duration_minutes": 90,
        },
    )
    c2 = client.post(
        "/api/tasks",
        json={
            "title": "整理参考资料",
            "priority": "P2",
            "scheduled_date": today_str,
            "start_time": "15:00",
            "end_time": "16:00",
            "duration_minutes": 60,
        },
    )
    assert c1.status_code == 200 and c2.status_code == 200
    before = client.get(f"/api/tasks?scheduled_date={today_str}").json()["tasks"]
    before_snap = [(t["id"], t["status"], t["scheduled_date"], t["start_time"], t["end_time"]) for t in before]

    turn = try_handle_today_companion_turn(
        session={"id": "sess_pure_state", "draft_state": {}},
        user_text="今天有点累，状态不好，精力不够",
    )
    assert turn is not None
    assert turn["intent"] == "companion_life_state_captured"
    assert turn["companion_card"]["type"] == "life_state_captured"

    after = client.get(f"/api/tasks?scheduled_date={today_str}").json()["tasks"]
    after_snap = [(t["id"], t["status"], t["scheduled_date"], t["start_time"], t["end_time"]) for t in after]
    assert after_snap == before_snap


def test_req2_midnight_auto_expire_and_review_record(client: TestClient):
    """Requirement 2: Unstarted tasks from previous dates auto-expire to 'expired' and appear in reviews."""
    tz_name = db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    today_str = local_now.strftime("%Y-%m-%d")
    yesterday_str = (local_now.date() - timedelta(days=1)).isoformat()

    # Yesterday unstarted todo -> MUST become expired
    r_y_todo = client.post(
        "/api/tasks",
        json={
            "title": "昨日未开始任务",
            "priority": "P1",
            "scheduled_date": yesterday_str,
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
        },
    )
    # Yesterday already done -> MUST stay done
    r_y_done = client.post(
        "/api/tasks",
        json={
            "title": "昨日已完成任务",
            "priority": "P0",
            "scheduled_date": yesterday_str,
            "start_time": "14:00",
            "end_time": "15:00",
            "duration_minutes": 60,
        },
    )
    t_y_done_id = r_y_done.json()["task"]["id"]
    client.patch(
        f"/api/tasks/{t_y_done_id}",
        json={"status": "done", "progress_note": "已完成", "auto_classify_completion": False},
    )
    # Today unstarted todo -> MUST stay todo
    r_t_todo = client.post(
        "/api/tasks",
        json={
            "title": "今日待办任务",
            "priority": "P1",
            "scheduled_date": today_str,
            "start_time": "20:00",
            "end_time": "21:00",
            "duration_minutes": 60,
        },
    )
    t_y_todo_id = r_y_todo.json()["task"]["id"]
    t_t_todo_id = r_t_todo.json()["task"]["id"]

    # Calling GET /api/tasks triggers lazy midnight expiration sweep
    y_tasks = client.get(f"/api/tasks?scheduled_date={yesterday_str}").json()["tasks"]
    y_by_id = {t["id"]: t for t in y_tasks}
    assert y_by_id[t_y_todo_id]["status"] == "expired"
    assert y_by_id[t_y_done_id]["status"] == "done"

    t_tasks = client.get(f"/api/tasks?scheduled_date={today_str}").json()["tasks"]
    t_by_id = {t["id"]: t for t in t_tasks}
    assert t_by_id[t_t_todo_id]["status"] == "todo"

    # Second sweep is idempotent (0 newly expired)
    assert expire_overdue_todo_tasks() == 0

    # Dashboard metrics & Daily Joint Review via API record expired tasks
    dash_res = client.get(f"/api/dashboard?level=day&period_key={yesterday_str}")
    assert dash_res.status_code == 200
    assert dash_res.json()["metrics"]["expired_tasks"] == 1

    rev_res = client.post("/api/reviews/generate", json={"level": "day", "period_key": yesterday_str})
    assert rev_res.status_code == 200
    review = rev_res.json()["review"]
    assert "已过期" in review["markdown_content"]
    assert "昨日未开始任务" in review["markdown_content"]


def test_req3_auto_classify_deferred_done_on_timing_mismatch(client: TestClient):
    """Requirement 3: Completing a task outside its planned completion window auto-classifies as 'deferred_done'."""
    tz_name = db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    yesterday_str = (local_now.date() - timedelta(days=1)).isoformat()

    # Pure helper unit checks
    base_now = datetime(2026, 12, 24, 15, 30)
    assert is_completion_mismatched_with_plan(
        {"scheduled_date": "2026-12-24", "start_time": "14:00", "end_time": "16:00", "duration_minutes": 120},
        base_now,
    )[0] is False
    assert is_completion_mismatched_with_plan(
        {"scheduled_date": "2026-12-24", "start_time": "14:00", "end_time": "15:00", "duration_minutes": 60},
        base_now,
    )[0] is True
    assert is_completion_mismatched_with_plan(
        {"scheduled_date": "2026-12-23", "start_time": "14:00", "end_time": "15:00", "duration_minutes": 60},
        base_now,
    )[0] is True

    # API test: completing yesterday's task with status='done' auto-upgrades to 'deferred_done'
    created = client.post(
        "/api/tasks",
        json={
            "title": "补完成昨日任务",
            "priority": "P1",
            "scheduled_date": yesterday_str,
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
        },
    ).json()["task"]

    # Log actual execution time + mark done
    exec_res = client.post(
        f"/api/tasks/{created['id']}/executions",
        json={
            "entries": [
                {
                    "execution_date": local_now.strftime("%Y-%m-%d"),
                    "start_time": "10:00",
                    "end_time": "10:50",
                    "duration_minutes": 50,
                }
            ]
        },
    )
    assert exec_res.status_code == 200

    patch_res = client.patch(
        f"/api/tasks/{created['id']}",
        json={"status": "done", "progress_note": "今天上午补完了"},
    )
    assert patch_res.status_code == 200
    body = patch_res.json()
    assert body["auto_deferred_done"] is True
    assert body["task"]["status"] == "deferred_done"
    assert body["task"]["actual_duration_minutes"] == 50


def test_req4_interrupted_task_creates_continuation_at_chosen_time(client: TestClient):
    """Requirement 4: Marking a task 'interrupted' with a continuation slot atomically creates '原任务（续）'."""
    assert build_continuation_title("接口开发") == "接口开发（续）"
    assert build_continuation_title("接口开发（续）") == "接口开发（续）"

    tz_name = db_mod.db.get_setting("timezone", "Asia/Shanghai")
    today_str = get_local_now(tz_name).strftime("%Y-%m-%d")

    created = client.post(
        "/api/tasks",
        json={
            "title": "撰写核心设计稿",
            "priority": "P0",
            "scheduled_date": today_str,
            "start_time": "10:00",
            "end_time": "12:00",
            "duration_minutes": 120,
        },
    ).json()["task"]

    # Invalid continuation range (end <= start) -> 400
    bad = client.patch(
        f"/api/tasks/{created['id']}",
        json={
            "status": "interrupted",
            "progress_note": "被打断",
            "continue_date": today_str,
            "continue_start_time": "16:00",
            "continue_end_time": "15:30",
        },
    )
    assert bad.status_code == 400

    # Valid continuation slot -> marks interrupted & creates continuation task
    ok = client.patch(
        f"/api/tasks/{created['id']}",
        json={
            "status": "interrupted",
            "progress_note": "前半段完成，因临时故障中断",
            "continue_date": today_str,
            "continue_start_time": "16:00",
            "continue_end_time": "17:00",
        },
    )
    assert ok.status_code == 200
    data = ok.json()
    assert data["task"]["status"] == "interrupted"
    cont = data["continuation_task"]
    assert cont is not None
    assert cont["title"] == "撰写核心设计稿（续）"
    assert cont["priority"] == "P0"
    assert cont["scheduled_date"] == today_str
    assert (cont["start_time"], cont["end_time"]) == ("16:00", "17:00")
    assert cont["duration_minutes"] == 60
    assert cont["status"] == "todo"
