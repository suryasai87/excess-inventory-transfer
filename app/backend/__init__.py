"""Excess Inventory Transfer — FastAPI backend.

Importable as ``backend`` (``app/app.py`` puts ``app/`` on ``sys.path``). Sub-packages:

* ``backend.core``        settings, identity (+ act-as personas), errors, Lakebase pools, warehouse client,
                          read tiers, audit trail, roles and migrations
* ``backend.domain``      routing engine, workflow state machine, comments, waves, seed, insights, brief
* ``backend.governance``  admin delegation, Where-it-runs resources, the data-model (ER) payload
* ``backend.routers``     the HTTP API (``/api/*``)
* ``backend.data``        the shipped snapshot tier (``data/snapshot/<table>.json``)
* ``backend.model``       copies of model/lakehouse.yml + model/workflow_seed.yml (Apps ship only ``app/``)
"""

__version__ = "1.0.0"
