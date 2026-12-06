"""Helpers to add, update and remove feed events."""

from datetime import datetime

from sqlmodel import Session, select

from app.models import Event
from app.timeutil import iso


def find_event(session: Session, source: str, external_id: str) -> Event | None:
    return session.exec(
        select(Event).where(Event.source == source, Event.external_id == external_id)
    ).first()


def upsert_event(
    session: Session,
    *,
    source: str,
    type: str,
    external_id: str,
    occurred_at: datetime,
    title: str,
    data: dict | None = None,
) -> bool:
    """Add the event, or update it if it already exists. Returns True if it was new."""
    existing = find_event(session, source, external_id)
    if existing:
        existing.type = type
        existing.occurred_at = occurred_at
        existing.title = title
        existing.data = data or {}
        session.add(existing)
        return False
    session.add(
        Event(
            source=source,
            type=type,
            external_id=external_id,
            occurred_at=occurred_at,
            title=title,
            data=data or {},
        )
    )
    return True


def delete_event(session: Session, source: str, external_id: str) -> None:
    existing = find_event(session, source, external_id)
    if existing:
        session.delete(existing)


def event_out(e: Event) -> dict:
    return {
        "id": e.id,
        "source": e.source,
        "type": e.type,
        "occurred_at": iso(e.occurred_at),
        "title": e.title,
        "data": e.data,
    }
