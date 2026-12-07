"""Meal tracker: what you ate, with optional calories and protein."""

from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.db import get_session
from app.models import Meal
from app.timeutil import iso, local_input_to_utc, local_today, range_bounds_utc, to_local, utcnow

router = APIRouter(prefix="/meals", tags=["meals"])

Kind = Literal["breakfast", "lunch", "dinner", "snack"]


class MealIn(BaseModel):
    kind: Kind = "lunch"
    description: str = Field(min_length=1, max_length=200, examples=["Chicken rice bowl"])
    eaten_at: datetime | None = Field(None, description="Without a timezone it means your local time; default now")
    calories: float | None = Field(None, ge=0, le=10000)
    protein_g: float | None = Field(None, ge=0, le=1000)
    notes: str | None = Field(None, max_length=300)


class MealPatch(BaseModel):
    kind: Kind | None = None
    description: str | None = Field(None, min_length=1, max_length=200)
    eaten_at: datetime | None = None
    calories: float | None = Field(None, ge=0, le=10000)
    protein_g: float | None = Field(None, ge=0, le=1000)
    notes: str | None = None


def meal_out(m: Meal) -> dict:
    return {"id": m.id, "kind": m.kind, "description": m.description, "eaten_at": iso(m.eaten_at),
            "calories": m.calories, "protein_g": m.protein_g, "notes": m.notes}


def _get(session: Session, meal_id: int) -> Meal:
    m = session.get(Meal, meal_id)
    if not m:
        raise HTTPException(404, f"No meal {meal_id}.")
    return m


def _between(session: Session, start: date, end: date) -> list[Meal]:
    lo, hi = range_bounds_utc(start, end)
    return session.exec(select(Meal).where(Meal.eaten_at >= lo, Meal.eaten_at < hi).order_by(Meal.eaten_at)).all()


@router.post("", status_code=201)
def log_meal(body: MealIn, session: Session = Depends(get_session)) -> dict:
    m = Meal(**body.model_dump(exclude={"eaten_at"}),
             eaten_at=local_input_to_utc(body.eaten_at) if body.eaten_at else utcnow())
    session.add(m)
    session.commit()
    return meal_out(m)


@router.get("")
def list_meals(
    start: date | None = Query(None, alias="from"),
    end: date | None = Query(None, alias="to"),
    limit: int = Query(100, ge=1, le=1000),
    session: Session = Depends(get_session),
) -> list[dict]:
    end = end or local_today()
    start = start or end - timedelta(days=6)
    return [meal_out(m) for m in reversed(_between(session, start, end))][:limit]


@router.patch("/{meal_id}")
def update_meal(meal_id: int, body: MealPatch, session: Session = Depends(get_session)) -> dict:
    m = _get(session, meal_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("eaten_at"):
        m.eaten_at = local_input_to_utc(changes.pop("eaten_at"))
    for k, v in changes.items():
        setattr(m, k, v)
    session.add(m)
    session.commit()
    return meal_out(m)


@router.delete("/{meal_id}", status_code=204)
def delete_meal(meal_id: int, session: Session = Depends(get_session)) -> Response:
    session.delete(_get(session, meal_id))
    session.commit()
    return Response(status_code=204)


@router.get("/summary")
def summary(days: int = Query(14, ge=1, le=120), session: Session = Depends(get_session)) -> dict:
    """Per day: meals, calories and protein (only from meals where you entered them), plus today's meals."""
    end = local_today()
    start = end - timedelta(days=days - 1)
    rows = _between(session, start, end)
    per: dict[date, dict] = defaultdict(lambda: {"meals": 0, "calories": 0.0, "protein_g": 0.0})
    for m in rows:
        d = per[to_local(m.eaten_at).date()]
        d["meals"] += 1
        d["calories"] += m.calories or 0
        d["protein_g"] += m.protein_g or 0
    series = [{"date": start + timedelta(days=i), **{k: round(v) if k != "meals" else v
               for k, v in per[start + timedelta(days=i)].items()}} for i in range(days)]
    logged = [s for s in series if s["meals"]]
    today_meals = [meal_out(m) for m in rows if to_local(m.eaten_at).date() == end]
    return {
        "days": days,
        "per_day": series,
        "today": {"meals": today_meals, "calories": series[-1]["calories"], "protein_g": series[-1]["protein_g"]},
        "average": {
            "calories": round(sum(s["calories"] for s in logged) / len(logged)) if logged else None,
            "protein_g": round(sum(s["protein_g"] for s in logged) / len(logged)) if logged else None,
            "meals": round(sum(s["meals"] for s in logged) / len(logged), 1) if logged else None,
        },
        "days_logged": len(logged),
        "by_kind": {k: sum(1 for m in rows if m.kind == k) for k in ("breakfast", "lunch", "dinner", "snack")},
    }
