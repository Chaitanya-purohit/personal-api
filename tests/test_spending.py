from datetime import date

from app.timeutil import local_today


def test_expenses_summary_and_budgets(client):
    month = local_today().strftime("%Y-%m")
    first = local_today().replace(day=1)
    for amount, cat in [(12.5, "Food"), (7.5, "food"), (40, "fun"), (3, "coffee")]:
        r = client.post("/spending/expenses", json={"amount": amount, "category": cat, "spent_on": str(first)})
        assert r.status_code == 201
    assert client.post("/spending/expenses", json={"amount": -1, "category": "x"}).status_code == 422

    client.put("/spending/budgets", json={"food": 40, "total": 100})
    s = client.get("/spending/summary", params={"month": month}).json()
    assert s["total"] == 63 and s["count"] == 4 and s["budget_total"] == 100
    food = next(c for c in s["by_category"] if c["category"] == "food")
    assert food["amount"] == 20 and food["used"] == 0.5
    assert s["by_category"][0]["category"] == "fun"
    assert s["per_day"][0]["amount"] == 63
    assert s["previous_month_same_point"] == 0

    assert client.get("/spending/summary", params={"month": "bad"}).status_code == 422
    assert client.get("/spending/months", params={"n": 3}).json()[-1]["total"] == 63
    assert "coffee" in client.get("/spending/categories").json()


def test_edit_and_delete(client):
    e = client.post("/spending/expenses", json={"amount": 5, "category": "coffee"}).json()
    assert e["spent_on"] == str(local_today())
    e = client.patch(f"/spending/expenses/{e['id']}", json={"amount": 6, "category": "Food"}).json()
    assert e["amount"] == 6 and e["category"] == "food"
    assert client.delete(f"/spending/expenses/{e['id']}").status_code == 204
    assert client.get("/spending/expenses").json() == []


def test_spending_never_in_feed(client):
    client.post("/spending/expenses", json={"amount": 5, "category": "coffee", "spent_on": str(date(2026, 1, 1))})
    assert client.get("/feed").json()["items"] == []
