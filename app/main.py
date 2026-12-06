from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI

from app.auth import require_api_key
from app.db import init_db
from app.routes import feed


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="Personal API",
    version="0.1.0",
    description="My life as an API. Click **Authorize** and paste your API key to try it.",
    lifespan=lifespan,
)

protected = [Depends(require_api_key)]
app.include_router(feed.router, dependencies=protected)


@app.get("/", tags=["health"])
def root() -> dict:
    return {"status": "ok", "message": "Personal API is running. See /docs."}
