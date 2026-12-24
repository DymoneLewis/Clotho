from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.database import Database
from backend.main import app
from backend.services.llm_router import LLMResponse, extract_json_payload
from backend.services.notion_sync import format_notion_date_property
from backend.services.sop_engine import validate_and_fix_schedule


@pytest.fixture()
def client(tmp_path: Path, monkeypatch):
    test_db_path = tmp_path / "test_temposop.db"
    test_db = Database(test_db_path)
    test_db.init_db()

    # Point global singletons to isolated test DB
    import backend.database as db_mod
    import backend.main as main_mod
    import backend.routers.analytics_router as ar_mod
    import backend.routers.auth_router as auth_mod
    import backend.routers.planning_router as pr_mod
    import backend.routers.providers_router as prov_mod
    import backend.services.agent_chat_service as ag_mod
    import backend.services.backup_service as bkp_mod
    import backend.services.crypto_vault as cv_mod
    import backend.services.export_service as exp_mod
    import backend.services.growth_service as gr_mod
    import backend.services.integrations_service as int_mod
    import backend.services.llm_router as lr_mod
    import backend.services.notifier as ntf_mod
    import backend.services.notion_sync as ns_mod
    import backend.services.scheduler as sch_mod
    import backend.services.security as sec_mod
    import backend.services.sop_engine as se_mod
    import backend.services.trash_service as trash_mod

    for mod in (db_mod, main_mod, ar_mod, auth_mod, pr_mod, prov_mod, sch_mod, gr_mod):
        monkeypatch.setattr(mod, "db", test_db)
    monkeypatch.setattr(lr_mod.llm_router, "db", test_db)
    monkeypatch.setattr(se_mod.sop_engine, "db", test_db)
    monkeypatch.setattr(ns_mod.notion_sync, "db", test_db)
    monkeypatch.setattr(ntf_mod.notifier, "db", test_db)
    monkeypatch.setattr(cv_mod.crypto_vault, "db", test_db)
    monkeypatch.setattr(bkp_mod.backup_service, "db", test_db)
    monkeypatch.setattr(exp_mod.export_service, "db", test_db)
    monkeypatch.setattr(int_mod.integrations_service, "db", test_db)
    monkeypatch.setattr(trash_mod.trash_service, "db", test_db)
    monkeypatch.setattr(ag_mod.agent_chat_service, "db", test_db)
    cv_mod.crypto_vault._cache.clear()
    sec_mod.security_guard.reset()
    sec_mod.security_guard.enabled_in_tests = False

    with TestClient(app) as tc:
        # Login and attach bearer token
        resp = tc.post("/api/auth/login", json={"password": "tempo1234"})
        assert resp.status_code == 200
        token = resp.json()["token"]
        tc.headers.update({"Authorization": f"Bearer {token}"})
        yield tc


def test_extract_json_payload_variants():
    assert extract_json_payload('{"a": 1}') == {"a": 1}
    fenced = '好的，以下是计划：\n```json\n{"title": "测试", "tasks": []}\n```'
    assert extract_json_payload(fenced)["title"] == "测试"


def test_notion_date_property_for_calendar():
    dt_prop = format_notion_date_property("2026-12-02", "09:30", "11:00", "Asia/Shanghai")
    assert dt_prop == {
        "start": "2026-12-02T09:30:00+08:00",
        "end": "2026-12-02T11:00:00+08:00",
    }
    day_only = format_notion_date_property("2026-12-02")
    assert day_only == {"start": "2026-12-02"}


def test_validate_and_fix_schedule_protects_p0_and_locked():
    locked = [
        {"id": "l1", "title": "固定周会", "priority": "P0", "start_time": "14:00", "end_time": "15:00", "duration_minutes": 60, "is_locked": 1}
    ]
    # Woke up late: window is 11:00 - 16:00 (with lunch 12:00-13:30 and locked meeting 14:00-15:00 -> only 2h non-lunch)
    movable = [
        {"id": "t1", "title": "P0 核心架构评审", "priority": "P0", "start_time": "09:00", "end_time": "10:30", "duration_minutes": 90},
        {"id": "t2", "title": "P1 写周报", "priority": "P1", "start_time": "11:00", "end_time": "12:00", "duration_minutes": 60},
        {"id": "t3", "title": "P2 整理收藏夹", "priority": "P2", "start_time": "15:00", "end_time": "16:30", "duration_minutes": 90},
    ]
    kept, overflow, warnings = validate_and_fix_schedule(
        kept_tasks=movable,
        locked_tasks=locked,
        window_start="11:00",
        window_end="16:00",
        lunch_start="12:00",
        lunch_end="13:30",
        target_date="2026-12-02",
    )
    kept_ids = {t["id"] for t in kept}
    assert "l1" in kept_ids
    assert "t1" in kept_ids  # P0 must survive
    assert any(t["id"] == "t3" for t in overflow)  # P2 overflows cleanly
    # Verify locked event kept its exact slot
    locked_after = next(t for t in kept if t["id"] == "l1")
    assert locked_after["start_time"] == "14:00" and locked_after["end_time"] == "15:00"


def test_provider_hot_swap_and_routing(client: TestClient):
    r1 = client.post(
        "/api/providers",
        json={
            "name": "主力 Claude",
            "provider_type": "anthropic",
            "model_name": "claude-sonnet-4-20250514",
            "api_key": "sk-ant-secret-1234567890",
            "is_default": True,
        },
    )
    assert r1.status_code == 200
    p1 = r1.json()["provider"]
    assert p1["is_default"] is True
    assert p1["has_api_key"] is True
    assert "123456" not in p1["api_key_masked"]

    r2 = client.post(
        "/api/providers",
        json={
            "name": "快速 DeepSeek",
            "provider_type": "deepseek",
            "model_name": "deepseek-chat",
            "api_key": "sk-ds-9999999999",
            "is_default": False,
        },
    )
    assert r2.status_code == 200
    p2 = r2.json()["provider"]

    # Configure role-based model routing
    rt = client.put(
        "/api/providers/routing/config",
        json={
            "default_provider_id": p1["id"],
            "planning_provider_id": p1["id"],
            "reschedule_provider_id": p2["id"],
        },
    )
    assert rt.status_code == 200

    from backend.services.llm_router import llm_router

    assert llm_router.resolve_provider("planning")["id"] == p1["id"]
    assert llm_router.resolve_provider("reschedule")["id"] == p2["id"]


def test_end_to_end_draft_comment_revise_approve_and_reschedule(client: TestClient):
    # 1. Mock LLM replies for draft generation, revision, reschedule, and review
    v1_payload = {
        "title": "2027-01-05 每日执行草案",
        "summary": "聚焦核心方案并留足缓冲",
        "markdown": "# 明日计划 v1\n- P0 完成需求文档\n- P2 整理资料",
        "goals": [{"title": "1月交付 SOP 1.0", "description": "完成上线", "level": "month", "period_key": "2027-01"}],
        "tasks": [
            {
                "title": "完成核心需求文档",
                "priority": "P0",
                "scheduled_date": "2027-01-05",
                "start_time": "09:30",
                "end_time": "11:30",
                "duration_minutes": 120,
                "goal_title": "1月交付 SOP 1.0",
            },
            {
                "title": "整理参考资料",
                "priority": "P2",
                "scheduled_date": "2027-01-05",
                "start_time": "14:00",
                "end_time": "15:30",
                "duration_minutes": 90,
            },
        ],
    }

    v2_payload = {
        "title": "2027-01-05 每日执行草案",
        "summary": "已按评论将核心文档提前到 09:00 并压缩资料整理时间",
        "diff_notes": "1. 按你的评论将核心文档调整为 09:00-11:00\n2. 资料整理压缩至 45 分钟",
        "markdown": "# 明日计划 v2\n- P0 完成需求文档 (09:00-11:00)\n- P2 整理资料 (14:00-14:45)",
        "goals": v1_payload["goals"],
        "tasks": [
            {
                "title": "完成核心需求文档",
                "priority": "P0",
                "scheduled_date": "2027-01-05",
                "start_time": "09:00",
                "end_time": "11:00",
                "duration_minutes": 120,
                "goal_title": "1月交付 SOP 1.0",
            },
            {
                "title": "整理参考资料",
                "priority": "P2",
                "scheduled_date": "2027-01-05",
                "start_time": "14:00",
                "end_time": "14:45",
                "duration_minutes": 45,
            },
        ],
    }

    mock_chat = AsyncMock(
        side_effect=[
            LLMResponse(json.dumps(v1_payload, ensure_ascii=False), "openai/gpt-4o", "Test", "openai", 100, {}),
            LLMResponse(json.dumps(v2_payload, ensure_ascii=False), "openai/gpt-4o", "Test", "openai", 100, {}),
        ]
    )

    with patch("backend.services.llm_router.llm_router.chat", mock_chat):
        # Generate v1
        gen_res = client.post("/api/drafts/generate", json={"level": "day", "period_key": "2027-01-05"})
        assert gen_res.status_code == 200
        draft_id = gen_res.json()["draft"]["id"]
        assert gen_res.json()["draft"]["current_version"] == 1

        # Revise with user comment -> v2
        rev_res = client.post(
            f"/api/drafts/{draft_id}/revise",
            json={"comment": "把核心需求文档提前到 9 点，资料整理压缩到 45 分钟"},
        )
        assert rev_res.status_code == 200
        revised = rev_res.json()["draft"]
        assert revised["current_version"] == 2
        assert revised["comments"][0]["resolved"] is True
        assert "09:00-11:00" in revised["latest_version"]["diff_notes"]

        # Approve & materialize
        app_res = client.post(f"/api/drafts/{draft_id}/approve")
        assert app_res.status_code == 200
        assert len(app_res.json()["created_goals"]) == 1
        assert len(app_res.json()["created_tasks"]) == 2

    # Verify tasks materialized
    tasks = client.get("/api/tasks?scheduled_date=2027-01-05").json()["tasks"]
    assert len(tasks) == 2
    p0_task = next(t for t in tasks if t["priority"] == "P0")
    p2_task = next(t for t in tasks if t["priority"] == "P2")

    # 2. Simulate waking up late -> dynamic reschedule
    resched_llm_json = {
        "rationale": "起晚 2 小时，将 P0 移至 11:00-13:00 确保完成，P2 顺延至次日。",
        "kept_tasks": [
            {
                "id": p0_task["id"],
                "title": p0_task["title"],
                "priority": "P0",
                "start_time": "11:00",
                "end_time": "13:00",
                "duration_minutes": 120,
                "note": "优先保障 P0",
            }
        ],
        "deferred_tasks": [
            {
                "id": p2_task["id"],
                "title": p2_task["title"],
                "priority": "P2",
                "defer_to_date": "2027-01-06",
                "defer_reason": "今早起晚压缩时间",
            }
        ],
    }

    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(resched_llm_json, ensure_ascii=False), "deepseek/deepseek-chat", "DS", "deepseek", 80, {})),
    ):
        prop_res = client.post(
            "/api/reschedule/propose",
            json={"situation": "今早起晚 2 小时", "target_date": "2027-01-05", "new_start_time": "11:00"},
        )
        assert prop_res.status_code == 200
        proposal = prop_res.json()["proposal"]
        assert len(proposal["after_tasks"]) == 1
        assert len(proposal["deferred_tasks"]) == 1

        apply_res = client.post(
            "/api/reschedule/apply",
            json={"after_tasks": proposal["after_tasks"], "deferred_tasks": proposal["deferred_tasks"]},
        )
        assert apply_res.status_code == 200
        assert apply_res.json()["updated_count"] == 2

    # Mark P0 done and check Dashboard KPIs
    client.patch(f"/api/tasks/{p0_task['id']}", json={"status": "done"})
    dash = client.get("/api/dashboard?level=month&period_key=2027-01").json()["metrics"]
    assert dash["p0_rate"] == 100.0
    assert dash["completed_tasks"] == 1
    assert dash["deferred_tasks"] == 1

    # Verify static PWA endpoints
    assert client.get("/").status_code == 200
    assert client.get("/manifest.json").status_code == 200
    assert client.get("/sw.js").status_code == 200


def test_review_generation_and_scheduler_hot_reload(client: TestClient):
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse("## 本周复盘\n| 指标 | 数值 |\n|---|---|\n| P0 达成率 | 100% |", "gemini/gemini-2.5-pro", "Gem", "gemini", 95, {})),
    ):
        rev = client.post("/api/reviews/generate", json={"level": "week", "period_key": "2026-W49"})
        assert rev.status_code == 200
        review_obj = rev.json()["review"]
        assert "本周复盘" in review_obj["markdown_content"]

    # Delete generated review report
    del_res = client.delete(f"/api/reviews/{review_obj['id']}")
    assert del_res.status_code == 200
    remaining = client.get("/api/reviews").json()["reviews"]
    assert all(r["id"] != review_obj["id"] for r in remaining)

    # Hot-reload both planning & automated review schedule rules
    upd = client.put(
        "/api/settings",
        json={
            "schedule_rules": {
                "daily": {"enabled": True, "hour": 22, "minute": 15},
                "weekly": {"enabled": True, "day_of_week": "sun", "hour": 20, "minute": 30},
                "monthly": {"enabled": True, "day": 25, "hour": 20, "minute": 0},
                "yearly": {"enabled": True, "month": 12, "day": 1, "hour": 10, "minute": 0},
            },
            "review_schedule_rules": {
                "week": {"enabled": True, "day_of_week": "sun", "hour": 21, "minute": 30},
                "month": {"enabled": True, "day": 28, "hour": 21, "minute": 0},
                "year": {"enabled": True, "month": 12, "day": 28, "hour": 18, "minute": 0},
            },
        },
    )
    assert upd.status_code == 200
    jobs = upd.json()["scheduler_jobs"]
    job_ids = {j["id"] for j in jobs}
    assert {
        "sop_daily_plan",
        "sop_weekly_plan",
        "sop_monthly_plan",
        "sop_yearly_plan",
        "sop_review_week",
        "sop_review_month",
        "sop_review_year",
        "sop_task_reminders",
        "sop_db_backup_tick",
        "sop_trash_purge_daily",
        "sop_expire_overdue_midnight",
        "sop_expire_overdue_catchup",
    } == job_ids


def test_unauthorized_access_blocked():
    with TestClient(app) as anon:
        assert anon.get("/api/providers").status_code == 401
        assert anon.get("/api/health").status_code == 200


def test_llm_router_auto_fallback_on_503(client: TestClient):
    import asyncio
    from backend.services.llm_router import TransientLLMError, llm_router

    client.post(
        "/api/providers",
        json={
            "name": "主 Gemini",
            "provider_type": "gemini",
            "model_name": "gemini-flash-latest",
            "api_key": "fake-gem-key",
            "is_default": True,
        },
    )
    client.post(
        "/api/providers",
        json={
            "name": "备 DeepSeek",
            "provider_type": "deepseek",
            "model_name": "deepseek-chat",
            "api_key": "fake-ds-key",
            "is_default": False,
        },
    )

    async def fake_invoke(provider, messages, temperature, expect_json, timeout, max_retries):
        if provider["provider_type"] == "gemini":
            raise TransientLLMError("503 UNAVAILABLE")
        return LLMResponse("备用成功", "deepseek/deepseek-chat", provider["name"], "deepseek", 50, {})

    with patch.object(llm_router, "_invoke_provider", side_effect=fake_invoke):
        res = asyncio.run(llm_router.chat([{"role": "user", "content": "hi"}]))
        assert res.provider_type == "deepseek"
        assert res.content == "备用成功"


def test_okr_weight_normalization_and_rollup():
    from backend.services.sop_engine import compute_objective_progress, normalize_kr_weights

    # Odd raw weights normalize to exactly 100
    norm = normalize_kr_weights([{"title": "A", "weight": 30}, {"title": "B", "weight": 30}, {"title": "C", "weight": 30}])
    assert sum(k["weight"] for k in norm) == 100

    # Zero weights split evenly to 100
    even = normalize_kr_weights([{"title": "A", "weight": 0}, {"title": "B", "weight": 0}, {"title": "C", "weight": 0}])
    assert sum(k["weight"] for k in even) == 100

    # Weighted progress rollup: 60%*50 + 40%*100 = 70
    assert compute_objective_progress([{"weight": 60, "progress": 50}, {"weight": 40, "progress": 100}]) == 70


def test_okr_ai_extract_and_secondary_adjustment_flow(client: TestClient):
    extracted_json = {
        "objective_title": "12月体能与个人效率双提升",
        "rationale": "体能减脂为主要健康目标占 60%，SOP 复盘习惯占 40%",
        "key_results": [
            {
                "title": "体能减脂达标",
                "metric_name": "体重下降",
                "criteria": "体重从 75kg 降至 71kg，且每周力量/跑步 ≥ 4 次",
                "target_value": 4,
                "current_value": 0,
                "unit": "kg",
                "weight": 55,
            },
            {
                "title": "建立周复盘习惯",
                "metric_name": "周复盘次数",
                "criteria": "12 月完整完成 4 次周复盘且 P0 达成率 ≥ 85%",
                "target_value": 4,
                "current_value": 0,
                "unit": "次",
                "weight": 35,
            },
        ],
    }

    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(extracted_json, ensure_ascii=False), "gemini/gemini-3.8-flash", "Gem", "gemini", 120, {})),
    ):
        ext = client.post(
            "/api/goals/extract-krs",
            json={"raw_text": "下个月减重到 71kg 并坚持 4 次周复盘", "level": "month", "period_key": "2026-12"},
        )
        assert ext.status_code == 200
        body = ext.json()
        assert body["objective_title"] == "12月体能与个人效率双提升"
        assert body["weight_total"] == 100  # 55+35=90 auto-normalized to 100!
        assert len(body["key_results"]) == 2

    # User secondarily adjusts weights to 60 / 40 and saves OKR
    krs_adjusted = body["key_results"]
    krs_adjusted[0]["weight"] = 60
    krs_adjusted[1]["weight"] = 40
    create_res = client.post(
        "/api/goals",
        json={
            "title": body["objective_title"],
            "description": "下个月减重到 71kg 并坚持 4 次周复盘",
            "level": "month",
            "period_key": "2026-12",
            "key_results": krs_adjusted,
        },
    )
    assert create_res.status_code == 200
    goal = create_res.json()["goal"]
    assert goal["weight_total"] == 100
    assert len(goal["key_results"]) == 2

    # Manual progress edits must be rejected (400) — progress is written back by period reviews only
    kr1_id = goal["key_results"][0]["id"]
    kr2_id = goal["key_results"][1]["id"]
    assert client.patch(f"/api/goals/{goal['id']}/krs/{kr1_id}", json={"progress": 50}).status_code == 400
    assert client.patch(f"/api/goals/{goal['id']}", json={"progress": 80}).status_code == 400

    # Review report evaluates progress and writes back KR1=50% & KR2=100% => Objective rolls up to 70%
    review_json = {
        "markdown": "## 12月复盘总结\n- 体能与周复盘稳步推进",
        "kr_updates": [
            {"kr_id": kr1_id, "new_current_value": 2, "new_progress": 50, "evidence": "体重已下降 2kg"},
            {"kr_id": kr2_id, "new_current_value": 4, "new_progress": 100, "evidence": "4 次周复盘全部完成"},
        ],
        "goal_updates": [],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(review_json, ensure_ascii=False), "gemini/gemini-3.8-flash", "Gem", "gemini", 90, {})),
    ):
        rev_res = client.post("/api/reviews/generate", json={"level": "month", "period_key": "2026-12"})
        assert rev_res.status_code == 200
        review = rev_res.json()["review"]
        assert len(review["okr_writebacks"]) == 2
        assert "OKR 进度自动回写记录" in review["markdown_content"]

    goals_after = client.get("/api/goals?level=month").json()["goals"]
    updated_goal = next(g for g in goals_after if g["id"] == goal["id"])
    assert updated_goal["progress"] == 70
    assert updated_goal["key_results"][0]["progress"] == 50
    assert updated_goal["key_results"][1]["progress"] == 100


def test_okr_async_draft_extraction_updates_data_then_notifies(client: TestClient):
    import time

    extracted_json = {
        "objective_title": "12月专注输出与体能养成",
        "rationale": "深度产出占 60%，运动习惯占 40%",
        "key_results": [
            {
                "title": "每周输出 2 篇高质量复盘",
                "metric_name": "复盘篇数",
                "criteria": "12 月累计发布 8 篇结构化复盘",
                "target_value": 8,
                "current_value": 0,
                "unit": "篇",
                "weight": 60,
            },
            {
                "title": "坚持规律有氧运动",
                "metric_name": "运动次数",
                "criteria": "每周跑步至少 3 次，每次 ≥ 30 分钟",
                "target_value": 12,
                "current_value": 0,
                "unit": "次",
                "weight": 40,
            },
        ],
    }

    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(extracted_json, ensure_ascii=False), "gemini/gemini-3.8-flash", "Gem", "gemini", 60, {})),
    ):
        res = client.post(
            "/api/goals/extract-krs-async",
            json={"raw_text": "12月想多写复盘，每周跑3次步", "level": "month", "period_key": "2026-12"},
        )
        assert res.status_code == 200
        created = res.json()["goal"]
        assert created["is_draft"] == 1
        assert created["extraction_status"] in ("pending", "running", "done")

        # Poll briefly until background task completes
        job = None
        for _ in range(20):
            jobs_res = client.get("/api/goals/extraction-jobs").json()
            job = next((j for j in jobs_res["jobs"] if j["id"] == created["id"]), None)
            if job and job["extraction_status"] == "done":
                break
            time.sleep(0.05)

        assert job is not None
        assert job["extraction_status"] == "done"
        assert job["extraction_progress"] == 100
        assert job["title"] == "12月专注输出与体能养成"
        assert len(job["key_results"]) == 2
        assert job["weight_total"] == 100

    # Verify notification was pushed after OKR update
    notifs = client.get("/api/notifications").json()["notifications"]
    assert any("OKR 提炼完成" in n["title"] for n in notifs)

    # Publish draft to formal OKR
    pub = client.post(f"/api/goals/{created['id']}/publish")
    assert pub.status_code == 200
    assert pub.json()["goal"]["is_draft"] == 0


def test_async_draft_generation_summarizes_okrs_and_revises(client: TestClient):
    import time

    # Seed a Month OKR with KR progress
    g_res = client.post(
        "/api/goals",
        json={
            "title": "12月体能与核心产出",
            "level": "month",
            "period_key": "2026-12",
            "key_results": [
                {"title": "完成 4 篇深度复盘", "metric_name": "复盘篇数", "criteria": "每周末 1 篇", "target_value": 4, "current_value": 1, "unit": "篇", "weight": 60, "progress": 25},
                {"title": "规律运动 12 次", "metric_name": "运动次数", "criteria": "每周 3 次", "target_value": 12, "current_value": 3, "unit": "次", "weight": 40, "progress": 25},
            ],
        },
    )
    assert g_res.status_code == 200

    v1_json = {
        "title": "2026-12-03 每日执行计划草案",
        "summary": "基于 2026-12 月度 OKR 当前 25% 进度，今日重点补齐 KR1 深度复盘",
        "markdown": "## 一、关联 OKR 与当前进度盘点\n- 12月体能与核心产出（25%）\n## 二、今日排期\n- P0 写第 2 篇深度复盘",
        "goals": [],
        "tasks": [
            {"title": "撰写第 2 篇深度复盘", "priority": "P0", "scheduled_date": "2026-12-03", "start_time": "09:30", "end_time": "11:00", "duration_minutes": 90}
        ],
    }
    v2_json = {
        "title": "2026-12-03 每日执行计划草案",
        "summary": "已按建议改为下午写作并增加晚间跑步",
        "diff_notes": "按用户评论将复盘移至 14:30，并新增 19:30 跑步任务",
        "markdown": "## 一、关联 OKR 与当前进度盘点\n- 已按你的建议调整时段",
        "goals": [],
        "tasks": [
            {"title": "撰写第 2 篇深度复盘", "priority": "P0", "scheduled_date": "2026-12-03", "start_time": "14:30", "end_time": "16:00", "duration_minutes": 90},
            {"title": "晚间跑步 30 分钟", "priority": "P1", "scheduled_date": "2026-12-03", "start_time": "19:30", "end_time": "20:00", "duration_minutes": 30},
        ],
    }

    captured_prompts = []

    async def fake_chat(messages, **kwargs):
        captured_prompts.append(messages[-1]["content"])
        payload = v1_json if len(captured_prompts) == 1 else v2_json
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-3.8-flash", "Gem", "gemini", 50, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_chat):
        # 1. Start async draft generation
        gen = client.post(
            "/api/drafts/generate-async",
            json={"level": "day", "period_key": "2026-12-03", "user_focus": "优先推进深度复盘"},
        )
        assert gen.status_code == 200
        draft_id = gen.json()["draft"]["id"]

        detail = None
        for _ in range(25):
            detail = client.get(f"/api/drafts/{draft_id}").json()["draft"]
            if detail["gen_status"] == "done":
                break
            time.sleep(0.05)

        assert detail["gen_status"] == "done"
        assert detail["current_version"] == 1
        assert "12月体能与核心产出" in captured_prompts[0]  # Verified OKR context injected!

        # 2. Async revision from user comment
        rev = client.post(
            f"/api/drafts/{draft_id}/revise-async",
            json={"comment": "上午有事，把写作移到下午并加一个晚间跑步"},
        )
        assert rev.status_code == 200

        revised = None
        for _ in range(25):
            revised = client.get(f"/api/drafts/{draft_id}").json()["draft"]
            if revised["gen_status"] == "done" and revised["current_version"] == 2:
                break
            time.sleep(0.05)

        assert revised["current_version"] == 2
        assert revised["gen_status"] == "done"
        assert len(revised["latest_version"]["structured"]["tasks"]) == 2

    # 3. Adopt / Approve draft
    app_res = client.post(f"/api/drafts/{draft_id}/approve")
    assert app_res.status_code == 200
    assert len(app_res.json()["created_tasks"]) == 2


def test_notion_markdown_table_to_native_blocks():
    from backend.services.notion_sync import _chunk_text_blocks

    md = (
        "## 核心指标表\n"
        "| 指标 | 当前值 | 目标值 |\n"
        "| --- | ---: | :---: |\n"
        "| **P0 达成率** | 90% | 100% |\n"
        "| 延期任务数 | 1 | 0 |\n"
        "\n"
        "- 结论：核心任务按时闭环\n"
    )
    blocks = _chunk_text_blocks(md)
    block_types = [b["type"] for b in blocks]
    assert "heading_2" in block_types
    assert "table" in block_types
    assert "bulleted_list_item" in block_types

    table_block = next(b for b in blocks if b["type"] == "table")
    assert table_block["table"]["table_width"] == 3
    assert table_block["table"]["has_column_header"] is True
    rows = table_block["table"]["children"]
    assert len(rows) == 3  # header + 2 data rows
    assert all(r["type"] == "table_row" for r in rows)
    assert len(rows[0]["table_row"]["cells"]) == 3
    # Verify bold inline formatting preserved in first data row cell
    first_data_cell = rows[1]["table_row"]["cells"][0]
    assert any(seg.get("annotations", {}).get("bold") for seg in first_data_cell)


def test_decompose_monthly_okr_to_weekly_okr_async(client: TestClient):
    import time

    # Create a published Monthly OKR first
    m_res = client.post(
        "/api/goals",
        json={
            "title": "12月完成 Clotho 2.0 架构与发布",
            "level": "month",
            "period_key": "2026-12",
            "key_results": [
                {
                    "title": "完成后端 4 个核心模块重构",
                    "metric_name": "模块数",
                    "criteria": "4 个模块全部通过集成测试",
                    "target_value": 4,
                    "current_value": 1,
                    "unit": "个",
                    "weight": 60,
                },
                {
                    "title": "完成 10 次用户可用性迭代",
                    "metric_name": "迭代数",
                    "criteria": "解决全部 P0/P1 体验问题",
                    "target_value": 10,
                    "current_value": 2,
                    "unit": "次",
                    "weight": 40,
                },
            ],
        },
    )
    assert m_res.status_code == 200
    month_goal = m_res.json()["goal"]

    weekly_json = {
        "objective_title": "W49：推进后端核心模块 2/4 与复盘体验升级",
        "rationale": "聚焦月度 KR1 剩余 3 个模块中的第 2 个，同步完成 3 项关键体验迭代",
        "key_results": [
            {
                "title": "完成复盘与定时调度模块并全量过测",
                "metric_name": "模块完成度",
                "criteria": "pytest 新增用例 100% 通过",
                "target_value": 1,
                "current_value": 0,
                "unit": "个",
                "weight": 55,
            },
            {
                "title": "交付 OKR 分组与周拆解 3 项体验改造",
                "metric_name": "迭代项",
                "criteria": "3 项前端改造合入并验收",
                "target_value": 3,
                "current_value": 0,
                "unit": "项",
                "weight": 35,
            },
        ],
    }

    captured_prompt = []

    async def fake_chat(messages, **kwargs):
        captured_prompt.append(messages[-1]["content"])
        return LLMResponse(json.dumps(weekly_json, ensure_ascii=False), "gemini/gemini-3.8-flash", "Gem", "gemini", 70, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_chat):
        dec = client.post(
            f"/api/goals/{month_goal['id']}/decompose-weekly-async",
            json={"week_period_key": "2026-W49", "focus_hint": "先攻克复盘与 OKR 分组"},
        )
        assert dec.status_code == 200
        draft_week = dec.json()["goal"]
        assert draft_week["level"] == "week"
        assert draft_week["period_key"] == "2026-W49"
        assert draft_week["parent_id"] == month_goal["id"]
        assert draft_week["is_draft"] == 1

        job = None
        for _ in range(25):
            jobs_res = client.get("/api/goals/extraction-jobs").json()
            job = next((j for j in jobs_res["jobs"] if j["id"] == draft_week["id"]), None)
            if job and job["extraction_status"] == "done":
                break
            time.sleep(0.05)

        assert job is not None
        assert job["extraction_status"] == "done"
        assert job["title"] == "W49：推进后端核心模块 2/4 与复盘体验升级"
        assert job["weight_total"] == 100  # 55 + 35 normalized to 100
        assert len(job["key_results"]) == 2
        assert "12月完成 Clotho 2.0 架构与发布" in captured_prompt[0]

    notifs = client.get("/api/notifications").json()["notifications"]
    assert any("周度 OKR 拆解完成" in n["title"] for n in notifs)


def test_manual_task_time_edit_and_notion_sync(client: TestClient):
    from backend.database import db
    from backend.services.notion_sync import notion_sync

    # 1. Create a task
    create_res = client.post(
        "/api/tasks",
        json={
            "title": "架构评审会议",
            "priority": "P0",
            "scheduled_date": "2026-12-02",
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
        },
    )
    assert create_res.status_code == 200
    task_id = create_res.json()["task"]["id"]

    # 2. Invalid time range (end <= start) must be rejected with 400
    bad = client.patch(
        f"/api/tasks/{task_id}",
        json={"start_time": "15:00", "end_time": "14:30"},
    )
    assert bad.status_code == 400

    # 3. Enable Notion (auto_sync=False) and verify explicit sync_notion=True syncs & returns updated notion_page_id
    notion_sync.save_config(
        {
            "enabled": True,
            "auto_sync": False,
            "token": "secret_fake_token",
            "tasks_db_id": "fake_tasks_db",
        }
    )

    async def fake_sync_task(tid: str):
        with db.session() as conn:
            conn.execute("UPDATE tasks SET notion_page_id = ? WHERE id = ?", ("notion-page-999", tid))
        return "notion-page-999"

    with patch.object(notion_sync, "sync_task", side_effect=fake_sync_task) as mock_sync:
        upd = client.patch(
            f"/api/tasks/{task_id}",
            json={
                "scheduled_date": "2026-12-03",
                "start_time": "14:00",
                "end_time": "15:30",
                "sync_notion": True,
            },
        )
        assert upd.status_code == 200
        body = upd.json()
        assert body["notion_synced"] is True
        assert body["notion_warning"] is None
        assert body["task"]["scheduled_date"] == "2026-12-03"
        assert body["task"]["start_time"] == "14:00"
        assert body["task"]["end_time"] == "15:30"
        assert body["task"]["duration_minutes"] == 90  # auto-recomputed from 14:00-15:30
        assert body["task"]["notion_page_id"] == "notion-page-999"
        mock_sync.assert_called_once_with(task_id)

    # 4. If Notion sync fails, local time change is still saved and notion_warning is surfaced
    with patch.object(notion_sync, "sync_task", side_effect=RuntimeError("Notion 401 unauthorized")):
        upd2 = client.patch(
            f"/api/tasks/{task_id}",
            json={"start_time": "16:00", "end_time": "17:00", "sync_notion": True},
        )
        assert upd2.status_code == 200
        body2 = upd2.json()
        assert body2["notion_synced"] is False
        assert "Notion 401 unauthorized" in body2["notion_warning"]
        assert body2["task"]["start_time"] == "16:00"
        assert body2["task"]["end_time"] == "17:00"
        assert body2["task"]["duration_minutes"] == 60


def test_draft_parent_context_due_date_only_and_approved_lock(client: TestClient):
    # 1. Seed a Week plan draft for 2026-W49 (2026-11-30 ~ 2026-12-06) and verify week tasks strip exact clock times
    week_v1 = {
        "title": "2026-W49 周计划草案",
        "summary": "本周核心交付 API 改造与 Notion Calendar 描述属性",
        "markdown": "## 本周目标\n- 周五前完成 API 改造",
        "goals": [],
        "tasks": [
            {
                "title": "交付 API 改造",
                "description": "完成全部接口回归",
                "priority": "P0",
                "due_date": "2026-12-04",
                "start_time": "09:30",  # LLM mistakenly returned clock time -> must be stripped!
                "end_time": "11:00",
            }
        ],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(week_v1, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 40, {})),
    ):
        w_res = client.post("/api/drafts/generate", json={"level": "week", "period_key": "2026-W49"})
        assert w_res.status_code == 200
        w_draft = w_res.json()["draft"]
        w_task = w_draft["latest_version"]["structured"]["tasks"][0]
        assert w_task["due_date"] == "2026-12-04"
        assert w_task["scheduled_date"] == "2026-12-04"
        assert w_task["start_time"] == ""
        assert w_task["end_time"] == ""

    # Approve week draft -> comments & revisions must now be rejected (400)
    app_res = client.post(f"/api/drafts/{w_draft['id']}/approve")
    assert app_res.status_code == 200
    assert client.post(f"/api/drafts/{w_draft['id']}/comments", json={"content": "采纳后再改"}).status_code == 400
    assert client.post(f"/api/drafts/{w_draft['id']}/revise", json={"comment": "采纳后修订"}).status_code == 400
    assert client.post(f"/api/drafts/{w_draft['id']}/revise-async", json={"comment": "采纳后异步修订"}).status_code == 400
    assert client.post(f"/api/drafts/{w_draft['id']}/approve").status_code == 400

    # 2. Seed an elapsed task earlier in 2026-W49 (2026-12-01 done) and verify 2026-12-03 day plan receives parent_plan + elapsed_progress
    t_res = client.post(
        "/api/tasks",
        json={"title": "周一调研完成", "priority": "P0", "scheduled_date": "2026-12-01", "start_time": "09:00", "end_time": "10:00"},
    )
    client.patch(f"/api/tasks/{t_res.json()['task']['id']}", json={"status": "done"})

    captured = []
    day_v1 = {
        "title": "2026-12-03 日计划",
        "summary": "承接 W49 周计划",
        "markdown": "## 今日排期\n- P0 交付 API 改造",
        "goals": [],
        "tasks": [{"title": "交付 API 改造", "priority": "P0", "scheduled_date": "2026-12-03", "start_time": "09:30", "end_time": "11:30"}],
    }

    async def capture_chat(messages, **kwargs):
        captured.append((messages[-1]["content"], kwargs))
        return LLMResponse(json.dumps(day_v1, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 40, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=capture_chat):
        d_res = client.post("/api/drafts/generate", json={"level": "day", "period_key": "2026-12-03"})
        assert d_res.status_code == 200
        assert "2026-W49 周计划草案" in captured[0][0]
        assert "周一调研完成" in captured[0][0]
        # By default allow_fallback must be False so system-specified model is strictly respected
        assert captured[0][1].get("allow_fallback") is False


def test_notion_sync_task_description_property_and_auto_migration(client: TestClient):
    import asyncio
    from backend.services.notion_sync import NotionSyncError, notion_sync

    t_res = client.post(
        "/api/tasks",
        json={
            "title": "产品设计评审",
            "description": "核对 Notion Calendar 描述字段展示效果",
            "priority": "P0",
            "scheduled_date": "2026-12-03",
            "start_time": "14:00",
            "end_time": "15:00",
        },
    )
    tid = t_res.json()["task"]["id"]
    notion_sync.save_config(
        {"enabled": True, "auto_sync": True, "token": "secret_tok", "tasks_db_id": "db_tasks_123"}
    )

    calls = []

    async def fake_request(method, path, token, payload=None):
        calls.append((method, path, payload))
        # Simulate legacy Notion DB missing `Description` property on first write
        if method == "POST" and path == "/pages" and len(calls) == 1:
            raise NotionSyncError("Notion API 错误 [400]: Description is not a property that exists.")
        if method == "PATCH" and path == "/databases/db_tasks_123":
            return {"id": "db_tasks_123"}
        return {"id": "notion_page_desc_1"}

    with patch.object(notion_sync, "_request", side_effect=fake_request):
        page_id = asyncio.run(notion_sync.sync_task(tid))
        assert page_id == "notion_page_desc_1"

    # Verify auto-migration PATCH /databases/... happened and retry POST /pages sent Description rich_text property
    assert calls[1][0] == "PATCH" and calls[1][1] == "/databases/db_tasks_123"
    assert "Description" in calls[1][2]["properties"]
    assert calls[2][0] == "POST" and calls[2][1] == "/pages"
    desc_prop = calls[2][2]["properties"]["Description"]["rich_text"][0]["text"]["content"]
    assert desc_prop == "核对 Notion Calendar 描述字段展示效果"


def test_notion_deadlines_db_routing_and_week_plan_excluded_from_calendar(client: TestClient):
    from backend.services.notion_sync import notion_sync

    notion_sync.save_config(
        {
            "enabled": True,
            "auto_sync": True,
            "token": "secret_tok",
            "parent_page_id": "parent_p1",
            "goals_db_id": "db_goals_1",
            "tasks_db_id": "db_tasks_cal",
            "deadlines_db_id": "db_deadlines_ym",
            "drafts_db_id": "db_drafts_1",
        }
    )

    notion_calls = []

    async def fake_request(method, path, token, payload=None):
        notion_calls.append((method, path, payload))
        return {"id": f"page_{len(notion_calls)}"}

    # 1. Week draft approval -> must NOT create calendar tasks or touch db_tasks_cal
    week_payload = {
        "title": "2026-W50 周计划草案",
        "summary": "周计划只作为日计划参考",
        "markdown": "## 本周重点\n- 推进发布",
        "goals": [],
        "tasks": [{"title": "周度参考项", "priority": "P0", "due_date": "2026-12-13"}],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(week_payload, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 30, {})),
    ), patch.object(notion_sync, "_request", side_effect=fake_request):
        w_gen = client.post("/api/drafts/generate", json={"level": "week", "period_key": "2026-W50"})
        assert w_gen.status_code == 200
        w_id = w_gen.json()["draft"]["id"]
        w_app = client.post(f"/api/drafts/{w_id}/approve")
        assert w_app.status_code == 200
        assert w_app.json()["created_tasks"] == []

    cal_writes = [c for c in notion_calls if c[1] == "/pages" and c[2].get("parent", {}).get("database_id") == "db_tasks_cal"]
    assert len(cal_writes) == 0

    # 2. Month draft approval -> DDL task routes to db_deadlines_ym (NOT db_tasks_cal!)
    notion_calls.clear()
    month_payload = {
        "title": "2026-12 月计划草案",
        "summary": "12月关键里程碑 DDL",
        "markdown": "## 月度里程碑\n- 12/25 发布 2.0",
        "goals": [],
        "tasks": [{"title": "Clotho 2.0 正式发布", "description": "完成全量验收", "priority": "P0", "due_date": "2026-12-25"}],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(month_payload, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 30, {})),
    ), patch.object(notion_sync, "_request", side_effect=fake_request):
        m_gen = client.post("/api/drafts/generate", json={"level": "month", "period_key": "2026-12"})
        assert m_gen.status_code == 200
        m_id = m_gen.json()["draft"]["id"]
        m_app = client.post(f"/api/drafts/{m_id}/approve")
        assert m_app.status_code == 200
        assert len(m_app.json()["created_tasks"]) == 1
        assert m_app.json()["created_tasks"][0]["plan_level"] == "month"

    ddl_writes = [c for c in notion_calls if c[1] == "/pages" and c[2].get("parent", {}).get("database_id") == "db_deadlines_ym"]
    cal_writes_m = [c for c in notion_calls if c[1] == "/pages" and c[2].get("parent", {}).get("database_id") == "db_tasks_cal"]
    assert len(ddl_writes) == 1
    assert len(cal_writes_m) == 0
    assert ddl_writes[0][2]["properties"]["Deadline"]["date"]["start"] == "2026-12-25"
    assert ddl_writes[0][2]["properties"]["Level"]["select"]["name"] == "month"


def test_schedule_push_reminders_presets_recompute_and_dispatch(client: TestClient):
    import asyncio
    from datetime import datetime, timedelta
    from backend.services.scheduler import sop_scheduler
    from backend.services.sop_engine import get_local_now

    # 1. Test preset calculations: 15m, 720m (half-day), 1440m (1d), 4320m (3d)
    r1 = client.post(
        "/api/tasks",
        json={
            "title": "项目周会",
            "priority": "P0",
            "scheduled_date": "2026-12-10",
            "start_time": "14:00",
            "end_time": "15:00",
            "remind_before_minutes": 15,
        },
    )
    assert r1.status_code == 200
    t1 = r1.json()["task"]
    assert t1["remind_at"] == "2026-12-10 13:45"

    # Moving task start_time to 16:00 auto-recomputes remind_at -> 15:45
    upd = client.patch(f"/api/tasks/{t1['id']}", json={"start_time": "16:00", "end_time": "17:00"})
    assert upd.status_code == 200
    assert upd.json()["task"]["remind_at"] == "2026-12-10 15:45"

    # Switch to 提前半天 (720m) -> 04:00, then 提前 3 天 (4320m) -> 2026-12-07 16:00
    upd_half = client.patch(f"/api/tasks/{t1['id']}", json={"remind_before_minutes": 720})
    assert upd_half.json()["task"]["remind_at"] == "2026-12-10 04:00"
    upd_3d = client.patch(f"/api/tasks/{t1['id']}", json={"remind_before_minutes": 4320})
    assert upd_3d.json()["task"]["remind_at"] == "2026-12-07 16:00"

    # Clear reminder
    cleared = client.patch(f"/api/tasks/{t1['id']}", json={"clear_reminder": True})
    assert cleared.json()["task"]["remind_at"] == ""
    assert cleared.json()["task"]["remind_before_minutes"] is None

    # 2. Test due reminder dispatch via scheduler (custom remind_at = 2 minutes ago)
    now_local = get_local_now("Asia/Shanghai").replace(tzinfo=None, second=0, microsecond=0)
    due_at = (now_local - timedelta(minutes=2)).strftime("%Y-%m-%d %H:%M")
    due_res = client.post(
        "/api/tasks",
        json={
            "title": "立刻提交方案",
            "description": "发给研发评审",
            "priority": "P0",
            "scheduled_date": now_local.strftime("%Y-%m-%d"),
            "start_time": "14:00",
            "end_time": "15:00",
            "remind_at": due_at,
        },
    )
    assert due_res.status_code == 200
    due_tid = due_res.json()["task"]["id"]

    res1 = asyncio.run(sop_scheduler.check_due_task_reminders())
    assert due_tid in res1["sent_ids"]
    notifs = client.get("/api/notifications").json()["notifications"]
    assert any("立刻提交方案" in n["title"] for n in notifs)

    # Second run must NOT double-send
    res2 = asyncio.run(sop_scheduler.check_due_task_reminders())
    assert due_tid not in res2["sent_ids"]


def test_notion_archived_page_auto_recreates_and_batch_reminder(client: TestClient):
    import asyncio
    from backend.database import db
    from backend.services.notion_sync import NotionSyncError, notion_sync
    from backend.services.scheduler import sop_scheduler

    # 1. Verify scheduler jobs use generous misfire_grace_time & coalesce
    rem_job = sop_scheduler.scheduler.get_job("sop_task_reminders")
    assert rem_job is not None
    assert rem_job.misfire_grace_time >= 300
    assert rem_job.coalesce is True

    # 2. Seed a task pointing to an archived Notion page ID
    t_res = client.post(
        "/api/tasks",
        json={
            "title": "色彩作业成图第 2 张",
            "priority": "P0",
            "scheduled_date": "2026-12-03",
            "start_time": "15:00",
            "end_time": "17:00",
        },
    )
    tid = t_res.json()["task"]["id"]
    with db.session() as conn:
        conn.execute("UPDATE tasks SET notion_page_id = ? WHERE id = ?", ("archived_page_old", tid))

    notion_sync.save_config(
        {"enabled": True, "auto_sync": True, "token": "secret_tok", "tasks_db_id": "db_tasks_cal"}
    )

    calls = []

    async def fake_request(method, path, token, payload=None):
        calls.append((method, path))
        if method == "PATCH" and path == "/pages/archived_page_old":
            raise NotionSyncError(
                'Notion API 错误 [400]: {"object":"error","status":400,"code":"validation_error","message":"Can\'t edit block that is archived. You must unarchive the block before editing."}'
            )
        if method == "POST" and path == "/pages":
            return {"id": "fresh_active_page_new"}
        return {"id": "ok"}

    with patch.object(notion_sync, "_request", side_effect=fake_request):
        new_pid = asyncio.run(notion_sync.sync_task(tid))
        assert new_pid == "fresh_active_page_new"

    assert ("PATCH", "/pages/archived_page_old") in calls
    assert ("POST", "/pages") in calls
    with db.session() as conn:
        saved_pid = conn.execute("SELECT notion_page_id FROM tasks WHERE id = ?", (tid,)).fetchone()["notion_page_id"]
    assert saved_pid == "fresh_active_page_new"

    # 3. Test batch reminder endpoint on 2026-12-03
    b_res = client.post(
        "/api/tasks/batch-reminder",
        json={"scheduled_date": "2026-12-03", "remind_before_minutes": 15},
    )
    assert b_res.status_code == 200
    assert b_res.json()["updated_count"] == 1
    tasks_day = client.get("/api/tasks?scheduled_date=2026-12-03").json()["tasks"]
    assert tasks_day[0]["remind_at"] == "2026-12-03 14:45"


def test_async_reschedule_multiple_jobs_and_selective_adoption(client: TestClient):
    import time

    # Seed two movable tasks on 2026-12-05
    t1 = client.post(
        "/api/tasks",
        json={"title": "P0 方案评审", "priority": "P0", "scheduled_date": "2026-12-05", "start_time": "09:30", "end_time": "11:00", "duration_minutes": 90},
    ).json()["task"]
    t2 = client.post(
        "/api/tasks",
        json={"title": "P2 整理笔记", "priority": "P2", "scheduled_date": "2026-12-05", "start_time": "11:00", "end_time": "12:00", "duration_minutes": 60},
    ).json()["task"]

    def make_llm_reply(start_h: str, end_h: str, rationale: str):
        return LLMResponse(
            json.dumps(
                {
                    "rationale": rationale,
                    "kept_tasks": [
                        {"id": t1["id"], "title": t1["title"], "priority": "P0", "start_time": start_h, "end_time": end_h, "duration_minutes": 90, "note": rationale}
                    ],
                    "deferred_tasks": [
                        {"id": t2["id"], "title": t2["title"], "priority": "P2", "defer_to_date": "2026-12-06", "defer_reason": rationale}
                    ],
                },
                ensure_ascii=False,
            ),
            "gemini/gemini-4-hydrogen",
            "主力",
            "gemini",
            30,
            {},
        )

    async def fake_chat(messages, **kwargs):
        txt = messages[-1]["content"]
        if "起晚 1 小时" in txt:
            return make_llm_reply("10:30", "12:00", "方案A：起晚1小时从10:30开工")
        return make_llm_reply("14:00", "15:30", "方案B：下午14:00开工保P0")

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_chat):
        j1_res = client.post(
            "/api/reschedule/propose-async",
            json={"situation": "起晚 1 小时", "target_date": "2026-12-05", "new_start_time": "10:30"},
        )
        j2_res = client.post(
            "/api/reschedule/propose-async",
            json={"situation": "上午外出，下午 14:00 开工", "target_date": "2026-12-05", "new_start_time": "14:00"},
        )
        assert j1_res.status_code == 200 and j2_res.status_code == 200
        j1_id = j1_res.json()["job"]["id"]
        j2_id = j2_res.json()["job"]["id"]

        # Poll until both async reschedule jobs finish cleanly
        jobs = []
        for _ in range(30):
            jobs = client.get("/api/reschedule/jobs?target_date=2026-12-05").json()["jobs"]
            by_id = {j["id"]: j for j in jobs}
            if by_id.get(j1_id, {}).get("status") == "done" and by_id.get(j2_id, {}).get("status") == "done":
                break
            time.sleep(0.05)

        by_id = {j["id"]: j for j in jobs}
        assert by_id[j1_id]["status"] == "done"
        assert by_id[j2_id]["status"] == "done"
        assert "方案A" in by_id[j1_id]["proposal"]["rationale"]
        assert "方案B" in by_id[j2_id]["proposal"]["rationale"]

    # User selectively adopts Job #2 (方案B) while leaving Job #1 unapplied
    prop2 = by_id[j2_id]["proposal"]
    apply_res = client.post(
        "/api/reschedule/apply",
        json={
            "after_tasks": prop2["after_tasks"],
            "deferred_tasks": prop2["deferred_tasks"],
            "job_id": j2_id,
        },
    )
    assert apply_res.status_code == 200
    assert apply_res.json()["updated_count"] == 2

    j1_after = client.get(f"/api/reschedule/jobs/{j1_id}").json()["job"]
    j2_after = client.get(f"/api/reschedule/jobs/{j2_id}").json()["job"]
    assert j1_after["status"] == "done"
    assert j2_after["status"] == "applied"
    assert j2_after["applied_at"] != ""

    # Verify task t1 actually took 方案B's 14:00-15:30 slot
    day_tasks = client.get("/api/tasks?scheduled_date=2026-12-05").json()["tasks"]
    t1_updated = next(t for t in day_tasks if t["id"] == t1["id"])
    assert t1_updated["start_time"] == "14:00" and t1_updated["end_time"] == "15:30"

    # Delete unwanted Job #1
    assert client.delete(f"/api/reschedule/jobs/{j1_id}").status_code == 200
    assert client.get(f"/api/reschedule/jobs/{j1_id}").status_code == 404


def test_status_aware_reschedule_three_scenarios(client: TestClient):
    # Seed an in_progress task (13:00-14:30) and a future todo task (15:00-16:30)
    ip_task = client.post(
        "/api/tasks",
        json={
            "title": "写核心算法模块",
            "priority": "P0",
            "scheduled_date": "2026-12-06",
            "start_time": "13:00",
            "end_time": "14:30",
            "duration_minutes": 90,
        },
    ).json()["task"]
    fut_task = client.post(
        "/api/tasks",
        json={
            "title": "色彩作业练习",
            "priority": "P1",
            "scheduled_date": "2026-12-06",
            "start_time": "15:00",
            "end_time": "16:30",
            "duration_minutes": 90,
        },
    ).json()["task"]

    # Switch ip_task to in_progress
    st_res = client.patch(f"/api/tasks/{ip_task['id']}", json={"status": "in_progress"})
    assert st_res.status_code == 200
    assert st_res.json()["task"]["status"] == "in_progress"

    # --- Scenario 1: In-progress task finishes early at 13:45 -> ONLY end_time & status change; future task untouched ---
    s1_llm = {
        "rationale": "当前进行中任务提前至 13:45 结束，仅更新其结束时间并标记完成，未来任务保持原时段",
        "in_progress_updates": [
            {"id": ip_task["id"], "end_time": "13:45", "new_status": "done", "note": "提前结束"}
        ],
        "new_tasks": [],
        "kept_tasks": [
            {"id": fut_task["id"], "title": fut_task["title"], "priority": "P1", "start_time": "15:00", "end_time": "16:30", "duration_minutes": 90, "note": "保持原时段"}
        ],
        "deferred_tasks": [],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(s1_llm, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 25, {})),
    ):
        p1 = client.post(
            "/api/reschedule/propose",
            json={"situation": "当前进行中的任务提前结束了", "target_date": "2026-12-06", "new_start_time": "13:45"},
        ).json()["proposal"]
    ip_after1 = next(t for t in p1["after_tasks"] if t["id"] == ip_task["id"])
    fut_after1 = next(t for t in p1["after_tasks"] if t["id"] == fut_task["id"])
    assert ip_after1["start_time"] == "13:00"  # Original start_time strictly preserved!
    assert ip_after1["end_time"] == "13:45"
    assert ip_after1["status"] == "done"
    assert fut_after1["start_time"] == "15:00" and fut_after1["end_time"] == "16:30"

    # --- Scenario 2: Future task moved to 16:00-17:30 -> in-progress task completely untouched ---
    s2_llm = {
        "rationale": "仅调整未来任务时段至 16:00-17:30，进行中任务不受影响",
        "in_progress_updates": [
            {"id": ip_task["id"], "end_time": "14:30", "new_status": "in_progress", "note": "保持不变"}
        ],
        "new_tasks": [],
        "kept_tasks": [
            {"id": fut_task["id"], "title": fut_task["title"], "priority": "P1", "start_time": "16:00", "end_time": "17:30", "duration_minutes": 90, "note": "按用户要求调整"}
        ],
        "deferred_tasks": [],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(s2_llm, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 25, {})),
    ):
        p2 = client.post(
            "/api/reschedule/propose",
            json={"situation": "把色彩作业调到 16:00-17:30", "target_date": "2026-12-06", "new_start_time": "13:45"},
        ).json()["proposal"]
    ip_after2 = next(t for t in p2["after_tasks"] if t["id"] == ip_task["id"])
    fut_after2 = next(t for t in p2["after_tasks"] if t["id"] == fut_task["id"])
    assert ip_after2["start_time"] == "13:00" and ip_after2["end_time"] == "14:30" and ip_after2["status"] == "in_progress"
    assert fut_after2["start_time"] == "16:00" and fut_after2["end_time"] == "17:30"

    # --- Scenario 3: Urgent insert at 13:45-14:45 -> interrupts in_progress task & splits 45m remainder after urgent task ---
    s3_llm = {
        "rationale": "在 13:45 插入 1 小时线上故障排查，原进行中任务截断为被打断，剩余 45 分钟拆分为续做任务排在 14:45-15:30",
        "in_progress_updates": [
            {"id": ip_task["id"], "end_time": "13:45", "new_status": "interrupted", "note": "被紧急故障打断，已拆分剩余45m"}
        ],
        "new_tasks": [
            {
                "title": "紧急线上故障排查",
                "description": "恢复核心接口",
                "priority": "P0",
                "start_time": "13:45",
                "end_time": "14:45",
                "duration_minutes": 60,
                "status": "in_progress",
                "is_locked": True,
                "kind": "urgent",
                "split_from_task_id": "",
            },
            {
                "title": "写核心算法模块（续）",
                "description": "继续完成剩余 45 分钟算法开发",
                "priority": "P0",
                "start_time": "14:45",
                "end_time": "15:30",
                "duration_minutes": 45,
                "status": "todo",
                "is_locked": False,
                "kind": "split_continuation",
                "split_from_task_id": ip_task["id"],
            },
        ],
        "kept_tasks": [
            {"id": fut_task["id"], "title": fut_task["title"], "priority": "P1", "start_time": "15:30", "end_time": "17:00", "duration_minutes": 90, "note": "顺延30分钟避开续做任务"}
        ],
        "deferred_tasks": [],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(s3_llm, ensure_ascii=False), "gemini/gemini-4-hydrogen", "主力", "gemini", 25, {})),
    ):
        p3 = client.post(
            "/api/reschedule/propose",
            json={"situation": "当前插入了 1 小时紧急线上故障排查", "target_date": "2026-12-06", "new_start_time": "13:45"},
        ).json()["proposal"]

    ip_after3 = next(t for t in p3["after_tasks"] if t["id"] == ip_task["id"])
    assert ip_after3["start_time"] == "13:00" and ip_after3["end_time"] == "13:45"
    assert ip_after3["status"] == "interrupted"
    assert len(p3["new_tasks"]) == 2
    assert any(nt["kind"] == "urgent" and nt["start_time"] == "13:45" for nt in p3["new_tasks"])
    assert any(nt["kind"] == "split_continuation" and nt["start_time"] == "14:45" and nt["end_time"] == "15:30" for nt in p3["new_tasks"])

    # Apply Scenario 3 and verify DB reflects interrupted original + 2 newly created tasks + shifted future task
    app3 = client.post(
        "/api/reschedule/apply",
        json={"after_tasks": p3["after_tasks"], "deferred_tasks": p3["deferred_tasks"], "new_tasks": p3["new_tasks"]},
    )
    assert app3.status_code == 200
    assert app3.json()["updated_count"] == 4

    final_tasks = client.get("/api/tasks?scheduled_date=2026-12-06").json()["tasks"]
    assert len(final_tasks) == 4
    by_title = {t["title"]: t for t in final_tasks}
    assert by_title["写核心算法模块"]["status"] == "interrupted"
    assert by_title["写核心算法模块"]["end_time"] == "13:45"
    assert by_title["紧急线上故障排查"]["start_time"] == "13:45"
    assert by_title["写核心算法模块（续）"]["start_time"] == "14:45"
    assert by_title["色彩作业练习"]["start_time"] == "15:30"


def test_mobile_upcoming_reminders_endpoint(client: TestClient):
    from datetime import timedelta
    from backend.services.sop_engine import get_local_now

    now_local = get_local_now("Asia/Shanghai").replace(tzinfo=None, second=0, microsecond=0)
    future_date = (now_local + timedelta(days=1)).strftime("%Y-%m-%d")
    past_remind = (now_local - timedelta(hours=2)).strftime("%Y-%m-%d %H:%M")

    # 1. Upcoming active task with reminder -> MUST appear
    r_up = client.post(
        "/api/tasks",
        json={
            "title": "明日核心评审",
            "description": "准备演示材料",
            "priority": "P0",
            "scheduled_date": future_date,
            "start_time": "10:00",
            "end_time": "11:00",
            "remind_before_minutes": 30,
        },
    )
    assert r_up.status_code == 200
    up_id = r_up.json()["task"]["id"]

    # 2. Completed task with future reminder -> MUST be excluded
    r_done = client.post(
        "/api/tasks",
        json={
            "title": "已完成任务",
            "priority": "P1",
            "scheduled_date": future_date,
            "start_time": "14:00",
            "end_time": "15:00",
            "remind_before_minutes": 15,
        },
    )
    client.patch(f"/api/tasks/{r_done.json()['task']['id']}", json={"status": "done"})

    # 3. Past reminder -> MUST be excluded
    client.post(
        "/api/tasks",
        json={
            "title": "已过期提醒任务",
            "priority": "P2",
            "scheduled_date": now_local.strftime("%Y-%m-%d"),
            "start_time": "15:00",
            "end_time": "16:00",
            "remind_at": past_remind,
        },
    )

    resp = client.get("/api/mobile/upcoming-reminders?days=7")
    assert resp.status_code == 200
    body = resp.json()
    assert body["timezone"] == "Asia/Shanghai"
    ids = [item["id"] for item in body["reminders"]]
    assert up_id in ids
    assert len(ids) == 1
    assert body["reminders"][0]["remind_at"] == f"{future_date} 09:30"


def test_task_progress_note_backfill_review_and_notion_sync(client: TestClient):
    import asyncio
    from backend.services.notion_sync import NotionSyncError, notion_sync

    # 1. Create a formal OKR + KR for evaluation reference
    g_res = client.post(
        "/api/goals",
        json={
            "title": "完成核心服务上线",
            "level": "week",
            "period_key": "2026-W49",
            "key_results": [
                {"title": "完成 4 个关键模块联调", "target_value": 4, "current_value": 0, "unit": "个", "weight": 100}
            ],
        },
    )
    assert g_res.status_code == 200
    goal_id = g_res.json()["goal"]["id"]
    kr_id = g_res.json()["goal"]["key_results"][0]["id"]

    # 2. Task A: completed first, then backfilled with progress_note
    t_done = client.post(
        "/api/tasks",
        json={
            "title": "模块一二联调",
            "priority": "P0",
            "scheduled_date": "2026-12-01",
            "start_time": "09:30",
            "end_time": "11:30",
            "goal_id": goal_id,
        },
    ).json()["task"]
    p1 = client.patch(f"/api/tasks/{t_done['id']}", json={"status": "done"})
    assert p1.status_code == 200
    assert p1.json()["task"]["progress_note"] == ""
    # Backfill progress note on already-completed task
    p1_backfill = client.patch(
        f"/api/tasks/{t_done['id']}",
        json={"progress_note": "模块一、二全部联调通过，单测覆盖率 92%"},
    )
    assert p1_backfill.status_code == 200
    assert p1_backfill.json()["task"]["status"] in ("done", "deferred_done")
    assert p1_backfill.json()["task"]["progress_note"] == "模块一、二全部联调通过，单测覆盖率 92%"

    # 3. Task B: marked interrupted with progress_note
    t_int = client.post(
        "/api/tasks",
        json={
            "title": "模块三联调",
            "priority": "P0",
            "scheduled_date": "2026-12-02",
            "start_time": "14:00",
            "end_time": "16:00",
            "goal_id": goal_id,
        },
    ).json()["task"]
    p2 = client.patch(
        f"/api/tasks/{t_int['id']}",
        json={
            "status": "interrupted",
            "progress_note": "已完成模块三主流程 70%，因线上告警临时中断",
        },
    )
    assert p2.status_code == 200
    assert p2.json()["task"]["status"] == "interrupted"
    assert "70%" in p2.json()["task"]["progress_note"]

    # 4. Task C: marked deferred with defer_reason and progress_note
    t_def = client.post(
        "/api/tasks",
        json={
            "title": "模块四联调",
            "priority": "P1",
            "scheduled_date": "2026-12-03",
            "start_time": "10:00",
            "end_time": "12:00",
            "goal_id": goal_id,
        },
    ).json()["task"]
    p3 = client.patch(
        f"/api/tasks/{t_def['id']}",
        json={
            "status": "deferred",
            "defer_reason": "上游依赖接口未发布",
            "progress_note": "已完成联调 mock 与契约校验，等待上游发版",
        },
    )
    assert p3.status_code == 200
    assert p3.json()["task"]["status"] == "deferred"
    assert "契约校验" in p3.json()["task"]["progress_note"]

    # 5. Generate period review -> verify progress_note is passed as review & OKR evidence
    captured_messages = []

    async def fake_review_chat(messages, **kwargs):
        captured_messages.extend(messages)
        payload = {
            "markdown": "## 一、核心数据\n| 指标 | 数值 |\n| --- | --- |\n| 已完成 | 1 |\n## 二、已完成事项与进展\n- 模块一二联调：模块一、二全部联调通过",
            "kr_updates": [
                {
                    "kr_id": kr_id,
                    "new_current_value": 2.7,
                    "new_progress": 68,
                    "evidence": "模块一二联调通过，模块三完成70%",
                }
            ],
            "goal_updates": [],
        }
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-2.5-pro", "Gem", "gemini", 120, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_review_chat):
        rev = client.post("/api/reviews/generate", json={"level": "week", "period_key": "2026-W49"})
        assert rev.status_code == 200

    assert len(captured_messages) >= 2
    sys_prompt = captured_messages[0]["content"]
    user_payload = json.loads(captured_messages[1]["content"])
    assert "progress_note" in sys_prompt
    assert any(
        item["progress_note"] == "模块一、二全部联调通过，单测覆盖率 92%"
        for item in user_payload["completed_tasks_detail"]
    )
    assert any(
        "70%" in item["progress_note"]
        for item in user_payload["interrupted_items"]
    )
    assert any(
        "契约校验" in item["progress_note"]
        for item in user_payload["deferred_items"]
    )

    # Verify KR & Goal progress write-back succeeded
    goals_after = client.get("/api/goals").json()["goals"]
    g_after = next(g for g in goals_after if g["id"] == goal_id)
    assert g_after["progress"] == 68
    assert g_after["key_results"][0]["progress"] == 68

    # 6. Verify Notion sync writes ProgressNote & auto-migrates legacy Notion DB
    notion_sync.save_config(
        {"enabled": True, "auto_sync": True, "token": "secret_tok", "tasks_db_id": "db_tasks_pn"}
    )
    notion_calls = []

    async def fake_notion_req(method, path, token, payload=None):
        notion_calls.append((method, path, payload))
        if method == "POST" and path == "/pages" and len(notion_calls) == 1:
            raise NotionSyncError("Notion API 错误 [400]: ProgressNote is not a property that exists.")
        if method == "PATCH" and path == "/databases/db_tasks_pn":
            return {"id": "db_tasks_pn"}
        return {"id": "notion_page_pn_1"}

    with patch.object(notion_sync, "_request", side_effect=fake_notion_req):
        page_id = asyncio.run(notion_sync.sync_task(t_done["id"]))
        assert page_id == "notion_page_pn_1"

    assert notion_calls[1][0] == "PATCH" and notion_calls[1][1] == "/databases/db_tasks_pn"
    assert "ProgressNote" in notion_calls[1][2]["properties"]
    assert notion_calls[2][0] == "POST" and notion_calls[2][1] == "/pages"
    pn_text = notion_calls[2][2]["properties"]["ProgressNote"]["rich_text"][0]["text"]["content"]
    assert pn_text == "模块一、二全部联调通过，单测覆盖率 92%"


def test_lan_aware_notification_routing_and_switch(client: TestClient):
    import asyncio
    from backend.services.notifier import is_ip_same_lan, notifier

    assert is_ip_same_lan("192.168.1.88", ["192.168.1.10"]) is True
    assert is_ip_same_lan("192.168.2.88", ["192.168.1.10"]) is False
    assert is_ip_same_lan("203.0.113.5", ["192.168.1.10"]) is False

    # Default bark_enabled is False -> even with bark_url set, Bark must NOT send
    st_default = client.get("/api/settings").json()["settings"]["notification_config"]
    assert st_default.get("bark_enabled") is False

    bark_calls = []

    class FakeResp:
        status_code = 200

    async def fake_post(self, url, **kwargs):
        bark_calls.append((url, kwargs))
        return FakeResp()

    client.put(
        "/api/settings",
        json={
            "notification_config": {
                "bark_enabled": False,
                "bark_url": "https://api.day.app/test_key",
                "webhook_url": "",
                "web_push_enabled": False,
                "default_remind_before_minutes": 15,
                "lan_prefer_in_app": False,
                "lan_heartbeat_ttl_seconds": 180,
            }
        },
    )
    with patch("httpx.AsyncClient.post", new=fake_post):
        res0 = asyncio.run(notifier.notify("Bark 默认关闭测试", "不应发 Bark"))
    assert res0["bark"] == {"skipped": True, "reason": "bark_disabled"}
    assert len(bark_calls) == 0

    # Configure Bark enabled + enable LAN smart mode
    upd = client.put(
        "/api/settings",
        json={
            "notification_config": {
                "bark_enabled": True,
                "bark_url": "https://api.day.app/test_key",
                "webhook_url": "",
                "web_push_enabled": False,
                "default_remind_before_minutes": 15,
                "lan_prefer_in_app": True,
                "lan_heartbeat_ttl_seconds": 180,
            }
        },
    )
    assert upd.status_code == 200

    # Case 1: Mobile is online on SAME LAN -> prefer Clotho in-app push, SKIP Bark
    notifier.record_mobile_heartbeat(
        "192.168.1.88",
        device_name="iPhone",
        client_type="ios_app",
        server_ips_override=["192.168.1.10"],
    )
    lan_res = client.get("/api/mobile/lan-status")
    assert lan_res.status_code == 200
    assert lan_res.json()["lan_status"]["mobile_on_same_lan"] is True

    with patch("httpx.AsyncClient.post", new=fake_post):
        res1 = asyncio.run(notifier.notify("同局域网测试", "应走站内推送"))
    assert res1["delivery_channel"] == "in_app_lan"
    assert res1["bark"]["skipped"] is True
    assert len(bark_calls) == 0

    # Case 2: Mobile is on DIFFERENT network -> automatically fall back to Bark
    notifier.record_mobile_heartbeat(
        "203.0.113.5",
        device_name="iPhone",
        client_type="ios_app",
        server_ips_override=["192.168.1.10"],
    )
    with patch("httpx.AsyncClient.post", new=fake_post):
        res2 = asyncio.run(notifier.notify("异网测试", "应回退 Bark"))
    assert res2["delivery_channel"] == "bark_fallback"
    assert res2["bark"]["ok"] is True
    assert len(bark_calls) == 1

    # Case 3: Switch OFF -> even on SAME LAN, Bark still sends
    notifier.record_mobile_heartbeat(
        "192.168.1.88",
        device_name="iPhone",
        client_type="ios_app",
        server_ips_override=["192.168.1.10"],
    )
    client.put(
        "/api/settings",
        json={
            "notification_config": {
                "bark_enabled": True,
                "bark_url": "https://api.day.app/test_key",
                "webhook_url": "",
                "web_push_enabled": False,
                "default_remind_before_minutes": 15,
                "lan_prefer_in_app": False,
                "lan_heartbeat_ttl_seconds": 180,
            }
        },
    )
    with patch("httpx.AsyncClient.post", new=fake_post):
        res3 = asyncio.run(notifier.notify("关闭开关测试", "同网也应发 Bark"))
    assert res3["bark"]["ok"] is True
    assert len(bark_calls) == 2


def test_day_draft_deduplicates_same_day_ddl_and_preserves_progress(client: TestClient):
    # 1. Verify upgraded default SOP persona is served in settings
    st_res = client.get("/api/settings")
    assert st_res.status_code == 200
    assert "同日 DDL 去重" in st_res.json()["default_sop_persona"]
    assert "同日 DDL 去重" in st_res.json()["settings"]["sop_persona"]

    # 2. Create a monthly DDL on 2026-12-08 with existing progress_note
    ddl_res = client.post(
        "/api/tasks",
        json={
            "title": "完成项目 A 架构设计方案",
            "description": "产出完整系统架构图并通过技术评审",
            "priority": "P0",
            "plan_level": "month",
            "scheduled_date": "2026-12-08",
            "progress_note": "已完成 50% 核心模块拆解",
        },
    )
    assert ddl_res.status_code == 200
    ddl_id = ddl_res.json()["task"]["id"]

    # 3. Generate a day plan for 2026-12-08 where AI outputs a highly similar task (even without explicit merge_ddl_task_id)
    captured = []

    async def fake_day_draft(messages, **kwargs):
        captured.extend(messages)
        payload = {
            "title": "2026-12-08 每日执行计划草案",
            "summary": "承接月度 DDL 并安排具体执行时段。",
            "markdown": "## 三、今日精确时间块排期\n- 09:30–11:30 推进项目 A 架构设计方案",
            "goals": [],
            "tasks": [
                {
                    "title": "推进项目 A 架构设计方案",
                    "description": "完成剩余接口设计与评审 PPT",
                    "priority": "P1",
                    "scheduled_date": "2026-12-08",
                    "start_time": "09:30",
                    "end_time": "11:30",
                    "duration_minutes": 120,
                    "is_locked": False,
                },
                {
                    "title": "例行团队站会同步",
                    "description": "15 分钟同步阻塞项",
                    "priority": "P2",
                    "scheduled_date": "2026-12-08",
                    "start_time": "14:00",
                    "end_time": "14:30",
                    "duration_minutes": 30,
                    "is_locked": False,
                },
            ],
        }
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-2.5-pro", "Gem", "gemini", 80, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_day_draft):
        gen_res = client.post("/api/drafts/generate", json={"level": "day", "period_key": "2026-12-08"})
        assert gen_res.status_code == 200
        draft_id = gen_res.json()["draft"]["id"]

    # Verify same_day_ddl_tasks was injected into planning context
    assert any("same_day_ddl_tasks" in m["content"] and ddl_id in m["content"] for m in captured)

    # 4. Approve the day plan -> must merge with the DDL instead of creating duplicate!
    app_res = client.post(f"/api/drafts/{draft_id}/approve")
    assert app_res.status_code == 200

    day_tasks = client.get("/api/tasks?scheduled_date=2026-12-08").json()["tasks"]
    assert len(day_tasks) == 2  # Only 1 merged architecture task + 1 standup task (NO duplicate!)

    arch_task = next(t for t in day_tasks if "架构设计方案" in t["title"])
    assert arch_task["id"] == ddl_id
    assert arch_task["plan_level"] == "day"
    assert arch_task["start_time"] == "09:30"
    assert arch_task["end_time"] == "11:30"
    assert arch_task["priority"] == "P0"  # Higher priority preserved from DDL
    assert arch_task["progress_note"] == "已完成 50% 核心模块拆解"  # Existing DDL progress preserved!
    assert "产出完整系统架构图并通过技术评审" in arch_task["description"]
    assert "完成剩余接口设计与评审 PPT" in arch_task["description"]


def test_reschedule_dataset_dashboard_review_and_planning_7d_context(client: TestClient):
    from datetime import date, timedelta

    today_d = date.today()
    today_str = today_d.isoformat()
    tomorrow_str = (today_d + timedelta(days=1)).isoformat()

    # 1. Create tasks on today and apply a dynamic reschedule (urgent interrupt + split + defer)
    t1 = client.post(
        "/api/tasks",
        json={
            "title": "核心需求评审",
            "priority": "P0",
            "scheduled_date": today_str,
            "start_time": "09:30",
            "end_time": "11:30",
        },
    ).json()["task"]
    t2 = client.post(
        "/api/tasks",
        json={
            "title": "整理非紧急文档",
            "priority": "P2",
            "scheduled_date": today_str,
            "start_time": "15:00",
            "end_time": "16:00",
        },
    ).json()["task"]

    apply_res = client.post(
        "/api/reschedule/apply",
        json={
            "target_date": today_str,
            "situation": "临时插入 1 小时线上紧急排查，把进行中任务拆分为续做并顺延低优文档",
            "window_start": "10:15",
            "window_end": "20:00",
            "model_used": "gemini/gemini-2.5-pro",
            "after_tasks": [
                {
                    "id": t1["id"],
                    "title": t1["title"],
                    "scheduled_date": today_str,
                    "start_time": "09:30",
                    "end_time": "10:15",
                    "duration_minutes": 45,
                    "old_status": "in_progress",
                    "new_status": "interrupted",
                }
            ],
            "new_tasks": [
                {
                    "kind": "urgent",
                    "title": "线上紧急故障排查",
                    "priority": "P0",
                    "scheduled_date": today_str,
                    "start_time": "10:15",
                    "end_time": "11:15",
                    "duration_minutes": 60,
                    "is_locked": True,
                },
                {
                    "kind": "continuation",
                    "split_from_task_id": t1["id"],
                    "title": "核心需求评审（续）",
                    "priority": "P0",
                    "scheduled_date": today_str,
                    "start_time": "11:15",
                    "end_time": "12:00",
                    "duration_minutes": 45,
                },
            ],
            "deferred_tasks": [
                {
                    "id": t2["id"],
                    "title": t2["title"],
                    "defer_to_date": tomorrow_str,
                    "defer_reason": "紧急插队挤占时段",
                }
            ],
        },
    )
    assert apply_res.status_code == 200

    # 2. Verify reschedule_events dataset endpoint & Dashboard analytics
    ev_res = client.get(f"/api/reschedule/events?start_date={today_str}&end_date={today_str}")
    assert ev_res.status_code == 200
    ev_analytics = ev_res.json()["analytics"]
    assert ev_analytics["total_events"] >= 1
    assert ev_analytics["total_urgent_inserted"] == 1
    assert ev_analytics["total_split_continuations"] == 1
    assert ev_analytics["total_deferred_by_reschedule"] == 1
    assert ev_analytics["category_breakdown"].get("紧急插入/打断") == 1

    dash_res = client.get("/api/dashboard?level=week")
    assert dash_res.status_code == 200
    dash_rs = dash_res.json()["metrics"]["reschedule_analytics"]
    assert dash_rs["total_events"] >= 1
    assert dash_rs["total_urgent_inserted"] >= 1
    assert len(dash_rs["events"]) >= 1

    # 3. Verify period review injects reschedule_analytics into prompt
    review_msgs = []

    async def fake_rev(messages, **kwargs):
        review_msgs.extend(messages)
        return LLMResponse(
            json.dumps({"markdown": "## 一、核心数据\n| 指标 | 数值 |\n| --- | --- |\n| 动态重排次数 | 1 |", "kr_updates": [], "goal_updates": []}, ensure_ascii=False),
            "gemini/gemini-2.5-pro",
            "Gem",
            "gemini",
            90,
            {},
        )

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_rev):
        rev = client.post("/api/reviews/generate", json={"level": "week"})
        assert rev.status_code == 200
    assert len(review_msgs) >= 2
    rev_payload = json.loads(review_msgs[1]["content"])
    assert rev_payload["reschedule_analytics"]["total_events"] >= 1
    assert rev_payload["reschedule_analytics"]["total_urgent_inserted"] >= 1

    # 4. Verify plan draft generation injects recent_7d_reschedule_dataset into planning context
    plan_msgs = []

    async def fake_plan(messages, **kwargs):
        plan_msgs.extend(messages)
        return LLMResponse(
            json.dumps(
                {
                    "title": f"{tomorrow_str} 每日计划草案",
                    "summary": "已参考近 1 周紧急打断数据预留缓冲时段。",
                    "markdown": "## 三、今日精确时间块排期\n- 10:00–11:00 整理非紧急文档",
                    "goals": [],
                    "tasks": [],
                },
                ensure_ascii=False,
            ),
            "gemini/gemini-2.5-pro",
            "Gem",
            "gemini",
            85,
            {},
        )

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_plan):
        gen = client.post("/api/drafts/generate", json={"level": "day", "period_key": tomorrow_str})
        assert gen.status_code == 200
    assert any("recent_7d_reschedule_dataset" in m["content"] and "线上紧急排查" in m["content"] for m in plan_msgs)


def test_deferred_done_status_metrics_and_review(client: TestClient):
    from datetime import date

    today_str = date.today().isoformat()
    t = client.post(
        "/api/tasks",
        json={
            "title": "补交付接口性能压测报告",
            "priority": "P0",
            "scheduled_date": today_str,
            "start_time": "14:00",
            "end_time": "15:00",
            "duration_minutes": 60,
        },
    ).json()["task"]

    # Transition to deferred_done with progress_note
    p = client.patch(
        f"/api/tasks/{t['id']}",
        json={
            "status": "deferred_done",
            "defer_reason": "压测环境排队顺延一天",
            "progress_note": "已完成全量压测并归档 QPS 报告，P99 达标",
        },
    )
    assert p.status_code == 200
    assert p.json()["task"]["status"] == "deferred_done"
    assert p.json()["task"]["progress_note"] == "已完成全量压测并归档 QPS 报告，P99 达标"

    # Dashboard metrics count deferred_done as completed AND expose deferred_done_tasks
    dash = client.get("/api/dashboard?level=day").json()["metrics"]
    assert dash["completed_tasks"] == 1
    assert dash["deferred_done_tasks"] == 1
    assert dash["completion_rate"] == 100.0
    assert dash["p0_completed"] == 1
    assert dash["focus_minutes"] == 60

    # Review prompt includes deferred_done inside completed_tasks_detail with status & progress_note
    captured = []

    async def fake_rev(messages, **kwargs):
        captured.extend(messages)
        return LLMResponse(
            json.dumps({"markdown": "## 一、核心数据\n| 指标 | 数值 |\n| --- | --- |\n| 已完成 | 1 |", "kr_updates": [], "goal_updates": []}, ensure_ascii=False),
            "gemini/gemini-2.5-pro",
            "Gem",
            "gemini",
            70,
            {},
        )

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_rev):
        rev = client.post("/api/reviews/generate", json={"level": "week"})
        assert rev.status_code == 200
    rev_payload = json.loads(captured[1]["content"])
    assert rev_payload["deferred_done_tasks"] == 1
    assert any(
        item["status"] == "deferred_done" and "QPS 报告" in item["progress_note"]
        for item in rev_payload["completed_tasks_detail"]
    )


def test_dashboard_period_switching_across_levels(client: TestClient):
    # Seed tasks across two different dates/months/years
    t_past = client.post(
        "/api/tasks",
        json={
            "title": "历史月度里程碑",
            "priority": "P0",
            "scheduled_date": "2026-10-15",
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
        },
    ).json()["task"]
    client.patch(f"/api/tasks/{t_past['id']}", json={"status": "done"})

    t_nov = client.post(
        "/api/tasks",
        json={
            "title": "十一月任务",
            "priority": "P1",
            "scheduled_date": "2026-11-12",
            "start_time": "14:00",
            "end_time": "15:00",
            "duration_minutes": 60,
        },
    ).json()["task"]

    # Day switch -> 2026-10-15
    d_day = client.get("/api/dashboard?level=day&period_key=2026-10-15").json()["metrics"]
    assert d_day["period_key"] == "2026-10-15"
    assert d_day["total_tasks"] == 1 and d_day["completed_tasks"] == 1

    # Week switch -> 2026-W42 (contains 2026-10-15)
    d_week = client.get("/api/dashboard?level=week&period_key=2026-W42").json()["metrics"]
    assert d_week["period_key"] == "2026-W42"
    assert d_week["completed_tasks"] == 1

    # Month switch -> 2026-11 (contains only t_nov, not t_past)
    d_month = client.get("/api/dashboard?level=month&period_key=2026-11").json()["metrics"]
    assert d_month["period_key"] == "2026-11"
    assert d_month["total_tasks"] == 1 and d_month["completed_tasks"] == 0

    # Year switch -> 2026 (contains both)
    d_year = client.get("/api/dashboard?level=year&period_key=2026").json()["metrics"]
    assert d_year["period_key"] == "2026"
    assert d_year["total_tasks"] >= 2 and d_year["completed_tasks"] >= 1


def test_user_register_login_profile_and_password_flow(client: TestClient):
    # Register a new user
    reg = client.post(
        "/api/auth/register",
        json={
            "username": "alice_sop",
            "password": "secret123",
            "display_name": "Alice",
            "email": "alice@example.com",
        },
    )
    assert reg.status_code == 200
    reg_data = reg.json()
    assert reg_data["ok"] is True
    assert reg_data["profile"]["username"] == "alice_sop"
    assert reg_data["profile"]["display_name"] == "Alice"
    alice_headers = {"Authorization": f"Bearer {reg_data['token']}"}

    # Duplicate username rejected with 409
    dup = client.post("/api/auth/register", json={"username": "ALICE_SOP", "password": "secret123"})
    assert dup.status_code == 409

    # Login with username + password
    login_ok = client.post("/api/auth/login", json={"username": "alice_sop", "password": "secret123"})
    assert login_ok.status_code == 200
    assert login_ok.json()["profile"]["username"] == "alice_sop"

    # Update profile (display_name, username, avatar_url, avatar_color, bio)
    upd = client.put(
        "/api/auth/profile",
        headers=alice_headers,
        json={
            "username": "alice_pro",
            "display_name": "Alice Pro",
            "bio": "聚焦核心目标",
            "avatar_url": "🚀",
            "avatar_color": "#AF52DE",
        },
    )
    assert upd.status_code == 200
    upd_data = upd.json()
    assert upd_data["profile"]["username"] == "alice_pro"
    assert upd_data["profile"]["display_name"] == "Alice Pro"
    assert upd_data["profile"]["avatar_url"] == "🚀"
    assert upd_data["profile"]["avatar_color"] == "#AF52DE"
    new_headers = {"Authorization": f"Bearer {upd_data['token']}"}

    # /api/auth/me reflects updated profile
    me = client.get("/api/auth/me", headers=new_headers)
    assert me.status_code == 200
    assert me.json()["profile"]["username"] == "alice_pro"

    # Change password & verify login with new password
    pw_chg = client.put(
        "/api/auth/password",
        headers=new_headers,
        json={"current_password": "secret123", "new_password": "newpass456"},
    )
    assert pw_chg.status_code == 200
    assert client.post("/api/auth/login", json={"username": "alice_pro", "password": "secret123"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "alice_pro", "password": "newpass456"}).status_code == 200

    # Users list includes owner + alice_pro without leaking password_hash
    ulist = client.get("/api/auth/users", headers=new_headers)
    assert ulist.status_code == 200
    users = ulist.json()["users"]
    assert any(u["username"] == "alice_pro" for u in users)
    assert all("password_hash" not in u for u in users)


def test_appearance_theme_and_liquid_glass_opacity_settings(client: TestClient):
    res = client.put(
        "/api/settings",
        json={"appearance_config": {"theme_mode": "dark", "liquid_glass_opacity": 0.35}},
    )
    assert res.status_code == 200
    app_cfg = res.json()["settings"]["appearance_config"]
    assert app_cfg["theme_mode"] == "dark"
    assert app_cfg["liquid_glass_opacity"] == 0.35

    # Clamping & fallback validation
    res2 = client.put(
        "/api/settings",
        json={"appearance_config": {"theme_mode": "invalid_mode", "liquid_glass_opacity": 2.5}},
    )
    assert res2.status_code == 200
    app_cfg2 = res2.json()["settings"]["appearance_config"]
    assert app_cfg2["theme_mode"] == "system"
    assert app_cfg2["liquid_glass_opacity"] == 0.95


def test_deferred_done_completed_at_and_reschedule_delete_with_reason(client: TestClient):
    from datetime import datetime

    today = datetime.now().strftime("%Y-%m-%d")
    t1 = client.post(
        "/api/tasks",
        json={
            "title": "延期交付性能压测报告",
            "priority": "P0",
            "scheduled_date": today,
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
        },
    ).json()["task"]
    t2 = client.post(
        "/api/tasks",
        json={
            "title": "可取消的例行同步会",
            "priority": "P2",
            "scheduled_date": today,
            "start_time": "15:00",
            "end_time": "16:00",
            "duration_minutes": 60,
        },
    ).json()["task"]

    # Invalid completed_at format -> 400
    bad_patch = client.patch(
        f"/api/tasks/{t1['id']}",
        json={"status": "deferred_done", "progress_note": "已交付", "completed_at": "invalid-time"},
    )
    assert bad_patch.status_code == 400

    # Valid completed_at saved on deferred_done
    ok_patch = client.patch(
        f"/api/tasks/{t1['id']}",
        json={"status": "deferred_done", "progress_note": "晚 3 小时完成交付", "completed_at": f"{today} 14:25"},
    )
    assert ok_patch.status_code == 200
    assert ok_patch.json()["task"]["status"] == "deferred_done"
    assert ok_patch.json()["task"]["completed_at"] == f"{today} 14:25"

    # Reschedule delete without reason -> 400
    bad_del = client.post(
        "/api/reschedule/apply",
        json={
            "after_tasks": [],
            "deferred_tasks": [],
            "new_tasks": [],
            "deleted_tasks": [{"id": t2["id"], "title": t2["title"], "delete_reason": "   "}],
            "target_date": today,
        },
    )
    assert bad_del.status_code == 400

    # Reschedule delete with reason -> cancels task, hides from default /api/tasks, logs in reschedule_events
    ok_del = client.post(
        "/api/reschedule/apply",
        json={
            "after_tasks": [],
            "deferred_tasks": [],
            "new_tasks": [],
            "deleted_tasks": [
                {"id": t2["id"], "title": t2["title"], "scheduled_date": today, "delete_reason": "会议已取消改为异步文档同步"}
            ],
            "target_date": today,
            "situation": "下午日程精简",
        },
    )
    assert ok_del.status_code == 200
    assert ok_del.json()["deleted_count"] == 1

    active_tasks = client.get(f"/api/tasks?scheduled_date={today}").json()["tasks"]
    assert all(x["id"] != t2["id"] for x in active_tasks)
    assert any(x["id"] == t1["id"] and x["completed_at"] == f"{today} 14:25" for x in active_tasks)

    events = client.get(f"/api/reschedule/events?start_date={today}&end_date={today}").json()["analytics"]
    assert events["total_deleted_by_reschedule"] >= 1
    assert any(
        ev["deleted_count"] == 1 and ev["deleted_tasks"][0]["delete_reason"] == "会议已取消改为异步文档同步"
        for ev in events["events"]
    )


def test_multi_user_data_isolation(client: TestClient):
    import asyncio
    from backend import database as db_mod
    from backend.services.scheduler import sop_scheduler

    # Capture owner's auth header before registering a second user
    owner_auth = client.headers.get("Authorization")
    assert owner_auth
    owner_headers = {"Authorization": owner_auth}

    # 1. Seed owner workspace with task, goal, provider, and custom setting
    og = client.post(
        "/api/goals",
        headers=owner_headers,
        json={"title": "Owner 私密年度目标", "level": "year", "period_key": "2026"},
    )
    assert og.status_code == 200
    ot = client.post(
        "/api/tasks",
        headers=owner_headers,
        json={"title": "Owner 私密日程", "priority": "P0", "scheduled_date": "2026-12-10"},
    )
    assert ot.status_code == 200
    op = client.post(
        "/api/providers",
        headers=owner_headers,
        json={
            "name": "Owner Private LLM",
            "provider_type": "deepseek",
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-owner-secret",
            "model_name": "gpt-owner",
            "is_default": True,
        },
    )
    assert op.status_code == 200
    os_res = client.put("/api/settings", headers=owner_headers, json={"work_start": "08:00"})
    assert os_res.status_code == 200

    # 2. Register a brand-new user and verify complete isolation (zero owner data visible)
    reg = client.post(
        "/api/auth/register",
        json={
            "username": "bob_isolated",
            "display_name": "Bob",
            "password": "bob_password_123",
        },
    )
    assert reg.status_code == 200
    bob_body = reg.json()
    bob_uid = bob_body["profile"]["id"]
    bob_headers = {"Authorization": f"Bearer {bob_body['token']}"}

    bob_db_path = db_mod.db.resolve_db_path(bob_uid)
    assert bob_db_path.exists()
    assert bob_db_path != db_mod.db.db_path

    assert client.get("/api/tasks", headers=bob_headers).json()["tasks"] == []
    assert client.get("/api/goals", headers=bob_headers).json()["goals"] == []
    assert client.get("/api/drafts", headers=bob_headers).json()["drafts"] == []
    assert client.get("/api/providers", headers=bob_headers).json()["providers"] == []
    assert client.get("/api/reviews", headers=bob_headers).json()["reviews"] == []
    assert client.get("/api/settings", headers=bob_headers).json()["settings"]["work_start"] == "09:00"
    assert client.get("/api/dashboard", headers=bob_headers).json()["metrics"]["total_tasks"] == 0

    # 3. Create Bob's own data and verify Bob sees only Bob's data
    bt = client.post(
        "/api/tasks",
        headers=bob_headers,
        json={"title": "Bob 专属任务", "priority": "P1", "scheduled_date": "2026-12-10"},
    )
    assert bt.status_code == 200
    bg = client.post(
        "/api/goals",
        headers=bob_headers,
        json={"title": "Bob 专属目标", "level": "month", "period_key": "2026-12"},
    )
    assert bg.status_code == 200
    bp = client.post(
        "/api/providers",
        headers=bob_headers,
        json={
            "name": "Bob Private LLM",
            "provider_type": "deepseek",
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-bob-secret",
            "model_name": "gpt-bob",
            "is_default": True,
        },
    )
    assert bp.status_code == 200
    client.put("/api/settings", headers=bob_headers, json={"work_start": "10:30"})

    bob_tasks = client.get("/api/tasks", headers=bob_headers).json()["tasks"]
    assert [t["title"] for t in bob_tasks] == ["Bob 专属任务"]
    bob_goals = client.get("/api/goals", headers=bob_headers).json()["goals"]
    assert [g["title"] for g in bob_goals] == ["Bob 专属目标"]
    bob_provs = client.get("/api/providers", headers=bob_headers).json()["providers"]
    assert [p["name"] for p in bob_provs] == ["Bob Private LLM"]
    assert client.get("/api/settings", headers=bob_headers).json()["settings"]["work_start"] == "10:30"

    # 4. Verify Owner's data is completely untouched and contains zero Bob records
    owner_tasks = client.get("/api/tasks", headers=owner_headers).json()["tasks"]
    assert [t["title"] for t in owner_tasks] == ["Owner 私密日程"]
    owner_goals = client.get("/api/goals", headers=owner_headers).json()["goals"]
    assert [g["title"] for g in owner_goals] == ["Owner 私密年度目标"]
    owner_provs = client.get("/api/providers", headers=owner_headers).json()["providers"]
    assert [p["name"] for p in owner_provs] == ["Owner Private LLM"]
    assert client.get("/api/settings", headers=owner_headers).json()["settings"]["work_start"] == "08:00"

    # 5. Scheduler multi-user reminder scan runs cleanly across all isolated user DBs
    scan_res = asyncio.run(sop_scheduler.check_due_task_reminders())
    assert "checked" in scan_res and "sent_ids" in scan_res


def test_web_push_auto_vapid_subscribe_send_and_prune(client: TestClient):
    import base64
    from backend.services import notifier as ntf_mod

    # 1. Auto-generate & persist VAPID public key (65-byte uncompressed P-256 point, base64url)
    k1 = client.get("/api/notifications/vapid-key")
    assert k1.status_code == 200
    pub1 = k1.json()["public_key"]
    assert pub1
    padded = pub1 + "=" * ((4 - len(pub1) % 4) % 4)
    raw_pub = base64.urlsafe_b64decode(padded)
    assert len(raw_pub) == 65 and raw_pub[0] == 0x04

    k2 = client.get("/api/notifications/vapid-key")
    assert k2.json()["public_key"] == pub1

    # 2. Subscribe an Apple APNs Web Push endpoint & verify listing
    apple_ep = "https://web.push.apple.com/Q_test_device_token_12345"
    sub_res = client.post(
        "/api/notifications/subscribe",
        json={
            "endpoint": apple_ep,
            "keys": {"p256dh": "BTestP256dhKeyValue", "auth": "TestAuthSecret"},
        },
    )
    assert sub_res.status_code == 200
    assert sub_res.json()["ok"] is True

    list_res = client.get("/api/notifications/subscriptions")
    assert list_res.status_code == 200
    body = list_res.json()
    assert body["web_push_ready"] is True
    assert len(body["subscriptions"]) == 1
    assert body["subscriptions"][0]["platform"] == "Apple (iOS / macOS)"

    # 3. Trigger test notification -> verify webpush called with valid non-.local VAPID claim
    sent_calls = []

    def fake_webpush(**kwargs):
        sent_calls.append(kwargs)
        return None

    with patch.object(ntf_mod, "webpush", side_effect=fake_webpush):
        t_res = client.post("/api/notifications/test")
    assert t_res.status_code == 200
    wp_results = t_res.json()["results"]["web_push"]
    assert len(wp_results) == 1 and wp_results[0]["ok"] is True
    assert len(sent_calls) == 1
    assert not sent_calls[0]["vapid_claims"]["sub"].endswith(".local")
    assert sent_calls[0]["headers"]["Urgency"] == "high"

    # 4. Expired endpoint (410 Gone) -> automatically pruned from DB
    class FakeResp410:
        status_code = 410

    def fake_webpush_410(**kwargs):
        exc = ntf_mod.WebPushException("410 Gone")
        exc.response = FakeResp410()
        raise exc

    with patch.object(ntf_mod, "webpush", side_effect=fake_webpush_410):
        t_res2 = client.post("/api/notifications/test")
    assert t_res2.status_code == 200
    assert t_res2.json()["results"]["web_push"][0]["ok"] is False
    assert client.get("/api/notifications/subscriptions").json()["subscriptions"] == []

    # 5. Re-subscribe & explicit DELETE unsubscribe
    client.post(
        "/api/notifications/subscribe",
        json={"endpoint": apple_ep, "keys": {"p256dh": "BTestP256dhKeyValue", "auth": "TestAuthSecret"}},
    )
    assert len(client.get("/api/notifications/subscriptions").json()["subscriptions"]) == 1
    del_res = client.request("DELETE", "/api/notifications/subscribe", json={"endpoint": apple_ep})
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] == 1
    assert client.get("/api/notifications/subscriptions").json()["subscriptions"] == []


def test_reschedule_updates_task_description_and_gzip_enabled(client: TestClient):
    # 1. Create a task with an initial description
    t_res = client.post(
        "/api/tasks",
        json={
            "title": "下午需求评审",
            "description": "原始描述：全量接口评审（2小时）",
            "priority": "P0",
            "scheduled_date": "2026-12-12",
            "start_time": "14:00",
            "end_time": "16:00",
            "duration_minutes": 120,
        },
    )
    assert t_res.status_code == 200
    task = t_res.json()["task"]

    # 2. Simulate AI reschedule returning an updated description for the kept task
    async def fake_resched_chat(messages, **kwargs):
        payload = {
            "rationale": "压缩评审时长并聚焦支付与风控核心模块。",
            "in_progress_updates": [],
            "new_tasks": [],
            "kept_tasks": [
                {
                    "id": task["id"],
                    "title": task["title"],
                    "description": "压缩至 1 小时：仅聚焦支付模块与风控核心接口评审",
                    "priority": "P0",
                    "start_time": "15:00",
                    "end_time": "16:00",
                    "duration_minutes": 60,
                    "note": "缩短为 1 小时聚焦核心",
                }
            ],
            "deferred_tasks": [],
        }
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-2.5-pro", "Gem", "gemini", 90, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_resched_chat):
        prop_res = client.post(
            "/api/reschedule/propose",
            json={
                "situation": "下午需求评审改到 15:00-16:00，只评审支付和风控核心接口",
                "target_date": "2026-12-12",
                "new_start_time": "14:00",
            },
        )
    assert prop_res.status_code == 200
    proposal = prop_res.json()["proposal"]
    after = proposal["after_tasks"]
    assert len(after) == 1
    assert after[0]["description"] == "压缩至 1 小时：仅聚焦支付模块与风控核心接口评审"

    # 3. Apply reschedule and verify updated description is persisted in DB
    apply_res = client.post(
        "/api/reschedule/apply",
        json={
            "after_tasks": after,
            "deferred_tasks": [],
            "new_tasks": [],
            "target_date": "2026-12-12",
        },
    )
    assert apply_res.status_code == 200
    tasks_after = client.get("/api/tasks?scheduled_date=2026-12-12").json()["tasks"]
    updated = next(x for x in tasks_after if x["id"] == task["id"])
    assert updated["start_time"] == "15:00"
    assert updated["end_time"] == "16:00"
    assert updated["description"] == "压缩至 1 小时：仅聚焦支付模块与风控核心接口评审"

    # 4. Verify GZip compression & immutable cache header on versioned static assets
    js_res = client.get("/js/api.js?v=46", headers={"Accept-Encoding": "gzip"})
    assert js_res.status_code == 200
    assert "immutable" in (js_res.headers.get("cache-control") or "")
    assert js_res.headers.get("content-encoding") == "gzip"


def test_security_hardening_headers_probes_csrf_and_rate_limit(client: TestClient):
    from backend.services.security import security_guard

    # 1. Security headers & X-Request-ID present on every response
    h_res = client.get("/api/health")
    assert h_res.status_code == 200
    assert h_res.headers.get("x-content-type-options") == "nosniff"
    assert h_res.headers.get("x-frame-options") == "DENY"
    assert "default-src 'self'" in (h_res.headers.get("content-security-policy") or "")
    assert h_res.headers.get("x-request-id")

    # 2. Malicious scanner & query XSS probes are blocked with 403
    assert client.get("/.env").status_code == 403
    assert client.get("/wp-admin/install.php").status_code == 403
    assert client.get("/api/tasks?scheduled_date=<script>alert(1)</script>").status_code == 403

    # 3. Cross-origin cookie-only mutation blocked (CSRF defense)
    evil_res = client.post(
        "/api/tasks",
        headers={"Authorization": "", "Origin": "https://evil-attacker.example", "Host": "clotho-server.top"},
        json={"title": "CSRF test", "priority": "P2", "scheduled_date": "2026-12-10"},
    )
    assert evil_res.status_code == 403

    # 4. Sliding-window rate limiting & login brute-force lockout
    security_guard.reset()
    security_guard.enabled_in_tests = True
    orig_max_fail = security_guard.max_login_failures
    security_guard.max_login_failures = 3
    try:
        for _ in range(3):
            r = client.post("/api/auth/login", json={"username": "owner", "password": "wrong_password"})
            assert r.status_code == 401
        locked = client.post("/api/auth/login", json={"username": "owner", "password": "wrong_password"})
        assert locked.status_code == 429
    finally:
        security_guard.max_login_failures = orig_max_fail
        security_guard.enabled_in_tests = False
        security_guard.reset()


def test_custom_key_transport_and_storage_encryption(client: TestClient):
    import base64
    import sqlite3
    from backend import database as db_mod
    from backend.services.crypto_vault import aes_gcm_decrypt_bytes, aes_gcm_encrypt_bytes, derive_aes_key

    # 1. Configure custom passphrase + enable BOTH transport & storage encryption
    sec_upd = client.put(
        "/api/security/config",
        json={
            "custom_passphrase": "MySuperSecretClothoKey#2026",
            "transport_encryption_enabled": True,
            "storage_encryption_enabled": True,
        },
    )
    assert sec_upd.status_code == 200
    sec_cfg = sec_upd.json()["security"]
    assert sec_cfg["has_custom_key"] is True
    assert sec_cfg["transport_encryption_enabled"] is True
    assert sec_cfg["storage_encryption_enabled"] is True

    # Verify passphrase check endpoint
    assert client.post("/api/security/verify-passphrase", json={"passphrase": "MySuperSecretClothoKey#2026"}).status_code == 200
    assert client.post("/api/security/verify-passphrase", json={"passphrase": "wrong_key"}).status_code == 403

    # 2. Send an AES-256-GCM encrypted POST /api/tasks request & receive an AES-256-GCM encrypted response!
    salt = base64.b64decode(sec_cfg["salt_b64"])
    aes_key = derive_aes_key("MySuperSecretClothoKey#2026", salt)
    plain_req = json.dumps(
        {
            "title": "端到端加密核心机密日程",
            "description": "机密描述：Q4 架构重构方案",
            "priority": "P0",
            "scheduled_date": "2026-12-15",
            "start_time": "10:00",
            "end_time": "11:00",
        },
        ensure_ascii=False,
    ).encode("utf-8")
    iv_b64, ct_b64 = aes_gcm_encrypt_bytes(aes_key, plain_req)
    enc_res = client.post(
        "/api/tasks",
        headers={"X-Clotho-Encrypted": "1", "X-Clotho-Accept-Encrypted": "1"},
        json={"_enc": "v1", "iv": iv_b64, "ct": ct_b64},
    )
    assert enc_res.status_code == 200
    assert enc_res.headers.get("x-clotho-encrypted") == "1"
    enc_body = enc_res.json()
    assert enc_body["_enc"] == "v1"
    decrypted_resp = json.loads(aes_gcm_decrypt_bytes(aes_key, enc_body["iv"], enc_body["ct"]).decode("utf-8"))
    created_tid = decrypted_resp["task"]["id"]
    assert decrypted_resp["task"]["title"] == "端到端加密核心机密日程"

    # 3. Inspect raw SQLite file directly -> verify stored title & description are encrypted on disk (enc:v1:...)
    raw_conn = sqlite3.connect(str(db_mod.db.db_path))
    raw_row = raw_conn.execute("SELECT title, description FROM tasks WHERE id = ?", (created_tid,)).fetchone()
    raw_conn.close()
    assert raw_row is not None
    assert raw_row[0].startswith("enc:v1:")
    assert raw_row[1].startswith("enc:v1:")
    assert "机密" not in raw_row[0] and "机密" not in raw_row[1]

    # 4. Normal API read transparently decrypts back to plaintext
    tasks = client.get("/api/tasks?scheduled_date=2026-12-15").json()["tasks"]
    assert tasks[0]["title"] == "端到端加密核心机密日程"
    assert tasks[0]["description"] == "机密描述：Q4 架构重构方案"

    # 5. Rotate custom passphrase & disable storage encryption -> cleanly restores plaintext on disk
    rot = client.put(
        "/api/security/config",
        json={"custom_passphrase": "RotatedKey#2027", "storage_encryption_enabled": False, "transport_encryption_enabled": False},
    )
    assert rot.status_code == 200
    raw_conn2 = sqlite3.connect(str(db_mod.db.db_path))
    raw_row2 = raw_conn2.execute("SELECT title FROM tasks WHERE id = ?", (created_tid,)).fetchone()
    raw_conn2.close()
    assert raw_row2[0] == "端到端加密核心机密日程"


def test_backup_export_obsidian_apple_calendar_and_runtime_logs(client: TestClient, tmp_path: Path):
    import io
    import zipfile

    # Seed sample goal & task
    g = client.post(
        "/api/goals",
        json={"title": "年度架构演进 OKR", "level": "month", "period_key": "2026-12", "description": "聚焦高可用"},
    ).json()["goal"]
    client.post(
        "/api/tasks",
        json={
            "title": "编写 Obsidian 与苹果日历联动文档",
            "description": "补充导入步骤与订阅说明",
            "priority": "P0",
            "scheduled_date": "2026-12-16",
            "start_time": "09:30",
            "end_time": "10:30",
            "remind_before_minutes": 15,
            "goal_id": g["id"],
        },
    )

    # 1. Scheduled backup config + manual backups + retention + download + delete
    b_cfg = client.put(
        "/api/backups/config",
        json={"enabled": True, "frequency": "daily", "hour": 4, "minute": 30, "retain_count": 2, "encrypt_backup": False},
    )
    assert b_cfg.status_code == 200
    assert b_cfg.json()["config"]["hour"] == 4 and b_cfg.json()["config"]["minute"] == 30

    b1 = client.post("/api/backups/run").json()["backup"]
    dl = client.get(f"/api/backups/{b1['filename']}/download")
    assert dl.status_code == 200 and len(dl.content) > 1000
    assert client.delete(f"/api/backups/{b1['filename']}").status_code == 200

    # 2. Export ZIP for Notion & Obsidian (all-in-one bundle)
    exp = client.get("/api/export/download?format=bundle")
    assert exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
        names = set(zf.namelist())
        assert "Notion-Import/Tasks.csv" in names
        assert "Notion-Import/Goals_OKR.csv" in names
        assert "Obsidian-Vault/00-Dashboard/Clotho-MOC.md" in names
        assert "Obsidian-Vault/02-Daily/2026-12-16.md" in names
        tasks_csv = zf.read("Notion-Import/Tasks.csv").decode("utf-8-sig")
        assert "编写 Obsidian 与苹果日历联动文档" in tasks_csv
        obs_daily = zf.read("Obsidian-Vault/02-Daily/2026-12-16.md").decode("utf-8")
        assert "type: clotho-daily" in obs_daily and "[[01-Goals/" in obs_daily

    # 3. Obsidian integration direct vault sync + URI builder
    vault_dir = tmp_path / "MyObsidianVault"
    vault_dir.mkdir()
    obs_upd = client.put(
        "/api/integrations/obsidian",
        json={"enabled": True, "vault_name": "MyObsidianVault", "vault_path": str(vault_dir), "subfolder": "Clotho"},
    )
    assert obs_upd.status_code == 200
    sync_res = client.post("/api/integrations/obsidian/sync")
    assert sync_res.status_code == 200 and sync_res.json()["written_files"] >= 3
    assert (vault_dir / "Clotho" / "00-Dashboard" / "Clotho-MOC.md").exists()
    uri_res = client.get("/api/integrations/obsidian/daily-uri?date=2026-12-16")
    assert uri_res.status_code == 200 and uri_res.json()["uri"].startswith("obsidian://new?")

    # 4. Apple Calendar live ICS subscription feed & token rotation
    ac_upd = client.put(
        "/api/integrations/apple-calendar",
        json={"enabled": True, "mode": "ics_feed", "calendar_name": "Clotho 专属日程", "include_done": True},
    )
    assert ac_upd.status_code == 200
    ac_cfg = ac_upd.json()["apple_calendar"]
    feed_path = f"/api/integrations/apple-calendar/feed/{ac_cfg['user_id']}/{ac_cfg['feed_token']}.ics"
    ics_res = client.get(feed_path)
    assert ics_res.status_code == 200
    assert "BEGIN:VCALENDAR" in ics_res.text
    assert "BEGIN:VEVENT" in ics_res.text
    assert "BEGIN:VALARM" in ics_res.text
    assert "编写 Obsidian 与苹果日历联动文档" in ics_res.text
    assert client.get(f"/api/integrations/apple-calendar/feed/{ac_cfg['user_id']}/invalid_token.ics").status_code == 404

    rot = client.post("/api/integrations/apple-calendar/rotate-token")
    assert rot.status_code == 200
    assert client.get(feed_path).status_code == 404  # Old token invalidated!

    # 5. System runtime logs RBAC: non-admin receives 403; `owner` and `Dymone` both have full access
    regular_reg = client.post(
        "/api/auth/register",
        json={"username": "regular_viewer", "display_name": "Viewer", "password": "viewer_user_pass"},
    )
    assert regular_reg.status_code == 200
    regular_headers = {"Authorization": f"Bearer {regular_reg.json()['token']}"}
    assert client.get("/api/system/logs?limit=50", headers=regular_headers).status_code == 403
    assert client.get("/api/system/logs/download", headers=regular_headers).status_code == 403
    assert client.post("/api/system/logs/clear", headers=regular_headers).status_code == 403

    # `owner` can access runtime logs
    owner_logs = client.get("/api/system/logs?limit=50")
    assert owner_logs.status_code == 200

    dymone_reg = client.post(
        "/api/auth/register",
        json={"username": "Dymone", "display_name": "Dymone", "password": "dymone_admin_pass"},
    )
    assert dymone_reg.status_code == 200
    dymone_body = dymone_reg.json()
    assert dymone_body["profile"]["is_admin"] is True
    assert dymone_body["profile"]["role"] == "admin"
    dymone_headers = {"Authorization": f"Bearer {dymone_body['token']}"}

    logs_res = client.get("/api/system/logs?limit=50", headers=dymone_headers)
    assert logs_res.status_code == 200
    assert logs_res.json()["total"] > 0
    log_dl = client.get("/api/system/logs/download", headers=dymone_headers)
    assert log_dl.status_code == 200 and "Clotho" in log_dl.text

    # 6. Background effect ("stars" / "snow") & auto-sync config (default 3 min, user customizable)
    def_settings = client.get("/api/settings", headers=dymone_headers).json()["settings"]
    assert def_settings["appearance_config"]["bg_effect"] == "stars"
    assert def_settings["sync_config"]["auto_sync_enabled"] is True
    assert def_settings["sync_config"]["interval_minutes"] == 3

    upd_cfg = client.put(
        "/api/settings",
        headers=dymone_headers,
        json={
            "appearance_config": {"theme_mode": "dark", "liquid_glass_opacity": 0.62, "bg_effect": "snow"},
            "sync_config": {"auto_sync_enabled": True, "interval_minutes": 5},
        },
    )
    assert upd_cfg.status_code == 200
    st2 = upd_cfg.json()["settings"]
    assert st2["appearance_config"]["bg_effect"] == "snow"
    assert st2["sync_config"] == {"auto_sync_enabled": True, "interval_minutes": 5}

    # Verify clamping & invalid fallback
    upd_clamp = client.put(
        "/api/settings",
        headers=dymone_headers,
        json={
            "appearance_config": {"bg_effect": "invalid_fx"},
            "sync_config": {"auto_sync_enabled": False, "interval_minutes": 999},
        },
    )
    assert upd_clamp.status_code == 200
    st3 = upd_clamp.json()["settings"]
    assert st3["appearance_config"]["bg_effect"] == "stars"
    assert st3["sync_config"] == {"auto_sync_enabled": False, "interval_minutes": 120}


def test_async_review_generation_job_lifecycle(client):
    """POST /api/reviews/generate-async queues a tracked review_jobs record, runs asynchronously, and can be listed/deleted."""
    import time

    fake_review = {
        "id": "rev_async_test_1",
        "title": "2026-W49 周复盘总结",
        "level": "week",
        "period_key": "2026-W49",
        "model_used": "mock/test-model",
        "okr_writebacks": [
            {"type": "kr", "kr_id": "kr_1", "title": "测试 KR", "old_progress": 20, "new_progress": 60, "evidence": "完成 2 项任务"}
        ],
        "updated_goal_ids": [],
    }

    async def fake_gen(level, period_key=None, provider_id=None):
        return fake_review

    with patch("backend.services.sop_engine.sop_engine.generate_period_review", side_effect=fake_gen):
        start_res = client.post("/api/reviews/generate-async", json={"level": "week", "period_key": "2026-W49"})
        assert start_res.status_code == 200
        job = start_res.json()["job"]
        assert job["id"].startswith("rvj_")
        assert job["level"] == "week"

        # Poll until background task completes
        final_job = None
        for _ in range(30):
            list_res = client.get("/api/reviews/jobs")
            assert list_res.status_code == 200
            jobs = list_res.json()["jobs"]
            matched = [j for j in jobs if j["id"] == job["id"]]
            if matched and matched[0]["status"] == "done":
                final_job = matched[0]
                break
            time.sleep(0.05)

    assert final_job is not None
    assert final_job["review_id"] == "rev_async_test_1"
    assert final_job["writeback_count"] == 1
    assert final_job["progress"] == 100

    del_res = client.delete(f"/api/reviews/jobs/{job['id']}")
    assert del_res.status_code == 200
    after_jobs = client.get("/api/reviews/jobs").json()["jobs"]
    assert all(j["id"] != job["id"] for j in after_jobs)


def test_smart_schedule_creates_tasks_when_day_is_empty(client):
    """When today's schedule is empty, /api/reschedule/propose creates a fresh daily schedule instead of returning empty."""
    llm_reply = {
        "rationale": "今日日程为空，已按你的描述与时间约束生成 2 项时间块任务。",
        "in_progress_updates": [],
        "new_tasks": [
            {
                "title": "撰写产品需求文档",
                "description": "完成核心流程图与边界条件说明",
                "priority": "P0",
                "start_time": "10:00",
                "end_time": "11:30",
                "duration_minutes": 90,
                "status": "todo",
                "is_locked": False,
                "kind": "planned",
                "note": "AI 智能排程新建",
            },
            {
                "title": "下午外出沟通",
                "description": "现场对接核心需求",
                "priority": "P1",
                "start_time": "16:00",
                "end_time": "17:00",
                "duration_minutes": 60,
                "status": "todo",
                "is_locked": True,
                "kind": "planned",
                "note": "固定外出",
            },
        ],
        "kept_tasks": [],
        "deferred_tasks": [],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(llm_reply, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 60, {})),
    ):
        prop_res = client.post(
            "/api/reschedule/propose",
            json={"situation": "上午写需求文档，下午 4 点外出沟通", "target_date": "2026-12-18", "new_start_time": "09:30"},
        )
    assert prop_res.status_code == 200
    proposal = prop_res.json()["proposal"]
    assert proposal["mode"] == "create"
    assert len(proposal["new_tasks"]) == 2
    assert proposal["new_tasks"][0]["kind"] == "planned"
    assert proposal["new_tasks"][0]["is_locked"] is False

    apply_res = client.post(
        "/api/reschedule/apply",
        json={
            "target_date": "2026-12-18",
            "after_tasks": proposal["after_tasks"],
            "new_tasks": proposal["new_tasks"],
            "deferred_tasks": [],
            "situation": "上午写需求文档，下午 4 点外出沟通",
        },
    )
    assert apply_res.status_code == 200
    day_tasks = client.get("/api/tasks?scheduled_date=2026-12-18").json()["tasks"]
    assert len(day_tasks) == 2
    assert any(t["title"] == "撰写产品需求文档" and t["start_time"] == "10:00" for t in day_tasks)


def test_annual_goal_wizard_and_monthly_decomposition(client):
    import time

    wizard_round1 = {
        "draft": {
            "objective_title": "完成核心项目独立负责并建立专业影响力",
            "description": "兼顾项目交付与方法论沉淀",
            "rationale": "将年度目标拆为可量化交付与认证两项核心结果",
            "key_results": [
                {"title": "独立主导 2 个核心版本按期上线", "metric_name": "上线项目数", "target_value": 2, "unit": "个", "weight": 60, "criteria": "零 P0 事故按期交付"},
                {"title": "通过专业架构师认证", "metric_name": "考试状态", "target_value": 100, "unit": "%", "weight": 40, "criteria": "拿到正式证书"},
            ],
        },
        "questions": [
            {
                "id": "q1",
                "question": "今年在职业交付与考证之间的精力分配更偏向哪种？",
                "options": ["项目交付为主（7:3）", "两者均衡推进（5:5）"],
                "placeholder": "输入自定义比例",
            }
        ],
        "ready_to_confirm": False,
    }
    wizard_round2 = {
        "draft": {
            "objective_title": "主导核心项目高质交付并顺带拿下专业认证",
            "description": "以 7:3 精力分配主攻项目交付",
            "rationale": "已按用户决策将项目交付权重提升至 70%",
            "key_results": [
                {"title": "独立主导 2 个核心版本按期上线", "metric_name": "上线项目数", "target_value": 2, "unit": "个", "weight": 70, "criteria": "零 P0 事故按期交付"},
                {"title": "通过专业架构师认证", "metric_name": "考试状态", "target_value": 100, "unit": "%", "weight": 30, "criteria": "拿到正式证书"},
            ],
        },
        "questions": [],
        "ready_to_confirm": True,
    }

    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(side_effect=[
            LLMResponse(json.dumps(wizard_round1, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 50, {}),
            LLMResponse(json.dumps(wizard_round2, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 50, {}),
        ]),
    ):
        r1 = client.post(
            "/api/goals/annual-wizard/step",
            json={"period_key": "2026", "user_input": "今年想独立负责核心项目并考过专业证书", "round_num": 1},
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert len(d1["draft"]["key_results"]) == 2
        assert len(d1["questions"]) == 1

        r2 = client.post(
            "/api/goals/annual-wizard/step",
            json={
                "period_key": "2026",
                "user_input": "按项目优先",
                "current_draft": d1["draft"],
                "answers": [{"question": d1["questions"][0]["question"], "answer": "项目交付为主（7:3）"}],
                "round_num": 2,
            },
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["draft"]["key_results"][0]["weight"] == 70
        assert d2["ready_to_confirm"] is True

    # Create confirmed annual goal
    created_y = client.post(
        "/api/goals",
        json={
            "level": "year",
            "period_key": "2026",
            "title": d2["draft"]["title"],
            "description": d2["draft"]["description"],
            "is_draft": False,
            "key_results": d2["draft"]["key_results"],
        },
    )
    assert created_y.status_code == 200
    year_goal = created_y.json()["goal"]

    # Decompose Annual Goal into Monthly OKR async
    monthly_reply = {
        "objective_title": "完成首个核心项目架构设计与启动评审",
        "description": "承接年度项目交付目标",
        "rationale": "拆解年度 KR1 到 2026-12 月度里程碑",
        "key_results": [
            {"title": "完成核心系统 PRD 与技术方案评审", "metric_name": "评审文档", "target_value": 1, "unit": "份", "weight": 60, "criteria": "团队签字通过"},
            {"title": "完成架构师认证第一轮刷题", "metric_name": "刷题量", "target_value": 300, "unit": "题", "weight": 40, "criteria": "正确率>=80%"},
        ],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(monthly_reply, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 40, {})),
    ):
        dec_res = client.post(
            f"/api/goals/{year_goal['id']}/decompose-monthly-async",
            json={"month_period_key": "2026-12", "user_focus": "优先启动项目方案"},
        )
        assert dec_res.status_code == 200
        month_goal_id = dec_res.json()["goal"]["id"]
        assert dec_res.json()["goal"]["parent_id"] == year_goal["id"]
        assert dec_res.json()["goal"]["level"] == "month"

        done_goal = None
        for _ in range(40):
            goals_list = client.get("/api/goals").json()["goals"]
            cur = next((g for g in goals_list if g["id"] == month_goal_id), None)
            if cur and cur["extraction_status"] == "done":
                done_goal = cur
                break
            time.sleep(0.05)

    assert done_goal is not None
    assert len(done_goal["key_results"]) == 2
    assert sum(kr["weight"] for kr in done_goal["key_results"]) == 100


def test_three_pacing_modes_draft_generation_and_selective_mode_approval(client):
    llm_draft_reply = {
        "title": "2026-12-20 每日计划",
        "diff_notes": "已根据你的优先关键词生成硬核、普通、休闲三档推进方案。",
        "default_pacing_mode": "normal",
        "mode_variants": {
            "hardcore": {
                "label": "硬核模式",
                "intensity": "高密度冲刺 · 深度专注 6h+",
                "goal_progress_forecast": "当日推进周 KR1 +35%，KR2 +20%",
                "estimated_completion_time": "预计提前 2 天达成当周目标",
                "summary": "上午与下午双段深度攻坚",
                "markdown": "## 硬核模式日程\n- 09:00-12:00 核心攻坚\n- 14:00-17:00 性能压测\n- 17:30-19:00 复盘收尾",
                "goals": [],
                "tasks": [
                    {"title": "硬核核心攻坚", "description": "高强度开发", "priority": "P0", "scheduled_date": "2026-12-20", "start_time": "09:00", "end_time": "12:00", "duration_minutes": 180},
                    {"title": "硬核性能压测", "description": "全链路压测", "priority": "P0", "scheduled_date": "2026-12-20", "start_time": "14:00", "end_time": "17:00", "duration_minutes": 180},
                    {"title": "硬核复盘收尾", "description": "总结输出", "priority": "P1", "scheduled_date": "2026-12-20", "start_time": "17:30", "end_time": "19:00", "duration_minutes": 90},
                ],
            },
            "normal": {
                "label": "普通模式",
                "intensity": "稳健均衡 · 深度专注 4h",
                "goal_progress_forecast": "当日推进周 KR1 +20%，稳步按期达成",
                "estimated_completion_time": "预计按原定周日节点达成目标",
                "summary": "保持可持续的每日节奏",
                "markdown": "## 普通模式日程\n- 09:30-11:30 核心开发\n- 14:30-16:30 联调测试",
                "goals": [],
                "tasks": [
                    {"title": "普通核心开发", "description": "主流程开发", "priority": "P0", "scheduled_date": "2026-12-20", "start_time": "09:30", "end_time": "11:30", "duration_minutes": 120},
                    {"title": "普通联调测试", "description": "接口联调", "priority": "P1", "scheduled_date": "2026-12-20", "start_time": "14:30", "end_time": "16:30", "duration_minutes": 120},
                ],
            },
            "relaxed": {
                "label": "休闲模式",
                "intensity": "轻量保底 · 仅保核心 P0（2h）",
                "goal_progress_forecast": "当日推进周 KR1 +10%，保留恢复精力",
                "estimated_completion_time": "预计顺延约 1-2 天达成当周目标",
                "summary": "只做最关键的一件事",
                "markdown": "## 休闲模式日程\n- 10:00-12:00 轻量保底 P0",
                "goals": [],
                "tasks": [
                    {"title": "休闲保底核心任务", "description": "只做最关键 P0", "priority": "P0", "scheduled_date": "2026-12-20", "start_time": "10:00", "end_time": "12:00", "duration_minutes": 120},
                ],
            },
        },
    }

    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(llm_draft_reply, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 80, {})),
    ):
        gen_res = client.post(
            "/api/drafts/generate",
            json={
                "level": "day",
                "period_key": "2026-12-20",
                "pacing_mode": "normal",
                "priority_keywords": ["核心版本上线", "架构师认证"],
                "user_focus": "优先推进核心模块",
            },
        )
    assert gen_res.status_code == 200
    draft = gen_res.json()["draft"]
    structured = draft["latest_version"]["structured"]
    assert "mode_variants" in structured
    for m in ("hardcore", "normal", "relaxed"):
        assert m in structured["mode_variants"]
        assert structured["mode_variants"][m]["goal_progress_forecast"]
        assert structured["mode_variants"][m]["estimated_completion_time"]

    # Approve specifically choosing the "relaxed" mode
    app_res = client.post(f"/api/drafts/{draft['id']}/approve", json={"selected_mode": "relaxed"})
    assert app_res.status_code == 200
    created_tasks = app_res.json()["created_tasks"]
    assert len(created_tasks) == 1
    assert created_tasks[0]["title"] == "休闲保底核心任务"


def test_link_weekly_okr_to_monthly_okr(client):
    # Weekly OKR created BEFORE monthly OKR -> initially unlinked
    w_res = client.post(
        "/api/goals",
        json={"level": "week", "period_key": "2026-W50", "title": "本周完成初版原型", "is_draft": False},
    )
    assert w_res.status_code == 200
    week_goal = w_res.json()["goal"]
    assert week_goal["parent_id"] is None

    m_res = client.post(
        "/api/goals",
        json={"level": "month", "period_key": "2026-12", "title": "12 月上线新版本", "is_draft": False},
    )
    assert m_res.status_code == 200
    month_goal = m_res.json()["goal"]

    # One-click link weekly OKR to monthly OKR via PATCH
    patch_res = client.patch(f"/api/goals/{week_goal['id']}", json={"parent_id": month_goal["id"]})
    assert patch_res.status_code == 200
    assert patch_res.json()["goal"]["parent_id"] == month_goal["id"]


def test_annual_goal_tags_limit_cascade_and_legacy_backfill(client):
    # 1. Annual goal creation auto-adds its KR tags into 2026 tag pool
    y_res = client.post(
        "/api/goals",
        json={
            "level": "year",
            "period_key": "2026",
            "title": "年度创作与健康提升",
            "is_draft": False,
            "key_results": [
                {"title": "完成 12 幅色彩作业", "tag": "画画", "weight": 50},
                {"title": "每周跳舞健身并每日饮水 2L", "tag": "身体健康", "weight": 50},
            ],
        },
    )
    assert y_res.status_code == 200
    y_goal = y_res.json()["goal"]
    assert y_goal["key_results"][0]["tag"] == "画画"
    assert y_goal["key_results"][1]["tag"] == "身体健康"

    tags_res = client.get("/api/tags?year_key=2026")
    assert tags_res.status_code == 200
    tags_data = tags_res.json()
    assert tags_data["max_tags"] == 12
    tag_names = [t["name"] for t in tags_data["tags"]]
    assert "画画" in tag_names and "身体健康" in tag_names

    # 2. Monthly goal reuses existing tags from 2026 pool and ignores out-of-pool custom tag
    m_res = client.post(
        "/api/goals",
        json={
            "level": "month",
            "period_key": "2026-12",
            "title": "12 月色彩练习",
            "is_draft": False,
            "key_results": [
                {"title": "完成 2 张色彩作业", "tag": "画画", "weight": 60},
                {"title": "无关杂项", "tag": "不存在的新标签", "weight": 40},
            ],
        },
    )
    assert m_res.status_code == 200
    m_krs = m_res.json()["goal"]["key_results"]
    assert m_krs[0]["tag"] == "画画"
    assert m_krs[1]["tag"] == ""

    # 3. Rename tag cascades to both annual and monthly KRs
    paint_tag = next(t for t in tags_data["tags"] if t["name"] == "画画")
    ren_res = client.patch(f"/api/tags/{paint_tag['id']}", json={"name": "绘画创作"})
    assert ren_res.status_code == 200
    all_goals = client.get("/api/goals").json()["goals"]
    y_after = next(g for g in all_goals if g["id"] == y_goal["id"])
    assert y_after["key_results"][0]["tag"] == "绘画创作"

    # 4. Enforce strict 12 tags/year cap
    for idx in range(10):
        r = client.post("/api/tags", json={"year_key": "2026", "name": f"领域{idx + 1}"})
        assert r.status_code == 200
    r_over = client.post("/api/tags", json={"year_key": "2026", "name": "第十三个"})
    assert r_over.status_code == 400
    assert "12" in r_over.json()["detail"]

    # 5. Legacy untagged goal backfill via AI on 2025
    old_g = client.post(
        "/api/goals",
        json={
            "level": "month",
            "period_key": "2025-11",
            "title": "历史未打标签月度目标",
            "is_draft": False,
            "key_results": [
                {"title": "完成 3 幅速写作品", "weight": 50},
                {"title": "每周跑步 3 次", "weight": 50},
            ],
        },
    ).json()["goal"]
    assert old_g["key_results"][0]["tag"] == ""

    backfill_llm = {
        "tags": ["画画", "身体健康"],
        "goal_mappings": [
            {
                "goal_id": old_g["id"],
                "tag": "画画",
                "kr_tags": [
                    {"kr_id": old_g["key_results"][0]["id"], "tag": "画画"},
                    {"kr_id": old_g["key_results"][1]["id"], "tag": "身体健康"},
                ],
            }
        ],
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(backfill_llm, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 45, {})),
    ):
        bf_res = client.post("/api/tags/backfill", json={"year_key": "2025", "force": False})
    assert bf_res.status_code == 200
    bf_data = bf_res.json()
    assert bf_data["updated_krs"] == 2
    assert set(bf_data["tags"]) == {"画画", "身体健康"}

    refreshed = next(g for g in client.get("/api/goals").json()["goals"] if g["id"] == old_g["id"])
    assert refreshed["key_results"][0]["tag"] == "画画"
    assert refreshed["key_results"][1]["tag"] == "身体健康"


def test_draft_never_loses_structured_tasks_on_empty_variant_or_markdown_only(client):
    # Case A: LLM populates top-level tasks, but leaves mode_variants[*].tasks = [] while filling markdown
    reply_a = {
        "title": "2026-12-22 日计划",
        "summary": "测试变体空任务兜底",
        "markdown": "## 日程\n- 09:30-11:00 核心开发",
        "tasks": [
            {"title": "P0 核心开发", "priority": "P0", "scheduled_date": "2026-12-22", "start_time": "09:30", "end_time": "11:00"},
            {"title": "P1 联调测试", "priority": "P1", "scheduled_date": "2026-12-22", "start_time": "14:00", "end_time": "15:30"},
        ],
        "mode_variants": {
            "hardcore": {"markdown": "## 硬核\n- 09:00-12:00 冲刺", "goal_progress_forecast": "画画+25%、身体健康+20%", "tasks": []},
            "normal": {"markdown": "## 普通\n- 09:30-11:00 稳步", "goal_progress_forecast": ["画画：推进 +15%", "身体健康：推进 +10%"], "tasks": []},
            "relaxed": {"markdown": "## 休闲\n- 10:00-11:30 轻量", "goal_progress_forecast": "画画+10%", "tasks": []},
        },
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(reply_a, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 50, {})),
    ):
        res_a = client.post("/api/drafts/generate", json={"level": "day", "period_key": "2026-12-22"})
    assert res_a.status_code == 200
    st_a = res_a.json()["draft"]["latest_version"]["structured"]
    assert len(st_a["tasks"]) == 2
    assert len(st_a["mode_variants"]["hardcore"]["tasks"]) >= 1
    assert len(st_a["mode_variants"]["normal"]["tasks"]) >= 1
    assert len(st_a["mode_variants"]["relaxed"]["tasks"]) >= 1
    # Forecast normalized to list (never raw `、` string)
    assert isinstance(st_a["mode_variants"]["hardcore"]["goal_progress_forecast"], list)
    assert len(st_a["mode_variants"]["hardcore"]["goal_progress_forecast"]) == 2

    # Case B: LLM forgets JSON tasks completely everywhere, putting schedule ONLY in Markdown table/bullets
    reply_b = {
        "title": "2026-12-23 日计划",
        "summary": "仅 Markdown 排期",
        "markdown": "## 今日精确时间块排期\n| 时段 | 优先级 | 任务 | 说明 |\n| --- | --- | --- | --- |\n| 09:30-11:00 | P0 | 完成色彩作业第3张 | 保持光影层次 |\n| 14:30-16:00 | P1 | 有氧舞蹈训练 | 补水 1L |",
        "tasks": [],
        "mode_variants": {
            "hardcore": {"markdown": "", "tasks": []},
            "normal": {"markdown": "", "tasks": []},
            "relaxed": {"markdown": "", "tasks": []},
        },
    }
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(return_value=LLMResponse(json.dumps(reply_b, ensure_ascii=False), "gemini/gemini-2.5-flash", "Gem", "gemini", 50, {})),
    ):
        res_b = client.post("/api/drafts/generate", json={"level": "day", "period_key": "2026-12-23"})
    assert res_b.status_code == 200
    st_b = res_b.json()["draft"]["latest_version"]["structured"]
    assert len(st_b["tasks"]) == 2
    assert st_b["tasks"][0]["title"] == "完成色彩作业第3张"
    assert st_b["tasks"][0]["start_time"] == "09:30"
    assert len(st_b["mode_variants"]["normal"]["tasks"]) == 2
    assert len(st_b["mode_variants"]["relaxed"]["tasks"]) == 1


def test_soft_delete_trash_restore_retention_and_auto_purge(client):
    from datetime import datetime, timedelta, timezone
    from backend.database import db
    from backend.services.trash_service import trash_service

    # Default retention is 14 days
    st = client.get("/api/trash/settings").json()
    assert st["retention_days"] == 14

    # Seed task, goal, and tag
    t = client.post("/api/tasks", json={"title": "可恢复测试任务", "priority": "P0", "scheduled_date": "2026-12-25"}).json()["task"]
    g = client.post("/api/goals", json={"level": "year", "period_key": "2026", "title": "可恢复年度目标", "is_draft": False, "key_results": [{"title": "测试KR", "tag": "画画", "weight": 100}]}).json()["goal"]
    tag_obj = client.get("/api/tags?year_key=2026").json()["tags"][0]

    # Soft-delete (deprecate) task, goal, and tag
    dt_res = client.delete(f"/api/tasks/{t['id']}")
    assert dt_res.status_code == 200 and dt_res.json()["deprecated"] is True
    dg_res = client.delete(f"/api/goals/{g['id']}")
    assert dg_res.status_code == 200 and dg_res.json()["deprecated"] is True
    dtag_res = client.delete(f"/api/tags/{tag_obj['id']}")
    assert dtag_res.status_code == 200 and dtag_res.json()["deprecated"] is True

    # Verify hidden from active endpoints
    assert all(x["id"] != t["id"] for x in client.get("/api/tasks?scheduled_date=2026-12-25").json()["tasks"])
    assert all(x["id"] != g["id"] for x in client.get("/api/goals").json()["goals"])
    assert all(x["id"] != tag_obj["id"] for x in client.get("/api/tags?year_key=2026").json()["tags"])

    # Verify present in /api/trash and inspect full detail endpoint
    trash = client.get("/api/trash").json()
    assert trash["retention_days"] == 14
    assert trash["counts"]["task"] >= 1
    assert trash["counts"]["goal"] >= 1
    assert trash["counts"]["tag"] >= 1

    goal_detail_res = client.get(f"/api/trash/goal/{g['id']}")
    assert goal_detail_res.status_code == 200
    gd = goal_detail_res.json()
    assert gd["record"]["title"] == "可恢复年度目标"
    assert len(gd["key_results"]) == 1
    assert gd["days_left"] >= 13

    # Restore task & tag -> immediately active again
    assert client.post("/api/trash/restore", json={"entity_type": "task", "id": t["id"]}).status_code == 200
    assert client.post("/api/trash/restore", json={"entity_type": "tag", "id": tag_obj["id"]}).status_code == 200
    assert any(x["id"] == t["id"] for x in client.get("/api/tasks?scheduled_date=2026-12-25").json()["tasks"])
    assert any(x["id"] == tag_obj["id"] for x in client.get("/api/tags?year_key=2026").json()["tags"])

    # Backdate deprecated goal by 15 days -> exceeds 14-day retention -> auto-purged!
    old_iso = (datetime.now(timezone.utc) - timedelta(days=15)).replace(microsecond=0).isoformat()
    with db.session() as conn:
        conn.execute("UPDATE goals SET deleted_at = ? WHERE id = ?", (old_iso, g["id"]))
    purged = trash_service.purge_expired_for_current_user()
    assert purged >= 1
    with db.session() as conn:
        still = conn.execute("SELECT id FROM goals WHERE id = ?", (g["id"],)).fetchone()
    assert still is None

    # Update retention days setting (e.g. 7 days)
    upd = client.put("/api/trash/settings", json={"retention_days": 7})
    assert upd.status_code == 200
    assert upd.json()["retention_days"] == 7



def test_agent_chat_goals_off_topic_clarify_draft_adopt_and_archive_lock(client: TestClient):
    # 1. Create a goals Agent session
    c_res = client.post(
        "/api/agent/sessions",
        json={"module": "goals", "level": "year", "period_key": "2026"},
    )
    assert c_res.status_code == 200
    sess = c_res.json()["session"]
    sid = sess["id"]
    assert sess["status"] == "active"

    # 2. Turn 1: Off-topic query -> politely rejected with off_topic intent
    off_topic_payload = {
        "intent": "off_topic",
        "session_title": "闲聊话题",
        "reply": "这个话题不属于目标制定范围，这里是专门帮你梳理和量化个人 OKR 的工作台。",
        "questions": [],
        "draft": None,
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(off_topic_payload, ensure_ascii=False),
                model_used="mock-agent",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        r1 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "今天中午吃什么比较好？"})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["intent"] == "off_topic"
    last_msg1 = d1["session"]["messages"][-1]
    assert last_msg1["role"] == "assistant"
    assert last_msg1["payload"]["draft"] is None

    # 3. Turn 2: Vague goal -> needs_clarification + workload_check + interactive open-choice questions
    clarify_payload = {
        "intent": "needs_clarification",
        "reply": "方向很明确！为了避免目标太泛或过载，先点选下面节奏问题：",
        "workload_check": {
            "status": "warning",
            "estimated_weekly_hours": 10.5,
            "summary": "同时推进绘画和健身预计每周需 10.5 小时，对你当前节奏略偏紧。",
            "suggestion": "建议先挑一个作为核心主线，另一个定为轻量习惯。",
        },
        "questions": [
            {
                "id": "q1",
                "question": "每周能稳定投入的总时长大约是多少？",
                "options": [
                    {"label": "每周 3 小时（轻量可持续）", "pace_hint": "轻松 · 约 25 分钟/天"},
                    {"label": "每周 6 小时（稳步进阶）", "pace_hint": "稳健 · 约 50 分钟/天"},
                ],
                "recommended_option": "每周 6 小时（稳步进阶）",
            }
        ],
        "draft": None,
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(clarify_payload, ensure_ascii=False),
                model_used="mock-agent",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        r2 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "今年我想同时学画画和健身"})
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["intent"] == "needs_clarification"
    meta2 = d2["session"]["messages"][-1]["payload"]
    assert meta2["workload_check"]["status"] == "warning"
    assert len(meta2["questions"]) == 1
    assert meta2["questions"][0]["options"][0]["pace_hint"] == "轻松 · 约 25 分钟/天"
    assert meta2["questions"][0]["recommended_option"] == "每周 6 小时（稳步进阶）"

    # 4. Turn 3: Click "拿不准，按 AI 推荐继续" -> ready_with_draft
    draft_payload = {
        "intent": "ready_with_draft",
        "reply": "已按稳健节奏为你生成年度 OKR 草案，你可以继续提修改意见或直接采纳。",
        "questions": [],
        "draft": {
            "title": "建立稳定的绘画创作与体能习惯",
            "description": "每周约 6 小时稳步推进",
            "level": "year",
            "period_key": "2026",
            "rationale": "双线均衡且留有缓冲",
            "key_results": [
                {"title": "完成 24 幅色彩练习作品", "metric_name": "作品数", "criteria": "完成 24 幅色彩练习", "target_value": 24, "unit": "幅", "weight": 55, "tag": "画画"},
                {"title": "全年累计规律健身 100 次", "metric_name": "健身次数", "criteria": "全年规律健身 100 次", "target_value": 100, "unit": "次", "weight": 45, "tag": "身体健康"},
            ],
        },
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(draft_payload, ensure_ascii=False),
                model_used="mock-agent",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        r3 = client.post(f"/api/agent/sessions/{sid}/message", json={"use_recommended": True})
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3["intent"] == "ready_with_draft"
    # Post-LLM Split Guard separates mixed domain tags ("画画" vs "身体健康") into 2 independent Objectives
    assert len(d3["session"]["draft"]["objectives"]) == 2
    assert sum(len(o["key_results"]) for o in d3["session"]["draft"]["objectives"]) == 2

    # 5. Adopt -> writes all formal Goals + locks session to archived
    ad = client.post(f"/api/agent/sessions/{sid}/adopt", json={})
    assert ad.status_code == 200
    ad_data = ad.json()
    assert ad_data["session"]["status"] == "archived"
    assert ad_data["adopted_entity_type"] == "goal"
    assert ad_data["objective_count"] == 2
    assert ad_data["kr_count"] == 2

    # Verify all formal goals exist in /api/goals
    goals_list = client.get("/api/goals").json()["goals"]
    goal_ids_in_db = {g["id"] for g in goals_list}
    assert all(gid in goal_ids_in_db for gid in ad_data["goal_ids"])

    # 6. Sending any further message to an archived session MUST be rejected (HTTP 400)
    r4 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "我还想再加一条 KR"})
    assert r4.status_code == 400


def test_agent_chat_drafts_three_modes_and_adopt(client: TestClient):
    c_res = client.post(
        "/api/agent/sessions",
        json={"module": "drafts", "level": "day", "period_key": "2026-12-14"},
    )
    assert c_res.status_code == 200
    sid = c_res.json()["session"]["id"]

    plan_payload = {
        "intent": "ready_with_draft",
        "session_title": "12月14日稳健推进计划",
        "reply": "已为你生成硬核、普通、休闲三档推进方案，请切换对比后采纳。",
        "questions": [],
        "draft": {
            "title": "2026-12-14 每日推进草案",
            "level": "day",
            "period_key": "2026-12-14",
            "recommended_mode": "relaxed",
            "markdown": "## 本周三档节奏说明\n- 休闲模式保核心 P0 并留足恢复缓冲",
            "mode_variants": {
                "hardcore": {
                    "label": "硬核模式",
                    "intensity": "高强度冲刺",
                    "goal_progress_forecast": "KR1 +20%",
                    "estimated_completion_time": "2 周达成",
                    "summary": "高密度排程",
                    "tasks": [
                        {"title": "深度推进 KR1 核心模块", "priority": "P0", "scheduled_date": "2026-12-14", "start_time": "09:30", "end_time": "11:30", "duration_minutes": 120},
                        {"title": "加练色彩速写", "priority": "P1", "scheduled_date": "2026-12-14", "start_time": "14:00", "end_time": "16:00", "duration_minutes": 120},
                    ],
                },
                "normal": {
                    "label": "普通模式",
                    "intensity": "均衡推进",
                    "goal_progress_forecast": "KR1 +12%",
                    "estimated_completion_time": "3 周达成",
                    "summary": "张弛有度",
                    "tasks": [
                        {"title": "稳步推进 KR1 核心模块", "priority": "P0", "scheduled_date": "2026-12-14", "start_time": "09:30", "end_time": "11:00", "duration_minutes": 90},
                    ],
                },
                "relaxed": {
                    "label": "休闲模式",
                    "intensity": "低负担可持续",
                    "goal_progress_forecast": "KR1 +8%",
                    "estimated_completion_time": "4 周达成",
                    "summary": "每天只保 1 件核心小步",
                    "tasks": [
                        {"title": "轻量启动 KR1 第一步", "priority": "P0", "scheduled_date": "2026-12-14", "start_time": "10:00", "end_time": "10:45", "duration_minutes": 45},
                    ],
                },
            },
        },
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(plan_payload, ensure_ascii=False),
                model_used="mock-agent",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        r1 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "帮我排本周计划，最近精力一般别太累"})
    assert r1.status_code == 200
    assert "mode_variants" in r1.json()["session"]["draft"]

    # Adopt "relaxed" mode
    ad = client.post(f"/api/agent/sessions/{sid}/adopt", json={"selected_mode": "relaxed"})
    assert ad.status_code == 200
    ad_data = ad.json()
    assert ad_data["session"]["status"] == "archived"
    assert ad_data["selected_mode"] == "relaxed"
    assert ad_data["created_tasks_count"] == 1

    # Verify task was actually created in schedule
    day_tasks = client.get("/api/tasks?scheduled_date=2026-12-14").json()["tasks"]
    assert any(t["title"] == "轻量启动 KR1 第一步" for t in day_tasks)


def test_review_generates_brief_30s(client: TestClient):
    client.post(
        "/api/tasks",
        json={
            "title": "完成核心复盘测试任务",
            "priority": "P0",
            "scheduled_date": "2026-12-12",
            "start_time": "09:30",
            "end_time": "10:30",
            "duration_minutes": 60,
        },
    )
    mock_review_json = {
        "markdown": "## 一、核心数据\n| 指标 | 数值 |\n| --- | --- |\n| 总任务 | 1 |\n",
        "brief_30s": {
            "best_win": "按时完成核心 P0 任务，上午专注度高",
            "main_blocker": "无明显阻滞",
            "next_tiny_action": "下周继续把核心任务放在 09:30 启动",
        },
        "kr_updates": [],
        "goal_updates": [],
    }
    with patch(
        "backend.services.sop_engine.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(mock_review_json, ensure_ascii=False),
                model_used="mock-rev",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        res = client.post("/api/reviews/generate", json={"level": "week", "period_key": "2026-W50"})
    assert res.status_code == 200
    rev = res.json()["review"]
    assert rev["brief_30s"]["best_win"] == "按时完成核心 P0 任务，上午专注度高"
    metrics = json.loads(rev["metrics_json"])
    assert metrics["brief_30s"]["next_tiny_action"] == "下周继续把核心任务放在 09:30 启动"


def test_agent_chat_retry_last_message_without_duplicating_user(client: TestClient):
    s = client.post(
        "/api/agent/sessions",
        json={"module": "drafts", "level": "week", "period_key": "2026-W50"},
    )
    assert s.status_code == 200
    sid = s.json()["session"]["id"]

    # First call fails mid-LLM AFTER persisting user message
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(side_effect=RuntimeError("simulated upstream 503")),
    ):
        r_fail = client.post(
            f"/api/agent/sessions/{sid}/message",
            json={"content": "帮我排一下下周计划，每天留出复盘时间"},
        )
    assert r_fail.status_code >= 400

    # User message MUST already be persisted in DB so user never loses input
    detail_after_fail = client.get(f"/api/agent/sessions/{sid}")
    assert detail_after_fail.status_code == 200
    msgs_after_fail = detail_after_fail.json()["session"]["messages"]
    assert len(msgs_after_fail) == 1
    assert msgs_after_fail[0]["role"] == "user"

    # Retry endpoint regenerates reply WITHOUT duplicating the user message
    mock_ok = {
        "intent": "clarify",
        "reply": "收到啦，先确认一下你每天最方便专注的时间段：",
        "questions": [
            {
                "id": "q1",
                "question": "你一天中哪段时间最不容易被打断？",
                "options": ["早上 9-11 点", "下午 2-4 点", "晚上 8-10 点"],
                "recommended": "早上 9-11 点",
            }
        ],
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(mock_ok, ensure_ascii=False),
                model_used="mock-agent",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=12,
                usage={},
            )
        ),
    ):
        r_retry = client.post(f"/api/agent/sessions/{sid}/retry", json={})
    assert r_retry.status_code == 200
    msgs_after_retry = r_retry.json()["session"]["messages"]
    assert len(msgs_after_retry) == 2
    assert [m["role"] for m in msgs_after_retry] == ["user", "assistant"]
    assert msgs_after_retry[1]["payload"]["questions"][0]["id"] == "q1"


def test_evening_break_setting_and_schedule_protection(client: TestClient):
    # Verify default evening_break_start / evening_break_end exist and can be updated
    get_res = client.get("/api/settings")
    assert get_res.status_code == 200
    assert get_res.json()["settings"]["evening_break_start"] == "18:00"
    assert get_res.json()["settings"]["evening_break_end"] == "19:30"

    put_res = client.put(
        "/api/settings",
        json={"evening_break_start": "18:30", "evening_break_end": "20:00"},
    )
    assert put_res.status_code == 200
    after = client.get("/api/settings").json()["settings"]
    assert after["evening_break_start"] == "18:30"
    assert after["evening_break_end"] == "20:00"

    # Verify validate_and_fix_schedule avoids evening break window when placing movable task
    kept, overflow, _ = validate_and_fix_schedule(
        kept_tasks=[
            {"id": "e1", "title": "晚间复盘总结", "priority": "P1", "start_time": "18:30", "end_time": "19:30", "duration_minutes": 60}
        ],
        locked_tasks=[],
        window_start="17:30",
        window_end="21:30",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:30",
        evening_break_end="20:00",
        target_date="2026-12-13",
    )
    assert len(kept) == 1
    assert not overflow
    # Must not overlap [18:30, 20:00)
    assert kept[0]["start_time"] == "20:00" and kept[0]["end_time"] == "21:00"


def test_appearance_off_modes_and_agent_real_model_attribution(client: TestClient):
    # 1. Appearance supports bg_effect="off" and liquid_glass_enabled=False
    r_app = client.put(
        "/api/settings",
        json={
            "appearance_config": {
                "theme_mode": "dark",
                "bg_effect": "off",
                "liquid_glass_enabled": False,
                "liquid_glass_opacity": 0.58,
                "interaction_mode": "agent",
            }
        },
    )
    assert r_app.status_code == 200
    cfg = client.get("/api/settings").json()["settings"]["appearance_config"]
    assert cfg["bg_effect"] == "off"
    assert cfg["liquid_glass_enabled"] is False
    assert cfg["interaction_mode"] == "agent"

    # 2. Agent Chat strips "[标签: 标题]" prefix & stores actual model_used (not "agent-chat")
    sess = client.post("/api/agent/sessions", json={"module": "drafts", "level": "day", "period_key": "2026-12-15"}).json()["session"]
    sid = sess["id"]
    mock_plan = {
        "intent": "ready_with_draft",
        "reply": "帮你排好啦",
        "draft": {
            "level": "day",
            "period_key": "2026-12-15",
            "title": "W51 轻装启动计划",
            "subtitle": "双课破零、运动打卡与双日短文章",
            "summary": "稳步推进",
            "markdown": "## 今日计划",
            "tasks": [
                {
                    "title": "[画画: 完成色彩课第一章练习]",
                    "priority": "P0",
                    "scheduled_date": "2026-12-15",
                    "start_time": "09:30",
                    "end_time": "11:00",
                    "duration_minutes": 90,
                }
            ],
        },
    }
    with patch(
        "backend.services.agent_chat_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(mock_plan, ensure_ascii=False),
                model_used="gemini-2.5-flash",
                provider_name="Google Gemini",
                provider_type="gemini",
                latency_ms=15,
                usage={},
            )
        ),
    ):
        r_msg = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "排一下周二计划"})
    assert r_msg.status_code == 200
    ad = client.post(f"/api/agent/sessions/{sid}/adopt", json={"selected_mode": "normal"})
    assert ad.status_code == 200
    draft_id = ad.json()["draft_id"]

    # Draft version stores real model name + source="agent_chat" + subtitle
    detail = client.get(f"/api/drafts/{draft_id}").json()["draft"]
    lv = detail["latest_version"]
    assert lv["model_used"] == "gemini-2.5-flash"
    assert lv["structured"]["source"] == "agent_chat"
    assert lv["structured"]["subtitle"] == "双课破零、运动打卡与双日短文章"

    # Task title has "[画画: ...]" cleanly stripped
    tasks = client.get("/api/tasks?scheduled_date=2026-12-15").json()["tasks"]
    assert any(t["title"] == "完成色彩课第一章练习" for t in tasks)


def test_task_multi_target_sync_and_multilang_settings(client: TestClient):
    # 1. Language persistence for zh-CN / zh-TW / en / ja + fallback on invalid locale
    for lang in ("zh-TW", "en", "ja", "zh-CN"):
        res = client.put("/api/settings", json={"appearance_config": {"language": lang}})
        assert res.status_code == 200
        assert res.json()["settings"]["appearance_config"]["language"] == lang

    res_bad = client.put("/api/settings", json={"appearance_config": {"language": "fr-FR"}})
    assert res_bad.status_code == 200
    assert res_bad.json()["settings"]["appearance_config"]["language"] == "zh-CN"

    # Normalized obsidian_config and apple_calendar_config exposed in GET /api/settings
    settings_body = client.get("/api/settings").json()["settings"]
    assert "obsidian_config" in settings_body
    assert "apple_calendar_config" in settings_body

    # 2. Task PATCH with sync_targets: empty list saves without triggering third-party sync
    t_res = client.post(
        "/api/tasks",
        json={
            "title": "验证第三方多选同步",
            "priority": "P1",
            "scheduled_date": "2026-12-16",
            "start_time": "10:00",
            "end_time": "11:00",
        },
    )
    assert t_res.status_code == 200
    tid = t_res.json()["task"]["id"]

    p_empty = client.patch(f"/api/tasks/{tid}", json={"title": "仅保存本地标题", "sync_targets": []})
    assert p_empty.status_code == 200
    assert p_empty.json()["task"]["title"] == "仅保存本地标题"
    assert p_empty.json()["sync_results"] == {}

    # 3. Unconfigured third-party targets return structured warnings instead of crashing
    p_unconf = client.patch(
        f"/api/tasks/{tid}",
        json={"sync_targets": ["notion", "obsidian", "apple_calendar"]},
    )
    assert p_unconf.status_code == 200
    sr_unconf = p_unconf.json()["sync_results"]
    assert sr_unconf["notion"]["synced"] is False
    assert sr_unconf["obsidian"]["synced"] is False
    assert sr_unconf["apple_calendar"]["synced"] is False

    # 4. Enable Obsidian (URI mode via vault_name) and Apple Calendar (ics_feed) -> sync succeeds
    r_obs = client.put("/api/integrations/obsidian", json={"enabled": True, "vault_name": "ClothoVault"})
    assert r_obs.status_code == 200
    r_ac = client.put("/api/integrations/apple-calendar", json={"enabled": True, "mode": "ics_feed"})
    assert r_ac.status_code == 200

    p_synced = client.patch(
        f"/api/tasks/{tid}",
        json={"title": "同步到多端测试", "sync_targets": ["obsidian", "apple_calendar"]},
    )
    assert p_synced.status_code == 200
    sr = p_synced.json()["sync_results"]
    assert sr["obsidian"]["synced"] is True
    assert sr["obsidian"]["mode"] == "uri"
    assert sr["obsidian"]["uri"].startswith("obsidian://new?")
    assert sr["apple_calendar"]["synced"] is True


def test_recurring_tasks_and_loose_mode_checkin(client: TestClient):
    # 1. Create a daily recurring task starting on 2026-12-20
    r_rec = client.post(
        "/api/tasks",
        json={
            "title": "每日晨间英语听力",
            "priority": "P1",
            "scheduled_date": "2026-12-20",
            "start_time": "08:00",
            "end_time": "08:30",
            "recurrence_rule": "daily",
        },
    )
    assert r_rec.status_code == 200
    origin = r_rec.json()["task"]
    assert origin["recurrence_rule"] == "daily"
    assert origin["recurrence_series_id"].startswith("rec_")

    # Querying a future date auto-materializes the daily occurrence
    day2 = client.get("/api/tasks?scheduled_date=2026-12-22").json()["tasks"]
    rec_day2 = [t for t in day2 if t["title"] == "每日晨间英语听力"]
    assert len(rec_day2) == 1
    assert rec_day2[0]["start_time"] == "08:00"
    assert rec_day2[0]["recurrence_series_id"] == origin["recurrence_series_id"]

    # Deleting series stops future generation
    d_res = client.delete(f"/api/tasks/{origin['id']}?delete_series=true")
    assert d_res.status_code == 200
    day3 = client.get("/api/tasks?scheduled_date=2026-12-23").json()["tasks"]
    assert not any(t["title"] == "每日晨间英语听力" for t in day3)

    # 2. Create a loose-mode task with multiple sub-items
    r_loose = client.post(
        "/api/tasks",
        json={
            "title": "下午创作与健康模块",
            "priority": "P0",
            "scheduled_date": "2026-12-21",
            "start_time": "14:00",
            "end_time": "18:00",
            "schedule_mode": "loose",
            "time_slot_label": "下午",
            "sub_items": [
                {"title": "色彩课第一章练习", "done": False},
                {"title": "健身拉伸 30 分钟", "done": False},
                {"title": "整理本周笔记", "done": False},
            ],
        },
    )
    assert r_loose.status_code == 200
    lt = r_loose.json()["task"]
    assert lt["schedule_mode"] == "loose"
    assert lt["time_slot_label"] == "下午"
    assert len(lt["sub_items"]) == 3

    # 3. 1-tap loose check-in: mark 2 done, carry over 1 unfinished to tomorrow (2026-12-22)
    updated_subs = [
        {**lt["sub_items"][0], "done": True},
        {**lt["sub_items"][1], "done": True},
        {**lt["sub_items"][2], "done": False},
    ]
    ci = client.post(
        f"/api/tasks/{lt['id']}/loose-checkin",
        json={
            "sub_items": updated_subs,
            "quick_tag": "推进大半",
            "carry_over_unfinished": True,
        },
    )
    assert ci.status_code == 200
    ci_body = ci.json()
    assert ci_body["task"]["status"] == "done"
    assert "完成 2/3 项" in ci_body["task"]["progress_note"]
    assert ci_body["carried_task"] is not None
    assert ci_body["carried_task"]["scheduled_date"] == "2026-12-22"
    assert len(ci_body["carried_task"]["sub_items"]) == 1
    assert ci_body["carried_task"]["sub_items"][0]["title"] == "整理本周笔记"


def test_parse_natural_task_and_create_sync_targets(client: TestClient):
    # 1. Heuristic natural-language parsing (no active LLM configured -> deterministic parser)
    r_parse = client.post(
        "/api/tasks/parse-natural",
        json={
            "text": "明天下午2点到4点开季度核心评审会，P0高优，锁定时段，每周重复",
            "reference_date": "2026-12-20",
        },
    )
    assert r_parse.status_code == 200
    body = r_parse.json()
    p = body["parsed"]
    assert p["title"] == "开季度核心评审会"
    assert p["scheduled_date"] == "2026-12-21"
    assert p["start_time"] == "14:00"
    assert p["end_time"] == "16:00"
    assert p["duration_minutes"] == 120
    assert p["priority"] == "P0"
    assert p["is_locked"] is True
    assert p["recurrence_rule"] == "weekly"

    # 2. Configure Apple Calendar & Obsidian URI and verify POST /api/tasks honors sync_targets
    client.put(
        "/api/integrations/obsidian",
        json={"enabled": True, "vault_name": "ClothoVault", "subfolder": "Clotho"},
    )
    client.put(
        "/api/integrations/apple-calendar",
        json={"enabled": True, "mode": "ics_feed"},
    )
    r_create = client.post(
        "/api/tasks",
        json={
            "title": "AI 生成的周度复盘准备",
            "priority": "P0",
            "scheduled_date": "2026-12-21",
            "start_time": "14:00",
            "end_time": "15:00",
            "sync_targets": ["obsidian", "apple_calendar"],
        },
    )
    assert r_create.status_code == 200
    sr = r_create.json().get("sync_results", {})
    assert sr["obsidian"]["synced"] is True
    assert sr["apple_calendar"]["synced"] is True


def test_skill_tree_achievements_and_challenges_lifecycle(client: TestClient):
    # 1. Seed a tagged goal & 1 completed task (1h): hardcore 10,000h gate must NOT unlock Stage I yet
    g_res = client.post(
        "/api/goals",
        json={
            "title": "完成色彩与构图专项训练",
            "level": "year",
            "period_key": "2026",
            "tag": "画画",
            "key_results": [
                {
                    "title": "色彩临摹 10 张",
                    "target_value": 10,
                    "current_value": 6,
                    "unit": "张",
                    "weight": 100,
                    "tag": "画画",
                }
            ],
        },
    )
    assert g_res.status_code == 200
    goal_id = g_res.json()["goal"]["id"]

    t1 = client.post(
        "/api/tasks",
        json={
            "title": "色彩临摹训练 #1",
            "priority": "P0",
            "scheduled_date": "2026-12-20",
            "start_time": "09:00",
            "end_time": "10:00",
            "goal_id": goal_id,
        },
    ).json()["task"]["id"]
    client.patch(f"/api/tasks/{t1}", json={"status": "done", "progress_note": "完成第 1 张色彩构成临摹并记录色温总结"})

    st_early = client.get("/api/growth/overview")
    assert st_early.status_code == 200
    early_snap = st_early.json()
    assert early_snap["summary"]["xp_breakdown"]["tasks_xp"] == 20  # P0(+12) + note>=10(+3) + deep>=60m(+5)
    assert early_snap["summary"]["total_xp"] == 40  # tasks_xp(20) + core_first_spark(20)
    assert early_snap["summary"]["level"] == 1
    draw_early = next(b for b in early_snap["branches"] if b["tag_name"] == "画画")
    assert len(draw_early["nodes"]) == 6  # 6-stage 10,000-hour ladder
    assert draw_early["nodes"][-1]["title"] == "万时宗师"
    assert draw_early["unlocked_nodes"] == 0  # Requires >=3 tasks AND >=2h for Stage I

    # 2. Complete 2 more tasks (total 3 tasks, 3h) -> Stage I「破冰立意」+ core achievement「破冰落笔」unlock!
    for idx, dt_str in enumerate(("2026-12-21", "2026-12-22"), start=2):
        tid = client.post(
            "/api/tasks",
            json={
                "title": f"色彩临摹训练 #{idx}",
                "priority": "P1",
                "scheduled_date": dt_str,
                "start_time": "09:00",
                "end_time": "10:00",
                "goal_id": goal_id,
            },
        ).json()["task"]["id"]
        client.patch(f"/api/tasks/{tid}", json={"status": "done", "progress_note": f"完成第 {idx} 张色稿复盘，记录冷暖过渡"})

    st = client.get("/api/profile/skill-tree")  # backward-compatible alias
    assert st.status_code == 200
    snap = st.json()
    draw_branch = next(b for b in snap["branches"] if b["tag_name"] == "画画")
    assert draw_branch["unlocked_nodes"] == 1
    assert draw_branch["nodes"][0]["unlocked"] is True
    assert draw_branch["nodes"][0]["title"] == "破冰立意"
    assert draw_branch["nodes"][2]["title"] == "独当一面"
    assert "197" in draw_branch["nodes"][2]["shortfall"]
    assert draw_branch["benchmark"]["stage_title"]
    assert len(snap["achievements"]) >= 8
    first_spark = next(a for a in snap["achievements"] if a["slug"] == "core_first_spark")
    assert first_spark["unlocked"] is True
    assert first_spark["unlocked_at"]

    # 3. Equip domain title
    eq = client.post(
        "/api/growth/equip-title",
        json={"title": draw_branch["benchmark"]["stage_title"]},
    )
    assert eq.status_code == 200
    assert eq.json()["growth"]["summary"]["equipped_title"] == draw_branch["benchmark"]["stage_title"]

    # 4. Generate challenges, swap one, claim to today's schedule, and verify auto-settle on task completion
    gen = client.post("/api/growth/challenges/generate", json={"count": 3})
    assert gen.status_code == 200
    created = gen.json()["created"]
    assert len(created) == 3

    swap_res = client.post(f"/api/growth/challenges/{created[1]['id']}/swap")
    assert swap_res.status_code == 200
    swapped_ch = swap_res.json().get("challenge") or (swap_res.json().get("created") or [{}])[0]
    assert swapped_ch.get("id") and swapped_ch["id"] != created[1]["id"]

    ch_id = created[0]["id"]
    claim = client.post(f"/api/growth/challenges/{ch_id}/claim")
    assert claim.status_code == 200
    linked_task = claim.json()["task"]
    assert "挑战" in linked_task["title"]

    # Completing the linked task auto-settles the challenge!
    done_res = client.patch(f"/api/tasks/{linked_task['id']}", json={"status": "done", "progress_note": "专注完成微挑战闭环"})
    assert done_res.status_code == 200
    ge = done_res.json().get("growth_events") or {}
    assert len(ge.get("auto_settled_challenges") or []) == 1
    assert ge["auto_settled_challenges"][0]["id"] == ch_id

    after_snap = client.get("/api/growth/overview").json()
    assert after_snap["summary"]["completed_challenges"] >= 1


def test_growth_local_personal_achievements_and_custom_contracts(client: TestClient):
    # 1. User 1 reaches 1000 张速写 -> automatically mints personal emergent achievement in local DB
    g_res = client.post(
        "/api/goals",
        json={
            "title": "千张人体速写修炼",
            "level": "year",
            "period_key": "2026",
            "tag": "画画",
            "key_results": [
                {
                    "title": "完成 1000 张速写",
                    "target_value": 1000,
                    "current_value": 1000,
                    "unit": "张",
                    "weight": 100,
                    "tag": "画画",
                }
            ],
        },
    )
    assert g_res.status_code == 200

    ov1 = client.get("/api/growth/overview").json()
    emergent = [a for a in ov1["achievements"] if a["kind"] == "emergent" and "1000" in a["title"]]
    assert len(emergent) == 1
    e_ach = emergent[0]
    assert e_ach["unlocked"] is True
    assert e_ach["rarity"] == "legendary"
    assert "discovered_by_name" not in e_ach

    # 2. Personal Legend Contract -> create & complete mints a local personal epic achievement
    c_res = client.post(
        "/api/growth/contracts",
        json={
            "title": "独立出版个人速写画册",
            "description": "精选 100 张代表作排版印制实体画册",
            "tag_name": "画画",
        },
    )
    assert c_res.status_code == 200
    contract_id = c_res.json()["contract"]["id"]

    c_done = client.post(f"/api/growth/contracts/{contract_id}/complete")
    assert c_done.status_code == 200
    assert c_done.json()["minted"] is not None
    assert c_done.json()["minted"]["title"] == "独立出版个人速写画册"

    # 3. Local-first isolation: a second user does NOT see User 1's personal emergent or custom achievements
    reg = client.post("/api/auth/register", json={"username": "PainterB", "password": "password123"})
    assert reg.status_code == 200
    token_b = reg.json()["token"]
    ov2 = client.get("/api/growth/overview", headers={"Authorization": f"Bearer {token_b}"}).json()
    assert not any(a["slug"] == e_ach["slug"] for a in ov2["achievements"])
    assert not any(a["title"] == "独立出版个人速写画册" for a in ov2["achievements"])

    # 4. Verify achievements are strictly ordered from easiest to hardest (common -> rare -> epic -> legendary)
    rarity_rank = {"common": 0, "rare": 1, "epic": 2, "legendary": 3}
    ach_ranks = [(rarity_rank[a["rarity"]], a["xp"]) for a in ov1["achievements"]]
    assert ach_ranks == sorted(ach_ranks)


def test_agent_plan_session_recommends_and_preserves_growth_challenges(client: TestClient):
    # Seed a tagged goal so Growth Profile has domain-specific challenges
    client.post(
        "/api/goals",
        json={
            "title": "提升色彩与速写能力",
            "level": "year",
            "period_key": "2026",
            "tag": "画画",
            "key_results": [
                {"title": "完成 50 张速写", "target_value": 50, "current_value": 10, "unit": "张", "weight": 100, "tag": "画画"}
            ],
        },
    )

    s_res = client.post("/api/agent/sessions", json={"module": "drafts", "level": "week", "period_key": "2026-W51"})
    assert s_res.status_code == 200
    sid = s_res.json()["session"]["id"]

    async def fake_plan_reply(messages, **kwargs):
        payload = {
            "intent": "ready_with_draft",
            "reply": "给你排好了这周的三档方案，挑一个顺手的节奏吧！",
            "workload_check": {"status": "ok", "estimated_weekly_hours": 10, "summary": "节奏轻松稳妥", "suggestion": "保持即可"},
            "questions": [],
            "draft": {
                "level": "week",
                "period_key": "2026-W51",
                "title": "W51 画画与复盘计划",
                "subtitle": "保持轻量化高频画画打卡",
                "summary": "每天稳推 1 小时",
                "markdown": "## 本周重点\n- 每日速写练习",
                "tasks": [
                    {
                        "title": "速写结构专项练习",
                        "goal_tag": "画画",
                        "priority": "P0",
                        "scheduled_date": "2026-12-21",
                        "start_time": "09:30",
                        "end_time": "10:30",
                        "duration_minutes": 60,
                    }
                ],
            },
        }
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-2.5-pro", "Gem", "gemini", 60, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_plan_reply):
        m_res = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "帮我排一下这周画画的计划"})
    assert m_res.status_code == 200
    sess = m_res.json()["session"]
    rec_ch = sess.get("recommended_challenges") or []
    assert len(rec_ch) == 3

    # Verify exact sync with Growth Profile micro-challenges
    ov = client.get("/api/growth/overview").json()
    growth_ids = {c["id"] for c in ov["challenges"]}
    assert {c["id"] for c in rec_ch} == growth_ids

    # Claim one challenge directly from the conversational step
    pick_id = rec_ch[0]["id"]
    cl = client.post(f"/api/growth/challenges/{pick_id}/claim")
    assert cl.status_code == 200

    # Adopt the plan -> existing claimed/unclaimed challenges from this session must be preserved!
    ad = client.post(f"/api/agent/sessions/{sid}/adopt", json={"selected_mode": "normal"})
    assert ad.status_code == 200
    adopted_sess = ad.json()["session"]
    post_rec = adopted_sess.get("recommended_challenges") or []
    assert len(post_rec) == 3
    picked_after = next(c for c in post_rec if c["id"] == pick_id)
    assert picked_after["is_claimed"] is True


def test_agent_phase1_edge_tabs_stream_cancel_and_edit(client: TestClient):
    # 1. Seed a month goal first, then a year goal -> edge-tabs for goals must put YEAR goal on top!
    client.post(
        "/api/goals",
        json={"title": "十二月冲刺目标", "level": "month", "period_key": "2026-12", "tag": "效率"},
    )
    client.post(
        "/api/goals",
        json={"title": "2026 年度核心艺术与体能蜕变", "level": "year", "period_key": "2026", "tag": "画画"},
    )
    et_goals = client.get("/api/agent/edge-tabs?module=goals")
    assert et_goals.status_code == 200
    gtabs = et_goals.json()["tabs"]
    assert len(gtabs) >= 2
    assert gtabs[0]["level"] == "year"
    assert "2026 年度核心" in gtabs[0]["title"]
    assert gtabs[0]["short_title"].endswith("…")

    # Verify all 4 modules can create sessions & fetch edge tabs
    for mod in ("today", "drafts", "goals", "reviews"):
        cs = client.post("/api/agent/sessions", json={"module": mod})
        assert cs.status_code == 200, cs.text
        et = client.get(f"/api/agent/edge-tabs?module={mod}")
        assert et.status_code == 200, et.text

    # 2. SSE streaming message on 'today' module
    s_today = client.post("/api/agent/sessions", json={"module": "today"}).json()["session"]["id"]

    async def fake_today_reply(messages, **kwargs):
        payload = {
            "intent": "ready_with_draft",
            "reply": "早上好！我帮你把今天的节奏理轻了一点，先从最重要的第一件开始吧。",
            "workload_check": {"status": "ok", "estimated_weekly_hours": 8, "summary": "负荷刚好", "suggestion": "保持即可"},
            "questions": [],
            "draft": None,
        }
        return LLMResponse(json.dumps(payload, ensure_ascii=False), "gemini/gemini-2.5-pro", "Gem", "gemini", 40, {})

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_today_reply):
        with client.stream(
            "POST",
            f"/api/agent/sessions/{s_today}/message/stream",
            json={"content": "我刚醒，帮我理一下今天的安排", "run_id": "run_test_1"},
        ) as resp:
            assert resp.status_code == 200
            raw_sse = "".join(resp.iter_text())
    assert "event: ack" in raw_sse
    assert "event: delta" in raw_sse
    assert "event: done" in raw_sse

    # 3. Edit user message -> truncates old assistant reply cleanly
    sess_after = client.get(f"/api/agent/sessions/{s_today}").json()["session"]
    assert len(sess_after["messages"]) == 2
    first_user_id = sess_after["messages"][0]["id"]
    ed = client.patch(
        f"/api/agent/sessions/{s_today}/messages/{first_user_id}",
        json={"content": "我刚醒，但下午三点有个会，帮我避开"},
    )
    assert ed.status_code == 200
    edited_msgs = ed.json()["session"]["messages"]
    assert len(edited_msgs) == 1
    assert edited_msgs[0]["content"] == "我刚醒，但下午三点有个会，帮我避开"

    # 4. Cancel unanswered user message -> rolls back and returns original text for composer refill!
    can = client.post(
        f"/api/agent/sessions/{s_today}/cancel",
        json={"rollback_if_empty": True},
    )
    assert can.status_code == 200
    cbody = can.json()
    assert cbody["rolled_back"] is True
    assert cbody["rolled_back_content"] == "我刚醒，但下午三点有个会，帮我避开"
    assert len(cbody["session"]["messages"]) == 0


def test_phase2_companion_agent_memories_versions_and_focus_clock(client: TestClient):
    from backend.services.memory_service import apply_memory_buffers_to_schedule
    from backend.services.sop_engine import get_local_now

    today_s = get_local_now("Asia/Shanghai").strftime("%Y-%m-%d")

    # Seed today's tasks (a drawing task + a gym task + a reading task)
    t_draw = client.post(
        "/api/tasks",
        json={"title": "色彩构图临摹", "priority": "P0", "scheduled_date": today_s, "start_time": "09:30", "end_time": "10:30"},
    ).json()["task"]["id"]
    client.post(
        "/api/tasks",
        json={"title": "去健身房力量训练", "priority": "P1", "scheduled_date": today_s, "start_time": "10:30", "end_time": "11:30"},
    )
    client.post(
        "/api/tasks",
        json={"title": "阅读设计书籍", "priority": "P2", "scheduled_date": today_s, "start_time": "11:30", "end_time": "12:00"},
    )

    # 1. User wakes up in Today Agent Chat & mentions long-term gym commute preference (NO LLM needed — 100% deterministic!)
    sid = client.post("/api/agent/sessions", json={"module": "today"}).json()["session"]["id"]
    m1 = client.post(
        f"/api/agent/sessions/{sid}/message",
        json={"content": "我醒了，另外每次去健身来回都有15min路程，帮我重新排一下今天"},
    )
    assert m1.status_code == 200, m1.text
    sess1 = m1.json()["session"]
    asst1 = sess1["messages"][-1]
    p1 = asst1["payload"]

    # Verify memory extracted automatically!
    det_mems = p1.get("detected_memories") or []
    assert len(det_mems) >= 1
    assert det_mems[0]["category"] == "buffer"
    assert det_mems[0]["structured_rule"]["before_minutes"] == 15
    assert det_mems[0]["structured_rule"]["after_minutes"] == 15

    # Verify deterministic buffer enforcement pushes adjacent tasks >= 15m around gym!
    buf_tasks, applied = apply_memory_buffers_to_schedule(
        [
            {"id": "a", "title": "色彩构图", "start_time": "14:00", "end_time": "15:00", "duration_minutes": 60},
            {"id": "b", "title": "去健身房力量训练", "start_time": "15:00", "end_time": "16:00", "duration_minutes": 60},
            {"id": "c", "title": "阅读复盘", "start_time": "16:00", "end_time": "16:30", "duration_minutes": 30},
        ]
    )
    assert len(applied) == 1
    b_t = next(x for x in buf_tasks if x["id"] == "b")
    c_t = next(x for x in buf_tasks if x["id"] == "c")
    assert b_t["start_time"] == "15:15" and b_t["end_time"] == "16:15"
    assert c_t["start_time"] == "16:30" and c_t["end_time"] == "17:00"

    # Verify conflict update when user changes commute from 15m -> 5m (no duplicate!)
    m_upd = client.post(
        "/api/memories",
        json={
            "rule_text": "「健身」前后各预留 5 分钟路程缓冲",
            "category": "buffer",
            "trigger_tags": ["健身"],
            "structured_rule": {"before_minutes": 5, "after_minutes": 5, "match_keywords": ["健身", "健身房"]},
        },
    )
    assert m_upd.status_code == 200
    assert m_upd.json()["action"] == "updated"

    # Verify schedule versions were recorded (v1 baseline + v2) & lossless restore creates v3!
    if p1.get("companion_card", {}).get("type") == "reschedule_confirm":
        conf = client.post(f"/api/agent/sessions/{sid}/confirm-reschedule")
        assert conf.status_code == 200
        assert conf.json()["version"]["version_num"] >= 2

    vers_res = client.get(f"/api/schedule/versions?date={today_s}")
    assert vers_res.status_code == 200
    vers = vers_res.json()["versions"]
    assert len(vers) >= 2
    v1 = min(vers, key=lambda v: v["version_num"])
    rest = client.post(f"/api/schedule/versions/{v1['id']}/restore")
    assert rest.status_code == 200
    assert rest.json()["version"]["version_num"] == max(v["version_num"] for v in vers) + 1

    # 2. User confirms start -> launches Particle Focus Clock & marks task in_progress
    m2 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "好，开始吧"})
    assert m2.status_code == 200
    p2 = m2.json()["session"]["messages"][-1]["payload"]
    assert p2["companion_card"]["type"] == "focus_started"
    assert p2["companion_card"]["auto_open_clock"] is True
    fid = p2["companion_card"]["focus_session"]["id"]

    # Test pause & resume on the active focus clock
    assert client.post(f"/api/focus/{fid}/pause").json()["focus_session"]["status"] == "paused"
    assert client.post(f"/api/focus/{fid}/resume").json()["focus_session"]["status"] == "running"

    # 3. User says "结束了" -> stops clock, weaves silk meters, asks reflection
    m3 = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "结束了"})
    assert m3.status_code == 200
    p3 = m3.json()["session"]["messages"][-1]["payload"]
    assert p3["companion_card"]["type"] == "ask_reflection"
    assert len(p3["companion_card"]["quick_chips"]) == 3
    assert p3["companion_card"]["silk"]["total_silk_meters"] >= 1.0

    # 4. User replies reflection -> auto infers status='done', saves progress_note, awards XP!
    m4 = client.post(
        f"/api/agent/sessions/{sid}/message",
        json={"content": "全部搞定，这次色彩层次画得很顺手，明天继续练冷暖对比！"},
    )
    assert m4.status_code == 200
    p4 = m4.json()["session"]["messages"][-1]["payload"]
    assert p4["companion_card"]["type"] == "reflection_settled"
    assert p4["companion_card"]["inferred_status"] == "done"

    # Verify legacy history bootstrap endpoint works cleanly
    boot = client.post("/api/memories/bootstrap-history", json={"force": True})
    assert boot.status_code == 200
    assert boot.json()["ok"] is True


def test_phase3_bootstrap_and_sync_delta_push_snapshot(client):
    """Phase 3 & 4: Merged /api/bootstrap, /api/sync/snapshot, /api/sync/delta, and LWW /api/sync/push."""
    from datetime import date, datetime, timedelta, timezone

    today_s = date.today().isoformat()
    t_res = client.post(
        "/api/tasks",
        json={
            "title": "本地优先同步测试任务",
            "scheduled_date": today_s,
            "start_time": "10:00",
            "end_time": "11:00",
            "duration_minutes": 60,
            "priority": "P1",
        },
    )
    assert t_res.status_code == 200
    task = t_res.json()["task"]

    # 1. Single-trip /api/bootstrap returns profile, settings, tasks, goals, drafts, reviews, memories, versions
    boot = client.get(f"/api/bootstrap?date={today_s}")
    assert boot.status_code == 200
    bdata = boot.json()
    assert bdata["ok"] is True
    assert any(x["id"] == task["id"] for x in bdata["tasks"])
    assert "settings" in bdata and "profile" in bdata and "providers" in bdata

    # 2. Full snapshot for pure-local hydration
    snap = client.get("/api/sync/snapshot")
    assert snap.status_code == 200
    sdata = snap.json()
    assert sdata["ok"] is True
    assert sdata["counts"]["tasks"] >= 1
    assert any(x["id"] == task["id"] for x in sdata["data"]["tasks"])
    server_t1 = sdata["server_time"]

    # 3. Push LWW upsert (newer timestamp succeeds, stale timestamp skipped)
    future_ts = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    stale_ts = (datetime.now(timezone.utc) - timedelta(days=5)).isoformat()
    push1 = client.post(
        "/api/sync/push",
        json={
            "operations": [
                {
                    "entity": "task",
                    "op": "upsert",
                    "id": task["id"],
                    "updated_at": future_ts,
                    "payload": {"title": "已通过本地推送更新", "status": "done", "progress_note": "离线完成"},
                },
                {
                    "entity": "memory",
                    "op": "upsert",
                    "id": "mem-local-sync-1",
                    "updated_at": future_ts,
                    "payload": {
                        "category": "buffer",
                        "rule_text": "游泳前热身10分钟",
                        "structured_rule": {"keyword": "游泳", "buffer_before_min": 10},
                        "is_active": True,
                    },
                },
            ]
        },
    )
    assert push1.status_code == 200
    assert push1.json()["applied"] == 2
    assert push1.json()["skipped"] == 0

    # Stale timestamp push should be skipped by LWW guard
    push_stale = client.post(
        "/api/sync/push",
        json={
            "operations": [
                {
                    "entity": "task",
                    "op": "upsert",
                    "id": task["id"],
                    "updated_at": stale_ts,
                    "payload": {"title": "过期的旧标题不应覆盖"},
                }
            ]
        },
    )
    assert push_stale.status_code == 200
    assert push_stale.json()["skipped"] == 1

    # 4. Incremental /api/sync/delta since server_t1 returns the updated task & newly pushed memory
    delta = client.get(f"/api/sync/delta?since={server_t1}")
    assert delta.status_code == 200
    ddata = delta.json()["delta"]
    updated_t = next((x for x in ddata["tasks"] if x["id"] == task["id"]), None)
    assert updated_t is not None
    assert updated_t["title"] == "已通过本地推送更新"
    assert updated_t["status"] == "done"
    assert any(m["id"] == "mem-local-sync-1" for m in ddata["user_memories"])

    # 5. Soft delete sync via push
    push_del = client.post(
        "/api/sync/push",
        json={
            "operations": [
                {
                    "entity": "memory",
                    "op": "delete",
                    "id": "mem-local-sync-1",
                    "updated_at": (datetime.now(timezone.utc) + timedelta(minutes=6)).isoformat(),
                    "payload": {},
                }
            ]
        },
    )
    assert push_del.status_code == 200
    assert push_del.json()["applied"] == 1


def test_v100_discard_reason_dataset_and_prompt_feedback(client):
    """v100: Discarding AI plan drafts & reschedule jobs requires a reason, persists to dataset, and feeds future AI prompts."""
    import json
    from datetime import date
    from unittest.mock import AsyncMock, patch
    from backend.database import db, utc_now_iso
    from backend.services.llm_router import LLMResponse
    from backend.services.sop_engine import sop_engine

    today_s = date.today().isoformat()
    now = utc_now_iso()

    # Seed a plan draft & a completed reschedule job
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO plan_drafts (id, title, level, period_key, status, current_version, notion_page_id, created_at, updated_at)
            VALUES ('drf_disc_1', '测试待废弃周计划', 'week', '2026-W51', 'draft', 1, '', ?, ?)
            """,
            (now, now),
        )
        conn.execute(
            """
            INSERT INTO draft_versions (id, draft_id, version, summary, diff_notes, markdown_content, structured_json, model_used, created_at)
            VALUES ('ver_disc_1', 'drf_disc_1', 1, '高强度周计划', 'v1', '# Plan', '{}', 'gemini/gemini-2.5-flash', ?)
            """,
            (now,),
        )
        conn.execute(
            """
            INSERT INTO reschedule_jobs (id, target_date, situation, new_start_time, work_end_time, status, progress, step, error, model_used, proposal_json, applied_at, created_at, updated_at)
            VALUES ('rjob_disc_1', ?, '上午临时加会', '10:30', '22:00', 'done', 100, '完成', '', 'gemini/gemini-2.5-flash', '{"summary":"test"}', '', ?, ?)
            """,
            (today_s, now, now),
        )

    # 1. Empty reason must be rejected
    bad_d = client.post("/api/drafts/drf_disc_1/discard", json={"reason": "   "})
    assert bad_d.status_code == 400
    bad_r = client.post("/api/reschedule/jobs/rjob_disc_1/discard", json={"reason": "  "})
    assert bad_r.status_code == 400

    # 2. Discard draft with reason -> soft-deleted + recorded in ai_discard_feedback
    ok_d = client.post("/api/drafts/drf_disc_1/discard", json={"reason": "每天排得太满，晚上需要留出 1 小时放空"})
    assert ok_d.status_code == 200
    assert ok_d.json()["deprecated"] is True
    assert ok_d.json()["feedback"]["target_type"] == "plan_draft"

    # 3. Discard reschedule job with reason -> hidden from active list + recorded in dataset
    ok_r = client.post("/api/reschedule/jobs/rjob_disc_1/discard", json={"reason": "不要把我晚上的健身顺延掉"})
    assert ok_r.status_code == 200
    assert ok_r.json()["discarded"] is True
    jobs_after = client.get(f"/api/reschedule/jobs?target_date={today_s}").json()["jobs"]
    assert all(j["id"] != "rjob_disc_1" for j in jobs_after)

    # 4. Verify dataset API returns both feedback entries
    fb_all = client.get("/api/ai/discard-feedback").json()["feedback"]
    reasons = [f["reason"] for f in fb_all]
    assert "每天排得太满，晚上需要留出 1 小时放空" in reasons
    assert "不要把我晚上的健身顺延掉" in reasons

    # 5. Verify plan context injects plan_draft discard feedback
    ctx = sop_engine._gather_planning_context("week", "2026-W51")
    assert any("留出 1 小时放空" in x["discard_reason"] for x in ctx.get("recent_discard_feedback", []))

    # 6. Verify reschedule LLM prompt injects reschedule discard feedback
    captured_msgs = []

    async def fake_chat(messages, **kwargs):
        captured_msgs.extend(messages)
        return LLMResponse(
            json.dumps({"rationale": "ok", "in_progress_updates": [], "new_tasks": [], "kept_tasks": [], "deferred_tasks": []}),
            "gemini/gemini-2.5-flash",
            "Gem",
            "gemini",
            20,
            {},
        )

    with patch("backend.services.llm_router.llm_router.chat", AsyncMock(side_effect=fake_chat)):
        res = client.post("/api/reschedule/propose", json={"situation": "下午需要开 30 分钟同步会", "target_date": today_s})
        assert res.status_code == 200

    user_msgs = [m["content"] for m in captured_msgs if m["role"] == "user"]
    assert any("不要把我晚上的健身顺延掉" in c for c in user_msgs)


def test_v102_smart_reschedule_start_time_and_early_morning_guard(client):
    """v102: Plan B removes manual expected-start field; backend infers start time from natural text and guards early-morning triggers."""
    from datetime import datetime
    from backend.services.sop_reschedule import extract_explicit_start_time_from_text, resolve_reschedule_window_start

    # Natural language start-time extraction
    assert extract_explicit_start_time_from_text("今天日程从上午11点开始") == "11:00"
    assert extract_explicit_start_time_from_text("起晚了，下午两点半再开工") == "14:30"
    assert extract_explicit_start_time_from_text("10:30 才能开工，把后面的任务顺延一下") == "10:30"
    assert extract_explicit_start_time_from_text("晚上 8 点开始复习") == "20:00"
    assert extract_explicit_start_time_from_text("下午有点累，帮我调轻一点") is None

    # Early morning trigger at 01:20
    early_am = datetime(2026, 12, 17, 1, 20)
    # 1) User specifies "上午11点开始" -> must resolve to 11:00
    assert resolve_reschedule_window_start(
        situation="今天日程从上午11点开始",
        target_date="2026-12-17",
        explicit_start=None,
        local_now=early_am,
        work_start="09:00",
        work_end="22:00",
    ) == "11:00"
    # 2) Even if a legacy client auto-passes untouched early-morning 01:20 while text says 11:00 -> guard picks 11:00
    assert resolve_reschedule_window_start(
        situation="今天日程从上午11点开始",
        target_date="2026-12-17",
        explicit_start="01:20",
        local_now=early_am,
        work_start="09:00",
        work_end="22:00",
    ) == "11:00"
    # 3) Early morning with NO explicit time -> align to work_start (09:00), never 01:20
    assert resolve_reschedule_window_start(
        situation="帮我规划今天的重点工作",
        target_date="2026-12-17",
        explicit_start=None,
        local_now=early_am,
        work_start="09:00",
        work_end="22:00",
    ) == "09:00"
    # 4) Future date -> align to work_start
    daytime = datetime(2026, 12, 17, 15, 10)
    assert resolve_reschedule_window_start(
        situation="帮我排明天的安排",
        target_date="2026-12-18",
        explicit_start=None,
        local_now=daytime,
        work_start="09:30",
        work_end="22:00",
    ) == "09:30"
    # 5) Daytime today with no explicit time -> current local time
    assert resolve_reschedule_window_start(
        situation="刚开完会，重新排一下剩下的任务",
        target_date="2026-12-17",
        explicit_start=None,
        local_now=daytime,
        work_start="09:30",
        work_end="22:00",
    ) == "15:10"


def test_v104_schedule_kernel_constraints_and_all_four_memory_types():
    from backend.services.schedule_kernel import (
        compile_schedule_constraints,
        enforce_all_memories_and_quality_gate,
        normalize_llm_reschedule_payload,
    )

    # 1) Pre-LLM constraint compiler extracts fixed meeting + focus budget
    c = compile_schedule_constraints(
        situation="下午 15:00-16:30 有外部评审会，今天只排 4 小时，轻装上阵",
        target_date="2026-12-18",
        win_start="09:30",
        win_end="22:00",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        existing_locked=[],
    )
    assert len(c["pre_locked_events"]) == 1
    assert c["pre_locked_events"][0]["start_time"] == "15:00"
    assert c["pre_locked_events"][0]["end_time"] == "16:30"
    assert c["max_focus_minutes"] == 240
    assert c["light_mode"] is True

    # 2) Weak-LLM Schema Normalizer handles aliases, Chinese priority, spoken time, truncated JSON
    garbled = '{"reason":"测试","after_tasks":[{"id":"t1","title":"核心设计","priority":"高","start_time":"9点半","end_time":"11:00","duration":"90分钟"}]'
    norm, notes = normalize_llm_reschedule_payload(garbled)
    assert norm is not None
    assert norm["rationale"] == "测试"
    assert norm["kept_tasks"][0]["priority"] == "P0"
    assert norm["kept_tasks"][0]["start_time"] == "09:30"
    assert norm["kept_tasks"][0]["duration_minutes"] == 90
    assert any("JSON" in n for n in notes)

    # 3) All 4 memory categories enforced across existing + new tasks
    memories = [
        {
            "id": "m_buf",
            "category": "buffer",
            "rule_text": "「健身」前后各预留 15 分钟路程缓冲",
            "trigger_tags": ["健身"],
            "structured_rule": {"before_minutes": 15, "after_minutes": 15, "match_keywords": ["健身"]},
        },
        {
            "id": "m_blk",
            "category": "block_rule",
            "rule_text": "「画画」单次至少安排连续 90 分钟完整时间块",
            "trigger_tags": ["画画"],
            "structured_rule": {"min_duration_minutes": 90, "match_keywords": ["画画"]},
        },
        {
            "id": "m_ene",
            "category": "energy_window",
            "rule_text": "21:00 后不安排「高耗脑」类任务",
            "trigger_tags": ["高耗脑"],
            "structured_rule": {"avoid_after": "21:00", "avoid_keywords": ["高耗脑"]},
        },
        {
            "id": "m_hab",
            "category": "habit_constraint",
            "rule_text": "周五晚上不排学习任务",
            "trigger_tags": ["学习"],
            "structured_rule": {"blocked_start": "19:00", "blocked_end": "23:59", "avoid_keywords": ["学习"]},
        },
    ]
    # 2026-12-18 is a Friday!
    c2 = compile_schedule_constraints(
        situation="下午 15:00-16:30 有外部评审会",
        target_date="2026-12-18",
        win_start="09:00",
        win_end="22:30",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        existing_locked=[],
    )
    existing = [
        {"id": "t_draw", "title": "画画练习", "priority": "P1", "start_time": "09:00", "end_time": "09:45", "duration_minutes": 45, "status": "todo", "is_locked": False},
        {"id": "t_p0", "title": "核心架构重构", "priority": "P0", "start_time": "21:00", "end_time": "22:00", "duration_minutes": 60, "status": "todo", "is_locked": False},
        {"id": "t_study", "title": "英语学习精读", "priority": "P1", "start_time": "19:30", "end_time": "20:30", "duration_minutes": 60, "status": "todo", "is_locked": False},
    ]
    new_tasks = [
        {"temp_id": "n1", "is_new": True, "title": "去健身房力量训练", "priority": "P1", "scheduled_date": "2026-12-18", "start_time": "13:30", "end_time": "14:30", "duration_minutes": 60, "status": "todo", "is_locked": False},
        {"temp_id": "n2", "is_new": True, "title": "整理周报", "priority": "P2", "scheduled_date": "2026-12-18", "start_time": "14:30", "end_time": "15:00", "duration_minutes": 30, "status": "todo", "is_locked": False},
    ]
    out_ex, out_new, out_def, applied, qchecks = enforce_all_memories_and_quality_gate(
        validated_existing=existing,
        validated_new=new_tasks,
        deferred_tasks=[],
        pinned_in_progress=[],
        constraints=c2,
        active_memories=memories,
        tomorrow_str="2026-12-19",
    )
    all_out = out_ex + out_new
    # Block rule expanded drawing to >= 90 min
    draw_t = next(x for x in all_out if x["id"] == "t_draw")
    assert draw_t["duration_minutes"] >= 90
    # Energy window moved P0 architecture task before 21:00
    p0_t = next(x for x in all_out if x["id"] == "t_p0")
    assert p0_t["end_time"] <= "21:00"
    # Habit constraint moved Friday evening study task out of 19:00-23:59
    st_t = next(x for x in all_out if x["id"] == "t_study")
    assert st_t["end_time"] <= "19:00"
    # Pre-locked 15:00-16:30 event auto-injected even when LLM omitted it
    assert any(x["start_time"] == "15:00" and x["end_time"] == "16:30" and x["is_locked"] for x in out_new)
    # Applied memories & quality checks recorded
    applied_ids = {m["id"] for m in applied}
    assert {"m_buf", "m_blk", "m_ene", "m_hab"}.issubset(applied_ids)
    assert len(qchecks) >= 4


def test_v104_hierarchical_memory_and_weak_llm_repair_and_fallback(client: TestClient):
    from backend.services.llm_router import LLMError
    from backend.services.sop_engine import sop_engine
    from backend.services.agent_chat_service import agent_chat_service
    from backend import database as _db_mod
    from backend.database import new_id, utc_now_iso

    # Seed an approved parent week plan + active memory + existing task
    now_iso = utc_now_iso()
    did = new_id("drf")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO plan_drafts (id, title, level, period_key, status, current_version, gen_status, created_at, updated_at)
            VALUES (?, 'W51 冲刺周计划', 'week', '2026-W51', 'approved', 1, 'done', ?, ?)
            """,
            (did, now_iso, now_iso),
        )
        conn.execute(
            """
            INSERT INTO draft_versions (id, draft_id, version, summary, markdown_content, structured_json, model_used, created_at)
            VALUES (?, ?, 1, '本周聚焦核心架构与画画习惯', '## 本周核心\n1. 完成架构文档\n2. 保持画画节奏', '{}', 'mock', ?)
            """,
            (new_id("ver"), did, now_iso),
        )

    mem_res = client.post(
        "/api/memories",
        json={
            "rule_text": "「健身」前后各预留 15 分钟路程缓冲",
            "category": "buffer",
            "scope": "all",
            "trigger_tags": ["健身"],
            "structured_rule": {"before_minutes": 15, "after_minutes": 15, "match_keywords": ["健身"]},
        },
    )
    assert mem_res.status_code == 200

    # Verify _gather_planning_context includes user_long_term_memories
    pctx = sop_engine._gather_planning_context("day", "2026-12-18")
    assert len(pctx["user_long_term_memories"]) >= 1

    # Verify agent_chat_service._gather_agent_context works cleanly for reviews (no missing 'summary' column) and loads parent_plan
    rev_ctx = agent_chat_service._gather_agent_context({"module": "reviews", "level": "week"})
    assert "active_goals" in rev_ctx

    t1 = client.post(
        "/api/tasks",
        json={
            "title": "完成核心架构文档",
            "priority": "P0",
            "scheduled_date": "2026-12-18",
            "start_time": "10:00",
            "end_time": "11:30",
            "duration_minutes": 90,
        },
    ).json()["task"]

    # 1) Non-empty-day prompt receives parent_week_plan + user_long_term_memories; garbled first response triggers 1-shot repair!
    captured_prompts = []
    call_count = {"n": 0}

    async def fake_repair_chat(messages, **kwargs):
        call_count["n"] += 1
        captured_prompts.append(messages)
        if call_count["n"] == 1:
            return LLMResponse("抱歉，我没按 JSON 格式回复", "weak/mini", "Weak", "openai", 20, {})
        return LLMResponse(
            json.dumps(
                {
                    "rationale": "已按周计划保障 P0 任务。",
                    "in_progress_updates": [],
                    "new_tasks": [],
                    "kept_tasks": [
                        {
                            "id": t1["id"],
                            "title": t1["title"],
                            "priority": "P0",
                            "start_time": "10:30",
                            "end_time": "12:00",
                            "duration_minutes": 90,
                        }
                    ],
                    "deferred_tasks": [],
                },
                ensure_ascii=False,
            ),
            "weak/mini",
            "Weak",
            "openai",
            40,
            {},
        )

    with patch("backend.services.llm_router.llm_router.chat", side_effect=fake_repair_chat):
        res = client.post(
            "/api/reschedule/propose",
            json={"situation": "今天从上午10点半开始", "target_date": "2026-12-18"},
        )
    assert res.status_code == 200
    assert call_count["n"] == 2
    first_user_payload = json.loads(captured_prompts[0][1]["content"])
    assert first_user_payload["parent_week_plan"]["title"] == "W51 冲刺周计划"
    assert len(first_user_payload["user_long_term_memories"]) >= 1
    prop = res.json()["proposal"]
    assert len(prop["after_tasks"]) == 1
    assert any("定向修复重试" in q for q in prop["quality_checks"])

    # 2) Upstream 503 LLMError smoothly degrades to 0-LLM deterministic kernel fallback (never 400 / 0 tasks!)
    with patch(
        "backend.services.llm_router.llm_router.chat",
        AsyncMock(side_effect=LLMError("上游 503 高负载")),
    ):
        fb_res = client.post(
            "/api/reschedule/propose",
            json={"situation": "下午15:00-16:00有个固定会议，其余任务顺延安排", "target_date": "2026-12-18"},
        )
    assert fb_res.status_code == 200
    fb_prop = fb_res.json()["proposal"]
    assert fb_prop["fallback_used"] is True
    assert fb_prop["model_used"] == "deterministic-kernel-fallback"
    assert len(fb_prop["after_tasks"]) == 1
    assert any(nt["start_time"] == "15:00" and nt["end_time"] == "16:00" for nt in fb_prop["new_tasks"])
    assert any("确定性排程内核兜底" in q for q in fb_prop["quality_checks"])


def test_v104_discard_feedback_promotion_card_suggestion(client: TestClient):
    # First discard -> not yet >= 2 hits, no promotion suggestion
    d1 = client.post(
        "/api/reschedule/discard",
        json={"reason": "晚上别排健身，太晚睡不着", "target_date": "2026-12-18"},
    )
    assert d1.status_code == 200
    assert d1.json()["promotion_suggestion"] is None

    # Second similar discard -> triggers promotion_suggestion (with trailing particle "了" stripped!)
    d2 = client.post(
        "/api/reschedule/discard",
        json={"reason": "晚上不要安排健身了", "target_date": "2026-12-19"},
    )
    assert d2.status_code == 200
    promo = d2.json()["promotion_suggestion"]
    assert promo is not None
    assert promo["hit_count"] >= 2
    assert "健身" in promo["rule_text"] and "健身了" not in promo["rule_text"]

    # Manual memory creation with empty structured_rule auto-infers structured_rule for hard enforcement
    man_blk = client.post(
        "/api/memories",
        json={
            "rule_text": "「画画」单次至少安排连续 90 分钟完整时间块",
            "category": "block_rule",
            "scope": "all",
            "trigger_tags": ["画画"],
            "structured_rule": {},
        },
    )
    assert man_blk.status_code == 200
    assert man_blk.json()["memory"]["structured_rule"].get("min_duration_minutes") == 90

    man_ene = client.post(
        "/api/memories",
        json={
            "rule_text": "21:00 后不安排「高耗脑」类任务",
            "category": "energy_window",
            "scope": "all",
            "trigger_tags": ["高耗脑"],
            "structured_rule": {},
        },
    )
    assert man_ene.status_code == 200
    assert man_ene.json()["memory"]["structured_rule"].get("avoid_after") == "21:00"

    # Suggestions endpoint also lists it
    sugs = client.get("/api/ai/discard-feedback/suggestions").json()["suggestions"]
    assert len(sugs) >= 1

    # Once user clicks "转为长期习惯规则" -> saved to user_memories, no longer suggested redundantly
    save_m = client.post(
        "/api/memories",
        json={
            "rule_text": promo["rule_text"],
            "category": promo["category"],
            "scope": promo["scope"],
            "trigger_tags": promo["trigger_tags"],
            "structured_rule": promo["structured_rule"],
            "source_type": "discard_promoted",
        },
    )
    assert save_m.status_code == 200
    sugs_after = client.get("/api/ai/discard-feedback/suggestions").json()["suggestions"]
    assert all("健身" not in s["rule_text"] for s in sugs_after)


def test_agent_reviews_generates_and_adopts_review(client: TestClient, monkeypatch):
    """Dialogue-mode Reviews must generate & adopt a real Review (never a Plan Draft) and write back KR progress."""
    from types import SimpleNamespace
    from backend.services.agent_chat_service import agent_chat_service

    # Seed an active goal + KR so review adoption can write back progress
    g_res = client.post(
        "/api/goals",
        json={
            "title": "色彩与体能周冲刺",
            "level": "week",
            "period_key": "2026-W51",
            "tag": "画画",
            "key_results": [
                {"title": "完成 5 张色彩速写", "metric_name": "速写数", "criteria": "完成5张", "target_value": 5, "unit": "张", "weight": 100}
            ],
        },
    )
    assert g_res.status_code == 200, g_res.text
    kr_id = g_res.json()["goal"]["key_results"][0]["id"]

    # Create a reviews agent session
    s_res = client.post("/api/agent/sessions", json={"module": "reviews", "level": "week", "period_key": "2026-W51"})
    assert s_res.status_code == 200, s_res.text
    sid = s_res.json()["session"]["id"]

    drafts_before = len(client.get("/api/drafts").json()["drafts"])
    reviews_before = len(client.get("/api/reviews").json()["reviews"])

    async def fake_review_llm(messages, **kwargs):
        payload = {
            "intent": "ready_with_draft",
            "reply": "这周整体节奏很稳，我帮你把复盘总结整理好了，你看看有没有要补充的？",
            "workload_check": {"status": "ok", "estimated_weekly_hours": 10, "summary": "节奏稳健", "suggestion": "保持即可"},
            "questions": [],
            "draft": {
                "level": "week",
                "period_key": "2026-W51",
                "title": "2026-W51 周度复盘总结",
                "summary": "本周核心速写推进明显，晚间略有顺延。",
                "brief_30s": {
                    "best_win": "上午连续 3 天完成色彩速写",
                    "main_blocker": "周四晚临时加班导致运动顺延",
                    "next_tiny_action": "下周把运动提前到 18:30",
                },
                "markdown": "## 一、执行概览\n本周核心速写稳步推进。\n\n## 二、下周期建议\n提前运动时间避开晚间加班。",
                "kr_updates": [
                    {"kr_id": kr_id, "title": "完成 5 张色彩速写", "new_progress": 60, "evidence": "本周已完成 3 张速写"}
                ],
                "goal_updates": [],
            },
        }
        return SimpleNamespace(content=json.dumps(payload, ensure_ascii=False), model_used="mock-review-model", provider_name="mock")

    monkeypatch.setattr(agent_chat_service.llm, "chat", fake_review_llm)

    msg_res = client.post(f"/api/agent/sessions/{sid}/message", json={"content": "帮我复盘一下这周的真实节奏"})
    assert msg_res.status_code == 200, msg_res.text
    sess = msg_res.json()["session"]
    assert sess["draft"]["kind"] == "review"
    assert sess["draft"]["title"] == "2026-W51 周度复盘总结"
    assert "mode_variants" not in sess["draft"]

    # Adopt the review draft -> MUST create a review in /api/reviews and NOT a plan draft in /api/drafts!
    adopt_res = client.post(f"/api/agent/sessions/{sid}/adopt", json={"selected_mode": "normal"})
    assert adopt_res.status_code == 200, adopt_res.text
    adopt_body = adopt_res.json()
    assert adopt_body["adopted_entity_type"] == "review"
    assert adopt_body["okr_writebacks_count"] == 1

    drafts_after = client.get("/api/drafts").json()["drafts"]
    reviews_after = client.get("/api/reviews").json()["reviews"]
    assert len(drafts_after) == drafts_before
    assert len(reviews_after) == reviews_before + 1
    assert reviews_after[0]["title"] == "2026-W51 周度复盘总结"

    # Verify KR progress was actually written back to 60%
    g_after = client.get("/api/goals?status=active").json()["goals"]
    matched_g = next(g for g in g_after if g["title"] == "色彩与体能周冲刺")
    assert matched_g["progress"] == 60
    assert matched_g["key_results"][0]["progress"] == 60












