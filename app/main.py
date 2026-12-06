import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI

from app.auth import require_api_key
from app.config import get_settings
from app.db import init_db
from app.routes import auth, classes, feed, github, music, sync, today, workouts

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    scheduler = None
    if get_settings().scheduler_enabled:
        from app.scheduler import start_scheduler

        scheduler = start_scheduler()
    yield
    if scheduler:
        scheduler.shutdown(wait=False)


app = FastAPI(
    title="Personal API",
    version="0.1.0",
    description="My life as an API. Click **Authorize** and paste your API key to try it.",
    lifespan=lifespan,
)

protected = [Depends(require_api_key)]
for module in (today, feed, github, classes, music, workouts, sync):
    app.include_router(module.router, dependencies=protected)

app.include_router(auth.router)  # login links check the key themselves


@app.get("/", tags=["health"])
def root() -> dict:
    return {"status": "ok", "message": "Personal API is running. See /docs."}
