"""Time helpers. Everything is stored as timezone-aware UTC; "today" uses your TIMEZONE."""

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.config import get_settings


def tz() -> ZoneInfo:
    return ZoneInfo(get_settings().timezone)


def utcnow() -> datetime:
    return datetime.now(UTC)


def to_utc(dt: datetime) -> datetime:
    """Convert to aware UTC. Naive datetimes are assumed to already be UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def parse_iso(value: str) -> datetime:
    """Parse an ISO timestamp like '2026-01-01T12:00:00Z' into aware UTC."""
    return to_utc(datetime.fromisoformat(value.replace("Z", "+00:00")))


def to_local(dt: datetime) -> datetime:
    return to_utc(dt).astimezone(tz())


def local_now() -> datetime:
    return datetime.now(tz())


def local_today() -> date:
    return local_now().date()


def local_to_utc(d: date, t: time) -> datetime:
    return datetime.combine(d, t, tzinfo=tz()).astimezone(UTC)


def day_bounds_utc(d: date) -> tuple[datetime, datetime]:
    """Start and end of a local calendar day, in UTC."""
    return local_to_utc(d, time.min), local_to_utc(d + timedelta(days=1), time.min)


def range_bounds_utc(start: date, end: date) -> tuple[datetime, datetime]:
    """From the start of local day `start` to the end of local day `end`, in UTC."""
    return day_bounds_utc(start)[0], day_bounds_utc(end)[1]


def iso(dt: datetime | None) -> str | None:
    """Datetime -> '2026-01-01T12:00:00Z'."""
    if dt is None:
        return None
    return to_utc(dt).replace(microsecond=0, tzinfo=None).isoformat() + "Z"


def local_input_to_utc(dt: datetime) -> datetime:
    """For times people type (due dates): naive means *your* local time, not UTC."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz())
    return dt.astimezone(UTC)
