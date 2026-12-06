"""Import your Spotify data export (the full history Spotify keeps on you).

Request it at Spotify → Account → Privacy → Download your data → "Extended streaming
history". Unzip it into data/spotify/ (gitignored), then run:

    uv run python -m app.importers.spotify_export data/spotify

Works with both formats:
- Extended: Streaming_History_Audio_*.json (every play since your account started,
  with ms played, skipped, platform...)
- Basic:    StreamingHistory_music_*.json / StreamingHistory*.json (last year only)

Safe to run more than once. Plays already saved by the API poller are matched and
filled in with the extra details instead of being added twice.
"""

import json
import sys
from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from sqlmodel import Session, select

from app.models import SpotifyPlay
from app.timeutil import parse_iso, to_utc

# An API play and an export record of the same song within this window are the same play.
MATCH_WINDOW = timedelta(minutes=10)
PATTERNS = ("Streaming_History_Audio_*.json", "StreamingHistory_music_*.json", "StreamingHistory[0-9]*.json")


def find_files(folder: Path) -> list[Path]:
    files: set[Path] = set()
    for pattern in PATTERNS:
        files.update(folder.rglob(pattern))
    return sorted(files)


def parse_record(r: dict) -> dict | None:
    """One export record -> fields for SpotifyPlay, or None for podcasts/audiobooks."""
    if "ts" in r:  # extended format
        name = r.get("master_metadata_track_name")
        artist = r.get("master_metadata_album_artist_name")
        if not name or not artist:
            return None
        uri = r.get("spotify_track_uri") or ""
        return {
            "played_at": parse_iso(r["ts"]),
            "track_id": uri.split(":")[-1] if uri.startswith("spotify:track:") else None,
            "track_name": name,
            "artist_name": artist,
            "artists": artist,
            "album": r.get("master_metadata_album_album_name"),
            "ms_played": r.get("ms_played"),
            "skipped": bool(r.get("skipped")) if r.get("skipped") is not None else None,
            "platform": r.get("platform"),
        }
    if "endTime" in r:  # basic format, times are UTC "YYYY-MM-DD HH:MM"
        if not r.get("trackName") or not r.get("artistName"):
            return None
        return {
            "played_at": to_utc(datetime.strptime(r["endTime"], "%Y-%m-%d %H:%M")),
            "track_id": None,
            "track_name": r["trackName"],
            "artist_name": r["artistName"],
            "artists": r["artistName"],
            "album": None,
            "ms_played": r.get("msPlayed"),
            "skipped": None,
            "platform": None,
        }
    return None


def _key(track: str, artist: str) -> tuple[str, str]:
    return track.strip().lower(), artist.strip().lower()


def import_export(session: Session, files: list[Path]) -> dict:
    # Index what's already saved: API plays (can absorb one export record each) and
    # export plays (exact timestamps, so re-running the import adds nothing).
    api_plays: dict[tuple, list] = defaultdict(list)
    export_seen: set[tuple] = set()
    for p in session.exec(select(SpotifyPlay)).all():
        k = _key(p.track_name, p.artist_name)
        if p.source == "api":
            if p.export_ts:  # already matched on an earlier run
                export_seen.add((k, to_utc(p.export_ts)))
            else:
                api_plays[k].append(p)
        else:
            export_seen.add((k, to_utc(p.played_at)))
    for plays in api_plays.values():
        plays.sort(key=lambda p: to_utc(p.played_at))
    used: set[int] = set()

    added = enriched = duplicates = skipped_non_music = 0
    for f in files:
        records = json.loads(f.read_text(encoding="utf-8"))
        for r in records:
            fields = parse_record(r)
            if not fields:
                skipped_non_music += 1
                continue
            k = _key(fields["track_name"], fields["artist_name"])
            if (k, fields["played_at"]) in export_seen:
                duplicates += 1
                continue

            match = _match_api_play(api_plays.get(k, []), fields["played_at"], used)
            if match:
                used.add(match.id)
                match.ms_played = fields["ms_played"]
                match.skipped = fields["skipped"]
                match.platform = fields["platform"]
                match.export_ts = fields["played_at"]
                session.add(match)
                enriched += 1
            else:
                session.add(SpotifyPlay(**fields, source="export"))
                added += 1
            export_seen.add((k, fields["played_at"]))
        session.commit()
    return {
        "files": len(files),
        "added": added,
        "matched_api_plays": enriched,
        "duplicates": duplicates,
        "skipped_podcasts_or_unknown": skipped_non_music,
    }


def _match_api_play(plays: list[SpotifyPlay], when: datetime, used: set[int]) -> SpotifyPlay | None:
    times = [to_utc(p.played_at) for p in plays]
    i = bisect_left(times, when - MATCH_WINDOW)
    while i < len(plays) and times[i] <= when + MATCH_WINDOW:
        if plays[i].id not in used:
            return plays[i]
        i += 1
    return None


def main(argv: list[str]) -> int:
    from app.db import get_engine, init_db

    folder = Path(argv[1]) if len(argv) > 1 else Path("data/spotify")
    files = find_files(folder)
    if not files:
        print(f"No Spotify history files found in {folder}/. Unzip your export there first.")
        return 1
    print(f"Importing {len(files)} file(s) from {folder}/ ...")
    init_db()
    with Session(get_engine()) as session:
        result = import_export(session, files)
    for k, v in result.items():
        print(f"  {k.replace('_', ' ')}: {v}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
