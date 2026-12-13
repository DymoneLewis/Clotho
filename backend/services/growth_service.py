"""
Clotho Growth Profile Service
- Hardcore long-term XP & quadratic leveling with daily/weekly anti-spam caps
- 6-Stage 10,000-Hour Skill Tree per Goal Tag (2h -> 15h -> 200h -> 1,000h -> 3,500h -> 10,000h)
- Real-World Domain Stage Benchmarks (AI-calibrated + deterministic 10k-hour fallback)
- Global Co-Created Emergent Achievement Compendium with First-Discoverer Hall of Fame
- Plan-Linked Switchable Micro-Challenges with automatic settlement upon task completion
- User-Defined Legend Contracts (Autonomy)
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

from backend.database import db, get_current_user_id, new_id, utc_now_iso
from backend.services.sop_utils import get_local_now

# ---------- Hardcore Level Curve & Caps ----------
LEVEL_THRESHOLDS = [0, 200, 600, 1300, 2400, 4000, 6500]
DAILY_TASK_XP_CAP = 40
WEEKLY_CHALLENGE_XP_COUNT_CAP = 3

BRANCH_PALETTE = [
    "#3b82f6",
    "#10b981",
    "#8b5cf6",
    "#f59e0b",
    "#ec4899",
    "#06b6d4",
    "#6366f1",
    "#14b8a6",
]

# ---------- 6-Stage 10,000-Hour Skill Tree Spec ----------
TEN_K_STAGES = [
    {
        "stage": 1,
        "roman": "I",
        "title": "破冰立意",
        "min_tasks": 3,
        "min_hours": 2.0,
        "min_prog": 0,
        "need_goal": True,
        "need_year_kr_100": False,
        "requirement": "建立活跃 OKR，累计完成 ≥ 3 项日程且专注 ≥ 2 小时",
    },
    {
        "stage": 2,
        "roman": "II",
        "title": "基础成习",
        "min_tasks": 15,
        "min_hours": 15.0,
        "min_prog": 0,
        "need_goal": False,
        "need_year_kr_100": False,
        "requirement": "累计完成 ≥ 15 项日程且专注 ≥ 15 小时",
    },
    {
        "stage": 3,
        "roman": "III",
        "title": "独当一面",
        "min_tasks": 80,
        "min_hours": 200.0,
        "min_prog": 50,
        "need_goal": False,
        "need_year_kr_100": False,
        "requirement": "累计完成 ≥ 80 项日程、专注 ≥ 200 小时且 KR 均进度 ≥ 50%",
    },
    {
        "stage": 4,
        "roman": "IV",
        "title": "专业稳态",
        "min_tasks": 300,
        "min_hours": 1000.0,
        "min_prog": 80,
        "need_goal": False,
        "need_year_kr_100": False,
        "requirement": "累计完成 ≥ 300 项日程、专注 ≥ 1,000 小时且 KR 均进度 ≥ 80%",
    },
    {
        "stage": 5,
        "roman": "V",
        "title": "行业资深",
        "min_tasks": 1000,
        "min_hours": 3500.0,
        "min_prog": 0,
        "need_goal": False,
        "need_year_kr_100": True,
        "requirement": "累计完成 ≥ 1,000 项日程、专注 ≥ 3,500 小时且达成 ≥ 1 项年度 KR",
    },
    {
        "stage": 6,
        "roman": "VI",
        "title": "万时宗师",
        "min_tasks": 0,
        "min_hours": 10000.0,
        "min_prog": 0,
        "need_goal": False,
        "need_year_kr_100": False,
        "requirement": "该领域累计专注突破 10,000 小时（一万小时定律殿堂）",
    },
]

# ---------- 8 Hardcore Core Lighthouse Achievements ----------
CORE_ACHIEVEMENTS_SEED = [
    {
        "slug": "core_first_spark",
        "title": "破冰落笔",
        "domain": "通用执行",
        "rarity": "common",
        "description": "完成第 1 项日程任务并写下 ≥ 10 字的真实进展留痕。",
        "real_world_meaning": "从“想做”跨出第一步，建立可复盘的真实执行记录。",
        "clue_text": "完成 1 项日程并写下一段认真进展留痕",
        "xp_reward": 20,
        "rule": {"type": "core", "metric": "noted_done_tasks", "target": 1},
    },
    {
        "slug": "core_focus_100h",
        "title": "百时沉浸",
        "domain": "深度专注",
        "rarity": "epic",
        "description": "在任意单一目标标签领域累计专注达到 100 小时。",
        "real_world_meaning": "百小时刻意练习是一门技能从生疏跨入可独立产出阶段的转折线。",
        "clue_text": "在某个专注方向持续积累至 100 小时",
        "xp_reward": 60,
        "rule": {"type": "core", "metric": "max_branch_hours", "target": 100},
    },
    {
        "slug": "core_focus_1000h",
        "title": "千时深耕",
        "domain": "深度专注",
        "rarity": "legendary",
        "description": "在任意单一目标标签领域累计专注突破 1,000 小时。",
        "real_world_meaning": "约合一年半每天 2 小时不间断深耕，步入准专业级稳态能力门槛。",
        "clue_text": "单一目标标签累计专注达到 1,000 小时",
        "xp_reward": 80,
        "rule": {"type": "core", "metric": "max_branch_hours", "target": 1000},
    },
    {
        "slug": "core_perfect_week",
        "title": "零顺延完美周",
        "domain": "秩序节律",
        "rarity": "epic",
        "description": "单周内完成 ≥ 12 项日程且该周 0 项日程发生顺延。",
        "real_world_meaning": "说明你的计划预估与真实产能高度匹配，掌控了健康节奏。",
        "clue_text": "某一周完成 12 项以上日程且全程无顺延",
        "xp_reward": 50,
        "rule": {"type": "core", "metric": "perfect_weeks", "target": 1},
    },
    {
        "slug": "core_p0_ironwall",
        "title": "P0 铁壁",
        "domain": "核心攻坚",
        "rarity": "rare",
        "description": "累计完成 ≥ 20 项 P0 核心日程，且整体 P0 达成率 ≥ 85%。",
        "real_world_meaning": "在繁忙与干扰中始终守住最关键的 20% 核心产出。",
        "clue_text": "累计完成 20 项以上 P0 并维持 85% 以上达成率",
        "xp_reward": 45,
        "rule": {"type": "core", "metric": "p0_ironwall", "target": 20},
    },
    {
        "slug": "core_year_breakthrough",
        "title": "年度破壁",
        "domain": "目标达成",
        "rarity": "legendary",
        "description": "完整达成至少 1 项年度目标（进度达到 100%）。",
        "real_world_meaning": "把跨年宏大愿景一步步织成现实交付，验证长期主义复利。",
        "clue_text": "将任意一项年度 OKR 推进至 100%",
        "xp_reward": 80,
        "rule": {"type": "core", "metric": "completed_year_goals", "target": 1},
    },
    {
        "slug": "core_rhythm_master",
        "title": "节律建筑师",
        "domain": "秩序节律",
        "rarity": "rare",
        "description": "通过周期性定点日程累计完成 ≥ 10 次习惯打卡。",
        "real_world_meaning": "用固定节律降低日常决策损耗，让好习惯自动运转。",
        "clue_text": "使用周期性定点日程完成 10 次以上打卡",
        "xp_reward": 35,
        "rule": {"type": "core", "metric": "done_recur_tasks", "target": 10},
    },
    {
        "slug": "core_review_sage",
        "title": "复盘觉察者",
        "domain": "复盘闭环",
        "rarity": "rare",
        "description": "累计生成 ≥ 4 份周期客观复盘，持续校准执行偏差。",
        "real_world_meaning": "连续一个月的客观复盘闭环，能看清自己的真实精力与时间规律。",
        "clue_text": "持续完成 4 份周期客观复盘",
        "xp_reward": 40,
        "rule": {"type": "core", "metric": "review_count", "target": 4},
    },
]

GROWTH_XP_RULES_DOC = [
    {"action": "完成常规日程（P1 / P2）", "xp": "+6 XP（<15分钟 +3 XP）", "cap": "单日日程 XP 上限 40 XP"},
    {"action": "完成核心日程（P0）", "xp": "+12 XP（<15分钟 +6 XP）", "cap": "计入单日 40 XP 上限"},
    {"action": "深度专注加成（单条 ≥ 60 分钟）", "xp": "+5 XP", "cap": "鼓励大块深度专注"},
    {"action": "认真填写进展留痕（≥ 10 字）", "xp": "+3 XP", "cap": "空字或过短不计分"},
    {"action": "完成计划伴生微挑战", "xp": "+15 ~ +25 XP", "cap": "每周最多生效 3 次奖励"},
    {"action": "生成周期复盘（周 / 月 / 年）", "xp": "+25 / +60 / +150 XP", "cap": "同周期仅计 1 次"},
    {"action": "解锁或首次诞生全服成就", "xp": "+20 ~ +80 XP", "cap": "一次性里程碑，首位诞生者永久留名"},
]


def _compute_level_from_xp(total_xp: int) -> Tuple[int, int, int, int]:
    """Return (level, xp_into_level, xp_needed_for_next, level_pct) using quadratic hardcore curve."""
    xp = max(0, int(total_xp))
    lvl = 1
    cur_floor = 0
    next_cap = LEVEL_THRESHOLDS[1]
    for i in range(1, len(LEVEL_THRESHOLDS)):
        if xp >= LEVEL_THRESHOLDS[i]:
            lvl = i + 1
            cur_floor = LEVEL_THRESHOLDS[i]
            next_cap = LEVEL_THRESHOLDS[i + 1] if i + 1 < len(LEVEL_THRESHOLDS) else LEVEL_THRESHOLDS[-1] + 3000
        else:
            next_cap = LEVEL_THRESHOLDS[i]
            break
    if lvl >= len(LEVEL_THRESHOLDS) and xp >= LEVEL_THRESHOLDS[-1]:
        extra = xp - LEVEL_THRESHOLDS[-1]
        extra_lvls = extra // 3000
        lvl = len(LEVEL_THRESHOLDS) + extra_lvls
        cur_floor = LEVEL_THRESHOLDS[-1] + extra_lvls * 3000
        next_cap = cur_floor + 3000
    span = max(1, next_cap - cur_floor)
    into = max(0, xp - cur_floor)
    pct = min(100, round((into / span) * 100))
    return lvl, into, span, pct


def _iso_week_key(ymd: str) -> str:
    try:
        dt = datetime.strptime(ymd[:10], "%Y-%m-%d").date()
        iso = dt.isocalendar()
        return f"{iso[0]}-W{iso[1]:02d}"
    except Exception:
        return ""


def _slug_hash(prefix: str, *parts: str) -> str:
    raw = "|".join(str(p or "").strip().lower() for p in parts)
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}_{digest}"


def _get_current_user_identity() -> Tuple[str, str, bool]:
    """Return (user_id, display_name_for_credit, is_anonymous)."""
    uid = get_current_user_id() or "usr_owner"
    is_anon = bool(db.get_setting("achievement_anonymous", False))
    display_name = "匿名探索者"
    if not is_anon:
        try:
            with db.auth_session() as conn:
                row = conn.execute("SELECT username, display_name FROM users WHERE id = ?", (uid,)).fetchone()
                if row:
                    display_name = (row["display_name"] or row["username"] or "探索者").strip()
        except Exception:
            display_name = "探索者"
    return uid, display_name, is_anon


def _ensure_core_achievements_seeded() -> None:
    """Idempotently seed the 8 hardcore lighthouse achievements into shared global_achievements."""
    now = utc_now_iso()
    with db.auth_session() as conn:
        existing = {r["slug"] for r in conn.execute("SELECT slug FROM global_achievements").fetchall()}
        for item in CORE_ACHIEVEMENTS_SEED:
            if item["slug"] in existing:
                continue
            conn.execute(
                """
                INSERT INTO global_achievements (
                    id, slug, title, domain, rarity, kind, description, real_world_meaning,
                    clue_text, rule_json, xp_reward, discovered_by_user_id, discovered_by_name,
                    discovered_at, unlock_count, created_at
                )
                VALUES (?, ?, ?, ?, ?, 'core', ?, ?, ?, ?, ?, '', '', '', 0, ?)
                """,
                (
                    new_id("gach"),
                    item["slug"],
                    item["title"],
                    item["domain"],
                    item["rarity"],
                    item["description"],
                    item["real_world_meaning"],
                    item["clue_text"],
                    json.dumps(item["rule"], ensure_ascii=False),
                    item["xp_reward"],
                    now,
                ),
            )


def _fallback_domain_benchmark(tag: str, hours: float, tasks_cnt: int, krs: List[Dict[str, Any]]) -> Dict[str, str]:
    """Deterministic real-world 10,000-hour domain stage calibration when AI benchmark is not yet generated."""
    # Check if any KR has an impressive quantitative count (e.g. 1000 张速写)
    quant_note = ""
    for kr in krs:
        cv = float(kr.get("current_value") or 0)
        unit = str(kr.get("unit") or "").strip()
        if cv >= 10 and unit and unit != "%":
            cv_str = str(int(cv)) if cv == int(cv) else f"{cv:.1f}"
            quant_note = f"（已累积 {cv_str}{unit}「{kr.get('title') or ''}」）"
            break

    if hours >= 10000:
        return {
            "stage_title": f"{tag} · 万时宗师殿堂",
            "industry_context": f"在「{tag}」累计投入 {hours:.1f} 小时{quant_note}，已跨越一万小时定律门槛，具备行业标杆级的直觉与方法论沉淀。",
            "next_milestone": "持续输出代表作、指导他人或开创属于自己的新风格体系。",
        }
    if hours >= 3500:
        return {
            "stage_title": f"{tag} · 资深专家期（准万时）",
            "industry_context": f"在「{tag}」累计专注 {hours:.1f} 小时{quant_note}，相当于 3–5 年持续专业深耕，可稳定承接高难度复杂挑战。",
            "next_milestone": f"距「万时宗师（10,000h）」还差 {max(0, 10000 - hours):.0f} 小时，保持复利积累。",
        }
    if hours >= 1000:
        return {
            "stage_title": f"{tag} · 专业稳态期（千小时级）",
            "industry_context": f"在「{tag}」累计专注 {hours:.1f} 小时{quant_note}，已跨过千小时专业门槛，输出质量稳定且拥有清晰个人判断。",
            "next_milestone": f"距「行业资深（3,500h）」还需约 {max(0, 3500 - hours):.0f} 小时深度攻坚与年度里程碑交付。",
        }
    if hours >= 200:
        return {
            "stage_title": f"{tag} · 独立产出期（两百小时级）",
            "industry_context": f"在「{tag}」累计专注 {hours:.1f} 小时、完成 {tasks_cnt} 次练习{quant_note}，已具备独立完成完整作品/项目的实战能力。",
            "next_milestone": f"距「专业稳态（1,000h）」还需约 {max(0, 1000 - hours):.0f} 小时刻意练习与体系化打磨。",
        }
    if hours >= 15:
        return {
            "stage_title": f"{tag} · 基础成习期（入门稳态）",
            "industry_context": f"在「{tag}」已累计 {hours:.1f} 小时、完成 {tasks_cnt} 次推进{quant_note}，跨过最初阻力期，正在夯实核心基本功。",
            "next_milestone": f"距「独立产出期（200h）」还需 {max(0, 200 - hours):.1f} 小时持续专项刻意练习。",
        }
    if hours >= 2 or tasks_cnt >= 3:
        return {
            "stage_title": f"{tag} · 破冰探索期",
            "industry_context": f"已在「{tag}」迈出真实步伐（{hours:.1f} 小时 / {tasks_cnt} 次完成）{quant_note}，正处于建立体感与认知地图的早期阶段。",
            "next_milestone": f"距「基础成习期（15h / 15次）」还差 {max(0, 15 - hours):.1f} 小时，优先保持每周稳定出现。",
        }
    return {
        "stage_title": f"{tag} · 启蒙起步期",
        "industry_context": f"刚立下「{tag}」方向（当前 {hours:.1f} 小时），先用 2–3 次轻量推进打破完美主义阻力。",
        "next_milestone": "完成前 3 项关联日程并累计专注满 2 小时，即可点亮第 I 阶「破冰立意」。",
    }


def _extract_raw_user_stats() -> Dict[str, Any]:
    """Read all raw user execution records from the active user DB in one pass."""
    with db.session() as conn:
        tag_rows = conn.execute(
            "SELECT DISTINCT name FROM goal_tags WHERE deleted_at = '' ORDER BY created_at ASC"
        ).fetchall()
        goals = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, level, period_key, progress, tag, status FROM goals WHERE deleted_at = '' AND is_draft = 0"
            ).fetchall()
        ]
        krs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, goal_id, title, progress, current_value, target_value, unit, tag FROM key_results"
            ).fetchall()
        ]
        tasks = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, title, priority, status, scheduled_date, start_time, end_time,
                       duration_minutes, progress_note, goal_id, recurrence_rule,
                       schedule_mode, sub_items_json, completed_at
                FROM tasks
                WHERE deleted_at = '' AND status != 'cancelled'
                """
            ).fetchall()
        ]
        reviews = [
            dict(r)
            for r in conn.execute(
                "SELECT id, level, period_key, created_at FROM reviews WHERE deleted_at = ''"
            ).fetchall()
        ]
        challenges = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM user_challenges
                WHERE status != 'dismissed'
                ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC
                LIMIT 40
                """
            ).fetchall()
        ]
        benchmarks = {
            r["tag_name"]: dict(r)
            for r in conn.execute("SELECT * FROM user_skill_benchmarks").fetchall()
        }
        contracts = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM user_custom_milestones WHERE status != 'dismissed' ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC"
            ).fetchall()
        ]
        user_achs = {
            r["achievement_id"]: dict(r)
            for r in conn.execute("SELECT * FROM user_achievements").fetchall()
        }

    return {
        "tag_rows": tag_rows,
        "goals": goals,
        "krs": krs,
        "tasks": tasks,
        "reviews": reviews,
        "challenges": challenges,
        "benchmarks": benchmarks,
        "contracts": contracts,
        "user_achs": user_achs,
    }


def _kr_pct(kr: Dict[str, Any]) -> float:
    p = float(kr.get("progress") or 0)
    if p > 0:
        return min(100.0, p)
    cv = float(kr.get("current_value") or 0)
    tv = float(kr.get("target_value") or 0)
    if cv > 0 and tv > 0:
        return min(100.0, (cv / tv) * 100.0)
    return 0.0


def _compute_branches_and_metrics(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Compute per-tag 6-stage 10,000-hour branches, hardcore XP breakdown, and achievement metrics."""
    goals = raw["goals"]
    krs = raw["krs"]
    tasks = raw["tasks"]
    reviews = raw["reviews"]
    challenges = raw["challenges"]
    benchmarks = raw["benchmarks"]

    tag_set: List[str] = []
    for r in raw["tag_rows"]:
        nm = str(r["name"] or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    for g in goals:
        nm = str(g.get("tag") or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    for kr in krs:
        nm = str(kr.get("tag") or "").strip()
        if nm and nm not in tag_set:
            tag_set.append(nm)
    if not tag_set:
        tag_set = ["效率精进"]

    done_tasks = [t for t in tasks if t["status"] in ("done", "deferred_done")]
    p0_tasks = [t for t in tasks if t["priority"] == "P0"]
    p0_done = [t for t in p0_tasks if t["status"] in ("done", "deferred_done")]
    p0_rate = round((len(p0_done) / len(p0_tasks)) * 100) if p0_tasks else 0
    noted_done_tasks = [t for t in done_tasks if len(str(t.get("progress_note") or "").strip()) >= 10]
    done_recur_tasks = [t for t in done_tasks if str(t.get("recurrence_rule") or "").strip()]

    # Loose full-clear count
    loose_full_clear = 0
    for t in done_tasks:
        if t.get("schedule_mode") == "loose":
            try:
                subs = json.loads(t.get("sub_items_json") or "[]")
            except Exception:
                subs = []
            if subs and all(bool(s.get("done")) for s in subs):
                loose_full_clear += 1

    # Early-bird (<09:00) & Night-owl (>=22:00) done counts
    early_done = 0
    night_done = 0
    for t in done_tasks:
        st = str(t.get("start_time") or "").strip()
        m = re.match(r"^(\d{1,2}):(\d{2})$", st)
        if m:
            h = int(m.group(1))
            if h < 9:
                early_done += 1
            elif h >= 22:
                night_done += 1

    # Zero-deferral perfect weeks (>=12 done tasks and 0 deferred in same ISO week)
    week_done: Dict[str, int] = defaultdict(int)
    week_def: Dict[str, int] = defaultdict(int)
    for t in tasks:
        wk = _iso_week_key(t.get("scheduled_date") or "")
        if not wk:
            continue
        if t["status"] in ("done", "deferred_done"):
            week_done[wk] += 1
        if t["status"] == "deferred":
            week_def[wk] += 1
    perfect_weeks = sum(1 for wk, cnt in week_done.items() if cnt >= 12 and week_def.get(wk, 0) == 0)

    completed_year_goals = sum(
        1 for g in goals if g.get("level") == "year" and float(g.get("progress") or 0) >= 100
    )

    # Hardcore Task XP with daily cap = 40 XP
    daily_xp_buckets: Dict[str, int] = defaultdict(int)
    task_xp_by_id: Dict[str, int] = {}
    for t in done_tasks:
        dur = int(t.get("duration_minutes") or 30)
        is_p0 = t.get("priority") == "P0"
        if dur < 15:
            base = 6 if is_p0 else 3
        else:
            base = 12 if is_p0 else 6
        note_bonus = 3 if len(str(t.get("progress_note") or "").strip()) >= 10 else 0
        deep_bonus = 5 if dur >= 60 else 0
        raw_xp = base + note_bonus + deep_bonus
        day_key = (t.get("scheduled_date") or "unknown")[:10]
        avail = max(0, DAILY_TASK_XP_CAP - daily_xp_buckets[day_key])
        granted = min(raw_xp, avail)
        daily_xp_buckets[day_key] += granted
        task_xp_by_id[t["id"]] = granted
    total_task_xp = sum(daily_xp_buckets.values())

    # Challenge XP with weekly cap (max 3 rewarded challenges per ISO week)
    comp_challenges = [c for c in challenges if c["status"] == "completed"]
    weekly_ch_cnt: Dict[str, int] = defaultdict(int)
    total_challenge_xp = 0
    ch_xp_by_id: Dict[str, int] = {}
    for c in sorted(comp_challenges, key=lambda x: x.get("completed_at") or x.get("created_at") or ""):
        wk = _iso_week_key((c.get("completed_at") or c.get("created_at") or "")[:10]) or "w"
        if weekly_ch_cnt[wk] < WEEKLY_CHALLENGE_XP_COUNT_CAP:
            rew = min(25, max(15, int(c.get("xp_reward") or 20)))
            weekly_ch_cnt[wk] += 1
            total_challenge_xp += rew
            ch_xp_by_id[c["id"]] = rew
        else:
            ch_xp_by_id[c["id"]] = 0

    # Review XP (deduped by level + period_key)
    seen_revs = set()
    total_review_xp = 0
    rev_xp_map = {"week": 25, "month": 60, "year": 150}
    for rv in reviews:
        rk = (rv.get("level") or "week", rv.get("period_key") or rv["id"])
        if rk not in seen_revs:
            seen_revs.add(rk)
            total_review_xp += rev_xp_map.get(rk[0], 25)

    # Goal-level map for year-KR check
    goal_by_id = {g["id"]: g for g in goals}

    # Build per-tag Skill Tree branches (6-stage 10,000-hour model)
    branches: List[Dict[str, Any]] = []
    total_lit_nodes = 0
    max_branch_hours = 0.0
    total_focus_hours = round(sum(int(t.get("duration_minutes") or 0) for t in done_tasks) / 60.0, 1)

    for idx, tag in enumerate(tag_set):
        t_goals = [g for g in goals if (g.get("tag") or "").strip() == tag]
        t_goal_ids = {g["id"] for g in t_goals}
        t_krs = [kr for kr in krs if (kr.get("tag") or "").strip() == tag or kr["goal_id"] in t_goal_ids]
        for kr in t_krs:
            t_goal_ids.add(kr["goal_id"])
        t_done = [
            t
            for t in done_tasks
            if (t.get("goal_id") and t["goal_id"] in t_goal_ids)
            or (tag != "效率精进" and tag in (t.get("title") or ""))
        ]
        if tag == "效率精进" and not t_done:
            t_done = done_tasks
        t_ch_done = [c for c in comp_challenges if (c.get("tag_name") or "").strip() == tag]

        prog_vals = [_kr_pct(kr) for kr in t_krs] or [float(g.get("progress") or 0) for g in t_goals]
        avg_prog = round(sum(prog_vals) / len(prog_vals)) if prog_vals else 0
        focus_mins = sum(int(t.get("duration_minutes") or 0) for t in t_done)
        focus_hours = round(focus_mins / 60.0, 1)
        if focus_hours > max_branch_hours:
            max_branch_hours = focus_hours

        has_active_goal = len(t_goals) >= 1 or len(t_krs) >= 1
        completed_year_krs = sum(
            1
            for kr in t_krs
            if _kr_pct(kr) >= 100 and (goal_by_id.get(kr["goal_id"], {}).get("level") == "year")
        )
        branch_xp = sum(task_xp_by_id.get(t["id"], 0) for t in t_done) + sum(
            ch_xp_by_id.get(c["id"], 0) for c in t_ch_done
        )

        nodes: List[Dict[str, Any]] = []
        for st in TEN_K_STAGES:
            cond_goal = (not st["need_goal"]) or has_active_goal
            cond_tasks = len(t_done) >= st["min_tasks"]
            cond_hours = focus_hours >= st["min_hours"]
            cond_prog = avg_prog >= st["min_prog"]
            cond_ykr = (not st["need_year_kr_100"]) or (completed_year_krs >= 1)
            unlocked = cond_goal and cond_tasks and cond_hours and cond_prog and cond_ykr

            shortfalls: List[str] = []
            if not cond_goal:
                shortfalls.append("先建立 1 项该标签活跃 OKR")
            if not cond_tasks:
                shortfalls.append(f"还差 {st['min_tasks'] - len(t_done)} 项日程")
            if not cond_hours:
                rem_h = round(st["min_hours"] - focus_hours, 1)
                rem_str = f"{int(rem_h):,}" if rem_h >= 10 else f"{rem_h:.1f}"
                shortfalls.append(f"还差 {rem_str} 小时专注")
            if not cond_prog:
                shortfalls.append(f"KR 均进度需再提 {st['min_prog'] - avg_prog}%")
            if not cond_ykr:
                shortfalls.append("需达成 1 项年度 KR (100%)")

            # Compute overall node progress pct for clean tooltip display
            ratios = []
            if st["min_tasks"] > 0:
                ratios.append(min(1.0, len(t_done) / st["min_tasks"]))
            if st["min_hours"] > 0:
                ratios.append(min(1.0, focus_hours / st["min_hours"]))
            if st["min_prog"] > 0:
                ratios.append(min(1.0, avg_prog / st["min_prog"]))
            if st["need_year_kr_100"]:
                ratios.append(1.0 if completed_year_krs >= 1 else 0.0)
            node_pct = 100 if unlocked else (round((sum(ratios) / len(ratios)) * 100) if ratios else 0)

            nodes.append(
                {
                    "id": f"{tag}-s{st['stage']}",
                    "stage": st["stage"],
                    "roman": st["roman"],
                    "title": st["title"],
                    "requirement": st["requirement"],
                    "condition": st["requirement"],
                    "shortfall": "已点亮" if unlocked else " · ".join(shortfalls),
                    "progress_pct": node_pct,
                    "unlocked": unlocked,
                }
            )

        lit_cnt = sum(1 for n in nodes if n["unlocked"])
        total_lit_nodes += lit_cnt

        # Real-world benchmark (cached AI or deterministic fallback)
        cached_bm = benchmarks.get(tag)
        if cached_bm and cached_bm.get("stage_title"):
            bm = {
                "stage_title": cached_bm["stage_title"],
                "industry_context": cached_bm.get("industry_context") or "",
                "next_milestone": cached_bm.get("next_milestone") or "",
                "source": "ai" if cached_bm.get("model_used") else "rule",
                "updated_at": cached_bm.get("updated_at") or "",
            }
        else:
            fb = _fallback_domain_benchmark(tag, focus_hours, len(t_done), t_krs)
            bm = {**fb, "source": "rule", "updated_at": ""}

        branches.append(
            {
                "tag": tag,
                "tag_name": tag,
                "color": BRANCH_PALETTE[idx % len(BRANCH_PALETTE)],
                "xp": branch_xp,
                "level": max(1, lit_cnt),
                "level_title": bm["stage_title"],
                "benchmark": bm,
                "avg_progress": avg_prog,
                "goals_count": len(t_goals),
                "goal_count": len(t_goals),
                "krs_count": len(t_krs),
                "completed_tasks": len(t_done),
                "focus_hours": focus_hours,
                "lit_nodes": lit_cnt,
                "unlocked_nodes": lit_cnt,
                "total_nodes": len(nodes),
                "nodes": nodes,
                "krs": t_krs,
            }
        )

    branches.sort(key=lambda b: (-b["focus_hours"], -b["xp"], b["tag"]))

    return {
        "branches": branches,
        "tag_set": tag_set,
        "total_lit_nodes": total_lit_nodes,
        "total_focus_hours": total_focus_hours,
        "max_branch_hours": max_branch_hours,
        "done_tasks": done_tasks,
        "noted_done_tasks": noted_done_tasks,
        "p0_done": p0_done,
        "p0_rate": p0_rate,
        "done_recur_tasks": done_recur_tasks,
        "loose_full_clear": loose_full_clear,
        "early_done": early_done,
        "night_done": night_done,
        "perfect_weeks": perfect_weeks,
        "completed_year_goals": completed_year_goals,
        "review_count": len(seen_revs),
        "comp_challenges": comp_challenges,
        "base_xp_breakdown": {
            "tasks_xp": total_task_xp,
            "challenges_xp": total_challenge_xp,
            "reviews_xp": total_review_xp,
        },
    }


def _detect_emergent_candidates(metrics: Dict[str, Any], raw: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Detect real-world quantitative & behavioral milestones eligible to mint/unlock emergent global achievements."""
    candidates: List[Dict[str, Any]] = []

    # 1. Quantitative KR milestones (e.g., 达成 1000 张速写 / 100 公里跑步 / 50 篇笔记)
    kr_thresholds = [10, 30, 50, 100, 300, 500, 1000]
    goal_tags = {g["id"]: (g.get("tag") or "").strip() for g in raw["goals"]}
    for kr in raw["krs"]:
        cv = float(kr.get("current_value") or 0)
        unit = str(kr.get("unit") or "").strip()
        if cv < 10 or not unit or unit == "%":
            continue
        domain = (kr.get("tag") or goal_tags.get(kr["goal_id"]) or "综合领域").strip() or "综合领域"
        # Extract concise noun from KR title, e.g. "完成 1000 张速写" -> "速写"
        raw_title = str(kr.get("title") or "").strip()
        noun = re.sub(r"(完成|累计|坚持|达成|练习|写完|阅读|至少|每天|每周|\d+(?:\.\d+)?|" + re.escape(unit) + r")", "", raw_title).strip(" ：:，,.-")
        noun = noun[:10] if noun else domain
        for th in kr_thresholds:
            if cv >= th:
                rarity = "legendary" if th >= 1000 else "epic" if th >= 300 else "rare" if th >= 50 else "common"
                xp = 80 if th >= 1000 else 55 if th >= 300 else 35 if th >= 50 else 25
                slug = _slug_hash("emg_kr", domain, str(th), unit, noun)
                candidates.append(
                    {
                        "slug": slug,
                        "title": f"达成 {th} {unit}{noun}",
                        "domain": domain,
                        "rarity": rarity,
                        "description": f"在「{domain}」领域累计完成 {th} {unit}{noun}，用真实数量堆出质变。",
                        "real_world_meaning": f"在「{domain}」方向跨过 {th} {unit} 真实产出关口，形成了可复用的个人实战底蕴。",
                        "clue_text": f"在「{domain}」领域持续积累「{unit}」维度的真实量化成果",
                        "xp_reward": xp,
                        "rule": {"type": "emergent_kr", "domain": domain, "unit": unit, "noun": noun, "target": th},
                    }
                )

    # 2. Domain focus hour milestones (50h / 200h / 500h / 3500h / 10000h in a specific tag)
    hour_milestones = [
        (50, "rare", 35, "五十时初芒", "在「{tag}」累计专注突破 50 小时，正式跨出新手体验区。"),
        (200, "epic", 55, "两百时独行", "在「{tag}」累计专注突破 200 小时，步入可独立交付与稳定产出阶段。"),
        (500, "epic", 65, "五百时深潜", "在「{tag}」累计专注突破 500 小时，形成扎实的专业方法论。"),
        (3500, "legendary", 80, "三千五百时资深", "在「{tag}」累计专注突破 3,500 小时，达到行业资深专家级投入。"),
        (10000, "legendary", 100, "一万小时殿堂", "在「{tag}」累计专注突破 10,000 小时，铸就一万小时定律传奇。"),
    ]
    for b in metrics["branches"]:
        tag = b["tag"]
        hrs = b["focus_hours"]
        if tag == "效率精进":
            continue
        for th, rarity, xp, suffix, desc_tpl in hour_milestones:
            if hrs >= th:
                slug = _slug_hash("emg_hrs", tag, str(th))
                candidates.append(
                    {
                        "slug": slug,
                        "title": f"{tag} · {suffix}",
                        "domain": tag,
                        "rarity": rarity,
                        "description": desc_tpl.format(tag=tag),
                        "real_world_meaning": f"基于一万小时定律标尺，在「{tag}」领域完成 {th:,} 小时刻意练习里程碑。",
                        "clue_text": f"在「{tag}」领域持续深耕累计专注时长",
                        "xp_reward": xp,
                        "rule": {"type": "emergent_hours", "domain": tag, "target": th},
                    }
                )

    # 3. Special behavioral feats (Exploration & Delight)
    if metrics["early_done"] >= 14:
        candidates.append(
            {
                "slug": "emg_early_bird_14",
                "title": "晨光织者",
                "domain": "秩序节律",
                "rarity": "rare",
                "description": "累计 14 次在上午 09:00 前启动并完成日程任务。",
                "real_world_meaning": "在一天干扰最少的高能晨间窗口稳定拿下推进，掌控黄金生产力。",
                "clue_text": "尝试在清晨 09:00 前完成一系列高专注日程",
                "xp_reward": 35,
                "rule": {"type": "emergent_behavior", "metric": "early_done", "target": 14},
            }
        )
    if metrics["night_done"] >= 10:
        candidates.append(
            {
                "slug": "emg_night_owl_10",
                "title": "星夜守灯人",
                "domain": "秩序节律",
                "rarity": "rare",
                "description": "累计 10 次在晚间 22:00 后安静推进并完成日程任务。",
                "real_world_meaning": "在夜深人静的专属时刻保持沉浸，积攒属于自己的隐形进度。",
                "clue_text": "在静谧的深夜时段坚持完成多轮专注推进",
                "xp_reward": 35,
                "rule": {"type": "emergent_behavior", "metric": "night_done", "target": 10},
            }
        )
    if metrics["loose_full_clear"] >= 5:
        candidates.append(
            {
                "slug": "emg_loose_clear_5",
                "title": "松弛清盘手",
                "domain": "秩序节律",
                "rarity": "rare",
                "description": "累计 5 次在松散时段里将待办子项 100% 全部清零。",
                "real_world_meaning": "无需精确到分钟的紧绷排程，也能以低负担方式高完成度收尾。",
                "clue_text": "在松散排布模式下连续多次实现全清零结算",
                "xp_reward": 35,
                "rule": {"type": "emergent_behavior", "metric": "loose_full_clear", "target": 5},
            }
        )

    return candidates


def _evaluate_core_progress(slug: str, metrics: Dict[str, Any]) -> Tuple[bool, float, float]:
    """Return (unlocked, current, target) for a built-in hardcore lighthouse achievement."""
    if slug == "core_first_spark":
        cur = len(metrics["noted_done_tasks"])
        return cur >= 1, min(1, cur), 1
    if slug == "core_focus_100h":
        cur = round(metrics["max_branch_hours"], 1)
        return cur >= 100, min(100, cur), 100
    if slug == "core_focus_1000h":
        cur = round(metrics["max_branch_hours"], 1)
        return cur >= 1000, min(1000, cur), 1000
    if slug == "core_perfect_week":
        cur = metrics["perfect_weeks"]
        return cur >= 1, min(1, cur), 1
    if slug == "core_p0_ironwall":
        p0_cnt = len(metrics["p0_done"])
        ok = p0_cnt >= 20 and metrics["p0_rate"] >= 85
        return ok, min(20, p0_cnt), 20
    if slug == "core_year_breakthrough":
        cur = metrics["completed_year_goals"]
        return cur >= 1, min(1, cur), 1
    if slug == "core_rhythm_master":
        cur = len(metrics["done_recur_tasks"])
        return cur >= 10, min(10, cur), 10
    if slug == "core_review_sage":
        cur = metrics["review_count"]
        return cur >= 4, min(4, cur), 4
    return False, 0, 1


def _sync_achievements_and_discoveries(metrics: Dict[str, Any], raw: Dict[str, Any]) -> Dict[str, Any]:
    """
    Evaluate all core + emergent achievements against current user stats,
    mint newly discovered emergent achievements globally with First-Discoverer credit,
    and return the full compendium + newly unlocked/minted events!
    """
    _ensure_core_achievements_seeded()
    uid, display_name, _ = _get_current_user_identity()
    now = utc_now_iso()

    newly_unlocked: List[Dict[str, Any]] = []
    newly_minted: List[Dict[str, Any]] = []

    emergent_candidates = _detect_emergent_candidates(metrics, raw)
    emergent_by_slug = {c["slug"]: c for c in emergent_candidates}

    with db.auth_session() as aconn:
        total_users = max(1, int(aconn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]))
        global_rows = [dict(r) for r in aconn.execute("SELECT * FROM global_achievements ORDER BY created_at DESC").fetchall()]
        by_slug = {r["slug"]: r for r in global_rows}
        my_unlocks = {
            r["achievement_id"]: dict(r)
            for r in aconn.execute(
                "SELECT * FROM global_achievement_unlocks WHERE user_id = ?", (uid,)
            ).fetchall()
        }

        def _record_unlock(ach_row: Dict[str, Any], is_brand_new: bool = False) -> None:
            aid = ach_row["id"]
            if aid in my_unlocks:
                return
            next_rank = int(ach_row.get("unlock_count") or 0) + 1
            aconn.execute(
                """
                INSERT OR IGNORE INTO global_achievement_unlocks (achievement_id, user_id, user_display_name, unlocked_at, unlock_rank)
                VALUES (?, ?, ?, ?, ?)
                """,
                (aid, uid, display_name, now, next_rank),
            )
            # If this is the very first discoverer on a core achievement, inscribe their name!
            if not ach_row.get("discovered_by_user_id"):
                aconn.execute(
                    """
                    UPDATE global_achievements
                    SET discovered_by_user_id = ?, discovered_by_name = ?, discovered_at = ?, unlock_count = ?
                    WHERE id = ?
                    """,
                    (uid, display_name, now, next_rank, aid),
                )
                ach_row["discovered_by_user_id"] = uid
                ach_row["discovered_by_name"] = display_name
                ach_row["discovered_at"] = now
            else:
                aconn.execute(
                    "UPDATE global_achievements SET unlock_count = ? WHERE id = ?",
                    (next_rank, aid),
                )
            ach_row["unlock_count"] = next_rank
            my_unlocks[aid] = {
                "achievement_id": aid,
                "user_id": uid,
                "user_display_name": display_name,
                "unlocked_at": now,
                "unlock_rank": next_rank,
            }
            ev = {
                "id": aid,
                "title": ach_row["title"],
                "domain": ach_row["domain"],
                "rarity": ach_row["rarity"],
                "xp_reward": ach_row["xp_reward"],
                "unlock_rank": next_rank,
                "is_discoverer": ach_row["discovered_by_user_id"] == uid,
            }
            newly_unlocked.append(ev)
            if is_brand_new:
                newly_minted.append(ev)

        # 1. Evaluate all core achievements
        for row in global_rows:
            if row["kind"] == "core":
                ok, _, _ = _evaluate_core_progress(row["slug"], metrics)
                if ok:
                    _record_unlock(row, is_brand_new=False)

        # 2. Mint or unlock emergent candidates!
        for slug, cand in emergent_by_slug.items():
            if slug in by_slug:
                _record_unlock(by_slug[slug], is_brand_new=False)
            else:
                aid = new_id("gach")
                new_row = {
                    "id": aid,
                    "slug": slug,
                    "title": cand["title"],
                    "domain": cand["domain"],
                    "rarity": cand["rarity"],
                    "kind": "emergent",
                    "description": cand["description"],
                    "real_world_meaning": cand["real_world_meaning"],
                    "clue_text": cand["clue_text"],
                    "rule_json": json.dumps(cand["rule"], ensure_ascii=False),
                    "xp_reward": cand["xp_reward"],
                    "discovered_by_user_id": uid,
                    "discovered_by_name": display_name,
                    "discovered_at": now,
                    "unlock_count": 0,
                    "created_at": now,
                }
                aconn.execute(
                    """
                    INSERT INTO global_achievements (
                        id, slug, title, domain, rarity, kind, description, real_world_meaning,
                        clue_text, rule_json, xp_reward, discovered_by_user_id, discovered_by_name,
                        discovered_at, unlock_count, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'emergent', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (
                        aid,
                        slug,
                        cand["title"],
                        cand["domain"],
                        cand["rarity"],
                        cand["description"],
                        cand["real_world_meaning"],
                        cand["clue_text"],
                        new_row["rule_json"],
                        cand["xp_reward"],
                        uid,
                        display_name,
                        now,
                        now,
                    ),
                )
                global_rows.insert(0, new_row)
                by_slug[slug] = new_row
                _record_unlock(new_row, is_brand_new=True)

    # Mirror newly unlocked rows into per-user DB for local archival/export
    if newly_unlocked:
        with db.session() as uconn:
            for ev in newly_unlocked:
                uconn.execute(
                    """
                    INSERT OR IGNORE INTO user_achievements (achievement_id, unlocked_at, unlock_rank, snapshot_json)
                    VALUES (?, ?, ?, ?)
                    """,
                    (ev["id"], now, ev["unlock_rank"], json.dumps(ev, ensure_ascii=False)),
                )

    # Build rich compendium list for frontend
    my_tags = set(metrics["tag_set"])
    compendium: List[Dict[str, Any]] = []
    unlocked_ach_xp = 0
    discovered_by_me_count = 0

    for row in global_rows:
        aid = row["id"]
        my_u = my_unlocks.get(aid)
        unlocked = my_u is not None
        is_discoverer = row.get("discovered_by_user_id") == uid
        if unlocked:
            unlocked_ach_xp += int(row.get("xp_reward") or 20)
        if is_discoverer:
            discovered_by_me_count += 1

        if row["kind"] == "core":
            _, cur, target = _evaluate_core_progress(row["slug"], metrics)
        else:
            cur = 1 if unlocked else 0
            target = 1

        is_relevant = (
            row["kind"] == "core"
            or unlocked
            or is_discoverer
            or (row["domain"] in my_tags)
            or row["domain"] in ("通用执行", "深度专注", "秩序节律", "核心攻坚", "目标达成", "复盘闭环")
        )
        # Hide spoiler title for emergent/custom achievements discovered by OTHERS that current user hasn't unlocked yet
        is_mystery = (row["kind"] in ("emergent", "custom")) and (not unlocked) and (not is_discoverer)
        unlock_cnt = int(row.get("unlock_count") or 0)
        unlock_rate = min(100, round((unlock_cnt / total_users) * 100)) if unlock_cnt > 0 else 0

        # Extract numeric difficulty threshold for easy-to-hard ordering
        try:
            rule_obj = json.loads(row.get("rule_json") or "{}")
        except Exception:
            rule_obj = {}
        raw_rule_target = rule_obj.get("target") if isinstance(rule_obj, dict) else None
        try:
            diff_target = float(raw_rule_target) if raw_rule_target is not None else float(target or 1)
        except (TypeError, ValueError):
            diff_target = float(target or 1)

        compendium.append(
            {
                "id": aid,
                "slug": row["slug"],
                "title": "？？？ · 隐藏探索成就" if is_mystery else row["title"],
                "revealed_title": row["title"] if not is_mystery else "",
                "domain": row["domain"],
                "rarity": row["rarity"],
                "kind": row["kind"],
                "description": row["clue_text"] if is_mystery else row["description"],
                "desc": row["clue_text"] if is_mystery else row["description"],
                "real_world_meaning": "" if is_mystery else (row.get("real_world_meaning") or ""),
                "clue_text": row.get("clue_text") or "",
                "xp": int(row.get("xp_reward") or 20),
                "xp_reward": int(row.get("xp_reward") or 20),
                "unlocked": unlocked,
                "is_mystery": is_mystery,
                "is_relevant": is_relevant,
                "is_discoverer": is_discoverer,
                "current": cur,
                "target": target,
                "_diff_target": diff_target,
                "unlocked_at": my_u["unlocked_at"] if my_u else "",
                "my_rank": my_u["unlock_rank"] if my_u else 0,
                "discovered_by_name": row.get("discovered_by_name") or "",
                "discovered_at": row.get("discovered_at") or "",
                "unlock_count": unlock_cnt,
                "unlock_rate_pct": unlock_rate,
                "total_users": total_users,
            }
        )

    # Sort strictly from easiest to hardest: common -> rare -> epic -> legendary,
    # then lower XP reward -> smaller quantitative threshold -> higher global unlock count
    rarity_ord = {"common": 0, "rare": 1, "epic": 2, "legendary": 3}
    compendium.sort(
        key=lambda a: (
            rarity_ord.get(a["rarity"], 9),
            int(a["xp"]),
            float(a["_diff_target"]),
            -int(a["unlock_count"]),
            a["slug"],
        )
    )
    for item in compendium:
        item.pop("_diff_target", None)

    return {
        "compendium": compendium,
        "unlocked_ach_xp": unlocked_ach_xp,
        "unlocked_count": sum(1 for a in compendium if a["unlocked"]),
        "discovered_by_me_count": discovered_by_me_count,
        "newly_unlocked": newly_unlocked,
        "newly_minted": newly_minted,
        "total_users": total_users,
    }


def get_growth_overview() -> Dict[str, Any]:
    """Compute the complete Growth Profile snapshot (backward-compatible with legacy skill-tree keys)."""
    raw = _extract_raw_user_stats()
    metrics = _compute_branches_and_metrics(raw)
    ach_res = _sync_achievements_and_discoveries(metrics, raw)

    xp_bd = metrics["base_xp_breakdown"]
    total_xp = xp_bd["tasks_xp"] + xp_bd["challenges_xp"] + xp_bd["reviews_xp"] + ach_res["unlocked_ach_xp"]
    level, level_xp, next_level_span, level_pct = _compute_level_from_xp(total_xp)

    # Determine equipped real-world stage title
    available_titles = [b["benchmark"]["stage_title"] for b in metrics["branches"] if b.get("benchmark")]
    saved_equipped = str(db.get_setting("equipped_growth_title", "") or "").strip()
    if saved_equipped and saved_equipped in available_titles:
        equipped_title = saved_equipped
    elif available_titles:
        equipped_title = available_titles[0]
    else:
        equipped_title = "启蒙起步期"

    active_challenges = [
        {**c, "reward_xp": c.get("xp_reward", 20), "duration_minutes": int(c.get("duration_minutes") or 30)}
        for c in raw["challenges"]
        if c.get("status") == "active"
    ]
    done_challenges = [
        {**c, "reward_xp": c.get("xp_reward", 20), "duration_minutes": int(c.get("duration_minutes") or 30)}
        for c in raw["challenges"]
        if c.get("status") == "completed"
    ]

    _, display_name, is_anon = _get_current_user_identity()

    # Strip internal krs list before serializing branches
    clean_branches = [{k: v for k, v in b.items() if k != "krs"} for b in metrics["branches"]]

    return {
        "summary": {
            "level": level,
            "overall_level": level,
            "equipped_title": equipped_title,
            "available_titles": available_titles,
            "total_xp": total_xp,
            "level_xp": level_xp,
            "next_level_xp": next_level_span,
            "level_pct": level_pct,
            "xp_breakdown": {
                **xp_bd,
                "achievements_xp": ach_res["unlocked_ach_xp"],
            },
            "total_focus_hours": metrics["total_focus_hours"],
            "lit_nodes": metrics["total_lit_nodes"],
            "unlocked_nodes": metrics["total_lit_nodes"],
            "total_nodes": sum(b["total_nodes"] for b in clean_branches),
            "unlocked_achievements": ach_res["unlocked_count"],
            "total_achievements": len(ach_res["compendium"]),
            "discovered_by_me": ach_res["discovered_by_me_count"],
            "completed_challenges": len(done_challenges),
            "completed_tasks": len(metrics["done_tasks"]),
            "total_users": ach_res["total_users"],
            "achievement_anonymous": is_anon,
            "credit_name": display_name,
        },
        "xp_rules": GROWTH_XP_RULES_DOC,
        "branches": clean_branches,
        "achievements": ach_res["compendium"],
        "challenges": active_challenges,
        "completed_challenges": done_challenges,
        "contracts": raw["contracts"],
        "newly_unlocked": ach_res["newly_unlocked"],
        "newly_minted": ach_res["newly_minted"],
    }


async def refresh_domain_benchmarks(target_tag: Optional[str] = None) -> Dict[str, Any]:
    """Use configured AI model (with deterministic fallback) to calibrate real-world domain stage benchmarks."""
    from backend.services.llm_router import llm_router

    raw = _extract_raw_user_stats()
    metrics = _compute_branches_and_metrics(raw)
    now = utc_now_iso()

    targets = [
        b for b in metrics["branches"]
        if (not target_tag or b["tag"] == target_tag)
    ]
    updated: List[Dict[str, Any]] = []

    for b in targets:
        tag = b["tag"]
        hrs = b["focus_hours"]
        t_cnt = b["completed_tasks"]
        krs = b.get("krs") or []
        kr_lines = "\n".join(
            f"- {kr['title']}：当前 {kr.get('current_value', 0)}/{kr.get('target_value', 100)} {kr.get('unit', '%')}（进度 {round(_kr_pct(kr))}%）"
            for kr in krs[:6]
        ) or "暂无细分 KR"

        fb = _fallback_domain_benchmark(tag, hrs, t_cnt, krs)
        stage_title = fb["stage_title"]
        industry_context = fb["industry_context"]
        next_milestone = fb["next_milestone"]
        model_used = ""

        sys_prompt = (
            "你是 Clotho 的现实领域能力评估顾问（参照 Dreyfus 技能习得模型与一万小时定律）。"
            "请根据用户在某个目标标签下的真实累计投入（专注小时数、完成次数、量化 KR 产出），"
            "客观、接地气地给出他在现实行业/专业领域中对应的阶段定位，既给予真诚肯定又实事求是不吹捧。\n"
            "严格输出 JSON，不要输出多余文字：\n"
            "{\n"
            '  "stage_title": "10-18字的现实领域阶段称号（例如：线稿稳态期 · 商插基础线）",\n'
            '  "industry_context": "35-65字，说明该积累在现实领域相当于什么水平/能做到什么程度",\n'
            '  "next_milestone": "25-50字，明确指出迈向下一现实阶段还需要什么具体积累"\n'
            "}"
        )
        user_prompt = (
            f"目标领域标签：{tag}\n"
            f"累计已完成日程：{t_cnt} 次\n"
            f"累计深度专注时长：{hrs} 小时\n"
            f"关联 KR 均进度：{b['avg_progress']}%\n"
            f"量化 KR 详情：\n{kr_lines}"
        )
        try:
            resp = await llm_router.chat(
                [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                scene="review",
                temperature=0.35,
                max_tokens=450,
            )
            txt = str(resp.content or "").strip()
            s_i, e_i = txt.find("{"), txt.rfind("}")
            if s_i != -1 and e_i > s_i:
                obj = json.loads(txt[s_i : e_i + 1])
                if isinstance(obj, dict) and str(obj.get("stage_title") or "").strip():
                    stage_title = str(obj["stage_title"]).strip()[:40]
                    industry_context = str(obj.get("industry_context") or industry_context).strip()[:160]
                    next_milestone = str(obj.get("next_milestone") or next_milestone).strip()[:120]
                    model_used = resp.model_used or "ai"
        except Exception:
            pass

        with db.session() as conn:
            conn.execute(
                """
                INSERT INTO user_skill_benchmarks (
                    tag_name, stage_title, industry_context, next_milestone,
                    total_hours_snapshot, completed_tasks_snapshot, model_used, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    stage_title = excluded.stage_title,
                    industry_context = excluded.industry_context,
                    next_milestone = excluded.next_milestone,
                    total_hours_snapshot = excluded.total_hours_snapshot,
                    completed_tasks_snapshot = excluded.completed_tasks_snapshot,
                    model_used = excluded.model_used,
                    updated_at = excluded.updated_at
                """,
                (tag, stage_title, industry_context, next_milestone, hrs, t_cnt, model_used, now),
            )
        updated.append(
            {
                "tag": tag,
                "stage_title": stage_title,
                "industry_context": industry_context,
                "next_milestone": next_milestone,
                "model_used": model_used,
            }
        )

    return {"updated": updated, "growth": get_growth_overview()}


# ---------- Plan-Linked Switchable Micro-Challenges ----------
CHALLENGE_TEMPLATES = [
    ("25 分钟无干扰破冰", "围绕「{tag}」{kr_hint}挑一个最小切入点，开启 25 分钟纯专注即可自动结算。", 18, 25),
    ("微产出留痕冲刺", "在「{tag}」方向{kr_hint}完成 1 份可展示的小产出（草稿、笔记或单次练习），并写 ≥10 字进展。", 22, 35),
    ("P0 核心攻坚打卡", "围绕「{tag}」{kr_hint}优先攻克 1 项最关键推进任务，为对应领域技能树蓄能。", 25, 45),
    ("15 分钟快速重启", "精力一般也没关系：花 15 分钟梳理「{tag}」{kr_hint}的下一步动作并完成第 1 小步。", 15, 15),
    ("深度 45 分钟刻意练习", "针对「{tag}」{kr_hint}做 45 分钟聚焦薄弱点的刻意练习，结束后记一句复盘。", 25, 45),
]


def generate_plan_challenges(
    plan_draft_id: str = "",
    preferred_tags: Optional[List[str]] = None,
    count: int = 3,
    replace_unclaimed: bool = False,
    exclude_titles: Optional[set] = None,
) -> List[Dict[str, Any]]:
    """
    Generate up to 3 active plan-linked micro-challenges tailored to lagging tags & KRs.
    If replace_unclaimed is True (e.g., when a brand new plan is generated), refreshes unclaimed active challenges.
    """
    raw = _extract_raw_user_stats()
    metrics = _compute_branches_and_metrics(raw)
    branches = metrics["branches"]
    now = utc_now_iso()

    # Prioritize preferred tags (from plan), then lagging branches
    by_tag = {b["tag"]: b for b in branches}
    ordered_branches: List[Dict[str, Any]] = []
    seen = set()
    for pt in (preferred_tags or []):
        t = str(pt or "").strip()
        if t in by_tag and t not in seen:
            ordered_branches.append(by_tag[t])
            seen.add(t)
    for b in sorted(branches, key=lambda x: (x["avg_progress"], x["focus_hours"])):
        if b["tag"] not in seen:
            ordered_branches.append(b)
            seen.add(b["tag"])
    if not ordered_branches:
        ordered_branches = [{"tag": "效率精进", "krs": []}]

    created: List[Dict[str, Any]] = []
    with db.session() as conn:
        if replace_unclaimed:
            conn.execute(
                "UPDATE user_challenges SET status = 'dismissed' WHERE status = 'active' AND linked_task_id = ''"
            )
        active_rows = conn.execute(
            "SELECT id, title FROM user_challenges WHERE status = 'active'"
        ).fetchall()
        existing_titles = {r["title"] for r in active_rows} | (exclude_titles or set())
        slots_left = max(0, min(count, 3 - len(active_rows)))
        if slots_left <= 0:
            return []

        for i in range(slots_left):
            branch = ordered_branches[i % len(ordered_branches)]
            tag = branch["tag"]
            krs = branch.get("krs") or []
            lagging_kr = min(krs, key=lambda k: _kr_pct(k)) if krs else None
            kr_title = str(lagging_kr["title"]).strip()[:28] if lagging_kr else ""
            kr_hint = f"（关联「{kr_title}」）" if kr_title else ""

            # Pick a template not already active
            chosen = None
            for offset in range(len(CHALLENGE_TEMPLATES)):
                tpl = CHALLENGE_TEMPLATES[(i + offset + len(existing_titles)) % len(CHALLENGE_TEMPLATES)]
                cand_title = f"{tag} · {tpl[0]}"
                if cand_title not in existing_titles:
                    chosen = (cand_title, tpl[1].format(tag=tag, kr_hint=kr_hint), tpl[2], tpl[3])
                    break
            if not chosen:
                tpl = CHALLENGE_TEMPLATES[i % len(CHALLENGE_TEMPLATES)]
                chosen = (
                    f"{tag} · {tpl[0]} #{len(existing_titles) + 1}",
                    tpl[1].format(tag=tag, kr_hint=kr_hint),
                    tpl[2],
                    tpl[3],
                )

            cid = new_id("chl")
            conn.execute(
                """
                INSERT INTO user_challenges (
                    id, tag_name, title, description, xp_reward, duration_minutes,
                    plan_draft_id, linked_task_id, source_kr_title, status, claimed_at, created_at, completed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, 'active', '', ?, '')
                """,
                (cid, tag, chosen[0], chosen[1], chosen[2], chosen[3], plan_draft_id or "", kr_title, now),
            )
            existing_titles.add(chosen[0])
            created.append(
                {
                    "id": cid,
                    "tag_name": tag,
                    "title": chosen[0],
                    "description": chosen[1],
                    "xp_reward": chosen[2],
                    "reward_xp": chosen[2],
                    "duration_minutes": chosen[3],
                    "plan_draft_id": plan_draft_id or "",
                    "source_kr_title": kr_title,
                }
            )
    return created


def list_active_micro_challenges(plan_ids: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    """Return live Growth Profile micro-challenges (all active ones + any completed ones from the given plan IDs)."""
    clean_ids = [str(x).strip() for x in (plan_ids or []) if str(x).strip()]
    with db.session() as conn:
        active_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM user_challenges WHERE status = 'active' ORDER BY created_at DESC LIMIT 3"
            ).fetchall()
        ]
        completed_rows: List[Dict[str, Any]] = []
        if clean_ids:
            placeholders = ",".join("?" for _ in clean_ids)
            completed_rows = [
                dict(r)
                for r in conn.execute(
                    f"SELECT * FROM user_challenges WHERE status = 'completed' AND plan_draft_id IN ({placeholders}) ORDER BY completed_at DESC LIMIT 3",
                    clean_ids,
                ).fetchall()
            ]
    out: List[Dict[str, Any]] = []
    seen = set()
    for r in active_rows + completed_rows:
        if r["id"] in seen:
            continue
        seen.add(r["id"])
        r["reward_xp"] = int(r.get("xp_reward") or 20)
        r["duration_minutes"] = int(r.get("duration_minutes") or 25)
        r["is_claimed"] = bool(r.get("linked_task_id"))
        out.append(r)
    return out


def rebind_plan_challenges(old_plan_id: str, new_plan_id: str) -> int:
    """Re-associate active/completed micro-challenges from an agent session to the adopted formal draft ID."""
    if not old_plan_id or not new_plan_id:
        return 0
    with db.session() as conn:
        cur = conn.execute(
            "UPDATE user_challenges SET plan_draft_id = ? WHERE plan_draft_id = ? AND status IN ('active', 'completed')",
            (new_plan_id, old_plan_id),
        )
        return int(cur.rowcount or 0)


def swap_challenge(challenge_id: str) -> Dict[str, Any]:
    """Dismiss one active challenge and immediately deal a fresh alternative."""
    with db.session() as conn:
        row = conn.execute("SELECT * FROM user_challenges WHERE id = ?", (challenge_id,)).fetchone()
        if not row:
            return {"created": [], "growth": get_growth_overview()}
        old_tag = row["tag_name"] or ""
        old_title = row["title"] or ""
        plan_id = row["plan_draft_id"] or ""
        conn.execute("UPDATE user_challenges SET status = 'dismissed' WHERE id = ?", (challenge_id,))
    created = generate_plan_challenges(
        plan_draft_id=plan_id,
        preferred_tags=[old_tag] if old_tag else None,
        count=1,
        replace_unclaimed=False,
        exclude_titles={old_title},
    )
    return {"created": created, "growth": get_growth_overview()}


def claim_challenge_to_today(challenge_id: str) -> Dict[str, Any]:
    """Claim a micro-challenge on demand -> creates a linked task on today's schedule."""
    now = utc_now_iso()
    tz_name = db.get_setting("timezone", "Asia/Shanghai")
    today_str = get_local_now(tz_name).strftime("%Y-%m-%d")

    with db.session() as conn:
        row = conn.execute("SELECT * FROM user_challenges WHERE id = ?", (challenge_id,)).fetchone()
        if not row:
            raise KeyError("挑战任务不存在。")

        # Idempotent: if already claimed and linked task still exists, return it
        if row["linked_task_id"]:
            existing_t = conn.execute(
                "SELECT * FROM tasks WHERE id = ? AND deleted_at = ''", (row["linked_task_id"],)
            ).fetchone()
            if existing_t:
                return {"ok": True, "already_claimed": True, "task": dict(existing_t), "growth": get_growth_overview()}

        # Match active goal by tag if available
        matched_goal = None
        if row["tag_name"]:
            mg = conn.execute(
                "SELECT id FROM goals WHERE tag = ? AND status = 'active' AND deleted_at = '' AND is_draft = 0 ORDER BY updated_at DESC LIMIT 1",
                (row["tag_name"],),
            ).fetchone()
            if mg:
                matched_goal = mg["id"]

        tid = new_id("tsk")
        dur = max(15, int(row["duration_minutes"] or 30))
        conn.execute(
            """
            INSERT INTO tasks (
                id, title, description, priority, plan_level, scheduled_date,
                start_time, end_time, duration_minutes, remind_before_minutes,
                remind_at, reminder_sent_at, status, is_locked, defer_reason,
                progress_note, completed_at, deleted_at,
                recurrence_rule, recurrence_series_id, recurrence_end_date,
                schedule_mode, time_slot_label, sub_items_json,
                goal_id, notion_page_id, created_at, updated_at
            )
            VALUES (?, ?, ?, 'P1', 'day', ?, '', '', ?, NULL, '', '', 'todo', 0, '', '', '', '', '', '', '', 'exact', '', '[]', ?, '', ?, ?)
            """,
            (tid, f"挑战：{row['title']}", row["description"] or "", today_str, dur, matched_goal, now, now),
        )
        conn.execute(
            "UPDATE user_challenges SET linked_task_id = ?, claimed_at = ? WHERE id = ?",
            (tid, now, challenge_id),
        )
        task_row = dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
    return {"ok": True, "already_claimed": False, "task": task_row, "growth": get_growth_overview()}


def complete_challenge_direct(challenge_id: str) -> Dict[str, Any]:
    """Manually mark a challenge completed and return updated growth overview + earned XP."""
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM user_challenges WHERE id = ?", (challenge_id,)).fetchone()
        if not row:
            raise KeyError("挑战任务不存在。")
        xp_earned = int(row["xp_reward"] or 20)
        conn.execute(
            "UPDATE user_challenges SET status = 'completed', completed_at = ? WHERE id = ?",
            (now, challenge_id),
        )
    overview = get_growth_overview()
    return {"ok": True, "xp_earned": xp_earned, "skill_tree": overview, "growth": overview}


def handle_task_completed_growth(task_id: str) -> Dict[str, Any]:
    """
    Hook invoked when a task transitions to `done` / `deferred_done`:
    - Auto-settles any active micro-challenge linked to this task!
    - Re-evaluates achievements & emergent discoveries so the caller gets real-time celebration events.
    """
    now = utc_now_iso()
    auto_settled: List[Dict[str, Any]] = []
    with db.session() as conn:
        linked = conn.execute(
            "SELECT * FROM user_challenges WHERE linked_task_id = ? AND status = 'active'",
            (task_id,),
        ).fetchall()
        for ch in linked:
            conn.execute(
                "UPDATE user_challenges SET status = 'completed', completed_at = ? WHERE id = ?",
                (now, ch["id"]),
            )
            auto_settled.append(
                {
                    "id": ch["id"],
                    "title": ch["title"],
                    "xp_reward": int(ch["xp_reward"] or 20),
                }
            )
    overview = get_growth_overview()
    return {
        "auto_settled_challenges": auto_settled,
        "newly_unlocked_achievements": overview.get("newly_unlocked") or [],
        "newly_minted_achievements": overview.get("newly_minted") or [],
    }


# ---------- User-Defined Legend Contracts (Autonomy) ----------
def create_custom_contract(
    title: str,
    tag_name: str = "",
    description: str = "",
    target_metric: str = "",
    linked_goal_id: str = "",
    is_public: bool = True,
) -> Dict[str, Any]:
    clean_title = str(title or "").strip()[:80]
    if not clean_title:
        raise ValueError("请输入传奇契约名称。")
    now = utc_now_iso()
    with db.session() as conn:
        active_cnt = int(
            conn.execute("SELECT COUNT(*) AS c FROM user_custom_milestones WHERE status = 'active'").fetchone()["c"]
        )
        if active_cnt >= 3:
            raise ValueError("最多同时立下 3 个进行中的个人传奇契约，请先达成或移除现有契约。")
        cid = new_id("ctr")
        conn.execute(
            """
            INSERT INTO user_custom_milestones (
                id, tag_name, title, description, target_metric, linked_goal_id, is_public, status, completed_at, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', '', ?)
            """,
            (
                cid,
                str(tag_name or "").strip()[:30],
                clean_title,
                str(description or "").strip()[:240],
                str(target_metric or "").strip()[:80],
                str(linked_goal_id or "").strip(),
                1 if is_public else 0,
                now,
            ),
        )
        rec = dict(conn.execute("SELECT * FROM user_custom_milestones WHERE id = ?", (cid,)).fetchone())
    return {"contract": rec, "growth": get_growth_overview()}


def complete_custom_contract(contract_id: str) -> Dict[str, Any]:
    now = utc_now_iso()
    with db.session() as conn:
        row = conn.execute("SELECT * FROM user_custom_milestones WHERE id = ?", (contract_id,)).fetchone()
        if not row:
            raise KeyError("传奇契约不存在。")
        rec = dict(row)
        conn.execute(
            "UPDATE user_custom_milestones SET status = 'completed', completed_at = ? WHERE id = ?",
            (now, contract_id),
        )

    minted = None
    if rec.get("is_public"):
        uid, display_name, _ = _get_current_user_identity()
        slug = _slug_hash("custom", rec["tag_name"] or "综合", rec["title"])
        domain = rec["tag_name"] or "自主契约"
        with db.auth_session() as aconn:
            existing = aconn.execute("SELECT * FROM global_achievements WHERE slug = ?", (slug,)).fetchone()
            if not existing:
                aid = new_id("gach")
                aconn.execute(
                    """
                    INSERT INTO global_achievements (
                        id, slug, title, domain, rarity, kind, description, real_world_meaning,
                        clue_text, rule_json, xp_reward, discovered_by_user_id, discovered_by_name,
                        discovered_at, unlock_count, created_at
                    )
                    VALUES (?, ?, ?, ?, 'epic', 'custom', ?, ?, ?, ?, 50, ?, ?, ?, 1, ?)
                    """,
                    (
                        aid,
                        slug,
                        rec["title"],
                        domain,
                        rec["description"] or f"达成自主立下的传奇契约「{rec['title']}」。",
                        rec["target_metric"] or "自主设定并兑现的长期个人里程碑。",
                        f"在「{domain}」方向完成一项用户自创传奇挑战",
                        json.dumps({"type": "custom", "contract_id": contract_id}, ensure_ascii=False),
                        uid,
                        display_name,
                        now,
                        now,
                    ),
                )
                aconn.execute(
                    """
                    INSERT OR IGNORE INTO global_achievement_unlocks (achievement_id, user_id, user_display_name, unlocked_at, unlock_rank)
                    VALUES (?, ?, ?, ?, 1)
                    """,
                    (aid, uid, display_name, now),
                )
                minted = {"id": aid, "title": rec["title"], "discovered_by_name": display_name}

    return {"ok": True, "minted": minted, "growth": get_growth_overview()}


def delete_custom_contract(contract_id: str) -> Dict[str, Any]:
    with db.session() as conn:
        conn.execute("UPDATE user_custom_milestones SET status = 'dismissed' WHERE id = ?", (contract_id,))
    return {"ok": True, "growth": get_growth_overview()}
