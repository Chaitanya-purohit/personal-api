"""API key check. Every data endpoint needs the X-API-Key header."""

import secrets

from fastapi import HTTPException, Security, status
from fastapi.security import APIKeyHeader

from app.config import get_settings

api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

_PLACEHOLDERS = {"", "change-me"}


def check_key(provided: str | None) -> None:
    expected = get_settings().api_key
    if expected in _PLACEHOLDERS:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "API_KEY is not set. Put a long random value in .env.",
        )
    if not provided or not secrets.compare_digest(provided, expected):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing or wrong API key.")


def require_api_key(key: str | None = Security(api_key_header)) -> None:
    check_key(key)
