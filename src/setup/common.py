"""Shared plumbing for the setup scripts (lakehouse build, Lakebase sync, app grants).

Every script runs in two places with the same code path:
  * a serverless ``spark_python_task`` in the bundle's setup job (default ``WorkspaceClient()`` auth), and
  * a laptop (``--profile DEFAULT``).
Nothing here uses Spark: SQL goes through the Statement Execution REST API on the warehouse, and every other
call is plain REST through ``WorkspaceClient.api_client`` (stable across SDK versions).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

DEFAULTS = {
    "schema": "excess_inventory",
    "serving_schema": "excess_inventory_serving",
    "project": "excess-inventory-transfer",
    "app_name": "excess-inventory-transfer",
}


# ----------------------------------------------------------------------------------------------- CLI

def default_root() -> Path:
    try:
        return Path(__file__).resolve().parents[2]
    except NameError:  # pragma: no cover - exec'd without a file
        return Path.cwd()


def bootstrap_path() -> None:
    """Make ``src/setup`` and ``src/synth`` importable locally and inside a spark_python_task (``--root``)."""
    root = None
    for i, a in enumerate(sys.argv):
        if a == "--root" and i + 1 < len(sys.argv):
            root = sys.argv[i + 1]
        elif a.startswith("--root="):
            root = a.split("=", 1)[1]
    base = Path(root) if root else default_root()
    for p in (base / "src" / "setup", base / "src" / "synth"):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))


def build_parser(description: str, modes: Sequence[str], default_mode: str) -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=description)
    ap.add_argument("--catalog", default=None, help="Unity Catalog catalog")
    ap.add_argument("--schema", default=DEFAULTS["schema"])
    ap.add_argument("--serving-schema", default=DEFAULTS["serving_schema"])
    ap.add_argument("--warehouse-id", default=None)
    ap.add_argument("--project", default=DEFAULTS["project"], help="Lakebase project id")
    ap.add_argument("--app-name", default=DEFAULTS["app_name"])
    ap.add_argument("--root", default=None, help="bundle root (${workspace.file_path}); default = repo root")
    ap.add_argument("--mode", default=default_mode, choices=list(modes))
    ap.add_argument("--profile", default=None, help="CLI profile for local runs (unset inside jobs)")
    return ap


def parse_args(ap: argparse.ArgumentParser, argv: Sequence[str] | None = None,
               require: Iterable[str] = ("catalog", "warehouse_id")) -> argparse.Namespace:
    args, unknown = ap.parse_known_args(argv)
    if unknown:
        print(f"[info] ignoring unknown arguments: {' '.join(unknown)}", flush=True)
    missing = [f"--{k.replace('_', '-')}" for k in require if not getattr(args, k, None)]
    if missing:
        ap.error(f"missing required arguments: {', '.join(missing)}")
    args.root = Path(args.root) if args.root else default_root()
    return args


# ----------------------------------------------------------------------------------------------- contract

def load_yaml(path: Path) -> Any:
    import yaml

    with open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def lakehouse_contract(root: Path) -> dict[str, Any]:
    return load_yaml(Path(root) / "model" / "lakehouse.yml")


def contract_tables(contract: dict[str, Any]) -> list[tuple[str, str, dict[str, Any]]]:
    """[(layer, table, spec)] in bronze → silver → gold order."""
    out = []
    for layer in ("bronze", "silver", "gold"):
        for name, spec in (contract.get(layer) or {}).items():
            out.append((layer, name, spec))
    return out


def serve_tables(contract: dict[str, Any]) -> list[tuple[str, list[str]]]:
    """[(table, pk)] for every gold table with serve: true."""
    out = []
    for name, spec in (contract.get("gold") or {}).items():
        if spec.get("serve"):
            pk = list(spec.get("pk") or [])
            cols = {c[0] for c in spec.get("columns") or []}
            if not pk or any(k not in cols for k in pk):
                raise ValueError(f"{name}: serve: true needs a pk made of its own columns")
            out.append((name, pk))
    return out


def fq(catalog: str, schema: str, name: str) -> str:
    return f"`{catalog}`.`{schema}`.`{name}`"


# ----------------------------------------------------------------------------------------------- workspace

def workspace_client(profile: str | None = None):
    from databricks.sdk import WorkspaceClient

    return WorkspaceClient(profile=profile) if profile else WorkspaceClient()


def is_not_found(exc: BaseException) -> bool:
    text = str(exc)
    return type(exc).__name__ in {"NotFound", "ResourceDoesNotExist"} or "does not exist" in text.lower() \
        or "RESOURCE_DOES_NOT_EXIST" in text or "NOT_FOUND" in text


def is_transient(exc: BaseException) -> bool:
    text = f"{type(exc).__name__} {exc}".lower()
    return any(s in text for s in ("timeout", "timed out", "temporarily", "429", "too many requests", "503",
                                   "502", "504", "connection reset", "connection aborted", "unavailable",
                                   "resource_exhausted", "deadline"))


def retry(fn: Callable[[], Any], attempts: int = 5, base_s: float = 2.0, what: str = "call",
          retry_if: Callable[[BaseException], bool] = is_transient) -> Any:
    for i in range(attempts):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - classified below
            if i == attempts - 1 or not retry_if(exc):
                raise
            wait = base_s * (2 ** i)
            print(f"[warn] {what} failed ({type(exc).__name__}: {str(exc)[:160]}); retry in {wait:.0f}s", flush=True)
            time.sleep(wait)
    raise RuntimeError("unreachable")


def api(w, method: str, path: str, body: dict | None = None, query: dict | None = None) -> dict:
    return w.api_client.do(method, path, query=query, body=body) or {}


# ----------------------------------------------------------------------------------------------- SQL

class SqlError(RuntimeError):
    def __init__(self, message: str, statement: str = "", state: str = ""):
        super().__init__(message)
        self.statement = statement
        self.state = state


class SqlResult:
    def __init__(self, columns: list[dict[str, Any]], rows: list[list[Any]]):
        self.columns = columns
        self.rows = rows

    def scalar(self) -> Any:
        return self.rows[0][0] if self.rows and self.rows[0] else None


def _convert(value: Any, type_name: str) -> Any:
    if value is None:
        return None
    t = (type_name or "").upper()
    try:
        if t in {"BYTE", "SHORT", "INT", "INTEGER", "LONG", "BIGINT", "TINYINT", "SMALLINT"}:
            return int(value)
        if t in {"FLOAT", "DOUBLE", "DECIMAL"}:
            return float(value)
        if t == "BOOLEAN":
            return str(value).lower() == "true"
    except (TypeError, ValueError):
        return value
    return value


class Warehouse:
    """Statement Execution API: wait_timeout 50 s (the API maximum), then poll; INLINE JSON_ARRAY + chunks."""

    TERMINAL = {"SUCCEEDED", "FAILED", "CANCELED", "CLOSED"}

    def __init__(self, w, warehouse_id: str, poll_s: float = 2.0, timeout_s: float = 900.0):
        self.w = w
        self.warehouse_id = warehouse_id
        self.poll_s = poll_s
        self.timeout_s = timeout_s

    def execute(self, statement: str, *, timeout_s: float | None = None) -> SqlResult:
        body = {"statement": statement, "warehouse_id": self.warehouse_id, "wait_timeout": "50s",
                "on_wait_timeout": "CONTINUE", "format": "JSON_ARRAY", "disposition": "INLINE"}
        resp = retry(lambda: api(self.w, "POST", "/api/2.0/sql/statements", body=body), what="submit SQL")
        sid = resp.get("statement_id")
        deadline = time.monotonic() + (timeout_s or self.timeout_s)
        while (resp.get("status") or {}).get("state") not in self.TERMINAL:
            if time.monotonic() > deadline:
                try:
                    api(self.w, "POST", f"/api/2.0/sql/statements/{sid}/cancel")
                finally:
                    raise SqlError(f"statement timed out after {timeout_s or self.timeout_s:.0f}s", statement, "TIMEOUT")
            time.sleep(self.poll_s)
            resp = retry(lambda: api(self.w, "GET", f"/api/2.0/sql/statements/{sid}"), what="poll SQL")
        status = resp.get("status") or {}
        state = status.get("state")
        if state != "SUCCEEDED":
            err = status.get("error") or {}
            raise SqlError(f"{state}: {err.get('error_code', '')} {err.get('message', '')}".strip(), statement, state)
        manifest = resp.get("manifest") or {}
        columns = [{"name": c.get("name"), "type_name": c.get("type_name")}
                   for c in ((manifest.get("schema") or {}).get("columns") or [])]
        raw: list[list[Any]] = list(((resp.get("result") or {}).get("data_array")) or [])
        next_idx = (resp.get("result") or {}).get("next_chunk_index")
        while next_idx is not None:
            chunk = retry(lambda: api(self.w, "GET", f"/api/2.0/sql/statements/{sid}/result/chunks/{next_idx}"),
                          what="fetch SQL chunk")
            raw.extend(chunk.get("data_array") or [])
            next_idx = chunk.get("next_chunk_index")
        types = [c["type_name"] for c in columns]
        return SqlResult(columns, [[_convert(v, types[i] if i < len(types) else "") for i, v in enumerate(r)] for r in raw])


def sql_str(value: str) -> str:
    """Single-quoted Spark SQL string literal (backslash and quote escaped)."""
    return "'" + str(value).replace("\\", "\\\\").replace("'", "\\'") + "'"


def sql_literal(value: Any, type_name: str) -> str:
    """A typed Spark SQL literal for one generator value."""
    t = type_name.upper()
    if value is None:
        return f"CAST(NULL AS {t})"
    if t == "STRING":
        return sql_str(value)
    if t == "BOOLEAN":
        return "TRUE" if value else "FALSE"
    if t == "DATE":
        d = value.isoformat() if isinstance(value, (dt.date, dt.datetime)) else str(value)
        return f"DATE'{d[:10]}'"
    if t == "TIMESTAMP":
        ts = value.isoformat(sep=" ") if isinstance(value, dt.datetime) else str(value)
        return f"TIMESTAMP'{ts}'"
    if t in ("INT", "BIGINT"):
        return str(int(value))
    if t == "DOUBLE":
        return repr(float(value))
    raise ValueError(f"unsupported type {type_name}")


# ----------------------------------------------------------------------------------------------- output

def print_table(headers: Sequence[str], rows: Iterable[Sequence[Any]], title: str | None = None) -> str:
    rows = [["" if v is None else str(v) for v in r] for r in rows]
    widths = [len(h) for h in headers]
    for r in rows:
        for i, v in enumerate(r):
            widths[i] = max(widths[i], len(v))
    line = "+" + "+".join("-" * (w + 2) for w in widths) + "+"
    out = [title] if title else []
    out += [line, "| " + " | ".join(h.ljust(widths[i]) for i, h in enumerate(headers)) + " |", line]
    out += ["| " + " | ".join(v.ljust(widths[i]) for i, v in enumerate(r)) + " |" for r in rows]
    out.append(line)
    text = "\n".join(out)
    print(text, flush=True)
    return text


def log(tag: str, msg: str) -> None:
    print(f"[{tag}] {msg}", flush=True)


def parallel(fn: Callable[[Any], Any], items: Sequence[Any], workers: int = 4) -> list[Any]:
    """Map with a bounded thread pool, preserving order; exceptions are returned, not raised."""
    def wrap(x):
        try:
            return fn(x)
        except Exception as exc:  # noqa: BLE001 - caller decides
            return exc

    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(items) or 1))) as pool:
        return list(pool.map(wrap, items))


def dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str)
