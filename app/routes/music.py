from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlmodel import Session, select

from app.db import get_session
from app.models import SpotifyPlay, SpotifyTopItem
from app.sources import spotify
from app.sources.common import NotConfigured, NotConnected, SourceError
from app.timeutil import iso, local_today, range_bounds_utc, to_local, to_utc

router = APIRouter(prefix="/music", tags=["music"])

MIN_PLAY_MS = 30_000  # Spotify counts a "stream" after 30 seconds


def play_out(p: SpotifyPlay) -> dict:
    return {
        "played_at": iso(p.played_at),
        "track": p.track_name,
        "artists": p.artists,
        "album": p.album,
        "duration_ms": p.duration_ms,
        "ms_played": p.ms_played,
        "skipped": p.skipped,
        "source": p.source,
    }


def counted(p: SpotifyPlay) -> bool:
    return p.ms_played is None or p.ms_played >= MIN_PLAY_MS


def listened_ms(p: SpotifyPlay) -> int:
    return p.ms_played if p.ms_played is not None else (p.duration_ms or 0)


def plays_between(session: Session, start: date, end: date) -> list[SpotifyPlay]:
    lo, hi = range_bounds_utc(start, end)
    return session.exec(
        select(SpotifyPlay).where(SpotifyPlay.played_at >= lo, SpotifyPlay.played_at < hi)
    ).all()


def summarize(session: Session, start: date, end: date) -> dict:
    plays = [p for p in plays_between(session, start, end) if counted(p)]
    minutes = round(sum(listened_ms(p) for p in plays) / 60000)
    first_play = dict(
        session.exec(select(SpotifyPlay.artist_name, func.min(SpotifyPlay.played_at)).group_by(SpotifyPlay.artist_name)).all()
    )
    lo, hi = range_bounds_utc(start, end)
    new_artists = sorted(a for a, first in first_play.items() if lo <= to_utc(first) < hi)
    by_hour = Counter(to_local(p.played_at).hour for p in plays)
    return {
        "from": start,
        "to": end,
        "plays": len(plays),
        "minutes": minutes,
        "top_artists": Counter(p.artist_name for p in plays).most_common(10),
        "top_tracks": [
            {"track": t, "artist": a, "plays": n}
            for (t, a), n in Counter((p.track_name, p.artist_name) for p in plays).most_common(10)
        ],
        "new_artists": new_artists,
        "by_hour": [{"hour": h, "plays": by_hour.get(h, 0)} for h in range(24)],
        "late_night_plays": sum(by_hour.get(h, 0) for h in range(0, 5)),
    }


def handle(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except (NotConfigured, NotConnected) as e:
        raise HTTPException(409, str(e)) from None
    except SourceError as e:
        raise HTTPException(502, str(e)) from None


@router.get("/now")
def now(session: Session = Depends(get_session)) -> dict:
    """What's playing right now (live from Spotify)."""
    return {"now_playing": handle(spotify.now_playing, session)}


@router.get("/recent")
def recent(
    limit: int = Query(50, ge=1, le=500),
    before: datetime | None = None,
    session: Session = Depends(get_session),
) -> dict:
    """Your plays from the database: unlimited history, newest first."""
    q = select(SpotifyPlay).order_by(SpotifyPlay.played_at.desc()).limit(limit)
    if before:
        q = q.where(SpotifyPlay.played_at < to_utc(before))
    items = session.exec(q).all()
    return {
        "items": [play_out(p) for p in items],
        "next_before": iso(items[-1].played_at) if len(items) == limit else None,
    }


@router.get("/top")
def top(
    type: Literal["artists", "tracks"] = "artists",
    range: Literal["week", "6mo", "year"] = "week",
    limit: int = Query(20, ge=1, le=50),
    session: Session = Depends(get_session),
) -> dict:
    """Your top artists/tracks from the latest snapshot, with rank change since the one before."""
    time_range = spotify.TIME_RANGES[range]
    dates = session.exec(
        select(SpotifyTopItem.taken_on)
        .where(SpotifyTopItem.item_type == type, SpotifyTopItem.time_range == time_range)
        .distinct()
        .order_by(SpotifyTopItem.taken_on.desc())
        .limit(2)
    ).all()
    if not dates:
        return {"type": type, "range": range, "taken_on": None, "items": []}

    def snap(d: date) -> list[SpotifyTopItem]:
        return session.exec(
            select(SpotifyTopItem)
            .where(SpotifyTopItem.item_type == type, SpotifyTopItem.time_range == time_range,
                   SpotifyTopItem.taken_on == d)
            .order_by(SpotifyTopItem.rank)
        ).all()

    previous = {i.item_id: i.rank for i in snap(dates[1])} if len(dates) > 1 else {}
    items = []
    for i in snap(dates[0])[:limit]:
        change = None if not previous else (previous[i.item_id] - i.rank if i.item_id in previous else "new")
        items.append({"rank": i.rank, "name": i.name, "detail": i.detail, "image": i.image_url, "change": change})
    return {"type": type, "range": range, "taken_on": dates[0], "compared_to": dates[1] if len(dates) > 1 else None,
            "items": items}


@router.get("/stats")
def stats(
    start: date | None = Query(None, alias="from", description="Local date, default 6 days ago"),
    end: date | None = Query(None, alias="to", description="Local date, default today"),
    session: Session = Depends(get_session),
) -> dict:
    """Plays, minutes, top artists/tracks, new artists and listening by hour."""
    end = end or local_today()
    start = start or end - timedelta(days=6)
    if start > end:
        raise HTTPException(422, "'from' must be on or before 'to'")
    return summarize(session, start, end)


@router.get("/daily")
def daily(days: int = Query(14, ge=1, le=366), session: Session = Depends(get_session)) -> list[dict]:
    """Minutes listened per day."""
    end = local_today()
    start = end - timedelta(days=days - 1)
    per_day: dict[date, list[SpotifyPlay]] = defaultdict(list)
    for p in plays_between(session, start, end):
        if counted(p):
            per_day[to_local(p.played_at).date()].append(p)
    return [
        {
            "date": start + timedelta(days=i),
            "plays": len(per_day[start + timedelta(days=i)]),
            "minutes": round(sum(listened_ms(p) for p in per_day[start + timedelta(days=i)]) / 60000),
        }
        for i in range(days)
    ]


@router.get("/heatmap")
def heatmap(days: int = Query(28, ge=7, le=366), session: Session = Depends(get_session)) -> dict:
    """Plays by weekday and hour (your local time) over the last N days."""
    end = local_today()
    start = end - timedelta(days=days - 1)
    grid = [[0] * 24 for _ in range(7)]
    for p in plays_between(session, start, end):
        if counted(p):
            t = to_local(p.played_at)
            grid[t.weekday()][t.hour] += 1
    return {
        "from": start,
        "to": end,
        "weekdays": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        "plays": grid,
        "max": max(max(row) for row in grid),
    }
