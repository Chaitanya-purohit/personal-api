import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.auth import require_api_key
from app.config import get_settings
from app.db import init_db
from app.routes import auth, classes, clubs, feed, github, music, projects, school, sync, today, workouts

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
for module in (today, feed, school, classes, projects, clubs, github, music, workouts, sync):
    app.include_router(module.router, dependencies=protected)

app.include_router(auth.router)  # login links check the key themselves


WEB = Path(__file__).parent / "web"


class PageFiles(StaticFiles):
    """Static files for the dashboard. Browsers re-check them so updates show up right away."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/static", PageFiles(directory=WEB), name="static")


@app.get("/", include_in_schema=False)
def homepage() -> FileResponse:
    """The dashboard. The page itself holds no data; it asks for your API key in the browser."""
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/school", include_in_schema=False)
def school_page() -> FileResponse:
    """The class-first school dashboard (also holds no data itself)."""
    return FileResponse(WEB / "school.html", headers={"Cache-Control": "no-cache"})


@app.get("/health", tags=["health"])
def health() -> dict:
    return {"status": "ok", "message": "Personal API is running. See /docs."}
