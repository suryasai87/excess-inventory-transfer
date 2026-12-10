"""Backend test fixtures (offline).

* Nothing touches the network: the workspace client is a fake, the SQL warehouse raises like an outage, and the
  Lakebase pool either raises (store down) or points at a throwaway **real PostgreSQL 15** cluster (``initdb`` into a
  temp dir, random port, unix socket in the temp dir) so migrations, the seed, ``FOR UPDATE``, the partial UNIQUE
  indexes, CHECKs and the append-only triggers run with real Postgres semantics. Tests needing it skip cleanly when
  no PostgreSQL binaries are found (``EIT_TEST_PG_BIN`` or /opt/homebrew/opt/postgresql@15/bin).

    scripts/test_backend.sh
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "app"))

DOMAIN = "halcyon-medtech.example"
DEPLOYER, BOOT, OUTSIDER = "deployer@example.com", "bootstrap@example.com", "outsider@example.com"
BASE_ENV = {
    "EIT_APP_NAME": "eit-test", "EIT_CATALOG": "test_catalog", "EIT_SCHEMA": "excess_inventory",
    "EIT_SERVING_SCHEMA": "excess_inventory_serving", "EIT_WAREHOUSE_ID": "wh-test", "EIT_LAKEBASE_PROJECT": "eit-test",
    "EIT_APP_SCHEMA": "eit_test", "EIT_PLATFORM_ADMINS": f"{DEPLOYER},{BOOT}", "EIT_LOCAL_USER": DEPLOYER,
    "EIT_SETUP_JOB_ID": "111", "EIT_SKIP_MIGRATIONS": "1", "EIT_SKIP_SEED": "1", "EIT_CACHE_TTL_S": "0",
    "EIT_AI_ENABLED": "false", "EIT_ALLOW_MUTATIONS": "true", "EIT_DEMO_PERSONAS": "true",
    "DATABRICKS_HOST": "https://example.cloud.databricks.com",
}


def p(handle: str) -> str:
    """Seed person email from a handle: ``p("sofia.marchetti")``."""
    return f"{handle}@{DOMAIN}"


def as_user(email: str, act_as: str | None = None) -> dict[str, str]:
    h = {"X-Forwarded-Email": email}
    if act_as:
        h["X-EIT-Act-As"] = act_as
    return h


def persona(handle: str, real: str = DEPLOYER) -> dict[str, str]:
    return as_user(real, p(handle))


# ---------------------------------------------------------------------------------------------- fakes

class FakeApiClient:
    """Records REST calls. Serving-endpoint invocations answer ``llm_reply`` (or raise); everything else raises."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any]] = []
        self.llm_reply: Any = None

    def do(self, method: str, path: str = "", body: Any = None, query: Any = None, headers: Any = None, **_: Any):
        self.calls.append((method, path, body if body is not None else query))
        if path.startswith("/serving-endpoints/") and self.llm_reply is not None:
            if isinstance(self.llm_reply, Exception):
                raise self.llm_reply
            return self.llm_reply
        raise ConnectionError(f"offline test: {method} {path}")


class FakeUsers:
    def __init__(self, known: list[str]) -> None:
        self.known = known

    def list(self, filter: str = "", attributes: str = "", count: int = 20):  # noqa: A002 — SDK signature
        import re

        m = re.search(r'"([^"]*)"', filter)
        term = (m.group(1) if m else "").lower()
        exact = " eq " in filter
        for email in self.known:
            if (email == term) if exact else (term in email):
                yield SimpleNamespace(user_name=email, display_name=email.split("@")[0].replace(".", " ").title())


class FakeWorkspace:
    def __init__(self) -> None:
        self.api_client = FakeApiClient()
        self.users = FakeUsers([DEPLOYER, "planner.one@example.com"])
        self.config = SimpleNamespace(host="https://example.cloud.databricks.com")
        self.current_user = SimpleNamespace(me=lambda: SimpleNamespace(user_name=DEPLOYER))


_FAKE: FakeWorkspace | None = None


def _reset_state() -> None:
    from backend.core import config, identity, migrations, reader, roles
    from backend.domain import presence, repo, seed
    from backend.governance import access

    config.reset_settings()
    reader.reset()
    reader.force_tier(None)
    roles.invalidate()
    identity.invalidate_directory()
    presence.clear()
    repo.reset_synthetic()
    repo._seeded.update(schema=None, ok=False, at=0.0)
    migrations._state.update(status="pending", applied=[], skipped=[], error=None, attempts=0)
    migrations._last_attempt = 0.0
    seed._set_state(status="pending", counts={}, error=None)
    access._search_cache.clear()


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch):
    for k in list(os.environ):
        if k.startswith("EIT_") or k in ("DATABRICKS_APP_PORT", "DATABRICKS_APP_NAME", "DATABRICKS_CLIENT_ID",
                                         "DATABRICKS_CLIENT_SECRET", "PGUSER", "PGHOST", "DATABRICKS_CONFIG_PROFILE"):
            monkeypatch.delenv(k, raising=False)
    for k, v in BASE_ENV.items():
        monkeypatch.setenv(k, v)
    _reset_state()
    global _FAKE
    _FAKE = _offline(monkeypatch)
    yield
    _reset_state()


def _offline(monkeypatch: pytest.MonkeyPatch) -> FakeWorkspace:
    """No network: Lakebase pool + warehouse raise like an outage; the workspace client is a fake."""
    from backend.core import config, lakebase, warehouse
    from backend.core.errors import StoreUnavailable
    from backend.domain import brief
    from backend.governance import access

    fake = FakeWorkspace()
    for mod in (config, lakebase, access, brief):
        monkeypatch.setattr(mod, "workspace_client", lambda: fake)

    def no_pool(branch_id: str = "production"):
        raise StoreUnavailable(f"Lakebase branch {branch_id} unavailable: OperationalError: connection refused (test)")

    monkeypatch.setattr(lakebase, "pool", no_pool)

    def no_wh(sql: str, params: dict | None = None, timeout_s: int = 50):
        raise warehouse.WarehouseError("warehouse unreachable (test)", kind="failed")

    monkeypatch.setattr(warehouse, "query", no_wh)
    return fake


@pytest.fixture
def workspace() -> FakeWorkspace:
    assert _FAKE is not None
    return _FAKE


# ---------------------------------------------------------------------------------------------- local PostgreSQL

def _pg_bin() -> Path | None:
    for cand in (os.environ.get("EIT_TEST_PG_BIN"), "/opt/homebrew/opt/postgresql@15/bin",
                 shutil.which("initdb") and str(Path(shutil.which("initdb")).parent),  # type: ignore[arg-type]
                 "/usr/lib/postgresql/15/bin"):
        if cand and (Path(cand) / "initdb").exists() and (Path(cand) / "postgres").exists():
            return Path(cand)
    return None


PG_BIN = _pg_bin()
needs_pg = pytest.mark.skipif(PG_BIN is None, reason="no local PostgreSQL binaries (set EIT_TEST_PG_BIN)")


@pytest.fixture(scope="session")
def pg_server():
    if PG_BIN is None:
        pytest.skip("no local PostgreSQL binaries")
    base = Path(tempfile.mkdtemp(prefix="eit-pg-"))
    data, sock = base / "data", base / "sock"
    sock.mkdir()
    subprocess.run([str(PG_BIN / "initdb"), "-D", str(data), "-U", "postgres", "-A", "trust", "--no-sync", "-E", "UTF8"],
                   check=True, capture_output=True)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen([str(PG_BIN / "postgres"), "-D", str(data), "-k", str(sock), "-p", str(port),
                             "-c", "listen_addresses=", "-c", "fsync=off", "-c", "max_connections=80",
                             "-c", "TimeZone=UTC"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    import psycopg

    conninfo = f"host={sock} port={port} user=postgres dbname=postgres"
    for _ in range(150):
        try:
            psycopg.connect(conninfo, connect_timeout=1).close()
            break
        except psycopg.OperationalError:
            time.sleep(0.1)
    else:
        proc.terminate()
        pytest.skip("local PostgreSQL did not start")
    yield conninfo
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    shutil.rmtree(base, ignore_errors=True)


class Lakebase:
    """Handle on the per-test app schema of the local cluster."""

    def __init__(self, conninfo: str, schema: str, state: dict) -> None:
        self.conninfo = conninfo
        self.app_schema = schema
        self._state = state

    def outage(self, down: bool = True) -> None:
        from backend.core import roles
        from backend.core.breakers import BREAKERS
        from backend.core.identity import invalidate_directory

        self._state["down"] = down
        for b in BREAKERS.values():
            b.reset()
        roles.invalidate()
        invalidate_directory()

    def query(self, sql: str, params: Any = None) -> list[tuple]:
        import psycopg

        with psycopg.connect(self.conninfo, autocommit=True) as c:
            cur = c.execute(sql.replace("{s}", f'"{self.app_schema}"'), params)
            return cur.fetchall() if cur.description else []

    def one(self, sql: str, params: Any = None) -> Any:
        rows = self.query(sql, params)
        return rows[0][0] if rows else None


@pytest.fixture
def lakebase_pg(pg_server: str, monkeypatch: pytest.MonkeyPatch):
    """core.lakebase → the local cluster with a fresh app schema; the registered migrations are applied."""
    from psycopg_pool import ConnectionPool

    import backend.domain  # noqa: F401 — registers the app-schema migrations
    from backend.core import config, lakebase, migrations
    from backend.core.errors import StoreUnavailable

    schema = f"eit_t_{uuid.uuid4().hex[:8]}"
    monkeypatch.setenv("EIT_APP_SCHEMA", schema)
    config.reset_settings()
    pools: dict[str, ConnectionPool] = {}
    state = {"down": False}

    def local_pool(branch_id: str = "production"):
        if state["down"]:
            raise StoreUnavailable("Lakebase branch production unavailable: OperationalError (test outage)")
        pool = pools.get(branch_id)
        if pool is None:
            pool = ConnectionPool(pg_server, kwargs={"autocommit": True}, min_size=0, max_size=6, timeout=5, open=True,
                                  check=ConnectionPool.check_connection)
            pools[branch_id] = pool
        return pool

    monkeypatch.setattr(lakebase, "pool", local_pool)
    result = migrations.run_all()
    assert result["status"] == "ok", result
    handle = Lakebase(pg_server, schema, state)
    yield handle
    for pool in pools.values():
        pool.close()
    import psycopg

    with psycopg.connect(pg_server, autocommit=True) as c:
        c.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')


@pytest.fixture
def seeded(lakebase_pg: Lakebase) -> Lakebase:
    """The migrated schema with the demo seed applied (as on first start)."""
    from backend.domain import seed

    st = seed.seed_if_empty()
    assert st["status"] == "seeded", st
    return lakebase_pg


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    import app as app_module

    return TestClient(app_module.create_app())


# ---------------------------------------------------------------------------------------------- helpers

def detail(client, request_id: str, headers: dict | None = None) -> dict:
    r = client.get(f"/api/requests/{request_id}", headers=headers or as_user(DEPLOYER))
    assert r.status_code == 200, r.text
    return r.json()["data"]


def act(client, request_id: str, action: str, headers: dict, expect: int = 200, version: int | None = None,
        key: str | None = None, **body: Any):
    if version is None:
        version = detail(client, request_id, headers)["version"]
    h = dict(headers)
    if key:
        h["Idempotency-Key"] = key
    r = client.post(f"/api/requests/{request_id}/actions", json={"action": action, "expected_version": version, **body},
                    headers=h)
    assert r.status_code == expect, f"{action}: {r.status_code} {r.text}"
    return r.json()


def find_request(client, pred, headers: dict | None = None) -> dict:
    r = client.get("/api/requests?limit=500", headers=headers or as_user(DEPLOYER))
    for s in r.json()["data"]:
        if pred(s):
            return s
    raise AssertionError("no matching request in the seed")


def shift_clock(monkeypatch: pytest.MonkeyPatch, hours: float) -> None:
    """Move the domain clock forward (SLA tests)."""
    from backend.domain import clock

    base = clock.now
    monkeypatch.setattr(clock, "now", lambda: base() + dt.timedelta(hours=hours))
