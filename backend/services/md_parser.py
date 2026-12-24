"""Deterministic Markdown Pre-Parser, Chunking Engine & Rule-Based Extractor for Clotho.

Handles:
- Standard Markdown / Obsidian notes (YAML frontmatter, # headings, - [ ] / - [x] tasks, #tags, DDL, durations)
- Pandoc-formatted long planning docs (e.g. `Clotho_2027_Annual_Goals_and_Schedule.md` with multiline dashed tables,
  `G1｜...` numbered objective sections, quarterly milestone tables, weekly/daily schedule tables, life constraints).
- Zero external heavy dependencies; gracefully serves both as Stage-1 pre-parser before LLM AND as an offline/zero-token fallback.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

from backend.services.sop_utils import format_hhmm, normalize_kr_weights, parse_hhmm

_GOAL_HEADING_RE = re.compile(
    r"^(?:(?:G|O)\s*(\d+)|目标\s*(\d+))\s*[｜|：:\-—.\s]\s*(.+)$",
    re.IGNORECASE,
)

_TIME_RANGE_RE = re.compile(
    r"(\d{1,2}\s*[:：]\s*\d{2})\s*(?:--|-|~|～|—|–|至|到)\s*(\d{1,2}\s*[:：]\s*\d{2})"
)

_DATE_ISO_RE = re.compile(r"\b(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\b")
_YEAR_RE = re.compile(r"(20[2-9]\d)\s*(?:年|年度)?")
_WEEK_KEY_RE = re.compile(r"(20[2-9]\d)-W([0-5]\d)", re.IGNORECASE)
_MONTH_KEY_RE = re.compile(r"(20[2-9]\d)-(0[1-9]|1[0-2])")

_DURATION_HOURS_RE = re.compile(r"(?:约|预计|耗时|时长)?\s*(\d+(?:\.\d+)?)\s*(?:小时|h|hr|hrs)\b", re.IGNORECASE)
_DURATION_MINS_RE = re.compile(r"(?:约|预计|耗时|时长)?\s*(\d+)\s*(?:分钟|min|mins|m)\b", re.IGNORECASE)
_INLINE_TAG_RE = re.compile(r"(?:^|\s)#([\u4e00-\u9fa5A-Za-z0-9_-]{1,16})")

_WEEKDAY_TO_NUM = {
    "周一": 1, "星期一": 1,
    "周二": 2, "星期二": 2,
    "周三": 3, "星期三": 3,
    "周四": 4, "星期四": 4,
    "周五": 5, "星期五": 5,
    "周六": 6, "星期六": 6,
    "周日": 7, "周天": 7, "星期日": 7, "星期天": 7,
}


def _clean_md_inline(text: str) -> str:
    s = str(text or "").strip()
    s = re.sub(r"\\$", "", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _parse_yaml_frontmatter(raw: str) -> Tuple[Dict[str, Any], str]:
    text = raw.lstrip("\ufeff")
    if not text.startswith("---\n") and not text.startswith("---\r\n"):
        return {}, text
    lines = text.splitlines()
    end_idx = -1
    for i in range(1, min(len(lines), 60)):
        if lines[i].strip() in ("---", "..."):
            end_idx = i
            break
    if end_idx == -1:
        return {}, text
    meta: Dict[str, Any] = {}
    for ln in lines[1:end_idx]:
        if ":" not in ln:
            continue
        k, v = ln.split(":", 1)
        k = k.strip().lower()
        v = v.strip().strip('"').strip("'")
        if k:
            if v.startswith("[") and v.endswith("]"):
                meta[k] = [x.strip().strip('"').strip("'") for x in v[1:-1].split(",") if x.strip()]
            else:
                meta[k] = v
    body = "\n".join(lines[end_idx + 1 :])
    return meta, body


def _parse_bold_metadata(text: str) -> Dict[str, str]:
    """Parse Pandoc/Notion-style top bold metadata lines like `**规划年度：** 2027`."""
    meta: Dict[str, str] = {}
    for ln in text.splitlines()[:35]:
        m = re.match(r"^\s*\*\*([^*：:]+)[：:]\*\*\s*(.+?)\s*\\?$", ln.strip())
        if not m:
            m = re.match(r"^\s*\*\*([^*]+)\*\*\s*[：:]\s*(.+?)\s*\\?$", ln.strip())
        if m:
            k = m.group(1).strip()
            v = _clean_md_inline(m.group(2))
            if k and v:
                meta[k] = v
    return meta


def _slice_by_display_cols(raw_line: str, col_spans: List[Tuple[int, int]]) -> List[str]:
    """Slice a Pandoc table line using visual display column offsets (CJK wide chars = width 2)."""
    col_starts = [cs for cs, _ in col_spans]
    n_cols = len(col_starts)
    buckets: List[List[str]] = [[] for _ in range(n_cols)]
    disp_pos = 0
    for ch in raw_line:
        w = 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1
        # Assign char to the rightmost column whose start <= disp_pos
        col_idx = 0
        for ci in range(n_cols):
            if disp_pos >= col_starts[ci]:
                col_idx = ci
            else:
                break
        buckets[col_idx].append(ch)
        disp_pos += w
    return ["".join(b).strip() for b in buckets]


def _parse_tables_in_lines(lines: List[str]) -> List[Dict[str, Any]]:
    """Parse both GFM pipe tables and Pandoc dashed/multiline tables cleanly."""
    tables: List[Dict[str, Any]] = []
    n = len(lines)
    i = 0

    while i < n:
        ln = lines[i]
        stripped = ln.strip()

        # 1. GFM pipe table: | h1 | h2 | \n | --- | --- |
        if stripped.startswith("|") and stripped.endswith("|") and i + 1 < n:
            nxt = lines[i + 1].strip()
            if nxt.startswith("|") and re.match(r"^\|[\s:|\-]+\|$", nxt):
                headers = [_clean_md_inline(c) for c in stripped.strip("|").split("|")]
                rows: List[Dict[str, str]] = []
                i += 2
                while i < n and lines[i].strip().startswith("|") and lines[i].strip().endswith("|"):
                    cells = [_clean_md_inline(c) for c in lines[i].strip().strip("|").split("|")]
                    if any(cells):
                        row_dict = {headers[idx] if idx < len(headers) else f"col{idx}": cells[idx] if idx < len(cells) else "" for idx in range(len(headers))}
                        rows.append(row_dict)
                    i += 1
                if headers and rows:
                    tables.append({"headers": headers, "rows": rows})
                continue

        # 2. Pandoc multiline table: starts with `  ------...` border, header line(s), column-dashed separator `--- ---`, rows, closing `------`
        if re.match(r"^\s*-{10,}\s*$", ln) and i + 2 < n:
            # Find column separator line within next 4 lines
            sep_idx = -1
            for k in range(i + 1, min(n, i + 6)):
                if re.match(r"^\s*-{2,}(?:\s+-{2,})+\s*$", lines[k]):
                    sep_idx = k
                    break
            if sep_idx != -1:
                sep_line = lines[sep_idx]
                col_spans = [(m.start(), m.end()) for m in re.finditer(r"-{2,}", sep_line)]
                if len(col_spans) >= 2:
                    header_parts = [""] * len(col_spans)
                    for hk in range(i + 1, sep_idx):
                        parts = _slice_by_display_cols(lines[hk], col_spans)
                        for ci, p in enumerate(parts):
                            if p:
                                header_parts[ci] = (header_parts[ci] + " " + p).strip()
                    headers = [_clean_md_inline(h) for h in header_parts]

                    rows = []
                    cur_cells: Optional[List[str]] = None
                    j = sep_idx + 1
                    while j < n:
                        rln = lines[j]
                        if re.match(r"^\s*-{10,}\s*$", rln):
                            j += 1
                            break
                        if not rln.strip():
                            if cur_cells and any(cur_cells):
                                rows.append({headers[ci]: _clean_md_inline(cur_cells[ci]) for ci in range(len(headers))})
                                cur_cells = None
                            j += 1
                            continue
                        parts = _slice_by_display_cols(rln, col_spans)
                        if cur_cells is None:
                            cur_cells = parts
                        else:
                            for ci, p in enumerate(parts):
                                if p:
                                    sep_ch = "" if re.search(r"[\u4e00-\u9fa5]$", cur_cells[ci]) and re.match(r"^[\u4e00-\u9fa5]", p) else " "
                                    cur_cells[ci] = (cur_cells[ci] + sep_ch + p).strip()
                        j += 1
                    if cur_cells and any(cur_cells):
                        rows.append({headers[ci]: _clean_md_inline(cur_cells[ci]) for ci in range(len(headers))})
                    if headers and rows:
                        tables.append({"headers": headers, "rows": rows})
                    i = j
                    continue

        # 3. Pandoc simple table: header line followed immediately by `--- ---` separator (no top border)
        if i + 1 < n and re.match(r"^\s*-{2,}(?:\s+-{2,})+\s*$", lines[i + 1]) and not re.match(r"^\s*-{4,}\s*$", ln):
            sep_line = lines[i + 1]
            col_spans = [(m.start(), m.end()) for m in re.finditer(r"-{2,}", sep_line)]
            if len(col_spans) >= 2:
                headers = [_clean_md_inline(c) for c in _slice_by_display_cols(ln, col_spans)]
                rows = []
                j = i + 2
                while j < n and lines[j].strip() and not re.match(r"^\s*-{6,}\s*$", lines[j]):
                    cells = [_clean_md_inline(c) for c in _slice_by_display_cols(lines[j], col_spans)]
                    if any(cells):
                        rows.append({headers[ci]: cells[ci] if ci < len(cells) else "" for ci in range(len(headers))})
                    j += 1
                if headers and rows:
                    tables.append({"headers": headers, "rows": rows})
                i = j
                continue

        i += 1

    return tables


def _extract_bullets_and_checkboxes(lines: List[str]) -> Tuple[List[str], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Extract clean bullets, unchecked `- [ ]` todos, and checked `- [x]` already-done items."""
    bullets: List[str] = []
    todos: List[Dict[str, Any]] = []
    done_items: List[Dict[str, Any]] = []

    cur_kind: Optional[str] = None
    cur_text = ""

    def _flush() -> None:
        nonlocal cur_kind, cur_text
        txt = _clean_md_inline(cur_text)
        if not txt or not cur_kind:
            cur_kind = None
            cur_text = ""
            return
        if cur_kind == "todo":
            todos.append({"text": txt})
        elif cur_kind == "done":
            done_items.append({"text": txt})
        else:
            bullets.append(txt)
        cur_kind = None
        cur_text = ""

    for ln in lines:
        s = ln.rstrip()
        if not s.strip() or re.match(r"^\s*-{6,}\s*$", s):
            _flush()
            continue
        m_cb = re.match(r"^\s*[-*+]\s+\[([ xX✓✔])\]\s+(.+)$", s)
        if m_cb:
            _flush()
            mark = m_cb.group(1).strip()
            cur_kind = "done" if mark else "todo"
            cur_text = m_cb.group(2).strip()
            continue
        m_bul = re.match(r"^\s*(?:[-*+]|\d+[.)])\s+(.+)$", s)
        if m_bul:
            _flush()
            cur_kind = "bullet"
            cur_text = m_bul.group(1).strip()
            continue
        # Handle inline pandoc sub-bullets like `**内容方向** - B 站：... - 小红书：...`
        if cur_kind and (ln.startswith("  ") or ln.startswith("\t") or not ln.startswith("#")):
            # Append continuation line cleanly
            if not re.match(r"^\s*>", s) and not re.match(r"^\s*\|", s):
                sep_ch = "" if re.search(r"[\u4e00-\u9fa5]$", cur_text) and re.match(r"^[\u4e00-\u9fa5]", s.strip()) else " "
                cur_text = (cur_text + sep_ch + s.strip()).strip()
                continue
        _flush()
    _flush()
    return bullets, todos, done_items


def parse_markdown_ast(raw_text: str, filename: str = "document.md") -> Dict[str, Any]:
    """Parse a Markdown document into frontmatter, bold metadata, heading tree sections, tables, and checkboxes."""
    frontmatter, body = _parse_yaml_frontmatter(raw_text)
    bold_meta = _parse_bold_metadata(body)
    lines = body.splitlines()

    doc_title = str(frontmatter.get("title") or "").strip()
    sections: List[Dict[str, Any]] = []
    heading_stack: List[Tuple[int, str]] = []
    cur_sec: Optional[Dict[str, Any]] = None
    in_code_fence = False

    def _finalize_sec(sec: Optional[Dict[str, Any]]) -> None:
        if not sec:
            return
        sec_lines = sec.pop("_lines", [])
        sec["raw_text"] = "\n".join(sec_lines).strip()
        sec["tables"] = _parse_tables_in_lines(sec_lines)
        bullets, todos, done_items = _extract_bullets_and_checkboxes(sec_lines)
        sec["bullets"] = bullets
        sec["todos"] = todos
        sec["done_items"] = done_items
        sections.append(sec)

    preamble_lines: List[str] = []
    for idx, ln in enumerate(lines, start=1):
        if ln.strip().startswith("```"):
            in_code_fence = not in_code_fence
        m_h = None if in_code_fence else re.match(r"^(#{1,4})\s+(.+?)\s*#*$", ln.strip())
        if m_h:
            if cur_sec is not None:
                _finalize_sec(cur_sec)
            elif preamble_lines:
                _finalize_sec(
                    {
                        "level": 0,
                        "title": "文档前言",
                        "path": filename,
                        "start_line": 1,
                        "_lines": preamble_lines,
                    }
                )
                preamble_lines = []
            lvl = len(m_h.group(1))
            htitle = _clean_md_inline(m_h.group(2))
            if lvl == 1 and not doc_title:
                doc_title = htitle
            while heading_stack and heading_stack[-1][0] >= lvl:
                heading_stack.pop()
            heading_stack.append((lvl, htitle))
            path_str = " > ".join(h for _, h in heading_stack)
            cur_sec = {
                "level": lvl,
                "title": htitle,
                "path": path_str,
                "start_line": idx,
                "filename": filename,
                "_lines": [],
            }
        else:
            if cur_sec is not None:
                cur_sec["_lines"].append(ln)
            else:
                preamble_lines.append(ln)

    if cur_sec is not None:
        _finalize_sec(cur_sec)
    elif preamble_lines:
        _finalize_sec(
            {
                "level": 0,
                "title": doc_title or filename,
                "path": filename,
                "start_line": 1,
                "filename": filename,
                "_lines": preamble_lines,
            }
        )

    # Infer default period_key (e.g. '2027' from `**规划年度：** 2027` or title `2027 年度目标`)
    detected_period = ""
    for candidate_src in (
        str(frontmatter.get("period_key") or frontmatter.get("year") or ""),
        bold_meta.get("规划年度", ""),
        bold_meta.get("周期", ""),
        doc_title,
        filename,
    ):
        if not candidate_src:
            continue
        mw = _WEEK_KEY_RE.search(candidate_src)
        if mw:
            detected_period = f"{mw.group(1)}-W{mw.group(2)}"
            break
        mm = _MONTH_KEY_RE.search(candidate_src)
        if mm:
            detected_period = f"{mm.group(1)}-{mm.group(2)}"
            break
        my = _YEAR_RE.search(candidate_src)
        if my:
            detected_period = my.group(1)
            break

    outline = [f"{'  ' * max(0, s['level'] - 1)}- {s['title']}" for s in sections if s["level"] > 0]

    return {
        "filename": filename,
        "title": doc_title or filename.rsplit(".", 1)[0],
        "frontmatter": frontmatter,
        "bold_meta": bold_meta,
        "detected_period": detected_period,
        "outline": "\n".join(outline[:80]),
        "sections": sections,
        "char_count": len(raw_text),
    }


def chunk_markdown_for_llm(docs: List[Dict[str, Any]], max_chunk_chars: int = 3800) -> Tuple[str, List[Dict[str, Any]]]:
    """Pack parsed Markdown documents into heading-aware chunks with shared global outline."""
    outlines = []
    for d in docs:
        outlines.append(f"【文档：{d['filename']}｜{d['title']}】\n{d['outline']}")
    global_outline = "\n\n".join(outlines)

    chunks: List[Dict[str, Any]] = []
    buf_parts: List[str] = []
    buf_len = 0
    buf_sections: List[str] = []

    def _flush() -> None:
        nonlocal buf_parts, buf_len, buf_sections
        if not buf_parts:
            return
        chunks.append(
            {
                "index": len(chunks) + 1,
                "sections": list(buf_sections),
                "content": "\n\n".join(buf_parts),
            }
        )
        buf_parts = []
        buf_len = 0
        buf_sections = []

    for d in docs:
        for sec in d["sections"]:
            prefix = "#" * max(1, sec["level"]) if sec["level"] > 0 else "##"
            block = f"{prefix} {sec['title']}  [来源: {sec['path']}]\n{sec['raw_text']}".strip()
            if buf_len + len(block) > max_chunk_chars and buf_parts:
                _flush()
            if len(block) > max_chunk_chars:
                # Split oversized section by paragraphs cleanly
                paras = block.split("\n\n")
                for p in paras:
                    if buf_len + len(p) > max_chunk_chars and buf_parts:
                        _flush()
                    buf_parts.append(p)
                    buf_len += len(p) + 2
                    if sec["path"] not in buf_sections:
                        buf_sections.append(sec["path"])
            else:
                buf_parts.append(block)
                buf_len += len(block) + 2
                buf_sections.append(sec["path"])
    _flush()
    return global_outline, chunks


def _infer_concise_tag(title: str, desc: str = "") -> str:
    txt = f"{title} {desc}"
    rules = [
        (("画风", "绘画", "速写", "插画", "临摹"), "画风与绘画"),
        (("世界观", "OC", "角色", "故事"), "世界观与OC"),
        (("B 站", "B站", "小红书", "手工视频", "变现", "运营"), "内容运营"),
        (("每日创作", "创作与发布", "作品集", "创作习惯"), "日常创作"),
        (("健康", "睡眠", "月经", "身体", "健身", "运动", "舞蹈"), "健康与作息"),
        (("商业", "Rework", "商业模式", "产品"), "商业学习"),
        (("兴趣", "爱好", "探索"), "兴趣探索"),
        (("英语", "外语", "口语", "雅思", "托福"), "语言学习"),
        (("编程", "代码", "架构", "Python", "前端", "后端", "AI"), "技术进阶"),
        (("阅读", "读书", "书单"), "阅读输入"),
        (("理财", "财务", "存钱", "副业"), "财务管理"),
    ]
    for kws, tag in rules:
        if any(k.lower() in txt.lower() for k in kws):
            return tag
    # Fallback: pick clean first 2-6 Chinese chars from title
    m_cn = re.findall(r"[\u4e00-\u9fa5]{2,6}", title)
    if m_cn:
        cand = m_cn[0]
        for strip_prefix in ("建立", "完成", "推进", "维护", "培养", "学习", "运营", "设计", "提升"):
            if cand.startswith(strip_prefix) and len(cand) > len(strip_prefix) + 1:
                cand = cand[len(strip_prefix):]
        return cand[:6]
    return "核心方向"


def _parse_inline_task_attrs(text: str, default_period: str = "") -> Dict[str, Any]:
    clean = text
    # Extract #tags
    tags = _INLINE_TAG_RE.findall(clean)
    clean = _INLINE_TAG_RE.sub("", clean).strip()

    # Extract priority
    priority = "P1"
    if re.search(r"\bP0\b|\[高\]|必须|核心|紧急", clean, re.IGNORECASE):
        priority = "P0"
    elif re.search(r"\bP2\b|\[低\]|可选|尝试", clean, re.IGNORECASE):
        priority = "P2"
    clean = re.sub(r"\bP[012]\b", "", clean, flags=re.IGNORECASE).strip()

    # Extract time range
    start_time = ""
    end_time = ""
    duration = 45
    mt = _TIME_RANGE_RE.search(clean)
    if mt:
        s_m = parse_hhmm(mt.group(1).replace("：", ":").replace(" ", ""))
        e_m = parse_hhmm(mt.group(2).replace("：", ":").replace(" ", ""))
        if s_m is not None and e_m is not None and e_m > s_m:
            start_time = format_hhmm(s_m)
            end_time = format_hhmm(e_m)
            duration = max(15, min(360, e_m - s_m))

    # Extract explicit duration if no time range
    if not start_time:
        mh = _DURATION_HOURS_RE.search(clean)
        mm = _DURATION_MINS_RE.search(clean)
        if mh:
            duration = max(15, min(360, int(round(float(mh.group(1)) * 60))))
        elif mm:
            duration = max(15, min(360, int(mm.group(1))))

    # Extract ISO date (as due_date or scheduled_date)
    due_date = ""
    md = _DATE_ISO_RE.search(clean)
    if md:
        due_date = f"{int(md.group(1)):04d}-{int(md.group(2)):02d}-{int(md.group(3)):02d}"

    return {
        "title": _clean_md_inline(clean)[:140],
        "priority": priority,
        "start_time": start_time,
        "end_time": end_time,
        "duration_minutes": duration,
        "due_date": due_date,
        "tags": tags,
    }


def rule_parse_markdown(
    docs: List[Dict[str, Any]],
    *,
    default_period_key: str = "",
    import_scope: str = "all",
    fallback_year: str = "2027",
) -> Dict[str, Any]:
    """Deterministic high-accuracy Markdown extractor (works offline & handles structured annual/weekly docs like Clotho 2027 MD)."""
    goals: List[Dict[str, Any]] = []
    plan_drafts: List[Dict[str, Any]] = []
    tasks: List[Dict[str, Any]] = []
    memory_suggestions: List[Dict[str, Any]] = []
    already_done: List[Dict[str, Any]] = []
    profile_suggestion: Dict[str, Any] = {}

    eff_period = (default_period_key or "").strip()
    if not eff_period:
        for d in docs:
            if d.get("detected_period"):
                eff_period = d["detected_period"]
                break
    if not eff_period:
        eff_period = fallback_year

    default_goal_level = "week" if "-W" in eff_period.upper() else ("month" if re.match(r"^\d{4}-\d{2}$", eff_period) else "year")
    doc_titles = [d["title"] for d in docs if d.get("title")]

    # Pass 1: Extract global profile hints from bold metadata
    for d in docs:
        bm = d.get("bold_meta") or {}
        for k, v in bm.items():
            if "工作时间上限" in k or "主动工作" in k:
                mh = _DURATION_HOURS_RE.search(v)
                if mh:
                    profile_suggestion["daily_active_work_hours"] = float(mh.group(1))

    # Pass 2: Walk sections with parent grouping (e.g. `## G1｜...` owns its following `###` sub-sections!)
    goal_counter = 0
    draft_counter = 0
    task_counter = 0

    for d in docs:
        secs = d["sections"]
        # Map each section index -> owning G1/O1 goal section index
        idx = 0
        while idx < len(secs):
            sec = secs[idx]
            htitle = sec["title"]
            hlvl = sec["level"]

            # Collect already-completed checkboxes everywhere
            for dn in sec.get("done_items") or []:
                already_done.append({"title": dn["text"], "source_section": sec["path"]})

            # Case A: Explicit coded Objective section (`## G1｜...`, `## O1：...`, `## 目标 1：...`)
            m_goal = _GOAL_HEADING_RE.match(htitle)
            if m_goal and hlvl <= 3:
                goal_title = _clean_md_inline(m_goal.group(3))
                # Gather immediate child sub-sections (level > hlvl until next heading <= hlvl)
                sub_secs = []
                j = idx + 1
                while j < len(secs) and secs[j]["level"] > hlvl:
                    sub_secs.append(secs[j])
                    for dn in secs[j].get("done_items") or []:
                        already_done.append({"title": dn["text"], "source_section": secs[j]["path"]})
                    j += 1

                # Goal description from `**目标描述：**` or first paragraph
                desc_m = re.search(r"\*\*目标描述[：:]\*\*\s*(.+?)(?:\n\n|\Z)", sec["raw_text"], re.S)
                goal_desc = _clean_md_inline(desc_m.group(1)) if desc_m else _clean_md_inline(sec["raw_text"][:260])
                tag = _infer_concise_tag(goal_title, goal_desc)

                krs: List[Dict[str, Any]] = []
                # Prefer quarterly/stage table (`建议阶段安排` / `阶段安排` / `里程碑`) for KRs
                for sub in sub_secs:
                    if any(kw in sub["title"] for kw in ("阶段", "里程碑", "关键结果", "KR")):
                        for tbl in sub.get("tables") or []:
                            for row in tbl["rows"]:
                                vals = [v for v in row.values() if v]
                                if len(vals) >= 2:
                                    stage = vals[0]
                                    focus = vals[1]
                                    outcome = vals[2] if len(vals) >= 3 else focus
                                    krs.append(
                                        {
                                            "title": f"{stage}：{outcome}" if stage not in outcome else outcome,
                                            "metric_name": stage,
                                            "criteria": focus,
                                            "target_value": 100.0,
                                            "unit": "%",
                                            "weight": 0,
                                            "tag": tag,
                                        }
                                    )
                # Fallback KRs from `目标拆解` bullets if no table found
                if not krs:
                    for sub in sub_secs:
                        if any(kw in sub["title"] for kw in ("拆解", "关键", "方向", "核心")):
                            for b in (sub.get("bullets") or [])[:4]:
                                krs.append(
                                    {
                                        "title": b[:120],
                                        "metric_name": "阶段完成度",
                                        "criteria": b[:120],
                                        "target_value": 100.0,
                                        "unit": "%",
                                        "weight": 0,
                                        "tag": tag,
                                    }
                                )
                            if krs:
                                break
                if not krs:
                    krs.append(
                        {
                            "title": f"按阶段完成「{goal_title}」核心成果",
                            "metric_name": "达成度",
                            "criteria": goal_desc[:100] or "按期交付阶段性成果",
                            "target_value": 100.0,
                            "unit": "%",
                            "weight": 100,
                            "tag": tag,
                        }
                    )

                norm_krs = normalize_kr_weights(krs[:6])
                goal_counter += 1
                g_tmp_id = f"tmp_g{goal_counter}"
                if import_scope in ("all", "goals_only"):
                    goals.append(
                        {
                            "temp_id": g_tmp_id,
                            "parent_temp_id": None,
                            "title": goal_title,
                            "level": default_goal_level,
                            "period_key": eff_period,
                            "tag": tag,
                            "description": goal_desc,
                            "rationale": f"由文档章节「{sec['title']}」独立拆解为单一方向 Objective。",
                            "source_section": sec["path"],
                            "confidence": "high",
                            "selected": True,
                            "key_results": norm_krs,
                        }
                    )

                # Extract explicit concrete action items under this goal (`已明确的学习输入`, unchecked todos, explicit execution steps)
                if import_scope in ("all", "plans_only"):
                    for sub in sub_secs:
                        for td in sub.get("todos") or []:
                            attrs = _parse_inline_task_attrs(td["text"], eff_period)
                            task_counter += 1
                            tasks.append(
                                {
                                    "temp_id": f"tmp_t{task_counter}",
                                    "goal_temp_id": g_tmp_id if import_scope == "all" else None,
                                    "title": attrs["title"],
                                    "description": f"源自 {sub['path']}",
                                    "priority": attrs["priority"],
                                    "task_kind": "goal_advance",
                                    "plan_level": "week",
                                    "scheduled_date": "",
                                    "start_time": attrs["start_time"],
                                    "end_time": attrs["end_time"],
                                    "duration_minutes": attrs["duration_minutes"],
                                    "due_date": attrs["due_date"],
                                    "allow_split": attrs["duration_minutes"] >= 60,
                                    "is_fixed_event": False,
                                    "recurrence_rule": "",
                                    "source_section": sub["path"],
                                    "confidence": "high",
                                    "selected": True,
                                }
                            )
                        if any(kw in sub["title"] for kw in ("学习输入", "待办", "行动", "执行建议")):
                            for b in (sub.get("bullets") or [])[:4]:
                                # Pick concrete actionable bullets (skip meta-principles like `发布不是...`)
                                if any(v in b for v in ("阅读", "完成", "整理", "建立", "练习", "制作", "30", "45", "60")):
                                    attrs = _parse_inline_task_attrs(b, eff_period)
                                    task_counter += 1
                                    tasks.append(
                                        {
                                            "temp_id": f"tmp_t{task_counter}",
                                            "goal_temp_id": g_tmp_id if import_scope == "all" else None,
                                            "title": attrs["title"][:90],
                                            "description": f"围绕「{goal_title}」的常态化执行动作",
                                            "priority": "P1",
                                            "task_kind": "goal_advance",
                                            "plan_level": "week",
                                            "scheduled_date": "",
                                            "start_time": attrs["start_time"],
                                            "end_time": attrs["end_time"],
                                            "duration_minutes": attrs["duration_minutes"],
                                            "due_date": attrs["due_date"],
                                            "allow_split": True,
                                            "is_fixed_event": False,
                                            "recurrence_rule": "daily" if ("每天" in b or "每日" in sub["title"]) else "",
                                            "source_section": sub["path"],
                                            "confidence": "medium",
                                            "selected": True,
                                        }
                                    )
                idx = j
                continue

            # Case B: Quarterly / Annual Macro Rhythm Plan Draft
            if import_scope in ("all", "plans_only") and any(kw in htitle for kw in ("年度节奏", "季度重点", "月度计划", "每周时间安排", "每日时间安排")):
                draft_lvl = "year" if ("年度" in htitle or "季度" in htitle) else ("week" if "每周" in htitle else ("day" if "每日" in htitle else "month"))
                # Collect section + its sub-sections markdown
                md_parts = [f"## {htitle}\n{sec['raw_text']}"]
                sub_secs = []
                j = idx + 1
                while j < len(secs) and secs[j]["level"] > hlvl:
                    sub_secs.append(secs[j])
                    md_parts.append(f"### {secs[j]['title']}\n{secs[j]['raw_text']}")
                    j += 1

                draft_counter += 1
                clean_htitle = re.sub(r"^\d+\.\s*", "", htitle)
                plan_drafts.append(
                    {
                        "temp_id": f"tmp_d{draft_counter}",
                        "title": f"{eff_period} {clean_htitle}"[:40],
                        "level": draft_lvl,
                        "period_key": eff_period if draft_lvl == "year" else "",
                        "summary": f"从文档「{d['title']}」的「{htitle}」章节提炼的{ {'year':'年度','month':'月度','week':'周度','day':'每日'}[draft_lvl] }节奏方案。",
                        "markdown": "\n\n".join(md_parts)[:6000],
                        "source_section": sec["path"],
                        "confidence": "high",
                        "selected": True,
                    }
                )

                # Extract weekly recurring exercise / routine tasks & daily time blocks + profile/memory hints!
                for sub in [sec] + sub_secs:
                    stitle = sub["title"]
                    # Weekly exercise / schedule tables
                    if any(kw in stitle for kw in ("运动安排", "每周结构", "每周安排")):
                        for tbl in sub.get("tables") or []:
                            headers = tbl["headers"]
                            if headers and any("星期" in h for h in headers):
                                work_days_found: List[int] = []
                                rest_days_found: List[int] = []
                                for row in tbl["rows"]:
                                    vals = list(row.values())
                                    if len(vals) < 2:
                                        continue
                                    wd_num = _WEEKDAY_TO_NUM.get(vals[0].strip())
                                    act = vals[1].strip()
                                    if wd_num and "每周结构" in stitle:
                                        if "休息" in act or "探索" in act:
                                            rest_days_found.append(wd_num)
                                        else:
                                            work_days_found.append(wd_num)
                                    elif wd_num and "运动" in stitle and act and "休息" not in act:
                                        task_counter += 1
                                        tasks.append(
                                            {
                                                "temp_id": f"tmp_t{task_counter}",
                                                "goal_temp_id": None,
                                                "title": f"{vals[0].strip()}运动：{act}",
                                                "description": "源自文档每周运动安排参考，优先上午执行并按身体状态微调",
                                                "priority": "P1",
                                                "task_kind": "maintenance",
                                                "plan_level": "week",
                                                "scheduled_date": "",
                                                "start_time": "10:00",
                                                "end_time": "11:30",
                                                "duration_minutes": 90,
                                                "due_date": "",
                                                "allow_split": False,
                                                "is_fixed_event": False,
                                                "recurrence_rule": "weekly",
                                                "preferred_weekday": wd_num,
                                                "source_section": sub["path"],
                                                "confidence": "high",
                                                "selected": True,
                                            }
                                        )
                                if work_days_found:
                                    profile_suggestion["work_days"] = sorted(set(work_days_found))
                                    profile_suggestion["rest_days"] = sorted(set(rest_days_found or [x for x in range(1, 8) if x not in work_days_found]))

                    # Daily time blocks & life constraints
                    if any(kw in stitle for kw in ("约束", "偏好", "原则")):
                        for b in sub.get("bullets") or []:
                            if len(b) >= 6:
                                cat = "habit_constraint"
                                if any(k in b for k in ("上午", "下午", "晚上", "时段", "睡眠", "入睡", "起床")):
                                    cat = "energy_window"
                                elif any(k in b for k in ("早餐", "午餐", "晚餐", "路程", "准备")):
                                    cat = "buffer"
                                memory_suggestions.append(
                                    {
                                        "category": cat,
                                        "rule_text": b[:160],
                                        "trigger_tags": [],
                                        "source_section": sub["path"],
                                        "selected": True,
                                    }
                                )
                            # Detect sleep time / active hours
                            m_sleep = re.search(r"入睡时间[^\d]*(\d{1,2}:\d{2})", b)
                            if m_sleep:
                                profile_suggestion["sleep_time_note"] = m_sleep.group(1)
                            m_wh = re.search(r"主动工作时间[^\d]*(\d+(?:\.\d+)?)\s*小时", b)
                            if m_wh:
                                profile_suggestion["daily_active_work_hours"] = float(m_wh.group(1))

                    if any(kw in stitle for kw in ("每日时间块", "主动工作时间预算")):
                        routines_found: List[Dict[str, Any]] = []
                        deep_wins: List[List[str]] = []
                        for tbl in sub.get("tables") or []:
                            for row in tbl["rows"]:
                                vals = list(row.values())
                                if len(vals) < 2:
                                    continue
                                mt = _TIME_RANGE_RE.search(vals[0])
                                if not mt:
                                    continue
                                s_m = parse_hhmm(mt.group(1).replace("：", ":"))
                                e_m = parse_hhmm(mt.group(2).replace("：", ":"))
                                if s_m is None or e_m is None or e_m <= s_m:
                                    continue
                                s_str, e_str = format_hhmm(s_m), format_hhmm(e_m)
                                label = vals[1] if len(vals) < 3 or "小时" not in vals[1] else vals[2]
                                if any(k in label for k in ("起床", "早餐")) and "wake_time" not in profile_suggestion:
                                    profile_suggestion["wake_time"] = s_str
                                if any(k in label for k in ("早餐", "午餐", "晚餐", "准备午餐", "休息")):
                                    if "睡前" not in label:
                                        routines_found.append({"label": label[:18], "start": s_str, "end": e_str, "days": [1, 2, 3, 4, 5, 6, 7]})
                                if any(k in label for k in ("核心创作", "深度", "内容生产")):
                                    deep_wins.append([s_str, e_str])
                        if routines_found and "life_routines" not in profile_suggestion:
                            profile_suggestion["life_routines"] = routines_found[:6]
                        if deep_wins and "deep_work_windows" not in profile_suggestion:
                            profile_suggestion["deep_work_windows"] = deep_wins[:3]

                idx = j
                continue

            # Case C: Standalone life constraints / planning principles
            if any(kw in htitle for kw in ("规划原则", "生活约束", "作息偏好", "调整原则")):
                for b in (sec.get("bullets") or [])[:6]:
                    if any(k in b for k in ("小时", "熬夜", "睡眠", "上午", "下午", "经期", "恢复", "弹性", "缓冲", "周日")):
                        memory_suggestions.append(
                            {
                                "category": "habit_constraint",
                                "rule_text": b[:160],
                                "trigger_tags": [],
                                "source_section": sec["path"],
                                "selected": True,
                            }
                        )

            # Case D: Generic checkboxes `- [ ]` anywhere in standard notes/todo MDs
            if import_scope in ("all", "plans_only") and sec.get("todos"):
                for td in sec["todos"]:
                    attrs = _parse_inline_task_attrs(td["text"], eff_period)
                    task_counter += 1
                    tasks.append(
                        {
                            "temp_id": f"tmp_t{task_counter}",
                            "goal_temp_id": None,
                            "title": attrs["title"],
                            "description": f"源自 {sec['path']}",
                            "priority": attrs["priority"],
                            "task_kind": "must" if attrs["priority"] == "P0" or attrs["due_date"] else "goal_advance",
                            "plan_level": "day" if attrs["start_time"] else "week",
                            "scheduled_date": attrs["due_date"] if attrs["start_time"] else "",
                            "start_time": attrs["start_time"],
                            "end_time": attrs["end_time"],
                            "duration_minutes": attrs["duration_minutes"],
                            "due_date": attrs["due_date"],
                            "allow_split": attrs["duration_minutes"] >= 60,
                            "is_fixed_event": False,
                            "recurrence_rule": "",
                            "source_section": sec["path"],
                            "confidence": "high",
                            "selected": True,
                        }
                    )

            idx += 1

    # Fallback: if NO explicit G1/O1 goals were found in a generic MD document and goals are requested,
    # promote level-2 sections that have bullets/todos into Goals!
    if import_scope in ("all", "goals_only") and not goals:
        for d in docs:
            for sec in d["sections"]:
                if sec["level"] in (1, 2) and (sec["bullets"] or sec["todos"]) and not any(
                    skip in sec["title"] for skip in ("原则", "复盘", "约束", "前言", "总览", "尚待确认", "判断标准", "管理方式")
                ):
                    goal_counter += 1
                    tag = _infer_concise_tag(sec["title"])
                    items_src = [t["text"] for t in sec["todos"][:4]] or sec["bullets"][:4]
                    krs = normalize_kr_weights(
                        [
                            {
                                "title": it[:120],
                                "metric_name": "完成度",
                                "criteria": it[:120],
                                "target_value": 100.0,
                                "unit": "%",
                                "weight": 0,
                                "tag": tag,
                            }
                            for it in items_src
                        ]
                    )
                    goals.append(
                        {
                            "temp_id": f"tmp_g{goal_counter}",
                            "parent_temp_id": None,
                            "title": sec["title"][:80],
                            "level": default_goal_level,
                            "period_key": eff_period,
                            "tag": tag,
                            "description": sec["raw_text"][:220],
                            "rationale": f"由文档章节「{sec['title']}」提炼。",
                            "source_section": sec["path"],
                            "confidence": "medium",
                            "selected": True,
                            "key_results": krs,
                        }
                    )

    # Deduplicate memory suggestions by rule_text
    dedup_mem: List[Dict[str, Any]] = []
    seen_mem = set()
    for m in memory_suggestions:
        key = re.sub(r"\s+", "", m["rule_text"])[:40]
        if key and key not in seen_mem:
            seen_mem.add(key)
            dedup_mem.append(m)

    # Link exercise tasks to the Health goal if one exists
    health_goal = next((g for g in goals if any(k in g["title"] + g["tag"] for k in ("健康", "身体", "运动", "健身"))), None)
    if health_goal:
        for t in tasks:
            if not t.get("goal_temp_id") and any(k in t["title"] for k in ("运动", "力量训练", "舞蹈", "健身")):
                t["goal_temp_id"] = health_goal["temp_id"]

    return {
        "doc_summary": f"共解析 {len(docs)} 份文档（{'、'.join(doc_titles[:3])}），识别出 {len(goals)} 个独立目标、{len(plan_drafts)} 份计划草案、{len(tasks)} 项任务与 {len(dedup_mem)} 条偏好建议。",
        "detected_period_hint": eff_period,
        "goals": goals,
        "plan_drafts": plan_drafts,
        "tasks": tasks,
        "memory_suggestions": dedup_mem[:12],
        "profile_suggestion": profile_suggestion,
        "already_done": already_done,
    }
