"""Personal projects, linked to GitHub commits when you give a repo."""

from collections import Counter
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.db import get_session
from app.models import Event, Project
from app.timeutil import iso, local_today, range_bounds_utc, to_local

router = APIRouter(prefix="/projects", tags=["projects"])

Status = Literal["active", "paused", "done"]


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=80, examples=["Personal API"])
    description: str | None = Field(None, max_length=300)
    status: Status = "active"
    repo: str | None = Field(None, pattern=r"^[\w.-]+/[\w.-]+$", examples=["me/personal-api"])
    started_on: date | None = None
    target_date: date | None = None


class ProjectPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=80)
    description: str | None = None
    status: Status | None = None
    repo: str | None = Field(None, pattern=r"^[\w.-]+/[\w.-]+$")
    started_on: date | None = None
    target_date: date | None = None


def _get(session: Session, project_id: int) -> Project:
    p = session.get(Project, project_id)
    if not p:
        raise HTTPException(404, f"No project {project_id}.")
    return p


def _commits_by_repo(session: Session, days: int = 30) -> tuple[dict, dict, date]:
    end = local_today()
    start = end - timedelta(days=days - 1)
    lo, hi = range_bounds_utc(start, end)
    per_day: dict[str, Counter] = {}
    last: dict[str, str] = {}
    for e in session.exec(select(Event).where(Event.source == "github", Event.occurred_at >= lo, Event.occurred_at < hi)).all():
        repo = (e.data.get("repo") or "").lower()
        per_day.setdefault(repo, Counter())[to_local(e.occurred_at).date()] += 1
        if repo not in last or iso(e.occurred_at) > last[repo]:
            last[repo] = iso(e.occurred_at)
    return per_day, last, start


def project_out(p: Project, per_day: dict, last: dict, start: date, days: int = 30) -> dict:
    key = (p.repo or "").lower()
    counts = per_day.get(key, Counter())
    today = local_today()
    return {
        "id": p.id,
        "name": p.name,
        "description": p.description,
        "status": p.status,
        "repo": p.repo,
        "started_on": p.started_on,
        "target_date": p.target_date,
        "days_left": (p.target_date - today).days if p.target_date else None,
        "commits_30d": sum(counts.values()),
        "last_commit_at": last.get(key),
        "commits_per_day": [counts.get(start + timedelta(days=i), 0) for i in range(days)] if p.repo else [],
    }


@router.post("", status_code=201)
def create_project(body: ProjectIn, session: Session = Depends(get_session)) -> dict:
    p = Project(**body.model_dump(exclude={"started_on"}), started_on=body.started_on or local_today())
    session.add(p)
    session.commit()
    return project_out(p, *_commits_by_repo(session))


@router.get("")
def list_projects(session: Session = Depends(get_session)) -> list[dict]:
    order = {"active": 0, "paused": 1, "done": 2}
    rows = sorted(session.exec(select(Project)).all(), key=lambda p: (order.get(p.status, 3), p.name.lower()))
    data = _commits_by_repo(session)
    return [project_out(p, *data) for p in rows]


@router.patch("/{project_id}")
def update_project(project_id: int, body: ProjectPatch, session: Session = Depends(get_session)) -> dict:
    p = _get(session, project_id)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    session.add(p)
    session.commit()
    return project_out(p, *_commits_by_repo(session))


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: int, session: Session = Depends(get_session)) -> Response:
    session.delete(_get(session, project_id))
    session.commit()
    return Response(status_code=204)
