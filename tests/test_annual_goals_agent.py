from __future__ import annotations

import asyncio
import json

import pytest

from backend.database import Database, new_id, utc_now_iso
from backend.services.agent_chat_service import AgentChatService
from backend.services.llm_router import LLMResponse
from backend.services.sop_engine import SOPEngine


class _StubLLMRouter:
    def __init__(self, payload: dict):
        self.payload = payload
        self.calls: list[dict] = []

    async def chat(self, *, messages, role="planning", **kwargs):
        sys_prompt = next((m.get("content", "") for m in messages if m.get("role") == "system"), "")
        user_prompt = next((m.get("content", "") for m in messages if m.get("role") == "user"), "")
        self.calls.append(
            {
                "role": role,
                "system_prompt": sys_prompt,
                "user_prompt": user_prompt,
                "kwargs": kwargs,
            }
        )
        return LLMResponse(
            content=json.dumps(self.payload, ensure_ascii=False),
            model_used="stub-model",
            provider_name="stub",
            provider_type="openai_compatible",
            latency_ms=10,
            usage={},
        )


def _make_service(tmp_path, payload: dict | None = None):
    test_db = Database(tmp_path / "annual_goals_agent.db")
    test_db.init_db()
    router = _StubLLMRouter(payload or {})
    engine = SOPEngine(database=test_db, router=router)
    svc = AgentChatService(database=test_db, router=router, engine=engine)
    return test_db, router, svc


def test_annual_goal_context_uses_previous_year_baseline_not_7d_weekly(tmp_path):
    """Annual goal sessions must reference previous year's OKR/task completion & annual hours, never 7-day weekly stats."""
    test_db, _router, svc = _make_service(tmp_path)
    now = utc_now_iso()

    with test_db.session() as conn:
        # Seed 2025 annual goals (avg progress = (80 + 60) / 2 = 70.0%)
        conn.execute(
            """
            INSERT INTO goals (id, title, description, tag, level, period_key, status, progress, is_draft, deleted_at, created_at, updated_at)
            VALUES (?, '2025 绘画基础突破', '', '绘画', 'year', '2025', 'active', 80, 0, '', ?, ?),
                   (?, '2025 体能稳态建立', '', '健身', 'year', '2025', 'active', 60, 0, '', ?, ?)
            """,
            (new_id("gol"), now, now, new_id("gol"), now, now),
        )
        # Seed 2025 completed tasks + execution logs (total 180 min = 3.0h across 2 active days)
        t1, t2, t3 = new_id("tsk"), new_id("tsk"), new_id("tsk")
        conn.execute(
            """
            INSERT INTO tasks (id, title, priority, scheduled_date, start_time, end_time, duration_minutes, status, deleted_at, created_at, updated_at)
            VALUES (?, '速写训练', 'P1', '2025-05-10', '09:00', '10:30', 90, 'done', '', ?, ?),
                   (?, '力量训练', 'P1', '2025-06-12', '18:00', '19:30', 90, 'done', '', ?, ?),
                   (?, '未完成阅读', 'P2', '2025-07-01', '20:00', '21:00', 60, 'deferred', '', ?, ?)
            """,
            (t1, now, now, t2, now, now, t3, now, now),
        )
        conn.execute(
            """
            INSERT INTO task_execution_logs (id, task_id, execution_date, start_time, end_time, duration_minutes, source, note, deleted_at, created_at, updated_at)
            VALUES (?, ?, '2025-05-10', '09:00', '10:30', 90, 'manual', '', '', ?, ?),
                   (?, ?, '2025-06-12', '18:00', '19:30', 90, 'manual', '', '', ?, ?)
            """,
            (new_id("exl"), t1, now, now, new_id("exl"), t2, now, now),
        )
        # Also seed recent tasks (today/2026) to prove they do NOT leak as workload_stats_7d
        conn.execute(
            """
            INSERT INTO tasks (id, title, priority, scheduled_date, start_time, end_time, duration_minutes, status, deleted_at, created_at, updated_at)
            VALUES (?, '今日杂务', 'P2', '2026-12-24', '10:00', '11:00', 60, 'done', '', ?, ?)
            """,
            (new_id("tsk"), now, now),
        )

    sess = svc.create_session(module="goals", level="year", period_key="2026")
    ctx = svc._gather_agent_context(sess)

    # 7-day weekly workload stats must NOT be injected for annual goal planning
    assert "workload_stats_7d" not in ctx
    hb = ctx["horizon_baseline"]
    assert hb["horizon"] == "year"
    assert hb["ref_period_label"] == "2025 年"
    assert hb["has_history"] is True
    assert hb["ref_completion_rate"] == 70.0
    assert hb["ref_actual_hours"] == 3.0
    assert hb["ref_avg_daily_hours"] == 1.5

    wc = svc._normalize_workload_check(
        {
            "status": "ok",
            "estimated_annual_hours": 360,
            "estimated_daily_hours": 1.0,
            "summary": "对照 2025 年 70% 的年度目标达成度，2026 年每天 1 小时左右节奏很稳。",
            "suggestion": "三个方向分开推进，不互相抢占时间。",
        },
        hb,
    )
    assert wc["horizon"] == "year"
    assert wc["estimated_annual_hours"] == 360.0
    assert wc["estimated_daily_hours"] == 1.0
    assert wc["ref_period_label"] == "2025 年"
    assert wc["ref_completion_rate"] == 70.0
    assert wc["ref_actual_hours"] == 3.0
    assert wc["has_history"] is True
    assert "estimated_weekly_hours" not in wc
    assert "recent_completion_rate" not in wc


def test_annual_goal_without_previous_year_history_has_honest_empty_baseline(tmp_path):
    """When previous year has no data, return has_history=False and ref_completion_rate=None (never fake 0% or 7d fallback)."""
    test_db, _router, svc = _make_service(tmp_path)
    sess = svc.create_session(module="goals", level="year", period_key="2027")
    ctx = svc._gather_agent_context(sess)

    assert "workload_stats_7d" not in ctx
    hb = ctx["horizon_baseline"]
    assert hb["horizon"] == "year"
    assert hb["ref_period_label"] == "2026 年"
    assert hb["has_history"] is False
    assert hb["ref_completion_rate"] is None
    assert hb["ref_actual_hours"] == 0.0

    wc = svc._normalize_workload_check(
        {
            "status": "ok",
            "estimated_annual_hours": 300,
            "summary": "暂未查到 2026 年历史数据，今年建议按每天约 1 小时稳步建立基线。",
        },
        hb,
    )
    assert wc["horizon"] == "year"
    assert wc["has_history"] is False
    assert wc["ref_completion_rate"] is None
    assert wc["estimated_daily_hours"] > 0


def test_month_goal_context_uses_previous_month_baseline(tmp_path):
    """Month goal sessions compute previous month range cleanly without crashing on calendar math."""
    _db, _router, svc = _make_service(tmp_path)
    sess = svc.create_session(module="goals", level="month", period_key="2026-01")
    ctx = svc._gather_agent_context(sess)

    assert "workload_stats_7d" not in ctx
    hb = ctx["horizon_baseline"]
    assert hb["horizon"] == "month"
    assert hb["ref_period_key"] == "2025-12"
    assert hb["window"] == "2025-12-01 ~ 2025-12-31"


def test_multi_objective_annual_goal_generation_and_atomic_adoption(tmp_path):
    """Conversational annual goal chat generates multiple independent Objectives (not merged into 1 O) and adopts all atomically."""
    llm_payload = {
        "intent": "ready_with_draft",
        "reply": "帮你把这三个方向拆成了 3 个彼此独立的年度目标，各自配了量化 KR，互不杂糅。",
        "workload_check": {
            "status": "ok",
            "estimated_annual_hours": 420,
            "estimated_daily_hours": 1.2,
            "summary": "三个方向全年合计约 420 小时，折合日均 1.2 小时，节奏可持续。",
            "suggestion": "每个季度挑 1 个作为主攻，其余两个维持保底习惯。",
        },
        "questions": [],
        "draft": {
            "level": "year",
            "period_key": "2026",
            "summary": "2026 年围绕绘画创作、体能健康与英语流利度三条主线独立推进。",
            "objectives": [
                {
                    "title": "建立系统的手绘与速写创作能力",
                    "tag": "绘画",
                    "description": "专注基础造型与日常速写积累。",
                    "rationale": "独立艺术创作线，不与其他目标混杂。",
                    "key_results": [
                        {"title": "全年完成 300 张人物与场景速写", "tag": "绘画", "metric_name": "速写数量", "criteria": "每张有日期留档", "target_value": 300, "unit": "张", "weight": 60},
                        {"title": "完成 12 幅完整原创插画作品", "tag": "绘画", "metric_name": "完整作品", "criteria": "每月至少 1 幅成稿", "target_value": 12, "unit": "幅", "weight": 40},
                    ],
                },
                {
                    "title": "养成全年稳定的力量与有氧健身习惯",
                    "tag": "健身",
                    "description": "通过规律训练提升体能与体态。",
                    "rationale": "独立健康管理线。",
                    "key_results": [
                        {"title": "全年累计完成 120 次力量或跑步训练", "tag": "健身", "metric_name": "训练次数", "criteria": "单次不少于 40 分钟", "target_value": 120, "unit": "次", "weight": 70},
                        {"title": "体脂率稳定控制在目标区间", "tag": "健身", "metric_name": "体脂率", "criteria": "年底复测达标", "target_value": 18, "unit": "%", "weight": 30},
                    ],
                },
                {
                    "title": "实现工作场景英语无障碍听说读写",
                    "tag": "英语",
                    "description": "聚焦口语输出与精听输入。",
                    "rationale": "独立语言学习线。",
                    "key_results": [
                        {"title": "完成 100 小时原声播客精听与跟读", "tag": "英语", "metric_name": "精听时长", "criteria": "带复述笔记", "target_value": 100, "unit": "小时", "weight": 50},
                        {"title": "完成 24 次全英文主题表达练习", "tag": "英语", "metric_name": "表达次数", "criteria": "每两周 1 次录屏复盘", "target_value": 24, "unit": "次", "weight": 50},
                    ],
                },
            ],
        },
    }
    test_db, router, svc = _make_service(tmp_path, llm_payload)
    sess = svc.create_session(module="goals", level="year", period_key="2026")

    res = asyncio.run(svc.send_message(sess["id"], content="2026年我想同时推进画画、健身和英语三个方向"))

    # Verify prompt enforces multi-O rule and annual horizon (no 7-day prompt leakage)
    assert len(router.calls) == 1
    sys_p = router.calls[0]["system_prompt"]
    assert "多方向独立拆 O 铁律" in sys_p
    assert "workload_stats_7d" not in sys_p

    draft = res["session"]["draft"]
    assert len(draft["objectives"]) == 3
    assert [o["tag"] for o in draft["objectives"]] == ["绘画", "健身", "英语"]
    for obj in draft["objectives"]:
        assert sum(k["weight"] for k in obj["key_results"]) == 100

    wc = res["session"]["workload_check"]
    assert wc["horizon"] == "year"
    assert wc["estimated_annual_hours"] == 420.0
    assert "estimated_weekly_hours" not in wc

    # Adopt all 3 objectives atomically
    adopt_res = svc.adopt_session(sess["id"])
    assert adopt_res["objective_count"] == 3
    assert len(adopt_res["goal_ids"]) == 3
    assert adopt_res["kr_count"] == 6

    with test_db.session() as conn:
        rows = conn.execute("SELECT id, title, tag, level, period_key FROM goals WHERE deleted_at = '' AND is_draft = 0 ORDER BY created_at ASC").fetchall()
        assert len(rows) == 3
        assert {r["tag"] for r in rows} == {"绘画", "健身", "英语"}
        for r in rows:
            kr_rows = conn.execute("SELECT weight FROM key_results WHERE goal_id = ?", (r["id"],)).fetchall()
            assert len(kr_rows) == 2
            assert sum(int(k["weight"]) for k in kr_rows) == 100


def test_weak_llm_single_objective_with_mixed_domain_krs_is_auto_split(tmp_path):
    """Post-LLM Split Guard: if a weak model still merges multiple domain directions into 1 Objective's KRs, auto-split into separate Os."""
    weak_payload = {
        "intent": "ready_with_draft",
        "reply": "已为你整理 2026 年度目标草案。",
        "workload_check": {
            "status": "ok",
            "estimated_annual_hours": 365,
            "summary": "全年预计投入 365 小时，每天约 1 小时。",
        },
        "questions": [],
        "draft": {
            "level": "year",
            "period_key": "2026",
            "title": "2026 全面提升个人综合能力",
            "tag": "绘画",
            "key_results": [
                {"title": "完成 200 张速写练习", "tag": "绘画", "target_value": 200, "unit": "张", "weight": 35},
                {"title": "每周跑步 3 次累计 500 公里", "tag": "健身", "target_value": 500, "unit": "公里", "weight": 35},
                {"title": "精读 12 本英文原版书", "tag": "英语", "target_value": 12, "unit": "本", "weight": 30},
            ],
        },
    }
    test_db, _router, svc = _make_service(tmp_path, weak_payload)
    sess = svc.create_session(module="goals", level="year", period_key="2026")
    res = asyncio.run(svc.send_message(sess["id"], content="2026想学画画、健身、看英文书"))

    draft = res["session"]["draft"]
    assert len(draft["objectives"]) == 3
    tags = [o["tag"] for o in draft["objectives"]]
    assert set(tags) == {"绘画", "健身", "英语"}
    for obj in draft["objectives"]:
        assert len(obj["key_results"]) == 1
        assert obj["key_results"][0]["weight"] == 100
        assert obj["key_results"][0]["tag"] == obj["tag"]

    adopt_res = svc.adopt_session(sess["id"])
    assert adopt_res["objective_count"] == 3
    assert adopt_res["kr_count"] == 3
