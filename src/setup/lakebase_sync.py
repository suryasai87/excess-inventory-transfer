"""Serve the gold tables marked ``serve: true`` from Lakebase: SNAPSHOT synced tables + row-count parity.

    python3 src/setup/lakebase_sync.py --profile DEFAULT --catalog main --warehouse-id <id> \
        [--schema excess_inventory --serving-schema excess_inventory_serving --project excess-inventory-transfer] \
        [--mode install|refresh|status]

For every ``serve: true`` table of model/lakehouse.yml:
  UC entry   <catalog>.<serving_schema>.<table>  (read-only, managed by the sync pipeline)
  Postgres   <serving_schema>.<table>  in database databricks_postgres on projects/<project>/branches/production
  pk         the contract's ``pk``; scheduling SNAPSHOT; create_database_objects_if_missing

install / refresh  create missing synced tables; for existing ones trigger their sync pipeline (full refresh) and
                   wait for a NEW completed sync: ``last_sync.sync_end_time`` advanced past the pre-refresh baseline
                   AND "ONLINE" in the state AND no "FAIL". (The idle state SYNCED_TABLE_ONLINE_NO_PENDING_UPDATE
                   contains "PENDING", so "PENDING" is never a gate.)
status             no changes: report state + parity only

Parity: Postgres row count == UC gold row count per table (psycopg as the caller with an OAuth credential from
``/api/2.0/postgres/credentials``). Raises on any failure.
"""
from __future__ import annotations

import datetime as dt
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

try:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
except NameError:  # pragma: no cover
    pass
for _i, _a in enumerate(sys.argv):
    if _a == "--root" and _i + 1 < len(sys.argv):
        sys.path.insert(0, str(Path(sys.argv[_i + 1]) / "src" / "setup"))
import common as c  # noqa: E402

PG_DATABASE = "databricks_postgres"
BRANCH_ID = "production"
POLL_S = 15
SYNC_TIMEOUT_S = 40 * 60


# ----------------------------------------------------------------------------------------------- pure logic (tested)

def synced_table_id(catalog: str, serving_schema: str, table: str) -> str:
    return f"{catalog}.{serving_schema}.{table}"


def synced_spec(catalog: str, schema: str, project: str, table: str, pk: list[str]) -> dict[str, Any]:
    return {"spec": {
        "source_table_full_name": f"{catalog}.{schema}.{table}",
        "primary_key_columns": list(pk),
        "scheduling_policy": "SNAPSHOT",
        "branch": f"projects/{project}/branches/{BRANCH_ID}",
        "postgres_database": PG_DATABASE,
        "create_database_objects_if_missing": True,
    }}


def parse_ts(value: str | None) -> dt.datetime | None:
    """RFC 3339 timestamps from the API (``Z`` suffix, up to nanosecond fractions)."""
    if not value:
        return None
    s = str(value).strip().replace("Z", "+00:00")
    m = re.match(r"^(.*T\d{2}:\d{2}:\d{2})(\.\d+)?(.*)$", s)
    if m:
        s = m.group(1) + (m.group(2) or "")[:7] + (m.group(3) or "")
    try:
        t = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def sync_end(status: dict[str, Any] | None) -> str | None:
    return (((status or {}).get("last_sync") or {}).get("sync_end_time")) or None


def detailed_state(status: dict[str, Any] | None) -> str:
    return str((status or {}).get("detailed_state") or "")


def assess(status: dict[str, Any] | None, baseline: str | None) -> tuple[str, str]:
    """('fresh' | 'waiting' | 'failed', reason) for one poll of a synced table's ``status``."""
    state = detailed_state(status)
    end = sync_end(status)
    if "FAIL" in state.upper():
        return "failed", f"state {state}"
    end_t, base_t = parse_ts(end), parse_ts(baseline)
    advanced = end_t is not None and (base_t is None or end_t > base_t)
    if not advanced:
        why = "no completed sync yet" if end_t is None else f"sync_end {end} not after baseline {baseline}"
        return "waiting", f"{state or 'NO_STATE'}: {why}"
    if "ONLINE" not in state.upper():
        return "waiting", f"sync_end advanced but state {state or 'NO_STATE'} is not ONLINE"
    return "fresh", f"{state} synced {end}"


def poll_until_fresh(get_status, baseline: str | None, timeout_s: float = SYNC_TIMEOUT_S, poll_s: float = POLL_S,
                     sleep=time.sleep, clock=time.monotonic) -> tuple[str, str, dict[str, Any]]:
    t0 = clock()
    while True:
        last = get_status() or {}
        verdict, reason = assess(last, baseline)
        if verdict in ("fresh", "failed"):
            return verdict, reason, last
        if clock() - t0 > timeout_s:
            return "timeout", reason, last
        sleep(poll_s)


# ----------------------------------------------------------------------------------------------- workspace calls

def get_synced(w, sid: str) -> dict[str, Any] | None:
    try:
        return c.retry(lambda: c.api(w, "GET", f"/api/2.0/postgres/synced_tables/{sid}"), what=f"get {sid}",
                       retry_if=lambda e: c.is_transient(e) and not c.is_not_found(e))
    except Exception as exc:  # noqa: BLE001
        if c.is_not_found(exc):
            return None
        raise


def create_synced(w, sid: str, body: dict[str, Any]) -> dict[str, Any]:
    return c.retry(lambda: c.api(w, "POST", "/api/2.0/postgres/synced_tables", body=body,
                                 query={"synced_table_id": sid}), what=f"create {sid}")


def pipeline_idle(w, pipeline_id: str, timeout_s: float = 20 * 60) -> None:
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout_s:
        p = c.api(w, "GET", f"/api/2.0/pipelines/{pipeline_id}")
        latest = (p.get("latest_updates") or [{}])[0]
        if latest.get("state") in (None, "COMPLETED", "FAILED", "CANCELED") and p.get("state") != "RUNNING":
            return
        time.sleep(POLL_S)
    raise TimeoutError(f"pipeline {pipeline_id} still running after {timeout_s:.0f}s")


def trigger_full_refresh(w, pipeline_id: str) -> str:
    for attempt in range(4):
        try:
            r = c.api(w, "POST", f"/api/2.0/pipelines/{pipeline_id}/updates", body={"full_refresh": True, "cause": "USER_ACTION"})
            return r.get("update_id") or ""
        except Exception as exc:  # noqa: BLE001
            text = str(exc).lower()
            if "active update" in text or "already" in text or "in progress" in text:
                c.log("info", f"pipeline {pipeline_id} busy — waiting for it to finish before the full refresh")
                pipeline_idle(w, pipeline_id)
                continue
            if attempt < 3 and c.is_transient(exc):
                time.sleep(5 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"could not start a full refresh on pipeline {pipeline_id}")


def sync_one(w, args, table: str, pk: list[str], mode: str) -> dict[str, Any]:
    sid = synced_table_id(args.catalog, args.serving_schema, table)
    row: dict[str, Any] = {"table": table, "pk": ",".join(pk), "action": "", "verdict": "", "reason": "",
                           "sync_end": None, "state": ""}
    cur = get_synced(w, sid)
    if mode == "status":
        if cur is None:
            row.update(action="absent", verdict="failed", reason="synced table does not exist")
        else:
            st = cur.get("status") or {}
            verdict, reason = assess(st, None)
            row.update(action="none", verdict=verdict, reason=reason, sync_end=sync_end(st), state=detailed_state(st))
        return row
    if cur is None:
        create_synced(w, sid, synced_spec(args.catalog, args.schema, args.project, table, pk))
        row["action"] = "created"
        baseline = None
    else:
        st = cur.get("status") or {}
        spec = cur.get("spec") or {}
        if spec and list(spec.get("primary_key_columns") or pk) != list(pk):
            raise RuntimeError(f"{sid} exists with pk {spec.get('primary_key_columns')} but the contract says {pk}")
        baseline = sync_end(st)
        pid = st.get("pipeline_id")
        if not pid:
            row["action"] = f"provisioning ({detailed_state(st)})"
        else:
            trigger_full_refresh(w, pid)
            row["action"] = "full refresh"

    def status() -> dict[str, Any]:
        return (get_synced(w, sid) or {}).get("status") or {}

    verdict, reason, st = poll_until_fresh(status, baseline)
    row.update(verdict=verdict, reason=reason, sync_end=sync_end(st), state=detailed_state(st))
    return row


# ----------------------------------------------------------------------------------------------- Postgres

def endpoint_for(w, project: str) -> dict[str, Any]:
    eps = c.api(w, "GET", f"/api/2.0/postgres/projects/{project}/branches/{BRANCH_ID}/endpoints").get("endpoints") or []
    rw = [e for e in eps if ((e.get("status") or {}).get("endpoint_type") or (e.get("spec") or {}).get("endpoint_type")
                             or "").endswith("READ_WRITE")] or eps
    if not rw:
        raise RuntimeError(f"projects/{project}/branches/{BRANCH_ID} has no endpoint")
    return rw[0]


def resolve_hostaddr(host: str) -> str | None:
    """macOS getaddrinfo can fail on the long Lakebase hostnames — fall back to ``dig`` for a hostaddr."""
    try:
        socket.getaddrinfo(host, 5432)
        return None
    except socket.gaierror:
        pass
    dig = shutil.which("dig")
    if not dig:
        return None
    out = subprocess.run([dig, "+short", host], capture_output=True, text=True, timeout=15).stdout.split()
    ips = [x for x in out if re.fullmatch(r"\d+\.\d+\.\d+\.\d+", x)]
    return ips[-1] if ips else None


def pg_connect(w, project: str, attempts: int = 6):
    """psycopg connection as the caller (OAuth token), with retry/backoff for laptop VPN / IP-ACL flaps."""
    import psycopg

    ep = endpoint_for(w, project)
    host = ((ep.get("status") or {}).get("hosts") or {}).get("host")
    if not host:
        raise RuntimeError(f"endpoint {ep.get('name')} has no host yet")
    user = w.current_user.me().user_name

    def connect():
        token = c.api(w, "POST", "/api/2.0/postgres/credentials", body={"endpoint": ep["name"]})["token"]
        kw: dict[str, Any] = dict(host=host, dbname=PG_DATABASE, user=user, password=token, sslmode="require",
                                  connect_timeout=20, autocommit=True)
        addr = resolve_hostaddr(host)
        if addr:
            kw["hostaddr"] = addr
        return psycopg.connect(**kw)

    def transient(exc: BaseException) -> bool:
        text = str(exc).lower()
        return c.is_transient(exc) or any(s in text for s in ("could not connect", "connection", "ssl", "name resolution", "nodename"))

    return c.retry(connect, attempts=attempts, base_s=5, what=f"connect to Lakebase {host}", retry_if=transient)


def pg_counts(conn, schema: str, tables: list[str]) -> dict[str, int | None]:
    from psycopg import sql

    out: dict[str, int | None] = {}
    with conn.cursor() as cur:
        for t in tables:
            try:
                cur.execute(sql.SQL("SELECT count(*) FROM {}.{}").format(sql.Identifier(schema), sql.Identifier(t)))
                out[t] = int(cur.fetchone()[0])
            except Exception as exc:  # noqa: BLE001 - reported per table
                c.log("warn", f"count {schema}.{t} in Postgres failed: {str(exc)[:160]}")
                out[t] = None
    return out


# ----------------------------------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> None:
    ap = c.build_parser(__doc__.splitlines()[0], modes=["install", "refresh", "status"], default_mode="install")
    ap.add_argument("--workers", type=int, default=5, help="synced tables processed concurrently")
    args = c.parse_args(ap, argv)
    w = c.workspace_client(args.profile)
    wh = c.Warehouse(w, args.warehouse_id)
    tables = c.serve_tables(c.lakehouse_contract(args.root))
    c.log("info", f"{len(tables)} serve:true gold tables → Lakebase projects/{args.project}/branches/{BRANCH_ID} "
                  f"schema {args.serving_schema}")
    try:
        c.api(w, "GET", f"/api/2.0/postgres/projects/{args.project}")
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"Lakebase project {args.project} is not reachable: {exc}") from exc

    if args.mode != "status":
        wh.execute(f"CREATE SCHEMA IF NOT EXISTS `{args.catalog}`.`{args.serving_schema}` COMMENT "
                   f"{c.sql_str(f'Lakebase synced-table entries for {args.app_name} (Postgres schema {args.serving_schema})')}")
        missing = []
        for t, _ in tables:
            try:
                wh.execute(f"SELECT 1 FROM {c.fq(args.catalog, args.schema, t)} LIMIT 1")
            except c.SqlError as exc:
                missing.append(f"{t}: {exc}")
        if missing:
            raise RuntimeError("gold source tables are not readable:\n  " + "\n  ".join(missing))

    t0 = time.monotonic()
    results = c.parallel(lambda tp: sync_one(w, args, tp[0], tp[1], args.mode), tables, workers=args.workers)
    rows, failures = [], []
    for (t, pk), res in zip(tables, results):
        if isinstance(res, Exception):
            res = {"table": t, "pk": ",".join(pk), "action": "error", "verdict": "failed", "reason": str(res)[:300],
                   "sync_end": None, "state": ""}
        rows.append(res)
        if res["verdict"] != "fresh":
            failures.append(f"{t}: {res['verdict']} — {res['reason']}")
    sync_s = time.monotonic() - t0

    uc: dict[str, int | None] = {}
    for t, _ in tables:
        try:
            uc[t] = int(wh.execute(f"SELECT COUNT(*) FROM {c.fq(args.catalog, args.schema, t)}").scalar())
        except c.SqlError as exc:
            uc[t] = None
            failures.append(f"{t}: UC count failed: {exc}")
    pg: dict[str, int | None] = {}
    try:
        conn = pg_connect(w, args.project)
        with conn:
            pg = pg_counts(conn, args.serving_schema, [t for t, _ in tables])
    except Exception as exc:  # noqa: BLE001
        failures.append(f"Postgres parity check could not connect: {type(exc).__name__}: {str(exc)[:300]}")

    table_rows = []
    for r in rows:
        t = r["table"]
        u, p = uc.get(t), pg.get(t)
        parity = "OK" if (u is not None and p is not None and u == p) else ("n/a" if p is None else "MISMATCH")
        if parity == "MISMATCH":
            failures.append(f"{t}: Postgres rows {p} != UC gold rows {u}")
        elif p is None and pg:
            failures.append(f"{t}: Postgres count unavailable")
        table_rows.append([t, r["pk"], r["action"], r["state"].replace("SYNCED_TABLE_", ""), r["sync_end"] or "", u, p, parity])
    c.print_table(["table", "pk", "action", "state", "last sync end", "UC rows", "PG rows", "parity"], table_rows,
                  title=f"Lakebase serving ({args.serving_schema}) — {len(tables)} SNAPSHOT synced tables, sync phase {sync_s:.0f}s")
    if failures:
        raise RuntimeError(f"{len(failures)} serving check(s) failed:\n  " + "\n  ".join(failures))
    c.log("ok", f"{len(tables)} synced tables ONLINE and fresh; Postgres row counts equal UC gold")


if __name__ == "__main__":
    main()
