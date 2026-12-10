"""Excess Inventory Transfer — FastAPI monolith (Databricks Apps entry point: ``python app.py``).

* ``/api/*``   every endpoint of CONTRACT §6 (``backend.routers``)
* ``/``        the built React UI from ``app/static`` (``/_app`` bundles + SPA fallback registered AFTER every API
               route); without a build, ``/`` answers a short HTML notice instead of failing
* startup      a background thread runs the Lakebase migrations (retry 0 / 15 / 60 / 180 s), then seeds the demo
               data when the app schema is empty (``EIT_SKIP_SEED`` skips it) and starts the SLA-breach sweep; a
               store outage never blocks or crashes startup — ``/api/health`` reports it
* errors       ``core.errors.AppError`` → ``{detail, code}`` with its status; request validation → 400; any other
               crash on a GET under ``/api`` → 200 with an empty, labelled synthetic envelope (reads never 5xx);
               writes answer a typed error
"""
from __future__ import annotations

import logging
import os
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.exceptions import RequestValidationError  # noqa: E402
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from starlette.exceptions import HTTPException as StarletteHTTPException  # noqa: E402

from backend.core import migrations  # noqa: E402
from backend.core.config import get_settings  # noqa: E402
from backend.core.errors import AppError  # noqa: E402
from backend.domain import schema as _schema  # noqa: E402,F401 — registers the app-schema migrations
from backend.routers import ROUTERS  # noqa: E402

logging.basicConfig(level=os.environ.get("EIT_LOG_LEVEL", "INFO").upper(),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("eit.app")
STATIC_DIR = APP_DIR / "static"
MIGRATION_RETRY_S = (0, 15, 60, 180)
SLA_SWEEP_EVERY_S = 300


def _skip(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def _sla_sweeper() -> None:
    from backend.domain import notifications

    while True:
        time.sleep(SLA_SWEEP_EVERY_S)
        try:
            n = notifications.sweep_sla_breaches()
            if n:
                log.info("SLA sweep recorded %d breach(es)", n)
        except Exception:  # noqa: BLE001 — never let the sweeper die
            log.info("SLA sweep failed", exc_info=True)


def _startup_in_background() -> None:
    def run() -> None:
        for delay in MIGRATION_RETRY_S:
            if delay:
                time.sleep(delay)
            if migrations.run_all().get("status") == "ok":
                break
        else:
            log.warning("migrations did not succeed after %d attempts — writes retry them on demand", len(MIGRATION_RETRY_S))
            return
        if not _skip("EIT_SKIP_SEED"):
            from backend.domain import seed

            seed.seed_if_empty()
        threading.Thread(target=_sla_sweeper, name="eit-sla-sweep", daemon=True).start()

    threading.Thread(target=run, name="eit-startup", daemon=True).start()


@asynccontextmanager
async def lifespan(_: FastAPI):
    if not _skip("EIT_SKIP_MIGRATIONS"):
        _startup_in_background()
    yield
    try:
        from backend.core import lakebase

        lakebase.close_all()
    except Exception:  # noqa: BLE001
        log.debug("pool shutdown failed", exc_info=True)


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Excess Inventory Transfer", version=settings.version, lifespan=lifespan,
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")

    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(exc.body(), status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        parts = []
        for e in exc.errors()[:5]:
            loc = ".".join(str(x) for x in e.get("loc", []) if x not in ("body", "query", "path"))
            parts.append(f"{loc}: {e.get('msg')}" if loc else str(e.get("msg")))
        return JSONResponse({"detail": "; ".join(parts) or "invalid request", "code": "validation"}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, f"http_{exc.status_code}")
        return JSONResponse({"detail": str(exc.detail), "code": code}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        if request.method == "GET" and request.url.path.startswith("/api/"):
            # reads never 5xx: answer an empty, labelled payload
            return JSONResponse({"source": "synthetic", "as_of": None, "data": None,
                                 "degraded_reason": f"unexpected error ({type(exc).__name__})"}, status_code=200)
        return JSONResponse({"detail": f"unexpected error ({type(exc).__name__})", "code": "internal"}, status_code=500)

    for r in ROUTERS:
        app.include_router(r)

    # hashed UI bundles live under /_app (vite assetsDir)
    if (STATIC_DIR / "_app").is_dir():
        app.mount("/_app", StaticFiles(directory=STATIC_DIR / "_app"), name="ui-bundles")

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def _api_not_found(rest: str) -> JSONResponse:
        return JSONResponse({"detail": f"no API route /api/{rest}", "code": "not_found"}, status_code=404)

    @app.get("/{full_path:path}", include_in_schema=False)
    def _spa(full_path: str):
        root = STATIC_DIR.resolve()
        if full_path:
            candidate = (root / full_path).resolve()
            if candidate.is_file() and root in candidate.parents:
                return FileResponse(candidate)
        index = root / "index.html"
        if index.is_file():
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
        return HTMLResponse("<!doctype html><title>Excess Inventory Transfer</title>"
                            "<body style='font-family:system-ui;padding:2rem'><h1>Excess Inventory Transfer</h1>"
                            "<p>The API is running (<a href='/api/health'>/api/health</a>, "
                            "<a href='/api/docs'>/api/docs</a>). The web UI has not been built into "
                            "<code>app/static</code> for this deployment yet.</p></body>")

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    # Databricks Apps injects DATABRICKS_APP_PORT (bind it, or the proxy answers 502); EIT_PORT is for local runs
    port = int(os.environ.get("DATABRICKS_APP_PORT") or os.environ.get("EIT_PORT") or "8050")
    uvicorn.run(app, host="0.0.0.0", port=port, workers=1,
                log_level=os.environ.get("EIT_LOG_LEVEL", "info").lower(), proxy_headers=True, forwarded_allow_ips="*")
