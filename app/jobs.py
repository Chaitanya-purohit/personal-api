"""Which syncs run on a timer, and how often."""

from sqlmodel import Session

from app.scheduler import register
from app.sources import github


@register("github", minutes=60)
def github_job(session: Session) -> dict:
    return github.sync_github(session)
