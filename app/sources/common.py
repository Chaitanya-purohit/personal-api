"""Shared errors for data sources."""


class NotConfigured(Exception):
    """A source is missing settings in .env (e.g. no token)."""


class NotConnected(Exception):
    """An OAuth source (Spotify, Strava) hasn't been connected yet."""


class SourceError(Exception):
    """The source's API returned an error."""
