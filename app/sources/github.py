"""GitHub: pull your commits from every repo you own or contribute to."""

from datetime import timedelta

import httpx
from sqlmodel import Session

from app.config import get_settings
from app.events import upsert_event
from app.sources.common import NotConfigured, SourceError
from app.state import get_state, set_state
from app.timeutil import iso, parse_iso, utcnow

API = "https://api.github.com"
LAST_SYNC_KEY = "github.last_sync"
FIRST_SYNC_DAYS = 365


def make_client() -> httpx.Client:
    s = get_settings()
    return httpx.Client(
        base_url=API,
        headers={
            "Authorization": f"Bearer {s.github_token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        timeout=30,
    )


def _paginate(client: httpx.Client, url: str, params: dict | None = None):
    while url:
        r = client.get(url, params=params)
        if r.status_code == 409:  # empty repository
            return
        if r.status_code >= 400:
            raise SourceError(f"GitHub {r.status_code} on {url}: {r.text[:200]}")
        yield from r.json()
        url = r.links.get("next", {}).get("url")
        params = None  # the next URL already has them


def sync_github(session: Session, client: httpx.Client | None = None) -> dict:
    s = get_settings()
    if not s.github_token or not s.github_username:
        raise NotConfigured("Set GITHUB_TOKEN and GITHUB_USERNAME in .env.")

    last = get_state(session, LAST_SYNC_KEY)
    since = parse_iso(last) - timedelta(days=1) if last else utcnow() - timedelta(days=FIRST_SYNC_DAYS)
    started = utcnow()

    own_client = client is None
    client = client or make_client()
    repos_checked = commits_added = 0
    try:
        repos = _paginate(
            client,
            "/user/repos",
            {"affiliation": "owner,collaborator,organization_member", "sort": "pushed", "per_page": 100},
        )
        for repo in repos:
            pushed = repo.get("pushed_at")
            if not pushed or parse_iso(pushed) < since:
                continue
            repos_checked += 1
            commits = _paginate(
                client,
                f"/repos/{repo['full_name']}/commits",
                {"author": s.github_username, "since": iso(since), "per_page": 100},
            )
            for c in commits:
                message = (c["commit"]["message"] or "").splitlines()[0][:200]
                added = upsert_event(
                    session,
                    source="github",
                    type="commit",
                    external_id=c["sha"],
                    occurred_at=parse_iso(c["commit"]["author"]["date"]),
                    title=message or "(no message)",
                    data={
                        "repo": repo["full_name"],
                        "private": repo.get("private", False),
                        "sha": c["sha"][:7],
                        "url": c.get("html_url"),
                    },
                )
                commits_added += added
    finally:
        if own_client:
            client.close()

    set_state(session, LAST_SYNC_KEY, iso(started))
    session.commit()
    return {"repos_checked": repos_checked, "commits_added": commits_added}
