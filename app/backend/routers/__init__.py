"""HTTP API (``/api/*``) — every endpoint of CONTRACT §6. ``ROUTERS`` are mounted by ``app.py`` in this order."""
from __future__ import annotations

from backend.routers import admin, planning, platform, reference, workflow

ROUTERS = [platform.router, reference.router, workflow.router, planning.router, admin.router]
