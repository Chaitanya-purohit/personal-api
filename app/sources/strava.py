"""Strava: pull your activities (works with a free Strava account). No GPS is stored."""

from datetime import UTC, datetime
from urllib.parse import urlencode

import httpx
from sqlalchemy import func
from sqlmodel import Session, select

from app.config import get_settings
from app.models import OAuthToken, Workout
from app.oauth import save_token
from app.sources.common import NotConfigured, NotConnected, SourceError
from app.state import set_state
from app.timeutil import iso, parse_iso, to_utc, utcnow
from app.workouts import sync_event

AUTH_URL = "https://www.strava.com/oauth/authorize"
TOKEN_URL = "https://www.strava.com/oauth/token"
API = "https://www.strava.com/api/v3"
SCOPE = "read,activity:read_all"
PER_PAGE = 100

# Strava sport_type -> our simpler type names
TYPE_MAP = {
    "Run": "run", "TrailRun": "run", "VirtualRun": "run",
    "Ride": "ride", "VirtualRide": "ride", "MountainBikeRide": "ride", "GravelRide": "ride", "EBikeRide": "ride",
    "Walk": "walk", "Hike": "hike", "Swim": "swim",
    "WeightTraining": "gym", "Crossfit": "gym", "Workout": "workout", "HighIntensityIntervalTraining": "hiit",
    "Yoga": "yoga", "Rowing": "row", "Elliptical": "elliptical", "StairStepper": "stairs",
}


def _settings():
    s = get_settings()
    if not s.strava_client_id or not s.strava_client_secret:
        raise NotConfigured("Set STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET in .env.")
    return s


def authorize_url(state: str) -> str:
    s = _settings()
    params = {
        "client_id": s.strava_client_id,
        "redirect_uri": s.strava_redirect_uri,
        "response_type": "code",
        "approval_prompt": "auto",
        "scope": SCOPE,
        "state": state,
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def _token_request(client: httpx.Client, data: dict) -> dict:
    s = _settings()
    r = client.post(TOKEN_URL, data={"client_id": s.strava_client_id, "client_secret": s.strava_client_secret, **data})
    if r.status_code != 200:
        raise SourceError(f"Strava token error {r.status_code}: {r.text[:200]}")
    return r.json()


def _store(session: Session, body: dict) -> OAuthToken:
    return save_token(
        session,
        "strava",
        body["access_token"],
        body.get("refresh_token"),
        datetime.fromtimestamp(int(body["expires_at"]), UTC),
        body.get("scope"),
    )


def exchange_code(session: Session, code: str, client: httpx.Client | None = None) -> None:
    own = client is None
    client = client or httpx.Client(timeout=30)
    try:
        _store(session, _token_request(client, {"code": code, "grant_type": "authorization_code"}))
    finally:
        if own:
            client.close()


def access_token(session: Session, client: httpx.Client) -> str:
    tok = session.get(OAuthToken, "strava")
    if not tok:
        raise NotConnected("Strava isn't connected. Open /auth/strava/login?api_key=YOUR_KEY in a browser.")
    if (to_utc(tok.expires_at) - utcnow()).total_seconds() < 120:
        tok = _store(session, _token_request(client, {"grant_type": "refresh_token",
                                                      "refresh_token": tok.refresh_token}))
    return tok.access_token


def map_activity(a: dict) -> dict:
    sport = a.get("sport_type") or a.get("type") or "Workout"
    return {
        "type": TYPE_MAP.get(sport, sport.lower()),
        "name": a.get("name"),
        "started_at": parse_iso(a["start_date"]),
        "duration_s": int(a.get("elapsed_time") or 0),
        "moving_s": a.get("moving_time"),
        "distance_m": a.get("distance") or None,
        "elevation_m": a.get("total_elevation_gain"),
        "avg_hr": a.get("average_heartrate"),
        "max_hr": a.get("max_heartrate"),
        "calories": a.get("calories"),
        "kudos": a.get("kudos_count"),
        # Deliberately ignored: map, start_latlng, end_latlng (privacy).
    }


def sync_strava(session: Session, client: httpx.Client | None = None) -> dict:
    _settings()
    own = client is None
    client = client or httpx.Client(timeout=30)
    added = updated = 0
    try:
        token = access_token(session, client)
        latest = session.exec(select(func.max(Workout.started_at)).where(Workout.source == "strava")).first()
        after = int(to_utc(latest).timestamp()) - 1 if latest else 0
        page = 1
        while True:
            r = client.get(
                f"{API}/athlete/activities",
                params={"after": after, "page": page, "per_page": PER_PAGE},
                headers={"Authorization": f"Bearer {token}"},
            )
            if r.status_code == 429:
                break  # rate limited; the next hourly run continues from here
            if r.status_code >= 400:
                raise SourceError(f"Strava {r.status_code}: {r.text[:200]}")
            activities = r.json()
            for a in activities:
                fields = map_activity(a)
                w = session.exec(
                    select(Workout).where(Workout.source == "strava", Workout.external_id == str(a["id"]))
                ).first()
                if w:
                    for k, v in fields.items():
                        setattr(w, k, v)
                    updated += 1
                else:
                    w = Workout(source="strava", external_id=str(a["id"]), **fields)
                    added += 1
                session.add(w)
                session.flush()
                sync_event(session, w)
            session.commit()
            if len(activities) < PER_PAGE:
                break
            page += 1
    finally:
        if own:
            client.close()
    set_state(session, "strava.last_sync", iso(utcnow()))
    session.commit()
    return {"activities_added": added, "activities_updated": updated}
