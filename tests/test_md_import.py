from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import backend.database as db_mod
import backend.main as main_mod
from backend.database import Database
from backend.services.llm_router import LLMResponse
from backend.services.sop_engine import sop_engine

GOLDEN_2027_MD = """# Clotho｜2027 年度目标、目标拆解与时间安排

**规划年度：** 2027\\
**整理日期：** 2026-12-24\\
**生活模式：** Creator（创作者模式）\\
**每日主动工作时间上限：** 约 6 小时

## 1. 2027 年度主题与总体方向

### 1.3 规划原则

-   每日主动工作时间控制在约 6 小时，不通过熬夜补任务。
-   健康和恢复优先于短期产量；身体不适或经期状态不佳时主动降负荷。

## 3. 年度目标拆解

## G1｜建立每日创作与发布习惯

**目标描述：** 每天安排 30--60 分钟进行创作，并尽可能形成可发布的作品或阶段性成果。

### 建议阶段安排

  -------------------------------------------------------------------------------------------
  阶段                    重点                         阶段成果建议
  ----------------------- ---------------------------- --------------------------------------
  Q1：建立习惯            固定创作时段，降低启动成本   建立创作记录方式，形成稳定的日常节奏

  Q2：提高连续性          将短时创作连接成系列项目     形成若干连续主题或小型作品系列

  Q3：强化表达            尝试不同表现形式和内容主题   积累更完整、可展示的作品

  Q4：整理沉淀            回顾全年作品，筛选代表作     整理年度作品集与下一年度创作方向
  -------------------------------------------------------------------------------------------

### 日常执行建议

-   最低版本：30 分钟创作或推进一个明确的小步骤。

## G2｜运营 B 站手工视频与小红书绘画图文，并尝试变现

**目标描述：** 以 B 站作为手工视频的主要内容平台，以小红书作为绘画图文的辅助平台。

### 建议阶段安排

  阶段           重点                     阶段成果建议
  -------------- ------------------------ --------------------------
  Q1：搭建流程   明确平台定位，建立选题库 完成可重复使用的内容生产流程
  Q2：稳定更新   持续发布，观察内容反馈   积累一批可分析的作品和数据
  Q3：优化内容   优化选题、叙事与剪辑     找到更适合自己的内容形式
  Q4：商业验证   尝试小规模变现           完成至少一轮商业方向验证

## G3｜维护健康身体，关注月经周期与睡眠

**目标描述：** 建立更稳定的生活节奏，认真关注身体状态、月经周期和睡眠质量。

### 建议阶段安排

  阶段           重点                     阶段成果建议
  -------------- ------------------------ --------------------------
  Q1：建立基线   记录睡眠、周期和身体感受 建立个人状态记录习惯
  Q2：稳定节奏   调整睡眠、运动和饮食节奏 找到可持续的日常安排

## G4｜设计世界观、OC 并产出故事

**目标描述：** 持续构建个人原创世界观，完善 OC 角色。

### 建议阶段安排

  阶段           重点                 阶段成果建议
  -------------- -------------------- ----------------------
  Q1：搭建框架   明确世界观核心概念   形成世界观总纲
  Q2：完善角色   设计主要 OC          形成主要角色档案

## G5｜培养新的兴趣爱好

**目标描述：** 尝试新的兴趣和体验，寻找值得长期投入的方向。

### 建议阶段安排

  阶段           重点                 阶段成果建议
  -------------- -------------------- ----------------------
  Q1：收集兴趣   整理感兴趣的活动     建立兴趣清单
  Q2：尝试体验   选择少量兴趣进行体验 完成若干次实际体验

## G6｜学习商业知识

**目标描述：** 学习基础商业知识，理解产品、用户、价值、成本和商业模式。

### 已明确的学习输入

-   阅读《Rework》。
-   阅读参考阅览室中的相关文章。

### 建议阶段安排

  阶段           重点                         阶段成果建议
  -------------- ---------------------------- ------------------------
  Q1：建立基础   阅读《Rework》，建立笔记结构 完成阅读并整理核心观点
  Q2：拓展输入   阅读参考阅览室文章和商业案例 形成主题化知识笔记

## G7｜完成个人画风塑造计划

**目标描述：** 通过持续研究、练习和创作实验，逐步形成稳定且具有个人辨识度的视觉表达。

### 建议阶段安排

  阶段           重点                     阶段成果建议
  -------------- ------------------------ --------------------------
  Q1：风格研究   收集参考、分析视觉特征   形成个人风格参考板
  Q2：专项练习   线条、造型、色彩训练     建立阶段性练习作品集

## 4. 年度节奏与季度重点

  季度           年度阶段主题   重点方向
  -------------- -------------- ------------------------------
  Q1（1--3 月）  建立基础系统   固定创作习惯、搭建内容流程
  Q2（4--6 月）  稳定持续产出   稳定双平台更新、推进角色设计

## 5. 每周时间安排

### 5.1 每周结构

  星期   定位            主要安排
  ------ --------------- --------------------------
  周一   生产日          本周重点创作、内容制作
  周二   生产日          创作推进、绘画或手工内容
  周三   生产日          核心项目推进、内容制作
  周四   生产日/弹性日   创作、学习
  周五   收尾日          完成阶段成果、整理发布
  周六   探索与轻工作    新兴趣、灵感收集
  周日   休息日          完整休息

### 5.3 运动安排参考

  星期   运动安排
  ------ ----------------
  周一   力量训练
  周二   舞蹈
  周三   力量训练
  周四   恢复或轻量活动
  周五   力量训练
  周六   舞蹈
  周日   休息

## 6. 每日时间安排

### 6.1 已确定的生活约束与偏好

-   男朋友通常上午 9:00 起床、9:30 出门，需要安排共同早餐。
-   需要预留自己准备午餐的时间。
-   偏好上午健身，因为下午健身容易犯困。
-   不通过熬夜补齐未完成任务。

### 6.2 每日时间块参考

  时间           安排                       说明
  -------------- -------------------------- ----------------------
  08:30--09:30   起床、共同早餐、简单整理   配合共同早餐
  10:00--11:30   健身/运动                  优先安排在上午
  11:30--12:30   准备午餐                   预留做饭时间
  12:30--14:00   午餐、休息、自由时间       不转为工作时间
  14:00--16:30   核心创作                   深度创作、画风练习
  16:45--18:15   内容生产                   拍摄、剪辑、绘画图文
  18:15--20:30   晚餐、休息、生活事务       保留生活弹性
"""


@pytest.fixture()
def client(tmp_path, monkeypatch):
    test_db = Database(tmp_path / "md_import_test.db")
    test_db.init_db()

    monkeypatch.setattr(db_mod, "db", test_db)
    monkeypatch.setattr(main_mod, "db", test_db)
    monkeypatch.setattr(sop_engine, "db", test_db)
    for mod_path in (
        "backend.routers.auth_router",
        "backend.routers.tasks_router",
        "backend.routers.goals_router",
        "backend.routers.drafts_router",
        "backend.routers.weekly_planner_router",
        "backend.routers.md_import_router",
        "backend.services.md_import_service",
        "backend.services.weekly_planner_engine",
        "backend.services.weekly_planner_service",
        "backend.services.sop_engine",
    ):
        monkeypatch.setattr(f"{mod_path}.db", test_db, raising=False)

    with TestClient(main_mod.app) as c:
        reg = c.post("/api/auth/register", json={"username": "mdi_user", "password": "pw1234", "display_name": "MDI"})
        assert reg.status_code == 200
        tok = reg.json()["token"]
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


def test_golden_2027_annual_md_parse_commit_dedup_and_revert(client: TestClient):
    """Golden 2027 annual MD parses into 7 independent Objectives, quarterly KRs, plan drafts, recurring tasks,
    memories & profile suggestion; commits atomically; detects duplicates on re-import; and reverts cleanly.
    """
    r_parse = client.post(
        "/api/import/markdown/parse",
        json={
            "raw_text": GOLDEN_2027_MD,
            "filename": "Clotho_2027_Annual_Goals_and_Schedule.md",
            "import_scope": "all",
            "parse_mode": "rule",
            "run_async": False,
        },
    )
    assert r_parse.status_code == 200
    job = r_parse.json()["job"]
    assert job["status"] == "ready"
    p = job["parsed_payload"]

    # 1. All 7 independent 2027 annual Objectives parsed separately (never merged!)
    assert len(p["goals"]) == 7
    assert all(g["level"] == "year" and g["period_key"] == "2027" for g in p["goals"])
    for g in p["goals"]:
        assert len(g["key_results"]) >= 2
        assert sum(kr["weight"] for kr in g["key_results"]) == 100

    # 2. Macro plan drafts + concrete tasks (Rework reading + Mon-Sat exercise) + memories + profile suggestion
    assert len(p["plan_drafts"]) >= 2
    task_titles = [t["title"] for t in p["tasks"]]
    assert any("Rework" in tt for tt in task_titles)
    assert any("力量训练" in tt for tt in task_titles)
    assert any("舞蹈" in tt for tt in task_titles)

    assert len(p["memory_suggestions"]) >= 3
    prof = p["profile_suggestion"]
    assert prof["daily_active_work_hours"] == 6.0
    assert prof["wake_time"] == "08:30"
    assert prof["work_days"] == [1, 2, 3, 4, 5]
    assert len(prof.get("deep_work_windows") or []) >= 1

    # 3. Commit atomically (also opt-in to sync Weekly Planner Profile)
    p["apply_profile_suggestion"] = True
    r_commit = client.post(
        f"/api/import/markdown/jobs/{job['id']}/commit",
        json={"parsed_payload": p},
    )
    assert r_commit.status_code == 200
    cr = r_commit.json()["commit_result"]
    assert len(cr["goal_ids"]) == 7
    assert len(cr["draft_ids"]) >= 2
    assert len(cr["task_ids"]) >= 6
    assert len(cr["memory_ids"]) >= 3
    assert cr["profile_updated"] is True

    # Verify goals & profile persisted in live APIs
    live_goals = client.get("/api/goals").json()["goals"]
    assert len(live_goals) == 7
    live_prof = client.get("/api/plans/weekly/profile").json()["profile"]
    assert live_prof["wake_time"] == "08:30"
    assert live_prof["daily_active_work_hours"] == 6.0

    # 4. Re-parse the exact same MD -> all 7 goals detected as exact duplicates & deselected by default
    r_dup = client.post(
        "/api/import/markdown/parse",
        json={
            "raw_text": GOLDEN_2027_MD,
            "filename": "Clotho_2027_Annual_Goals_and_Schedule.md",
            "import_scope": "all",
            "parse_mode": "rule",
            "run_async": False,
        },
    )
    assert r_dup.status_code == 200
    dup_p = r_dup.json()["job"]["parsed_payload"]
    assert dup_p["duplicate_count"] >= 7
    assert all(g["duplicate_status"] == "exact" and g["selected"] is False for g in dup_p["goals"])

    # 5. One-click revert soft-deletes the entire committed batch cleanly
    r_rev = client.post(f"/api/import/markdown/jobs/{job['id']}/revert")
    assert r_rev.status_code == 200
    assert r_rev.json()["job"]["status"] == "reverted"
    assert r_rev.json()["reverted_counts"]["goals"] == 7
    assert client.get("/api/goals").json()["goals"] == []


def test_checkbox_already_done_filter_ai_split_guard_and_multipart_upload(client: TestClient):
    """Completed `- [x]` checkboxes are filtered out; AI mode applies Post-LLM multi-O split guard; multipart upload works."""
    md_todo = """---
title: Q1 冲刺清单
year: 2027
---

## 核心待办
- [x] 已完成的环境搭建
- [ ] P0 完成产品原型设计 2027-01-15 90分钟 #产品
- [ ] 每日英语精听 45分钟 #英语
"""
    # 1. Mock AI returning 1 mixed-tag Objective -> Post-LLM Split Guard must separate into 2 independent Objectives!
    weak_ai_json = {
        "doc_summary": "Q1 产品与英语双线冲刺",
        "detected_period_hint": "2027",
        "goals": [
            {
                "temp_id": "g1",
                "title": "Q1 综合能力大提升",
                "level": "year",
                "period_key": "2027",
                "tag": "产品",
                "key_results": [
                    {"title": "完成 3 份高保真产品原型", "tag": "产品", "weight": 50},
                    {"title": "累计英语精听 50 小时", "tag": "英语", "weight": 50},
                ],
            }
        ],
        "plan_drafts": [],
        "tasks": [
            {"temp_id": "t1", "title": "完成产品原型设计", "priority": "P0", "duration_minutes": 90, "due_date": "2027-01-15"}
        ],
        "memory_suggestions": [],
    }
    with patch(
        "backend.services.md_import_service.llm_router.chat",
        new=AsyncMock(
            return_value=LLMResponse(
                content=json.dumps(weak_ai_json, ensure_ascii=False),
                model_used="mock-llm",
                provider_name="mock",
                provider_type="openai_compatible",
                latency_ms=10,
                usage={},
            )
        ),
    ):
        r = client.post(
            "/api/import/markdown/parse",
            json={"raw_text": md_todo, "filename": "q1.md", "parse_mode": "ai", "run_async": False},
        )
    assert r.status_code == 200
    payload = r.json()["job"]["parsed_payload"]
    # Already-done checkbox captured in already_done and NOT added to tasks
    assert any("已完成的环境搭建" in x["title"] for x in payload["already_done"])
    assert not any("已完成的环境搭建" in t["title"] for t in payload["tasks"])
    # Mixed-tag single O auto-split into 2 independent Os
    assert len(payload["goals"]) == 2
    assert {g["tag"] for g in payload["goals"]} == {"产品", "英语"}

    # 2. Multi-file batch import via JSON `files` array
    r_up = client.post(
        "/api/import/markdown/parse",
        json={
            "import_scope": "all",
            "parse_mode": "rule",
            "run_async": False,
            "files": [
                {"filename": "part1.md", "content": "# 2027\n## G1｜绘画\n- [ ] 速写 30分钟"},
                {"filename": "part2.md", "content": "# 2027\n## G2｜健身\n- [ ] 跑步 45分钟"},
            ],
        },
    )
    assert r_up.status_code == 200
    up_job = r_up.json()["job"]
    assert up_job["status"] == "ready"
    assert len(up_job["source_files"]) == 2
    assert len(up_job["parsed_payload"]["goals"]) == 2
