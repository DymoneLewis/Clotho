from __future__ import annotations

from fastapi import APIRouter

from backend.database import db  # noqa: F401 (backward-compat export)

from backend.routers.drafts_router import router as drafts_router
from backend.routers.goals_router import router as goals_router
from backend.routers.reschedule_router import router as reschedule_router
from backend.routers.tasks_router import router as tasks_router

router = APIRouter()
router.include_router(goals_router)
router.include_router(tasks_router)
router.include_router(drafts_router)
router.include_router(reschedule_router)
