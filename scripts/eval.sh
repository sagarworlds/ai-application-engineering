#!/usr/bin/env bash
# Runs the RAG evaluation (eval/) against a real API process.
#
#   scripts/eval.sh                       API + mock provider, started and stopped here. Free and
#                                         deterministic: a regression gate for chunking, retrieval
#                                         and prompt handling. It does NOT measure a real model.
#   EVAL_API=https://... EVAL_TOKEN=... scripts/eval.sh
#                                         Evaluate an API you already run (for example one configured
#                                         with a real provider). Use a tenant dedicated to evaluation.
#
# Extra arguments go to tools/eval/run.mjs (for example --verbose, --report out.json).
# Thresholds: eval/thresholds-mock.json for the mock stack; your own --thresholds <file> takes precedence
# (the runner uses the first occurrence of an option, so caller arguments are passed first).
# Requires: dotnet 10 SDK, node, openssl.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -n "${EVAL_API:-}" ]]; then
  exec node "$ROOT/tools/eval/run.mjs" "$@"
fi

WORK="${TMPDIR:-/tmp}/eka-eval"
API_PORT="${EVAL_API_PORT:-5092}"; MOCK_PORT="${EVAL_MOCK_PORT:-5096}"

# shellcheck source=lib/local-stack.sh
source "$ROOT/scripts/lib/local-stack.sh"

dotnet build "$ROOT" --nologo -v quiet >/dev/null
start_mock "$MOCK_PORT" mock
# The corpus plus questions is about 40 model-backed calls in a minute: lift the per-user limit.
start_api "$API_PORT" "$MOCK_PORT" api RateLimiting__ModelRequestsPerMinute=1000

EVAL_API="http://127.0.0.1:$API_PORT" \
EVAL_TOKEN="$(token "eval-$(openssl rand -hex 4)" evaluator Knowledge.Contributor)" \
  node "$ROOT/tools/eval/run.mjs" "$@" --thresholds "$ROOT/eval/thresholds-mock.json"
