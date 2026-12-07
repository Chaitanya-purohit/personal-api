"""Class-first school API: assignments, deadlines, how early you submit, and grades."""

from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app import classes as class_logic
from app import school as logic
from app.db import get_session
from app.events import delete_event, upsert_event
from app.models import Assignment, Course, CourseGrading, GradeCategory
from app.routes.classes import all_courses, get_course
from app.timeutil import iso, local_input_to_utc, local_now, local_to_utc, local_today, to_utc, utcnow

router = APIRouter(prefix="/school", tags=["school"])

Kind = Literal["homework", "lab", "project", "essay", "quiz", "exam", "reading", "other"]


class AssignmentIn(BaseModel):
    course: str | None = Field(None, description="Course code, e.g. CS201", examples=["CS201"])
    title: str = Field(min_length=1, max_length=120, examples=["Homework 5"])
    kind: Kind = "homework"
    due_at: datetime = Field(description="Without a timezone it means your local time", examples=["2026-12-10T23:59"])
    points_possible: float | None = Field(None, gt=0)
    category: str | None = Field(None, max_length=60, description="Grading category, e.g. Homework")
    notes: str | None = Field(None, max_length=500)


class AssignmentPatch(BaseModel):
    course: str | None = None
    title: str | None = Field(None, min_length=1, max_length=120)
    kind: Kind | None = None
    due_at: datetime | None = None
    submitted_at: datetime | None = None
    points_earned: float | None = Field(None, ge=0)
    points_possible: float | None = Field(None, gt=0)
    category: str | None = None
    notes: str | None = None


class SubmitIn(BaseModel):
    submitted_at: datetime | None = Field(None, description="Default: now")


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=60, examples=["Homework"])
    weight: float = Field(gt=0, le=100, examples=[30])
    drop_lowest: int = Field(0, ge=0, le=20)


class GradingIn(BaseModel):
    categories: list[CategoryIn] = []
    scale: list[tuple[str, float]] | None = Field(None, description='e.g. [["A", 93], ["A-", 90], ...]; default if empty')
    source: str | None = Field("syllabus", max_length=60)


# --- helpers ----------------------------------------------------------------------


def _course_map(session: Session) -> dict[int, Course]:
    return {c.id: c for c in all_courses(session)}


def _course_id(session: Session, code: str | None) -> int | None:
    return get_course(session, code).id if code else None


def assignment_out(a: Assignment, courses: dict[int, Course], now: datetime) -> dict:
    lead = logic.lead_hours(a)
    c = courses.get(a.course_id) if a.course_id else None
    return {
        "id": a.id,
        "course": c.code if c else None,
        "course_name": c.name if c else None,
        "title": a.title,
        "kind": a.kind,
        "due_at": iso(a.due_at),
        "submitted_at": iso(a.submitted_at),
        "status": logic.status(a, now),
        "submittable": a.kind in logic.SUBMITTABLE,
        "seconds_left": int((a.due_at - now).total_seconds()),
        "lead_hours": round(lead, 2) if lead is not None else None,
        "lead": logic.fmt_lead(lead) if lead is not None else None,
        "points_earned": a.points_earned,
        "points_possible": a.points_possible,
        "percent": round(100 * a.points_earned / a.points_possible, 1)
        if a.points_earned is not None and a.points_possible else None,
        "category": a.category,
        "notes": a.notes,
    }


def _get(session: Session, assignment_id: int) -> Assignment:
    a = session.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, f"No assignment {assignment_id}.")
    return a


def _sync_submit_event(session: Session, a: Assignment, courses: dict[int, Course]) -> None:
    key = f"assignment:{a.id}"
    lead = logic.lead_hours(a)
    if lead is None:
        delete_event(session, "school", key)
        return
    code = courses[a.course_id].code if a.course_id in courses else None
    upsert_event(
        session,
        source="school",
        type="submit",
        external_id=key,
        occurred_at=a.submitted_at,
        title=f"Submitted {a.title}" + (f" ({code})" if code else "") + f" · {logic.fmt_lead(lead)}",
        data={"assignment_id": a.id, "course": code, "lead_hours": round(lead, 2)},
    )


def _grading(session: Session, course: Course) -> tuple[list[GradeCategory], list | None, str | None]:
    cats = session.exec(select(GradeCategory).where(GradeCategory.course_id == course.id)).all()
    g = session.get(CourseGrading, course.id)
    return cats, (g.scale if g and g.scale else None), (g.source if g else None)


def course_grade(session: Session, course: Course, assignments: list[Assignment]) -> dict:
    cats, scale, source = _grading(session, course)
    out = logic.grade([a for a in assignments if a.course_id == course.id], cats, scale)
    out["scale"] = scale or logic.DEFAULT_SCALE
    out["scale_source"] = source or "default"
    return out


def next_meeting(course: Course, off: set) -> str | None:
    now = local_now()
    d = local_today()
    for _ in range(14):
        if class_logic.meets_on(course, d, off):
            start = local_to_utc(d, course.start_time)
            if local_to_utc(d, course.end_time) > to_utc(now):
                return iso(start)
        d += timedelta(days=1)
    return None


# --- assignments --------------------------------------------------------------------


@router.post("/assignments", status_code=201)
def create_assignment(body: AssignmentIn, session: Session = Depends(get_session)) -> dict:
    a = Assignment(
        course_id=_course_id(session, body.course),
        title=body.title.strip(),
        kind=body.kind,
        due_at=local_input_to_utc(body.due_at),
        points_possible=body.points_possible,
        category=body.category,
        notes=body.notes,
    )
    session.add(a)
    session.commit()
    return assignment_out(a, _course_map(session), utcnow())


@router.get("/assignments")
def list_assignments(
    course: str | None = None,
    status: str | None = Query(None, description="due, overdue, submitted, late, upcoming, done"),
    limit: int = Query(200, ge=1, le=1000),
    session: Session = Depends(get_session),
) -> list[dict]:
    q = select(Assignment).order_by(Assignment.due_at.desc()).limit(limit)
    if course:
        q = q.where(Assignment.course_id == get_course(session, course).id)
    courses, now = _course_map(session), utcnow()
    items = [assignment_out(a, courses, now) for a in session.exec(q).all()]
    return [i for i in items if not status or i["status"] == status]


@router.get("/assignments/{assignment_id}")
def get_assignment(assignment_id: int, session: Session = Depends(get_session)) -> dict:
    return assignment_out(_get(session, assignment_id), _course_map(session), utcnow())


@router.patch("/assignments/{assignment_id}")
def update_assignment(assignment_id: int, body: AssignmentPatch, session: Session = Depends(get_session)) -> dict:
    a = _get(session, assignment_id)
    changes = body.model_dump(exclude_unset=True)
    if "course" in changes:
        a.course_id = _course_id(session, changes.pop("course"))
    for field in ("due_at", "submitted_at"):
        if field in changes:
            v = changes.pop(field)
            setattr(a, field, local_input_to_utc(v) if v else None)
    for k, v in changes.items():
        setattr(a, k, v)
    session.add(a)
    courses = _course_map(session)
    _sync_submit_event(session, a, courses)
    session.commit()
    return assignment_out(a, courses, utcnow())


@router.delete("/assignments/{assignment_id}", status_code=204)
def delete_assignment(assignment_id: int, session: Session = Depends(get_session)) -> Response:
    a = _get(session, assignment_id)
    delete_event(session, "school", f"assignment:{a.id}")
    session.delete(a)
    session.commit()
    return Response(status_code=204)


@router.post("/assignments/{assignment_id}/submit")
def submit(assignment_id: int, body: SubmitIn | None = None, session: Session = Depends(get_session)) -> dict:
    """Mark as submitted (default: now). Records how long before the deadline you handed it in."""
    a = _get(session, assignment_id)
    if a.kind not in logic.SUBMITTABLE:
        raise HTTPException(400, f"A {a.kind} has no submission. Add the score with PATCH instead.")
    a.submitted_at = local_input_to_utc(body.submitted_at) if body and body.submitted_at else utcnow()
    session.add(a)
    courses = _course_map(session)
    _sync_submit_event(session, a, courses)
    session.commit()
    return assignment_out(a, courses, utcnow())


@router.delete("/assignments/{assignment_id}/submit")
def unsubmit(assignment_id: int, session: Session = Depends(get_session)) -> dict:
    a = _get(session, assignment_id)
    a.submitted_at = None
    session.add(a)
    delete_event(session, "school", f"assignment:{a.id}")
    session.commit()
    return assignment_out(a, _course_map(session), utcnow())


@router.get("/upcoming")
def upcoming(days: int = Query(14, ge=1, le=120), session: Session = Depends(get_session)) -> dict:
    """What's due next: anything overdue, then everything due in the next N days."""
    now = utcnow()
    horizon = now + timedelta(days=days)
    rows = session.exec(
        select(Assignment)
        .where(Assignment.due_at <= horizon, (Assignment.due_at >= now) | Assignment.submitted_at.is_(None))
        .order_by(Assignment.due_at)
    ).all()
    courses = _course_map(session)
    items = [assignment_out(a, courses, now) for a in rows]
    overdue = [i for i in items if i["status"] == "overdue"]
    soon = [i for i in items if i["status"] in ("due", "upcoming", "submitted", "late") and i["seconds_left"] >= 0]
    return {"overdue": overdue, "upcoming": soon, "days": days}


# --- habits and grades -------------------------------------------------------------------


@router.get("/habits")
def habits(course: str | None = None, session: Session = Depends(get_session)) -> dict:
    """How long before the deadline you submit: overall and per course."""
    q = select(Assignment)
    if course:
        q = q.where(Assignment.course_id == get_course(session, course).id)
    rows = session.exec(q).all()
    courses = _course_map(session)
    per_course = []
    for c in courses.values():
        h = logic.habits([a for a in rows if a.course_id == c.id])
        if h["submitted"]:
            per_course.append({"code": c.code, "name": c.name, **h})
    return {"overall": logic.habits(rows), "courses": per_course}


@router.get("/grades")
def grades(session: Session = Depends(get_session)) -> list[dict]:
    """Current grade per course (points until you add the syllabus weights)."""
    rows = session.exec(select(Assignment)).all()
    return [{"code": c.code, "name": c.name, **course_grade(session, c, rows)} for c in all_courses(session)]


@router.get("/grades/history")
def grade_history(session: Session = Depends(get_session)) -> list[dict]:
    """Running grade per course after each graded item, for the trend chart."""
    rows = session.exec(select(Assignment).where(Assignment.points_earned.is_not(None))).all()
    out = []
    for c in all_courses(session):
        mine = sorted([a for a in rows if a.course_id == c.id], key=lambda a: a.due_at)
        cats, scale, _ = _grading(session, c)
        points = []
        for i in range(len(mine)):
            g = logic.grade(mine[: i + 1], cats, scale)
            if g["percent"] is not None:
                points.append({"date": iso(mine[i].due_at), "percent": g["percent"], "after": mine[i].title})
        if points:
            out.append({"code": c.code, "name": c.name, "points": points})
    return out


@router.get("/courses/{code}/grading")
def get_grading(code: str, session: Session = Depends(get_session)) -> dict:
    c = get_course(session, code)
    cats, scale, source = _grading(session, c)
    return {"code": c.code, "categories": [{"name": x.name, "weight": x.weight, "drop_lowest": x.drop_lowest} for x in cats],
            "scale": scale or logic.DEFAULT_SCALE, "source": source or "default"}


@router.put("/courses/{code}/grading")
def set_grading(code: str, body: GradingIn, session: Session = Depends(get_session)) -> dict:
    """Set grading categories/weights and the letter scale (from the syllabus). Replaces what was there."""
    c = get_course(session, code)
    for old in session.exec(select(GradeCategory).where(GradeCategory.course_id == c.id)).all():
        session.delete(old)
    for cat in body.categories:
        session.add(GradeCategory(course_id=c.id, **cat.model_dump()))
    g = session.get(CourseGrading, c.id) or CourseGrading(course_id=c.id)
    g.scale = [list(s) for s in body.scale] if body.scale else []
    g.source = body.source
    session.add(g)
    session.commit()
    total = sum(x.weight for x in body.categories)
    out = get_grading(code, session)
    if body.categories and abs(total - 100) > 0.01:
        out["warning"] = f"Weights add up to {total:g}%, not 100%. Grades are re-scaled over what's graded so far."
    return out


# --- class-first overview -------------------------------------------------------------


@router.get("/overview")
def overview(session: Session = Depends(get_session)) -> dict:
    """Everything per class: next meeting, grade, attendance, what's due, how early you submit."""
    now = utcnow()
    week_end = now + timedelta(days=7)
    rows = session.exec(select(Assignment)).all()
    courses = _course_map(session)
    off = class_logic.holidays(session)
    today = local_today()
    out = []
    for c in courses.values():
        mine = [a for a in rows if a.course_id == c.id]
        open_items = sorted(
            [a for a in mine if logic.status(a, now) in ("due", "upcoming") and a.due_at >= now],
            key=lambda a: a.due_at,
        )
        att = class_logic.attendance(session, c, today, off)
        h = logic.habits(mine)
        out.append({
            "code": c.code,
            "name": c.name,
            "days": c.days.split(","),
            "start_time": c.start_time.strftime("%H:%M"),
            "end_time": c.end_time.strftime("%H:%M"),
            "next_meeting": next_meeting(c, off),
            "grade": course_grade(session, c, rows),
            "attendance": {k: att[k] for k in ("attendance_rate", "skipped", "skips_left", "held")},
            "due_this_week": sum(1 for a in open_items if a.due_at <= week_end),
            "overdue": sum(1 for a in mine if logic.status(a, now) == "overdue"),
            "next_due": assignment_out(open_items[0], courses, now) if open_items else None,
            "habits": {k: h[k] for k in ("submitted", "median_lead", "median_lead_hours", "on_time_rate")},
        })
    all_open = [a for a in rows if logic.status(a, now) in ("due", "upcoming") and now <= a.due_at <= week_end]
    overall = logic.habits(rows)
    return {
        "courses": out,
        "totals": {
            "due_this_week": len(all_open),
            "overdue": sum(1 for a in rows if logic.status(a, now) == "overdue"),
            "median_lead": overall["median_lead"],
            "on_time_rate": overall["on_time_rate"],
        },
    }
