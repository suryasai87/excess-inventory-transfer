#!/usr/bin/env python3
"""Browser + API e2e against the DEPLOYED app (or a local one): every page, then a full transfer lifecycle.

    uv run --no-project --python 3.11 \
      --with playwright python tests/ui/e2e.py --url https://<app-url> [--profile DEFAULT] \
      [--require-source lakebase] [--shots docs/screenshots]

Auth: a Databricks OAuth bearer token from `databricks auth token`, added only to requests for the app host
(fonts stay unauthenticated, so the console stays clean). Locally (http://localhost) no token is sent.
Per route: no ErrorBoundary, no uncaught page error, no /api 5xx, a source pill, the page's marker text.
Lifecycle (API, acting as the routed personas through X-EIT-Act-As): create from an opportunity → routing preview →
submit → comment with @mention → request info → provide info → approve Finance / Trade / IBP → send to SAP →
goods issue → goods receipt; stale version → 409; wrong persona → 403; idempotent replay; then the drawer in the
browser shows the thread and the SAP order. Exit code 1 on any failure; prints a PASS/FAIL table.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import Page, sync_playwright

# route → (screenshot name, marker text that proves real content rendered)
ROUTES: list[tuple[str, str, str | None]] = [
    ("/how-it-works", "01-how-it-works", "How It Works"),
    ("/command-center", "02-command-center", "Command Center"),
    ("/board", "03-transfer-board", "Finance"),
    ("/inbox", "04-inbox", "Inbox"),
    ("/opportunities", "05-excess-inventory", "NEU-FD-1081"),
    ("/waves", "06-transfer-waves", "Wave"),
    ("/routing", "07-routing-rules", "RR-FIN-001"),
    ("/data-model", "08-data-model", "Architecture"),
    ("/admin", "09-admin", "Admin"),
]
SOURCE_RE = re.compile(r"Lakebase|Warehouse|Synthetic", re.I)
NO_SOURCE_PILL = {"/admin"}


@dataclass
class Result:
    name: str
    ok: bool
    detail: str = ""
    ms: int = 0
    api_5xx: list[str] = field(default_factory=list)


def token(profile: str) -> str:
    out = subprocess.run(["databricks", "auth", "token", "-p", profile, "-o", "json"], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)["access_token"]


class Api:
    def __init__(self, base: str, bearer: str | None) -> None:
        self.base = base
        self.bearer = bearer

    def call(self, method: str, path: str, body: dict | None = None, act_as: str | None = None,
             key: str | None = None, timeout: int = 60) -> tuple[int, dict]:
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.bearer:
            headers["Authorization"] = f"Bearer {self.bearer}"
        if act_as:
            headers["X-EIT-Act-As"] = act_as
        if key:
            headers["Idempotency-Key"] = key
        req = urllib.request.Request(self.base + path, method=method, headers=headers,
                                     data=json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read() or b"{}")
            except json.JSONDecodeError:
                return e.code, {}


def data(body: dict) -> dict:
    return body.get("data", body) if isinstance(body, dict) else body


class Collector:
    def __init__(self, page: Page) -> None:
        self.errors: list[str] = []
        self.bad: list[str] = []
        page.on("pageerror", lambda e: self.errors.append(str(e)))
        page.on("response", lambda r: self.bad.append(f"{r.status} {r.url}") if "/api/" in r.url and r.status >= 500 else None)

    def reset(self) -> None:
        self.errors.clear()
        self.bad.clear()


def visit(page: Page, col: Collector, base: str, route: str, name: str, marker: str | None, require_source: str | None,
          shots: Path | None) -> Result:
    col.reset()
    t0 = time.time()
    page.goto(base + route, wait_until="domcontentloaded", timeout=60_000)
    try:
        page.wait_for_selector("[data-testid=page-header]", timeout=30_000)
    except Exception:  # noqa: BLE001 - reported below
        pass
    page.wait_for_timeout(2500)   # live polling pages never reach networkidle
    body = page.inner_text("body")
    problems = []
    if page.locator("[data-testid=error-boundary]").count():
        problems.append("ErrorBoundary rendered")
    if col.errors:
        problems.append(f"page errors: {col.errors[:2]}")
    if col.bad:
        problems.append(f"api 5xx: {col.bad[:3]}")
    if route not in NO_SOURCE_PILL and not page.locator("[data-testid=source-pill]").count() and not SOURCE_RE.search(body):
        problems.append("no source pill")
    if require_source and route in ("/command-center", "/board", "/opportunities", "/waves"):
        pills = [p.get_attribute("data-source") for p in page.locator("[data-testid=source-pill]").all()]
        if require_source not in pills:
            problems.append(f"source pill {pills} is not {require_source}")
    if marker and marker.lower() not in body.lower():
        problems.append(f"marker {marker!r} missing")
    if shots:
        page.screenshot(path=str(shots / f"{name}.png"), full_page=False)
    return Result(f"page {route}", not problems, "; ".join(problems), int((time.time() - t0) * 1000), col.bad)


def lifecycle(api: Api) -> tuple[list[Result], str | None]:
    out: list[Result] = []

    def check(name: str, cond: bool, detail: str = "") -> bool:
        out.append(Result(name, bool(cond), "" if cond else detail))
        return bool(cond)

    code, opps = api.call("GET", "/api/opportunities?limit=200")
    rows = [o for o in data(opps).get("rows", []) if not o.get("request_id") and o.get("registered_in_dest")
            and o["source_region"] == "NA" and o["dest_region"] == "EMEA" and o["value_usd"] < 400_000]
    if not check("opportunities readable", code == 200 and rows, f"HTTP {code}, {len(rows)} free NA→EMEA rows"):
        return out, None
    opp = rows[-1]
    code, prev = api.call("POST", "/api/routing/preview", {"franchise": opp["franchise"], "source_region": opp["source_region"],
                                                           "dest_region": opp["dest_region"], "value_usd": opp["value_usd"]})
    decisions = prev.get("decisions", [])
    check("routing preview → 3 decisions", code == 200 and len(decisions) == 3, f"HTTP {code} {prev}")
    planner = "ethan.brooks@halcyon-medtech.example"
    code, created = api.call("POST", "/api/requests", {"opportunity_id": opp["opportunity_id"], "priority": "HIGH",
                                                       "justification": "e2e: rebalance NA excess into EMEA shortfall"},
                             act_as=planner, key=str(uuid.uuid4()))
    req = data(created)
    if not check("create request (draft)", code in (200, 201) and req.get("status") == "DRAFT", f"HTTP {code} {created}"):
        return out, None
    rid = req["request_id"]

    def act(action: str, who: str, **extra) -> tuple[int, dict]:
        cur = data(api.call("GET", f"/api/requests/{rid}", act_as=who)[1])
        return api.call("POST", f"/api/requests/{rid}/actions", {"action": action, "expected_version": cur["version"], **extra},
                        act_as=who, key=str(uuid.uuid4()))

    code, body = act("submit", planner)
    det = data(body)
    check("submit → Finance", code == 200 and det.get("current_stage") == "FINANCE", f"HTTP {code} {body}")
    steps = {s["stage"]: s["assignee"]["email"] for s in det.get("steps", [])}
    check("steps routed to the preview's approvers",
          [steps.get(d["stage"]) for d in decisions] == [d["assignee_email"] for d in decisions], f"{steps} vs {decisions}")

    fin = steps.get("FINANCE")
    code, body = act("approve", "julia.novak@halcyon-medtech.example")
    check("CoE override without a reason → 400 reason_required", code == 400 and body.get("code") == "reason_required", f"HTTP {code} {body}")
    code, body = act("approve", "chloe.martin@halcyon-medtech.example")
    check("non-approver persona → 403", code == 403, f"HTTP {code} {body}")
    stale = data(api.call("GET", f"/api/requests/{rid}", act_as=fin)[1])["version"] - 1
    code, body = api.call("POST", f"/api/requests/{rid}/actions", {"action": "approve", "expected_version": stale}, act_as=fin)
    check("stale version → 409", code == 409, f"HTTP {code} {body}")

    local = planner.split("@")[0]
    code, body = api.call("POST", f"/api/requests/{rid}/comments",
                          {"body": f"@{local} can you confirm the inbound PO does not already cover Venlo?"}, act_as=fin)
    check("comment with @mention", code in (200, 201) and planner in data(body).get("mentions", []), f"HTTP {code} {body}")
    code, body = act("request_info", fin, body="Need the inbound PO coverage for the next 6 weeks before I sign.")
    check("request info → INFO_REQUESTED", code == 200 and any(s["status"] == "INFO_REQUESTED" for s in data(body)["steps"]), f"HTTP {code}")
    code, body = act("provide_info", planner, body="No inbound PO until February; the shortfall is real.")
    check("provide info → PENDING", code == 200 and any(s["stage"] == "FINANCE" and s["status"] == "PENDING" for s in data(body)["steps"]), f"HTTP {code}")

    key = str(uuid.uuid4())
    cur = data(api.call("GET", f"/api/requests/{rid}", act_as=fin)[1])
    payload = {"action": "approve", "expected_version": cur["version"], "note": "Margin neutral — approved"}
    c1, b1 = api.call("POST", f"/api/requests/{rid}/actions", payload, act_as=fin, key=key)
    c2, b2 = api.call("POST", f"/api/requests/{rid}/actions", payload, act_as=fin, key=key)
    check("Finance approve + idempotent replay", c1 == 200 and c2 == 200 and data(b1).get("version") == data(b2).get("version")
          and data(b2).get("current_stage") == "TRADE", f"{c1}/{c2}")
    code, body = act("approve", steps["TRADE"])
    check("Trade approve → IBP", code == 200 and data(body).get("current_stage") == "IBP", f"HTTP {code}")
    code, body = act("approve", steps["IBP"])
    check("IBP approve → READY_FOR_SAP", code == 200 and data(body).get("status") == "READY_FOR_SAP", f"HTTP {code}")
    coe = "julia.novak@halcyon-medtech.example"
    code, body = act("send_to_sap", coe)
    sto = (data(body).get("sap_order") or {}).get("sto_number", "")
    check("send to SAP (simulated) → STO", code == 200 and data(body).get("status") == "SAP_POSTED" and sto.startswith("45"), f"HTTP {code}")
    code, body = act("goods_issue", coe)
    check("goods issue → IN_TRANSIT", code == 200 and data(body).get("status") == "IN_TRANSIT", f"HTTP {code}")
    code, body = act("goods_receipt", coe)
    check("goods receipt → RECEIVED", code == 200 and data(body).get("status") == "RECEIVED", f"HTTP {code}")
    code, ev = api.call("GET", "/api/events?limit=100")
    check("live feed carries the request", code == 200 and any(e.get("request_id") == rid for e in ev.get("events", [])), f"HTTP {code}")
    return out, rid


def drawer_check(page: Page, base: str, rid: str, shots: Path | None) -> Result:
    t0 = time.time()
    page.goto(f"{base}/requests/{rid}", wait_until="domcontentloaded", timeout=60_000)
    page.wait_for_timeout(3000)
    body = page.inner_text("body")
    problems = [m for m in (rid, "inbound PO", "RECEIVED") if m.lower() not in body.lower()]
    if shots:
        page.screenshot(path=str(shots / "10-request-detail.png"), full_page=False)
    return Result("request page shows thread + SAP", not problems, f"missing {problems}" if problems else "", int((time.time() - t0) * 1000))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", required=True)
    ap.add_argument("--profile", default="DEFAULT")
    ap.add_argument("--require-source", default=None, choices=[None, "lakebase", "warehouse", "synthetic"])
    ap.add_argument("--shots", default=None, help="write screenshots into this folder")
    ap.add_argument("--skip-lifecycle", action="store_true")
    args = ap.parse_args()
    base = args.url.rstrip("/")
    local = urlparse(base).hostname in ("localhost", "127.0.0.1")
    bearer = None if local else token(args.profile)
    shots = Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    api = Api(base, bearer)
    results: list[Result] = []
    rid = None
    if not args.skip_lifecycle:
        res, rid = lifecycle(api)
        results += res
    host = urlparse(base).netloc
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        ctx = browser.new_context(viewport={"width": 1600, "height": 1000}, device_scale_factor=1)
        if bearer:
            def add_bearer(route):
                if urlparse(route.request.url).netloc == host:
                    route.continue_(headers={**route.request.headers, "authorization": f"Bearer {bearer}"})
                else:
                    route.continue_()
            ctx.route("**/*", add_bearer)
        page = ctx.new_page()
        col = Collector(page)
        for route, name, marker in ROUTES:
            results.append(visit(page, col, base, route, name, marker, args.require_source, shots))
        if rid:
            results.append(drawer_check(page, base, rid, shots))
        browser.close()
    width = max(len(r.name) for r in results)
    for r in results:
        print(f"{'PASS' if r.ok else 'FAIL'}  {r.name.ljust(width)}  {r.ms:>6} ms  {r.detail}")
    failed = [r for r in results if not r.ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
