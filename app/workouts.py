"""Workout helpers shared by manual logging and the Strava sync."""

from sqlmodel import Session, select

from app.events import delete_event, upsert_event
from app.models import Workout, WorkoutExercise
from app.timeutil import iso


def exercises_for(session: Session, workout_id: int) -> list[WorkoutExercise]:
    return session.exec(
        select(WorkoutExercise).where(WorkoutExercise.workout_id == workout_id).order_by(WorkoutExercise.position)
    ).all()


def fmt_duration(seconds: int) -> str:
    h, m = divmod(round(seconds / 60), 60)
    if not h:
        return f"{m} min"
    return f"{h}h" if m == 0 else f"{h}h{m:02d}m"


def title_for(w: Workout, n_exercises: int = 0) -> str:
    parts = [w.type.replace("_", " ").title()]
    if w.distance_m:
        parts.append(f"{w.distance_m / 1000:.1f} km")
    parts.append(fmt_duration(w.duration_s))
    if n_exercises:
        parts.append(f"{n_exercises} exercise{'s' if n_exercises != 1 else ''}")
    return " · ".join(parts)


def sync_event(session: Session, w: Workout) -> None:
    n = len(exercises_for(session, w.id)) if w.id else 0
    upsert_event(
        session,
        source="workouts",
        type="workout",
        external_id=f"workout:{w.id}",
        occurred_at=w.started_at,
        title=title_for(w, n),
        data={"workout_id": w.id, "type": w.type, "name": w.name, "source": w.source},
    )


def remove(session: Session, w: Workout) -> None:
    for e in exercises_for(session, w.id):
        session.delete(e)
    delete_event(session, "workouts", f"workout:{w.id}")
    session.delete(w)


def workout_out(session: Session, w: Workout) -> dict:
    pace = None
    if w.distance_m and w.distance_m >= 100 and w.type in ("run", "walk", "hike"):
        secs = (w.moving_s or w.duration_s) / (w.distance_m / 1000)
        pace = f"{int(secs // 60)}:{int(secs % 60):02d} /km"
    return {
        "id": w.id,
        "source": w.source,
        "type": w.type,
        "name": w.name,
        "started_at": iso(w.started_at),
        "duration_min": round(w.duration_s / 60, 1),
        "moving_min": round(w.moving_s / 60, 1) if w.moving_s else None,
        "distance_km": round(w.distance_m / 1000, 2) if w.distance_m else None,
        "pace": pace,
        "elevation_m": w.elevation_m,
        "avg_hr": w.avg_hr,
        "max_hr": w.max_hr,
        "calories": w.calories,
        "kudos": w.kudos,
        "notes": w.notes,
        "exercises": [
            {"name": e.name, "sets": e.sets, "reps": e.reps, "weight_kg": e.weight_kg}
            for e in exercises_for(session, w.id)
        ],
    }
