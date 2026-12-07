"""Clubs: weekly meetings plus one-off events. Unmarked past meetings count as attended."""

from datetime import date, time, timedelta
from datetime import date as Date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlmodel import Session, select

from app.classes import WEEKDAYS
from app.db import get_session
from app.models import Club, ClubEvent, ClubMark
from app.timeutil import iso, local_now, local_to_utc, local_today, to_utc

router = APIRouter(prefix="/clubs", tags=["clubs"])

Weekday = Literal["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]


class ClubIn(BaseModel):
    name: str = Field(min_length=1, max_length=80, examples=["Robotics Club"])
    role: str | None = Field(None, max_length=60, examples=["member"])
    days: list[Weekday] = Field([], description="Weekly meeting days; empty if it only has one-off events")
    start_time: time | None = Field(None, examples=["18:00"])
    end_time: time | None = Field(None, examples=["19:30"])
    started_on: date | None = None

    @model_validator(mode="after")
    def check(self):
        if self.days and (not self.start_time or not self.end_time):
            raise ValueError("Weekly meetings need start_time and end_time")
        if self.start_time and self.end_time and self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        return self


class ClubPatch(BaseModel):
    name: str | None = None
    role: str | None = None
    days: list[Weekday] | None = None
    start_time: time | None = None
    end_time: time | None = None
    active: bool | None = None


class EventIn(BaseModel):
    date: Date
    start_time: time
    end_time: time
    title: str = Field(min_length=1, max_length=100, examples=["Hackathon"])


class MarkIn(BaseModel):
    date: Date


def _get(session: Session, club_id: int) -> Club:
    c = session.get(Club, club_id)
    if not c:
        raise HTTPException(404, f"No club {club_id}.")
    return c


def meetings(session: Session, club: Club, start: date, end: date) -> list[dict]:
    """All meetings (weekly + one-off) between two local dates, with their status."""
    days = {WEEKDAYS.index(d) for d in club.days.split(",") if d}
    marks = {m.date: m.status for m in session.exec(select(ClubMark).where(ClubMark.club_id == club.id)).all()}
    events = session.exec(select(ClubEvent).where(ClubEvent.club_id == club.id, ClubEvent.date >= start,
                                                  ClubEvent.date <= end)).all()
    out = []
    d = max(start, club.started_on)
    while d <= end and days:
        if d.weekday() in days:
            out.append({"date": d, "start_time": club.start_time, "end_time": club.end_time, "title": None, "event_id": None})
        d += timedelta(days=1)
    for e in events:
        out.append({"date": e.date, "start_time": e.start_time, "end_time": e.end_time, "title": e.title, "event_id": e.id})
    now = to_utc(local_now())
    for m in out:
        ended = local_to_utc(m["date"], m["end_time"]) <= now
        m["status"] = marks.get(m["date"]) or ("attended" if ended else "upcoming")
        m["starts_at"] = iso(local_to_utc(m["date"], m["start_time"]))
        m["start_time"] = m["start_time"].strftime("%H:%M")
        m["end_time"] = m["end_time"].strftime("%H:%M")
        m.update(club_id=club.id, club=club.name)
    return sorted(out, key=lambda m: m["starts_at"])


def club_out(session: Session, c: Club) -> dict:
    past = [m for m in meetings(session, c, c.started_on, local_today()) if m["status"] != "upcoming"]
    held = [m for m in past if m["status"] != "cancelled"]
    skipped = sum(1 for m in held if m["status"] == "skipped")
    return {
        "id": c.id,
        "name": c.name,
        "role": c.role,
        "days": [d for d in c.days.split(",") if d],
        "start_time": c.start_time.strftime("%H:%M") if c.start_time else None,
        "end_time": c.end_time.strftime("%H:%M") if c.end_time else None,
        "active": c.active,
        "held": len(held),
        "attended": len(held) - skipped,
        "skipped": skipped,
        "attendance_rate": round((len(held) - skipped) / len(held), 3) if held else None,
    }


@router.post("", status_code=201)
def create_club(body: ClubIn, session: Session = Depends(get_session)) -> dict:
    c = Club(name=body.name.strip(), role=body.role, days=",".join(body.days), start_time=body.start_time,
             end_time=body.end_time, started_on=body.started_on or local_today())
    session.add(c)
    session.commit()
    return club_out(session, c)


@router.get("/all")
def list_clubs(session: Session = Depends(get_session)) -> list[dict]:
    """All clubs with attendance. (GET /clubs itself is the Clubs page.)"""
    return [club_out(session, c) for c in session.exec(select(Club).order_by(Club.name)).all()]


@router.patch("/{club_id}")
def update_club(club_id: int, body: ClubPatch, session: Session = Depends(get_session)) -> dict:
    c = _get(session, club_id)
    changes = body.model_dump(exclude_unset=True)
    if "days" in changes:
        changes["days"] = ",".join(changes["days"] or [])
    for k, v in changes.items():
        setattr(c, k, v)
    session.add(c)
    session.commit()
    return club_out(session, c)


@router.delete("/{club_id}", status_code=204)
def delete_club(club_id: int, session: Session = Depends(get_session)) -> Response:
    c = _get(session, club_id)
    for model in (ClubEvent, ClubMark):
        for row in session.exec(select(model).where(model.club_id == c.id)).all():
            session.delete(row)
    session.delete(c)
    session.commit()
    return Response(status_code=204)


@router.post("/{club_id}/events", status_code=201)
def add_event(club_id: int, body: EventIn, session: Session = Depends(get_session)) -> dict:
    c = _get(session, club_id)
    if body.end_time <= body.start_time:
        raise HTTPException(422, "end_time must be after start_time")
    e = ClubEvent(club_id=c.id, **body.model_dump())
    session.add(e)
    session.commit()
    return {"id": e.id, "club": c.name, "date": e.date, "title": e.title}


@router.delete("/{club_id}/events/{event_id}", status_code=204)
def delete_event(club_id: int, event_id: int, session: Session = Depends(get_session)) -> Response:
    e = session.get(ClubEvent, event_id)
    if e and e.club_id == club_id:
        session.delete(e)
        session.commit()
    return Response(status_code=204)


@router.get("/upcoming")
def upcoming(days: int = Query(7, ge=1, le=60), session: Session = Depends(get_session)) -> list[dict]:
    """Meetings from today through the next N days, across all active clubs."""
    today = local_today()
    out = []
    for c in session.exec(select(Club).where(Club.active == True)).all():  # noqa: E712
        out += meetings(session, c, today, today + timedelta(days=days - 1))
    return sorted(out, key=lambda m: m["starts_at"])


def _mark(session: Session, club_id: int, d: date, status: str) -> dict:
    c = _get(session, club_id)
    if not any(m["date"] == d for m in meetings(session, c, d, d)):
        raise HTTPException(400, f"{c.name} has no meeting on {d}.")
    m = session.exec(select(ClubMark).where(ClubMark.club_id == c.id, ClubMark.date == d)).first()
    if m:
        m.status = status
    else:
        m = ClubMark(club_id=c.id, date=d, status=status)
    session.add(m)
    session.commit()
    return club_out(session, c)


@router.post("/{club_id}/skip")
def skip(club_id: int, body: MarkIn, session: Session = Depends(get_session)) -> dict:
    return _mark(session, club_id, body.date, "skipped")


@router.post("/{club_id}/cancel")
def cancel(club_id: int, body: MarkIn, session: Session = Depends(get_session)) -> dict:
    return _mark(session, club_id, body.date, "cancelled")


@router.delete("/{club_id}/marks/{day}", status_code=204)
def undo(club_id: int, day: date, session: Session = Depends(get_session)) -> Response:
    m = session.exec(select(ClubMark).where(ClubMark.club_id == club_id, ClubMark.date == day)).first()
    if m:
        session.delete(m)
        session.commit()
    return Response(status_code=204)
