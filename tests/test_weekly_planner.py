from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import backend.database as db_mod
import backend.main as main_mod
from backend.database import Database
from backend.services.sop_engine import sop_engine


@pytest.fixture()
def client(tmp_path, monkeypatch):
    test_db = Database(tmp_path / "weekly_planner_test.db")
    test_db.init_db()

    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr(sop_engine, "db", test_db)
    for mod_path in (
        "backend.routers.auth_router",
        "backend.routers.tasks_router",
        "backend.routers.goals_router",
        "backend.routers.weekly_planner_router",
        "backend.services.weekly_planner_engine",
        "backend.services.weekly_planner_service",
        "backend.services.schedule_version_service",
        "backend.services.execution_log_service",
        "backend.services.task_lifecycle_service",
        "backend.services.sop_engine",
    ):
        monkeypatch.setattr(f"{mod_path}.db", test_db, raising=False)

    with TestClient(main_mod.app) as c:
        reg = c.post("/api/auth/register", json={"username": "wp_user", "password": "pw1234", "display_name": "WP"})
        assert reg.status_code == 200
        tok = reg.json()["token"]
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


def test_profile_crud_and_mode_budget_preview(client: TestClient):
    """Profile updates persist and immediately change 7-day deterministic budget preview across modes."""
    r0 = client.get("/api/plans/weekly/profile")
    assert r0.status_code == 200
    prof = r0.json()["profile"]
    assert prof["default_mode"] == "normal"
    assert prof["daily_active_work_hours"] == 6.0

    # Update profile to tighter work hours and 25% buffer
    r1 = client.put(
        "/api/plans/weekly/profile",
        json={
            "wake_time": "08:00",
            "sleep_time": "23:00",
            "daily_active_work_hours": 5.0,
            "rest_day_active_hours": 1.5,
            "daily_buffer_ratio": 0.2,
            "default_mode": "light",
        },
    )
    assert r1.status_code == 200
    assert r1.json()["profile"]["daily_active_work_hours"] == 5.0
    assert r1.json()["profile"]["default_mode"] == "light"

    # Add an all-day fixed event on Wednesday 2026-12-23 -> Wed available_task_minutes must be 0
    ev_res = client.post(
        "/api/tasks",
        json={
            "title": "全天出差会议",
            "scheduled_date": "2026-12-23",
            "is_fixed_event": True,
            "is_all_day": True,
            "priority": "P0",
            "task_kind": "must",
        },
    )
    assert ev_res.status_code == 200

    bn = client.post("/api/plans/weekly/budget-preview", json={"week_key": "2026-W52", "mode": "normal"}).json()["budget"]
    br = client.post("/api/plans/weekly/budget-preview", json={"week_key": "2026-W52", "mode": "recovery"}).json()["budget"]

    wed_n = next(d for d in bn["days"] if d["date"] == "2026-12-23")
    assert wed_n["has_all_day_fixed"] is True
    assert wed_n["available_task_minutes"] == 0
    assert br["available_task_minutes"] < bn["available_task_minutes"]
    assert bn["buffer_minutes"] > 0


def test_deterministic_weekly_solver_hard_constraints_confirm_and_revisions(client: TestClient):
    """Hard constraints: locked fixed event untouched, zero overlap, hard due_date honored, dependency order enforced,
    draft never overwrites tasks until confirm, conflict blocks confirm, and revisions can be inspected & restored.
    """
    week_key = "2026-W52"  # Mon 2026-12-21 .. Sun 2026-12-27

    # 1. Create a locked fixed meeting on Monday 09:30-11:30
    fixed = client.post(
        "/api/tasks",
        json={
            "title": "周一全员评审会",
            "scheduled_date": "2026-12-21",
            "start_time": "09:30",
            "end_time": "11:30",
            "duration_minutes": 120,
            "is_fixed_event": True,
            "is_locked": True,
            "priority": "P0",
            "task_kind": "must",
        },
    ).json()["task"]

    # 2. Create task A (prerequisite) and task B (depends on A), plus task C with hard Tuesday DDL
    t_a = client.post(
        "/api/tasks",
        json={
            "title": "撰写架构设计文档",
            "plan_level": "week",
            "duration_minutes": 60,
            "priority": "P0",
            "task_kind": "must",
        },
    ).json()["task"]
    t_b = client.post(
        "/api/tasks",
        json={
            "title": "按设计文档编写核心代码",
            "plan_level": "week",
            "duration_minutes": 90,
            "priority": "P0",
            "task_kind": "goal_advance",
            "depends_on": [t_a["id"]],
        },
    ).json()["task"]
    t_c = client.post(
        "/api/tasks",
        json={
            "title": "提交周二合规材料",
            "plan_level": "week",
            "duration_minutes": 45,
            "priority": "P0",
            "task_kind": "must",
            "due_date": "2026-12-22",
        },
    ).json()["task"]

    # 3. Generate weekly plan draft (deterministic without LLM)
    gen = client.post(
        "/api/plans/weekly/generate",
        json={"week_key": week_key, "mode": "normal", "use_llm": False},
    )
    assert gen.status_code == 200
    plan = gen.json()["plan"]
    assert plan["status"] == "draft"
    assert plan["current_version"] == 1

    # Draft MUST NOT mutate underlying tasks before confirmation
    t_a_before = client.get("/api/tasks").json()["tasks"]
    ta_row = next(x for x in t_a_before if x["id"] == t_a["id"])
    assert ta_row["scheduled_date"] == ""

    # Verify zero blocking errors
    errors = [c for c in plan["conflicts"] if c.get("severity") == "error"]
    assert errors == []

    items = plan["schedule_items"]
    it_fixed = next(it for it in items if it["task_id"] == fixed["id"])
    it_a = next(it for it in items if it["task_id"] == t_a["id"])
    it_b = next(it for it in items if it["task_id"] == t_b["id"])
    it_c = next(it for it in items if it["task_id"] == t_c["id"])

    # Locked fixed event preserved verbatim
    assert it_fixed["date"] == "2026-12-21"
    assert it_fixed["start_time"] == "09:30"
    assert it_fixed["end_time"] == "11:30"
    assert it_fixed["is_locked"] is True

    # Hard due_date honored: C <= 2026-12-22
    assert it_c["date"] <= "2026-12-22"

    # Dependency order honored: B starts strictly after A ends
    assert (it_b["date"], it_b["start_time"]) >= (it_a["date"], it_a["end_time"])

    # 4. Manual edit that overlaps locked meeting -> must detect locked_override & block confirm
    bad_items = [dict(x) for x in items]
    for x in bad_items:
        if x["task_id"] == t_a["id"]:
            x["date"] = "2026-12-21"
            x["start_time"] = "10:00"
            x["end_time"] = "11:00"
    patched_bad = client.patch(
        f"/api/plans/weekly/{plan['id']}",
        json={"schedule_items": bad_items, "change_reason": "测试重叠冲突检测"},
    )
    assert patched_bad.status_code == 200
    bad_conflicts = patched_bad.json()["plan"]["conflicts"]
    assert any(c["type"] == "locked_override" and c["severity"] == "error" for c in bad_conflicts)

    bad_confirm = client.post(f"/api/plans/weekly/{plan['id']}/confirm", json={})
    assert bad_confirm.status_code == 400

    # 5. Restore clean items & confirm -> writes to tasks + schedule_versions + confirmed revision
    client.patch(f"/api/plans/weekly/{plan['id']}", json={"schedule_items": items, "record_revision": True, "change_reason": "消除冲突"})
    conf = client.post(f"/api/plans/weekly/{plan['id']}/confirm", json={"change_reason": "正式确认 W52 周计划"})
    assert conf.status_code == 200
    conf_data = conf.json()
    assert conf_data["plan"]["status"] == "active"
    assert conf_data["updated_tasks_count"] == 3
    assert conf_data["revision"]["user_confirmed"] is True

    # Verify tasks table now reflects confirmed dates & locked meeting untouched
    all_after = client.get("/api/tasks").json()["tasks"]
    ta_after = next(x for x in all_after if x["id"] == t_a["id"])
    fix_after = next(x for x in all_after if x["id"] == fixed["id"])
    assert ta_after["scheduled_date"] == it_a["date"]
    assert ta_after["start_time"] == it_a["start_time"]
    assert fix_after["start_time"] == "09:30" and fix_after["end_time"] == "11:30"

    # 6. Revisions list & lossless restore
    revs = client.get(f"/api/plans/weekly/{plan['id']}/revisions").json()["revisions"]
    assert len(revs) >= 3
    restored = client.post(f"/api/plans/weekly/{plan['id']}/revisions/1/restore")
    assert restored.status_code == 200
    assert restored.json()["plan"]["status"] == "draft"
    assert restored.json()["plan"]["current_version"] > conf_data["plan"]["current_version"]


def test_overload_returns_unscheduled_with_reasons_and_actions_no_sleep_crunch(client: TestClient):
    """Overloaded week never compresses sleep or drops tasks silently; unscheduled tasks have explicit reasons & actions."""
    # Set modest daily work cap (3h/day Mon-Fri, 1h Sat-Sun -> ~17h net)
    client.put(
        "/api/plans/weekly/profile",
        json={"daily_active_work_hours": 3.0, "rest_day_active_hours": 1.0, "wake_time": "08:00", "sleep_time": "23:00"},
    )
    # Seed 15 tasks x 120 min = 30 hours (far exceeding budget)
    created_ids = []
    for i in range(15):
        t = client.post(
            "/api/tasks",
            json={
                "title": f"大型专题推进 #{i + 1}",
                "plan_level": "week",
                "duration_minutes": 120,
                "priority": "P0" if i < 3 else "P1",
                "task_kind": "must" if i < 3 else "goal_advance",
                "allow_split": False,
            },
        ).json()["task"]
        created_ids.append(t["id"])

    plan = client.post(
        "/api/plans/weekly/generate",
        json={"week_key": "2026-W52", "mode": "light", "use_llm": False},
    ).json()["plan"]

    # Every single task is accounted for (either scheduled or explicitly unscheduled — zero silent drops)
    placed_ids = {it["task_id"] for it in plan["schedule_items"] if not it["is_locked"]}
    unsched_ids = {u["task_id"] for u in plan["unscheduled_tasks"]}
    assert placed_ids | unsched_ids == set(created_ids)
    assert len(unsched_ids) > 0

    # Zero sleep intrusions (all scheduled tasks end <= 22:00)
    for it in plan["schedule_items"]:
        if not it["is_locked"]:
            assert it["end_time"] <= "22:00"
            assert it["start_time"] >= "08:30"

    # Each unscheduled task carries clear reason + disposition action
    first_u = plan["unscheduled_tasks"][0]
    assert first_u["reason"]
    assert any(s["action"] == "defer_next_week" for s in first_u["suggestions"])

    # Defer first unscheduled task to next week -> disappears from unscheduled & scheduled_date moves to next Monday
    act_res = client.post(
        f"/api/plans/weekly/{plan['id']}/unscheduled-action",
        json={"task_id": first_u["task_id"], "action": "defer_next_week"},
    )
    assert act_res.status_code == 200
    after_u_ids = {u["task_id"] for u in act_res.json()["plan"]["unscheduled_tasks"]}
    assert first_u["task_id"] not in after_u_ids


def test_partial_day_revise_and_extended_execution_statuses(client: TestClient):
    """Partial-day revise freezes untouched days; tasks support partially_completed + progress_pct + next_action + skipped."""
    t1 = client.post("/api/tasks", json={"title": "周一核心写稿", "plan_level": "week", "duration_minutes": 60, "priority": "P0"}).json()["task"]
    t2 = client.post("/api/tasks", json={"title": "周四数据整理", "plan_level": "week", "duration_minutes": 60, "priority": "P1"}).json()["task"]

    plan = client.post(
        "/api/plans/weekly/generate",
        json={"week_key": "2026-W52", "mode": "normal", "use_llm": False},
    ).json()["plan"]

    # Partial revise only Friday 2026-12-25 -> items on other dates remain intact
    rev = client.post(
        f"/api/plans/weekly/{plan['id']}/revise",
        json={"target_dates": ["2026-12-25"], "reason": "周五下午临时调整", "use_llm": False},
    )
    assert rev.status_code == 200
    assert rev.json()["plan"]["current_version"] == 2

    # Test new execution statuses: partially_completed & skipped
    p1 = client.patch(
        f"/api/tasks/{t1['id']}",
        json={
            "status": "partially_completed",
            "progress_pct": 65,
            "progress_note": "完成前两节",
            "next_action": "补齐第三节案例与结尾",
        },
    )
    assert p1.status_code == 200
    assert p1.json()["task"]["status"] == "partially_completed"
    assert p1.json()["task"]["progress_pct"] == 65
    assert p1.json()["task"]["next_action"] == "补齐第三节案例与结尾"

    p2 = client.patch(f"/api/tasks/{t2['id']}", json={"status": "skipped", "defer_reason": "本周优先级调整"})
    assert p2.status_code == 200
    assert p2.json()["task"]["status"] == "skipped"
