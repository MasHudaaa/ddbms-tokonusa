#!/usr/bin/env bash
# Benchmark konfigurasi 1, 2, 3 shard dengan autocannon (-c 20 -d 15), hasil di results/
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p results/raw
docker compose up -d --wait

for N in 1 2 3; do
  echo "=============== KONFIGURASI ${N} SHARD ==============="
  node seed.js "$N" 1000
  ACTIVE_SHARDS=$N PORT=3000 node server.js > "results/server-${N}.log" 2>&1 &
  PID=$!
  for _ in $(seq 1 30); do curl -sf localhost:3000/health >/dev/null && break; sleep 1; done

  curl -s localhost:3000/customers/7 >/dev/null   # warm-up
  for pair in "customer_by_id:/customers/7" "customers_scatter:/customers" "products:/products"; do
    name=${pair%%:*}; path=${pair#*:}
    echo "--- ${N} shard | ${path}"
    npx autocannon -c 20 -d 15 -j "http://localhost:3000${path}" > "results/raw/${N}shard_${name}.json" 2>/dev/null
  done
  kill $PID; wait $PID 2>/dev/null || true
done

node scripts/summarize.js
