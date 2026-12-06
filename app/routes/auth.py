"""Browser login flows for Spotify and Strava.

Open /auth/spotify/login?api_key=YOUR_KEY in a browser once. The key goes in the URL
here only because a browser link can't send headers; it never leaves your server.
"""

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlmodel import Session

from app.auth import check_key
from app.db import get_session
from app.oauth import DONE_PAGE, check_state, new_state
from app.sources import spotify, strava
from app.sources.common import NotConfigured, SourceError

router = APIRouter(prefix="/auth", tags=["auth"])

PROVIDERS = {"spotify": spotify, "strava": strava}


def _provider(name: str):
    if name not in PROVIDERS:
        raise HTTPException(404, f"Unknown provider '{name}'.")
    return PROVIDERS[name]


@router.get("/{provider}/login")
def login(provider: str, api_key: str = Query(...), session: Session = Depends(get_session)):
    check_key(api_key)
    mod = _provider(provider)
    try:
        url = mod.authorize_url(new_state(session, provider))
    except NotConfigured as e:
        raise HTTPException(409, str(e)) from None
    return RedirectResponse(url)


@router.get("/{provider}/callback", response_class=HTMLResponse)
def callback(
    provider: str,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    session: Session = Depends(get_session),
):
    mod = _provider(provider)
    check_state(session, provider, state)
    if error or not code:
        raise HTTPException(400, f"{provider.title()} login was cancelled or failed: {error or 'no code'}")
    try:
        mod.exchange_code(session, code)
    except SourceError as e:
        raise HTTPException(502, str(e)) from None
    return DONE_PAGE.format(name=provider.title())
