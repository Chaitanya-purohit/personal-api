from collections import Counter
from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from app.db import get_session
from app.events import event_out
from app.models import Event
from app.timeutil import local_today, range_bounds_utc, to_local

router = APIRouter(prefix="/github", tags=["github"])


def commits_between(session: Session, start: date, end: date) -> list[Event]:
    lo, hi = range_bounds_utc(start, end)
    return session.exec(
        select(Event)
        .where(Event.source == "github", Event.occurred_at >= lo, Event.occurred_at < hi)
        .order_by(Event.occurred_at.desc())
    ).all()


@router.get("/commits")
def commits(
    start: date | None = Query(None, alias="from", description="Local date, default 7 days ago"),
    end: date | None = Query(None, alias="to", description="Local date, default today"),
    session: Session = Depends(get_session),
) -> dict:
    end = end or local_today()
    start = start or end - timedelta(days=6)
    items = commits_between(session, start, end)
    return {"from": start, "to": end, "count": len(items), "items": [event_out(e) for e in items]}


@router.get("/stats")
def stats(days: int = Query(30, ge=1, le=366), session: Session = Depends(get_session)) -> dict:
    """Commits per day, by repo, and your current daily streak."""
    today = local_today()
    start = today - timedelta(days=days - 1)
    items = commits_between(session, start, today)
    per_day = Counter(to_local(e.occurred_at).date() for e in items)

    streak = 0
    d = today if per_day.get(today) else today - timedelta(days=1)  # today isn't over yet
    while per_day.get(d):
        streak += 1
        d -= timedelta(days=1)

    return {
        "days": days,
        "total": len(items),
        "active_days": len(per_day),
        "current_streak_days": streak,
        "per_day": [
            {"date": start + timedelta(days=i), "commits": per_day.get(start + timedelta(days=i), 0)}
            for i in range(days)
        ],
        "by_repo": Counter(e.data.get("repo") for e in items).most_common(),
    }
