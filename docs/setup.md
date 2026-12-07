# Setup: getting each key

Everything goes in `.env` (copy `.env.example`). `.env` is gitignored, so it never reaches GitHub.

## 1. Your API key
```bash
python3 -c "import secrets; print(secrets.token_urlsafe(32))"
```
Put the output in `API_KEY=`. Every request needs it in an `X-API-Key` header.
On the `/docs` page, click **Authorize** and paste it once.

Also set `TIMEZONE=` to yours (e.g. `America/Chicago`), so "today" and class times are right.

## 2. GitHub
1. GitHub → Settings → Developer settings → **Fine-grained personal access tokens** → Generate new token.
2. Repository access: **All repositories**. Permissions: **Contents: Read-only** (Metadata is added automatically).
3. Put it in `GITHUB_TOKEN=` and your username in `GITHUB_USERNAME=`.

The first sync pulls the last year of your commits, then only new ones (once a day, and each time the API starts).

## 3. Spotify (needs Premium on the account that owns the app)
1. Go to developer.spotify.com/dashboard → **Create app**.
2. Redirect URI: `http://127.0.0.1:8000/auth/spotify/callback` (exactly). API: **Web API**.
3. Copy the Client ID and Client secret into `.env`.
4. Start the API, then open this in your browser once and approve:
   `http://127.0.0.1:8000/auth/spotify/login?api_key=YOUR_API_KEY`

Plays sync every 45 minutes; top artists/tracks are snapshotted once a day.

### Your full history (optional, recommended)
Spotify → Account → Privacy → **Download your data** → tick **Extended streaming history**.
It can take up to 30 days. Unzip it into `data/spotify/` (gitignored), then:
```bash
uv run python -m app.importers.spotify_export data/spotify
```

## 4. Strava (free account is fine)
1. Go to strava.com/settings/api and create an app.
   - Website: anything (e.g. your GitHub repo URL)
   - **Authorization Callback Domain: `127.0.0.1`** (change to your server's domain after deploying)
2. Copy the Client ID and Client Secret into `.env`.
3. Open once in your browser and approve:
   `http://127.0.0.1:8000/auth/strava/login?api_key=YOUR_API_KEY`

Activities sync once a day (and each time the API starts). Use `POST /sync/strava` to pull a workout right away. Route maps and GPS points are never stored.

## 5. Your classes
On `/docs`, use **POST /classes/courses** once per course:
```json
{"code": "CS201", "name": "Data Structures", "days": ["MON", "WED"],
 "start_time": "10:00", "end_time": "11:15",
 "term_start": "2027-01-12", "term_end": "2027-05-07", "max_allowed_absences": 3}
```
Add breaks with **POST /classes/holidays** (`{"start": "2027-03-08", "end": "2027-03-12", "name": "Spring break"}`).
Your timetable stays in the database, never in the code (privacy rule 3).

## 6. Homework, projects and clubs
Open **/school** and use **+ Add**, or the API:
- **Assignments:** `POST /school/assignments` with a class code, title, type (homework, lab, project, essay,
  quiz, exam, reading, other) and due time. A due time without a timezone means your local time.
- **Mark submitted** on the School page (or `POST /school/assignments/{id}/submit`) records the exact time, so
  the page can show how long before the deadline you hand things in.
- **Scores:** open a class's **Details** and type the score, or `PATCH /school/assignments/{id}` with `points_earned`.
- **Grades** use plain points until you add the syllabus. Then set the weights and letter scale per class:
  ```json
  PUT /school/courses/CS201/grading
  {"categories": [{"name": "Homework", "weight": 30, "drop_lowest": 1}, {"name": "Exams", "weight": 70}],
   "scale": [["A", 93], ["A-", 90], ["B+", 87]]}
  ```
  Give each assignment a matching `category` so it counts in the right bucket.
- **Projects:** add a GitHub repo (`you/repo`) to see its commits on the card.
- **Clubs:** weekly meeting days and times, plus one-off events (`POST /clubs/{id}/events`).

## 7. Meals and spending
- **Meals** (Health page, **+ Log → Meal**): what you ate, with optional calories and protein.
- **Spending** (Spending page, **+ Expense**): amount, category, note. Set monthly limits with **Edit budgets**
  (or `PUT /spending/budgets` with `{"total": 800, "food": 300}`). Amounts show in US dollars; change
  `CURRENCY` in `app/web/spending.js` for another currency. Spending never appears in the feed.

## 8. Check it
- `GET /healthz` says the API is up.
- `GET /sync` shows each sync and when it last ran.
- `POST /sync/github` (or `spotify`, `spotify_top`, `strava`) runs one right now.
- `GET /today` should start filling up.
