from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any, Dict, List
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from backend.database import db, user_db_context, utc_now_iso
from backend.services.notifier import notifier
from backend.services.notion_sync import notion_sync
from backend.services.sop_engine import current_period_key, get_local_now, next_period_key, sop_engine

logger = logging.getLogger("clotho.scheduler")


class SOPScheduler:
    def __init__(self) -> None:
        # Generous misfire_grace_time + coalesce so Mac sleep/wake or brief loop jitter never drops reminders or plans
        self.scheduler = AsyncIOScheduler(
            job_defaults={
                "coalesce": True,
                "max_instances": 1,
                "misfire_grace_time": 3600,
            }
        )
        self._started = False

    def start(self) -> None:
        if not self._started:
            self.scheduler.start()
            self._started = True
        self.reload_jobs()

    def shutdown(self) -> None:
        if self._started:
            self.scheduler.shutdown(wait=False)
            self._started = False

    def reload_jobs(self) -> None:
        if not self._started:
            return
        for job in list(self.scheduler.get_jobs()):
            job.remove()

        tz_name = db.get_setting("timezone", "Asia/Shanghai")
        try:
            tz = ZoneInfo(tz_name)
        except Exception:
            tz = ZoneInfo("Asia/Shanghai")

        rules = db.get_setting("schedule_rules", {}) or {}

        daily = rules.get("daily", {"enabled": True, "hour": 21, "minute": 30})
        if daily.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_planning,
                CronTrigger(hour=int(daily.get("hour", 21)), minute=int(daily.get("minute", 30)), timezone=tz),
                args=["day"],
                id="sop_daily_plan",
                replace_existing=True,
            )

        weekly = rules.get("weekly", {"enabled": True, "day_of_week": "sun", "hour": 20, "minute": 0})
        if weekly.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_planning,
                CronTrigger(
                    day_of_week=str(weekly.get("day_of_week", "sun")),
                    hour=int(weekly.get("hour", 20)),
                    minute=int(weekly.get("minute", 0)),
                    timezone=tz,
                ),
                args=["week"],
                id="sop_weekly_plan",
                replace_existing=True,
            )

        monthly = rules.get("monthly", {"enabled": True, "day": 25, "hour": 20, "minute": 0})
        if monthly.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_planning,
                CronTrigger(
                    day=int(monthly.get("day", 25)),
                    hour=int(monthly.get("hour", 20)),
                    minute=int(monthly.get("minute", 0)),
                    timezone=tz,
                ),
                args=["month"],
                id="sop_monthly_plan",
                replace_existing=True,
            )

        yearly = rules.get("yearly", {"enabled": True, "month": 12, "day": 1, "hour": 10, "minute": 0})
        if yearly.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_planning,
                CronTrigger(
                    month=int(yearly.get("month", 12)),
                    day=int(yearly.get("day", 1)),
                    hour=int(yearly.get("hour", 10)),
                    minute=int(yearly.get("minute", 0)),
                    timezone=tz,
                ),
                args=["year"],
                id="sop_yearly_plan",
                replace_existing=True,
            )

        # Dedicated Automated Review Schedule Rules (week / month / year)
        rev_rules = db.get_setting("review_schedule_rules", {}) or {}

        rev_w = rev_rules.get("week", {"enabled": True, "day_of_week": "sun", "hour": 21, "minute": 0})
        if rev_w.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_review,
                CronTrigger(
                    day_of_week=str(rev_w.get("day_of_week", "sun")),
                    hour=int(rev_w.get("hour", 21)),
                    minute=int(rev_w.get("minute", 0)),
                    timezone=tz,
                ),
                args=["week"],
                id="sop_review_week",
                replace_existing=True,
            )

        rev_m = rev_rules.get("month", {"enabled": True, "day": 28, "hour": 21, "minute": 0})
        if rev_m.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_review,
                CronTrigger(
                    day=int(rev_m.get("day", 28)),
                    hour=int(rev_m.get("hour", 21)),
                    minute=int(rev_m.get("minute", 0)),
                    timezone=tz,
                ),
                args=["month"],
                id="sop_review_month",
                replace_existing=True,
            )

        rev_y = rev_rules.get("year", {"enabled": True, "month": 12, "day": 31, "hour": 20, "minute": 0})
        if rev_y.get("enabled", True):
            self.scheduler.add_job(
                self.run_periodic_review,
                CronTrigger(
                    month=int(rev_y.get("month", 12)),
                    day=int(rev_y.get("day", 31)),
                    hour=int(rev_y.get("hour", 20)),
                    minute=int(rev_y.get("minute", 0)),
                    timezone=tz,
                ),
                args=["year"],
                id="sop_review_year",
                replace_existing=True,
            )

        # Schedule reminder push dispatcher: run every 30s with generous grace time so Mac sleep/App Nap never drops it
        self.scheduler.add_job(
            self.check_due_task_reminders,
            IntervalTrigger(seconds=30, timezone=tz),
            id="sop_task_reminders",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=300,
        )

        # Scheduled per-user database backup checker: runs every 60s and executes each user's configured backup time
        self.scheduler.add_job(
            self.check_scheduled_backups,
            IntervalTrigger(seconds=60, timezone=tz),
            id="sop_db_backup_tick",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=300,
        )

        # Automated expired trash cleanup (default 14 days retention): runs daily at 03:30
        self.scheduler.add_job(
            self.purge_expired_trash_all_users,
            CronTrigger(hour=3, minute=30, timezone=tz),
            id="sop_trash_purge_daily",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=3600,
        )

        # Auto-expire unstarted ('todo') tasks from previous day at 00:00 + 15-min catch-up sweep
        self.scheduler.add_job(
            self.expire_overdue_tasks_all_users,
            CronTrigger(hour=0, minute=0, timezone=tz),
            id="sop_expire_overdue_midnight",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=3600,
        )
        self.scheduler.add_job(
            self.expire_overdue_tasks_all_users,
            IntervalTrigger(minutes=15, timezone=tz),
            id="sop_expire_overdue_catchup",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=900,
        )

    @staticmethod
    def _format_remind_lead(mins: Any) -> str:
        if mins is None:
            return "自定义时间"
        m = int(mins)
        if m == 0:
            return "日程开始时"
        if m == 720:
            return "提前半天"
        if m % 1440 == 0:
            return f"提前 {m // 1440} 天"
        if m % 60 == 0 and m >= 120:
            return f"提前 {m // 60} 小时"
        return f"提前 {m} 分钟"

    async def expire_overdue_tasks_all_users(self) -> Dict[str, Any]:
        """Mark unstarted ('todo') tasks from earlier local dates as 'expired' across all user DBs."""
        from backend.services.task_lifecycle_service import expire_overdue_todo_tasks

        total_expired = 0
        for uid in db.list_all_user_ids():
            try:
                with user_db_context(uid):
                    total_expired += expire_overdue_todo_tasks()
            except Exception as exc:
                logger.warning("Overdue task expiration failed for user %s: %s", uid, exc)
        if total_expired:
            logger.info("Auto-expired %d overdue unstarted task(s) across user workspaces", total_expired)
        return {"expired": total_expired}

    async def purge_expired_trash_all_users(self) -> Dict[str, Any]:
        """Permanently purge expired deprecated items (> retention_days, default 14d) across all user DBs."""
        from backend.services.trash_service import trash_service

        total_purged = 0
        for uid in db.list_all_user_ids():
            try:
                with user_db_context(uid):
                    total_purged += trash_service.purge_expired_for_current_user()
            except Exception as exc:
                logger.warning("Trash purge failed for user %s: %s", uid, exc)
        return {"purged": total_purged}

    async def check_scheduled_backups(self) -> Dict[str, Any]:
        """Run scheduled SQLite backups for every user whose custom backup time matches now."""
        from backend.services.backup_service import backup_service

        executed: List[str] = []
        for uid in db.list_all_user_ids():
            try:
                with user_db_context(uid):
                    res = backup_service.maybe_run_scheduled_backup_for_current_user()
                    if res:
                        executed.append(f"{uid}:{res['filename']}")
            except Exception as exc:
                logger.warning("Scheduled backup check failed for user %s: %s", uid, exc)
        return {"executed": executed}

    async def check_due_task_reminders(self) -> Dict[str, Any]:
        """Check due task reminders across all isolated user databases."""
        total_checked = 0
        all_sent_ids: List[str] = []
        for uid in db.list_all_user_ids():
            try:
                with user_db_context(uid):
                    res = await self._check_due_task_reminders_for_current_user()
                    total_checked += int(res.get("checked") or 0)
                    all_sent_ids.extend(res.get("sent_ids") or [])
            except Exception as exc:
                logger.warning("Reminder scan failed for user %s: %s", uid, exc)
        return {"checked": total_checked, "sent_ids": all_sent_ids}

    async def _check_due_task_reminders_for_current_user(self) -> Dict[str, Any]:
        """Check for tasks whose remind_at has arrived in the active user's DB and dispatch notifications."""
        tz_name = db.get_setting("timezone", "Asia/Shanghai")
        now_local = get_local_now(tz_name).replace(tzinfo=None, second=0, microsecond=0)
        sent_ids: List[str] = []

        with db.session() as conn:
            rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM tasks
                    WHERE deleted_at = ''
                      AND status IN ('todo', 'in_progress')
                      AND remind_at != ''
                      AND reminder_sent_at = ''
                    """
                ).fetchall()
            ]

        for t in rows:
            try:
                remind_dt = datetime.strptime(t["remind_at"].strip()[:16], "%Y-%m-%d %H:%M")
            except ValueError:
                continue
            if remind_dt > now_local:
                continue

            # Avoid spamming very old tasks (> 24h overdue); still mark handled
            if (now_local - remind_dt) <= timedelta(hours=24):
                lead_label = self._format_remind_lead(t.get("remind_before_minutes"))
                plan_level = t.get("plan_level") or "day"
                if plan_level in ("year", "month"):
                    lvl_tag = "年度 DDL" if plan_level == "year" else "月度 DDL"
                    time_desc = f"{lvl_tag} 截止 {t['scheduled_date']}"
                elif t.get("start_time"):
                    end_part = f"–{t['end_time']}" if t.get("end_time") else ""
                    time_desc = f"{t['scheduled_date']} {t['start_time']}{end_part}"
                else:
                    time_desc = f"{t['scheduled_date']} 全天"

                desc_snippet = f"\n说明：{(t.get('description') or '').strip()[:120]}" if (t.get("description") or "").strip() else ""
                try:
                    await notifier.notify(
                        title=f"Clotho 提醒：[{t['priority']}] {t['title']}",
                        body=f"{time_desc}（{lead_label}提醒）{desc_snippet}",
                        url="/#today",
                    )
                    sent_ids.append(t["id"])
                except Exception as exc:
                    logger.warning("Task reminder push failed for %s: %s", t["id"], exc)

            with db.session() as conn:
                conn.execute(
                    "UPDATE tasks SET reminder_sent_at = ?, updated_at = ? WHERE id = ?",
                    (utc_now_iso(), utc_now_iso(), t["id"]),
                )

        return {"checked": len(rows), "sent_ids": sent_ids}

    def list_jobs(self) -> List[Dict[str, Any]]:
        if not self._started:
            return []
        return [
            {
                "id": job.id,
                "next_run_time": job.next_run_time.isoformat() if job.next_run_time else None,
                "trigger": str(job.trigger),
            }
            for job in self.scheduler.get_jobs()
        ]

    async def run_periodic_review(self, level: str) -> Dict[str, Any]:
        tz_name = db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        cur_period = current_period_key(level, now)
        level_cn = {"week": "周度", "month": "月度", "year": "年度"}[level]
        result: Dict[str, Any] = {"level": level, "period_key": cur_period}

        try:
            review = await sop_engine.generate_period_review(level=level, period_key=cur_period)
            result["review_id"] = review["id"]
            wb_count = len(review.get("okr_writebacks") or [])
            try:
                await notion_sync.sync_review(review["id"])
                for gid in review.get("updated_goal_ids") or []:
                    await notion_sync.sync_goal(gid)
            except Exception as exc:
                logger.warning("Auto review Notion sync skipped: %s", exc)

            await notifier.notify(
                title=f"Clotho：{cur_period} {level_cn}复盘已自动生成",
                body=f"完成率 {review['completion_rate']}%，P0 达成率 {review['p0_rate']}%，已自动回写 {wb_count} 条 OKR/KR 进度。",
                url="/#dashboard",
            )
        except Exception as exc:
            logger.warning("Auto review generation failed (%s): %s", level, exc)
            result["error"] = str(exc)
            await notifier.notify(
                title=f"Clotho：{cur_period} {level_cn}复盘自动生成失败",
                body=f"失败原因：{str(exc)[:120]}",
                url="/#dashboard",
            )
        return result

    async def run_periodic_planning(self, level: str) -> Dict[str, Any]:
        tz_name = db.get_setting("timezone", "Asia/Shanghai")
        now = get_local_now(tz_name)
        target_period = next_period_key(level, now)
        level_cn = {"day": "明日", "week": "次周", "month": "次月", "year": "次年"}[level]
        result: Dict[str, Any] = {"level": level, "target_period": target_period}

        try:
            draft = await sop_engine.generate_plan_draft(level=level, period_key=target_period)
            result["draft_id"] = draft["id"]
            try:
                await notion_sync.sync_draft(draft["id"])
            except Exception as exc:
                logger.warning("Auto draft Notion sync skipped: %s", exc)

            await notifier.notify(
                title=f"Clotho：{level_cn}计划草案已就绪（{target_period}）",
                body=f"AI 已为你起草《{draft['title']}》，请打开应用审阅并留下修改评论。",
                url="/#drafts",
            )
        except Exception as exc:
            logger.warning("Auto draft generation failed (%s): %s", level, exc)
            await notifier.notify(
                title=f"Clotho：{level_cn}目标制定提醒（{target_period}）",
                body=f"到了制定{level_cn}计划的时间（自动草拟未执行：{str(exc)[:80]}），请打开应用制定或检查模型配置。",
                url="/#drafts",
            )
            result["error"] = str(exc)

        return result


sop_scheduler = SOPScheduler()
