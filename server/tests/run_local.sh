#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ "${1:-}" != "--prepare-sql" ]]; then
    cargo test --locked --manifest-path server/Cargo.toml --test postgres_queries
fi
name="t2-online-test-pg-$$"
trap 'docker stop "$name" >/dev/null 2>&1 || true' EXIT
docker run --rm -d --name "$name" -p 127.0.0.1::5432 \
    -e POSTGRES_DB=t2_online_queue_test -e POSTGRES_PASSWORD=t2-online-local postgres:17.6-alpine >/dev/null
for n in {1..30}; do
    if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
    sleep 1
done
port=$(docker port "$name" 5432/tcp | cut -d: -f2)
export T2_GAME_TEST_DATABASE_URL="postgresql://postgres:t2-online-local@127.0.0.1:$port/t2_online_queue_test"
if [[ "${1:-}" == "--prepare-sql" ]]; then
    T2_PREPARE_SQL_CATALOG=1 cargo test --locked --manifest-path server/Cargo.toml \
        --test postgres_queries -- --ignored --nocapture
    exit
fi
if [[ "${1:-}" != "--compare-activity" && "${1:-}" != "--compare-plans" ]]; then
    cargo test --locked --manifest-path server/Cargo.toml --test postgres_queries -- --ignored --nocapture
fi
python=${T2_TEST_PYTHON:-python3}
T2_GAME_TEST_BINARY=$(cargo build --locked --manifest-path server/Cargo.toml --bin t2-server \
    --message-format=json-render-diagnostics | "$python" -c '
import json, sys
paths = [event["executable"] for event in map(json.loads, sys.stdin)
         if event.get("executable") and event["target"]["name"] == "t2-server"]
binary, = paths
print(binary)')
export T2_GAME_TEST_BINARY
if [[ "${1:-}" == "--compare-plans" ]]; then
    "$python" server/tests/plan_read_comparison.py "${2:?expected baseline t2-server binary}"
    exit
fi
if [[ "${1:-}" == "--compare-activity" ]]; then
    "$python" server/tests/account_activity_pagination.py "${2:?expected baseline t2-server binary}"
    exit
fi
cargo test --locked --manifest-path server/Cargo.toml --test postgres_queue -- --ignored
"$python" server/tests/online_flow.py
