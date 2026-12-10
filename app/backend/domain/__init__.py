"""Workflow domain: the routing engine (``routing``), the state machine (``workflow`` — the only code that changes a
request's state), comments, notifications, waves, analytics views, presence, the approver brief, the seed and the
read repositories (``repo``: Lakebase app schema, or the labelled read-only synthetic view built from the seed).
"""

from backend.domain import schema as _schema  # noqa: E402,F401 — registers the app-schema migrations on import
