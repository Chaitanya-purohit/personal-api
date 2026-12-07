from datetime import UTC, datetime, timedelta

import pytest

from app import school
from app.models import Assignment, GradeCategory

# Fake course only. Timezone in tests: America/New_York.
CS = {"code": "CS101", "name": "Intro to Testing", "days": ["MON", "WED"], "start_time": "10:00",
      "end_time": "11:00", "term_start": "2026-01-01", "term_end": "2027-12-31"}


@pytest.fixture
def course(client):
    assert client.post("/classes/courses", json=CS).status_code == 201


def add(client, **kw):
    body = {"course": "CS101", "title": "HW", "kind": "homework", "due_at": "2026-11-10T23:59", **kw}
    r = client.post("/school/assignments", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_due_time_is_local(client, course):
    a = add(client)
    assert a["due_at"] == "2026-11-11T04:59:00Z"  # 23:59 New York = 04:59 UTC next day
    assert a["status"] == "overdue"


def test_submit_records_lead_time_and_feed(client, course):
    a = add(client, title="HW 1")
    r = client.post(f"/school/assignments/{a['id']}/submit", json={"submitted_at": "2026-11-10T09:59"})
    body = r.json()
    assert body["status"] == "submitted" and body["lead_hours"] == 14.0 and body["lead"] == "14h early"
    feed = client.get("/feed", params={"source": "school"}).json()["items"]
    assert feed[0]["title"] == "Submitted HW 1 (CS101) · 14h early"

    late = client.post(f"/school/assignments/{a['id']}/submit", json={"submitted_at": "2026-11-11T02:00"}).json()
    assert late["status"] == "late" and late["lead"] == "2h late"

    client.delete(f"/school/assignments/{a['id']}/submit")
    assert client.get("/feed", params={"source": "school"}).json()["items"] == []


def test_exams_cannot_be_submitted(client, course):
    e = add(client, kind="exam", title="Midterm")
    assert client.post(f"/school/assignments/{e['id']}/submit").status_code == 400
    assert e["status"] == "done"


def test_habits_buckets(client, course):
    for i, sub in enumerate(["2026-11-10T23:30", "2026-11-10T20:00", "2026-11-08T12:00", "2026-11-11T08:00"]):
        a = add(client, title=f"HW {i}")
        client.post(f"/school/assignments/{a['id']}/submit", json={"submitted_at": sub})
    h = client.get("/school/habits").json()["overall"]
    counts = {b["bucket"]: b["count"] for b in h["buckets"]}
    assert counts == {"Late": 1, "Under 1h": 1, "1–6h": 1, "6–24h": 0, "1–3 days": 1, "3+ days": 0}
    assert h["on_time_rate"] == 0.75 and h["last_minute_rate"] == 0.25


def test_upcoming_and_overview(client, course):
    soon = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    add(client, title="Soon", due_at=soon)
    add(client, title="Old overdue", due_at=(datetime.now(UTC) - timedelta(days=1)).isoformat())
    up = client.get("/school/upcoming").json()
    assert [a["title"] for a in up["overdue"]] == ["Old overdue"]
    assert [a["title"] for a in up["upcoming"]] == ["Soon"]
    ov = client.get("/school/overview").json()
    cs = ov["courses"][0]
    assert cs["due_this_week"] == 1 and cs["overdue"] == 1 and cs["next_due"]["title"] == "Soon"
    assert ov["totals"]["due_this_week"] == 1
    assert client.get("/today").json()["due"] is not None


def test_points_grade_then_weighted(client, course):
    a = add(client, title="HW 1", points_possible=10, category="Homework")
    b = add(client, title="Midterm", kind="exam", points_possible=100, category="Exams")
    client.patch(f"/school/assignments/{a['id']}", json={"points_earned": 10})
    client.patch(f"/school/assignments/{b['id']}", json={"points_earned": 70})

    g = client.get("/school/grades").json()[0]
    assert g["mode"] == "points" and g["percent"] == round(100 * 80 / 110, 2) and g["letter"] == "C-"

    r = client.put("/school/courses/CS101/grading", json={"categories": [
        {"name": "Homework", "weight": 40}, {"name": "Exams", "weight": 60}]})
    assert r.status_code == 200 and "warning" not in r.json()
    g = client.get("/school/grades").json()[0]
    assert g["mode"] == "weighted" and g["percent"] == 82.0 and g["letter"] == "B-"

    r = client.put("/school/courses/CS101/grading", json={"categories": [{"name": "Homework", "weight": 50}],
                                                         "scale": [["Pass", 60], ["Fail", 0]]})
    assert "warning" in r.json()
    g = client.get("/school/grades").json()[0]
    assert g["percent"] == 100.0 and g["letter"] == "Pass" and g["uncategorized"] == 1
    assert client.get("/school/grades/history").json()[0]["points"][-1]["percent"] == 100.0


def test_drop_lowest():
    items = [Assignment(title=str(i), due_at=datetime(2026, 1, i + 1, tzinfo=UTC), points_earned=e, points_possible=10,
                        category="hw") for i, e in enumerate([2, 8, 10])]
    g = school.grade(items, [GradeCategory(course_id=1, name="HW", weight=100, drop_lowest=1)], None)
    assert g["percent"] == 90.0


# --- projects and clubs ------------------------------------------------------------


def test_projects_link_commits(client, session):
    from app.events import upsert_event

    upsert_event(session, source="github", type="commit", external_id="x1", occurred_at=datetime.now(UTC),
                 title="work", data={"repo": "me/robot-arm"})
    session.commit()
    r = client.post("/projects", json={"name": "Robot arm", "repo": "me/Robot-Arm", "target_date": "2027-01-15"})
    assert r.status_code == 201 and r.json()["commits_30d"] == 1
    assert client.post("/projects", json={"name": "Bad", "repo": "not a repo"}).status_code == 422
    p = client.patch(f"/projects/{r.json()['id']}", json={"status": "paused"}).json()
    assert p["status"] == "paused" and len(p["commits_per_day"]) == 30


def test_clubs_meetings_and_attendance(client):
    r = client.post("/clubs", json={"name": "Robotics", "days": ["TUE"], "start_time": "18:00", "end_time": "19:00",
                                    "started_on": "2026-11-01"})
    assert r.status_code == 201
    club = r.json()
    assert client.post("/clubs", json={"name": "Bad", "days": ["TUE"]}).status_code == 422

    client.post(f"/clubs/{club['id']}/events", json={"date": "2026-11-07", "start_time": "09:00", "end_time": "17:00",
                                                     "title": "Hackathon"})
    assert client.post(f"/clubs/{club['id']}/skip", json={"date": "2026-11-05"}).status_code == 400  # a Thursday
    client.post(f"/clubs/{club['id']}/skip", json={"date": "2026-11-10"})
    client.post(f"/clubs/{club['id']}/cancel", json={"date": "2026-11-17"})
    c = client.get("/clubs/all").json()[0]
    # Tuesdays Nov 3 .. (today) plus the hackathon, minus one cancelled; one skipped
    assert c["skipped"] == 1 and c["attended"] == c["held"] - 1 and c["held"] >= 4
    assert isinstance(client.get("/clubs/upcoming", params={"days": 14}).json(), list)
