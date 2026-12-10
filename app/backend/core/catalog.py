"""Table catalog — the column contract of every lakehouse table, loaded from the shipped ``model/lakehouse.yml``.

The reader uses it to validate filter/order columns, to project every tier onto the same columns and to coerce
values to the same primitive types (Lakebase serving, the warehouse and the snapshot answer identically); the
data-model payload uses it for the ER explorer.
"""
from __future__ import annotations

import functools
from dataclasses import dataclass
from typing import Literal

import yaml

from backend.core.config import MODEL_DIR

Layer = Literal["bronze", "silver", "gold"]
LAYERS: tuple[Layer, ...] = ("bronze", "silver", "gold")


@dataclass(frozen=True)
class TableSpec:
    name: str
    layer: Layer
    columns: dict[str, str]              # column → Spark SQL type (ordered)
    comments: dict[str, str]             # column → comment
    pk: tuple[str, ...]
    serve: bool                          # also a Lakebase SNAPSHOT synced table (serving schema)
    comment: str = ""
    domain: str = ""

    def has(self, column: str) -> bool:
        return column in self.columns


@functools.lru_cache(maxsize=1)
def lakehouse_doc() -> dict:
    with open(MODEL_DIR / "lakehouse.yml", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


@functools.lru_cache(maxsize=1)
def tables() -> dict[str, TableSpec]:
    doc = lakehouse_doc()
    out: dict[str, TableSpec] = {}
    for layer in LAYERS:
        for name, t in (doc.get(layer) or {}).items():
            cols = {str(c[0]): str(c[1]).upper() for c in t.get("columns") or []}
            comments = {str(c[0]): str(c[2]) if len(c) > 2 else "" for c in t.get("columns") or []}
            out[name] = TableSpec(name=name, layer=layer, columns=cols, comments=comments,
                                  pk=tuple(t.get("pk") or ()), serve=bool(t.get("serve")),
                                  comment=str(t.get("comment") or ""), domain=str(t.get("domain") or ""))
    return out


def spec(table: str) -> TableSpec:
    try:
        return tables()[table]
    except KeyError:
        raise ValueError(f"unknown table {table!r} (not in model/lakehouse.yml)") from None


def gold_tables() -> list[str]:
    return [t for t, s in tables().items() if s.layer == "gold"]


def serving_tables() -> list[str]:
    return [t for t, s in tables().items() if s.serve]


def as_of() -> str | None:
    value = lakehouse_doc().get("as_of")
    return str(value) if value else None
