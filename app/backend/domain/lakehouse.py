"""Gold (lakehouse) views — opportunities, excess, lanes, the legacy baseline and reference locations — all read
through the tiered reader (Lakebase serving → warehouse → snapshot), plus the costing used for manual requests."""
from __future__ import annotations

import statistics
from typing import Any

from backend.core import reader
from backend.core.reader import ReadResult
from backend.domain import reference as ref

OPP = "gold_transfer_opportunity"
EXCESS = "gold_excess_position"
LANES = "gold_lane_summary"
CYCLE = "gold_cycle_time_monthly"
CAUSES = "gold_misroute_causes"


def _contains(row: dict, q: str, cols: tuple[str, ...]) -> bool:
    q = q.lower()
    return any(q in str(row.get(c) or "").lower() for c in cols)


def opportunities_all() -> ReadResult:
    return reader.read_table(OPP, order_by="score desc, opportunity_id asc")


def opportunity(opportunity_id: str | None) -> tuple[dict | None, ReadResult | None]:
    if not opportunity_id:
        return None, None
    res = opportunities_all()
    for r in res.rows:
        if r.get("opportunity_id") == opportunity_id:
            return r, res
    return None, res


def opportunity_rows(res: ReadResult, franchise: str | None = None, source_region: str | None = None,
                     dest_region: str | None = None, q: str | None = None) -> list[dict]:
    rows = res.rows
    if franchise:
        rows = [r for r in rows if r.get("franchise") == franchise]
    if source_region:
        rows = [r for r in rows if r.get("source_region") == source_region]
    if dest_region:
        rows = [r for r in rows if r.get("dest_region") == dest_region]
    if q:
        rows = [r for r in rows if _contains(r, q, ("opportunity_id", "sku", "product_name", "source_location",
                                                    "dest_location", "franchise", "product_family", "rationale"))]
    return rows


def opportunity_totals(rows: list[dict]) -> dict[str, Any]:
    return {"count": len(rows), "value_usd": round(sum(r.get("value_usd") or 0 for r in rows), 2),
            "net_benefit_usd": round(sum(r.get("net_benefit_usd") or 0 for r in rows), 2),
            "write_off_avoided_usd": round(sum(r.get("write_off_avoided_usd") or 0 for r in rows), 2)}


def excess_view(franchise: str | None, region: str | None, risk: str | None, limit: int | None,
                q: str | None = None) -> tuple[dict, ReadResult]:
    res = reader.read_table(EXCESS, order_by="excess_value_usd desc, position_id asc")
    rows = res.rows
    if q:
        rows = [r for r in rows if _contains(r, q, ("sku", "product_name", "location_id", "location_name",
                                                    "product_family", "franchise"))]
    if franchise:
        rows = [r for r in rows if r.get("franchise") == franchise]
    if region:
        rows = [r for r in rows if r.get("region") == region]
    if risk:
        rows = [r for r in rows if r.get("risk_bucket") == risk]
    totals = {"positions": len(rows), "excess_value_usd": round(sum(r.get("excess_value_usd") or 0 for r in rows), 2),
              "expiry_risk_value_usd": round(sum(r.get("excess_value_usd") or 0 for r in rows
                                                 if r.get("risk_bucket") == "EXPIRY_RISK"), 2)}
    return {"rows": rows[: limit] if limit else rows, "totals": totals}, res


def target_dos_by_sku() -> dict[str, int]:
    """Target days of supply per SKU (a material attribute, carried on every gold excess position)."""
    out: dict[str, int] = {}
    for r in reader.read_table(EXCESS).rows:
        if r.get("sku") and r.get("target_dos_days") is not None:
            out.setdefault(r["sku"], int(r["target_dos_days"]))
    return out


def lanes_view() -> tuple[list[dict], ReadResult]:
    res = reader.read_table(LANES, order_by="value_usd desc, lane asc")
    return res.rows, res


def baseline_view() -> tuple[dict, ReadResult]:
    m = reader.read_table(CYCLE, order_by="month asc")
    c = reader.read_table(CAUSES, order_by="misroutes desc, stage asc, cause asc")
    monthly = m.rows
    n = sum(r.get("requests") or 0 for r in monthly)

    def wavg(col: str) -> float:
        if not n:
            return 0.0
        return round(sum((r.get(col) or 0) * (r.get("requests") or 0) for r in monthly) / n, 2)

    summary = {"requests": int(n), "avg_cycle_days": wavg("avg_cycle_days"), "p90_cycle_days": wavg("p90_cycle_days"),
               "misroute_rate": round(wavg("misroute_rate"), 4),
               "misroute_delay_days": round(sum(r.get("misroute_delay_days") or 0 for r in monthly), 2),
               "expired_value_usd": round(sum(r.get("expired_value_usd") or 0 for r in monthly), 2)}
    return {"monthly": monthly, "causes": c.rows, "summary": summary}, reader.combine(m, c)


def reference_view() -> tuple[dict, ReadResult]:
    ex = reader.read_table(EXCESS)
    op = opportunities_all()
    locs: dict[str, dict] = {}
    for r in ex.rows:
        lid = r.get("location_id")
        if lid and lid not in locs:
            locs[lid] = {"location_id": lid, "location_name": r.get("location_name") or lid,
                         "country": lid.split("-")[0], "region": r.get("region")}
    for r in op.rows:
        for side in ("source", "dest"):
            lid = r.get(f"{side}_location")
            if lid and lid not in locs:
                locs[lid] = {"location_id": lid, "location_name": lid, "country": lid.split("-")[0],
                             "region": r.get(f"{side}_region")}
    franchises = list(ref.franchise_order())
    for r in ex.rows + op.rows:
        f = r.get("franchise")
        if f and f not in franchises:
            franchises.append(f)
    regions = [x for x in ref.REGION_ORDER]
    for loc in locs.values():
        if loc["region"] and loc["region"] not in regions:
            regions.append(loc["region"])
    region_rank = {r: i for i, r in enumerate(regions)}
    data = {"company": ref.company(), "email_domain": ref.email_domain(), "stages": ref.stages(),
            "franchises": franchises, "regions": regions,
            "locations": sorted(locs.values(), key=lambda x: (region_rank.get(x["region"], 99), x["location_id"])),
            "reroute_reasons": list(ref.REROUTE_REASONS), "priorities": list(ref.PRIORITIES)}
    return data, reader.combine(ex, op)


def locations() -> dict[str, dict]:
    data, _ = reference_view()
    return {loc["location_id"]: loc for loc in data["locations"]}


# ---------------------------------------------------------------------------------------------- manual costing

def write_off_share(months_to_expiry: float | None, days_of_supply: float | None) -> float:
    """Share of the goods value written off if the stock stays put (same rule the gold opportunity uses)."""
    if months_to_expiry is not None and months_to_expiry < 9:
        return 0.8
    if days_of_supply is not None and days_of_supply > 270:
        return 0.45
    return 0.22


def manual_costing(sku: str, source_location: str, dest_location: str, quantity: int) -> tuple[dict | None, list[ReadResult]]:
    """Product + cost fields for a manual request from gold excess / opportunity data (snapshot as last resort).
    Returns None when the SKU is unknown."""
    ex = reader.read_table(EXCESS)
    op = opportunities_all()
    rows = [r for r in ex.rows if r.get("sku") == sku]
    opp_rows = [r for r in op.rows if r.get("sku") == sku]
    if not rows and not opp_rows:
        return None, [ex, op]
    at_source = next((r for r in rows if r.get("location_id") == source_location), None)
    base = at_source or (rows[0] if rows else None)
    product = base or opp_rows[0]
    if at_source and (at_source.get("excess_units") or 0) > 0:
        unit_cost = (at_source.get("excess_value_usd") or 0) / at_source["excess_units"]
    elif opp_rows:
        unit_cost = opp_rows[0].get("unit_cost_usd") or 0
    elif base and (base.get("excess_units") or 0) > 0:
        unit_cost = (base.get("excess_value_usd") or 0) / base["excess_units"]
    else:
        unit_cost = 0.0
    locs = locations()
    src_region = (locs.get(source_location) or {}).get("region")
    dst_region = (locs.get(dest_location) or {}).get("region")
    lane = [r for r in op.rows if r.get("source_region") == src_region and r.get("dest_region") == dst_region
            and (r.get("value_usd") or 0) > 0]
    pool = lane or [r for r in op.rows if (r.get("value_usd") or 0) > 0]
    freight_pct = statistics.median([r["freight_est_usd"] / r["value_usd"] for r in pool]) if pool else 0.0
    duty_pct = statistics.median([r["duty_est_usd"] / r["value_usd"] for r in pool]) if pool else 0.0
    value = round(unit_cost * quantity, 2)
    months = at_source.get("months_to_expiry") if at_source else None
    dos = at_source.get("days_of_supply") if at_source else None
    write_off = round(value * write_off_share(months, dos), 2) if at_source else 0.0
    freight, duty = round(value * freight_pct, 2), round(value * duty_pct, 2)
    dest_country = dest_location.split("-")[0]
    registered = True
    for r in opp_rows:
        if str(r.get("dest_location", "")).split("-")[0] == dest_country and r.get("registered_in_dest") is False:
            registered = False
    export_control = next((r.get("export_control") for r in opp_rows if r.get("export_control")), "EAR99")
    return {"sku": sku, "product_name": product.get("product_name") or sku, "franchise": product.get("franchise"),
            "product_family": product.get("product_family") or "", "source_region": src_region,
            "dest_region": dst_region, "unit_cost_usd": round(unit_cost, 2), "value_usd": value,
            "freight_est_usd": freight, "duty_est_usd": duty, "write_off_avoided_usd": write_off,
            "net_benefit_usd": round(write_off - freight - duty, 2), "months_to_expiry": months,
            "registered_in_dest": registered, "export_control": export_control,
            "lane_note": "lane cost from gold opportunities on the same lane" if lane else
            "lane cost from the median of all gold opportunities (no opportunity on this lane)"}, [ex, op]
