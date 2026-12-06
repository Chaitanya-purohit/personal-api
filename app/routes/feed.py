from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from app.db import get_session
from app.events import event_out
from app.models import Event
from app.timeutil import iso, to_utc

router = APIRouter(tags=["feed"])


@router.get("/feed")
def feed(
    limit: int = Query(50, ge=1, le=200),
    source: str | None = Query(None, description="github, spotify, workouts or classes"),
    before: datetime | None = Query(None, description="Return events older than this (paging)"),
    session: Session = Depends(get_session),
) -> dict:
    """Everything that happened, newest first, across all sources."""
    q = select(Event).order_by(Event.occurred_at.desc(), Event.id.desc()).limit(limit)
    if source:
        q = q.where(Event.source == source)
    if before:
        q = q.where(Event.occurred_at < to_utc(before))
    items = session.exec(q).all()
    next_before = iso(items[-1].occurred_at) if len(items) == limit else None
    return {"items": [event_out(e) for e in items], "next_before": next_before}
