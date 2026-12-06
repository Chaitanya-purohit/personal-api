from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

import app.jobs  # noqa: F401  (registers jobs)
from app.db import get_session
from app.models import SyncState
from app.scheduler import JOBS, run_job

router = APIRouter(prefix="/sync", tags=["sync"])


@router.get("")
def sync_status(session: Session = Depends(get_session)) -> dict:
    """Which syncs exist, how often they run, and when each last ran."""
    last = {
        row.key.removesuffix(".last_sync"): row.value
        for row in session.exec(select(SyncState)).all()
        if row.key.endswith(".last_sync")
    }
    return {name: {"every_minutes": m, "last_sync": last.get(name)} for name, (_, m) in JOBS.items()}


@router.post("/{name}")
def sync_now(name: str) -> dict:
    """Run one sync right now (github, spotify, spotify_top, strava)."""
    if name not in JOBS:
        raise HTTPException(404, f"Unknown sync '{name}'. Options: {', '.join(JOBS)}")
    result = run_job(name)
    if result["status"] == "error":
        raise HTTPException(502, result["reason"])
    return result
