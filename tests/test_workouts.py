from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.config import get_settings
from app.models import OAuthToken, Workout
from app.sources import strava

GYM = {
    "type": "Gym",
    "name": "Push day",
    "started_at": "2026-12-05T22:00:00Z",
    "duration_min": 60,
    "exercises": [
        {"name": "Bench press", "sets": 4, "reps": 8, "weight_kg": 60},
        {"name": "Overhead press", "sets": 3, "reps": 10, "weight_kg": 30},
    ],
}


def test_manual_crud_and_feed(client):
    r = client.post("/workouts", json=GYM)
    assert r.status_code == 201
    w = r.json()
    assert w["type"] == "gym" and len(w["exercises"]) == 2

    feed = client.get("/feed", params={"source": "workouts"}).json()["items"]
    assert feed[0]["title"] == "Gym · 1h · 2 exercises"

    r = client.patch(f"/workouts/{w['id']}", json={"duration_min": 75, "exercises": [{"name": "Bench press", "weight_kg": 65}]})
    assert r.json()["duration_min"] == 75 and len(r.json()["exercises"]) == 1
    assert client.get("/feed", params={"source": "workouts"}).json()["items"][0]["title"] == "Gym · 1h15m · 1 exercise"

    assert client.get("/workouts/prs").json()["lifts"][0]["weight_kg"] == 65

    assert client.delete(f"/workouts/{w['id']}").status_code == 204
    assert client.get(f"/workouts/{w['id']}").status_code == 404
    assert client.get("/feed", params={"source": "workouts"}).json()["items"] == []


def test_validation(client):
    assert client.post("/workouts", json={"type": "run", "duration_min": 0}).status_code == 422


# --- Strava ----------------------------------------------------------------------

ACTIVITIES = [
    {"id": 111, "name": "Morning Run", "sport_type": "Run", "start_date": "2026-12-04T12:00:00Z",
     "elapsed_time": 1800, "moving_time": 1500, "distance": 5000.0, "total_elevation_gain": 20.0,
     "average_heartrate": 150.0, "max_heartrate": 175.0, "kudos_count": 3,
     "map": {"summary_polyline": "SECRET"}, "start_latlng": [1.0, 2.0], "end_latlng": [1.0, 2.0]},
    {"id": 222, "name": "Lift", "sport_type": "WeightTraining", "start_date": "2026-12-03T22:00:00Z",
     "elapsed_time": 3600, "moving_time": 3600, "distance": 0.0},
]


@pytest.fixture
def configured(monkeypatch, session):
    monkeypatch.setenv("STRAVA_CLIENT_ID", "123")
    monkeypatch.setenv("STRAVA_CLIENT_SECRET", "secret")
    get_settings.cache_clear()
    session.add(OAuthToken(provider="strava", access_token="a", refresh_token="r",
                           expires_at=datetime.now(UTC) + timedelta(hours=5)))
    session.commit()


def fake_strava():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v3/athlete/activities":
            page = int(request.url.params["page"])
            return httpx.Response(200, json=ACTIVITIES if page == 1 else [])
        raise AssertionError(str(request.url))

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_strava_sync(session, client, configured):
    assert strava.sync_strava(session, fake_strava()) == {"activities_added": 2, "activities_updated": 0}
    assert strava.sync_strava(session, fake_strava())["activities_added"] == 0

    runs = client.get("/workouts", params={"type": "run"}).json()
    assert runs[0]["distance_km"] == 5.0 and runs[0]["pace"] == "5:00 /km"
    assert "SECRET" not in str(client.get("/workouts").json())  # no GPS stored

    gym = client.get("/workouts", params={"type": "gym"}).json()[0]
    assert gym["distance_km"] is None

    prs = client.get("/workouts/prs").json()
    assert prs["fastest_run_5k_plus"]["pace"] == "5:00 /km"

    stats = client.get("/workouts/stats", params={"weeks": 4}).json()
    assert stats["total_workouts"] == 2 and stats["by_type"]["run"]["km"] == 5.0
    assert stats["current_streak_weeks"] >= 1


def test_strava_login_link(anon_client, configured):
    r = anon_client.get("/auth/strava/login", params={"api_key": "test-key"}, follow_redirects=False)
    assert r.status_code == 307 and "activity%3Aread_all" in r.headers["location"]
