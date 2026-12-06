"""Settings, read from environment variables or the .env file."""

import os
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict

# Tests set PERSONAL_API_NO_ENV_FILE so they never read your real .env.
_ENV_FILE = None if os.environ.get("PERSONAL_API_NO_ENV_FILE") else ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_ENV_FILE, extra="ignore")

    api_key: str = ""
    database_url: str = "sqlite:///data/personal.db"
    timezone: str = "UTC"
    scheduler_enabled: bool = True

    github_token: str = ""
    github_username: str = ""

    spotify_client_id: str = ""
    spotify_client_secret: str = ""
    spotify_redirect_uri: str = "http://127.0.0.1:8000/auth/spotify/callback"

    strava_client_id: str = ""
    strava_client_secret: str = ""
    strava_redirect_uri: str = "http://127.0.0.1:8000/auth/strava/callback"


@lru_cache
def get_settings() -> Settings:
    return Settings()
