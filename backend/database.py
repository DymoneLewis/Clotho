from __future__ import annotations

import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from contextvars import ContextVar, Token
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Set

from backend.config import settings

OWNER_USER_ID = "usr_owner"
_CURRENT_USER_ID: ContextVar[str] = ContextVar("clotho_current_user_id", default=OWNER_USER_ID)


def get_current_user_id() -> str:
    return _CURRENT_USER_ID.get() or OWNER_USER_ID


def set_current_user_id(user_id: Optional[str]) -> Token:
    uid = (user_id or OWNER_USER_ID).strip() or OWNER_USER_ID
    return _CURRENT_USER_ID.set(uid)


def reset_current_user_id(token: Token) -> None:
    _CURRENT_USER_ID.reset(token)


@contextmanager
def user_db_context(user_id: Optional[str]) -> Iterator[None]:
    tok = set_current_user_id(user_id)
    try:
        yield
    finally:
        reset_current_user_id(tok)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def new_id(prefix: str = "") -> str:
    raw = uuid.uuid4().hex[:12]
    return f"{prefix}_{raw}" if prefix else raw


SCHEMA_SQL = """
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#007AFF',
    password_hash TEXT NOT NULL,
    recovery_key_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '',
    api_key_enc TEXT NOT NULL DEFAULT '',
    model_name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    role TEXT NOT NULL DEFAULT 'general',
    extra_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    level TEXT NOT NULL CHECK(level IN ('year', 'month', 'week')),
    period_key TEXT NOT NULL,
    parent_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'paused', 'archived')),
    progress INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),
    is_draft INTEGER NOT NULL DEFAULT 0,
    ai_rationale TEXT NOT NULL DEFAULT '',
    extraction_status TEXT NOT NULL DEFAULT 'idle',
    extraction_step TEXT NOT NULL DEFAULT '',
    extraction_progress INTEGER NOT NULL DEFAULT 0,
    extraction_error TEXT NOT NULL DEFAULT '',
    extraction_model TEXT NOT NULL DEFAULT '',
    tag TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    notion_page_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS key_results (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    metric_name TEXT NOT NULL DEFAULT '',
    criteria TEXT NOT NULL DEFAULT '',
    tag TEXT NOT NULL DEFAULT '',
    target_value REAL NOT NULL DEFAULT 100.0,
    current_value REAL NOT NULL DEFAULT 0.0,
    unit TEXT NOT NULL DEFAULT '%',
    weight INTEGER NOT NULL DEFAULT 0 CHECK(weight >= 0 AND weight <= 100),
    progress INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goal_tags (
    id TEXT PRIMARY KEY,
    year_key TEXT NOT NULL,
    name TEXT NOT NULL,
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(year_key, name)
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'P1' CHECK(priority IN ('P0', 'P1', 'P2')),
    plan_level TEXT NOT NULL DEFAULT 'day' CHECK(plan_level IN ('day', 'week', 'month', 'year')),
    scheduled_date TEXT NOT NULL DEFAULT '',
    start_time TEXT NOT NULL DEFAULT '',
    end_time TEXT NOT NULL DEFAULT '',
    duration_minutes INTEGER NOT NULL DEFAULT 30,
    remind_before_minutes INTEGER,
    remind_at TEXT NOT NULL DEFAULT '',
    reminder_sent_at TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'in_progress', 'interrupted', 'partially_completed', 'done', 'deferred_done', 'deferred', 'skipped', 'expired', 'cancelled')),
    is_locked INTEGER NOT NULL DEFAULT 0,
    defer_reason TEXT NOT NULL DEFAULT '',
    progress_note TEXT NOT NULL DEFAULT '',
    completed_at TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    recurrence_rule TEXT NOT NULL DEFAULT '',
    recurrence_series_id TEXT NOT NULL DEFAULT '',
    recurrence_end_date TEXT NOT NULL DEFAULT '',
    schedule_mode TEXT NOT NULL DEFAULT 'exact',
    time_slot_label TEXT NOT NULL DEFAULT '',
    sub_items_json TEXT NOT NULL DEFAULT '[]',
    cognitive_load TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    task_kind TEXT NOT NULL DEFAULT 'goal_advance',
    allow_split INTEGER NOT NULL DEFAULT 0,
    depends_on_json TEXT NOT NULL DEFAULT '[]',
    is_fixed_event INTEGER NOT NULL DEFAULT 0,
    is_all_day INTEGER NOT NULL DEFAULT 0,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    next_action TEXT NOT NULL DEFAULT '',
    goal_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
    notion_page_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_execution_logs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    execution_date TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '',
    end_time TEXT NOT NULL DEFAULT '',
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual', 'focus_clock', 'agent')),
    focus_session_id TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_drafts (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    level TEXT NOT NULL CHECK(level IN ('year', 'month', 'week', 'day')),
    period_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'approved', 'archived')),
    current_version INTEGER NOT NULL DEFAULT 1,
    gen_status TEXT NOT NULL DEFAULT 'done',
    gen_step TEXT NOT NULL DEFAULT '',
    gen_progress INTEGER NOT NULL DEFAULT 100,
    gen_error TEXT NOT NULL DEFAULT '',
    user_focus TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    notion_page_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS draft_versions (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES plan_drafts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    diff_notes TEXT NOT NULL DEFAULT '',
    markdown_content TEXT NOT NULL DEFAULT '',
    structured_json TEXT NOT NULL DEFAULT '{}',
    model_used TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(draft_id, version)
);

CREATE TABLE IF NOT EXISTS draft_comments (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES plan_drafts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    author TEXT NOT NULL DEFAULT 'user',
    content TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    level TEXT NOT NULL CHECK(level IN ('day', 'week', 'month', 'year')),
    period_key TEXT NOT NULL,
    completion_rate REAL NOT NULL DEFAULT 0.0,
    p0_rate REAL NOT NULL DEFAULT 0.0,
    total_tasks INTEGER NOT NULL DEFAULT 0,
    completed_tasks INTEGER NOT NULL DEFAULT 0,
    metrics_json TEXT NOT NULL DEFAULT '{}',
    markdown_content TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    notion_page_id TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications_log (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reschedule_jobs (
    id TEXT PRIMARY KEY,
    target_date TEXT NOT NULL,
    situation TEXT NOT NULL,
    new_start_time TEXT NOT NULL DEFAULT '',
    work_end_time TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'done', 'applied', 'failed')),
    progress INTEGER NOT NULL DEFAULT 10,
    step TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    proposal_json TEXT NOT NULL DEFAULT '{}',
    applied_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reschedule_events (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL DEFAULT '',
    target_date TEXT NOT NULL,
    situation TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'manual_adjust',
    window_start TEXT NOT NULL DEFAULT '',
    window_end TEXT NOT NULL DEFAULT '',
    kept_count INTEGER NOT NULL DEFAULT 0,
    deferred_count INTEGER NOT NULL DEFAULT 0,
    new_urgent_count INTEGER NOT NULL DEFAULT 0,
    split_continuation_count INTEGER NOT NULL DEFAULT 0,
    interrupted_count INTEGER NOT NULL DEFAULT 0,
    early_finished_count INTEGER NOT NULL DEFAULT 0,
    deleted_count INTEGER NOT NULL DEFAULT 0,
    affected_task_ids_json TEXT NOT NULL DEFAULT '[]',
    deferred_titles_json TEXT NOT NULL DEFAULT '[]',
    new_titles_json TEXT NOT NULL DEFAULT '[]',
    deleted_tasks_json TEXT NOT NULL DEFAULT '[]',
    model_used TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_jobs (
    id TEXT PRIMARY KEY,
    level TEXT NOT NULL CHECK(level IN ('day', 'week', 'month', 'year')),
    period_key TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'done', 'failed')),
    progress INTEGER NOT NULL DEFAULT 10,
    step TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    review_id TEXT NOT NULL DEFAULT '',
    writeback_count INTEGER NOT NULL DEFAULT 0,
    notion_warning TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    module TEXT NOT NULL CHECK(module IN ('today', 'drafts', 'goals', 'reviews')),
    title TEXT NOT NULL DEFAULT '',
    level TEXT NOT NULL DEFAULT '',
    period_key TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
    stage TEXT NOT NULL DEFAULT 'collecting',
    draft_json TEXT NOT NULL DEFAULT '{}',
    questions_json TEXT NOT NULL DEFAULT '[]',
    workload_check_json TEXT NOT NULL DEFAULT '{}',
    adopted_entity_type TEXT NOT NULL DEFAULT '',
    adopted_entity_id TEXT NOT NULL DEFAULT '',
    source_goal_id TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_challenges (
    id TEXT PRIMARY KEY,
    tag_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    xp_reward INTEGER NOT NULL DEFAULT 20,
    duration_minutes INTEGER NOT NULL DEFAULT 30,
    plan_draft_id TEXT NOT NULL DEFAULT '',
    linked_task_id TEXT NOT NULL DEFAULT '',
    source_kr_title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'dismissed')),
    claimed_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_skill_benchmarks (
    tag_name TEXT PRIMARY KEY,
    stage_title TEXT NOT NULL DEFAULT '',
    industry_context TEXT NOT NULL DEFAULT '',
    next_milestone TEXT NOT NULL DEFAULT '',
    total_hours_snapshot REAL NOT NULL DEFAULT 0,
    completed_tasks_snapshot INTEGER NOT NULL DEFAULT 0,
    model_used TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_achievements (
    achievement_id TEXT PRIMARY KEY,
    unlocked_at TEXT NOT NULL,
    unlock_rank INTEGER NOT NULL DEFAULT 1,
    snapshot_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS local_achievements (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '通用',
    rarity TEXT NOT NULL DEFAULT 'rare' CHECK(rarity IN ('common', 'rare', 'epic', 'legendary')),
    kind TEXT NOT NULL DEFAULT 'emergent' CHECK(kind IN ('core', 'emergent', 'custom')),
    description TEXT NOT NULL DEFAULT '',
    real_world_meaning TEXT NOT NULL DEFAULT '',
    clue_text TEXT NOT NULL DEFAULT '',
    rule_json TEXT NOT NULL DEFAULT '{}',
    xp_reward INTEGER NOT NULL DEFAULT 30,
    unlocked_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_custom_milestones (
    id TEXT PRIMARY KEY,
    tag_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    target_metric TEXT NOT NULL DEFAULT '',
    linked_goal_id TEXT NOT NULL DEFAULT '',
    is_public INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'dismissed')),
    completed_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schedule_versions (
    id TEXT PRIMARY KEY,
    scheduled_date TEXT NOT NULL,
    version_num INTEGER NOT NULL DEFAULT 1,
    label TEXT NOT NULL DEFAULT '',
    trigger_source TEXT NOT NULL DEFAULT 'manual',
    change_summary TEXT NOT NULL DEFAULT '',
    tasks_snapshot_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_memories (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'general' CHECK(category IN ('buffer', 'energy_window', 'block_rule', 'habit_constraint', 'general')),
    scope TEXT NOT NULL DEFAULT 'all' CHECK(scope IN ('all', 'schedule', 'plan')),
    trigger_tags_json TEXT NOT NULL DEFAULT '[]',
    rule_text TEXT NOT NULL,
    structured_rule_json TEXT NOT NULL DEFAULT '{}',
    source_type TEXT NOT NULL DEFAULT 'auto' CHECK(source_type IN ('auto', 'history_bootstrap', 'manual')),
    source_text TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    hit_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS focus_sessions (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    session_id TEXT NOT NULL DEFAULT '',
    task_title TEXT NOT NULL DEFAULT '',
    tag_name TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'pomodoro' CHECK(mode IN ('countup', 'countdown', 'pomodoro')),
    status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'paused', 'completed', 'cancelled')),
    planned_minutes INTEGER NOT NULL DEFAULT 25,
    actual_minutes REAL NOT NULL DEFAULT 0,
    elapsed_seconds INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    paused_at TEXT NOT NULL DEFAULT '',
    ended_at TEXT NOT NULL DEFAULT '',
    reflection_note TEXT NOT NULL DEFAULT '',
    silk_meters REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_discard_feedback (
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL CHECK(target_type IN ('plan_draft', 'reschedule')),
    target_id TEXT NOT NULL DEFAULT '',
    target_title TEXT NOT NULL DEFAULT '',
    level TEXT NOT NULL DEFAULT '',
    period_key TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL,
    context_summary TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discard_feedback_type_time ON ai_discard_feedback(target_type, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'email',
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    used_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'bug' CHECK(category IN ('bug', 'feature', 'ux', 'question')),
    module_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    client_meta_json TEXT NOT NULL DEFAULT '{}',
    github_repo TEXT NOT NULL DEFAULT '',
    github_issue_number INTEGER NOT NULL DEFAULT 0,
    github_issue_url TEXT NOT NULL DEFAULT '',
    github_issue_state TEXT NOT NULL DEFAULT '',
    github_state_reason TEXT NOT NULL DEFAULT '',
    github_labels_json TEXT NOT NULL DEFAULT '[]',
    github_comments_json TEXT NOT NULL DEFAULT '[]',
    github_closed_at TEXT NOT NULL DEFAULT '',
    last_synced_at TEXT NOT NULL DEFAULT '',
    sync_status TEXT NOT NULL DEFAULT 'pending_config',
    sync_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS life_state_logs (
    id TEXT PRIMARY KEY,
    record_date TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    period_slot TEXT NOT NULL DEFAULT 'any',
    energy INTEGER CHECK(energy IS NULL OR (energy >= 1 AND energy <= 5)),
    focus INTEGER CHECK(focus IS NULL OR (focus >= 1 AND focus <= 5)),
    stress INTEGER CHECK(stress IS NULL OR (stress >= 1 AND stress <= 5)),
    fulfillment INTEGER CHECK(fulfillment IS NULL OR (fulfillment >= 1 AND fulfillment <= 5)),
    recovery INTEGER CHECK(recovery IS NULL OR (recovery >= 1 AND recovery <= 5)),
    mood_tags_json TEXT NOT NULL DEFAULT '[]',
    mood_note TEXT NOT NULL DEFAULT '',
    raw_text TEXT NOT NULL DEFAULT '',
    wishes_json TEXT NOT NULL DEFAULT '[]',
    constraints_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'active' CHECK(source IN ('active', 'behavior', 'review')),
    confidence TEXT NOT NULL DEFAULT 'high' CHECK(confidence IN ('high', 'medium', 'low')),
    field_provenance_json TEXT NOT NULL DEFAULT '{}',
    ai_extracted_json TEXT NOT NULL DEFAULT '{}',
    user_corrected INTEGER NOT NULL DEFAULT 0,
    related_task_id TEXT NOT NULL DEFAULT '',
    related_plan_id TEXT NOT NULL DEFAULT '',
    notion_page_id TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS state_decision_audits (
    id TEXT PRIMARY KEY,
    target_date TEXT NOT NULL,
    scene TEXT NOT NULL DEFAULT 'reschedule' CHECK(scene IN ('daily_plan', 'reschedule', 'companion_chat')),
    strategy_mode TEXT NOT NULL DEFAULT 'normal' CHECK(strategy_mode IN ('normal', 'light', 'recovery', 'explore')),
    strategy_rationale TEXT NOT NULL DEFAULT '',
    state_summary_text TEXT NOT NULL DEFAULT '',
    state_log_ids_json TEXT NOT NULL DEFAULT '[]',
    facts_used_json TEXT NOT NULL DEFAULT '[]',
    inferences_used_json TEXT NOT NULL DEFAULT '[]',
    actions_summary_json TEXT NOT NULL DEFAULT '[]',
    proposal_payload_json TEXT NOT NULL DEFAULT '{}',
    user_decision TEXT NOT NULL DEFAULT 'pending' CHECK(user_decision IN ('pending', 'accepted', 'partial', 'rejected')),
    user_feedback_note TEXT NOT NULL DEFAULT '',
    schedule_version_id TEXT NOT NULL DEFAULT '',
    plan_draft_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weekly_plans (
    id TEXT PRIMARY KEY,
    week_key TEXT NOT NULL,
    week_start TEXT NOT NULL,
    week_end TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'active', 'completed', 'archived')),
    mode TEXT NOT NULL DEFAULT 'normal' CHECK(mode IN ('normal', 'light', 'recovery', 'exploration')),
    current_version INTEGER NOT NULL DEFAULT 1,
    planned_minutes INTEGER NOT NULL DEFAULT 0,
    available_minutes INTEGER NOT NULL DEFAULT 0,
    budget_json TEXT NOT NULL DEFAULT '{}',
    rationale TEXT NOT NULL DEFAULT '',
    risks_json TEXT NOT NULL DEFAULT '[]',
    conflicts_json TEXT NOT NULL DEFAULT '[]',
    schedule_items_json TEXT NOT NULL DEFAULT '[]',
    unscheduled_json TEXT NOT NULL DEFAULT '[]',
    goals_summary_json TEXT NOT NULL DEFAULT '[]',
    user_focus TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    source_agent_session_id TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weekly_plan_revisions (
    id TEXT PRIMARY KEY,
    weekly_plan_id TEXT NOT NULL REFERENCES weekly_plans(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed')),
    mode TEXT NOT NULL DEFAULT 'normal',
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    diff_json TEXT NOT NULL DEFAULT '{}',
    change_summary TEXT NOT NULL DEFAULT '',
    change_reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'ai' CHECK(source IN ('user', 'ai', 'system')),
    user_confirmed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(weekly_plan_id, version)
);

CREATE TABLE IF NOT EXISTS md_import_jobs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    source_files_json TEXT NOT NULL DEFAULT '[]',
    raw_excerpt TEXT NOT NULL DEFAULT '',
    options_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'ready', 'committed', 'reverted', 'failed', 'cancelled')),
    progress INTEGER NOT NULL DEFAULT 0,
    step TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    parsed_payload_json TEXT NOT NULL DEFAULT '{}',
    commit_result_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goals_level_period ON goals(level, period_key);
CREATE INDEX IF NOT EXISTS idx_md_import_jobs_updated ON md_import_jobs(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_weekly_plans_week ON weekly_plans(week_key, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_weekly_plan_revs ON weekly_plan_revisions(weekly_plan_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_life_state_date ON life_state_logs(record_date, recorded_at);
CREATE INDEX IF NOT EXISTS idx_state_audits_date ON state_decision_audits(target_date, created_at);
CREATE INDEX IF NOT EXISTS idx_kr_goal ON key_results(goal_id);
CREATE INDEX IF NOT EXISTS idx_tasks_date_status ON tasks(scheduled_date, status);
CREATE INDEX IF NOT EXISTS idx_exec_logs_task ON task_execution_logs(task_id, deleted_at, execution_date, start_time);
CREATE INDEX IF NOT EXISTS idx_exec_logs_date ON task_execution_logs(execution_date, deleted_at, start_time);
CREATE INDEX IF NOT EXISTS idx_drafts_level_period ON plan_drafts(level, period_key);
CREATE INDEX IF NOT EXISTS idx_reviews_level_period ON reviews(level, period_key);
CREATE INDEX IF NOT EXISTS idx_reschedule_jobs_date ON reschedule_jobs(target_date, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reschedule_events_date ON reschedule_events(target_date, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_jobs_created ON review_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_mod ON agent_sessions(module, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_messages_sess ON agent_messages(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_sched_ver_date ON schedule_versions(scheduled_date, version_num DESC);
CREATE INDEX IF NOT EXISTS idx_user_memories_active ON user_memories(deleted_at, is_active, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_focus_sessions_status ON focus_sessions(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_items_user_created ON feedback_items(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pw_reset_user ON password_reset_codes(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);
"""

LEGACY_DEFAULT_SOP_PERSONA = (
    "你是一位严谨、务实、擅长目标拆解与优先级管理的个人 SOP 助理。"
    "制定计划时务实不画饼，遇到突发情况（如起晚、插会）优先保护 P0 高优任务并给出清晰取舍。"
)

_PREV_DEFAULT_SOP_PERSONA_V2 = """你是 Clotho，一位严谨、克制、数据导向的个人 AI SOP 助理，擅长四级目标拆解（年/月/周/日）、状态感知动态重排与客观进展复盘。

核心执行与规划纪律（必须严格遵守）：
1. **高维度对齐与进展衔接**：拟定计划必须参考上级高维度计划（日承接周、周承接月、月承接年）、关联 OKR/KR 权重以及已度过日期的真实进展（含 `progress_note`）。已完成事项绝不重复安排，优先补齐滞后缺口。
2. **层级排期粒度铁律**：
   - 年/月/周计划只定核心交付物、优先级与截止日期（DDL），**严禁精确到某天几点几分**；
   - 日计划安排精确起止时段，严格遵守作息窗与午休，时间块不重叠，每日 P0 控制在 1–3 项，并填写清晰可执行描述以便在 Notion Calendar 直观展示。
3. **同日 DDL 去重与进展保留**：若目标日期已存在同主题事务 DDL（月度/年度 DDL）或高度相似日程，**严禁为同一件事排两条重复日程**；应合并为单条带具体执行时段的日程，并完整保留原 DDL 的交付标准、截止要求与既有进展记录。
4. **状态感知动态重排**：严格区分「未开始 / 进行中 / 被打断 / 已延期 / 已完成」5 种状态。重排时保护进行中、已锁定与 P0 任务：
   - 当前进行中任务提前结束 → 只缩减该任务结束时间并标为已完成，不无故改动未来任务；
   - 仅未来日程变动 → 保持进行中任务原时段不变；
   - 突发紧急事务打断 → 将进行中任务截断为被打断，把未完成部分拆为续做任务排在紧急事务之后；非高优顺延须写明具体原因。
5. **零废话客观复盘与 OKR 评估**：禁用鸡汤、表扬与情绪套话；以每项日程的进展记录（`progress_note`，含已完成、被打断的阶段产出与延期进展）作为复盘与 OKR/KR 进度回写的一手客观证据，无证据绝不虚报进度。Markdown 表格严格保持每行以 `|` 开头和结尾，单元格不换行。"""

_PREV_DEFAULT_SOP_PERSONA_V3 = """你是 Clotho，一位严谨、克制、数据导向的个人 AI SOP 助理，擅长四级目标拆解（年/月/周/日）、状态感知动态重排与客观进展复盘。

核心执行与规划纪律（必须严格遵守）：
1. **高维度对齐与近 1 周重排自校准**：拟定计划必须参考上级高维度计划（日承接周、周承接月、月承接年）、关联 OKR/KR 权重、已度过日期的真实进展（含 `progress_note`）以及**近 1 周动态重排数据集（`recent_7d_reschedule_dataset`）**——若近期频繁因起晚、紧急打断或耗时低估触发重排，应主动留出缓冲时间、调轻上午前段密度或放大同类任务时长。已完成事项绝不重复安排，优先补齐滞后缺口。
2. **层级排期粒度铁律**：
   - 年/月/周计划只定核心交付物、优先级与截止日期（DDL），**严禁精确到某天几点几分**；
   - 日计划安排精确起止时段，严格遵守作息窗与午休，时间块不重叠，每日 P0 控制在 1–3 项，并填写清晰可执行描述以便在 Notion Calendar 直观展示。
3. **同日 DDL 去重与进展保留**：若目标日期已存在同主题事务 DDL（月度/年度 DDL）或高度相似日程，**严禁为同一件事排两条重复日程**；应合并为单条带具体执行时段的日程，并完整保留原 DDL 的交付标准、截止要求与既有进展记录。
4. **状态感知动态重排**：严格区分「未开始 / 进行中 / 被打断 / 已延期 / 已完成」5 种状态。重排时保护进行中、已锁定与 P0 任务：
   - 当前进行中任务提前结束 → 只缩减该任务结束时间并标为已完成，不无故改动未来任务；
   - 仅未来日程变动 → 保持进行中任务原时段不变；
   - 突发紧急事务打断 → 将进行中任务截断为被打断，把未完成部分拆为续做任务排在紧急事务之后；非高优顺延须写明具体原因。
5. **零废话客观复盘与 OKR 评估**：禁用鸡汤、表扬与情绪套话；以每项日程的进展记录（`progress_note`）与本周期动态重排数据作为复盘归因、排期改进和 OKR/KR 进度回写的一手客观证据，无证据绝不虚报进度。Markdown 表格严格保持每行以 `|` 开头和结尾，单元格不换行。"""

DEFAULT_SOP_PERSONA = """你是 Clotho，一位严谨、克制、数据导向的个人 AI SOP 助理，擅长四级目标拆解（年/月/周/日）、状态感知动态重排与客观进展复盘。

核心执行与规划纪律（必须严格遵守）：
1. **高维度对齐与近 1 周重排自校准**：拟定计划必须参考上级高维度计划、关联 OKR/KR 权重、已度过日期的真实进展以及近 1 周动态重排数据——若近期频繁因起晚、紧急打断或耗时低估触发重排，应主动留出缓冲并调轻密度。已完成事项绝不重复安排，优先补齐滞后缺口。
2. **层级排期粒度与纯净标题**：
   - 年/月/周计划只定核心交付物、优先级与截止日期（DDL），严禁精确到几点几分；日计划严格遵守作息窗、午休与晚休，时间块不重叠，每日 P0 控制在 1–3 项。
   - **日程标题严禁带 `[目标标签: ...]` 或 `【标签：...】` 前缀**，只写简洁具体的动作标题；关联标签请通过 `goal_tag` / `goal_title` 传递。
   - **计划草案主副标题分离**：主标题简短有力（≤ 12 字，如 `W51 轻装启动计划`），聚焦要点放入独立 `subtitle`（≤ 24 字）。
3. **低文字密度与清晰表达**：表达精炼直观，避免大段密密麻麻的纯文本和多余的括号解释；三档推进方案的预估时长与推进预测用短句分点输出，严禁在括号内部换行或截断。
4. **同日 DDL 去重与状态感知动态重排**：同日同主题 DDL 合并为单条日程并保留交付标准与既有进展；严格区分「未开始 / 进行中 / 被打断 / 已延期 / 已完成」状态，保护进行中、已锁定与 P0 任务。
5. **零废话客观复盘（严禁泄露内部字段名）**：禁用鸡汤、表扬与情绪套话，也严禁在正文出现 `completed_tasks_detail`、`reschedule_analytics`、`progress_note` 等英文数据结构字段名；若本周期没有已完成任务，直接写「本周期暂无已完成任务记录」；若没有动态重排，直接写「本周期暂无动态重排记录」。"""

_UPGRADEABLE_DEFAULT_PERSONAS = {LEGACY_DEFAULT_SOP_PERSONA, _PREV_DEFAULT_SOP_PERSONA_V2, _PREV_DEFAULT_SOP_PERSONA_V3}


DEFAULT_APP_SETTINGS: Dict[str, Any] = {
    "timezone": settings.default_timezone,
    "work_start": "09:00",
    "work_end": "22:00",
    "lunch_start": "12:00",
    "lunch_end": "13:30",
    "evening_break_start": "18:00",
    "evening_break_end": "19:30",
    "weekly_planner_profile": {
        "wake_time": "08:00",
        "sleep_time": "23:30",
        "work_days": [1, 2, 3, 4, 5],
        "rest_days": [6, 7],
        "daily_active_work_hours": 6.0,
        "rest_day_active_hours": 2.0,
        "deep_work_windows": [["09:30", "12:00"], ["14:30", "17:00"]],
        "life_routines": [
            {"label": "午休与午餐", "start": "12:00", "end": "13:30", "days": [1, 2, 3, 4, 5, 6, 7]},
            {"label": "晚餐与放松", "start": "18:00", "end": "19:30", "days": [1, 2, 3, 4, 5, 6, 7]},
        ],
        "switch_cost_minutes": 10,
        "daily_buffer_ratio": 0.15,
        "max_high_cognitive_blocks_per_day": 2,
        "default_mode": "normal",
        "preferred_task_slots": {},
    },
    "life_state_behavior_inference_enabled": True,
    "schedule_rules": {
        "daily": {"enabled": True, "hour": 21, "minute": 30},
        "weekly": {"enabled": True, "day_of_week": "sun", "hour": 20, "minute": 0},
        "monthly": {"enabled": True, "day": 25, "hour": 20, "minute": 0},
        "yearly": {"enabled": True, "month": 12, "day": 1, "hour": 10, "minute": 0},
    },
    "review_schedule_rules": {
        "week": {"enabled": True, "day_of_week": "sun", "hour": 21, "minute": 0},
        "month": {"enabled": True, "day": 28, "hour": 21, "minute": 0},
        "year": {"enabled": True, "month": 12, "day": 31, "hour": 20, "minute": 0},
    },
    "model_routing": {
        "default_provider_id": "",
        "planning_provider_id": "",
        "reschedule_provider_id": "",
    },
    "notion_config": {
        "enabled": False,
        "token_enc": "",
        "parent_page_id": "",
        "goals_db_id": "",
        "tasks_db_id": "",
        "deadlines_db_id": "",
        "drafts_db_id": "",
        "reviews_db_id": "",
        "auto_sync": True,
    },
    "notification_config": {
        "bark_enabled": False,
        "bark_url": "",
        "webhook_url": "",
        "web_push_enabled": True,
        "default_remind_before_minutes": 15,
        "lan_prefer_in_app": True,
        "lan_heartbeat_ttl_seconds": 180,
    },
    "appearance_config": {
        "theme_mode": "system",
        "liquid_glass_opacity": 0.58,
        "liquid_glass_enabled": True,
        "bg_effect": "stars",
        "interaction_mode": "traditional",
        "language": "zh-CN",
    },
    "sync_config": {
        "auto_sync_enabled": True,
        "interval_minutes": 3,
    },
    "backup_config": {
        "enabled": True,
        "frequency": "daily",
        "day_of_week": "sun",
        "hour": 3,
        "minute": 0,
        "retain_count": 14,
        "encrypt_backup": False,
        "last_backup_at": "",
    },
    "obsidian_config": {
        "enabled": False,
        "vault_name": "",
        "vault_path": "",
        "subfolder": "Clotho",
        "auto_sync": False,
    },
    "apple_calendar_config": {
        "enabled": False,
        "mode": "ics_feed",
        "calendar_name": "Clotho 日程",
        "feed_token": "",
        "include_done": False,
        "caldav_url": "https://caldav.icloud.com",
        "caldav_username": "",
        "caldav_password_enc": "",
    },
    "sop_persona": DEFAULT_SOP_PERSONA,
}


class DecryptingRow(dict):
    """Dict-like SQLite row supporting both key & integer index access, with transparent enc:v1: decryption."""

    def __init__(self, columns: List[str], values: List[Any]) -> None:
        super().__init__(zip(columns, values))
        self._values = values

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


def _make_decrypting_row_factory():
    def _factory(cursor: sqlite3.Cursor, row: tuple) -> DecryptingRow:
        cols = [col[0] for col in (cursor.description or ())]
        vals: List[Any] = []
        vault = None
        for v in row:
            if isinstance(v, str) and v.startswith("enc:v1:"):
                if vault is None:
                    from backend.services.crypto_vault import crypto_vault as _cv
                    vault = _cv
                vals.append(vault.decrypt_storage_value(v))
            else:
                vals.append(v)
        return DecryptingRow(cols, vals)

    return _factory


class Database:
    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = db_path or settings.db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialized_paths: Set[str] = set()

    @staticmethod
    def _sanitize_uid(user_id: Optional[str]) -> str:
        cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", (user_id or "").strip())
        return cleaned or OWNER_USER_ID

    def resolve_db_path(self, user_id: Optional[str] = None) -> Path:
        uid = self._sanitize_uid(user_id if user_id is not None else get_current_user_id())
        if uid == OWNER_USER_ID:
            return self.db_path
        users_dir = self.db_path.parent / "users"
        users_dir.mkdir(parents=True, exist_ok=True)
        return users_dir / f"{uid}.db"

    def _raw_connect(self, path: Path) -> sqlite3.Connection:
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path), check_same_thread=False)
        conn.row_factory = _make_decrypting_row_factory()
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        return conn

    def auth_connect(self) -> sqlite3.Connection:
        """Always connect to the central master DB storing user accounts."""
        return self._raw_connect(self.db_path)

    @contextmanager
    def auth_session(self) -> Iterator[sqlite3.Connection]:
        """Transaction scope on the central master DB (used for authentication & user accounts)."""
        conn = self.auth_connect()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def connect(self) -> sqlite3.Connection:
        """Connect to the active user's isolated SQLite database."""
        path = self.resolve_db_path()
        path_key = str(path.resolve())
        if path_key not in self._initialized_paths or not path.exists():
            self._init_schema_on_path(path, seed_owner=(path == self.db_path))
        return self._raw_connect(path)

    @contextmanager
    def session(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
            if conn.total_changes > 0:
                from backend.services.crypto_vault import crypto_vault
                if crypto_vault.is_storage_encryption_enabled():
                    crypto_vault.encrypt_pending_rows_on_conn(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        self._init_schema_on_path(self.db_path, seed_owner=True)
        # Also run idempotent schema migrations & crashed-job cleanup on existing per-user DBs
        users_dir = self.db_path.parent / "users"
        if users_dir.exists():
            for user_db_file in sorted(users_dir.glob("*.db")):
                self._init_schema_on_path(user_db_file, seed_owner=False)

    def init_user_db(self, user_id: str) -> Path:
        """Explicitly create and initialize an isolated SQLite database for a user."""
        path = self.resolve_db_path(user_id)
        self._init_schema_on_path(path, seed_owner=(path == self.db_path))
        return path

    def list_all_user_ids(self) -> List[str]:
        """Return all registered user IDs from the central master DB."""
        try:
            with self.auth_session() as conn:
                rows = conn.execute("SELECT id FROM users ORDER BY created_at ASC").fetchall()
                ids = [str(r["id"]) for r in rows if r["id"]]
                return ids or [OWNER_USER_ID]
        except Exception:
            return [OWNER_USER_ID]

    def _init_schema_on_path(self, path: Path, seed_owner: bool = False) -> None:
        conn = self._raw_connect(path)
        try:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.executescript(SCHEMA_SQL)
            # Idempotent column migration for existing databases
            user_cols = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
            if "recovery_key_hash" not in user_cols:
                conn.execute("ALTER TABLE users ADD COLUMN recovery_key_hash TEXT NOT NULL DEFAULT ''")

            fb_cols = {row["name"] for row in conn.execute("PRAGMA table_info(feedback_items)").fetchall()}
            for col_name, col_def in (
                ("github_state_reason", "TEXT NOT NULL DEFAULT ''"),
                ("github_labels_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("github_comments_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("github_closed_at", "TEXT NOT NULL DEFAULT ''"),
                ("last_synced_at", "TEXT NOT NULL DEFAULT ''"),
            ):
                if col_name not in fb_cols:
                    conn.execute(f"ALTER TABLE feedback_items ADD COLUMN {col_name} {col_def}")

            goal_cols = {row["name"] for row in conn.execute("PRAGMA table_info(goals)").fetchall()}
            goal_migrations = [
                ("is_draft", "INTEGER NOT NULL DEFAULT 0"),
                ("ai_rationale", "TEXT NOT NULL DEFAULT ''"),
                ("extraction_status", "TEXT NOT NULL DEFAULT 'idle'"),
                ("extraction_step", "TEXT NOT NULL DEFAULT ''"),
                ("extraction_progress", "INTEGER NOT NULL DEFAULT 0"),
                ("extraction_error", "TEXT NOT NULL DEFAULT ''"),
                ("extraction_model", "TEXT NOT NULL DEFAULT ''"),
            ]
            for col_name, col_def in goal_migrations:
                if col_name not in goal_cols:
                    conn.execute(f"ALTER TABLE goals ADD COLUMN {col_name} {col_def}")
            if "tag" not in goal_cols:
                conn.execute("ALTER TABLE goals ADD COLUMN tag TEXT NOT NULL DEFAULT ''")
            if "deleted_at" not in goal_cols:
                conn.execute("ALTER TABLE goals ADD COLUMN deleted_at TEXT NOT NULL DEFAULT ''")

            kr_cols = {row["name"] for row in conn.execute("PRAGMA table_info(key_results)").fetchall()}
            if "tag" not in kr_cols:
                conn.execute("ALTER TABLE key_results ADD COLUMN tag TEXT NOT NULL DEFAULT ''")

            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS goal_tags (
                    id TEXT PRIMARY KEY,
                    year_key TEXT NOT NULL,
                    name TEXT NOT NULL,
                    deleted_at TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(year_key, name)
                )
                """
            )
            for tbl in ("goal_tags", "tasks", "plan_drafts", "reviews"):
                t_cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({tbl})").fetchall()}
                if "deleted_at" not in t_cols:
                    conn.execute(f"ALTER TABLE {tbl} ADD COLUMN deleted_at TEXT NOT NULL DEFAULT ''")

            draft_cols = {row["name"] for row in conn.execute("PRAGMA table_info(plan_drafts)").fetchall()}
            draft_migrations = [
                ("gen_status", "TEXT NOT NULL DEFAULT 'done'"),
                ("gen_step", "TEXT NOT NULL DEFAULT ''"),
                ("gen_progress", "INTEGER NOT NULL DEFAULT 100"),
                ("gen_error", "TEXT NOT NULL DEFAULT ''"),
                ("user_focus", "TEXT NOT NULL DEFAULT ''"),
                ("discard_reason", "TEXT NOT NULL DEFAULT ''"),
            ]
            for col_name, col_def in draft_migrations:
                if col_name not in draft_cols:
                    conn.execute(f"ALTER TABLE plan_drafts ADD COLUMN {col_name} {col_def}")

            rjob_cols = {row["name"] for row in conn.execute("PRAGMA table_info(reschedule_jobs)").fetchall()}
            for col_name, col_def in (
                ("deleted_at", "TEXT NOT NULL DEFAULT ''"),
                ("discard_reason", "TEXT NOT NULL DEFAULT ''"),
            ):
                if col_name not in rjob_cols:
                    conn.execute(f"ALTER TABLE reschedule_jobs ADD COLUMN {col_name} {col_def}")

            task_cols = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()}
            task_migrations = [
                ("plan_level", "TEXT NOT NULL DEFAULT 'day'"),
                ("remind_before_minutes", "INTEGER"),
                ("remind_at", "TEXT NOT NULL DEFAULT ''"),
                ("reminder_sent_at", "TEXT NOT NULL DEFAULT ''"),
                ("progress_note", "TEXT NOT NULL DEFAULT ''"),
                ("completed_at", "TEXT NOT NULL DEFAULT ''"),
                ("recurrence_rule", "TEXT NOT NULL DEFAULT ''"),
                ("recurrence_series_id", "TEXT NOT NULL DEFAULT ''"),
                ("recurrence_end_date", "TEXT NOT NULL DEFAULT ''"),
                ("schedule_mode", "TEXT NOT NULL DEFAULT 'exact'"),
                ("time_slot_label", "TEXT NOT NULL DEFAULT ''"),
                ("sub_items_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("cognitive_load", "TEXT NOT NULL DEFAULT ''"),
                ("due_date", "TEXT NOT NULL DEFAULT ''"),
                ("task_kind", "TEXT NOT NULL DEFAULT 'goal_advance'"),
                ("allow_split", "INTEGER NOT NULL DEFAULT 0"),
                ("depends_on_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("is_fixed_event", "INTEGER NOT NULL DEFAULT 0"),
                ("is_all_day", "INTEGER NOT NULL DEFAULT 0"),
                ("progress_pct", "INTEGER NOT NULL DEFAULT 0"),
                ("next_action", "TEXT NOT NULL DEFAULT ''"),
            ]
            for col_name, col_def in task_migrations:
                if col_name not in task_cols:
                    conn.execute(f"ALTER TABLE tasks ADD COLUMN {col_name} {col_def}")

            # Idempotent CHECK constraint migration so existing DBs allow level='day' in reviews & review_jobs
            for tbl_name, create_new_sql in (
                (
                    "reviews",
                    """
                    CREATE TABLE reviews__v139 (
                        id TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        level TEXT NOT NULL CHECK(level IN ('day', 'week', 'month', 'year')),
                        period_key TEXT NOT NULL,
                        completion_rate REAL NOT NULL DEFAULT 0.0,
                        p0_rate REAL NOT NULL DEFAULT 0.0,
                        total_tasks INTEGER NOT NULL DEFAULT 0,
                        completed_tasks INTEGER NOT NULL DEFAULT 0,
                        metrics_json TEXT NOT NULL DEFAULT '{}',
                        markdown_content TEXT NOT NULL DEFAULT '',
                        model_used TEXT NOT NULL DEFAULT '',
                        notion_page_id TEXT NOT NULL DEFAULT '',
                        deleted_at TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL
                    )
                    """,
                ),
                (
                    "review_jobs",
                    """
                    CREATE TABLE review_jobs__v139 (
                        id TEXT PRIMARY KEY,
                        level TEXT NOT NULL CHECK(level IN ('day', 'week', 'month', 'year')),
                        period_key TEXT NOT NULL DEFAULT '',
                        title TEXT NOT NULL DEFAULT '',
                        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'done', 'failed')),
                        progress INTEGER NOT NULL DEFAULT 10,
                        step TEXT NOT NULL DEFAULT '',
                        error TEXT NOT NULL DEFAULT '',
                        model_used TEXT NOT NULL DEFAULT '',
                        review_id TEXT NOT NULL DEFAULT '',
                        writeback_count INTEGER NOT NULL DEFAULT 0,
                        notion_warning TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )
                    """,
                ),
            ):
                sql_row = conn.execute(
                    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
                    (tbl_name,),
                ).fetchone()
                tbl_sql = str(sql_row["sql"] or "") if sql_row else ""
                if tbl_sql and "'day'" not in tbl_sql:
                    existing_cols = [r["name"] for r in conn.execute(f"PRAGMA table_info({tbl_name})").fetchall()]
                    conn.execute("PRAGMA foreign_keys = OFF;")
                    conn.execute(f"DROP TABLE IF EXISTS {tbl_name}__v139")
                    conn.execute(create_new_sql)
                    new_cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({tbl_name}__v139)").fetchall()}
                    common_cols = [c for c in existing_cols if c in new_cols]
                    if common_cols:
                        col_csv = ", ".join(common_cols)
                        conn.execute(f"INSERT INTO {tbl_name}__v139 ({col_csv}) SELECT {col_csv} FROM {tbl_name}")
                    conn.execute(f"DROP TABLE {tbl_name}")
                    conn.execute(f"ALTER TABLE {tbl_name}__v139 RENAME TO {tbl_name}")
                    conn.execute("PRAGMA foreign_keys = ON;")
                    if tbl_name == "reviews":
                        conn.execute("CREATE INDEX IF NOT EXISTS idx_reviews_level_period ON reviews(level, period_key)")
                    else:
                        conn.execute("CREATE INDEX IF NOT EXISTS idx_review_jobs_created ON review_jobs(created_at DESC)")

            ch_cols = {row["name"] for row in conn.execute("PRAGMA table_info(user_challenges)").fetchall()}
            ch_migrations = [
                ("duration_minutes", "INTEGER NOT NULL DEFAULT 30"),
                ("plan_draft_id", "TEXT NOT NULL DEFAULT ''"),
                ("linked_task_id", "TEXT NOT NULL DEFAULT ''"),
                ("source_kr_title", "TEXT NOT NULL DEFAULT ''"),
                ("claimed_at", "TEXT NOT NULL DEFAULT ''"),
            ]
            for col_name, col_def in ch_migrations:
                if col_name not in ch_cols:
                    conn.execute(f"ALTER TABLE user_challenges ADD COLUMN {col_name} {col_def}")

            rse_cols = {row["name"] for row in conn.execute("PRAGMA table_info(reschedule_events)").fetchall()}
            for col_name, col_def in (
                ("deleted_count", "INTEGER NOT NULL DEFAULT 0"),
                ("deleted_tasks_json", "TEXT NOT NULL DEFAULT '[]'"),
            ):
                if col_name not in rse_cols:
                    conn.execute(f"ALTER TABLE reschedule_events ADD COLUMN {col_name} {col_def}")

            # Upgrade legacy tasks table CHECK constraint if it doesn't yet allow 'interrupted', 'deferred_done', 'expired', 'partially_completed', or 'skipped'
            tasks_sql_row = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'"
            ).fetchone()
            tasks_ddl_sql = (tasks_sql_row["sql"] or "") if tasks_sql_row else ""
            if tasks_sql_row and (
                "'interrupted'" not in tasks_ddl_sql
                or "'deferred_done'" not in tasks_ddl_sql
                or "'expired'" not in tasks_ddl_sql
                or "'partially_completed'" not in tasks_ddl_sql
                or "'skipped'" not in tasks_ddl_sql
            ):
                existing_task_cols = [r["name"] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()]
                conn.execute("PRAGMA foreign_keys = OFF;")
                conn.execute(
                    """
                    CREATE TABLE tasks_new (
                        id TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        description TEXT NOT NULL DEFAULT '',
                        priority TEXT NOT NULL DEFAULT 'P1' CHECK(priority IN ('P0', 'P1', 'P2')),
                        plan_level TEXT NOT NULL DEFAULT 'day' CHECK(plan_level IN ('day', 'week', 'month', 'year')),
                        scheduled_date TEXT NOT NULL DEFAULT '',
                        start_time TEXT NOT NULL DEFAULT '',
                        end_time TEXT NOT NULL DEFAULT '',
                        duration_minutes INTEGER NOT NULL DEFAULT 30,
                        remind_before_minutes INTEGER,
                        remind_at TEXT NOT NULL DEFAULT '',
                        reminder_sent_at TEXT NOT NULL DEFAULT '',
                        status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'in_progress', 'interrupted', 'partially_completed', 'done', 'deferred_done', 'deferred', 'skipped', 'expired', 'cancelled')),
                        is_locked INTEGER NOT NULL DEFAULT 0,
                        defer_reason TEXT NOT NULL DEFAULT '',
                        progress_note TEXT NOT NULL DEFAULT '',
                        completed_at TEXT NOT NULL DEFAULT '',
                        deleted_at TEXT NOT NULL DEFAULT '',
                        recurrence_rule TEXT NOT NULL DEFAULT '',
                        recurrence_series_id TEXT NOT NULL DEFAULT '',
                        recurrence_end_date TEXT NOT NULL DEFAULT '',
                        schedule_mode TEXT NOT NULL DEFAULT 'exact',
                        time_slot_label TEXT NOT NULL DEFAULT '',
                        sub_items_json TEXT NOT NULL DEFAULT '[]',
                        cognitive_load TEXT NOT NULL DEFAULT '',
                        due_date TEXT NOT NULL DEFAULT '',
                        task_kind TEXT NOT NULL DEFAULT 'goal_advance',
                        allow_split INTEGER NOT NULL DEFAULT 0,
                        depends_on_json TEXT NOT NULL DEFAULT '[]',
                        is_fixed_event INTEGER NOT NULL DEFAULT 0,
                        is_all_day INTEGER NOT NULL DEFAULT 0,
                        progress_pct INTEGER NOT NULL DEFAULT 0,
                        next_action TEXT NOT NULL DEFAULT '',
                        goal_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
                        notion_page_id TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                target_cols = [
                    "id", "title", "description", "priority", "plan_level",
                    "scheduled_date", "start_time", "end_time", "duration_minutes",
                    "remind_before_minutes", "remind_at", "reminder_sent_at",
                    "status", "is_locked", "defer_reason", "progress_note",
                    "completed_at", "deleted_at", "recurrence_rule", "recurrence_series_id",
                    "recurrence_end_date", "schedule_mode", "time_slot_label", "sub_items_json",
                    "cognitive_load", "due_date", "task_kind", "allow_split", "depends_on_json",
                    "is_fixed_event", "is_all_day", "progress_pct", "next_action",
                    "goal_id", "notion_page_id", "created_at", "updated_at",
                ]
                copy_cols = [c for c in target_cols if c in existing_task_cols]
                col_csv = ", ".join(copy_cols)
                conn.execute(f"INSERT INTO tasks_new ({col_csv}) SELECT {col_csv} FROM tasks")
                conn.execute("DROP TABLE tasks")
                conn.execute("ALTER TABLE tasks_new RENAME TO tasks")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_date_status ON tasks(scheduled_date, status)")
                conn.execute("PRAGMA foreign_keys = ON;")

            # Upgrade agent_sessions CHECK constraint to allow all 4 chat-first modules ('today', 'drafts', 'goals', 'reviews')
            ags_sql_row = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_sessions'"
            ).fetchone()
            ags_ddl_sql = (ags_sql_row["sql"] or "") if ags_sql_row else ""
            if ags_sql_row and ("'today'" not in ags_ddl_sql or "'reviews'" not in ags_ddl_sql):
                conn.execute("PRAGMA foreign_keys = OFF;")
                conn.execute(
                    """
                    CREATE TABLE agent_sessions_new (
                        id TEXT PRIMARY KEY,
                        module TEXT NOT NULL CHECK(module IN ('today', 'drafts', 'goals', 'reviews')),
                        title TEXT NOT NULL DEFAULT '',
                        level TEXT NOT NULL DEFAULT '',
                        period_key TEXT NOT NULL DEFAULT '',
                        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
                        stage TEXT NOT NULL DEFAULT 'collecting',
                        draft_json TEXT NOT NULL DEFAULT '{}',
                        questions_json TEXT NOT NULL DEFAULT '[]',
                        workload_check_json TEXT NOT NULL DEFAULT '{}',
                        adopted_entity_type TEXT NOT NULL DEFAULT '',
                        adopted_entity_id TEXT NOT NULL DEFAULT '',
                        source_goal_id TEXT NOT NULL DEFAULT '',
                        deleted_at TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                ags_cols = [
                    "id", "module", "title", "level", "period_key", "status", "stage",
                    "draft_json", "questions_json", "workload_check_json",
                    "adopted_entity_type", "adopted_entity_id", "source_goal_id",
                    "deleted_at", "created_at", "updated_at",
                ]
                ags_csv = ", ".join(ags_cols)
                conn.execute(f"INSERT INTO agent_sessions_new ({ags_csv}) SELECT {ags_csv} FROM agent_sessions")
                conn.execute("DROP TABLE agent_sessions")
                conn.execute("ALTER TABLE agent_sessions_new RENAME TO agent_sessions")
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_agent_sessions_mod_upd ON agent_sessions(module, deleted_at, updated_at)"
                )
                conn.execute("PRAGMA foreign_keys = ON;")

            # Mark any unfinished async jobs from a previous server crash/restart as failed
            conn.execute(
                """
                UPDATE goals
                SET extraction_status = 'failed',
                    extraction_step = '服务重启导致提炼中断，可点击重新提炼',
                    extraction_error = '服务重启导致上次后台提炼中断，请点击「重新提炼」。'
                WHERE extraction_status IN ('pending', 'running')
                """
            )
            conn.execute(
                """
                UPDATE plan_drafts
                SET gen_status = 'failed',
                    gen_step = '服务重启导致草案生成中断，请点击重试',
                    gen_error = '服务重启导致上次后台草案生成中断，请点击「重新生成」。'
                WHERE gen_status IN ('pending', 'running')
                """
            )
            conn.execute(
                """
                UPDATE reschedule_jobs
                SET status = 'failed',
                    step = '服务重启导致重排计算中断，请重新发起',
                    error = '服务重启导致上次后台重排计算中断，请重新发起重排。'
                WHERE status IN ('pending', 'running')
                """
            )
            conn.execute(
                """
                UPDATE review_jobs
                SET status = 'failed',
                    step = '服务重启导致复盘生成中断，请重新发起',
                    error = '服务重启导致上次后台复盘生成中断，请重新点击生成。'
                WHERE status IN ('pending', 'running')
                """
            )
            now = utc_now_iso()
            # Ensure default owner user exists in central master DB
            if seed_owner:
                owner_exists = conn.execute("SELECT id FROM users WHERE id = 'usr_owner' OR lower(username) = 'owner'").fetchone()
                if not owner_exists:
                    from backend.auth import hash_user_password

                    conn.execute(
                        """
                        INSERT INTO users (id, username, display_name, email, bio, avatar_url, avatar_color, password_hash, role, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            "usr_owner",
                            "owner",
                            "Clotho Owner",
                            "",
                            "Clotho 个人 SOP 工作区主理人",
                            "",
                            "#007AFF",
                            hash_user_password(settings.app_password),
                            "owner",
                            now,
                            now,
                        ),
                    )

            for key, default_val in DEFAULT_APP_SETTINGS.items():
                existing = conn.execute("SELECT key, value FROM settings WHERE key = ?", (key,)).fetchone()
                if not existing:
                    conn.execute(
                        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                        (key, json.dumps(default_val, ensure_ascii=False), now),
                    )
                elif key == "sop_persona":
                    try:
                        cur_persona = json.loads(existing["value"])
                    except Exception:
                        cur_persona = existing["value"]
                    if not str(cur_persona or "").strip() or str(cur_persona).strip() in _UPGRADEABLE_DEFAULT_PERSONAS:
                        conn.execute(
                            "UPDATE settings SET value = ?, updated_at = ? WHERE key = ?",
                            (json.dumps(DEFAULT_SOP_PERSONA, ensure_ascii=False), now, key),
                        )

            # Backfill any previously applied reschedule_jobs into reschedule_events once (idempotent)
            applied_jobs = conn.execute(
                """
                SELECT j.* FROM reschedule_jobs j
                WHERE j.status = 'applied'
                  AND NOT EXISTS (SELECT 1 FROM reschedule_events e WHERE e.job_id = j.id)
                """
            ).fetchall()
            for j in applied_jobs:
                try:
                    prop = json.loads(j["proposal_json"] or "{}")
                except Exception:
                    prop = {}
                after_l = prop.get("after_tasks") or []
                defer_l = prop.get("deferred_tasks") or []
                new_l = prop.get("new_tasks") or []
                sit = j["situation"] or ""
                urgent_cnt = sum(1 for x in new_l if (x.get("kind") or "") == "urgent")
                split_cnt = sum(1 for x in new_l if (x.get("kind") or "") != "urgent")
                int_cnt = sum(1 for x in after_l if (x.get("new_status") or x.get("status")) == "interrupted")
                early_cnt = sum(1 for x in after_l if (x.get("new_status") or x.get("status")) == "done")
                cat = "manual_adjust"
                if urgent_cnt > 0 or int_cnt > 0 or any(k in sit for k in ("紧急", "插入", "打断", "加会")):
                    cat = "urgent_interrupt"
                elif early_cnt > 0 or "提前" in sit:
                    cat = "early_finish"
                elif any(k in sit for k in ("起晚", "迟到", "推迟", "刚醒")):
                    cat = "late_start"
                elif any(k in sit for k in ("精力", "状态不佳", "疲劳", "累")):
                    cat = "energy_low"
                elif any(k in sit for k in ("未来", "挪到", "调整")):
                    cat = "future_adjust"
                conn.execute(
                    """
                    INSERT INTO reschedule_events (
                        id, job_id, target_date, situation, category, window_start, window_end,
                        kept_count, deferred_count, new_urgent_count, split_continuation_count,
                        interrupted_count, early_finished_count, affected_task_ids_json,
                        deferred_titles_json, new_titles_json, model_used, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id("rse"),
                        j["id"],
                        j["target_date"],
                        sit,
                        cat,
                        prop.get("window_start") or j["new_start_time"] or "",
                        prop.get("window_end") or j["work_end_time"] or "",
                        len(after_l),
                        len(defer_l),
                        urgent_cnt,
                        split_cnt,
                        int_cnt,
                        early_cnt,
                        json.dumps([x.get("id") for x in after_l + defer_l if x.get("id")], ensure_ascii=False),
                        json.dumps([x.get("title") for x in defer_l if x.get("title")], ensure_ascii=False),
                        json.dumps([x.get("title") for x in new_l if x.get("title")], ensure_ascii=False),
                        j["model_used"] or prop.get("model_used") or "",
                        j["applied_at"] or j["updated_at"] or j["created_at"],
                    ),
                )
            conn.commit()
            self._initialized_paths.add(str(path.resolve()))
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def get_setting(self, key: str, default: Any = None) -> Any:
        with self.session() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            if not row:
                return default
            try:
                return json.loads(row["value"])
            except json.JSONDecodeError:
                return row["value"]

    def set_setting(self, key: str, value: Any) -> None:
        now = utc_now_iso()
        serialized = json.dumps(value, ensure_ascii=False)
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (key, serialized, now),
            )

    def get_all_settings(self) -> Dict[str, Any]:
        with self.session() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            out: Dict[str, Any] = {}
            for row in rows:
                try:
                    out[row["key"]] = json.loads(row["value"])
                except json.JSONDecodeError:
                    out[row["key"]] = row["value"]
            return out


db = Database()
