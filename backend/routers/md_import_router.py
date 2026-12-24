"""REST API Router for Markdown Import Studio (`/api/import/markdown/...`)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth import require_auth
from backend.routers.router_helpers import spawn_background_task
from backend.services.md_import_service import (
    _ACTIVE_IMPORT_TASKS,
    cancel_import_job,
    commit_import_job,
    create_import_job,
    get_import_job,
    list_import_jobs,
    revert_import_job,
    run_import_job,
    update_import_job_preview,
)

router = APIRouter(prefix="/api", tags=["md_import"], dependencies=[Depends(require_auth)])


class MarkdownParseJsonRequest(BaseModel):
    files: List[Dict[str, str]] = Field(default_factory=list)
    raw_text: str = ""
    filename: str = "pasted_plan.md"
    import_scope: str = Field(default="all", pattern="^(all|goals_only|plans_only)$")
    parse_mode: str = Field(default="ai", pattern="^(ai|rule)$")
    default_period_key: str = ""
    extra_instruction: str = ""
    provider_id: str = ""
    run_async: bool = False


class MarkdownPreviewPatchRequest(BaseModel):
    parsed_payload: Dict[str, Any]


class MarkdownCommitRequest(BaseModel):
    parsed_payload: Optional[Dict[str, Any]] = None


@router.post("/import/markdown/parse")
async def api_parse_markdown(payload: MarkdownParseJsonRequest):
    files_data: List[Dict[str, str]] = []
    for f in payload.files or []:
        if isinstance(f, dict) and str(f.get("content") or "").strip():
            files_data.append(
                {
                    "filename": str(f.get("filename") or "document.md"),
                    "content": str(f.get("content") or ""),
                }
            )
    if payload.raw_text and payload.raw_text.strip():
        files_data.append(
            {
                "filename": payload.filename or "pasted_plan.md",
                "content": payload.raw_text,
            }
        )

    options = {
        "import_scope": payload.import_scope,
        "parse_mode": payload.parse_mode,
        "default_period_key": payload.default_period_key,
        "extra_instruction": payload.extra_instruction,
        "provider_id": payload.provider_id,
    }
    try:
        job = create_import_job(files_data=files_data, options=options)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if payload.run_async:
        task = spawn_background_task(run_import_job(job["id"], files_data, options))
        _ACTIVE_IMPORT_TASKS[job["id"]] = task
        return {"job": job, "async": True}

    try:
        done_job = await run_import_job(job["id"], files_data, options)
        return {"job": done_job, "async": False}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/import/markdown/jobs")
def api_list_md_import_jobs(limit: int = 20):
    jobs = list_import_jobs(limit=limit)
    active_count = sum(1 for j in jobs if j["status"] in ("pending", "running"))
    return {"jobs": jobs, "active_count": active_count}


@router.get("/import/markdown/jobs/{job_id}")
def api_get_md_import_job(job_id: str):
    try:
        return {"job": get_import_job(job_id)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.patch("/import/markdown/jobs/{job_id}")
def api_patch_md_import_job(job_id: str, payload: MarkdownPreviewPatchRequest):
    try:
        return {"job": update_import_job_preview(job_id, payload.parsed_payload)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/import/markdown/jobs/{job_id}/commit")
def api_commit_md_import_job(job_id: str, payload: MarkdownCommitRequest):
    try:
        return commit_import_job(job_id, payload_override=payload.parsed_payload)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/import/markdown/jobs/{job_id}/revert")
def api_revert_md_import_job(job_id: str):
    try:
        return revert_import_job(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/import/markdown/jobs/{job_id}/cancel")
def api_cancel_md_import_job(job_id: str):
    try:
        return {"job": cancel_import_job(job_id)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
