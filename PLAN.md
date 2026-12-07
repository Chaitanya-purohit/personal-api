# Personal API — Plan

One service that syncs data from a few sources on a schedule, stores it in SQLite,
and serves it back as an API plus a feed.

```
[Sources] → [Fetchers on a schedule] → [SQLite] → [API] → [Feed / dashboard]
```

## Stack (decided: Python)

| Piece | Choice | Why |
|---|---|---|
| Language | Python 3.12+ | Decided |
| Package manager | `uv` | Fast, one tool for venv + deps |
| API framework | FastAPI | Simple, auto-generated docs page at `/docs` |
| Database | SQLite via SQLModel | One file, no server; SQLModel = typed tables |
| HTTP client | `httpx` | For calling GitHub / Spotify |
| Scheduler | APScheduler (inside the app) | Runs the Spotify poller every 45 min, GitHub and Strava daily |
| Config / secrets | `.env` file + `pydantic-settings` | Tokens never go in code or git |
| Hosting (later) | Railway / Fly.io / Render | Needs a persistent disk for the SQLite file |

```
personal-api/
  app/
    main.py          # FastAPI app + routes
    db.py            # engine, tables
    models.py        # SQLModel tables
    sources/
      github.py
      spotify.py
      classes.py
    scheduler.py     # sync jobs
  .env               # secrets (gitignored)
  pyproject.toml
```

## Sources (current scope)

| Source | Type | Status |
|---|---|---|
| GitHub commits | Automatic (REST API + personal token) | Keep |
| Workouts | Strava (automatic) + manual logging | Decided, see below |
| **Spotify** | Automatic (Web API, OAuth) | New, see below |
| **Classes skipped** | Manual (one tap) | New, see below |

---

## Spotify

### Before you start: requirements (as of Feb 2026)
- **The app owner needs Spotify Premium.** Since Feb 2026, Development Mode apps
  stop working if the owner's Premium lapses.
- Development Mode allows up to 5 users. That's fine for a personal API (just you).
- Auth: OAuth Authorization Code flow, done once. Store the refresh token and
  refresh access tokens automatically.
- Scopes needed: `user-read-recently-played`, `user-top-read`,
  `user-read-currently-playing`, `user-read-playback-state`, `user-library-read`,
  `playlist-read-private`, `user-follow-read`.

**Decision: you have Premium, so we use the Spotify Web API.** If Premium ever lapses,
the app stops working until you resubscribe.

**Fallback if that happens:** connect Spotify to **Last.fm** (free, built into Spotify settings).
Last.fm records every play, and its free API returns your full history with timestamps.
That's arguably better for history than Spotify's own API.

### What the free Web API gives you

| Data | Endpoint | What's in it | Notes |
|---|---|---|---|
| **Recently played** | `GET /me/player/recently-played` | Track, artists, album, `played_at` timestamp, context (playlist/album it was played from) | **Only the last 50 plays.** Poll every 45 min and store them to build full history. No play duration or skip info. |
| **Currently playing** | `GET /me/player/currently-playing` | Track, progress (ms), playing/paused | Good for a live "now playing" field on `/today` |
| **Playback state** | `GET /me/player` | Device (phone/laptop/speaker), shuffle, repeat, volume | Lets you see *where* you listen |
| **Top artists & tracks** | `GET /me/top/{artists,tracks}` | Ranked up to 50 for three windows: ~4 weeks, ~6 months, ~1 year | Snapshot weekly to see how your taste changes. Basically a DIY Wrapped. |
| **Liked songs** | `GET /me/tracks` | Every saved track + `added_at` | Shows when you discovered songs |
| **Saved albums / podcasts / episodes / audiobooks** | `GET /me/albums`, `/me/shows`, `/me/episodes`, `/me/audiobooks` | Item + `added_at` | |
| **Your playlists** | `GET /me/playlists`, `GET /playlists/{id}/items` | Playlist info; track lists only for playlists you own or collaborate on | Endpoint renamed from `/tracks` → `/items` in Feb 2026 |
| **Followed artists** | `GET /me/following?type=artist` | Artist names, images, genres | |
| **Profile** | `GET /me` | Display name, ID, profile image | Email/country/plan no longer returned |
| **Track / album / artist details** | `GET /tracks/{id}`, `/albums/{id}`, `/artists/{id}` | Name, duration, explicit, release date, album art, genres | One at a time only (bulk endpoints removed for Dev Mode) |

### What the API does NOT give you anymore
- **Audio features** (energy, danceability, tempo, mood) and **recommendations / related
  artists**: removed for new apps in Nov 2024.
- **Popularity scores, follower counts, record label**: removed for Dev Mode in Feb 2026.
- **Exact time listened and skips**: never in the API.

### The full data Spotify collects: request your data export
Spotify Account → Privacy → **Download your data** → tick **Extended streaming history**.
Takes up to ~30 days to arrive. It's the complete record, every play since you created the account:

- timestamp, track/artist/album, **ms played**
- **skipped**, shuffle, offline, incognito
- why it started/stopped (clicked, track ended, skipped, app closed…)
- platform (iOS/Android/desktop) and country

**Plan:** import the export once as a backfill, then the API poller keeps it current.

### Stats we can build
- Minutes listened per day/week (estimated from track durations)
- Top artist / song of the week, songs on repeat
- New artists discovered this month
- Listening by hour → "night owl" pattern
- Music during study time: what you listen to while working

### Tables
```
spotify_plays(played_at, track_id, track_name, artists, album, duration_ms,
              context_type, context_uri, source)   -- source: 'api' | 'export'
spotify_top_snapshots(taken_at, type, time_range, rank, item_id, name)
spotify_tracks(track_id, name, artists, album, duration_ms, explicit, release_date, image_url)
```

### Endpoints (in your API)
- `GET /music/now`: currently playing
- `GET /music/recent?limit=`: plays from your DB (unlimited history)
- `GET /music/top?range=week|6mo|year`
- `GET /music/stats?from=&to=`: minutes, top artists, new discoveries

---

## Classes skipped

### Idea
Enter your timetable once. Every scheduled class becomes an expected session.
**Unmarked = attended.** You only tap when you skip (or a class is cancelled).
Logging stays at one tap, which is what keeps it going.

### Tables
```
courses(id, code, name, days, start_time, end_time, term_start, term_end,
        max_allowed_absences)         -- optional, from the syllabus
class_sessions(id, course_id, date, status, reason, note)
  -- status: attended | skipped | late | cancelled | no_class (holiday)
  -- reason (optional): sick | tired | overslept | studying | work | other
```

### How you log a skip
- `POST /classes/{course}/skip` with optional `reason` and `date` (defaults to today)
- From your iPhone (decided): an **Apple Shortcut** (see "iPhone Shortcuts" below)
- `POST /classes/{course}/cancel` for when the professor cancels (doesn't count against you)
- `POST /holidays` to mark days off (spring break, etc.)

### Endpoints
- `GET /classes/today`: today's classes and their status
- `GET /classes/attendance`: per course: attended / skipped / attendance %
- `GET /classes/{course}/budget`: "You can miss 2 more CS201 classes before the penalty"
  (uses `max_allowed_absences`)
- `GET /classes/patterns`: skips by weekday and time slot (the 8am problem)

### Stats we can build
- Attendance % per course and overall, weekly trend
- Most-skipped course, day, time slot
- Skip reasons breakdown
- Cross-source: skipped the morning after late-night listening? Skipped on days you worked out?

---

## Workouts (decided: Strava + manual)

### Strava (automatic)
- **No Strava subscription needed.** The API works with a free Strava account; it returns
  your own activities either way. Heart rate only appears if a device recorded it.
- Create an API app at strava.com/settings/api. A new app is limited to 1 athlete
  (you), which is all we need.
- OAuth once, scope `activity:read_all` (includes private activities). Store the refresh
  token; access tokens expire every 6 hours and are refreshed automatically.
- Sync: `GET /athlete/activities?after=<last sync>` once a day. Rate limits are
  generous for one person (on the order of 100 requests / 15 min).
- Fields per activity: type (Run, Ride, Walk, WeightTraining, …), start time, distance,
  moving / elapsed time, elevation gain, average & max heart rate (if recorded),
  calories, kudos count.
- **Not stored: route maps / GPS** (`map`, `start_latlng`, `end_latlng`). See Privacy rules.
- Strava's terms: your data is fine to show to yourself; don't share other athletes'
  data or use it to train AI models.

### Manual (for what Strava doesn't track well, e.g. gym)
- `POST /workouts`: type, start time, duration, notes, optional exercises:
  ```json
  {"type": "gym", "duration_min": 60, "notes": "push day",
   "exercises": [{"name": "bench press", "sets": 4, "reps": 8, "weight_kg": 60}]}
  ```
- Logged from your iPhone with a "Log workout" shortcut (pick type → duration → done),
  or through the `/docs` page.
- `PATCH /workouts/{id}`, `DELETE /workouts/{id}` to fix mistakes.

### Tables
```
workouts(id, source, external_id, type, started_at, duration_s, distance_m,
         elevation_m, avg_hr, calories, notes)
  -- source: 'strava' | 'manual'; external_id = Strava activity ID (prevents duplicates)
workout_exercises(id, workout_id, name, sets, reps, weight_kg)
```
If you log a gym session manually and also record it in Strava, keep both. They show
up as one entry when they overlap in time (merge later if it bugs you).

### Endpoints
- `GET /workouts?from=&to=&type=`
- `GET /workouts/stats`: sessions per week, total time/distance, streak, by type
- `GET /workouts/prs`: best lifts (from manual) and longest/fastest runs (from Strava)

---

## iPhone Shortcuts (decided: iPhone)

The Shortcuts app can call your API with "Get Contents of URL" (method, JSON body,
`X-API-Key` header). No app to build.

**"Skip class" shortcut** (home-screen icon or widget):
1. `GET /classes/today`: list today's classes
2. "Choose from List": tap the class you're skipping
3. "Choose from Menu": reason (sick / tired / overslept / studying / other), optional
4. `POST /classes/{course}/skip`
5. Show a notification: "Logged. 2 skips left for CS201."

**Optional nudge:** a Personal Automation at each class's start time that asks
"Going to CS201?". Tap "No" to log a skip; ignore it and it counts as attended.

**Bonus, Apple Health (free, same trick):** a daily automation runs "Find Health Samples"
and POSTs to your API:
- steps, sleep (if you wear an Apple Watch or track sleep on the phone)
- workouts too, but we're using Strava + manual for those instead

**Requirement:** your phone must be able to reach the API. While it runs on your
laptop, the phone only reaches it on the same Wi-Fi (or with Tailscale, free). Once
deployed (build step 8), it works from anywhere. **Always require the API key.**

---

## School (class-first)

The `/school` page is organized around classes. Each class card shows the next meeting, the current grade,
attendance, what's due this week and how early you usually submit.

- **Assignments** (`assignment` table): type, due time and, for things you hand in, the exact submit time.
  "How early" = due time minus submit time, grouped into Late / under 1h / 1–6h / 6–24h / 1–3 days / 3+ days.
  Quizzes, exams and readings have a date but no submission.
- **Grades:** plain points until the syllabus is added; then weighted categories (with "drop lowest N") and a
  per-class letter scale (`grade_category`, `course_grading`). Next step: read each syllabus and fill these in.
- **Projects** link to a GitHub repo, so commits show per project.
- **Clubs:** weekly meetings plus one-off events; unmarked past meetings count as attended.

## Pages

Six pages share one nav (a segmented control): **Home** (layout still to be decided; currently today's summary,
tiles linking to each page, today's classes, what's due, the feed), **Academics**, **Health** (workouts + a meal
tracker), **Music**, **Clubs** and **Spending** (expenses by category, monthly budgets). Corners use the CSS
`corner-shape: squircle` (Apple-style continuous curves) where supported, with plain rounded corners elsewhere.

## Privacy rules (this repo is public)

The **code** is public. The **data and secrets** never are.

1. **Secrets only in `.env`.** Never paste a token into code, even to test. `.env` is
   gitignored; `.env.example` lists the names with empty values. If a token ever lands
   in a commit, **revoke it at the provider right away**. Deleting the commit isn't enough.
2. **Data only in the database.** `*.db` and `data/` are gitignored. Spotify exports,
   Strava exports and any other downloaded data go in `data/`.
3. **No timetable in code.** Class names, rooms and times are entered through the API
   (stored in the DB) or kept in `private/` (gitignored). A public schedule shows where
   you are and when.
4. **No GPS from Strava.** Only store numbers (distance, time, elevation, heart rate).
   Route maps and start/end points can reveal your home or dorm.
5. **Every endpoint requires the API key**, except `/healthz` and the dashboard pages (which holds no data; it asks for the key in the browser). If a public feed
   is added later, it shows only music and commit stats: no classes, no workout details,
   no timestamps precise enough to track where you are.
6. **Tests and examples use fake data** (made-up courses, songs, workouts), never real exports.
7. **Check before each commit:** `git status` and `git diff --staged` show exactly
   what's about to go public.

---

## Build order

**Status (2026-12-06):** steps 1–8 are built; API-key auth was moved into step 1. Next: fill in
`.env`, connect Spotify/Strava, add your classes, then deploy.

1. Skeleton: API + SQLite + `events` table + `/feed`
2. GitHub fetcher
3. Classes: timetable setup + skip logging + attendance stats
4. Spotify: OAuth + recently-played poller + top snapshots
5. Spotify data export import (backfill)
6. Workouts: manual endpoints, then Strava sync
7. `/today` summary + API-key auth
8. Deploy; iPhone Shortcuts; optional feed web page

## Open questions
- ~~Do you have Spotify Premium?~~ **Decided: yes. Use the Spotify Web API directly.**
- ~~Python or JavaScript?~~ **Decided: Python** (stack above).
- ~~Phone: iOS or Android?~~ **Decided: iPhone** (Apple Shortcuts).
- ~~Workouts?~~ **Decided: Strava + manual** (free Strava account is enough).

All decided. Next: build step 1.
