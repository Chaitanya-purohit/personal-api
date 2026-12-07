from datetime import UTC, datetime, timedelta

from app.events import upsert_event


def add(session, n, source="github", start=datetime(2026, 1, 1, 12, tzinfo=UTC)):
    for i in range(n):
        upsert_event(
            session,
            source=source,
            type="commit",
            external_id=f"{source}-{i}",
            occurred_at=start + timedelta(minutes=i),
            title=f"event {i}",
        )
    session.commit()


def test_health_needs_no_key(anon_client):
    assert anon_client.get("/health").json()["status"] == "ok"


def test_homepage_is_public_but_has_no_data(anon_client):
    r = anon_client.get("/")
    assert r.status_code == 200 and "text/html" in r.headers["content-type"]
    assert "Content-Security-Policy" in r.text
    assert anon_client.get("/static/app.js").status_code == 200
    assert anon_client.get("/static/style.css").status_code == 200


def test_feed_requires_key(anon_client):
    assert anon_client.get("/feed").status_code == 401
    assert anon_client.get("/feed", headers={"X-API-Key": "wrong"}).status_code == 401


def test_feed_newest_first_and_paging(client, session):
    add(session, 5)
    page1 = client.get("/feed", params={"limit": 3}).json()
    assert [e["title"] for e in page1["items"]] == ["event 4", "event 3", "event 2"]
    assert page1["items"][0]["occurred_at"] == "2026-01-01T12:04:00Z"
    page2 = client.get("/feed", params={"limit": 3, "before": page1["next_before"]}).json()
    assert [e["title"] for e in page2["items"]] == ["event 1", "event 0"]
    assert page2["next_before"] is None


def test_feed_source_filter(client, session):
    add(session, 2, "github")
    add(session, 1, "spotify")
    items = client.get("/feed", params={"source": "spotify"}).json()["items"]
    assert len(items) == 1 and items[0]["source"] == "spotify"


def test_upsert_does_not_duplicate(session):
    add(session, 1)
    add(session, 1)
    from sqlmodel import select

    from app.models import Event

    assert len(session.exec(select(Event)).all()) == 1


def test_missing_api_key_setting_returns_503(anon_client, monkeypatch):
    monkeypatch.setenv("API_KEY", "")
    from app.config import get_settings

    get_settings.cache_clear()
    r = anon_client.get("/feed", headers={"X-API-Key": "anything"})
    assert r.status_code == 503


def test_school_page_is_public_but_has_no_data(anon_client):
    r = anon_client.get("/school")
    assert r.status_code == 200 and "School · Personal API" in r.text
    for f in ("school.js", "common.js", "vendor/gsap.min.js"):
        assert anon_client.get(f"/static/{f}").status_code == 200
    assert anon_client.get("/school/overview").status_code == 401
