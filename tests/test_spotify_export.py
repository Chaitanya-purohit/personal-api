import json
from datetime import UTC, datetime

from sqlmodel import select

from app.importers.spotify_export import find_files, import_export
from app.models import SpotifyPlay

# Fake history only.
EXTENDED = [
    {"ts": "2026-12-05T14:03:00Z", "ms_played": 175000, "master_metadata_track_name": "Song 1",
     "master_metadata_album_artist_name": "Test Artist", "master_metadata_album_album_name": "Album",
     "spotify_track_uri": "spotify:track:t1", "skipped": False, "platform": "ios"},
    {"ts": "2026-12-05T14:07:00Z", "ms_played": 5000, "master_metadata_track_name": "Song 1",
     "master_metadata_album_artist_name": "Test Artist", "spotify_track_uri": "spotify:track:t1",
     "skipped": True, "platform": "ios"},
    {"ts": "2020-01-01T10:00:00Z", "ms_played": 200000, "master_metadata_track_name": "Old Song",
     "master_metadata_album_artist_name": "Old Artist", "spotify_track_uri": "spotify:track:t9", "skipped": None},
    {"ts": "2020-01-01T11:00:00Z", "ms_played": 900000, "master_metadata_track_name": None,
     "episode_name": "A podcast", "episode_show_name": "Show"},
]
BASIC = [{"endTime": "2020-01-01 10:00", "artistName": "Old Artist", "trackName": "Old Song", "msPlayed": 200000}]


def write(tmp_path):
    folder = tmp_path / "spotify"
    folder.mkdir()
    (folder / "Streaming_History_Audio_2020-2026_0.json").write_text(json.dumps(EXTENDED))
    (folder / "StreamingHistory_music_0.json").write_text(json.dumps(BASIC))
    (folder / "Userdata.json").write_text("{}")
    return folder


def test_import_merges_with_api_plays(session, tmp_path):
    session.add(SpotifyPlay(played_at=datetime(2026, 12, 5, 14, 0, tzinfo=UTC), track_id="t1", track_name="Song 1",
                            artist_name="Test Artist", artists="Test Artist", duration_ms=180000, source="api"))
    session.commit()

    files = find_files(write(tmp_path))
    assert len(files) == 2
    result = import_export(session, files)
    # Song 1 @14:03 matches the API play; the replay @14:07 is a new (skipped) play;
    # Old Song appears in both formats at the same minute -> added once; podcast ignored.
    assert result == {"files": 2, "added": 2, "matched_api_plays": 1, "duplicates": 1,
                      "skipped_podcasts_or_unknown": 1}

    api = session.exec(select(SpotifyPlay).where(SpotifyPlay.source == "api")).one()
    assert api.ms_played == 175000 and api.platform == "ios" and api.skipped is False

    again = import_export(session, files)
    assert again["added"] == 0 and again["matched_api_plays"] == 0 and again["duplicates"] == 4


def test_short_plays_not_counted_in_stats(session, client, tmp_path):
    import_export(session, find_files(write(tmp_path)))
    stats = client.get("/music/stats", params={"from": "2026-12-05", "to": "2026-12-05"}).json()
    assert stats["plays"] == 1  # the 5-second skip doesn't count as a play
    assert stats["minutes"] == 3
