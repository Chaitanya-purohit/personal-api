# Personal API

My life as an API: GitHub commits, Spotify listening, Strava + manual workouts and class
attendance, synced on a schedule into SQLite and served back as JSON, a feed and a daily card.

Built with FastAPI, SQLModel/SQLite, httpx and APScheduler; the dashboard uses plain JS + SVG charts animated with GSAP (vendored in `app/web/vendor`). See [PLAN.md](PLAN.md) for the design.

## Quick start
```bash
uv sync
cp .env.example .env      # set API_KEY and TIMEZONE at least; see docs/setup.md
uv run fastapi dev app/main.py
```
Open **http://127.0.0.1:8000** for your dashboard (it asks for your API key once and keeps it in
that browser), or **/docs** to try every endpoint (click **Authorize** and paste the key).

Want to see it before connecting anything? Fill a separate database with made-up data:
```bash
DATABASE_URL=sqlite:///data/demo.db uv run python -m app.demo
DATABASE_URL=sqlite:///data/demo.db uv run fastapi dev app/main.py
```

- [docs/setup.md](docs/setup.md): getting the GitHub, Spotify and Strava keys, adding classes
- [docs/shortcuts.md](docs/shortcuts.md): iPhone Shortcuts for skipping class, logging workouts, your day
- [docs/deploy.md](docs/deploy.md): running it 24/7 on a server

## Endpoints
Every endpoint except `/` (the dashboard page, which holds no data itself) and `/health` needs the `X-API-Key` header.

| Area | Endpoints |
|---|---|
| Dashboard | `GET /` (Today page), `GET /school` (School page) |
| Day card | `GET /today` |
| Feed | `GET /feed?source=&limit=&before=` |
| GitHub | `GET /github/commits`, `GET /github/stats` |
| Music | `GET /music/now`, `/music/recent`, `/music/top?type=&range=`, `/music/stats`, `/music/daily`, `/music/heatmap` |
| Workouts | `GET/POST /workouts`, `GET/PATCH/DELETE /workouts/{id}`, `/workouts/stats`, `/workouts/prs` |
| Classes | `POST/GET /classes/courses`, `GET /classes/today`, `POST /classes/{code}/skip`, `/late`, `/cancel`, `DELETE /classes/{code}/sessions/{date}`, `/classes/attendance`, `/classes/{code}/budget`, `/classes/patterns`, `/classes/holidays` |
| School | `GET/POST /school/assignments`, `PATCH/DELETE /school/assignments/{id}`, `POST/DELETE /school/assignments/{id}/submit`, `/school/upcoming`, `/school/overview`, `/school/habits`, `/school/grades`, `/school/grades/history`, `GET/PUT /school/courses/{code}/grading` |
| Projects | `GET/POST /projects`, `PATCH/DELETE /projects/{id}` |
| Clubs | `GET/POST /clubs`, `PATCH/DELETE /clubs/{id}`, `POST /clubs/{id}/events`, `/clubs/upcoming`, `POST /clubs/{id}/skip`, `/cancel`, `DELETE /clubs/{id}/marks/{date}` |
| Sync | `GET /sync`, `POST /sync/{github,spotify,spotify_top,strava}` |
| Connect | `GET /auth/spotify/login?api_key=`, `GET /auth/strava/login?api_key=` (open in a browser) |

Background syncs: Spotify plays every 45 min; GitHub, Strava and Spotify top items once a day (each also runs ~15 seconds after the API starts). `POST /sync/{name}` runs one right away.

## Privacy
The code is public; the data is not. Tokens live in `.env`, data in `data/` and the database,
both gitignored. No class timetable in code, no GPS from Strava. Full rules in [PLAN.md](PLAN.md#privacy-rules-this-repo-is-public).

## Tests
```bash
uv run pytest
```
Tests use made-up data and fake GitHub/Spotify/Strava responses; they never call the real services.

## Roadmap
- [x] 1. Database, events, `/feed`, API key auth
- [x] 2. GitHub sync + background scheduler
- [x] 3. Classes: timetable, skips, attendance, budget, patterns
- [x] 4. Spotify: login, play history, top artists/tracks, stats
- [x] 5. Spotify data export import
- [x] 6. Workouts: manual logging + Strava sync, stats, PRs
- [x] 7. `/today` summary card
- [x] 8. Dockerfile, deploy guide, iPhone Shortcuts guide
- [x] Dashboard homepage
- [x] School page: homework, deadlines, how early you submit, grades, projects, clubs
- [ ] Grading weights and letter scales from each syllabus
- [ ] Deploy it
