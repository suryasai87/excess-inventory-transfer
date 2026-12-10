"""Grant the app's service principal exactly what the app needs (idempotent; prints what changed).

    python3 src/setup/grant_app.py --profile DEFAULT --catalog main --warehouse-id <id> \
        [--schema excess_inventory --serving-schema excess_inventory_serving --project excess-inventory-transfer \
         --app-name excess-inventory-transfer] [--mode install|dry-run]

If the app does not exist yet this prints WARN and returns successfully (the setup job can run before the first app
deploy; scripts/deploy.sh re-runs grant_app after it).

Grants (minimum that works for CONTRACT.md):
  UC         USE CATALOG <catalog>; USE SCHEMA + SELECT on <schema> (warehouse tier) and <serving_schema>
  Lakebase   a LAKEBASE_OAUTH_V1 identity role on branch production (the app's postgres resource normally creates it;
             created through the roles API when missing — a SQL CREATE ROLE cannot log in with an OAuth token); then,
             as the project owner, USAGE on schema <serving_schema>, SELECT on all its tables and default privileges.
             The app schema `eit` needs no grant: the app SP creates and owns it on first start.
"""
from __future__ import annotations

import re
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

PLACEHOLDER = "<app-sp-client-id>"


# ----------------------------------------------------------------------------------------------- plans (pure)

def uc_plan(catalog: str, schema: str, serving_schema: str) -> list[dict[str, Any]]:
    return [
        {"type": "catalog", "name": catalog, "privileges": ["USE_CATALOG"]},
        {"type": "schema", "name": f"{catalog}.{schema}", "privileges": ["USE_SCHEMA", "SELECT"]},
        {"type": "schema", "name": f"{catalog}.{serving_schema}", "privileges": ["USE_SCHEMA", "SELECT"]},
    ]


def grant_sql(item: dict[str, Any], principal: str) -> str:
    privs = ", ".join(p.replace("_", " ") for p in item["privileges"])
    name = ".".join(f"`{p}`" for p in item["name"].split("."))
    return f"GRANT {privs} ON {item['type'].upper()} {name} TO `{principal}`"


def _ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def pg_grant_sql(serving_schema: str, role: str) -> list[str]:
    s, r = _ident(serving_schema), _ident(role)
    return [f"GRANT USAGE ON SCHEMA {s} TO {r}",
            f"GRANT SELECT ON ALL TABLES IN SCHEMA {s} TO {r}",
            f"ALTER DEFAULT PRIVILEGES IN SCHEMA {s} GRANT SELECT ON TABLES TO {r}"]


def role_id_for(app_name: str) -> str:
    """Lakebase role ids must match ^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$ (a raw client-id UUID can start with a digit)."""
    slug = re.sub(r"[^a-z0-9-]+", "-", f"sp-{app_name}".lower()).strip("-")[:63].rstrip("-")
    return slug if re.fullmatch(r"[a-z]([a-z0-9-]{0,61}[a-z0-9])?", slug) else "sp-app"


# ----------------------------------------------------------------------------------------------- steps

class Report:
    def __init__(self) -> None:
        self.rows: list[list[str]] = []

    def add(self, area: str, target: str, before: str, action: str) -> None:
        self.rows.append([area, target, before, action])
        c.log("grant", f"{area:9s} {target} — {before} → {action}")


def get_app(w, name: str) -> dict[str, Any] | None:
    try:
        return c.api(w, "GET", f"/api/2.0/apps/{name}")
    except Exception as exc:  # noqa: BLE001
        if c.is_not_found(exc):
            return None
        raise


def uc_effective(w, item: dict[str, Any], principal: str) -> set[str] | None:
    try:
        r = c.api(w, "GET", f"/api/2.1/unity-catalog/permissions/{item['type']}/{item['name']}", query={"principal": principal})
    except Exception as exc:  # noqa: BLE001
        if c.is_not_found(exc):
            return None
        raise
    held: set[str] = set()
    for a in r.get("privilege_assignments") or []:
        if a.get("principal") == principal:
            held |= set(a.get("privileges") or [])
    return held


def step_uc(w, wh, args, principal: str, dry: bool, rep: Report) -> None:
    for item in uc_plan(args.catalog, args.schema, args.serving_schema):
        stmt = grant_sql(item, principal)
        if dry:
            print(f"  SQL  {stmt};")
            rep.add("UC", item["name"], "dry-run", "would " + ", ".join(item["privileges"]))
            continue
        held = uc_effective(w, item, principal)
        if held is None:
            rep.add("UC", item["name"], "securable missing", "WARN skipped (re-run after it exists)")
            continue
        missing = [p for p in item["privileges"] if p not in held and "ALL_PRIVILEGES" not in held]
        if not missing:
            rep.add("UC", item["name"], "has " + ",".join(sorted(item["privileges"])), "unchanged")
            continue
        wh.execute(stmt)
        rep.add("UC", item["name"], "had " + (",".join(sorted(held)) or "nothing"), "granted " + ",".join(missing))


def find_role(w, branch: str, client_id: str) -> dict[str, Any] | None:
    roles, token = [], None
    while True:
        r = c.api(w, "GET", f"/api/2.0/postgres/{branch}/roles", query={"page_token": token} if token else None)
        roles += r.get("roles") or []
        token = r.get("next_page_token")
        if not token:
            break
    for role in roles:
        pg = (role.get("status") or {}).get("postgres_role") or (role.get("spec") or {}).get("postgres_role")
        if pg == client_id:
            return role
    return None


def step_role(w, args, client_id: str, dry: bool, rep: Report) -> None:
    branch = f"projects/{args.project}/branches/production"
    body = {"spec": {"identity_type": "SERVICE_PRINCIPAL", "postgres_role": client_id, "auth_method": "LAKEBASE_OAUTH_V1"}}
    rid = role_id_for(args.app_name)
    if dry:
        print(f"  API  POST /api/2.0/postgres/{branch}/roles?role_id={rid} {c.dumps(body)}  (only if missing)")
        rep.add("Lakebase", f"{branch} role", "dry-run", "would ensure LAKEBASE_OAUTH_V1 identity role")
        return
    existing = find_role(w, branch, client_id)
    if existing:
        auth = (existing.get("status") or {}).get("auth_method") or (existing.get("spec") or {}).get("auth_method")
        rep.add("Lakebase", f"{branch} role", f"exists ({existing.get('name', '').rsplit('/', 1)[-1]}, {auth})", "unchanged")
        return
    c.api(w, "POST", f"/api/2.0/postgres/{branch}/roles", body=body, query={"role_id": rid})
    t0 = time.monotonic()
    while time.monotonic() - t0 < 300:
        if find_role(w, branch, client_id):
            rep.add("Lakebase", f"{branch} role", "missing", f"created {rid} (LAKEBASE_OAUTH_V1)")
            return
        time.sleep(5)
    raise RuntimeError(f"role {rid} for {client_id} did not appear on {branch}")


def step_pg(w, args, role: str, dry: bool, rep: Report) -> None:
    stmts = pg_grant_sql(args.serving_schema, role)
    if dry:
        for s in stmts:
            print(f"  PG   {s};")
        rep.add("Postgres", f"schema {args.serving_schema}", "dry-run", "would grant USAGE/SELECT/default SELECT")
        return
    import lakebase_sync as ls

    conn = ls.pg_connect(w, args.project)
    with conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_namespace WHERE nspname = %s", (args.serving_schema,))
        if not cur.fetchone():
            rep.add("Postgres", f"schema {args.serving_schema}", "schema missing", "WARN skipped (run lakebase_sync)")
            return
        cur.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,))
        if not cur.fetchone():
            raise RuntimeError(f"Postgres role {role} does not exist on the branch yet — the identity role was not provisioned")
        cur.execute("SELECT count(*) FILTER (WHERE NOT has_table_privilege(%s, format('%%I.%%I', schemaname, tablename),"
                    " 'SELECT')), count(*) FROM pg_tables WHERE schemaname = %s", (role, args.serving_schema))
        lacking, total = cur.fetchone()
        for s in stmts:
            cur.execute(s)
        cur.execute("SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = %s AND tableowner <> current_user",
                    (args.serving_schema,))
        for (owner,) in cur.fetchall():   # tables the sync pipeline creates under another owner role
            try:
                cur.execute(f"ALTER DEFAULT PRIVILEGES FOR ROLE {_ident(owner)} IN SCHEMA {_ident(args.serving_schema)} "
                            f"GRANT SELECT ON TABLES TO {_ident(role)}")
            except Exception as exc:  # noqa: BLE001 - not a member of that owner role
                c.log("warn", f"default privileges for tables owned by {owner}: {str(exc)[:120]}")
        cur.execute("SELECT count(*) FILTER (WHERE NOT has_table_privilege(%s, format('%%I.%%I', schemaname, tablename),"
                    " 'SELECT')) FROM pg_tables WHERE schemaname = %s", (role, args.serving_schema))
        still = cur.fetchone()[0]
    if still:
        raise RuntimeError(f"{still} tables in {args.serving_schema} still not readable by {role}")
    rep.add("Postgres", f"SELECT {total} tables in {args.serving_schema}", f"{lacking} lacking", "granted" if lacking else "unchanged")


def main(argv: list[str] | None = None) -> None:
    ap = c.build_parser(__doc__.splitlines()[0], modes=["install", "dry-run"], default_mode="install")
    args = c.parse_args(ap, argv)
    dry = args.mode == "dry-run"
    w = c.workspace_client(args.profile)
    wh = c.Warehouse(w, args.warehouse_id)
    rep = Report()

    app = get_app(w, args.app_name)
    if app is None:
        c.log("WARN", f"app {args.app_name} does not exist yet — nothing to grant (re-run grant_app after the app is deployed)")
        if not dry:
            return
        client_id = PLACEHOLDER
    else:
        client_id = app.get("service_principal_client_id") or ""
        if not client_id:
            raise RuntimeError(f"app {args.app_name} has no service_principal_client_id yet")
        c.log("info", f"app {args.app_name}: service principal {app.get('service_principal_name', '')} (client id {client_id})")

    step_uc(w, wh, args, client_id, dry, rep)
    step_role(w, args, client_id, dry, rep)
    step_pg(w, args, client_id, dry, rep)
    c.print_table(["area", "target", "before", "action"], rep.rows,
                  title=f"grant_app ({'dry-run' if dry else 'applied'}) for {args.app_name} → {client_id}")


if __name__ == "__main__":
    main()
