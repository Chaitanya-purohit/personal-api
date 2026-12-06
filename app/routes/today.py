from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from app.db import get_session
from app.models import Workout
from app.routes.classes import classes_on
from app.routes.github import commits_between
from app.routes.music import summarize
from app.sources import spotify
from app.timeutil import day_bounds_utc, local_today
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
    """One card for the day: commits, music, workouts and classes."""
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
    }
