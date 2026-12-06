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


# --- OAuth tokens (Spotify, Strava) ----------------------------------------------


class OAuthToken(SQLModel, table=True):
    provider: str = Field(primary_key=True)  # spotify | strava
    access_token: str
    refresh_token: str
    expires_at: datetime  # UTC
    scope: str | None = None


# --- Spotify ---------------------------------------------------------------------


class SpotifyPlay(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    played_at: datetime = Field(index=True)  # UTC
    track_id: str | None = Field(default=None, index=True)
    track_name: str
    artist_name: str = Field(index=True)  # primary artist
    artists: str  # all artists, comma-separated
    album: str | None = None
    duration_ms: int | None = None
    ms_played: int | None = None  # only known from the data export
    skipped: bool | None = None  # only known from the data export
    platform: str | None = None  # only known from the data export
    context_type: str | None = None  # playlist | album | artist
    context_uri: str | None = None
    source: str = "api"  # api | export
    export_ts: datetime | None = None  # set when an API play was matched to an export record


class SpotifyTopItem(SQLModel, table=True):
    """A snapshot of your top artists/tracks, taken once a day."""

    id: int | None = Field(default=None, primary_key=True)
    taken_on: Date = Field(index=True)
    item_type: str  # artists | tracks
    time_range: str  # short_term (~4 weeks) | medium_term (~6 months) | long_term (~1 year)
    rank: int
    item_id: str
    name: str
    detail: str | None = None  # artists for a track, genres for an artist
    image_url: str | None = None


# --- Workouts --------------------------------------------------------------------


class Workout(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("source", "external_id"),)

    id: int | None = Field(default=None, primary_key=True)
    source: str = "manual"  # manual | strava
    external_id: str | None = None  # Strava activity ID
    type: str = Field(index=True)  # run, ride, gym, walk, ...
    name: str | None = None
    started_at: datetime = Field(index=True)  # UTC
    duration_s: int
    moving_s: int | None = None
    distance_m: float | None = None
    elevation_m: float | None = None
    avg_hr: float | None = None
    max_hr: float | None = None
    calories: float | None = None
    kudos: int | None = None
    notes: str | None = None
    # No GPS / route maps on purpose (privacy rule 4).


class WorkoutExercise(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    workout_id: int = Field(foreign_key="workout.id", index=True)
    position: int = 0
    name: str = Field(index=True)
    sets: int | None = None
    reps: int | None = None
    weight_kg: float | None = None
