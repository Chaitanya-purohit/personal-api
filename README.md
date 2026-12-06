# Personal API

One API for my own life data: GitHub commits, Spotify listening, Strava + manual
workouts, and class attendance. Data is synced on a schedule into SQLite and served
back as JSON and a feed.

See [PLAN.md](PLAN.md) for the full design.

## Run locally

```bash
uv sync
cp .env.example .env   # then fill in your tokens
uv run fastapi dev app/main.py
```

Open http://127.0.0.1:8000/docs to try the endpoints.

## Roadmap

- [ ] 1. Skeleton: SQLite + `events` table + `/feed`
- [ ] 2. GitHub fetcher
- [ ] 3. Classes: timetable + skip logging + attendance stats
- [ ] 4. Spotify: OAuth + recently-played poller + top snapshots
- [ ] 5. Spotify data export import
- [ ] 6. Workouts: manual endpoints, then Strava sync
- [ ] 7. `/today` summary + API-key auth
- [ ] 8. Deploy + iPhone Shortcuts
