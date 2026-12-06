from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.db import get_session
from app.models import Workout, WorkoutExercise
from app.timeutil import local_today, range_bounds_utc, to_local, to_utc, utcnow
from app.workouts import remove, sync_event, workout_out

router = APIRouter(prefix="/workouts", tags=["workouts"])


class ExerciseIn(BaseModel):
    name: str = Field(min_length=1, max_length=60, examples=["bench press"])
    sets: int | None = Field(None, ge=0, le=100)
    reps: int | None = Field(None, ge=0, le=1000)
    weight_kg: float | None = Field(None, ge=0, le=1000)


class WorkoutIn(BaseModel):
    type: str = Field(min_length=1, max_length=30, examples=["gym"])
    name: str | None = Field(None, max_length=100, examples=["Push day"])
    started_at: datetime | None = Field(None, description="Default: now minus duration")
    duration_min: float = Field(gt=0, le=24 * 60, examples=[60])
    distance_km: float | None = Field(None, ge=0, le=1000)
    avg_hr: float | None = Field(None, ge=20, le=250)
    calories: float | None = Field(None, ge=0)
    notes: str | None = Field(None, max_length=500)
    exercises: list[ExerciseIn] = []


class WorkoutPatch(BaseModel):
    type: str | None = None
    name: str | None = None
    started_at: datetime | None = None
    duration_min: float | None = Field(None, gt=0, le=24 * 60)
    distance_km: float | None = Field(None, ge=0)
    avg_hr: float | None = None
    calories: float | None = None
    notes: str | None = None
    exercises: list[ExerciseIn] | None = Field(None, description="Replaces all exercises if given")


def get_workout(session: Session, workout_id: int) -> Workout:
    w = session.get(Workout, workout_id)
    if not w:
        raise HTTPException(404, f"No workout {workout_id}.")
    return w


def set_exercises(session: Session, w: Workout, exercises: list[ExerciseIn]) -> None:
    for e in session.exec(select(WorkoutExercise).where(WorkoutExercise.workout_id == w.id)).all():
        session.delete(e)
    for i, e in enumerate(exercises):
        session.add(WorkoutExercise(workout_id=w.id, position=i, **e.model_dump()))
    session.flush()


@router.post("", status_code=201)
def log_workout(body: WorkoutIn, session: Session = Depends(get_session)) -> dict:
    """Log a workout by hand (gym, anything Strava doesn't track)."""
    duration_s = round(body.duration_min * 60)
    started = to_utc(body.started_at) if body.started_at else utcnow() - timedelta(seconds=duration_s)
    w = Workout(
        source="manual",
        type=body.type.strip().lower(),
        name=body.name,
        started_at=started,
        duration_s=duration_s,
        distance_m=body.distance_km * 1000 if body.distance_km else None,
        avg_hr=body.avg_hr,
        calories=body.calories,
        notes=body.notes,
    )
    session.add(w)
    session.flush()
    set_exercises(session, w, body.exercises)
    sync_event(session, w)
    session.commit()
    return workout_out(session, w)


@router.get("")
def list_workouts(
    start: date | None = Query(None, alias="from"),
    end: date | None = Query(None, alias="to"),
    type: str | None = None,
    source: str | None = Query(None, description="manual or strava"),
    limit: int = Query(50, ge=1, le=500),
    session: Session = Depends(get_session),
) -> list[dict]:
    q = select(Workout).order_by(Workout.started_at.desc()).limit(limit)
    if start or end:
        lo, hi = range_bounds_utc(start or date(1970, 1, 1), end or local_today())
        q = q.where(Workout.started_at >= lo, Workout.started_at < hi)
    if type:
        q = q.where(Workout.type == type.lower())
    if source:
        q = q.where(Workout.source == source)
    return [workout_out(session, w) for w in session.exec(q).all()]


@router.get("/stats")
def stats(weeks: int = Query(8, ge=1, le=104), session: Session = Depends(get_session)) -> dict:
    """Workouts per week, totals by type, and your weekly streak."""
    today = local_today()
    this_monday = today - timedelta(days=today.weekday())
    first_monday = this_monday - timedelta(weeks=weeks - 1)
    lo, hi = range_bounds_utc(first_monday, today)
    rows = session.exec(select(Workout).where(Workout.started_at >= lo, Workout.started_at < hi)).all()

    per_week: dict[date, list[Workout]] = defaultdict(list)
    for w in rows:
        d = to_local(w.started_at).date()
        per_week[d - timedelta(days=d.weekday())].append(w)

    # Weekly streak: consecutive weeks with at least one workout (this week counts if it has one).
    all_weeks = {
        (lambda d: d - timedelta(days=d.weekday()))(to_local(s).date())
        for s in session.exec(select(Workout.started_at)).all()
    }
    streak, wk = 0, this_monday if this_monday in all_weeks else this_monday - timedelta(weeks=1)
    while wk in all_weeks:
        streak += 1
        wk -= timedelta(weeks=1)

    by_type: dict[str, dict] = defaultdict(lambda: {"count": 0, "minutes": 0.0, "km": 0.0})
    for w in rows:
        t = by_type[w.type]
        t["count"] += 1
        t["minutes"] += w.duration_s / 60
        t["km"] += (w.distance_m or 0) / 1000
    return {
        "weeks": weeks,
        "total_workouts": len(rows),
        "total_minutes": round(sum(w.duration_s for w in rows) / 60),
        "total_km": round(sum((w.distance_m or 0) for w in rows) / 1000, 1),
        "current_streak_weeks": streak,
        "per_week": [
            {
                "week_of": first_monday + timedelta(weeks=i),
                "workouts": len(per_week[first_monday + timedelta(weeks=i)]),
                "minutes": round(sum(w.duration_s for w in per_week[first_monday + timedelta(weeks=i)]) / 60),
            }
            for i in range(weeks)
        ],
        "by_type": {k: {"count": v["count"], "minutes": round(v["minutes"]), "km": round(v["km"], 1)}
                    for k, v in sorted(by_type.items(), key=lambda kv: -kv[1]["count"])},
    }


@router.get("/prs")
def personal_records(session: Session = Depends(get_session)) -> dict:
    """Heaviest lift per exercise, longest distance and duration per type, fastest runs."""
    lifts: dict[str, dict] = {}
    for e, w in session.exec(select(WorkoutExercise, Workout).join(Workout)).all():
        if e.weight_kg is None:
            continue
        key = e.name.strip().lower()
        if key not in lifts or e.weight_kg > lifts[key]["weight_kg"]:
            lifts[key] = {"exercise": e.name, "weight_kg": e.weight_kg, "reps": e.reps,
                          "date": to_local(w.started_at).date()}

    longest: dict[str, dict] = {}
    fastest_5k_plus = None
    for w in session.exec(select(Workout)).all():
        rec = longest.setdefault(w.type, {"distance": None, "duration": None})
        if w.distance_m and (rec["distance"] is None or w.distance_m > rec["distance"]["km"] * 1000):
            rec["distance"] = {"km": round(w.distance_m / 1000, 2), "date": to_local(w.started_at).date()}
        if rec["duration"] is None or w.duration_s > rec["duration"]["minutes"] * 60:
            rec["duration"] = {"minutes": round(w.duration_s / 60, 1), "date": to_local(w.started_at).date()}
        if w.type == "run" and w.distance_m and w.distance_m >= 5000:
            pace = (w.moving_s or w.duration_s) / (w.distance_m / 1000)
            if fastest_5k_plus is None or pace < fastest_5k_plus["sec_per_km"]:
                fastest_5k_plus = {"sec_per_km": round(pace), "pace": f"{int(pace // 60)}:{int(pace % 60):02d} /km",
                                   "km": round(w.distance_m / 1000, 2), "date": to_local(w.started_at).date()}
    return {
        "lifts": sorted(lifts.values(), key=lambda x: x["exercise"].lower()),
        "longest": longest,
        "fastest_run_5k_plus": fastest_5k_plus,
        "most_common_exercises": Counter(
            n.strip().lower() for n in session.exec(select(WorkoutExercise.name)).all()
        ).most_common(5),
    }


@router.get("/{workout_id}")
def get_one(workout_id: int, session: Session = Depends(get_session)) -> dict:
    return workout_out(session, get_workout(session, workout_id))


@router.patch("/{workout_id}")
def update(workout_id: int, body: WorkoutPatch, session: Session = Depends(get_session)) -> dict:
    w = get_workout(session, workout_id)
    changes = body.model_dump(exclude_unset=True)
    if "duration_min" in changes and changes["duration_min"] is not None:
        w.duration_s = round(changes.pop("duration_min") * 60)
    if "distance_km" in changes:
        km = changes.pop("distance_km")
        w.distance_m = km * 1000 if km else None
    if "started_at" in changes and changes["started_at"] is not None:
        w.started_at = to_utc(changes.pop("started_at"))
    exercises = changes.pop("exercises", None)
    for k, v in changes.items():
        if k == "type" and v:
            v = v.strip().lower()
        setattr(w, k, v)
    session.add(w)
    session.flush()
    if exercises is not None:
        set_exercises(session, w, body.exercises or [])
    sync_event(session, w)
    session.commit()
    return workout_out(session, w)


@router.delete("/{workout_id}", status_code=204)
def delete(workout_id: int, session: Session = Depends(get_session)) -> Response:
    remove(session, get_workout(session, workout_id))
    session.commit()
    return Response(status_code=204)
