"""Class schedule logic: which days a course meets, attendance and skip budget."""

from datetime import date, datetime, timedelta

from sqlmodel import Session, select

from app.models import ClassSession, Course, Holiday
from app.timeutil import local_now, local_to_utc

WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]


def course_days(course: Course) -> set[int]:
    return {WEEKDAYS.index(d) for d in course.days.split(",") if d}


def holidays(session: Session) -> set[date]:
    return set(session.exec(select(Holiday.date)).all())


def meets_on(course: Course, d: date, off: set[date]) -> bool:
    return course.term_start <= d <= course.term_end and d.weekday() in course_days(course) and d not in off


def meeting_dates(course: Course, start: date, end: date, off: set[date]) -> list[date]:
    start, end = max(start, course.term_start), min(end, course.term_end)
    out, d = [], start
    while d <= end:
        if meets_on(course, d, off):
            out.append(d)
        d += timedelta(days=1)
    return out


def marks(session: Session, course: Course) -> dict[date, ClassSession]:
    rows = session.exec(select(ClassSession).where(ClassSession.course_id == course.id)).all()
    return {r.date: r for r in rows}


def class_has_ended(course: Course, d: date) -> bool:
    return local_now() >= local_to_utc(d, course.end_time).astimezone(local_now().tzinfo)


def attendance(session: Session, course: Course, as_of: date, off: set[date] | None = None) -> dict:
    """Attendance for meetings from term start up to `as_of` (today counts once the class ended)."""
    off = holidays(session) if off is None else off
    marked = marks(session, course)
    held = []
    for d in meeting_dates(course, course.term_start, as_of, off):
        m = marked.get(d)
        if m and m.status == "cancelled":
            continue
        if d == as_of and not m and not class_has_ended(course, d):
            continue  # hasn't happened yet
        held.append(d)
    skipped = sum(1 for d in held if marked.get(d) and marked[d].status == "skipped")
    late = sum(1 for d in held if marked.get(d) and marked[d].status == "late")
    total = len(held)
    remaining_meetings = len([d for d in meeting_dates(course, as_of + timedelta(days=1), course.term_end, off)
                              if not (marked.get(d) and marked[d].status == "cancelled")])
    return {
        "code": course.code,
        "name": course.name,
        "held": total,
        "attended": total - skipped,
        "skipped": skipped,
        "late": late,
        "attendance_rate": round((total - skipped) / total, 3) if total else None,
        "remaining_meetings": remaining_meetings,
        "max_allowed_absences": course.max_allowed_absences,
        "skips_left": (course.max_allowed_absences - skipped) if course.max_allowed_absences is not None else None,
    }


def day_status(course: Course, d: date, mark: ClassSession | None, today: date) -> str:
    if mark:
        return mark.status
    if d < today or (d == today and class_has_ended(course, d)):
        return "attended"
    return "upcoming"


def to_datetime_utc(course: Course, d: date) -> datetime:
    return local_to_utc(d, course.start_time)
