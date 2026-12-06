from datetime import UTC, datetime

from app.events import upsert_event
from app.models import SpotifyPlay


def test_empty_day(client):
    r = client.get("/today", params={"date": "2026-11-04"}).json()
    assert r["summary"] == "Nothing logged yet."
    assert r["music"]["now_playing"] is None


def test_full_day(client, session):
    # Wed 2026-11-04 (fake data), America/New_York
    upsert_event(session, source="github", type="commit", external_id="a1",
                 occurred_at=datetime(2026, 11, 4, 18, tzinfo=UTC), title="Fix bug", data={"repo": "me/x"})
    for i in range(20):
        session.add(SpotifyPlay(played_at=datetime(2026, 11, 4, 20, i, tzinfo=UTC), track_id=f"t{i}",
                                track_name=f"Song {i}", artist_name="Test Artist", artists="Test Artist",
                                duration_ms=180_000))
    session.commit()
    client.post("/workouts", json={"type": "run", "duration_min": 30, "distance_km": 5,
                                   "started_at": "2026-11-04T11:00:00Z"})
    client.post("/classes/courses", json={"code": "CS101", "name": "Fake", "days": ["WED"], "start_time": "08:00",
                                          "end_time": "09:00", "term_start": "2026-11-01", "term_end": "2026-12-01"})
    client.post("/classes/courses", json={"code": "MA1", "name": "Fake 2", "days": ["WED"], "start_time": "10:00",
                                          "end_time": "11:00", "term_start": "2026-11-01", "term_end": "2026-12-01"})
    client.post("/classes/CS101/skip", json={"date": "2026-11-04", "reason": "tired"})

    r = client.get("/today", params={"date": "2026-11-04"}).json()
    assert r["summary"] == "1 commit · 1h music · run 30 min · skipped 1 of 2 classes"
    assert r["music"]["top_artist"] == "Test Artist" and r["music"]["plays"] == 20
    assert r["commits"]["repos"] == ["me/x"]
    assert [c["status"] for c in r["classes"]] == ["skipped", "attended"]
