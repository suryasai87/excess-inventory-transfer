"""Lakebase (autoscale Postgres) connections — one pool per branch.

The live store is branch ``production`` of ``EIT_LAKEBASE_PROJECT`` (other branches, e.g. a CI rehearsal branch,
are reached the same way with ``pool("<branch>")``).

* Host: ``GET /api/2.0/postgres/projects/{p}/branches/{b}/endpoints/{e}`` → ``status.hosts.host``.
* Password: a short-lived OAuth credential, ``POST /api/2.0/postgres/credentials {"endpoint": …}`` (REST through
  the SDK's api_client, independent of the installed SDK version). It is minted **per physical connection**
  from a per-branch cache that refreshes 5 minutes before expiry, so a pool never hands out a connection
  opened with an expired token, and ``max_lifetime`` (50 min) keeps every connection under the ~1 h TTL.
* Role: ``PGUSER`` → ``DATABRICKS_CLIENT_ID`` (the app SP on Apps, registered as a LAKEBASE_OAUTH_V1 identity
  role by the setup job) → ``EIT_LAKEBASE_USER`` → the CLI user locally.
* ``search_path = <app_schema>, <serving_schema>, public``.
* ``check=ConnectionPool.check_connection``: a scaled-to-zero endpoint drops idle connections.
"""
from __future__ import annotations

import calendar
import logging
import os
import re
import shutil
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

import psycopg
from psycopg_pool import ConnectionPool

from backend.core.breakers import BREAKERS
from backend.core.config import get_settings, workspace_client
from backend.core.errors import AppError, StoreUnavailable
from backend.core.jsonutil import parse_ts

log = logging.getLogger("eit.lakebase")

_TOKEN_CUSHION_S = 300          # refresh a credential 5 min before it expires
_DEFAULT_TOKEN_TTL_S = 3300
_MAX_LIFETIME_S = 3000          # < 50 min: never pool_recycle=3600 (== the token TTL)
_CONNECT_TIMEOUT_S = 8
_POOL_TIMEOUT_S = 10.0


class _Branch:
    """Endpoint resolution, credential cache and the connection pool of one Lakebase branch."""

    def __init__(self, branch_id: str) -> None:
        self.branch_id = branch_id
        self._lock = threading.RLock()
        self._endpoint: str | None = None
        self._host: str | None = None
        self._hostaddr: str | None = None
        self._token: str | None = None
        self._token_exp = 0.0
        self._pool: ConnectionPool | None = None

    # ------------------------------------------------------------------ endpoint / host / credential
    @property
    def endpoint(self) -> str:
        with self._lock:
            if self._endpoint is None:
                self._endpoint = _resolve_endpoint(self.branch_id)
            return self._endpoint

    @property
    def host(self) -> str:
        with self._lock:
            if self._host is None:
                live = self.branch_id == get_settings().lakebase_branch
                pinned = os.environ.get("EIT_LAKEBASE_HOST") if live else None
                if pinned:
                    self._host = pinned
                else:
                    try:
                        self._host = _get_endpoint(self.endpoint)["status"]["hosts"]["host"]
                    except Exception:
                        # on Apps the postgres resource injects PGHOST for the live branch: use it if the API is down
                        if live and os.environ.get("PGHOST"):
                            self._host = os.environ["PGHOST"]
                        else:
                            raise
                self._hostaddr = _fallback_hostaddr(self._host)
            return self._host

    def token(self) -> str:
        with self._lock:
            if self._token is None or time.time() > self._token_exp - _TOKEN_CUSHION_S:
                res = workspace_client().api_client.do(
                    "POST", "/api/2.0/postgres/credentials", body={"endpoint": self.endpoint},
                    headers={"Accept": "application/json", "Content-Type": "application/json"})
                if not isinstance(res, dict) or not res.get("token"):
                    raise StoreUnavailable(f"Lakebase did not return a credential for {self.endpoint}")
                exp = parse_ts(res.get("expiration_time"))
                self._token_exp = float(calendar.timegm(exp.timetuple())) if exp else time.time() + _DEFAULT_TOKEN_TTL_S
                self._token = str(res["token"])
            return self._token

    def conninfo(self) -> str:
        s = get_settings()
        parts = {
            "host": self.host, "port": "5432", "dbname": s.lakebase_database, "user": pg_user(),
            "sslmode": "require", "connect_timeout": str(_CONNECT_TIMEOUT_S), "application_name": s.app_name[:60],
            "options": f"-c search_path={search_path()}",
        }
        if self._hostaddr:
            parts["hostaddr"] = self._hostaddr
        return psycopg.conninfo.make_conninfo(**parts)

    # ------------------------------------------------------------------ pool
    def pool(self) -> ConnectionPool:
        with self._lock:
            if self._pool is None:
                branch = self
                is_live = self.branch_id == get_settings().lakebase_branch

                class _TokenConnection(psycopg.Connection):  # type: ignore[type-arg]
                    """Mints (or reuses) a valid OAuth credential for every new physical connection."""

                    @classmethod
                    def connect(cls, conninfo: str = "", **kwargs: Any):  # type: ignore[override]
                        kwargs["password"] = branch.token()
                        return super().connect(conninfo, **kwargs)

                self._pool = ConnectionPool(
                    self.conninfo(), connection_class=_TokenConnection, kwargs={"autocommit": True},
                    min_size=1 if is_live else 0, max_size=8 if is_live else 3,
                    max_lifetime=_MAX_LIFETIME_S, max_idle=300, timeout=_POOL_TIMEOUT_S,
                    check=ConnectionPool.check_connection, name=f"eit-{self.branch_id}", open=True,
                    reconnect_timeout=60)
            return self._pool

    def close(self) -> None:
        with self._lock:
            pool, self._pool = self._pool, None
            self._token, self._token_exp = None, 0.0
        if pool is not None:
            try:
                pool.close(timeout=2)
            except Exception:  # noqa: BLE001 — closing a dead pool must never fail a request
                log.debug("pool close failed for %s", self.branch_id, exc_info=True)


_branches: dict[str, _Branch] = {}
_branches_lock = threading.Lock()


def _branch(branch_id: str | None) -> _Branch:
    bid = branch_id or get_settings().lakebase_branch
    with _branches_lock:
        b = _branches.get(bid)
        if b is None:
            b = _Branch(bid)
            _branches[bid] = b
        return b


def _get_endpoint(endpoint: str) -> dict:
    res = workspace_client().api_client.do("GET", f"/api/2.0/postgres/{endpoint}")
    if not isinstance(res, dict):
        raise StoreUnavailable(f"unexpected Lakebase endpoint response for {endpoint}")
    return res


def _resolve_endpoint(branch_id: str) -> str:
    s = get_settings()
    if not s.lakebase_project:
        raise StoreUnavailable("EIT_LAKEBASE_PROJECT is not configured", code="not_configured")
    if branch_id == s.lakebase_branch:
        return s.endpoint_path(branch_id)
    # A child branch auto-provisions its own read-write endpoint; find it rather than assume its id.
    parent = f"projects/{s.lakebase_project}/branches/{branch_id}"
    try:
        res = workspace_client().api_client.do("GET", f"/api/2.0/postgres/{parent}/endpoints")
        for ep in (res or {}).get("endpoints", []) if isinstance(res, dict) else []:
            kind = (ep.get("status") or {}).get("endpoint_type") or (ep.get("spec") or {}).get("endpoint_type")
            if kind in (None, "ENDPOINT_TYPE_READ_WRITE"):
                return ep["name"]
    except Exception:  # noqa: BLE001 — fall back to the conventional id
        log.debug("endpoint discovery failed for %s", parent, exc_info=True)
    return s.endpoint_path(branch_id, "primary")


def _fallback_hostaddr(host: str) -> str | None:
    """macOS resolvers sometimes fail on Lakebase's long host names; resolve with dig and pin hostaddr.
    TLS still uses ``host`` for SNI. Never used on Databricks Apps."""
    if get_settings().on_databricks_apps:
        return None
    try:
        socket.getaddrinfo(host, 5432)
        return None
    except OSError:
        pass
    dig = shutil.which("dig")
    if not dig:
        return None
    try:
        out = subprocess.run([dig, "+short", host], capture_output=True, text=True, timeout=5).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out:
        if line.count(".") == 3 and all(p.isdigit() for p in line.split(".")):
            return line
    return None


def pg_user() -> str:
    for var in ("PGUSER", "DATABRICKS_CLIENT_ID", "EIT_LAKEBASE_USER"):
        if os.environ.get(var):
            return os.environ[var]
    return workspace_client().current_user.me().user_name or ""


_PLAIN_IDENT = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def search_path() -> str:
    """``<app_schema>,<serving_schema>,public`` (names are validated: lowercase identifiers only)."""
    s = get_settings()
    parts = [s.app_schema, s.serving_schema, "public"]
    bad = [p for p in parts if not _PLAIN_IDENT.match(p)]
    if bad:
        raise StoreUnavailable(f"invalid Postgres schema name(s) {bad} — use lowercase identifiers", code="not_configured")
    return ",".join(parts)


# ---------------------------------------------------------------------------------------------- public API

def pool(branch_id: str = "production") -> ConnectionPool:
    """The (cached) connection pool of a branch. Raises StoreUnavailable when it cannot be built."""
    try:
        return _branch(branch_id).pool()
    except AppError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise StoreUnavailable(f"Lakebase branch {branch_id} unavailable: {type(exc).__name__}: {str(exc)[:200]}") from exc


@contextmanager
def connection(branch_id: str = "production", timeout: float | None = None) -> Iterator[psycopg.Connection]:
    """A pooled connection (autocommit; use ``with conn.transaction():`` for writes).

    Raises StoreUnavailable when no connection can be obtained — immediately while the live branch's circuit
    breaker is open (2 failed acquisitions → 30 s), so a dead store never stalls every request for the pool
    timeout. Errors raised by the caller's statements propagate unchanged (classify them with
    ``errors.classify_store_error``)."""
    live = branch_id == get_settings().lakebase_branch
    breaker = BREAKERS["lakebase"]
    if live and breaker.is_open():
        err = StoreUnavailable(f"Lakebase branch {branch_id} unavailable (circuit open after repeated failures: "
                               f"{breaker.last_error or 'unavailable'})", code="circuit_open")
        err.breaker_counted = True  # type: ignore[attr-defined]
        raise err
    try:
        p = pool(branch_id)
        conn = p.getconn(timeout=timeout or _POOL_TIMEOUT_S)
    except Exception as exc:  # noqa: BLE001
        err = exc if isinstance(exc, AppError) else StoreUnavailable(
            f"Lakebase branch {branch_id} unavailable: {type(exc).__name__}: {str(exc)[:200]}")
        if live and not (isinstance(exc, AppError) and exc.code == "not_configured"):
            breaker.fail(err.detail if isinstance(err, AppError) else str(err))
            err.breaker_counted = True  # type: ignore[attr-defined]
        if err is exc:
            raise
        raise err from exc
    if live:
        breaker.ok()
    try:
        yield conn
    finally:
        try:
            p.putconn(conn)
        except Exception:  # noqa: BLE001 — returning to a closed pool closes the connection
            log.debug("putconn failed", exc_info=True)


def close_branch(branch_id: str) -> None:
    """Drop the pool (and cached endpoint/credential) of a branch — call when a branch is deleted."""
    with _branches_lock:
        b = _branches.pop(branch_id, None)
    if b is not None:
        b.close()


def endpoint_host(branch_id: str) -> str:
    return _branch(branch_id).host


def endpoint_name(branch_id: str) -> str:
    return _branch(branch_id).endpoint


def close_all() -> None:
    with _branches_lock:
        items = list(_branches.values())
        _branches.clear()
    for b in items:
        b.close()


def fetch_all(conn: psycopg.Connection, query: Any, params: Any = None) -> list[dict]:
    """Run a statement and return dict rows (empty list for statements without a result)."""
    with conn.cursor() as cur:
        cur.execute(query, params)
        if cur.description is None:
            return []
        cols = [d.name for d in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def ping(branch_id: str = "production") -> float:
    """Round-trip ``SELECT 1``; returns latency in ms (raises StoreUnavailable)."""
    t0 = time.perf_counter()
    with connection(branch_id) as conn:
        conn.execute("SELECT 1")
    return (time.perf_counter() - t0) * 1000.0
