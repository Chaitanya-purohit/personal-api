"""Which syncs run on a timer, and how often."""

from sqlmodel import Session

from app.scheduler import register
from app.sources import github, spotify, strava


@register("github", minutes=24 * 60)
def github_job(session: Session) -> dict:
    return github.sync_github(session)


@register("spotify", minutes=45)
def spotify_recent_job(session: Session) -> dict:
    return spotify.sync_recent(session)


@register("spotify_top", minutes=360)
def spotify_top_job(session: Session) -> dict:
    return spotify.snapshot_top(session)  # only does work once a day


@register("strava", minutes=24 * 60)
def strava_job(session: Session) -> dict:
    return strava.sync_strava(session)
