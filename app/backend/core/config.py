"""Runtime settings — every value comes from the environment the bundle injects (``resources/app.yml``).

Nothing workspace-specific is hard-coded: another workspace gets its own catalog, project, warehouse and
admins from its own deployment. Locally ``scripts/run_local.sh`` sets the same ``EIT_*`` variables.

| env                         | meaning                                                                    |
|-----------------------------|----------------------------------------------------------------------------|
| EIT_APP_NAME                | app name (titles, Where-it-runs links)                                     |
| EIT_CATALOG / EIT_SCHEMA    | UC catalog + schema of the bronze/silver/gold tables                       |
| EIT_SERVING_SCHEMA          | Lakebase Postgres schema holding the synced gold tables                    |
| EIT_WAREHOUSE_ID            | SQL warehouse (warehouse read tier)                                        |
| EIT_LAKEBASE_PROJECT        | Lakebase autoscale project (branch ``production`` = live store)             |
| EIT_LAKEBASE_BRANCH         | live branch id (default ``production``)                                    |
| EIT_LAKEBASE_ENDPOINT       | endpoint id on the live branch (default ``primary``)                       |
| EIT_LAKEBASE_DATABASE       | Postgres database name (default ``databricks_postgres``)                   |
| EIT_APP_SCHEMA              | app-owned workflow schema (default ``eit``; LOCAL DEV uses ``eit_dev``)      |
| EIT_PLATFORM_ADMINS         | ``<deployer>,<optional extra bootstrap admins>`` — the first is the deployer |
| EIT_ALLOW_MUTATIONS         | ``false`` = kiosk mode, every write answers 503                            |
| EIT_DEMO_PERSONAS           | ``true`` (default) honours ``X-EIT-Act-As`` for active directory people      |
| EIT_LLM_ENDPOINT            | serving endpoint of the approver context brief                             |
| EIT_AI_ENABLED              | ``false`` = the brief is always the deterministic rules brief               |
| EIT_SETUP_JOB_ID            | id of the setup job (Where it runs)                                        |
| EIT_FORCE_TIER              | ``lakebase`` / ``warehouse`` / ``synthetic`` — pin the gold read tier (dev/tests) |
| EIT_PROFILE                 | CLI profile for local runs (ignored on Apps, where the SP is injected)     |
| EIT_LOCAL_USER              | identity used locally when no ``X-Forwarded-Email`` header is present      |
| EIT_PORT                    | local port (Apps injects DATABRICKS_APP_PORT, which always wins)           |
| EIT_CACHE_TTL_S             | gold read cache TTL (default 60 s)                                         |
| EIT_SNAPSHOT_DIR            | snapshot tier directory (default app/backend/data/snapshot)               |
| EIT_SKIP_MIGRATIONS / EIT_SKIP_SEED / EIT_WARMUP | test/dev switches                                     |
"""
from __future__ import annotations

import functools
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from backend import __version__

if TYPE_CHECKING:  # pragma: no cover
    from databricks.sdk import WorkspaceClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
MODEL_DIR = BACKEND_DIR / "model"
DEFAULT_SNAPSHOT_DIR = BACKEND_DIR / "data" / "snapshot"
TIER_NAMES = ("lakebase", "warehouse", "synthetic")


def _env(name: str, default: str = "") -> str:
    value = os.environ.get(name)
    if value is None:
        return default
    value = value.strip()
    # Databricks Apps rejects empty env values, so bundles pass the sentinel "none" for "unset".
    return default if value.lower() in ("", "none", "null") else value


def _flag(name: str, default: bool) -> bool:
    raw = _env(name, "true" if default else "false").lower()
    return raw in ("1", "true", "yes", "on")


def _emails(raw: str) -> tuple[str, ...]:
    seen: list[str] = []
    for part in raw.replace(";", ",").split(","):
        email = part.strip().strip('"').strip("'").lower()
        if email and "@" in email and email not in seen:
            seen.append(email)
    return tuple(seen)


@dataclass(frozen=True, kw_only=True)
class Settings:
    app_name: str
    catalog: str
    schema: str
    serving_schema: str
    warehouse_id: str
    lakebase_project: str
    lakebase_database: str = "databricks_postgres"
    app_schema: str = "eit"
    platform_admins: tuple[str, ...]          # deployer first, then optional bootstrap admins
    kiosk: bool                               # EIT_ALLOW_MUTATIONS=false → every write answers 503
    demo_personas: bool = True
    llm_endpoint: str = "databricks-claude-sonnet-5"
    ai_enabled: bool = True
    setup_job_id: str | None = None
    version: str = __version__
    lakebase_branch: str = "production"
    lakebase_endpoint: str = "primary"
    profile: str | None = None
    local_user: str | None = None
    force_tier: str | None = None
    snapshot_dir: Path = field(default=DEFAULT_SNAPSHOT_DIR)
    cache_ttl_s: float = 60.0
    on_databricks_apps: bool = False

    @property
    def deployer(self) -> str | None:
        return self.platform_admins[0] if self.platform_admins else None

    @property
    def uc_schema(self) -> str:
        """Backticked ``catalog.schema`` for warehouse SQL."""
        return f"`{self.catalog}`.`{self.schema}`"

    def uc_table(self, table: str) -> str:
        return f"`{self.catalog}`.`{self.schema}`.`{table}`"

    def endpoint_path(self, branch_id: str | None = None, endpoint_id: str | None = None) -> str:
        branch = branch_id or self.lakebase_branch
        ep = endpoint_id or self.lakebase_endpoint
        return f"projects/{self.lakebase_project}/branches/{branch}/endpoints/{ep}"


def _load() -> Settings:
    schema = _env("EIT_SCHEMA", "excess_inventory")
    app_name = _env("EIT_APP_NAME", "excess-inventory-transfer")
    force = _env("EIT_FORCE_TIER").lower() or None
    if force is not None and force not in TIER_NAMES:
        force = None
    return Settings(
        app_name=app_name,
        catalog=_env("EIT_CATALOG"),
        schema=schema,
        serving_schema=_env("EIT_SERVING_SCHEMA", f"{schema}_serving"),
        warehouse_id=_env("EIT_WAREHOUSE_ID") or _env("DATABRICKS_WAREHOUSE_ID"),
        lakebase_project=_env("EIT_LAKEBASE_PROJECT", app_name),
        lakebase_database=_env("EIT_LAKEBASE_DATABASE") or _env("PGDATABASE", "databricks_postgres"),
        app_schema=_env("EIT_APP_SCHEMA", "eit"),
        platform_admins=_emails(_env("EIT_PLATFORM_ADMINS")),
        kiosk=not _flag("EIT_ALLOW_MUTATIONS", True),
        demo_personas=_flag("EIT_DEMO_PERSONAS", True),
        llm_endpoint=_env("EIT_LLM_ENDPOINT", "databricks-claude-sonnet-5"),
        ai_enabled=_flag("EIT_AI_ENABLED", True),
        setup_job_id=_env("EIT_SETUP_JOB_ID") or None,
        lakebase_branch=_env("EIT_LAKEBASE_BRANCH", "production"),
        lakebase_endpoint=_env("EIT_LAKEBASE_ENDPOINT", "primary"),
        profile=_env("EIT_PROFILE") or None,
        local_user=(_env("EIT_LOCAL_USER").lower() or None),
        force_tier=force,
        snapshot_dir=Path(_env("EIT_SNAPSHOT_DIR", str(DEFAULT_SNAPSHOT_DIR))),
        cache_ttl_s=float(_env("EIT_CACHE_TTL_S", "60") or 60),
        on_databricks_apps=bool(os.environ.get("DATABRICKS_APP_NAME") or os.environ.get("DATABRICKS_APP_PORT")),
    )


@functools.lru_cache(maxsize=1)
def get_settings() -> Settings:
    return _load()


def reset_settings() -> None:
    """Re-read the environment (tests, and after a local env change). Also drops the workspace client."""
    global _client
    get_settings.cache_clear()
    with _client_lock:
        _client = None


_client: "WorkspaceClient | None" = None
_client_lock = threading.Lock()


def workspace_client() -> "WorkspaceClient":
    """One WorkspaceClient per process.

    On Databricks Apps the runtime injects the app service principal (``DATABRICKS_CLIENT_ID`` /
    ``DATABRICKS_CLIENT_SECRET``) and the SDK default chain picks it up — a profile must NOT be used there
    (there is no ~/.databrickscfg). Locally ``EIT_PROFILE`` selects the CLI profile.
    """
    global _client
    with _client_lock:
        if _client is None:
            from databricks.sdk import WorkspaceClient

            profile = get_settings().profile
            if profile and not os.environ.get("DATABRICKS_CLIENT_ID"):
                _client = WorkspaceClient(profile=profile)
            else:
                _client = WorkspaceClient()
        return _client


def workspace_host() -> str:
    """``https://<workspace>`` (no trailing slash), or "" when it cannot be resolved."""
    host = os.environ.get("DATABRICKS_HOST", "")
    if not host:
        try:
            host = workspace_client().config.host or ""
        except Exception:  # noqa: BLE001 — link builders must never fail
            host = ""
    host = host.rstrip("/")
    if host and not host.startswith("http"):
        host = f"https://{host}"
    return host
