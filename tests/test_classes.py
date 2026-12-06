from datetime import date

import pytest

from app import classes as logic

# Fake courses only (privacy rule 6). Term: Mon 2026-11-02 .. Fri 2026-11-27.
CS = {
    "code": "cs101",
    "name": "Intro to Testing",
    "days": ["MON", "WED"],
    "start_time": "08:00",
    "end_time": "09:15",
    "term_start": "2026-11-02",
    "term_end": "2026-11-27",
    "max_allowed_absences": 3,
}
MATH = {**CS, "code": "MA200", "name": "Made-up Math", "days": ["TUE"], "start_time": "13:00",
        "end_time": "14:00", "max_allowed_absences": None}


@pytest.fixture
def courses(client):
    assert client.post("/classes/courses", json=CS).status_code == 201
    assert client.post("/classes/courses", json=MATH).status_code == 201


def test_course_validation(client):
    bad = {**CS, "end_time": "07:00"}
    assert client.post("/classes/courses", json=bad).status_code == 422
    client.post("/classes/courses", json=CS)
    assert client.post("/classes/courses", json=CS).status_code == 409


def test_today_lists_classes(client, courses):
    day = client.get("/classes/today", params={"date": "2026-11-04"}).json()  # a Wednesday, in the past
    assert [c["code"] for c in day["classes"]] == ["CS101"]
    assert day["classes"][0]["status"] == "attended"  # unmarked past class = attended


def test_skip_budget_and_feed(client, courses):
    r = client.post("/classes/cs101/skip", json={"date": "2026-11-04", "reason": "overslept"})
    assert r.status_code == 200
    assert r.json()["skips_left"] == 2

    feed = client.get("/feed", params={"source": "classes"}).json()["items"]
    assert feed[0]["title"] == "Skipped CS101 (overslept)"
    assert feed[0]["occurred_at"] == "2026-11-04T13:00:00Z"  # 08:00 New York

    # wrong day
    assert client.post("/classes/cs101/skip", json={"date": "2026-11-03"}).status_code == 400

    # undo
    assert client.delete("/classes/CS101/sessions/2026-11-04").status_code == 204
    assert client.get("/feed", params={"source": "classes"}).json()["items"] == []


def test_attendance_holidays_and_cancellations(client, courses):
    client.post("/classes/holidays", json={"start": "2026-11-25", "end": "2026-11-27", "name": "Thanksgiving"})
    client.post("/classes/CS101/cancel", json={"date": "2026-11-09"})
    client.post("/classes/CS101/skip", json={"date": "2026-11-11", "reason": "tired"})
    client.post("/classes/CS101/late", json={"date": "2026-11-16"})

    a = client.get("/classes/attendance", params={"as_of": "2026-11-30"}).json()
    cs = next(c for c in a["courses"] if c["code"] == "CS101")
    # Mon/Wed in Nov 2-27 = 8 meetings; minus Wed 25 (holiday), minus Mon 9 (cancelled) = 6
    assert cs["held"] == 6
    assert cs["skipped"] == 1 and cs["late"] == 1
    assert cs["attendance_rate"] == round(5 / 6, 3)
    assert cs["skips_left"] == 2

    p = client.get("/classes/patterns").json()
    assert p["by_weekday"] == [["WED", 1]]
    assert p["by_reason"] == [["tired", 1]]


def test_budget_message(client, courses):
    for d in ["2026-11-02", "2026-11-04", "2026-11-09"]:
        client.post("/classes/CS101/skip", json={"date": d})
    assert "used all" in client.get("/classes/CS101/budget").json()["message"]
    assert "No absence limit" in client.get("/classes/MA200/budget").json()["message"]


def test_meeting_dates():
    from app.models import Course

    c = Course(code="X", name="x", days="TUE", start_time="09:00", end_time="10:00",
               term_start=date(2026, 11, 2), term_end=date(2026, 11, 30))
    assert logic.meeting_dates(c, date(2026, 11, 1), date(2026, 11, 30), {date(2026, 11, 10)}) == [
        date(2026, 11, 3), date(2026, 11, 17), date(2026, 11, 24)]


def test_patch_course(client, courses):
    r = client.patch("/classes/courses/CS101", json={"max_allowed_absences": 5, "days": ["MON"]})
    assert r.status_code == 200 and r.json()["days"] == ["MON"]
    assert client.patch("/classes/courses/CS101", json={"end_time": "07:00"}).status_code == 422
    assert client.get("/classes/courses").json()[0]["end_time"] == "09:15"
