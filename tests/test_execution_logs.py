"""Unit & integration tests for Actual Execution Time (`task_execution_logs`)."""

from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

import backend.database as db_mod
import backend.main as main_mod
from backend.database import Database, utc_now_iso
from backend.services.sop_engine import sop_engine


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    """Run each test against a clean temporary SQLite database."""
    test_db = Database(tmp_path / "exec_logs_test.db")
    test_db.init_db()

    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr(sop_engine, "db", test_db)
    for mod_path in (
        "backend.routers.auth_router",
        "backend.routers.tasks_router",
        "backend.routers.sync_router",
        "backend.services.execution_log_service",
        "backend.services.focus_service",
        "backend.services.sop_reviews",
        "backend.services.sop_engine",
        "backend.services.growth_service",
        "backend.services.companion_agent",
        "backend.services.cloud_sync_service",
        "backend.services.memory_service",
        "backend.services.schedule_version_service",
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
    status: str = "todo",
    goal_id: str | None = None,
) -> dict:
    now = utc_now_iso()
    with test_db.session() as conn:
        conn.execute(
            """
            INSERT INTO tasks (
                id, title, scheduled_date, start_time, end_time,
                duration_minutes, priority, status, goal_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'P1', ?, ?, ?, ?)
            """,
            (task_id, title, scheduled_date, start_time, end_time, duration_minutes, status, goal_id, now, now),
        )
    return {
        "id": task_id,
        "title": title,
        "scheduled_date": scheduled_date,
        "start_time": start_time,
        "end_time": end_time,
        "duration_minutes": duration_minutes,
        "status": status,
    }


def test_multi_segment_past_date_and_cross_midnight(isolated_env):
    from backend.services.execution_log_service import (
        create_execution_logs,
        delete_execution_log,
        list_execution_logs_by_range,
        list_task_execution_logs,
        update_execution_log,
    )

    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    two_weeks_ago = (date.today() - timedelta(days=14)).isoformat()
    _seed_task(isolated_env, "t-multi", "速写与临摹练习", today, "10:00", "11:00", 60)

    # 1. Create multiple segments spanning past dates + today + cross-midnight
    res = create_execution_logs(
        "t-multi",
        [
            {"execution_date": two_weeks_ago, "start_time": "20:00", "end_time": "20:45", "note": "两周前补录"},
            {"execution_date": yesterday, "start_time": "23:30", "end_time": "00:25", "note": "跨午夜赶图"},
            {"execution_date": today, "start_time": "10:20", "end_time": "11:00", "note": "上午收尾"},
        ],
    )
    assert len(res["created"]) == 3
    assert res["created"][1]["duration_minutes"] == 55
    assert res["created"][1]["crosses_midnight"] is True
    assert res["summary"]["actual_duration_minutes"] == 45 + 55 + 40
    assert res["summary"]["execution_logs_count"] == 3
    assert res["summary"]["variance_minutes"] == 80  # 140 - 60

    # 2. Strict per-date range query only returns segments on that exact execution_date
    today_logs = list_execution_logs_by_range(today, today)
    assert len(today_logs) == 1
    assert today_logs[0]["execution_date"] == today
    assert today_logs[0]["duration_minutes"] == 40
    assert today_logs[0]["task_title"] == "速写与临摹练习"

    # 3. Inline edit changes duration cleanly
    seg_id = res["created"][2]["id"]
    upd = update_execution_log("t-multi", seg_id, {"start_time": "10:15", "end_time": "11:15", "note": "延长到 1h"})
    assert upd["log"]["duration_minutes"] == 60
    assert upd["summary"]["actual_duration_minutes"] == 45 + 55 + 60

    # 4. Soft delete removes segment from summary
    del_res = delete_execution_log("t-multi", res["created"][0]["id"])
    assert del_res["summary"]["execution_logs_count"] == 2
    assert del_res["summary"]["actual_duration_minutes"] == 55 + 60
    assert len(list_task_execution_logs("t-multi")["execution_logs"]) == 2


def test_soft_overlap_warning_allows_saving(isolated_env):
    from backend.services.execution_log_service import create_execution_logs

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-a", "听播客", today, "09:00", "10:00", 60)
    _seed_task(isolated_env, "t-b", "慢跑热身", today, "09:00", "10:00", 60)

    r1 = create_execution_logs("t-a", [{"execution_date": today, "start_time": "09:00", "end_time": "10:00"}])
    assert r1["overlap_warnings"] == []

    # Overlapping segment on another task should still save AND report a soft warning
    r2 = create_execution_logs("t-b", [{"execution_date": today, "start_time": "09:20", "end_time": "09:50"}])
    assert len(r2["created"]) == 1
    assert len(r2["overlap_warnings"]) == 1
    assert "听播客" in r2["overlap_warnings"][0]["message"]


def test_focus_clock_auto_capture_and_dedup(isolated_env):
    from backend.services.execution_log_service import list_task_execution_logs, record_focus_session_execution_log
    from backend.services.focus_service import finish_focus_session, start_focus_session

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-focus", "核心架构文档", today, "14:00", "15:00", 60)

    started = start_focus_session(task_id="t-focus", task_title="核心架构文档", mode="pomodoro", planned_minutes=25)
    sess = started["focus_session"]
    fin_out = finish_focus_session(sess["id"], elapsed_seconds_override=1500, cancel=False, reflection_note="专注顺利")
    finished = fin_out["focus_session"]
    assert finished is not None

    summary = list_task_execution_logs("t-focus")
    assert summary["execution_logs_count"] == 1
    assert summary["actual_duration_minutes"] == 25
    assert summary["execution_logs"][0]["source"] == "focus_clock"
    assert summary["execution_logs"][0]["focus_session_id"] == sess["id"]

    # Calling hook again with same focus_session_id must deduplicate
    with isolated_env.session() as conn:
        dup = record_focus_session_execution_log(
            conn,
            task_id="t-focus",
            focus_session_id=sess["id"],
            started_at_iso=finished["started_at"],
            ended_at_iso=finished["ended_at"],
            actual_minutes=25.0,
        )
    assert dup is None
    assert list_task_execution_logs("t-focus")["execution_logs_count"] == 1

    # Cancelled focus session must NOT create an execution log
    started2 = start_focus_session(task_id="t-focus", task_title="核心架构文档", mode="pomodoro", planned_minutes=25)
    finish_focus_session(started2["focus_session"]["id"], elapsed_seconds_override=300, cancel=True)
    assert list_task_execution_logs("t-focus")["execution_logs_count"] == 1


def test_analytics_cross_day_attribution_and_legacy_fallback(isolated_env):
    from backend.services.execution_log_service import create_execution_logs

    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()

    # Task 1 scheduled today (planned 60m), executed 35m yesterday + 50m today (actual total 85m)
    _seed_task(isolated_env, "t-cross", "项目评审准备", today, "10:00", "11:00", 60, status="done")
    create_execution_logs(
        "t-cross",
        [
            {"execution_date": yesterday, "start_time": "21:00", "end_time": "21:35"},
            {"execution_date": today, "start_time": "10:10", "end_time": "11:00"},
        ],
    )
    # Task 2 legacy done task today with 0 execution logs (planned 40m -> fallback 40m)
    _seed_task(isolated_env, "t-legacy", "老任务无实录", today, "15:00", "15:40", 40, status="done")

    # Query ONLY today -> today's focus_minutes = 50 (logged today) + 40 (legacy fallback) = 90
    m_today = sop_engine.compute_dashboard_metrics(level="day", period_key=today)
    assert m_today["focus_minutes"] == 90
    ea = m_today["execution_analytics"]
    assert ea["logged_minutes"] == 50
    assert ea["logged_segments"] == 1
    assert ea["logged_task_count"] == 1
    # Task 1 planned=60 vs actual(all logs)=85 -> accuracy = round((1 - 25/60)*100, 1) = 58.3%
    assert ea["estimation_accuracy_pct"] == 58.3

    # Query ONLY yesterday -> yesterday gets strictly its 35m segment!
    m_yest = sop_engine.compute_dashboard_metrics(level="day", period_key=yesterday)
    assert m_yest["focus_minutes"] == 35
    assert m_yest["execution_analytics"]["logged_minutes"] == 35
    assert m_yest["execution_analytics"]["logged_segments"] == 1


def test_growth_uses_actual_execution_hours(isolated_env):
    from backend.services.execution_log_service import create_execution_logs
    from backend.services.growth_service import get_growth_overview

    today = date.today().isoformat()
    now = utc_now_iso()
    with isolated_env.session() as conn:
        conn.execute(
            """
            INSERT INTO goals (id, title, level, period_key, status, progress, tag, created_at, updated_at)
            VALUES ('g-art', '年度绘画突破', 'year', '2026', 'active', 20, '绘画', ?, ?)
            """,
            (now, now),
        )
    _seed_task(isolated_env, "t-art", "人体速写", today, "09:00", "09:30", 30, status="in_progress", goal_id="g-art")
    # Even while task is still in_progress, actual logged 120m counts toward real focus hours!
    create_execution_logs(
        "t-art",
        [
            {"execution_date": today, "start_time": "09:00", "end_time": "10:00"},
            {"execution_date": today, "start_time": "14:00", "end_time": "15:00"},
        ],
    )
    profile = get_growth_overview()
    assert profile["summary"]["total_focus_hours"] == 2.0
    branches = profile.get("branches") or []
    art_branch = next((b for b in branches if b["tag"] == "绘画"), None)
    assert art_branch is not None
    assert art_branch["focus_hours"] == 2.0


def test_companion_agent_natural_language_logging(isolated_env):
    from backend.services.companion_agent import try_handle_today_companion_turn
    from backend.services.execution_log_service import list_task_execution_logs, parse_natural_execution_segments

    now_dt = datetime.now()
    today = now_dt.strftime("%Y-%m-%d")
    yesterday = (now_dt - timedelta(days=1)).strftime("%Y-%m-%d")
    _seed_task(isolated_env, "t-nl", "写周报", today, "16:00", "17:00", 60, status="in_progress")

    segs = parse_natural_execution_segments("昨晚 21:00-21:40 和今天 10:15-11:00 推进了写周报", now_dt)
    assert len(segs) == 2
    assert segs[0]["execution_date"] == yesterday
    assert segs[0]["start_time"] == "21:00"
    assert segs[0]["end_time"] == "21:40"
    assert segs[1]["execution_date"] == today
    assert segs[1]["start_time"] == "10:15"
    assert segs[1]["end_time"] == "11:00"

    handled = try_handle_today_companion_turn(
        session={"id": "sess-nl", "draft_state": {}},
        user_text="昨晚 21:00-21:40 和今天 10:15-11:00 推进了写周报",
    )
    assert handled is not None
    assert handled["intent"] == "companion_execution_logged"
    assert handled["companion_card"]["type"] == "execution_logged"
    assert handled["companion_card"]["summary"]["actual_duration_minutes"] == 40 + 45
    assert list_task_execution_logs("t-nl")["execution_logs_count"] == 2


def test_cloud_sync_includes_task_execution_logs(isolated_env):
    from backend.services.cloud_sync_service import (
        export_workspace_snapshot,
        get_local_workspace_counts,
        merge_workspace_snapshot,
    )
    from backend.services.execution_log_service import create_execution_logs, list_task_execution_logs

    today = date.today().isoformat()
    _seed_task(isolated_env, "t-sync", "云同步验证任务", today, "09:00", "10:00", 60)
    create_execution_logs("t-sync", [{"execution_date": today, "start_time": "09:05", "end_time": "09:50"}])

    counts = get_local_workspace_counts()
    assert counts["task_execution_logs"] == 1

    snap = export_workspace_snapshot()
    assert len(snap["data"]["task_execution_logs"]) == 1

    # Simulate pulling a remote snapshot with an additional segment
    remote_seg = dict(snap["data"]["task_execution_logs"][0])
    remote_seg["id"] = "exl-remote-001"
    remote_seg["start_time"] = "14:00"
    remote_seg["end_time"] = "14:30"
    remote_seg["duration_minutes"] = 30
    remote_snap = {"data": {"task_execution_logs": [remote_seg]}}
    merge_res = merge_workspace_snapshot(remote_snap)
    assert merge_res["tables"].get("task_execution_logs", 0) >= 1
    assert list_task_execution_logs("t-sync")["actual_duration_minutes"] == 45 + 30


def test_tasks_router_execution_endpoints(isolated_env):
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()

    client = TestClient(main_mod.app)
    # Register & login
    reg = client.post(
        "/api/auth/register",
        json={"username": "exec_tester", "password": "secret123", "display_name": "Exec Tester"},
    )
    assert reg.status_code == 200
    token = reg.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    # Create task via API
    ct = client.post(
        "/api/tasks",
        json={
            "title": "API 实际时间测试",
            "scheduled_date": today,
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
            "priority": "P1",
        },
        headers=headers,
    )
    assert ct.status_code == 200
    task_obj = ct.json()["task"]
    tid = task_obj["id"]
    assert task_obj["actual_duration_minutes"] == 0

    # Add two segments (yesterday + today)
    p1 = client.post(
        f"/api/tasks/{tid}/executions",
        json={"execution_date": yesterday, "start_time": "21:10", "end_time": "21:45", "note": "昨夜起稿"},
        headers=headers,
    )
    assert p1.status_code == 200
    assert p1.json()["summary"]["actual_duration_minutes"] == 35

    p2 = client.post(
        f"/api/tasks/{tid}/executions",
        json={"execution_date": today, "start_time": "10:20", "end_time": "11:10", "note": "今晨完善"},
        headers=headers,
    )
    assert p2.status_code == 200
    assert p2.json()["summary"]["actual_duration_minutes"] == 85
    assert p2.json()["summary"]["execution_logs_count"] == 2
    log2_id = p2.json()["created"][0]["id"]

    # GET /api/tasks?scheduled_date=today should include aggregated actual_duration_minutes & execution_logs
    lt = client.get(f"/api/tasks?scheduled_date={today}", headers=headers)
    assert lt.status_code == 200
    task_item = next(x for x in lt.json()["tasks"] if x["id"] == tid)
    assert task_item["actual_duration_minutes"] == 85
    assert task_item["execution_logs_count"] == 2

    # GET /api/executions?date=today should strictly return ONLY today's segment
    ex_today = client.get(f"/api/executions?date={today}", headers=headers)
    assert ex_today.status_code == 200
    assert ex_today.json()["total_minutes"] == 50
    assert len(ex_today.json()["executions"]) == 1

    # PATCH & DELETE segment
    upd = client.patch(
        f"/api/tasks/{tid}/executions/{log2_id}",
        json={"start_time": "10:00", "end_time": "11:00"},
        headers=headers,
    )
    assert upd.status_code == 200
    assert upd.json()["summary"]["actual_duration_minutes"] == 95

    rm = client.delete(f"/api/tasks/{tid}/executions/{log2_id}", headers=headers)
    assert rm.status_code == 200
    assert rm.json()["summary"]["actual_duration_minutes"] == 35
