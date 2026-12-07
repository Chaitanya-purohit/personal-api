from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.config import get_settings
from app.models import OAuthToken
from app.sources import spotify

# Fake tracks only.
def track(i, artist="Test Artist"):
    return {
        "id": f"t{i}",
        "name": f"Song {i}",
        "duration_ms": 180_000,
        "artists": [{"name": artist}],
        "album": {"name": "Album", "images": [{"url": "https://img/1"}]},
        "external_urls": {"spotify": f"https://open.spotify.com/track/t{i}"},
    }


RECENT = {
    "items": [
        {"track": track(1), "played_at": "2026-12-05T14:00:00.000Z", "context": {"type": "playlist", "uri": "spotify:playlist:x"}},
        {"track": track(2, "Other Artist"), "played_at": "2026-12-05T13:55:00.000Z", "context": None},
    ]
}


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv("SPOTIFY_CLIENT_ID", "cid")
    monkeypatch.setenv("SPOTIFY_CLIENT_SECRET", "secret")
    get_settings.cache_clear()


def connect(session, expired=False):
    session.add(OAuthToken(provider="spotify", access_token="old", refresh_token="refresh",
                           expires_at=datetime.now(UTC) + timedelta(hours=-1 if expired else 1)))
    session.commit()


def fake_spotify(calls=None):
    def handler(request: httpx.Request) -> httpx.Response:
        if calls is not None:
            calls.append(request)
        url = str(request.url)
        if url.startswith(spotify.TOKEN_URL):
            return httpx.Response(200, json={"access_token": "new", "expires_in": 3600, "scope": "x"})
        path = request.url.path.removeprefix("/v1")
        if path == "/me/player/recently-played":
            return httpx.Response(200, json=RECENT)
        if path.startswith("/me/top/"):
            kind = path.rsplit("/", 1)[-1]
            if kind == "artists":
                return httpx.Response(200, json={"items": [{"id": "a1", "name": "Test Artist", "genres": ["indie"], "images": []}]})
            return httpx.Response(200, json={"items": [track(1), track(2)]})
        if path == "/me/player":
            return httpx.Response(200, json={"is_playing": True, "progress_ms": 1000, "item": track(3),
                                             "device": {"name": "iPhone", "type": "Smartphone"}})
        raise AssertionError(f"unexpected {url}")

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_not_connected(client, configured):
    r = client.post("/sync/spotify")
    assert r.json()["status"] == "skipped" and "isn't connected" in r.json()["reason"]


def test_login_redirect_needs_key(anon_client, configured):
    assert anon_client.get("/auth/spotify/login", params={"api_key": "nope"}).status_code == 401
    r = anon_client.get("/auth/spotify/login", params={"api_key": "test-key"}, follow_redirects=False)
    assert r.status_code == 307
    q = parse_qs(urlparse(r.headers["location"]).query)
    assert q["client_id"] == ["cid"] and "user-top-read" in q["scope"][0]
    # callback with a wrong state is rejected
    assert anon_client.get("/auth/spotify/callback", params={"code": "x", "state": "wrong"}).status_code == 400


def test_sync_recent_dedupes_and_refreshes(session, client, configured):
    connect(session, expired=True)
    calls = []
    assert spotify.sync_recent(session, fake_spotify(calls)) == {"plays_added": 2}
    assert spotify.sync_recent(session, fake_spotify()) == {"plays_added": 0}
    assert any(str(c.url).startswith(spotify.TOKEN_URL) for c in calls)  # refreshed expired token
    assert session.get(OAuthToken, "spotify").access_token == "new"
    assert session.get(OAuthToken, "spotify").refresh_token == "refresh"  # kept the old one

    recent = client.get("/music/recent").json()["items"]
    assert [p["track"] for p in recent] == ["Song 1", "Song 2"]
    feed = client.get("/feed", params={"source": "spotify"}).json()["items"]
    assert feed[0]["title"] == "Song 1 — Test Artist"

    stats = client.get("/music/stats", params={"from": "2026-12-01", "to": "2026-12-06"}).json()
    assert stats["plays"] == 2 and stats["minutes"] == 6
    assert sorted(stats["new_artists"]) == ["Other Artist", "Test Artist"]


def test_top_snapshot_and_change(session, client, configured):
    connect(session)
    spotify.snapshot_top(session, fake_spotify())
    assert spotify.snapshot_top(session, fake_spotify()) == {"snapshot": "already taken today"}
    top = client.get("/music/top", params={"type": "tracks", "range": "year"}).json()
    assert [i["name"] for i in top["items"]] == ["Song 1", "Song 2"]
    assert top["items"][0]["change"] is None  # nothing to compare to yet
    artists = client.get("/music/top", params={"type": "artists"}).json()
    assert artists["items"][0]["detail"] == "indie"


def test_now_playing(session, configured):
    connect(session)
    now = spotify.now_playing(session, fake_spotify())
    assert now["track"] == "Song 3" and now["device"]["type"] == "Smartphone"


def test_heatmap(session, client):
    from app.models import SpotifyPlay

    # 2026-12-05 14:00 UTC = Saturday 09:00 in New York
    session.add(SpotifyPlay(played_at=datetime(2026, 12, 5, 14, 0, tzinfo=UTC), track_name="Song", artist_name="A",
                            artists="A", duration_ms=200_000))
    session.commit()
    r = client.get("/music/heatmap", params={"days": 28}).json()
    assert r["plays"][5][9] == 1 and r["max"] == 1
