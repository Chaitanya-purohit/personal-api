"""OAuth helpers shared by Spotify and Strava: login state and token storage."""

import secrets
from datetime import datetime

from fastapi import HTTPException
from sqlmodel import Session

from app.models import OAuthToken
from app.state import delete_state, get_state, set_state


def new_state(session: Session, provider: str) -> str:
    state = secrets.token_urlsafe(24)
    set_state(session, f"oauth_state.{provider}", state)
    session.commit()
    return state


def check_state(session: Session, provider: str, state: str | None) -> None:
    expected = get_state(session, f"oauth_state.{provider}")
    if not expected or not state or not secrets.compare_digest(state, expected):
        raise HTTPException(400, "Login link expired or invalid. Start again from the login URL.")
    delete_state(session, f"oauth_state.{provider}")


def save_token(
    session: Session, provider: str, access: str, refresh: str | None, expires_at: datetime, scope: str | None
) -> OAuthToken:
    tok = session.get(OAuthToken, provider)
    if tok:
        tok.access_token = access
        tok.refresh_token = refresh or tok.refresh_token  # Spotify doesn't always send a new one
        tok.expires_at = expires_at
        tok.scope = scope or tok.scope
    else:
        tok = OAuthToken(provider=provider, access_token=access, refresh_token=refresh or "",
                         expires_at=expires_at, scope=scope)
    session.add(tok)
    session.commit()
    return tok


DONE_PAGE = """<!doctype html><meta charset="utf-8"><title>Connected</title>
<body style="font-family:system-ui;padding:3rem;text-align:center">
<h1>{name} connected</h1><p>You can close this tab. Data will sync in the background.</p></body>"""
