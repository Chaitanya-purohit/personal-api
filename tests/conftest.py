import os

# Set before importing the app: test settings, in-memory DB, never read the real .env.
os.environ["PERSONAL_API_NO_ENV_FILE"] = "1"
os.environ.update(
    API_KEY="test-key",
    DATABASE_URL="sqlite://",
    SCHEDULER_ENABLED="false",
    TIMEZONE="America/New_York",
    GITHUB_TOKEN="",
    GITHUB_USERNAME="",
    SPOTIFY_CLIENT_ID="",
    SPOTIFY_CLIENT_SECRET="",
    STRAVA_CLIENT_ID="",
    STRAVA_CLIENT_SECRET="",
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session, SQLModel  # noqa: E402

from app import models  # noqa: E402,F401
from app.config import get_settings  # noqa: E402
from app.db import get_engine  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
def fresh_db():
    get_settings.cache_clear()
    engine = get_engine()
    SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)
    yield


@pytest.fixture
def session():
    with Session(get_engine()) as s:
        yield s


@pytest.fixture
def client():
    with TestClient(app, headers={"X-API-Key": "test-key"}) as c:
        yield c


@pytest.fixture
def anon_client():
    with TestClient(app) as c:
        yield c
