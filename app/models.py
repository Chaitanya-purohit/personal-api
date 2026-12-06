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
