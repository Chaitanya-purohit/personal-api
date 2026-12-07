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
    assert anon_client.get("/healthz").json()["status"] == "ok"


def test_pages_are_public_but_hold_no_data(anon_client):
    for path, title in [("/", "Home"), ("/academics", "Academics"), ("/health", "Health"), ("/music", "Music"),
                        ("/clubs", "Clubs"), ("/spending", "Spending")]:
        r = anon_client.get(path)
        assert r.status_code == 200 and "text/html" in r.headers["content-type"], path
        assert f"<title>{title}" in r.text and "Content-Security-Policy" in r.text
    for f in ("common.js", "home.js", "academics.js", "health.js", "music.js", "clubs.js", "spending.js",
              "style.css", "vendor/gsap.min.js"):
        assert anon_client.get(f"/static/{f}").status_code == 200, f
    assert anon_client.get("/school", follow_redirects=False).headers["location"] == "/academics"
    assert anon_client.get("/school/overview").status_code == 401
    assert anon_client.get("/spending/summary").status_code == 401
