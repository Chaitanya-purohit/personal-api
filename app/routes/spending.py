"""Spending: log what you spend by category, with optional monthly budgets.

Never shown in the feed (it's financial). Amounts are plain numbers in your currency.
"""

import calendar
from collections import defaultdict
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.db import get_session
from app.models import Budget, Expense
from app.timeutil import local_today

router = APIRouter(prefix="/spending", tags=["spending"])

CATEGORIES = ["food", "groceries", "coffee", "transport", "school", "rent", "subscriptions", "fun",
              "shopping", "health", "gifts", "other"]


class ExpenseIn(BaseModel):
    amount: float = Field(gt=0, le=1_000_000, examples=[12.5])
    category: str = Field(min_length=1, max_length=40, examples=["food"])
    note: str | None = Field(None, max_length=200, examples=["Lunch with lab group"])
    spent_on: date | None = Field(None, description="Local date, default today")


class ExpensePatch(BaseModel):
    amount: float | None = Field(None, gt=0, le=1_000_000)
    category: str | None = Field(None, min_length=1, max_length=40)
    note: str | None = None
    spent_on: date | None = None


def expense_out(e: Expense) -> dict:
    return {"id": e.id, "amount": round(e.amount, 2), "category": e.category, "note": e.note, "spent_on": e.spent_on}


def _get(session: Session, expense_id: int) -> Expense:
    e = session.get(Expense, expense_id)
    if not e:
        raise HTTPException(404, f"No expense {expense_id}.")
    return e


def _month_bounds(month: str | None) -> tuple[date, date]:
    if month:
        try:
            y, m = (int(x) for x in month.split("-"))
            start = date(y, m, 1)
        except ValueError:
            raise HTTPException(422, "month must look like 2026-12") from None
    else:
        t = local_today()
        start = date(t.year, t.month, 1)
    end = date(start.year, start.month, calendar.monthrange(start.year, start.month)[1])
    return start, end


def _between(session: Session, start: date, end: date) -> list[Expense]:
    return session.exec(select(Expense).where(Expense.spent_on >= start, Expense.spent_on <= end)).all()


@router.post("/expenses", status_code=201)
def add_expense(body: ExpenseIn, session: Session = Depends(get_session)) -> dict:
    e = Expense(amount=body.amount, category=body.category.strip().lower(), note=body.note,
                spent_on=body.spent_on or local_today())
    session.add(e)
    session.commit()
    return expense_out(e)


@router.get("/expenses")
def list_expenses(
    start: date | None = Query(None, alias="from"),
    end: date | None = Query(None, alias="to"),
    category: str | None = None,
    limit: int = Query(100, ge=1, le=1000),
    session: Session = Depends(get_session),
) -> list[dict]:
    q = select(Expense).order_by(Expense.spent_on.desc(), Expense.id.desc()).limit(limit)
    if start:
        q = q.where(Expense.spent_on >= start)
    if end:
        q = q.where(Expense.spent_on <= end)
    if category:
        q = q.where(Expense.category == category.lower())
    return [expense_out(e) for e in session.exec(q).all()]


@router.patch("/expenses/{expense_id}")
def update_expense(expense_id: int, body: ExpensePatch, session: Session = Depends(get_session)) -> dict:
    e = _get(session, expense_id)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(e, k, v.strip().lower() if k == "category" and v else v)
    session.add(e)
    session.commit()
    return expense_out(e)


@router.delete("/expenses/{expense_id}", status_code=204)
def delete_expense(expense_id: int, session: Session = Depends(get_session)) -> Response:
    session.delete(_get(session, expense_id))
    session.commit()
    return Response(status_code=204)


@router.get("/categories")
def categories(session: Session = Depends(get_session)) -> list[str]:
    """Suggested categories plus any you've used."""
    used = set(session.exec(select(Expense.category).distinct()).all())
    return CATEGORIES + sorted(used - set(CATEGORIES))


@router.get("/budgets")
def get_budgets(session: Session = Depends(get_session)) -> dict:
    return {b.category: b.monthly_limit for b in session.exec(select(Budget)).all()}


@router.put("/budgets")
def set_budgets(body: dict[str, float], session: Session = Depends(get_session)) -> dict:
    """Replace all monthly budgets, e.g. {"food": 250, "fun": 80, "total": 900}. Use "total" for an overall limit."""
    if any(v <= 0 for v in body.values()):
        raise HTTPException(422, "Budgets must be greater than 0.")
    for b in session.exec(select(Budget)).all():
        session.delete(b)
    for cat, limit in body.items():
        session.add(Budget(category=cat.strip().lower(), monthly_limit=limit))
    session.commit()
    return get_budgets(session)


@router.get("/summary")
def summary(month: str | None = Query(None, description="YYYY-MM, default this month"),
            session: Session = Depends(get_session)) -> dict:
    """One month: total, by category (vs budget), per day, and a projection for the month."""
    start, end = _month_bounds(month)
    rows = _between(session, start, end)
    budgets = get_budgets(session)
    total = sum(e.amount for e in rows)

    by_cat: dict[str, float] = defaultdict(float)
    per_day: dict[date, float] = defaultdict(float)
    for e in rows:
        by_cat[e.category] += e.amount
        per_day[e.spent_on] += e.amount

    today = local_today()
    days_in_month = (end - start).days + 1
    elapsed = days_in_month if today > end else max(1, (min(today, end) - start).days + 1) if today >= start else 0
    projected = round(total / elapsed * days_in_month, 2) if elapsed and today <= end else round(total, 2)

    prev_end = start - timedelta(days=1)
    prev_start = date(prev_end.year, prev_end.month, 1)
    prev_rows = _between(session, prev_start, prev_end)
    prev_total = sum(e.amount for e in prev_rows)
    # Same point last month (e.g. Dec 1-7 vs Nov 1-7), so a month in progress compares fairly.
    cutoff_day = (today - start).days + 1 if start <= today <= end else days_in_month
    prev_same = sum(e.amount for e in prev_rows if e.spent_on.day <= cutoff_day)

    cats = []
    for cat in sorted(set(by_cat) | (set(budgets) - {"total"}), key=lambda c: -by_cat.get(c, 0)):
        limit = budgets.get(cat)
        spent = round(by_cat.get(cat, 0), 2)
        cats.append({"category": cat, "amount": spent, "budget": limit,
                     "used": round(spent / limit, 3) if limit else None})
    return {
        "month": f"{start:%Y-%m}",
        "total": round(total, 2),
        "count": len(rows),
        "budget_total": budgets.get("total"),
        "projected_total": projected,
        "daily_average": round(total / elapsed, 2) if elapsed else 0,
        "previous_month_total": round(prev_total, 2),
        "previous_month_same_point": round(prev_same, 2),
        "by_category": cats,
        "per_day": [{"date": start + timedelta(days=i), "amount": round(per_day.get(start + timedelta(days=i), 0), 2)}
                    for i in range(days_in_month)],
    }


@router.get("/months")
def months(n: int = Query(6, ge=1, le=24), session: Session = Depends(get_session)) -> list[dict]:
    """Total spent per month, last N months (oldest first)."""
    t = local_today()
    out = []
    y, m = t.year, t.month
    for _ in range(n):
        start = date(y, m, 1)
        end = date(y, m, calendar.monthrange(y, m)[1])
        out.append({"month": f"{start:%Y-%m}", "total": round(sum(e.amount for e in _between(session, start, end)), 2)})
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    return list(reversed(out))
