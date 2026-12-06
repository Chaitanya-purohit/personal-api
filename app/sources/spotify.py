"""Spotify: recently played, now playing and top artists/tracks (Web API, Dev Mode)."""

from datetime import timedelta
from urllib.parse import urlencode

import httpx
from sqlmodel import Session, select

from app.config import get_settings
from app.events import upsert_event
from app.models import OAuthToken, SpotifyPlay, SpotifyTopItem
from app.oauth import save_token
from app.sources.common import NotConfigured, NotConnected, SourceError
from app.state import set_state
from app.timeutil import iso, local_today, parse_iso, utcnow

AUTH_URL = "https://accounts.spotify.com/authorize"
TOKEN_URL = "https://accounts.spotify.com/api/token"
API = "https://api.spotify.com/v1"
SCOPES = [
    "user-read-recently-played",
    "user-top-read",
    "user-read-currently-playing",
    "user-read-playback-state",
    "user-library-read",
    "playlist-read-private",
    "user-follow-read",
]
TIME_RANGES = {"week": "short_term", "6mo": "medium_term", "year": "long_term"}


def _settings():
    s = get_settings()
    if not s.spotify_client_id or not s.spotify_client_secret:
        raise NotConfigured("Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env.")
    return s


def authorize_url(state: str) -> str:
    s = _settings()
    params = {
        "client_id": s.spotify_client_id,
        "response_type": "code",
        "redirect_uri": s.spotify_redirect_uri,
        "scope": " ".join(SCOPES),
        "state": state,
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def _token_request(client: httpx.Client, data: dict) -> dict:
    s = _settings()
    r = client.post(TOKEN_URL, data=data, auth=(s.spotify_client_id, s.spotify_client_secret))
    if r.status_code != 200:
        raise SourceError(f"Spotify token error {r.status_code}: {r.text[:200]}")
    return r.json()


def _store(session: Session, body: dict) -> OAuthToken:
    return save_token(
        session,
        "spotify",
        body["access_token"],
        body.get("refresh_token"),
        utcnow() + timedelta(seconds=int(body.get("expires_in", 3600))),
        body.get("scope"),
    )


def exchange_code(session: Session, code: str, client: httpx.Client | None = None) -> None:
    with _maybe_client(client) as c:
        body = _token_request(
            c, {"grant_type": "authorization_code", "code": code, "redirect_uri": _settings().spotify_redirect_uri}
        )
    _store(session, body)


def access_token(session: Session, client: httpx.Client) -> str:
    tok = session.get(OAuthToken, "spotify")
    if not tok:
        raise NotConnected("Spotify isn't connected. Open /auth/spotify/login?api_key=YOUR_KEY in a browser.")
    if tok.expires_at - timedelta(seconds=60) <= utcnow():
        body = _token_request(client, {"grant_type": "refresh_token", "refresh_token": tok.refresh_token})
        tok = _store(session, body)
    return tok.access_token


class _maybe_client:
    """Use the given client, or open (and later close) a default one."""

    def __init__(self, client: httpx.Client | None):
        self.client, self.own = client, client is None

    def __enter__(self) -> httpx.Client:
        if self.own:
            self.client = httpx.Client(timeout=30)
        return self.client

    def __exit__(self, *exc):
        if self.own:
            self.client.close()


def _get(session: Session, client: httpx.Client, path: str, params: dict | None = None) -> httpx.Response:
    _settings()
    token = access_token(session, client)
    r = client.get(f"{API}{path}", params=params, headers={"Authorization": f"Bearer {token}"})
    if r.status_code == 429:
        raise SourceError(f"Spotify rate limit; retry after {r.headers.get('Retry-After', '?')}s")
    if r.status_code >= 400:
        raise SourceError(f"Spotify {r.status_code} on {path}: {r.text[:200]}")
    return r


def _artists(track: dict) -> list[str]:
    return [a["name"] for a in track.get("artists", [])]


def _image(album: dict | None) -> str | None:
    images = (album or {}).get("images") or []
    return images[0]["url"] if images else None


def sync_recent(session: Session, client: httpx.Client | None = None) -> dict:
    """Save your last 50 plays. Runs every 45 min; 50 plays is ~2.5-3 hours of listening, so nothing falls off."""
    with _maybe_client(client) as c:
        items = _get(session, c, "/me/player/recently-played", {"limit": 50}).json().get("items", [])
    added = 0
    for item in items:
        track = item.get("track")
        if not track or not track.get("id"):
            continue
        played_at = parse_iso(item["played_at"])
        exists = session.exec(
            select(SpotifyPlay.id).where(SpotifyPlay.played_at == played_at, SpotifyPlay.track_id == track["id"])
        ).first()
        if exists:
            continue
        artists = _artists(track)
        context = item.get("context") or {}
        session.add(
            SpotifyPlay(
                played_at=played_at,
                track_id=track["id"],
                track_name=track["name"],
                artist_name=artists[0] if artists else "Unknown",
                artists=", ".join(artists),
                album=(track.get("album") or {}).get("name"),
                duration_ms=track.get("duration_ms"),
                context_type=context.get("type"),
                context_uri=context.get("uri"),
                source="api",
            )
        )
        upsert_event(
            session,
            source="spotify",
            type="play",
            external_id=f"{track['id']}@{iso(played_at)}",
            occurred_at=played_at,
            title=f"{track['name']} — {', '.join(artists)}",
            data={
                "album": (track.get("album") or {}).get("name"),
                "image": _image(track.get("album")),
                "url": (track.get("external_urls") or {}).get("spotify"),
            },
        )
        added += 1
    set_state(session, "spotify.last_sync", iso(utcnow()))
    session.commit()
    return {"plays_added": added}


def snapshot_top(session: Session, client: httpx.Client | None = None, force: bool = False) -> dict:
    """Save today's top 50 artists and tracks for all three time ranges (once a day)."""
    today = local_today()
    already = session.exec(select(SpotifyTopItem.id).where(SpotifyTopItem.taken_on == today)).first()
    if already and not force:
        return {"snapshot": "already taken today"}
    if already:
        for row in session.exec(select(SpotifyTopItem).where(SpotifyTopItem.taken_on == today)).all():
            session.delete(row)

    saved = 0
    with _maybe_client(client) as c:
        for item_type in ("artists", "tracks"):
            for time_range in TIME_RANGES.values():
                items = _get(session, c, f"/me/top/{item_type}", {"time_range": time_range, "limit": 50}).json()
                for rank, it in enumerate(items.get("items", []), start=1):
                    if item_type == "artists":
                        detail = ", ".join(it.get("genres") or []) or None
                        image = (it.get("images") or [{}])[0].get("url") if it.get("images") else None
                    else:
                        detail = ", ".join(_artists(it))
                        image = _image(it.get("album"))
                    session.add(
                        SpotifyTopItem(
                            taken_on=today,
                            item_type=item_type,
                            time_range=time_range,
                            rank=rank,
                            item_id=it["id"],
                            name=it["name"],
                            detail=detail,
                            image_url=image,
                        )
                    )
                    saved += 1
    set_state(session, "spotify_top.last_sync", iso(utcnow()))
    session.commit()
    return {"items_saved": saved}


def now_playing(session: Session, client: httpx.Client | None = None) -> dict | None:
    """What's playing right now, and on which device. None if nothing is playing."""
    with _maybe_client(client) as c:
        r = _get(session, c, "/me/player", {"additional_types": "track,episode"})
    if r.status_code == 204 or not r.content:
        return None
    body = r.json()
    item = body.get("item")
    if not item:
        return None
    device = body.get("device") or {}
    return {
        "is_playing": body.get("is_playing", False),
        "track": item.get("name"),
        "artists": ", ".join(_artists(item)) or (item.get("show") or {}).get("name"),
        "album": (item.get("album") or {}).get("name"),
        "image": _image(item.get("album")),
        "progress_ms": body.get("progress_ms"),
        "duration_ms": item.get("duration_ms"),
        "device": {"name": device.get("name"), "type": device.get("type")} if device else None,
        "shuffle": body.get("shuffle_state"),
        "repeat": body.get("repeat_state"),
    }
