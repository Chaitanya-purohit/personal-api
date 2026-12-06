"""Background jobs that pull new data on a timer (runs inside the API process)."""

import logging
from collections.abc import Callable
from datetime import datetime, timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from sqlmodel import Session

from app.db import get_engine
from app.sources.common import NotConfigured, NotConnected

log = logging.getLogger("personal_api.scheduler")

# name -> (function(session) -> dict, interval in minutes)
JOBS: dict[str, tuple[Callable[[Session], dict], int]] = {}


def register(name: str, minutes: int):
    def wrap(fn: Callable[[Session], dict]):
        JOBS[name] = (fn, minutes)
        return fn

    return wrap


def run_job(name: str) -> dict:
    fn, _ = JOBS[name]
    with Session(get_engine()) as session:
        try:
            result = fn(session)
            log.info("sync %s: %s", name, result)
            return {"status": "ok", **result}
        except (NotConfigured, NotConnected) as e:
            log.debug("sync %s skipped: %s", name, e)
            return {"status": "skipped", "reason": str(e)}
        except Exception as e:  # keep the scheduler alive no matter what
            log.exception("sync %s failed", name)
            return {"status": "error", "reason": str(e)}


def start_scheduler() -> BackgroundScheduler:
    import app.jobs  # noqa: F401  (registers jobs)

    scheduler = BackgroundScheduler(timezone="UTC")
    first_run = datetime.now() + timedelta(seconds=15)
    for name, (_, minutes) in JOBS.items():
        scheduler.add_job(
            run_job,
            "interval",
            minutes=minutes,
            args=[name],
            id=name,
            next_run_time=first_run,
            max_instances=1,
            coalesce=True,
        )
    scheduler.start()
    return scheduler
