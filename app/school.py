"""School logic: assignment status, how early you submit, and grade math."""

from datetime import datetime
from statistics import median

from app.models import Assignment, GradeCategory

KINDS = ["homework", "lab", "project", "essay", "quiz", "exam", "reading", "other"]
# Things you hand in. Quizzes, exams and readings have a date but no submission.
SUBMITTABLE = {"homework", "lab", "project", "essay", "other"}

DEFAULT_SCALE = [["A", 93], ["A-", 90], ["B+", 87], ["B", 83], ["B-", 80], ["C+", 77], ["C", 73],
                 ["C-", 70], ["D+", 67], ["D", 63], ["D-", 60], ["F", 0]]

# How early you submitted, in hours before the deadline (negative = late).
BUCKETS = [
    ("Late", None, 0),
    ("Under 1h", 0, 1),
    ("1–6h", 1, 6),
    ("6–24h", 6, 24),
    ("1–3 days", 24, 72),
    ("3+ days", 72, None),
]


def status(a: Assignment, now: datetime) -> str:
    if a.kind not in SUBMITTABLE:
        return "done" if a.due_at <= now else "upcoming"
    if a.submitted_at:
        return "late" if a.submitted_at > a.due_at else "submitted"
    return "overdue" if a.due_at < now else "due"


def lead_hours(a: Assignment) -> float | None:
    if a.kind not in SUBMITTABLE or not a.submitted_at:
        return None
    return (a.due_at - a.submitted_at).total_seconds() / 3600


def bucket(hours: float) -> str:
    for name, lo, hi in BUCKETS:
        if (lo is None or hours >= lo) and (hi is None or hours < hi):
            return name
    return BUCKETS[-1][0]


def fmt_lead(hours: float) -> str:
    late = hours < 0
    h = abs(hours)
    if h < 1:
        text = f"{max(1, round(h * 60))} min"
    elif h < 48:
        text = f"{round(h)}h"
    else:
        text = f"{round(h / 24)} days"
    return f"{text} {'late' if late else 'early'}"


def habits(assignments: list[Assignment]) -> dict:
    leads = [h for a in assignments if (h := lead_hours(a)) is not None]
    counts = {name: 0 for name, _, _ in BUCKETS}
    for h in leads:
        counts[bucket(h)] += 1
    n = len(leads)
    return {
        "submitted": n,
        "on_time_rate": round(sum(1 for h in leads if h >= 0) / n, 3) if n else None,
        "last_minute_rate": round(sum(1 for h in leads if 0 <= h < 1) / n, 3) if n else None,
        "median_lead_hours": round(median(leads), 1) if n else None,
        "median_lead": fmt_lead(median(leads)) if n else None,
        "buckets": [{"bucket": name, "count": counts[name]} for name, _, _ in BUCKETS],
    }


def letter(percent: float, scale: list) -> str:
    for name, minimum in sorted(scale, key=lambda s: -s[1]):
        if percent >= minimum:
            return name
    return scale[-1][0] if scale else "F"


def grade(assignments: list[Assignment], categories: list[GradeCategory], scale: list | None) -> dict:
    """Current grade from graded items. Weighted by category once the syllabus is in; plain points until then."""
    scale = scale or DEFAULT_SCALE
    graded = [a for a in assignments if a.points_earned is not None and a.points_possible]
    if not graded:
        return {"percent": None, "letter": None, "graded": 0, "mode": "weighted" if categories else "points",
                "categories": [_cat_out(c, None, 0) for c in categories], "uncategorized": 0}

    if not categories:
        pct = 100 * sum(a.points_earned for a in graded) / sum(a.points_possible for a in graded)
        return {"percent": round(pct, 2), "letter": letter(pct, scale), "graded": len(graded), "mode": "points",
                "categories": [], "uncategorized": 0}

    by_name = {c.name.strip().lower(): c for c in categories}
    groups: dict[str, list[Assignment]] = {k: [] for k in by_name}
    uncategorized = 0
    for a in graded:
        key = (a.category or "").strip().lower()
        if key in groups:
            groups[key].append(a)
        else:
            uncategorized += 1

    parts, cats = [], []
    for key, c in by_name.items():
        items = sorted(groups[key], key=lambda a: a.points_earned / a.points_possible)
        if c.drop_lowest and len(items) > c.drop_lowest:
            items = items[c.drop_lowest:]
        pct = 100 * sum(a.points_earned for a in items) / sum(a.points_possible for a in items) if items else None
        cats.append(_cat_out(c, pct, len(items)))
        if pct is not None:
            parts.append((c.weight, pct))
    if not parts:
        return {"percent": None, "letter": None, "graded": len(graded), "mode": "weighted", "categories": cats,
                "uncategorized": uncategorized}
    # Re-normalize over the categories that have grades so far.
    pct = sum(w * p for w, p in parts) / sum(w for w, _ in parts)
    return {"percent": round(pct, 2), "letter": letter(pct, scale), "graded": len(graded), "mode": "weighted",
            "categories": cats, "uncategorized": uncategorized}


def _cat_out(c: GradeCategory, pct: float | None, n: int) -> dict:
    return {"name": c.name, "weight": c.weight, "drop_lowest": c.drop_lowest,
            "percent": round(pct, 2) if pct is not None else None, "graded": n}
