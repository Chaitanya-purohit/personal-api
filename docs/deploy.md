# Deploying (so it runs 24/7)

On your laptop the syncs stop when it sleeps, and Spotify only remembers your last 50
plays. A small server fixes both. Check the GitHub Student Developer Pack for free credits.

Any host that runs a Dockerfile and gives you a **persistent volume** works. Railway example:

1. railway.com → New Project → **Deploy from GitHub repo** → pick `personal-api`.
2. Add a **Volume** mounted at `/app/data` (this is where the database lives).
3. Variables: copy everything from your `.env`, but change:
   - `SPOTIFY_REDIRECT_URI=https://YOUR-APP.up.railway.app/auth/spotify/callback`
   - `STRAVA_REDIRECT_URI=https://YOUR-APP.up.railway.app/auth/strava/callback`
4. Settings → Networking → **Generate Domain**.
5. Add the new Spotify redirect URI in the Spotify dashboard, and set Strava's
   Authorization Callback Domain to `YOUR-APP.up.railway.app`.
6. Open `https://YOUR-APP.up.railway.app/auth/spotify/login?api_key=...` and the Strava one again
   (the server has its own fresh database).
7. Run **one** instance only: the background syncs run inside the web process.

Moving your existing data: copy `data/personal.db` onto the volume (or just re-import the
Spotify export; GitHub and Strava re-sync on their own).

## Running on your Wi-Fi only (no server)
```bash
uv run fastapi run app/main.py
```
This listens on your whole network. Find your Mac's IP (System Settings → Wi-Fi → Details)
and use `http://THAT-IP:8000` in your iPhone Shortcuts.
