import httpx

from app.config import get_settings
from app.sources import github

REPOS = [
    {"full_name": "me/personal-api", "private": False, "pushed_at": "2099-01-01T00:00:00Z"},
    {"full_name": "me/old-thing", "private": True, "pushed_at": "2000-01-01T00:00:00Z"},
    {"full_name": "me/empty", "private": False, "pushed_at": "2099-01-01T00:00:00Z"},
]
COMMITS = [
    {
        "sha": "abc1234567",
        "html_url": "https://github.com/me/personal-api/commit/abc1234567",
        "commit": {"message": "Add feed\n\nlong body", "author": {"date": "2026-12-05T15:00:00Z"}},
    },
    {
        "sha": "def7654321",
        "html_url": "https://github.com/me/personal-api/commit/def7654321",
        "commit": {"message": "Initial commit", "author": {"date": "2026-12-04T15:00:00Z"}},
    },
]


def fake_github() -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/user/repos":
            return httpx.Response(200, json=REPOS)
        if path == "/repos/me/personal-api/commits":
            assert request.url.params["author"] == "me"
            return httpx.Response(200, json=COMMITS)
        if path == "/repos/me/empty/commits":
            return httpx.Response(409, json={"message": "Git Repository is empty."})
        raise AssertionError(f"unexpected call {path}")

    return httpx.Client(base_url=github.API, transport=httpx.MockTransport(handler))


def configure(monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "fake")
    monkeypatch.setenv("GITHUB_USERNAME", "me")
    get_settings.cache_clear()


def test_sync_adds_commits_once(session, client, monkeypatch):
    configure(monkeypatch)
    result = github.sync_github(session, fake_github())
    assert result == {"repos_checked": 2, "commits_added": 2}
    again = github.sync_github(session, fake_github())
    assert again["commits_added"] == 0

    feed = client.get("/feed", params={"source": "github"}).json()["items"]
    assert [e["title"] for e in feed] == ["Add feed", "Initial commit"]
    assert feed[0]["data"]["repo"] == "me/personal-api"


def test_sync_without_settings_is_skipped(client):
    r = client.post("/sync/github")
    assert r.status_code == 200 and r.json()["status"] == "skipped"


def test_stats(session, client, monkeypatch):
    configure(monkeypatch)
    github.sync_github(session, fake_github())
    stats = client.get("/github/stats", params={"days": 366}).json()
    assert stats["total"] == 2
    assert stats["by_repo"] == [["me/personal-api", 2]]
    assert client.get("/sync").json()["github"]["last_sync"] is not None


def test_sync_intervals(client):
    s = client.get("/sync").json()
    assert s["spotify"]["every_minutes"] == 45
    assert s["github"]["every_minutes"] == 1440
    assert s["strava"]["every_minutes"] == 1440
