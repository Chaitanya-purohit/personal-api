from datetime import datetime, timedelta

from app.timeutil import local_today


def test_log_meals_and_summary(client):
    today = local_today()
    for kind, desc, cal, protein in [("breakfast", "Oatmeal", 350, 12), ("lunch", "Burrito bowl", 800, 40),
                                     ("snack", "Apple", None, None)]:
        r = client.post("/meals", json={"kind": kind, "description": desc, "calories": cal, "protein_g": protein,
                                        "eaten_at": f"{today}T12:00"})
        assert r.status_code == 201
    client.post("/meals", json={"kind": "dinner", "description": "Pasta", "calories": 650,
                                "eaten_at": f"{today - timedelta(days=1)}T19:00"})
    assert client.post("/meals", json={"kind": "brunch", "description": "x"}).status_code == 422

    s = client.get("/meals/summary", params={"days": 7}).json()
    assert s["today"]["calories"] == 1150 and s["today"]["protein_g"] == 52 and len(s["today"]["meals"]) == 3
    assert s["per_day"][-2]["calories"] == 650 and s["days_logged"] == 2
    assert s["average"]["calories"] == 900 and s["by_kind"]["snack"] == 1


def test_edit_and_delete_meal(client):
    m = client.post("/meals", json={"description": "Toast"}).json()
    assert m["kind"] == "lunch"
    m = client.patch(f"/meals/{m['id']}", json={"kind": "breakfast", "calories": 200}).json()
    assert m["kind"] == "breakfast" and m["calories"] == 200
    assert client.delete(f"/meals/{m['id']}").status_code == 204
    assert client.get("/meals").json() == []
