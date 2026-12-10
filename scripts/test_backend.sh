#!/usr/bin/env bash
# Backend tests (offline). A throwaway local PostgreSQL 15 cluster (Homebrew postgresql@15, or EIT_TEST_PG_BIN)
# runs the real-Postgres tests — migrations, seed, FOR UPDATE, partial UNIQUE indexes, triggers; without the
# binaries those tests skip. Nothing touches the workspace: the SDK client, warehouse and LLM are faked.
#
#   scripts/test_backend.sh                 the whole suite (tests/backend)
#   scripts/test_backend.sh -k workflow     any pytest arguments
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
exec uv run -q --no-project --python 3.11 \
  --with-requirements app/requirements.txt --with pytest --with httpx \
  python -m pytest tests/backend -q -p no:cacheprovider -W ignore::DeprecationWarning "$@"
