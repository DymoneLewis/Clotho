from __future__ import annotations

import asyncio
from typing import Coroutine, Optional, Set

_BACKGROUND_TASKS: Set[asyncio.Task] = set()


def spawn_background_task(coro: Coroutine) -> asyncio.Task:
    """Schedule a fire-and-forget asyncio task and retain a strong reference until completion."""
    task = asyncio.create_task(coro)
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return task


async def try_notion(coro: Coroutine) -> Optional[str]:
    """Execute a Notion sync coroutine without letting sync failures break core API requests."""
    try:
        res = await coro
        if isinstance(res, dict) and res.get("skipped"):
            return None
        return None
    except Exception as exc:
        return str(exc)
