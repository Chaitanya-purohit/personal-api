from collections import Counter
from datetime import date, time, timedelta
from datetime import date as Date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, ValidationError, model_validator
from sqlmodel import Session, select

from app import classes as logic
from app.db import get_session
from app.events import delete_event, upsert_event
from app.models import ClassSession, Course, Holiday
from app.timeutil import local_today

router = APIRouter(prefix="/classes", tags=["classes"])

Weekday = Literal["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]
Reason = Literal["sick", "tired", "overslept", "studying", "work", "other"]


class CourseIn(BaseModel):
    code: str = Field(min_length=1, max_length=20, examples=["CS201"])
    name: str = Field(min_length=1, max_length=100, examples=["Data Structures"])
    days: list[Weekday] = Field(min_length=1, examples=[["MON", "WED"]])
    start_time: time = Field(examples=["10:00"])
    end_time: time = Field(examples=["11:15"])
    term_start: date
    term_end: date
    max_allowed_absences: int | None = Field(None, ge=0, description="From the syllabus, if any")

    @model_validator(mode="after")
    def check(self):
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        if self.term_end < self.term_start:
            raise ValueError("term_end must be on or after term_start")
        return self


class CoursePatch(BaseModel):
    name: str | None = None
    days: list[Weekday] | None = None
    start_time: time | None = None
    end_time: time | None = None
    term_start: date | None = None
    term_end: date | None = None
    max_allowed_absences: int | None = None


class MarkIn(BaseModel):
    date: Date | None = Field(None, description="Local date, default today")
    reason: Reason | None = None
    note: str | None = Field(None, max_length=200)


class HolidayIn(BaseModel):
    start: date
    end: date | None = Field(None, description="Last day, for multi-day breaks")
    name: str = Field(min_length=1, max_length=100, examples=["Spring break"])


def course_out(c: Course) -> dict:
    return {
        "code": c.code,
        "name": c.name,
        "days": c.days.split(","),
        "start_time": c.start_time.strftime("%H:%M"),
        "end_time": c.end_time.strftime("%H:%M"),
        "term_start": c.term_start,
        "term_end": c.term_end,
        "max_allowed_absences": c.max_allowed_absences,
    }


def get_course(session: Session, code: str) -> Course:
    c = session.exec(select(Course).where(Course.code == code.upper())).first()
    if not c:
        raise HTTPException(404, f"No course with code {code.upper()}.")
    return c


def all_courses(session: Session) -> list[Course]:
    return session.exec(select(Course).order_by(Course.start_time)).all()


# --- Courses ---------------------------------------------------------------------


@router.post("/courses", status_code=201)
def create_course(body: CourseIn, session: Session = Depends(get_session)) -> dict:
    code = body.code.upper()
    if session.exec(select(Course).where(Course.code == code)).first():
        raise HTTPException(409, f"{code} already exists.")
    c = Course(**body.model_dump(exclude={"code", "days"}), code=code, days=",".join(body.days))
    session.add(c)
    session.commit()
    return course_out(c)


@router.get("/courses")
def list_courses(session: Session = Depends(get_session)) -> list[dict]:
    return [course_out(c) for c in all_courses(session)]


@router.patch("/courses/{code}")
def update_course(code: str, body: CoursePatch, session: Session = Depends(get_session)) -> dict:
    c = get_course(session, code)
    changes = body.model_dump(exclude_unset=True)
    if "days" in changes:
        changes["days"] = ",".join(changes["days"])
    for k, v in changes.items():
        setattr(c, k, v)
    try:
        CourseIn(**{**course_out(c), "days": c.days.split(",")})  # re-validate
    except ValidationError as e:
        session.rollback()
        raise HTTPException(422, e.errors(include_url=False, include_context=False, include_input=False)) from None
    session.add(c)
    session.commit()
    return course_out(c)


@router.delete("/courses/{code}", status_code=204)
def delete_course(code: str, session: Session = Depends(get_session)) -> Response:
    c = get_course(session, code)
    for m in session.exec(select(ClassSession).where(ClassSession.course_id == c.id)).all():
        delete_event(session, "classes", f"{c.code}:{m.date}")
        session.delete(m)
    session.delete(c)
    session.commit()
    return Response(status_code=204)


# --- Holidays --------------------------------------------------------------------


@router.post("/holidays", status_code=201)
def add_holiday(body: HolidayIn, session: Session = Depends(get_session)) -> dict:
    end = body.end or body.start
    if end < body.start:
        raise HTTPException(422, "end must be on or after start")
    d, added = body.start, []
    while d <= end:
        if not session.get(Holiday, d):
            session.add(Holiday(date=d, name=body.name))
            added.append(d)
        d += timedelta(days=1)
    session.commit()
    return {"added": added, "name": body.name}


@router.get("/holidays")
def list_holidays(session: Session = Depends(get_session)) -> list[dict]:
    return [{"date": h.date, "name": h.name} for h in session.exec(select(Holiday).order_by(Holiday.date)).all()]


@router.delete("/holidays/{day}", status_code=204)
def delete_holiday(day: date, session: Session = Depends(get_session)) -> Response:
    h = session.get(Holiday, day)
    if h:
        session.delete(h)
        session.commit()
    return Response(status_code=204)


# --- Daily view and marking --------------------------------------------------------


def classes_on(session: Session, d: date) -> list[dict]:
    off = logic.holidays(session)
    today = local_today()
    out = []
    for c in all_courses(session):
        if not logic.meets_on(c, d, off):
            continue
        mark = session.exec(
            select(ClassSession).where(ClassSession.course_id == c.id, ClassSession.date == d)
        ).first()
        out.append(
            {
                "code": c.code,
                "name": c.name,
                "start_time": c.start_time.strftime("%H:%M"),
                "end_time": c.end_time.strftime("%H:%M"),
                "status": logic.day_status(c, d, mark, today),
                "reason": mark.reason if mark else None,
            }
        )
    return out


@router.get("/today")
def today(day: date | None = Query(None, alias="date"), session: Session = Depends(get_session)) -> dict:
    """Today's classes (or another date's) with their status."""
    d = day or local_today()
    off = session.get(Holiday, d)
    return {"date": d, "holiday": off.name if off else None, "classes": classes_on(session, d)}


def mark(session: Session, code: str, status: str, body: MarkIn) -> dict:
    c = get_course(session, code)
    d = body.date or local_today()
    if not logic.meets_on(c, d, logic.holidays(session)):
        raise HTTPException(400, f"{c.code} doesn't meet on {d} ({logic.WEEKDAYS[d.weekday()]}).")
    m = session.exec(select(ClassSession).where(ClassSession.course_id == c.id, ClassSession.date == d)).first()
    if m:
        m.status, m.reason, m.note = status, body.reason, body.note
    else:
        m = ClassSession(course_id=c.id, date=d, status=status, reason=body.reason, note=body.note)
    session.add(m)

    key = f"{c.code}:{d}"
    if status in ("skipped", "late"):
        label = "Skipped" if status == "skipped" else "Late to"
        upsert_event(
            session,
            source="classes",
            type="skip" if status == "skipped" else "late",
            external_id=key,
            occurred_at=logic.to_datetime_utc(c, d),
            title=f"{label} {c.code}" + (f" ({body.reason})" if body.reason else ""),
            data={"course": c.code, "date": str(d), "reason": body.reason},
        )
    else:
        delete_event(session, "classes", key)
    session.commit()

    stats = logic.attendance(session, c, max(d, local_today()))
    return {"code": c.code, "date": d, "status": status, "reason": body.reason, "skips_left": stats["skips_left"],
            "attendance_rate": stats["attendance_rate"]}


@router.post("/{code}/skip")
def skip(code: str, body: MarkIn | None = None, session: Session = Depends(get_session)) -> dict:
    """Log a skipped class (default: today)."""
    return mark(session, code, "skipped", body or MarkIn())


@router.post("/{code}/late")
def late(code: str, body: MarkIn | None = None, session: Session = Depends(get_session)) -> dict:
    return mark(session, code, "late", body or MarkIn())


@router.post("/{code}/cancel")
def cancel(code: str, body: MarkIn | None = None, session: Session = Depends(get_session)) -> dict:
    """The professor cancelled. Doesn't count against you."""
    return mark(session, code, "cancelled", body or MarkIn())


@router.delete("/{code}/sessions/{day}", status_code=204)
def undo(code: str, day: date, session: Session = Depends(get_session)) -> Response:
    """Remove a mark, so that class counts as attended again."""
    c = get_course(session, code)
    m = session.exec(select(ClassSession).where(ClassSession.course_id == c.id, ClassSession.date == day)).first()
    if m:
        session.delete(m)
        delete_event(session, "classes", f"{c.code}:{day}")
        session.commit()
    return Response(status_code=204)


# --- Stats -----------------------------------------------------------------------


@router.get("/attendance")
def attendance(as_of: date | None = None, session: Session = Depends(get_session)) -> dict:
    """Attendance per course and overall, up to today."""
    d = as_of or local_today()
    off = logic.holidays(session)
    per = [logic.attendance(session, c, d, off) for c in all_courses(session)]
    held = sum(p["held"] for p in per)
    skipped = sum(p["skipped"] for p in per)
    return {
        "as_of": d,
        "overall": {
            "held": held,
            "skipped": skipped,
            "attendance_rate": round((held - skipped) / held, 3) if held else None,
        },
        "courses": per,
    }


@router.get("/{code}/budget")
def budget(code: str, session: Session = Depends(get_session)) -> dict:
    """How many more classes you can miss, based on max_allowed_absences."""
    c = get_course(session, code)
    a = logic.attendance(session, c, local_today())
    if a["skips_left"] is None:
        message = f"No absence limit set for {c.code}. PATCH max_allowed_absences to track one."
    elif a["skips_left"] <= 0:
        message = f"You've used all your allowed absences for {c.code}."
    else:
        message = f"You can miss {a['skips_left']} more {c.code} class{'es' if a['skips_left'] != 1 else ''}."
    return {**a, "message": message}


@router.get("/patterns")
def patterns(session: Session = Depends(get_session)) -> dict:
    """When and why you skip: by weekday, time slot, course and reason."""
    rows = session.exec(select(ClassSession, Course).join(Course).where(ClassSession.status == "skipped")).all()
    return {
        "total_skips": len(rows),
        "by_weekday": Counter(logic.WEEKDAYS[s.date.weekday()] for s, _ in rows).most_common(),
        "by_start_time": Counter(c.start_time.strftime("%H:%M") for _, c in rows).most_common(),
        "by_course": Counter(c.code for _, c in rows).most_common(),
        "by_reason": Counter(s.reason or "none" for s, _ in rows).most_common(),
    }


@router.get("/sessions")
def sessions(
    start: date | None = Query(None, alias="from"),
    end: date | None = Query(None, alias="to"),
    session: Session = Depends(get_session),
) -> list[dict]:
    """Every class you marked (skipped, late, cancelled) in a date range."""
    q = select(ClassSession, Course).join(Course).order_by(ClassSession.date.desc())
    if start:
        q = q.where(ClassSession.date >= start)
    if end:
        q = q.where(ClassSession.date <= end)
    return [
        {"code": c.code, "date": s.date, "status": s.status, "reason": s.reason, "note": s.note}
        for s, c in session.exec(q).all()
    ]
