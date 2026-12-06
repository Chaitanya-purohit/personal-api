"""Database tables."""

from datetime import datetime

from sqlalchemy import JSON, Column, UniqueConstraint
from sqlmodel import Field, SQLModel


class Event(SQLModel, table=True):
    """One thing that happened, from any source. The feed is built from these."""

    __table_args__ = (UniqueConstraint("source", "external_id"),)

    id: int | None = Field(default=None, primary_key=True)
    source: str = Field(index=True)  # github | spotify | workouts | classes
    type: str  # commit | play | workout | skip | late
    external_id: str  # unique per source, prevents duplicates
    occurred_at: datetime = Field(index=True)  # UTC
    title: str
    data: dict = Field(default_factory=dict, sa_column=Column(JSON))


class SyncState(SQLModel, table=True):
    """Small key/value store: last sync times, OAuth state, etc."""

    key: str = Field(primary_key=True)
    value: str


# --- Classes -------------------------------------------------------------------

from datetime import date as Date  # noqa: E402
from datetime import time as Time  # noqa: E402


class Course(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    code: str = Field(unique=True, index=True)  # e.g. CS201
    name: str
    days: str  # comma-separated: MON,WED,FRI
    start_time: Time  # local time
    end_time: Time
    term_start: Date
    term_end: Date
    max_allowed_absences: int | None = None


class ClassSession(SQLModel, table=True):
    """A class you marked. Classes you don't mark count as attended."""

    __table_args__ = (UniqueConstraint("course_id", "date"),)

    id: int | None = Field(default=None, primary_key=True)
    course_id: int = Field(foreign_key="course.id", index=True)
    date: Date
    status: str  # skipped | late | cancelled | attended
    reason: str | None = None
    note: str | None = None


class Holiday(SQLModel, table=True):
    date: Date = Field(primary_key=True)
    name: str
