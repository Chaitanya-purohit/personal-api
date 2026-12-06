"""Read/write small values in the sync_state table."""

from sqlmodel import Session

from app.models import SyncState


def get_state(session: Session, key: str) -> str | None:
    row = session.get(SyncState, key)
    return row.value if row else None


def set_state(session: Session, key: str, value: str) -> None:
    row = session.get(SyncState, key)
    if row:
        row.value = value
    else:
        session.add(SyncState(key=key, value=value))


def delete_state(session: Session, key: str) -> None:
    row = session.get(SyncState, key)
    if row:
        session.delete(row)
