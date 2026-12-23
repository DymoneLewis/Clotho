"""Life State Management service (`life_state_logs`).

Core design principles (strictly enforced in code):
- Six dimensions: energy, focus, stress (reverse polarity: higher = more stress),
  fulfillment, recovery (all NULL or 1..5, NEVER defaulted to 3 when unmentioned),
  plus mood_tags + mood_note (qualitative, never forced into 1..5).
- Wishes & temporary constraints preserved as first-class planning context.
- Strict separation of facts / user self-reports (`explicit`) / AI inferences (`inferred`).
- Never produces clinical/medical diagnoses or a single "overall health score / KPI".
"""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import backend.database as _db_mod
from backend.database import new_id, utc_now_iso
from backend.services.execution_log_service import list_execution_logs_by_range
from backend.services.llm_router import extract_json_payload, llm_router
from backend.services.sop_utils import get_local_now

NUMERIC_DIMENSIONS: Tuple[str, ...] = ("energy", "focus", "stress", "fulfillment", "recovery")
VALID_SOURCES = {"active", "behavior", "review"}
VALID_CONFIDENCES = {"high", "medium", "low"}
VALID_PERIOD_SLOTS = {"morning", "midday", "afternoon", "evening", "any"}

PRESET_MOOD_TAGS: Tuple[str, ...] = (
    "平静",
    "愉快",
    "有期待",
    "疲惫",
    "烦躁",
    "低落",
    "焦虑",
    "复杂",
    "说不清",
)

DIMENSION_LABELS: Dict[str, str] = {
    "energy": "精力",
    "focus": "专注",
    "stress": "压力",
    "fulfillment": "满足感",
    "recovery": "恢复",
    "mood": "情绪",
}

SCALE_SHORT_LABELS: Dict[int, str] = {
    1: "很低",
    2: "偏低",
    3: "一般",
    4: "较好",
    5: "充足",
}

STRESS_SHORT_LABELS: Dict[int, str] = {
    1: "很轻松",
    2: "偏轻",
    3: "中等",
    4: "偏大",
    5: "紧绷",
}

# Lightweight cues to recognize when a freeform chat message expresses current life state
LIFE_STATE_CHAT_CUES: Tuple[str, ...] = (
    "睡得", "没睡好", "没睡够", "失眠", "困", "犯困", "头晕", "头疼", "头痛", "生病", "感冒", "发烧",
    "累", "疲惫", "疲劳", "没劲", "精力", "体力", "电耗光", "没状态", "不在状态", "状态不错", "状态很好", "状态一般", "精神",
    "专注", "分心", "静不下心", "注意力", "心流", "坐不住",
    "压力", "焦虑", "紧张", "紧绷", "崩溃", "压得喘不过气", "喘不过气", "烦躁", "心烦", "低落", "难过", "开心", "愉快", "平静", "放松", "满足", "充实",
    "休息不好", "恢复", "缓过来", "透支", "很想", "只想",
)


def _safe_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw or "")
        return v if v is not None else default
    except Exception:
        return default


def _clamp_score(val: Any) -> Optional[int]:
    if val is None or val == "":
        return None
    try:
        n = int(round(float(val)))
    except (TypeError, ValueError):
        return None
    if 1 <= n <= 5:
        return n
    return None


def _normalize_str_list(raw: Any, max_items: int = 8, max_len: int = 60) -> List[str]:
    if isinstance(raw, str):
        parts = [x.strip() for x in re.split(r"[,，、;；\n]+", raw) if x.strip()]
    elif isinstance(raw, list):
        parts = [str(x or "").strip() for x in raw if str(x or "").strip()]
    else:
        return []
    out: List[str] = []
    seen = set()
    for p in parts:
        clean = p[:max_len]
        if clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
        if len(out) >= max_items:
            break
    return out


def infer_period_slot(local_dt: Optional[datetime] = None) -> str:
    dt = local_dt or get_local_now(_db_mod.db.get_setting("timezone", "Asia/Shanghai"))
    h = dt.hour
    if h < 11:
        return "morning"
    if h < 14:
        return "midday"
    if h < 18:
        return "afternoon"
    return "evening"


def serialize_life_state_log(row: Any) -> Dict[str, Any]:
    d = dict(row)
    return {
        "id": str(d.get("id") or ""),
        "record_date": str(d.get("record_date") or ""),
        "recorded_at": str(d.get("recorded_at") or ""),
        "period_slot": str(d.get("period_slot") or "any"),
        "energy": _clamp_score(d.get("energy")),
        "focus": _clamp_score(d.get("focus")),
        "stress": _clamp_score(d.get("stress")),
        "fulfillment": _clamp_score(d.get("fulfillment")),
        "recovery": _clamp_score(d.get("recovery")),
        "mood_tags": _safe_json(d.get("mood_tags_json"), []),
        "mood_note": str(d.get("mood_note") or ""),
        "raw_text": str(d.get("raw_text") or ""),
        "wishes": _safe_json(d.get("wishes_json"), []),
        "constraints": _safe_json(d.get("constraints_json"), []),
        "source": str(d.get("source") or "active"),
        "confidence": str(d.get("confidence") or "high"),
        "field_provenance": _safe_json(d.get("field_provenance_json"), {}),
        "ai_extracted": _safe_json(d.get("ai_extracted_json"), {}),
        "user_corrected": bool(d.get("user_corrected")),
        "related_task_id": str(d.get("related_task_id") or ""),
        "related_plan_id": str(d.get("related_plan_id") or ""),
        "created_at": str(d.get("created_at") or ""),
        "updated_at": str(d.get("updated_at") or ""),
    }


def is_life_state_expression(text: str) -> bool:
    """Detect whether a freeform user utterance carries meaningful life-state information."""
    s = (text or "").strip()
    if len(s) < 2:
        return False
    # Exclude pure command phrases like "查看我的状态" or "帮我生成周计划"
    if re.match(r"^(查看|打开|导出|删除|清空|帮我生成|生成).{0,8}(计划|复盘|目标|日程)$", s):
        return False
    hits = sum(1 for cue in LIFE_STATE_CHAT_CUES if cue in s)
    if hits >= 1:
        # Guard against generic "很想完成这个任务" without state signals unless strong feeling words appear
        if hits == 1 and ("很想" in s or "只想" in s) and not any(
            k in s for k in ("累", "困", "疲", "压力", "焦虑", "烦", "开心", "平静", "画画", "休息", "散步", "放空", "摸鱼", "躺", "睡眠", "睡")
        ):
            return False
        return True
    return False


def extract_life_state_deterministic(text: str) -> Dict[str, Any]:
    """Deterministic Chinese/English rule extractor.

    Guarantees:
    - Unmentioned dimensions stay strictly `None` (NEVER filled with 3).
    - Separates `explicit` (directly stated) vs `inferred` (indirectly hinted, e.g. poor sleep -> recovery).
    - Extracts `wishes` (e.g. "很想画画") and `constraints` (e.g. "下午4点前拿快递") separately.
    """
    raw = (text or "").strip()
    out: Dict[str, Any] = {
        "energy": None,
        "focus": None,
        "stress": None,
        "fulfillment": None,
        "recovery": None,
        "mood_tags": [],
        "mood_note": "",
        "wishes": [],
        "constraints": [],
        "confidence": "medium",
        "field_provenance": {},
        "extraction_notes": [],
        "model_used": "deterministic",
    }
    if not raw:
        return out

    prov: Dict[str, str] = {}
    notes: List[str] = []

    # 1. Energy (精力)
    if re.search(r"(精疲力竭|累瘫|累惨|透支|毫无精力|完全没劲|撑不住|生病|发烧|重感冒|极度疲惫)", raw):
        out["energy"] = 1
        prov["energy"] = "explicit"
    elif re.search(r"(疲惫|疲劳|有点累|好累|挺累|很累|犯困|很困|困倦|没精神|没劲|头沉|头疼|头痛|精力偏低|精力不足|精力不太好|低能量|不太有精力)", raw):
        out["energy"] = 2
        prov["energy"] = "explicit"
    elif re.search(r"(精力还行|精力一般|精神一般|体力一般|还好吧|马马虎虎)", raw):
        out["energy"] = 3
        prov["energy"] = "explicit"
    elif re.search(r"(精力不错|精神不错|状态不错|挺有精神|有精力|体力不错)", raw):
        out["energy"] = 4
        prov["energy"] = "explicit"
    elif re.search(r"(精力充沛|精力满满|状态极佳|状态非常好|状态超好|满血|元气满满)", raw):
        out["energy"] = 5
        prov["energy"] = "explicit"

    # 2. Recovery (恢复)
    if re.search(r"(通宵|彻夜未眠|一夜没睡|几乎没睡|严重失眠|完全没休息)", raw):
        out["recovery"] = 1
        prov["recovery"] = "explicit" if "休息" in raw else "inferred"
        if prov["recovery"] == "inferred":
            notes.append("根据睡眠严重不足的描述，推测恢复感很低")
    elif re.search(r"(没睡好|睡得不太好|睡得不好|睡得很少|没睡够|失眠|熬夜了|昨晚熬夜|休息不够|没缓过来|恢复不足)", raw):
        out["recovery"] = 2
        prov["recovery"] = "explicit" if ("休息" in raw or "恢复" in raw) else "inferred"
        if prov["recovery"] == "inferred":
            notes.append("根据睡眠/熬夜描述，推测恢复可能不足")
        if out["energy"] is None:
            out["energy"] = 2
            prov["energy"] = "inferred"
            notes.append("基于睡眠不佳，推测精力可能偏低")
    elif re.search(r"(睡得还可以|休息得还行|恢复一般)", raw):
        out["recovery"] = 3
        prov["recovery"] = "explicit"
    elif re.search(r"(睡得不错|睡得挺好|休息得不错|缓过来了|挺放松)", raw):
        out["recovery"] = 4
        prov["recovery"] = "explicit" if ("休息" in raw or "缓过来" in raw) else "inferred"
    elif re.search(r"(睡得很香|睡饱了|彻底恢复|深度休息|神清气爽)", raw):
        out["recovery"] = 5
        prov["recovery"] = "explicit" if "恢复" in raw or "休息" in raw else "inferred"

    # 3. Focus (专注)
    if re.search(r"(完全静不下心|完全无法专注|一点也集中不了|大脑一片空白|根本学不进去)", raw):
        out["focus"] = 1
        prov["focus"] = "explicit"
    elif re.search(r"(分心|容易走神|注意力不太集中|静不下心|不太专注|有点浮躁|专注偏低|效率偏低|坐不住)", raw):
        out["focus"] = 2
        prov["focus"] = "explicit"
    elif re.search(r"(专注一般|注意力一般|勉强能集中)", raw):
        out["focus"] = 3
        prov["focus"] = "explicit"
    elif re.search(r"(挺专注|比较专注|注意力不错|能静下心|思路清晰)", raw):
        out["focus"] = 4
        prov["focus"] = "explicit"
    elif re.search(r"(非常专注|高度专注|进入心流|心流状态|超级投入|头脑极清晰)", raw):
        out["focus"] = 5
        prov["focus"] = "explicit"

    # 4. Stress (压力 — higher means MORE stress)
    if re.search(r"(压力山大|快崩溃|喘不过气|极度紧绷|压力爆表|太崩溃了)", raw):
        out["stress"] = 5
        prov["stress"] = "explicit"
    elif re.search(r"(压力有点大|压力很大|压力偏大|挺紧绷|有点紧绷|很赶|焦头烂额|事情压着|负担重|很焦虑)", raw):
        out["stress"] = 4
        prov["stress"] = "explicit"
    elif re.search(r"(压力一般|有点小压力|略微紧张)", raw):
        out["stress"] = 3
        prov["stress"] = "explicit"
    elif re.search(r"(压力不大|压力偏轻|挺从容|不太紧张)", raw):
        out["stress"] = 2
        prov["stress"] = "explicit"
    elif re.search(r"(没什么压力|毫无压力|非常轻松|很松弛)", raw):
        out["stress"] = 1
        prov["stress"] = "explicit"

    # 5. Fulfillment (满足感)
    if re.search(r"(很空虚|毫无成就感|白忙一天|什么都没干成|很失落)", raw):
        out["fulfillment"] = 1
        prov["fulfillment"] = "explicit"
    elif re.search(r"(不太满足|有点虚度|获得感不高|没太有成就感)", raw):
        out["fulfillment"] = 2
        prov["fulfillment"] = "explicit"
    elif re.search(r"(还算充实|满足感一般|平平淡淡)", raw):
        out["fulfillment"] = 3
        prov["fulfillment"] = "explicit"
    elif re.search(r"(挺充实|很有收获|比较满足|挺有成就感|很满意今天)", raw):
        out["fulfillment"] = 4
        prov["fulfillment"] = "explicit"
    elif re.search(r"(非常充实|特别满足|成就感满满|收获极大|太开心太充实)", raw):
        out["fulfillment"] = 5
        prov["fulfillment"] = "explicit"

    # 6. Mood tags (qualitative, never forced into 1-5)
    mood_map = [
        ("平静", r"(平静|安稳|淡定|心静|松弛|平和)"),
        ("愉快", r"(开心|愉快|高兴|心情很好|心情不错|爽|欣喜)"),
        ("有期待", r"(期待|兴奋|想试试|有灵感|跃跃欲试)"),
        ("疲惫", r"(疲惫|倦怠|心累|累得不想动)"),
        ("烦躁", r"(烦躁|心烦|郁闷|暴躁|不耐烦)"),
        ("低落", r"(低落|难过|丧|沮丧|提不起劲|有点emo|emo)"),
        ("焦虑", r"(焦虑|慌|不安|担心|紧张)"),
        ("复杂", r"(五味杂陈|说不上来但复杂|矛盾|复杂)"),
        ("说不清", r"(说不清|说不上来|不知道怎么形容)"),
    ]
    moods: List[str] = []
    for tag, pat in mood_map:
        if re.search(pat, raw, re.IGNORECASE):
            moods.append(tag)
    if moods:
        out["mood_tags"] = moods[:4]
        prov["mood"] = "explicit"

    # 7. Wishes (用户当下明确表达的意愿/兴趣，不硬塞进 6 维)
    wishes: List[str] = []
    for wm in re.finditer(r"(?:很想|特别想|挺想|只想|想去|想先|想抽空|想留点时间|比较想)\s*([^，。,.!！?？;；\n]{2,20})", raw):
        cand = wm.group(1).strip("去做一下会儿 ")
        # Trim trailing clause connectives
        cand = re.split(r"(?:但是|不过|可是|然后|所以|因为|如果)", cand)[0].strip()
        if cand and len(cand) >= 2 and cand not in ("熬夜", "加班", "工作太久"):
            wishes.append(cand)
    out["wishes"] = _normalize_str_list(wishes, max_items=5, max_len=40)

    # 8. Temporary constraints (临时限制/不可移动事项)
    constraints: List[str] = []
    for cm in re.finditer(
        r"((?:上午|中午|下午|傍晚|晚上|今天|今晚)?\s*\d{1,2}[:：点时]\d{0,2}\s*(?:前|后|左右|要|得|必须|有)[^，。,.!！?？;；\n]{2,24}|(?:不想|不要|不能)(?:熬夜|加班|排太满|做高耗脑)[^，。,.!！?？;；\n]{0,12})",
        raw,
    ):
        c_txt = cm.group(1).strip()
        if c_txt:
            constraints.append(c_txt)
    out["constraints"] = _normalize_str_list(constraints, max_items=5, max_len=50)

    # Confidence heuristic
    explicit_count = sum(1 for v in prov.values() if v == "explicit")
    if explicit_count >= 2 or (explicit_count >= 1 and (out["wishes"] or out["constraints"])):
        out["confidence"] = "high"
    elif prov or out["wishes"] or out["constraints"]:
        out["confidence"] = "medium"
    else:
        out["confidence"] = "low"

    out["field_provenance"] = prov
    out["extraction_notes"] = notes
    return out


async def extract_life_state_from_text(text: str, use_llm: bool = True) -> Dict[str, Any]:
    """Dual-channel extractor: tries LLM JSON extraction when configured, always merges/falls back deterministically."""
    raw = (text or "").strip()
    det = extract_life_state_deterministic(raw)
    if not raw or not use_llm:
        return det

    # Check if an LLM provider is configured
    try:
        provider = llm_router.get_provider_for_scene("fast") or llm_router.get_default_provider()
    except Exception:
        provider = None
    if not provider:
        return det

    sys_prompt = (
        "你是 Clotho 的生活状态语义提取助手。请严格遵循以下边界：\n"
        "1. 只提取用户原话中有证据支持的内容；**用户未提及的维度必须输出 null，严禁默认填 3 或猜测补全**。\n"
        "2. 六个维度：energy(精力1-5)、focus(专注1-5)、stress(压力1-5，越高压力越大)、fulfillment(满足感1-5)、recovery(恢复1-5)、mood_tags(情绪词数组，不打分)。\n"
        "3. 将用户表达的兴趣/想做的事放入 wishes（如 [\"画画\"]），将临时时间/体力限制放入 constraints（如 [\"晚上不熬夜\"]），不要强行塞进 6 维评分。\n"
        "4. 在 field_provenance 中标注每个非空字段是 \"explicit\"（用户直接说明）还是 \"inferred\"（基于睡眠/事件间接推测）。\n"
        "5. 严禁输出任何医疗或心理诊断词汇，严禁评判用户。\n"
        "严格仅返回 JSON：\n"
        "{\n"
        '  "energy": null,\n'
        '  "focus": null,\n'
        '  "stress": null,\n'
        '  "fulfillment": null,\n'
        '  "recovery": null,\n'
        '  "mood_tags": [],\n'
        '  "mood_note": "",\n'
        '  "wishes": [],\n'
        '  "constraints": [],\n'
        '  "confidence": "high|medium|low",\n'
        '  "field_provenance": {},\n'
        '  "extraction_notes": []\n'
        "}"
    )
    try:
        resp = await llm_router.chat(
            [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": f"用户原话：{raw}"},
            ],
            scene="fast",
            temperature=0.1,
            max_tokens=450,
        )
        parsed = extract_json_payload(resp.get("content", ""))
        if not isinstance(parsed, dict):
            return det

        merged = dict(det)
        prov = dict(det.get("field_provenance") or {})
        raw_prov = parsed.get("field_provenance") if isinstance(parsed.get("field_provenance"), dict) else {}

        for dim in NUMERIC_DIMENSIONS:
            llm_val = _clamp_score(parsed.get(dim))
            if llm_val is not None:
                merged[dim] = llm_val
                p_src = str(raw_prov.get(dim) or "").strip().lower()
                prov[dim] = p_src if p_src in ("explicit", "inferred") else prov.get(dim, "explicit")
            elif dim in parsed and parsed.get(dim) is None and prov.get(dim) == "inferred":
                # Keep deterministic explicit matches, allow LLM to keep unknown as None
                pass

        llm_moods = _normalize_str_list(parsed.get("mood_tags"), max_items=4, max_len=20)
        if llm_moods:
            merged["mood_tags"] = _normalize_str_list(list(merged.get("mood_tags") or []) + llm_moods, max_items=4, max_len=20)
            prov["mood"] = str(raw_prov.get("mood") or raw_prov.get("mood_tags") or "explicit")
        if str(parsed.get("mood_note") or "").strip():
            merged["mood_note"] = str(parsed.get("mood_note")).strip()[:160]

        llm_wishes = _normalize_str_list(parsed.get("wishes"), max_items=5, max_len=40)
        if llm_wishes:
            merged["wishes"] = _normalize_str_list(list(merged.get("wishes") or []) + llm_wishes, max_items=5, max_len=40)

        llm_constraints = _normalize_str_list(parsed.get("constraints"), max_items=5, max_len=50)
        if llm_constraints:
            merged["constraints"] = _normalize_str_list(list(merged.get("constraints") or []) + llm_constraints, max_items=5, max_len=50)

        llm_notes = _normalize_str_list(parsed.get("extraction_notes"), max_items=4, max_len=80)
        if llm_notes:
            merged["extraction_notes"] = _normalize_str_list(list(merged.get("extraction_notes") or []) + llm_notes, max_items=4, max_len=80)

        conf = str(parsed.get("confidence") or "").strip().lower()
        if conf in VALID_CONFIDENCES:
            merged["confidence"] = conf
        merged["field_provenance"] = prov
        merged["model_used"] = str(resp.get("model") or "llm")
        return merged
    except Exception:
        return det


def create_life_state_log(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Persist a new life state log row (supports multiple records per day)."""
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    now_iso = utc_now_iso()

    rec_date = str(payload.get("record_date") or "").strip()[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", rec_date):
        rec_date = local_now.strftime("%Y-%m-%d")

    recorded_at = str(payload.get("recorded_at") or "").strip() or local_now.replace(microsecond=0).isoformat()
    slot = str(payload.get("period_slot") or "").strip().lower()
    if slot not in VALID_PERIOD_SLOTS or slot == "any":
        slot = infer_period_slot(local_now)

    src = str(payload.get("source") or "active").strip().lower()
    if src not in VALID_SOURCES:
        src = "active"
    conf = str(payload.get("confidence") or "high").strip().lower()
    if conf not in VALID_CONFIDENCES:
        conf = "high"

    scores = {dim: _clamp_score(payload.get(dim)) for dim in NUMERIC_DIMENSIONS}
    mood_tags = _normalize_str_list(payload.get("mood_tags"), max_items=6, max_len=24)
    mood_note = str(payload.get("mood_note") or "").strip()[:240]
    raw_text = str(payload.get("raw_text") or "").strip()[:2000]
    wishes = _normalize_str_list(payload.get("wishes"), max_items=8, max_len=50)
    constraints = _normalize_str_list(payload.get("constraints"), max_items=8, max_len=60)

    prov = payload.get("field_provenance") if isinstance(payload.get("field_provenance"), dict) else {}
    clean_prov: Dict[str, str] = {}
    for dim in NUMERIC_DIMENSIONS:
        if scores[dim] is not None:
            p = str(prov.get(dim) or "explicit").strip().lower()
            clean_prov[dim] = p if p in ("explicit", "inferred", "user_edited") else "explicit"
    if mood_tags or mood_note:
        p = str(prov.get("mood") or "explicit").strip().lower()
        clean_prov["mood"] = p if p in ("explicit", "inferred", "user_edited") else "explicit"

    ai_snap = payload.get("ai_extracted") if isinstance(payload.get("ai_extracted"), dict) else {}
    user_corrected = 1 if payload.get("user_corrected") else 0

    lid = new_id("lst")
    with _db_mod.db.session() as conn:
        conn.execute(
            """
            INSERT INTO life_state_logs (
                id, record_date, recorded_at, period_slot,
                energy, focus, stress, fulfillment, recovery,
                mood_tags_json, mood_note, raw_text,
                wishes_json, constraints_json,
                source, confidence, field_provenance_json,
                ai_extracted_json, user_corrected,
                related_task_id, related_plan_id, notion_page_id,
                deleted_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
            """,
            (
                lid,
                rec_date,
                recorded_at,
                slot,
                scores["energy"],
                scores["focus"],
                scores["stress"],
                scores["fulfillment"],
                scores["recovery"],
                json.dumps(mood_tags, ensure_ascii=False),
                mood_note,
                raw_text,
                json.dumps(wishes, ensure_ascii=False),
                json.dumps(constraints, ensure_ascii=False),
                src,
                conf,
                json.dumps(clean_prov, ensure_ascii=False),
                json.dumps(ai_snap, ensure_ascii=False),
                user_corrected,
                str(payload.get("related_task_id") or "").strip(),
                str(payload.get("related_plan_id") or "").strip(),
                now_iso,
                now_iso,
            ),
        )
        row = conn.execute("SELECT * FROM life_state_logs WHERE id = ?", (lid,)).fetchone()
    return serialize_life_state_log(row)


def list_life_state_logs(
    *,
    record_date: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    limit: int = 120,
) -> List[Dict[str, Any]]:
    clauses = ["deleted_at = ''"]
    params: List[Any] = []
    if record_date:
        clauses.append("record_date = ?")
        params.append(record_date.strip()[:10])
    else:
        if start_date:
            clauses.append("record_date >= ?")
            params.append(start_date.strip()[:10])
        if end_date:
            clauses.append("record_date <= ?")
            params.append(end_date.strip()[:10])
    where_sql = " AND ".join(clauses)
    lim = max(1, min(500, int(limit or 120)))
    with _db_mod.db.session() as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM life_state_logs
            WHERE {where_sql}
            ORDER BY record_date DESC, recorded_at DESC, created_at DESC
            LIMIT ?
            """,
            tuple(params + [lim]),
        ).fetchall()
    return [serialize_life_state_log(r) for r in rows]


def get_life_state_log(log_id: str) -> Optional[Dict[str, Any]]:
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT * FROM life_state_logs WHERE id = ? AND deleted_at = ''",
            (log_id,),
        ).fetchone()
    return serialize_life_state_log(row) if row else None


def update_life_state_log(log_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    """Update an existing state record; automatically marks edited fields as `user_edited` & `user_corrected=1`."""
    now_iso = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT * FROM life_state_logs WHERE id = ? AND deleted_at = ''",
            (log_id,),
        ).fetchone()
        if not row:
            raise LookupError("状态记录不存在或已删除。")
        cur = serialize_life_state_log(row)

        prov = dict(cur.get("field_provenance") or {})
        updates: Dict[str, Any] = {}
        changed_extracted = False

        for dim in NUMERIC_DIMENSIONS:
            if dim in patch:
                new_val = _clamp_score(patch.get(dim))
                updates[dim] = new_val
                if new_val != cur.get(dim):
                    changed_extracted = True
                if new_val is None:
                    prov.pop(dim, None)
                else:
                    prov[dim] = "user_edited"

        if "mood_tags" in patch:
            mt = _normalize_str_list(patch.get("mood_tags"), max_items=6, max_len=24)
            updates["mood_tags_json"] = json.dumps(mt, ensure_ascii=False)
            if mt != cur.get("mood_tags"):
                changed_extracted = True
            if mt:
                prov["mood"] = "user_edited"
            elif not (patch.get("mood_note") if "mood_note" in patch else cur.get("mood_note")):
                prov.pop("mood", None)

        if "mood_note" in patch:
            mn = str(patch.get("mood_note") or "").strip()[:240]
            updates["mood_note"] = mn
            if mn != cur.get("mood_note"):
                changed_extracted = True
            if mn:
                prov["mood"] = "user_edited"

        if "raw_text" in patch:
            updates["raw_text"] = str(patch.get("raw_text") or "").strip()[:2000]
        if "wishes" in patch:
            updates["wishes_json"] = json.dumps(_normalize_str_list(patch.get("wishes"), max_items=8, max_len=50), ensure_ascii=False)
            changed_extracted = True
        if "constraints" in patch:
            updates["constraints_json"] = json.dumps(_normalize_str_list(patch.get("constraints"), max_items=8, max_len=60), ensure_ascii=False)
            changed_extracted = True
        if "confidence" in patch and str(patch.get("confidence")).lower() in VALID_CONFIDENCES:
            updates["confidence"] = str(patch.get("confidence")).lower()
        if "period_slot" in patch and str(patch.get("period_slot")).lower() in VALID_PERIOD_SLOTS:
            updates["period_slot"] = str(patch.get("period_slot")).lower()

        updates["field_provenance_json"] = json.dumps(prov, ensure_ascii=False)
        if changed_extracted or patch.get("user_corrected"):
            updates["user_corrected"] = 1
            updates["confidence"] = "high"
        updates["updated_at"] = now_iso

        set_sql = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(
            f"UPDATE life_state_logs SET {set_sql} WHERE id = ?",
            tuple(list(updates.values()) + [log_id]),
        )
        updated = conn.execute("SELECT * FROM life_state_logs WHERE id = ?", (log_id,)).fetchone()
    return serialize_life_state_log(updated)


def delete_life_state_log(log_id: str) -> bool:
    now_iso = utc_now_iso()
    with _db_mod.db.session() as conn:
        row = conn.execute(
            "SELECT id FROM life_state_logs WHERE id = ? AND deleted_at = ''",
            (log_id,),
        ).fetchone()
        if not row:
            raise LookupError("状态记录不存在或已删除。")
        conn.execute(
            "UPDATE life_state_logs SET deleted_at = ?, updated_at = ? WHERE id = ?",
            (now_iso, now_iso, log_id),
        )
    return True


def collect_daily_behavior_facts(target_date: str) -> Dict[str, Any]:
    """Gather strictly objective behavioral facts from tasks & task_execution_logs for `target_date`.

    NEVER equates deferrals or interruptions to psychological traits.
    """
    with _db_mod.db.session() as conn:
        tasks = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, title, priority, status, duration_minutes, is_locked, defer_reason, start_time, end_time, cognitive_load
                FROM tasks
                WHERE scheduled_date = ? AND deleted_at = '' AND status != 'cancelled'
                ORDER BY CASE WHEN start_time = '' THEN 1 ELSE 0 END, start_time ASC
                """,
                (target_date,),
            ).fetchall()
        ]
    exec_logs = list_execution_logs_by_range(target_date, target_date)
    actual_minutes = sum(int(x.get("duration_minutes") or 0) for x in exec_logs)

    total = len(tasks)
    done = [t for t in tasks if t["status"] in ("done", "deferred_done")]
    deferred = [t for t in tasks if t["status"] == "deferred"]
    interrupted = [t for t in tasks if t["status"] == "interrupted"]
    remaining = [t for t in tasks if t["status"] in ("todo", "in_progress")]
    planned_minutes = sum(int(t.get("duration_minutes") or 0) for t in tasks)
    remaining_minutes = sum(int(t.get("duration_minutes") or 0) for t in remaining)

    facts: List[str] = []
    if total:
        facts.append(f"今日排期共 {total} 项（已完成 {len(done)} 项，待推进 {len(remaining)} 项）")
    if actual_minutes > 0:
        facts.append(f"当日实际记录专注 {actual_minutes} 分钟（共 {len(exec_logs)} 段）")
    if deferred:
        facts.append(f"当日有 {len(deferred)} 项任务延期")
    if interrupted:
        facts.append(f"当日有 {len(interrupted)} 项任务被打断")

    # Gentle, strictly non-diagnostic hypotheses (only when user allows behavioral inference)
    behavior_enabled = bool(_db_mod.db.get_setting("life_state_behavior_inference_enabled", True))
    hypotheses: List[str] = []
    if behavior_enabled:
        if len(deferred) + len(interrupted) >= 2:
            hypotheses.append(
                "推测（仅供参考）：多次延期或中断可能与任务估时偏紧、外部打断或当前认知负荷较高有关，可结合你的真实感受决定是否调轻排期。"
            )
        elif remaining_minutes >= 300:
            hypotheses.append(
                f"推测（仅供参考）：今日剩余待推进时长约 {round(remaining_minutes / 60, 1)} 小时，密度偏高，建议留意中途休息与缓冲。"
            )

    return {
        "date": target_date,
        "total_tasks": total,
        "completed_tasks": len(done),
        "deferred_tasks": len(deferred),
        "interrupted_tasks": len(interrupted),
        "remaining_tasks": len(remaining),
        "planned_minutes": planned_minutes,
        "remaining_minutes": remaining_minutes,
        "actual_minutes": actual_minutes,
        "execution_segments": len(exec_logs),
        "facts": facts,
        "hypotheses": hypotheses,
        "behavior_inference_enabled": behavior_enabled,
        "remaining_task_items": remaining,
    }


def summarize_log_compact(log: Dict[str, Any]) -> str:
    """Build a crisp, low-density human-readable summary of a single state log."""
    parts: List[str] = []
    for dim in ("energy", "focus", "recovery", "stress", "fulfillment"):
        v = log.get(dim)
        if v is not None:
            lbl = DIMENSION_LABELS[dim]
            word = STRESS_SHORT_LABELS[v] if dim == "stress" else SCALE_SHORT_LABELS[v]
            parts.append(f"{lbl}{word}({v}/5)")
    moods = log.get("mood_tags") or []
    if moods:
        parts.append("情绪:" + "·".join(moods[:2]))
    wishes = log.get("wishes") or []
    if wishes:
        parts.append("意愿:" + "、".join(wishes[:2]))
    if not parts and log.get("raw_text"):
        txt = str(log["raw_text"]).strip()
        return txt[:36] + ("…" if len(txt) > 36 else "")
    return " · ".join(parts) if parts else "已记录感受"


def build_state_context_for_prompt(target_date: Optional[str] = None, lookback_days: int = 7) -> Dict[str, Any]:
    """Build a structured, fact-vs-inference-separated state context for Planners & Reviews."""
    tz_name = _db_mod.db.get_setting("timezone", "Asia/Shanghai")
    local_now = get_local_now(tz_name)
    t_date = (target_date or "").strip()[:10] or local_now.strftime("%Y-%m-%d")
    try:
        anchor = date.fromisoformat(t_date)
    except ValueError:
        anchor = local_now.date()
        t_date = anchor.isoformat()
    start_d = (anchor - timedelta(days=max(1, lookback_days) - 1)).isoformat()

    recent_logs = list_life_state_logs(start_date=start_d, end_date=t_date, limit=60)
    today_logs = [x for x in recent_logs if x["record_date"] == t_date]
    latest_today = today_logs[0] if today_logs else None
    behavior = collect_daily_behavior_facts(t_date)

    # Multi-day trends (explicitly preserve data gaps; never interpolate missing days!)
    by_day: Dict[str, List[Dict[str, Any]]] = {}
    for lg in recent_logs:
        by_day.setdefault(lg["record_date"], []).append(lg)

    recorded_days = len(by_day)
    low_recovery_days = 0
    high_stress_days = 0
    low_energy_days = 0
    for d_logs in by_day.values():
        if any((x.get("recovery") is not None and x["recovery"] <= 2) for x in d_logs):
            low_recovery_days += 1
        if any((x.get("stress") is not None and x["stress"] >= 4) for x in d_logs):
            high_stress_days += 1
        if any((x.get("energy") is not None and x["energy"] <= 2) for x in d_logs):
            low_energy_days += 1

    wishes_today: List[str] = []
    constraints_today: List[str] = []
    for lg in reversed(today_logs):
        wishes_today.extend(lg.get("wishes") or [])
        constraints_today.extend(lg.get("constraints") or [])
    wishes_today = _normalize_str_list(wishes_today, max_items=6, max_len=40)
    constraints_today = _normalize_str_list(constraints_today, max_items=6, max_len=50)

    # Latest known non-null value for each dimension within today (never cross-day guessed)
    effective_today: Dict[str, Any] = {dim: None for dim in NUMERIC_DIMENSIONS}
    effective_prov: Dict[str, str] = {}
    for lg in today_logs:  # newest first
        p_map = lg.get("field_provenance") or {}
        for dim in NUMERIC_DIMENSIONS:
            if effective_today[dim] is None and lg.get(dim) is not None:
                effective_today[dim] = lg[dim]
                effective_prov[dim] = str(p_map.get(dim) or "explicit")

    missing_dims = [DIMENSION_LABELS[d] for d in NUMERIC_DIMENSIONS if effective_today[d] is None]
    has_today_state = bool(today_logs)

    # Build concise human-readable summary for LLM prompt injection
    lines: List[str] = []
    if latest_today:
        lines.append(f"当日最新主动状态（{latest_today['recorded_at'][11:16]}）：{summarize_log_compact(latest_today)}")
        if latest_today.get("raw_text"):
            lines.append(f"用户原话：「{latest_today['raw_text']}」")
        inferred_dims = [DIMENSION_LABELS[k] for k, v in effective_prov.items() if v == "inferred"]
        if inferred_dims:
            lines.append(f"其中属于系统推测（非直接自述）的维度：{', '.join(inferred_dims)}")
    else:
        lines.append("当日尚无主动状态记录（未知状态，严禁臆测为正常或低谷，保持常规稳健排期即可）。")

    if wishes_today:
        lines.append(f"用户当下明确意愿：{', '.join(wishes_today)}（在负荷可控时优先保留）。")
    if constraints_today:
        lines.append(f"用户临时限制：{', '.join(constraints_today)}（作为硬约束遵守）。")
    if recorded_days >= 2:
        trend_bits = [f"近 {lookback_days} 天共记录 {recorded_days} 天（其余 {lookback_days - recorded_days} 天无记录）"]
        if low_recovery_days >= 2:
            trend_bits.append(f"其中 {low_recovery_days} 天出现恢复偏低")
        if high_stress_days >= 2:
            trend_bits.append(f"其中 {high_stress_days} 天出现压力偏大")
        if low_energy_days >= 2:
            trend_bits.append(f"其中 {low_energy_days} 天出现精力偏低")
        lines.append("近期趋势事实：" + "，".join(trend_bits) + "。")
    if behavior["facts"]:
        lines.append("客观执行事实：" + "；".join(behavior["facts"]) + "。")

    return {
        "target_date": t_date,
        "has_today_state": has_today_state,
        "today_logs": today_logs,
        "latest_today": latest_today,
        "effective_today": effective_today,
        "effective_provenance": effective_prov,
        "missing_dimensions": missing_dims,
        "wishes_today": wishes_today,
        "constraints_today": constraints_today,
        "recent_7d": {
            "start_date": start_d,
            "end_date": t_date,
            "recorded_days": recorded_days,
            "total_logs": len(recent_logs),
            "low_recovery_days": low_recovery_days,
            "high_stress_days": high_stress_days,
            "low_energy_days": low_energy_days,
            "logs": recent_logs,
        },
        "behavior_facts": behavior,
        "prompt_text": "\n".join(lines),
    }


def get_life_state_overview(target_date: Optional[str] = None, days: int = 7) -> Dict[str, Any]:
    """Full overview payload for Today lightweight strip & dedicated Life State page."""
    from backend.services.life_state_decision import evaluate_life_state_strategy, list_state_decision_audits

    ctx = build_state_context_for_prompt(target_date=target_date, lookback_days=days)
    t_date = ctx["target_date"]
    anchor = date.fromisoformat(t_date)
    start_d = (anchor - timedelta(days=max(1, days) - 1)).isoformat()

    # Build day-by-day 7-day series with explicit NULLs (never filled with 3!)
    logs_by_day: Dict[str, List[Dict[str, Any]]] = {}
    for lg in ctx["recent_7d"]["logs"]:
        logs_by_day.setdefault(lg["record_date"], []).append(lg)

    # Also gather daily task facts & actual execution minutes for juxtaposition
    exec_logs_range = list_execution_logs_by_range(start_d, t_date)
    exec_mins_by_day: Dict[str, int] = {}
    for el in exec_logs_range:
        ed = el.get("execution_date") or ""
        if ed:
            exec_mins_by_day[ed] = exec_mins_by_day.get(ed, 0) + int(el.get("duration_minutes") or 0)

    with _db_mod.db.session() as conn:
        t_rows = conn.execute(
            """
            SELECT scheduled_date, status FROM tasks
            WHERE scheduled_date >= ? AND scheduled_date <= ? AND deleted_at = '' AND status != 'cancelled'
            """,
            (start_d, t_date),
        ).fetchall()
    task_stats_by_day: Dict[str, Dict[str, int]] = {}
    for tr in t_rows:
        sd = str(tr["scheduled_date"] or "")
        st = str(tr["status"] or "todo")
        bucket = task_stats_by_day.setdefault(sd, {"total": 0, "done": 0, "deferred": 0, "interrupted": 0})
        bucket["total"] += 1
        if st in ("done", "deferred_done"):
            bucket["done"] += 1
        elif st == "deferred":
            bucket["deferred"] += 1
        elif st == "interrupted":
            bucket["interrupted"] += 1

    daily_series: List[Dict[str, Any]] = []
    for i in range(days):
        d_str = (anchor - timedelta(days=days - 1 - i)).isoformat()
        d_logs = logs_by_day.get(d_str, [])
        dim_avgs: Dict[str, Optional[float]] = {}
        for dim in NUMERIC_DIMENSIONS:
            vals = [x[dim] for x in d_logs if x.get(dim) is not None]
            dim_avgs[dim] = round(sum(vals) / len(vals), 1) if vals else None
        moods: List[str] = []
        for x in d_logs:
            moods.extend(x.get("mood_tags") or [])
        tstat = task_stats_by_day.get(d_str, {"total": 0, "done": 0, "deferred": 0, "interrupted": 0})
        daily_series.append(
            {
                "date": d_str,
                "logs_count": len(d_logs),
                "has_state": len(d_logs) > 0,
                **dim_avgs,
                "mood_tags": _normalize_str_list(moods, max_items=3, max_len=20),
                "latest_summary": summarize_log_compact(d_logs[0]) if d_logs else "",
                "tasks_total": tstat["total"],
                "tasks_done": tstat["done"],
                "tasks_deferred": tstat["deferred"],
                "tasks_interrupted": tstat["interrupted"],
                "actual_minutes": exec_mins_by_day.get(d_str, 0),
            }
        )

    strategy = evaluate_life_state_strategy(target_date=t_date, state_ctx=ctx)
    audits = list_state_decision_audits(limit=20)

    # Narrative summary (trends & explanations first, NO single health score!)
    narrative_points: List[str] = []
    rec_days = ctx["recent_7d"]["recorded_days"]
    if rec_days == 0:
        narrative_points.append(f"近 {days} 天尚未记录生活状态，你可以随时在对话或快捷入口说一句当前感受（完全可选）。")
    else:
        narrative_points.append(f"近 {days} 天中你在 {rec_days} 天里留下了状态记录（其余 {days - rec_days} 天保持未知，不做填补）。")
        if ctx["recent_7d"]["low_recovery_days"] >= 2:
            narrative_points.append(
                f"值得留意：近 {days} 天内有 {ctx['recent_7d']['low_recovery_days']} 天出现恢复偏低，建议适当留白与保护休息时间。"
            )
        if ctx["recent_7d"]["high_stress_days"] >= 2:
            narrative_points.append(
                f"值得留意：近 {days} 天内有 {ctx['recent_7d']['high_stress_days']} 天感到压力偏大，排期时可优先保核心并增加任务间缓冲。"
            )

    return {
        "target_date": t_date,
        "has_today_state": ctx["has_today_state"],
        "latest_today": ctx["latest_today"],
        "latest_summary": summarize_log_compact(ctx["latest_today"]) if ctx["latest_today"] else "",
        "today_logs": ctx["today_logs"],
        "effective_today": ctx["effective_today"],
        "effective_provenance": ctx["effective_provenance"],
        "missing_dimensions": ctx["missing_dimensions"],
        "wishes_today": ctx["wishes_today"],
        "constraints_today": ctx["constraints_today"],
        "behavior_facts": ctx["behavior_facts"],
        "behavior_inference_enabled": bool(_db_mod.db.get_setting("life_state_behavior_inference_enabled", True)),
        "strategy": strategy,
        "daily_series": daily_series,
        "narrative_points": narrative_points,
        "recent_audits": audits,
        "preset_mood_tags": list(PRESET_MOOD_TAGS),
    }
