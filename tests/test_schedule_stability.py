from __future__ import annotations

import asyncio
import json

from backend.services.llm_router import LLMResponse
from backend.services.schedule_kernel import (
    build_anchor_slot_map,
    build_deterministic_fallback_reschedule,
    compile_schedule_constraints,
    detect_full_replan_intent,
    enforce_schedule_stability_guard,
)
from backend.services.sop_utils import validate_and_fix_schedule


def test_two_phase_anchor_prevents_domino_shuffle():
    """Inserting an afternoon meeting must NOT let a colliding afternoon P0 steal the morning P1 slot."""
    morning_p1 = {
        "id": "t_morning",
        "title": "画速写练习",
        "priority": "P1",
        "start_time": "09:30",
        "end_time": "11:00",
        "duration_minutes": 90,
        "status": "todo",
        "is_locked": False,
    }
    afternoon_p0 = {
        "id": "t_afternoon",
        "title": "核心架构评审文档",
        "priority": "P0",
        "start_time": "14:00",
        "end_time": "16:00",
        "duration_minutes": 120,
        "status": "todo",
        "is_locked": False,
    }
    evening_p1 = {
        "id": "t_evening",
        "title": "晚间跑步锻炼",
        "priority": "P1",
        "start_time": "20:00",
        "end_time": "21:00",
        "duration_minutes": 60,
        "status": "todo",
        "is_locked": False,
    }
    urgent_meeting = {
        "id": "t_urgent",
        "is_new": True,
        "title": "临时客户对齐会",
        "priority": "P0",
        "start_time": "14:00",
        "end_time": "15:00",
        "duration_minutes": 60,
        "status": "todo",
        "is_locked": True,
    }

    anchors = build_anchor_slot_map([morning_p1, afternoon_p0, evening_p1])
    final_items, overflow, _warnings = validate_and_fix_schedule(
        kept_tasks=[morning_p1, afternoon_p0, evening_p1],
        locked_tasks=[urgent_meeting],
        window_start="09:00",
        window_end="22:00",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        target_date="2026-12-23",
        anchor_slots=anchors,
        preserve_anchors=True,
    )

    by_id = {t["id"]: t for t in final_items}
    assert overflow == []
    # Untouched morning & evening tasks stay 100% anchored!
    assert (by_id["t_morning"]["start_time"], by_id["t_morning"]["end_time"]) == ("09:30", "11:00")
    assert (by_id["t_evening"]["start_time"], by_id["t_evening"]["end_time"]) == ("20:00", "21:00")
    # Colliding afternoon P0 shifts minimally within afternoon to 15:00-17:00
    assert (by_id["t_afternoon"]["start_time"], by_id["t_afternoon"]["end_time"]) == ("15:00", "17:00")


def test_stability_guard_gentle_compact_vs_unprompted_shuffle():
    """Option B (温和紧凑): allow <=30m forward shift in same band; snap back cross-band, >30m, or backward moves."""
    t_morning = {"id": "t1", "title": "晨间阅读", "priority": "P1", "start_time": "09:30", "end_time": "10:30", "duration_minutes": 60}
    t_aft_gentle = {"id": "t2", "title": "整理周报", "priority": "P1", "start_time": "15:30", "end_time": "16:30", "duration_minutes": 60}
    t_aft_too_far = {"id": "t3", "title": "复盘笔记", "priority": "P2", "start_time": "16:40", "end_time": "17:40", "duration_minutes": 60}
    t_evening = {"id": "t4", "title": "健身训练", "priority": "P1", "start_time": "20:00", "end_time": "21:00", "duration_minutes": 60}
    before_movable = [t_morning, t_aft_gentle, t_aft_too_far, t_evening]

    constraints = compile_schedule_constraints(
        situation="下午 14:00-15:00 有个临时评审会",
        target_date="2026-12-23",
        win_start="09:00",
        win_end="22:00",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        existing_locked=[],
    )

    # Flaky LLM output:
    # - t1 pushed backward by 30m (unprompted -> MUST snap back to 09:30-10:30)
    # - t2 gently shifted forward by 20m inside afternoon (15:30 -> 15:10 -> ALLOWED!)
    # - t3 shifted forward by 45m (16:40 -> 15:55 -> exceeds 30m -> MUST snap back to 16:40-17:40)
    # - t4 moved cross-band from evening 20:00 to morning 10:30 -> MUST snap back to 20:00-21:00
    llm_kept = [
        {**t_morning, "start_time": "10:00", "end_time": "11:00"},
        {**t_aft_gentle, "start_time": "15:10", "end_time": "16:10"},
        {**t_aft_too_far, "start_time": "15:55", "end_time": "16:55"},
        {**t_evening, "start_time": "10:30", "end_time": "11:30"},
    ]

    guarded_kept, guarded_deferred, notes, snapped_cnt = enforce_schedule_stability_guard(
        before_movable=before_movable,
        llm_kept=llm_kept,
        llm_deferred=[],
        locked_with_urgent=[],
        pinned_in_progress=[],
        situation="下午 14:00-15:00 有个临时评审会",
        constraints=constraints,
        active_memories=[],
        full_replan=False,
    )

    by_id = {t["id"]: t for t in guarded_kept}
    assert guarded_deferred == []
    assert snapped_cnt == 3
    assert len(notes) == 3
    assert (by_id["t1"]["start_time"], by_id["t1"]["end_time"]) == ("09:30", "10:30")
    assert (by_id["t2"]["start_time"], by_id["t2"]["end_time"]) == ("15:10", "16:10")
    assert (by_id["t3"]["start_time"], by_id["t3"]["end_time"]) == ("16:40", "17:40")
    assert (by_id["t4"]["start_time"], by_id["t4"]["end_time"]) == ("20:00", "21:00")


def test_stability_guard_prevents_unprompted_deferral_and_respects_full_replan():
    t_evening = {"id": "t4", "title": "英语精听", "priority": "P2", "start_time": "20:00", "end_time": "21:00", "duration_minutes": 60}
    constraints = compile_schedule_constraints(
        situation="下午 14:00-15:00 插个会",
        target_date="2026-12-23",
        win_start="09:00",
        win_end="22:00",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        existing_locked=[],
    )
    kept, deferred, notes, snapped = enforce_schedule_stability_guard(
        before_movable=[t_evening],
        llm_kept=[],
        llm_deferred=[{**t_evening, "action": "defer"}],
        locked_with_urgent=[],
        pinned_in_progress=[],
        situation="下午 14:00-15:00 插个会",
        constraints=constraints,
        active_memories=[],
        full_replan=False,
    )
    assert snapped == 1
    assert deferred == []
    assert len(kept) == 1 and kept[0]["start_time"] == "20:00"

    # Full replan detection
    assert detect_full_replan_intent("下午 14:00-15:00 插个会") is False
    assert detect_full_replan_intent("今天事情变了很多，帮我重新排一下今天") is True
    assert detect_full_replan_intent("请帮我整体重排") is True


def test_deterministic_fallback_preserves_anchors_instead_of_wiping_slots():
    t1 = {"id": "t1", "title": "画画练习", "priority": "P1", "start_time": "09:30", "end_time": "11:00", "duration_minutes": 90, "status": "todo", "is_locked": False}
    t2 = {"id": "t2", "title": "写后端接口", "priority": "P0", "start_time": "14:00", "end_time": "15:30", "duration_minutes": 90, "status": "todo", "is_locked": False}
    t3 = {"id": "t3", "title": "晚间散步", "priority": "P2", "start_time": "20:00", "end_time": "21:00", "duration_minutes": 60, "status": "todo", "is_locked": False}

    constraints = compile_schedule_constraints(
        situation="下午 14:00-15:00 有个临时外部会议",
        target_date="2026-12-23",
        win_start="09:00",
        win_end="22:00",
        lunch_start="12:00",
        lunch_end="13:30",
        evening_break_start="18:00",
        evening_break_end="19:30",
        existing_locked=[],
    )
    res = build_deterministic_fallback_reschedule(
        is_fresh_mode=False,
        situation="下午 14:00-15:00 有个临时外部会议",
        target_date="2026-12-23",
        tomorrow_str="2026-12-24",
        in_progress_tasks=[],
        locked_tasks=[],
        movable_tasks=[t1, t2, t3],
        done_tasks=[],
        active_goals=[],
        constraints=constraints,
        active_memories=[],
    )

    by_id = {t["id"]: t for t in res["after_tasks"]}
    assert (by_id["t1"]["start_time"], by_id["t1"]["end_time"]) == ("09:30", "11:00")
    assert (by_id["t3"]["start_time"], by_id["t3"]["end_time"]) == ("20:00", "21:00")
    assert (by_id["t2"]["start_time"], by_id["t2"]["end_time"]) == ("15:00", "16:30")
    assert res["stability_summary"]["unchanged_count"] == 2
    assert res["stability_summary"]["adjusted_count"] == 1


def test_propose_reschedule_e2e_snaps_back_flaky_llm_shuffle(tmp_path):
    """End-to-end SOPEngine.propose_reschedule with a mocked LLM that tries to shuffle unrelated tasks."""
    from backend.database import Database
    from backend.services.llm_router import LLMRouter
    from backend.services.sop_engine import SOPEngine

    db = Database(tmp_path / "stability_e2e.db")
    db.init_db()
    with db.session() as conn:
        for tid, title, prio, st, et, dur in [
            ("t_morn", "晨间英文播客", "P1", "09:30", "10:30", 60),
            ("t_aft", "完成产品方案", "P0", "14:00", "15:30", 90),
            ("t_eve", "瑜伽拉伸", "P2", "20:00", "21:00", 60),
        ]:
            conn.execute(
                """
                INSERT INTO tasks (id, title, description, priority, scheduled_date, start_time, end_time, duration_minutes, status, is_locked, created_at, updated_at)
                VALUES (?, ?, '', ?, '2026-12-23', ?, ?, ?, 'todo', 0, '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z')
                """,
                (tid, title, prio, st, et, dur),
            )

    class FlakyLLM(LLMRouter):
        async def chat(self, *args, **kwargs):
            # Flaky LLM randomly shuffles t_morn to 16:00 and t_eve to 10:30!
            payload = {
                "rationale": "已插入会议并重新排布",
                "in_progress_updates": [],
                "new_tasks": [
                    {
                        "title": "临时同步会",
                        "priority": "P0",
                        "start_time": "14:00",
                        "end_time": "15:00",
                        "duration_minutes": 60,
                        "is_locked": True,
                        "kind": "urgent",
                    }
                ],
                "kept_tasks": [
                    {"id": "t_morn", "title": "晨间英文播客", "priority": "P1", "start_time": "16:00", "end_time": "17:00", "duration_minutes": 60},
                    {"id": "t_aft", "title": "完成产品方案", "priority": "P0", "start_time": "15:00", "end_time": "16:30", "duration_minutes": 90},
                    {"id": "t_eve", "title": "瑜伽拉伸", "priority": "P2", "start_time": "10:30", "end_time": "11:30", "duration_minutes": 60},
                ],
                "deferred_tasks": [],
            }
            return LLMResponse(
                content=json.dumps(payload, ensure_ascii=False),
                model_used="mock-flaky-llm",
                provider_name="mock",
                provider_type="custom",
                latency_ms=10,
                usage={},
            )

    engine = SOPEngine(database=db)
    engine.llm = FlakyLLM(database=db)
    prop = asyncio.run(
        engine.propose_reschedule(
            situation="下午 14:00-15:00 临时加了个同步会",
            target_date="2026-12-23",
            new_start_time="09:00",
            work_end_time="22:00",
        )
    )

    by_id = {t["id"]: t for t in prop["after_tasks"]}
    assert (by_id["t_morn"]["start_time"], by_id["t_morn"]["end_time"]) == ("09:30", "10:30")
    assert (by_id["t_eve"]["start_time"], by_id["t_eve"]["end_time"]) == ("20:00", "21:00")
    assert (by_id["t_aft"]["start_time"], by_id["t_aft"]["end_time"]) == ("15:00", "16:30")
    assert prop["stability_summary"]["unchanged_count"] == 2
    assert prop["stability_summary"]["snapped_back_count"] == 2
    assert any("稳定性保护" in q for q in prop["quality_checks"])
