"""Fill an EMPTY database with made-up data, to preview the dashboard.

    DATABASE_URL=sqlite:///data/demo.db uv run python -m app.demo

Everything here is fake (privacy rule 6). It refuses to touch a database that already
has data, so it can't mix into your real history.
"""

import random
import sys
from datetime import time, timedelta

from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.auth import require_api_key
from app.db import get_engine, init_db
from app.events import upsert_event
from app.main import app
from app.models import Course, Event, SpotifyPlay, SpotifyTopItem, Workout
from app.timeutil import iso, local_to_utc, local_today, utcnow  # noqa: F401
from app.workouts import sync_event

ARTISTS = {
    "Paper Moons": ["Static Bloom", "Neon Harbor", "Slow Orbit", "Glass Rooms"],
    "Mira Vale": ["Northbound", "Cold Coffee", "Late Bus"],
    "Low Tide Radio": ["Undertow", "Signal Fade", "Weekend Ghost"],
    "The Static Hearts": ["Overdrive", "Paper Planes"],
    "Juno Park": ["Lanterns", "Afterglow", "Small Hours"],
    "Kite Theory": ["Updraft", "Tailwind"],
}
REPOS = ["me/personal-api", "me/cs201-homework", "me/dotfiles"]
MESSAGES = ["Fix off-by-one in pagination", "Add tests for parser", "Refactor sync job", "Update README",
            "Handle empty responses", "Add dark mode", "Finish problem set 4", "Clean up imports"]


def main() -> int:
    init_db()
    rng = random.Random(7)
    with Session(get_engine()) as session:
        if session.exec(select(Event)).first() or session.exec(select(Course)).first():
            print("This database already has data. The demo only fills an empty one.")
            print("Use a separate file, e.g. DATABASE_URL=sqlite:///data/demo.db")
            return 1

        today = local_today()
        now = utcnow()

        # GitHub: commits over the last 6 months
        for d in range(182):
            day = today - timedelta(days=d)
            busy = 1.6 if day.weekday() >= 5 else 1.0  # more side-project commits on weekends
            for i in range(int(rng.choice([0, 0, 0, 1, 2, 3, 4, 6]) * busy)):
                at = local_to_utc(day, time(rng.randint(10, 23), rng.randint(0, 59)))
                if at > now:
                    continue
                sha = f"{rng.getrandbits(40):010x}"
                upsert_event(session, source="github", type="commit", external_id=sha, occurred_at=at,
                             title=rng.choice(MESSAGES), data={"repo": rng.choice(REPOS), "sha": sha[:7]})

        # Spotify: plays over the last 30 days, heavier in the evening
        artists = list(ARTISTS)
        weights = [9, 6, 5, 3, 3, 1]
        for d in range(30):
            day = today - timedelta(days=d)
            for _ in range(rng.randint(8, 45) + (15 if day.weekday() >= 5 else 0)):
                hour = rng.choices(range(24), weights=[3, 2, 1, 0, 0, 0, 0, 1, 2, 3, 3, 3, 4, 4, 3, 4, 5, 6, 7, 8, 8, 7, 6, 4])[0]
                at = local_to_utc(day, time(hour, rng.randint(0, 59), rng.randint(0, 59)))
                if at > now:
                    continue
                artist = rng.choices(artists, weights=weights)[0]
                song = rng.choice(ARTISTS[artist])
                tid = f"demo-{artist[:3]}-{song[:4]}".replace(" ", "")
                session.add(SpotifyPlay(played_at=at, track_id=tid, track_name=song, artist_name=artist,
                                        artists=artist, album=f"{artist} (Demo)", duration_ms=rng.randint(150, 260) * 1000))
                upsert_event(session, source="spotify", type="play", external_id=f"{tid}@{iso(at)}", occurred_at=at,
                             title=f"{song} — {artist}", data={"album": f"{artist} (Demo)"})
        for rank, artist in enumerate(artists, start=1):
            session.add(SpotifyTopItem(taken_on=today, item_type="artists", time_range="short_term", rank=rank,
                                       item_id=f"demo-{rank}", name=artist, detail="indie"))

        # Workouts: Strava runs over the last 12 weeks (gym sessions go through the API below)
        for d in range(84):
            day = today - timedelta(days=d)
            if day.weekday() in (1, 4) and rng.random() < 0.8:
                km = round(rng.uniform(3, 8), 1)
                secs = int(km * rng.uniform(300, 380))
                at = local_to_utc(day, time(7, 30))
                if at > now:
                    continue
                w = Workout(source="strava", external_id=f"demo{d}", type="run", name="Morning Run", started_at=at,
                            duration_s=secs + 120, moving_s=secs, distance_m=km * 1000, avg_hr=rng.randint(140, 165))
                session.add(w)
                session.flush()
                sync_event(session, w)
        session.commit()

    # Gym sessions, courses and skips go through the API itself.
    app.dependency_overrides[require_api_key] = lambda: None
    client = TestClient(app)
    rng = random.Random(11)
    for d in range(84):
        day = today - timedelta(days=d)
        if day.weekday() in (0, 3) and rng.random() < 0.75 and d > 0:
            client.post("/workouts", json={
                "type": "gym", "name": rng.choice(["Push day", "Pull day", "Legs"]),
                "started_at": iso(local_to_utc(day, time(18, 0))), "duration_min": rng.choice([45, 60, 75]),
                "exercises": [{"name": "Bench press", "sets": 4, "reps": 8, "weight_kg": 50 + (84 - d) // 7 * 2.5},
                              {"name": "Squat", "sets": 4, "reps": 6, "weight_kg": 70 + (84 - d) // 7 * 2.5}]})

    term_start, term_end = today - timedelta(days=100), today + timedelta(days=12)
    for course in [
        {"code": "MA210", "name": "Linear Algebra", "days": ["MON", "WED", "FRI"], "start_time": "08:00", "end_time": "08:50"},
        {"code": "CS201", "name": "Data Structures", "days": ["MON", "WED"], "start_time": "10:00", "end_time": "11:15"},
        {"code": "PHYS150", "name": "Physics I", "days": ["TUE", "THU"], "start_time": "13:00", "end_time": "14:15"},
        {"code": "ENG105", "name": "Writing Seminar", "days": ["MON", "THU"], "start_time": "15:30", "end_time": "16:45"},
    ]:
        client.post("/classes/courses", json={**course, "term_start": str(term_start), "term_end": str(term_end),
                                              "max_allowed_absences": 4})
    skips = 0
    for d in range(1, 100):
        day = today - timedelta(days=d)
        if day.weekday() in (0, 2, 4) and rng.random() < 0.12:
            client.post("/classes/MA210/skip", json={"date": str(day), "reason": rng.choice(["overslept", "tired"])})
            skips += 1
        if day.weekday() in (1, 3) and rng.random() < 0.05:
            client.post("/classes/PHYS150/skip", json={"date": str(day), "reason": "studying"})
            skips += 1

    # School: assignments with submit times and scores, grading weights for one course
    client.put("/school/courses/CS201/grading", json={"categories": [
        {"name": "Homework", "weight": 30, "drop_lowest": 1}, {"name": "Labs", "weight": 20},
        {"name": "Midterm", "weight": 20}, {"name": "Final", "weight": 30}]})
    plans = {  # course: (kind, category, title prefix, weekday due, typical lead hours, score range)
        "CS201": [("homework", "Homework", "Problem Set", 4, 20, (78, 100)), ("lab", "Labs", "Lab", 1, 6, (85, 100))],
        "MA210": [("homework", "Homework", "HW", 2, 2, (65, 95))],
        "PHYS150": [("homework", "Homework", "Problem Set", 3, 40, (80, 98)), ("lab", "Labs", "Lab Report", 0, 12, (88, 100))],
        "ENG105": [("essay", "Essays", "Essay", 4, 70, (84, 96))],
    }
    n_assign = 0
    for code, kinds in plans.items():
        for kind, cat, prefix, weekday, lead, (lo, hi) in kinds:
            number = 0
            for week in range(13, -3, -1):  # 13 weeks ago .. 2 weeks ahead
                due_day = today - timedelta(days=today.weekday()) - timedelta(weeks=week) + timedelta(days=weekday)
                if due_day < term_start + timedelta(days=7):
                    continue
                number += 1
                due = local_to_utc(due_day, time(23, 59))
                a = client.post("/school/assignments", json={
                    "course": code, "title": f"{prefix} {number}", "kind": kind, "due_at": iso(due),
                    "points_possible": 100, "category": cat}).json()
                n_assign += 1
                if due < utcnow():
                    hours = max(-6, rng.gauss(lead, lead * 0.6 + 1))
                    if rng.random() < 0.06:
                        continue  # forgot one: stays overdue
                    client.post(f"/school/assignments/{a['id']}/submit", json={"submitted_at": iso(due - timedelta(hours=hours))})
                    client.patch(f"/school/assignments/{a['id']}", json={"points_earned": rng.randint(lo, hi)})
    for code, title, weeks_ago, score in [("CS201", "Midterm", 6, 84), ("MA210", "Midterm", 5, 76), ("PHYS150", "Midterm", 6, 88)]:
        day = today - timedelta(weeks=weeks_ago)
        a = client.post("/school/assignments", json={"course": code, "title": title, "kind": "exam",
                                                      "due_at": iso(local_to_utc(day, time(10, 0))), "points_possible": 100,
                                                      "category": "Midterm" if code == "CS201" else "Exams"}).json()
        client.patch(f"/school/assignments/{a['id']}", json={"points_earned": score})
    client.post("/school/assignments", json={"course": "MA210", "title": "Quiz 6", "kind": "quiz",
                                              "due_at": iso(local_to_utc(today + timedelta(days=2), time(8, 0)))})
    client.post("/school/assignments", json={"course": "CS201", "title": "Final exam", "kind": "exam",
                                              "due_at": iso(local_to_utc(today + timedelta(days=9), time(13, 0))),
                                              "points_possible": 100, "category": "Final"})

    # Projects (two linked to demo repos) and clubs
    client.post("/projects", json={"name": "Personal API", "repo": "me/personal-api", "description": "My life as an API",
                                   "started_on": str(today - timedelta(days=60))})
    client.post("/projects", json={"name": "Dotfiles", "repo": "me/dotfiles", "status": "paused"})
    client.post("/projects", json={"name": "Line-following robot", "description": "For the robotics competition",
                                   "target_date": str(today + timedelta(days=24))})
    robo = client.post("/clubs", json={"name": "Robotics Club", "role": "member", "days": ["TUE", "THU"],
                                       "start_time": "18:00", "end_time": "19:30", "started_on": str(term_start)}).json()
    acm = client.post("/clubs", json={"name": "ACM", "role": "treasurer", "days": ["WED"], "start_time": "19:00",
                                      "end_time": "20:00", "started_on": str(term_start)}).json()
    client.post(f"/clubs/{acm['id']}/events", json={"date": str(today + timedelta(days=5)), "start_time": "10:00",
                                                    "end_time": "18:00", "title": "Winter hackathon"})
    for d in range(1, 60):
        day = today - timedelta(days=d)
        if day.weekday() in (1, 3) and rng.random() < 0.15:
            client.post(f"/clubs/{robo['id']}/skip", json={"date": str(day)})

    # Meals: last 14 days
    menu = {"breakfast": [("Oatmeal with banana", 380, 12), ("Eggs and toast", 420, 22), ("Yogurt and granola", 330, 15)],
            "lunch": [("Chicken rice bowl", 720, 42), ("Turkey sandwich", 560, 30), ("Dining hall pasta", 780, 24)],
            "dinner": [("Salmon and veggies", 640, 40), ("Burrito", 900, 38), ("Stir fry", 700, 35), ("Pizza", 850, 30)],
            "snack": [("Protein bar", 210, 20), ("Apple", 95, 0), ("Chips", 300, 4)]}
    hours = {"breakfast": 8, "lunch": 12, "dinner": 19, "snack": 16}
    for d in range(14):
        day = today - timedelta(days=d)
        for kind, options in menu.items():
            if kind == "breakfast" and rng.random() < 0.3:
                continue  # skipped breakfast
            if kind == "snack" and rng.random() < 0.5:
                continue
            at = local_to_utc(day, time(hours[kind], rng.randint(0, 50)))
            if at > utcnow():
                continue
            desc, cal, protein = rng.choice(options)
            client.post("/meals", json={"kind": kind, "description": desc, "eaten_at": iso(at),
                                        "calories": cal if rng.random() < 0.85 else None, "protein_g": protein})

    # Spending: this month and the 5 before
    shops = [("food", ["Chipotle", "Dining hall", "Pizza with friends", "Thai takeout"], (8, 22)),
             ("coffee", ["Coffee", "Boba"], (4, 7)), ("groceries", ["Groceries"], (25, 70)),
             ("transport", ["Bus pass top-up", "Uber"], (10, 25)), ("school", ["Lab kit", "Textbook", "Printing"], (5, 90)),
             ("fun", ["Movie", "Concert ticket", "Bowling"], (12, 45)), ("subscriptions", ["Spotify", "iCloud"], (3, 12))]
    for d in range(160):
        day = today - timedelta(days=d)
        for cat, notes, (lo, hi) in shops:
            chance = {"food": 0.55, "coffee": 0.45, "groceries": 0.12, "transport": 0.15, "school": 0.05, "fun": 0.1,
                      "subscriptions": 0.03}[cat]
            if rng.random() < chance:
                client.post("/spending/expenses", json={"amount": round(rng.uniform(lo, hi), 2), "category": cat,
                                                        "note": rng.choice(notes), "spent_on": str(day)})
    client.put("/spending/budgets", json={"total": 800, "food": 300, "coffee": 60, "fun": 100, "groceries": 150})

    print(f"Demo data added for {today}: commits, plays, workouts, 4 courses, {skips} skips, "
          f"{n_assign} assignments, 3 projects, 2 clubs, meals and spending.")
    print("Start the API with this DATABASE_URL and open http://127.0.0.1:8000")
    return 0


if __name__ == "__main__":
    sys.exit(main())
