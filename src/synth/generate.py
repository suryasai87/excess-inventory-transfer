"""Deterministic synthetic lakehouse for the Excess Inventory Transfer app — "Halcyon MedTech (synthetic)".

Pure Python standard library (no numpy/pandas), seeded, so the output is identical on a laptop and on
serverless compute. ``build()`` returns every bronze, silver and gold table of ``model/lakehouse.yml`` as
``{table: [row dict, ...]}`` with ``datetime.date`` / ``datetime.datetime`` values.

Planted stories (asserted by tests/data/test_generate.py):
  * US → Europe imbalance: Orthopaedics and Surgery SKUs sit at 3–4× target days of supply in North America while
    the Venlo / Frankfurt DCs run below a month — the flagship cross-region moves.
  * Expiry pressure: a set of SKUs has its earliest batch expiring within 9 months at the excess location.
  * Registration trap: some destination countries (JP, BR) are not registered for a few SKUs — Trade blocks them.
  * Legacy baseline: 18 months of closed requests average 8–10 days submission → decision, about a quarter are
    misrouted at least once (wrong franchise owner, approver changed role, out of office, value threshold).

    python3 src/synth/generate.py --summary
"""
from __future__ import annotations

import argparse
import datetime as dt
import math
import random
from collections import defaultdict
from typing import Any

SEED = 20261207
AS_OF = dt.date(2026, 12, 7)
HISTORY_START = dt.date(2025, 6, 1)
HISTORY_MONTHS = 18

LOCATIONS: list[dict[str, Any]] = [
    {"location_id": "US-MEM", "location_name": "Memphis Distribution Center", "country": "US", "region": "NA", "location_type": "DC", "erp_plant": "1100", "company_code": "US10"},
    {"location_id": "US-IND", "location_name": "Indianapolis Distribution Center", "country": "US", "region": "NA", "location_type": "DC", "erp_plant": "1200", "company_code": "US10"},
    {"location_id": "CA-TOR", "location_name": "Toronto Distribution Center", "country": "CA", "region": "NA", "location_type": "DC", "erp_plant": "1300", "company_code": "CA10"},
    {"location_id": "NL-VNL", "location_name": "Venlo European Hub", "country": "NL", "region": "EMEA", "location_type": "HUB", "erp_plant": "2100", "company_code": "NL10"},
    {"location_id": "DE-FRA", "location_name": "Frankfurt Distribution Center", "country": "DE", "region": "EMEA", "location_type": "DC", "erp_plant": "2200", "company_code": "DE10"},
    {"location_id": "FR-LYO", "location_name": "Lyon Distribution Center", "country": "FR", "region": "EMEA", "location_type": "DC", "erp_plant": "2300", "company_code": "FR10"},
    {"location_id": "GB-MKY", "location_name": "Milton Keynes Distribution Center", "country": "GB", "region": "EMEA", "location_type": "DC", "erp_plant": "2400", "company_code": "GB10"},
    {"location_id": "SG-SIN", "location_name": "Singapore APAC Hub", "country": "SG", "region": "APAC", "location_type": "HUB", "erp_plant": "3100", "company_code": "SG10"},
    {"location_id": "JP-OSA", "location_name": "Osaka Distribution Center", "country": "JP", "region": "APAC", "location_type": "DC", "erp_plant": "3200", "company_code": "JP10"},
    {"location_id": "AU-SYD", "location_name": "Sydney Distribution Center", "country": "AU", "region": "APAC", "location_type": "DC", "erp_plant": "3300", "company_code": "AU10"},
    {"location_id": "BR-CPS", "location_name": "Campinas Distribution Center", "country": "BR", "region": "LATAM", "location_type": "DC", "erp_plant": "4100", "company_code": "BR10"},
    {"location_id": "MX-MEX", "location_name": "Mexico City Distribution Center", "country": "MX", "region": "LATAM", "location_type": "DC", "erp_plant": "4200", "company_code": "MX10"},
]
LOC = {loc["location_id"]: loc for loc in LOCATIONS}
REGIONS = ["NA", "EMEA", "APAC", "LATAM"]
REGION_WEIGHT = {"NA": 1.0, "EMEA": 0.8, "APAC": 0.5, "LATAM": 0.35}

# franchise → [(family code, family, SKU count, cost range, shelf life months, target DOS, HS code, product nouns)]
CATALOG: dict[str, list[tuple]] = {
    "Orthopaedics": [
        ("KN", "Knee Systems", 5, (420, 1900), 60, 75, "902131", ["Femoral Component", "Tibial Tray", "Tibial Insert", "Patella Button", "Revision Stem"]),
        ("HP", "Hip Systems", 4, (380, 1650), 60, 75, "902131", ["Acetabular Cup", "Femoral Stem", "Ceramic Head", "Liner"]),
        ("TR", "Trauma Plates & Screws", 4, (60, 420), 60, 90, "902110", ["Locking Plate", "Cortical Screw Set", "Intramedullary Nail", "Cannulated Screw"]),
        ("SP", "Spine Implants", 3, (300, 1400), 60, 75, "902190", ["Pedicle Screw System", "Interbody Cage", "Cervical Plate"]),
    ],
    "Surgery": [
        ("ST", "Surgical Staplers", 4, (120, 420), 36, 60, "901890", ["Linear Stapler", "Circular Stapler", "Reload Cartridge", "Endo Stapler"]),
        ("EN", "Energy Devices", 3, (260, 980), 36, 60, "901890", ["Ultrasonic Shears", "Vessel Sealer", "Generator Handpiece"]),
        ("WC", "Wound Closure", 4, (18, 95), 48, 90, "300610", ["Absorbable Suture Box", "Barbed Suture Box", "Skin Adhesive", "Mesh Fixation Tacks"]),
        ("HM", "Hernia Mesh", 2, (140, 520), 48, 75, "300640", ["Lightweight Mesh", "Ventral Patch"]),
    ],
    "Cardiovascular": [
        ("EP", "Electrophysiology Catheters", 4, (1500, 4200), 24, 45, "901839", ["Ablation Catheter", "Mapping Catheter", "Diagnostic Catheter", "Sheath Kit"]),
        ("MP", "Cardiac Mapping", 2, (2200, 6500), 36, 45, "901819", ["Mapping Patch Set", "Reference Sensor Kit"]),
        ("VA", "Vascular Access", 3, (90, 380), 36, 60, "901839", ["Introducer Sheath", "Closure Device", "Guidewire Pack"]),
    ],
    "Neurovascular": [
        ("CO", "Embolic Coils", 3, (780, 1500), 36, 60, "901839", ["Framing Coil", "Filling Coil", "Finishing Coil"]),
        ("FD", "Flow Diverters", 2, (5200, 9800), 36, 45, "901839", ["Flow Diverter Stent", "Delivery Microcatheter"]),
        ("AS", "Aspiration Catheters", 2, (900, 1900), 24, 60, "901839", ["Aspiration Catheter", "Stent Retriever"]),
    ],
    "Vision": [
        ("IO", "Intraocular Lenses", 4, (80, 260), 48, 90, "902139", ["Monofocal IOL", "Toric IOL", "Multifocal IOL", "Phakic Lens"]),
        ("PC", "Phaco Consumables", 3, (25, 140), 36, 90, "901850", ["Phaco Tip Pack", "Viscoelastic Syringe", "Cassette Pack"]),
    ],
}
FRANCHISES = list(CATALOG)
CONTROLLED_FAMILIES = {"MP"}   # cardiac mapping hardware carries a controlled export class

LANE_COST: dict[tuple[str, str], tuple[float, float, int]] = {
    ("NA", "EMEA"): (0.024, 0.017, 12), ("EMEA", "NA"): (0.024, 0.000, 12),
    ("NA", "APAC"): (0.034, 0.021, 18), ("APAC", "NA"): (0.034, 0.000, 18),
    ("NA", "LATAM"): (0.029, 0.118, 15), ("LATAM", "NA"): (0.029, 0.000, 15),
    ("EMEA", "APAC"): (0.032, 0.024, 20), ("APAC", "EMEA"): (0.032, 0.017, 20),
    ("EMEA", "LATAM"): (0.035, 0.118, 19), ("LATAM", "EMEA"): (0.035, 0.017, 19),
    ("APAC", "LATAM"): (0.041, 0.118, 24), ("LATAM", "APAC"): (0.041, 0.021, 24),
    ("NA", "NA"): (0.009, 0.0, 4), ("EMEA", "EMEA"): (0.011, 0.0, 5),
    ("APAC", "APAC"): (0.016, 0.0, 7), ("LATAM", "LATAM"): (0.014, 0.0, 6),
}
MISROUTE_CAUSES = [("WRONG_FRANCHISE_OWNER", 0.38), ("APPROVER_CHANGED_ROLE", 0.27), ("OUT_OF_OFFICE", 0.21), ("VALUE_THRESHOLD", 0.14)]
MISROUTE_STAGES = [("FINANCE", 0.5), ("IBP", 0.3), ("TRADE", 0.2)]


def _pick(rng: random.Random, weighted: list[tuple[str, float]]) -> str:
    x, acc = rng.random(), 0.0
    for value, w in weighted:
        acc += w
        if x <= acc:
            return value
    return weighted[-1][0]


def _add_months(d: dt.date, months: int) -> dt.date:
    y, m = divmod(d.month - 1 + months, 12)
    return dt.date(d.year + y, m + 1, 1)


def _r2(x: float) -> float:
    return round(float(x), 2)


# ------------------------------------------------------------------------------------------------ bronze

def _materials(rng: random.Random) -> list[dict]:
    out = []
    for franchise, families in CATALOG.items():
        fcode = franchise[:3].upper()
        for code, family, n, (lo, hi), shelf, target, hs, nouns in families:
            for i in range(n):
                sku = f"{fcode}-{code}-{1000 + 37 * (i + 1) + rng.randint(0, 9)}"
                size = rng.choice(["", " Size 3", " Size 4", " Size 5", " Std", " Long", " 28 mm", " 7 Fr"])
                out.append({
                    "sku": sku, "product_name": f"{nouns[i % len(nouns)]}{size}".strip(), "franchise": franchise,
                    "product_family": family, "uom": "EA",
                    "unit_cost_usd": _r2(rng.uniform(lo, hi)), "shelf_life_months": shelf, "hs_code": hs,
                    "export_control": "5A992" if code in CONTROLLED_FAMILIES else "EAR99", "target_dos_days": target,
                })
    return out


def _stocking(rng: random.Random, materials: list[dict]) -> dict[tuple[str, str], dict]:
    """(location, sku) → {daily_demand, dos_multiplier, expiry_months} with the planted imbalances."""
    plan: dict[tuple[str, str], dict] = {}
    for idx, m in enumerate(materials):
        n_locs = rng.randint(6, 10)
        must = ["US-MEM", "NL-VNL"] if m["franchise"] in ("Orthopaedics", "Surgery") else []
        others = [loc["location_id"] for loc in LOCATIONS if loc["location_id"] not in must]
        rng.shuffle(others)
        locs = must + others[: n_locs - len(must)]
        popularity = rng.uniform(0.5, 1.6) * (30.0 if m["unit_cost_usd"] < 150 else 11.0 if m["unit_cost_usd"] < 900 else 4.0)
        story = idx % 3   # 0: NA→EMEA imbalance, 1: random cross-region imbalance, 2: balanced
        excess_loc = shortfall_loc = None
        if story == 0:
            excess_loc = next((x for x in locs if LOC[x]["region"] == "NA"), None)
            shortfall_loc = next((x for x in locs if LOC[x]["region"] == "EMEA"), None)
        elif story == 1:
            a, b = rng.sample(locs, 2)
            if LOC[a]["region"] != LOC[b]["region"]:
                excess_loc, shortfall_loc = a, b
        for loc_id in locs:
            region = LOC[loc_id]["region"]
            daily = max(0.15, popularity * REGION_WEIGHT[region] * rng.uniform(0.6, 1.4))
            mult = rng.uniform(0.75, 1.35)
            if loc_id == excess_loc:
                mult = rng.uniform(2.6, 4.2)
            elif loc_id == shortfall_loc:
                mult = rng.uniform(0.08, 0.38)
            elif rng.random() < 0.12:
                mult = rng.uniform(1.8, 2.6)      # background slow movers
            elif rng.random() < 0.10:
                mult = rng.uniform(0.25, 0.5)     # background thin stock
            expiry_months = rng.uniform(5.0, 8.5) if (loc_id == excess_loc and rng.random() < 0.45) else rng.uniform(10, m["shelf_life_months"] * 0.9)
            plan[(loc_id, m["sku"])] = {"daily": daily, "mult": mult, "expiry_months": expiry_months}
    return plan


def _inventory(rng: random.Random, materials: list[dict], plan: dict) -> list[dict]:
    mat = {m["sku"]: m for m in materials}
    rows = []
    for (loc_id, sku), p in sorted(plan.items()):
        m = mat[sku]
        units = max(1, int(round(p["daily"] * m["target_dos_days"] * p["mult"])))
        n_batches = 1 if units < 20 else rng.randint(1, 3)
        split = [rng.random() + 0.3 for _ in range(n_batches)]
        tot = sum(split)
        remaining = units
        for b in range(n_batches):
            q = remaining if b == n_batches - 1 else max(1, int(units * split[b] / tot))
            q = min(q, remaining - (n_batches - b - 1)) if b < n_batches - 1 else q
            remaining -= q
            exp_months = p["expiry_months"] + b * rng.uniform(4, 10)
            expiry = AS_OF + dt.timedelta(days=int(exp_months * 30.4))
            rows.append({"snapshot_date": AS_OF, "location_id": loc_id, "sku": sku,
                         "batch": f"L{expiry:%y%m}{rng.randint(100, 999)}{b}", "on_hand_units": int(q),
                         "expiry_date": expiry})
    return rows


def _forecast(rng: random.Random, plan: dict) -> list[dict]:
    rows = []
    start = _add_months(AS_OF, 1)
    for (loc_id, sku), p in sorted(plan.items()):
        for k in range(6):
            month = _add_months(start, k)
            season = 1.0 + 0.08 * math.sin((month.month - 2) / 12 * 2 * math.pi)
            units = p["daily"] * 30.4 * season * rng.uniform(0.9, 1.1)
            rows.append({"location_id": loc_id, "sku": sku, "forecast_month": month, "forecast_units": max(1, int(round(units)))})
    return rows


def _registrations(rng: random.Random, materials: list[dict]) -> list[dict]:
    rows = []
    countries = sorted({loc["country"] for loc in LOCATIONS})
    for i, m in enumerate(materials):
        for c in countries:
            registered = True
            if c in ("JP", "BR") and (i % 5 == 3 or (m["franchise"] == "Neurovascular" and c == "JP" and i % 2 == 0)):
                registered = False
            elif rng.random() < 0.02 and c not in ("US", "NL", "DE"):
                registered = False
            rows.append({"sku": m["sku"], "country": c, "registered": registered})
    return rows


def _lane_cost() -> list[dict]:
    return [{"source_region": s, "dest_region": d, "freight_pct": f, "duty_pct": duty, "lead_time_days": lt}
            for (s, d), (f, duty, lt) in sorted(LANE_COST.items())]


def _history(rng: random.Random, materials: list[dict]) -> list[dict]:
    rows = []
    n = 0
    for k in range(HISTORY_MONTHS):
        month = _add_months(HISTORY_START, k)
        volume = int(round(44 * (1 + 0.15 * math.sin(k / 3.0)) * rng.uniform(0.85, 1.15)))
        for _ in range(volume):
            n += 1
            m = rng.choice(materials)
            src_region = _pick(rng, [("NA", 0.52), ("EMEA", 0.28), ("APAC", 0.12), ("LATAM", 0.08)])
            dst_region = _pick(rng, [(r, 1.0 / 3) for r in REGIONS if r != src_region])
            src = rng.choice([loc for loc in LOCATIONS if loc["region"] == src_region])["location_id"]
            dst = rng.choice([loc for loc in LOCATIONS if loc["region"] == dst_region])["location_id"]
            value = _r2(min(2_400_000, math.exp(rng.gauss(11.4, 0.9))))
            fin = max(0.4, rng.gauss(2.2, 0.8) + (0.8 if value > 750_000 else 0))
            trade = max(0.3, rng.gauss(1.7, 0.7) + (1.4 if dst_region in ("LATAM", "APAC") else 0))
            ibp = max(0.3, rng.gauss(1.6, 0.6))
            loops = sum(1 for _ in range(3) if rng.random() < 0.38)
            loop_days = sum(rng.uniform(0.7, 1.6) for _ in range(loops))
            misrouted = rng.random() < 0.24
            stage = cause = None
            delay = 0.0
            if misrouted:
                stage = _pick(rng, MISROUTE_STAGES)
                cause = "VALUE_THRESHOLD" if (stage == "FINANCE" and value > 750_000 and rng.random() < 0.6) else _pick(rng, MISROUTE_CAUSES)
                delay = rng.uniform(2.0, 4.2)
                if stage == "FINANCE":
                    fin += delay
                elif stage == "TRADE":
                    trade += delay
                else:
                    ibp += delay
            fin += loop_days * 0.5
            trade += loop_days * 0.3
            ibp += loop_days * 0.2
            queue = rng.uniform(0.2, 1.2)
            cycle = fin + trade + ibp + queue
            day = rng.randint(0, 27)
            submitted = dt.datetime.combine(month + dt.timedelta(days=day), dt.time(rng.randint(7, 17), rng.randint(0, 59)))
            x = rng.random()
            outcome = ("EXPIRED_WHILE_WAITING" if (cycle > 11 and x < 0.22) else "REJECTED" if x < 0.30
                       else "WITHDRAWN" if x < 0.35 else "EXECUTED")
            rows.append({
                "legacy_request_id": f"LGY-{month:%y%m}-{n:05d}", "submitted_at": submitted,
                "closed_at": submitted + dt.timedelta(days=cycle), "sku": m["sku"], "franchise": m["franchise"],
                "source_location": src, "dest_location": dst, "source_region": src_region, "dest_region": dst_region,
                "value_usd": value, "finance_days": _r2(fin), "trade_days": _r2(trade), "ibp_days": _r2(ibp),
                "misrouted": misrouted, "misroute_stage": stage, "misroute_cause": cause,
                "misroute_delay_days": _r2(delay), "info_loops": loops, "outcome": outcome,
            })
    return rows


# ------------------------------------------------------------------------------------------------ silver

def _silver_positions(materials: list[dict], inventory: list[dict], forecast: list[dict]) -> list[dict]:
    mat = {m["sku"]: m for m in materials}
    on_hand: dict[tuple[str, str], int] = defaultdict(int)
    expiry: dict[tuple[str, str], dt.date] = {}
    for r in inventory:
        k = (r["location_id"], r["sku"])
        on_hand[k] += r["on_hand_units"]
        expiry[k] = min(expiry.get(k, r["expiry_date"]), r["expiry_date"])
    first3 = {_add_months(AS_OF, i) for i in (1, 2, 3)}
    demand: dict[tuple[str, str], list[int]] = defaultdict(list)
    for r in forecast:
        if r["forecast_month"] in first3:
            demand[(r["location_id"], r["sku"])].append(r["forecast_units"])
    rows = []
    for k in sorted(on_hand):
        loc_id, sku = k
        m = mat[sku]
        monthly = sum(demand[k]) / max(1, len(demand[k]))
        daily = monthly / 30.4
        rows.append({
            "location_id": loc_id, "region": LOC[loc_id]["region"], "sku": sku, "franchise": m["franchise"],
            "product_family": m["product_family"], "on_hand_units": on_hand[k], "monthly_demand_units": _r2(monthly),
            "days_of_supply": _r2(on_hand[k] / daily) if daily > 0 else 999.0, "target_dos_days": m["target_dos_days"],
            "earliest_expiry": expiry[k], "months_to_expiry": _r2((expiry[k] - AS_OF).days / 30.4),
            "unit_cost_usd": m["unit_cost_usd"],
        })
    return rows


def _silver_history(history: list[dict]) -> list[dict]:
    out = []
    for h in history:
        out.append({
            "legacy_request_id": h["legacy_request_id"], "month": h["submitted_at"].date().replace(day=1),
            "franchise": h["franchise"], "lane": f"{h['source_region']}→{h['dest_region']}", "value_usd": h["value_usd"],
            "cycle_days": _r2((h["closed_at"] - h["submitted_at"]).total_seconds() / 86400),
            "finance_days": h["finance_days"], "trade_days": h["trade_days"], "ibp_days": h["ibp_days"],
            "misrouted": h["misrouted"], "misroute_stage": h["misroute_stage"], "misroute_cause": h["misroute_cause"],
            "misroute_delay_days": h["misroute_delay_days"], "info_loops": h["info_loops"], "outcome": h["outcome"],
        })
    return out


# ------------------------------------------------------------------------------------------------ gold

def _gold_excess(positions: list[dict], materials: list[dict]) -> list[dict]:
    mat = {m["sku"]: m for m in materials}
    rows = []
    for p in positions:
        daily = p["monthly_demand_units"] / 30.4
        excess = int(max(0, p["on_hand_units"] - math.ceil(p["target_dos_days"] * daily)))
        if excess <= 0:
            continue
        risk = ("EXPIRY_RISK" if p["months_to_expiry"] < 9 else "SLOW_MOVING" if p["days_of_supply"] > 2.2 * p["target_dos_days"]
                else "OVERSTOCK")
        rows.append({
            "position_id": f"{p['location_id']}|{p['sku']}", "location_id": p["location_id"],
            "location_name": LOC[p["location_id"]]["location_name"], "region": p["region"], "sku": p["sku"],
            "product_name": mat[p["sku"]]["product_name"], "franchise": p["franchise"], "product_family": p["product_family"],
            "on_hand_units": p["on_hand_units"], "monthly_demand_units": p["monthly_demand_units"],
            "days_of_supply": p["days_of_supply"], "target_dos_days": p["target_dos_days"], "excess_units": excess,
            "excess_value_usd": _r2(excess * p["unit_cost_usd"]), "months_to_expiry": p["months_to_expiry"],
            "risk_bucket": risk, "as_of": AS_OF,
        })
    rows.sort(key=lambda r: -r["excess_value_usd"])
    return rows


def _gold_opportunities(positions: list[dict], materials: list[dict], registrations: list[dict]) -> list[dict]:
    mat = {m["sku"]: m for m in materials}
    reg = {(r["sku"], r["country"]): r["registered"] for r in registrations}
    by_sku: dict[str, list[dict]] = defaultdict(list)
    for p in positions:
        by_sku[p["sku"]].append(p)
    cands = []
    for sku, ps in sorted(by_sku.items()):
        m = mat[sku]
        sources, dests = [], []
        for p in ps:
            daily = p["monthly_demand_units"] / 30.4
            target_units = p["target_dos_days"] * daily
            if p["days_of_supply"] > 1.3 * p["target_dos_days"]:
                sources.append([p, int(p["on_hand_units"] - math.ceil(target_units))])
            elif p["days_of_supply"] < 0.55 * p["target_dos_days"]:
                dests.append([p, int(math.ceil(target_units - p["on_hand_units"]))])
        pairs = []
        for s in sources:
            for d in dests:
                if s[0]["region"] == d[0]["region"]:
                    continue   # inter-company, cross-region moves only
                freight, duty, lead = LANE_COST[(s[0]["region"], d[0]["region"])]
                pairs.append((s, d, freight, duty, lead))
        # greedy: best lanes first (cheapest landed cost), consuming excess and shortfall
        pairs.sort(key=lambda t: (t[2] + t[3], t[0][0]["location_id"], t[1][0]["location_id"]))
        for s, d, freight, duty, lead in pairs:
            units = min(s[1], d[1])
            if units <= 0:
                continue
            value = units * m["unit_cost_usd"]
            if value < 15_000:
                continue
            s[1] -= units
            d[1] -= units
            src, dst = s[0], d[0]
            months = src["months_to_expiry"]
            share = 0.8 if months < 9 else 0.45 if src["days_of_supply"] > 270 else 0.22
            write_off = value * share
            f_usd, d_usd = value * freight, value * duty
            registered = reg.get((sku, LOC[dst["location_id"]]["country"]), True)
            cands.append({
                "sku": sku, "product_name": m["product_name"], "franchise": m["franchise"],
                "product_family": m["product_family"], "source_location": src["location_id"], "source_region": src["region"],
                "dest_location": dst["location_id"], "dest_region": dst["region"], "transferable_units": int(units),
                "unit_cost_usd": m["unit_cost_usd"], "value_usd": _r2(value), "source_days_of_supply": src["days_of_supply"],
                "dest_days_of_supply": dst["days_of_supply"], "months_to_expiry": months, "freight_est_usd": _r2(f_usd),
                "duty_est_usd": _r2(d_usd), "write_off_avoided_usd": _r2(write_off),
                "net_benefit_usd": _r2(write_off - f_usd - d_usd), "lead_time_days": lead,
                "registered_in_dest": registered, "export_control": m["export_control"], "as_of": AS_OF,
            })
    top = max((c["net_benefit_usd"] for c in cands), default=1.0) or 1.0
    for c in cands:
        urgency = 1.0 if c["months_to_expiry"] < 9 else 0.6 if c["months_to_expiry"] < 12 else 0.2
        need = 1.0 if c["dest_days_of_supply"] < 15 else 0.5
        score = 50 * max(0.0, c["net_benefit_usd"]) / top + 30 * urgency + 20 * need
        if not c["registered_in_dest"]:
            score *= 0.4
        c["score"] = round(score, 1)
        src_name, dst_name = LOC[c["source_location"]]["location_name"], LOC[c["dest_location"]]["location_name"]
        parts = [f"{src_name} holds {c['source_days_of_supply']:.0f} days of supply of {c['sku']} while "
                 f"{dst_name} is at {c['dest_days_of_supply']:.0f} days."]
        if c["months_to_expiry"] < 9:
            parts.append(f"The earliest batch at the source expires in {c['months_to_expiry']:.1f} months.")
        parts.append(f"Moving {c['transferable_units']:,} units avoids an estimated ${c['write_off_avoided_usd']:,.0f} write-off "
                     f"for ${c['freight_est_usd'] + c['duty_est_usd']:,.0f} freight and duty.")
        if not c["registered_in_dest"]:
            parts.append(f"Not registered in {LOC[c['dest_location']]['country']} — Trade review will block it.")
        if c["export_control"] != "EAR99":
            parts.append(f"Export class {c['export_control']} — needs a trade-controls check.")
        c["rationale"] = " ".join(parts)
    cands.sort(key=lambda c: (-c["score"], c["sku"], c["source_location"], c["dest_location"]))
    for i, c in enumerate(cands, start=1):
        c["opportunity_id"] = f"OPP-{i:04d}"
    return cands


def _gold_lanes(opps: list[dict]) -> list[dict]:
    agg: dict[tuple[str, str], dict] = {}
    for o in opps:
        k = (o["source_region"], o["dest_region"])
        a = agg.setdefault(k, {"lane": f"{k[0]}→{k[1]}", "source_region": k[0], "dest_region": k[1], "opportunities": 0,
                               "value_usd": 0.0, "net_benefit_usd": 0.0, "lead_time_days": LANE_COST[k][2]})
        a["opportunities"] += 1
        a["value_usd"] += o["value_usd"]
        a["net_benefit_usd"] += o["net_benefit_usd"]
    rows = list(agg.values())
    for r in rows:
        r["value_usd"], r["net_benefit_usd"] = _r2(r["value_usd"]), _r2(r["net_benefit_usd"])
    rows.sort(key=lambda r: -r["value_usd"])
    return rows


def _percentile(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    pos = (len(s) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


def _gold_cycle(silver_hist: list[dict]) -> list[dict]:
    by_month: dict[dt.date, list[dict]] = defaultdict(list)
    for h in silver_hist:
        by_month[h["month"]].append(h)
    rows = []
    for month in sorted(by_month):
        hs = by_month[month]
        n = len(hs)
        rows.append({
            "month": month, "requests": n,
            "avg_cycle_days": _r2(sum(h["cycle_days"] for h in hs) / n),
            "p90_cycle_days": _r2(_percentile([h["cycle_days"] for h in hs], 0.9)),
            "avg_finance_days": _r2(sum(h["finance_days"] for h in hs) / n),
            "avg_trade_days": _r2(sum(h["trade_days"] for h in hs) / n),
            "avg_ibp_days": _r2(sum(h["ibp_days"] for h in hs) / n),
            "misroute_rate": round(sum(1 for h in hs if h["misrouted"]) / n, 4),
            "misroute_delay_days": _r2(sum(h["misroute_delay_days"] for h in hs)),
            "expired_value_usd": _r2(sum(h["value_usd"] for h in hs if h["outcome"] == "EXPIRED_WHILE_WAITING")),
        })
    return rows


def _gold_misroutes(silver_hist: list[dict]) -> list[dict]:
    agg: dict[tuple[str, str], list[float]] = defaultdict(list)
    for h in silver_hist:
        if h["misrouted"]:
            agg[(h["misroute_stage"], h["misroute_cause"])].append(h["misroute_delay_days"])
    total = sum(len(v) for v in agg.values()) or 1
    rows = [{"stage": s, "cause": c, "misroutes": len(v), "share": round(len(v) / total, 4),
             "avg_delay_days": _r2(sum(v) / len(v))} for (s, c), v in agg.items()]
    rows.sort(key=lambda r: (-r["misroutes"], r["stage"], r["cause"]))
    return rows


# ------------------------------------------------------------------------------------------------ build

def build(seed: int = SEED) -> dict[str, list[dict]]:
    rng = random.Random(seed)
    materials = _materials(rng)
    plan = _stocking(rng, materials)
    inventory = _inventory(rng, materials, plan)
    forecast = _forecast(rng, plan)
    registrations = _registrations(rng, materials)
    history = _history(rng, materials)
    positions = _silver_positions(materials, inventory, forecast)
    silver_hist = _silver_history(history)
    opps = _gold_opportunities(positions, materials, registrations)
    return {
        "bronze_location_master": [dict(x) for x in LOCATIONS],
        "bronze_material_master": materials,
        "bronze_inventory_snapshot": inventory,
        "bronze_demand_forecast": forecast,
        "bronze_product_registration": registrations,
        "bronze_lane_cost": _lane_cost(),
        "bronze_transfer_history": history,
        "silver_inventory_position": positions,
        "silver_transfer_history": silver_hist,
        "gold_excess_position": _gold_excess(positions, materials),
        "gold_transfer_opportunity": opps,
        "gold_lane_summary": _gold_lanes(opps),
        "gold_cycle_time_monthly": _gold_cycle(silver_hist),
        "gold_misroute_causes": _gold_misroutes(silver_hist),
    }


def summary(tables: dict[str, list[dict]]) -> str:
    lines = [f"{name:32s} {len(rows):6d} rows" for name, rows in tables.items()]
    opps = tables["gold_transfer_opportunity"]
    ex = tables["gold_excess_position"]
    cyc = tables["gold_cycle_time_monthly"]
    reqs = sum(r["requests"] for r in cyc)
    avg = sum(r["avg_cycle_days"] * r["requests"] for r in cyc) / max(1, reqs)
    mis = sum(r["misroute_rate"] * r["requests"] for r in cyc) / max(1, reqs)
    lines += [
        f"excess value            ${sum(r['excess_value_usd'] for r in ex):,.0f}",
        f"opportunity value       ${sum(o['value_usd'] for o in opps):,.0f}  net benefit ${sum(o['net_benefit_usd'] for o in opps):,.0f}",
        f"NA→EMEA opportunities   {sum(1 for o in opps if o['source_region'] == 'NA' and o['dest_region'] == 'EMEA')}",
        f"unregistered dest       {sum(1 for o in opps if not o['registered_in_dest'])}",
        f"expiry < 9 months       {sum(1 for o in opps if o['months_to_expiry'] < 9)}",
        f"legacy requests         {reqs}  avg cycle {avg:.2f} d  misroute rate {mis:.1%}",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--summary", action="store_true")
    args = ap.parse_args()
    print(summary(build()))
