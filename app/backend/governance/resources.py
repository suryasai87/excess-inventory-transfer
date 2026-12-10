"""Where it runs — deep links to every resource this deployment runs on, built at request time from the injected
settings (``EIT_*``) and ``DATABRICKS_HOST``. Nothing is hard-coded, so another workspace gets its own links. A link
opens with the viewer's own permissions; without a resolvable host the items are listed without links. Never fails.
"""
from __future__ import annotations

from typing import Any, Callable
from urllib.parse import quote

from backend.core.config import get_settings, workspace_host
from backend.core import catalog


def _item(label: str, value: Any, url: str | None = None) -> dict[str, Any] | None:
    if value in (None, ""):
        return None
    return {"label": label, "value": str(value), "url": url}


def groups() -> dict[str, Any]:
    s = get_settings()
    host = workspace_host()
    link: Callable[[str], str | None] = (lambda p: f"{host}{p}") if host else (lambda p: None)
    p = quote(s.lakebase_project or "", safe="")
    out: list[dict] = []

    def group(title: str, *items: dict | None) -> None:
        kept = [i for i in items if i]
        if kept:
            out.append({"title": title, "items": kept})

    served = catalog.serving_tables()
    group("Lakebase (operational store)",
          _item("Project", s.lakebase_project or None, link(f"/lakebase/projects/{p}") if p else None),
          _item("Branch", f"{s.lakebase_branch} · endpoint {s.lakebase_endpoint}",
                link(f"/lakebase/projects/{p}/branches/{quote(s.lakebase_branch, safe='')}") if p else None),
          _item("Database", s.lakebase_database),
          _item("App schema (workflow system of record)", s.app_schema),
          _item("Serving schema (synced gold, read-only)", f"{s.serving_schema} · {len(served)} SNAPSHOT synced tables"))
    uc = f"{s.catalog}.{s.schema}" if s.catalog else None
    group("Unity Catalog (lakehouse)",
          _item("Catalog", s.catalog or None, link(f"/explore/data/{quote(s.catalog, safe='')}") if s.catalog else None),
          _item("Medallion schema (bronze → silver → gold)", uc,
                link(f"/explore/data/{quote(s.catalog, safe='')}/{quote(s.schema, safe='')}") if uc else None),
          _item("Serving schema (Lakebase synced tables)", f"{s.catalog}.{s.serving_schema}" if s.catalog else None,
                link(f"/explore/data/{quote(s.catalog, safe='')}/{quote(s.serving_schema, safe='')}") if s.catalog else None))
    group("Jobs",
          _item("Setup job (lakehouse build → Lakebase sync → grants)",
                f"{s.app_name}-setup" + ("" if s.setup_job_id else " (id not configured)"),
                link(f"/jobs/{quote(s.setup_job_id, safe='')}") if s.setup_job_id else None))
    group("Compute",
          _item("Databricks App", s.app_name, link(f"/apps/{quote(s.app_name, safe='')}")),
          _item("SQL warehouse (warehouse read tier)", s.warehouse_id or None,
                link(f"/sql/warehouses/{quote(s.warehouse_id, safe='')}") if s.warehouse_id else None))
    group("AI",
          _item("Approver brief model", s.llm_endpoint + ("" if s.ai_enabled else " (AI switched off — rules brief)"),
                link(f"/ml/endpoints/{quote(s.llm_endpoint, safe='')}") if s.llm_endpoint else None))
    group("SAP",
          _item("Execution connector", "SAP S/4HANA (simulated) — STO numbers and goods movements are generated "
                                       "in the app schema; no SAP system is called"))
    return {"groups": out}
