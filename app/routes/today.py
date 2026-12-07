from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from app.db import get_session
from app import school
from app.models import Assignment, Club, Course, Workout
from app.routes.clubs import meetings
from app.routes.classes import classes_on
from app.routes.github import commits_between
from app.routes.music import summarize
from app.sources import spotify
from app.timeutil import day_bounds_utc, iso, local_today, utcnow
from app.workouts import fmt_duration, title_for, workout_out

router = APIRouter(tags=["today"])


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


@router.get("/today")
def today(
    day: date | None = Query(None, alias="date", description="Local date, default today"),
    live: bool = Query(True, description="Include what's playing right now (calls Spotify)"),
    session: Session = Depends(get_session),
) -> dict:
    """One card for the day: commits, music, workouts, classes, what's due and club meetings."""
    d = day or local_today()

    commits = commits_between(session, d, d)

    music = summarize(session, d, d)
    now_playing = None
    if live and d == local_today():
        try:
            now_playing = spotify.now_playing(session)
        except Exception:  # not connected / offline: the card still works
            now_playing = None

    lo, hi = day_bounds_utc(d)
    workouts = session.exec(
        select(Workout).where(Workout.started_at >= lo, Workout.started_at < hi).order_by(Workout.started_at)
    ).all()

    classes = classes_on(session, d)
    skipped = [c for c in classes if c["status"] == "skipped"]

    now = utcnow()
    codes = {c.id: c.code for c in session.exec(select(Course)).all()}
    due = [
        {"id": a.id, "title": a.title, "course": codes.get(a.course_id), "kind": a.kind, "due_at": iso(a.due_at),
         "status": school.status(a, now)}
        for a in session.exec(
            select(Assignment).where(Assignment.due_at >= lo, Assignment.due_at < hi).order_by(Assignment.due_at)
        ).all()
    ]
    open_due = [a for a in due if a["status"] in ("due", "overdue", "upcoming")]
    club_meetings = []
    for club in session.exec(select(Club).where(Club.active == True)).all():  # noqa: E712
        club_meetings += meetings(session, club, d, d)
    club_meetings.sort(key=lambda m: m["starts_at"])

    parts = []
    if commits:
        parts.append(_plural(len(commits), "commit"))
    if music["minutes"]:
        parts.append(f"{fmt_duration(music['minutes'] * 60)} music")
    for w in workouts:
        parts.append(title_for(w).split(" · ")[0].lower() + " " + fmt_duration(w.duration_s))
    if classes:
        held = [c for c in classes if c["status"] != "cancelled"]
        if skipped:
            parts.append(f"skipped {len(skipped)} of {len(held)} classes")
        elif held:
            parts.append(f"{len(held)} class{'' if len(held) == 1 else 'es'}")
    if open_due:
        parts.append(f"{len(open_due)} due")
    if club_meetings:
        parts.append(_plural(len(club_meetings), "club meeting"))

    return {
        "date": d,
        "summary": " · ".join(parts) or "Nothing logged yet.",
        "commits": {
            "count": len(commits),
            "repos": sorted({e.data.get("repo") for e in commits if e.data.get("repo")}),
            "latest": [e.title for e in commits[:5]],
        },
        "music": {
            "plays": music["plays"],
            "minutes": music["minutes"],
            "top_artist": music["top_artists"][0][0] if music["top_artists"] else None,
            "top_track": music["top_tracks"][0] if music["top_tracks"] else None,
            "now_playing": now_playing,
        },
        "workouts": [workout_out(session, w) for w in workouts],
        "classes": classes,
        "due": due,
        "clubs": [{k: m[k] for k in ("club", "title", "start_time", "end_time", "status", "starts_at")} for m in club_meetings],
    }
