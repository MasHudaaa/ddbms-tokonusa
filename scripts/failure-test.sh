#!/usr/bin/env bash
# Uji kegagalan node + 2PC. Jalankan setelah: docker compose up -d --wait && node seed.js 3 && node server.js
# Output disimpan di results/failure-test.log (bahan analisis CAP/PACELC)
set -uo pipefail
cd "$(dirname "$0")/.."
API=http://localhost:3000
OUT=results/failure-test.log
: > "$OUT"
say() { echo -e "$*" | tee -a "$OUT"; }
get() { # method url [json]
  local code; code=$(curl -s -o /tmp/tn_body -w '%{http_code}' --max-time 8 -X "$1" -H 'Content-Type: application/json' ${3:+-d "$3"} "$API$2")
  say "  [$code] $1 $2 ${3:-}\n        $(head -c 260 /tmp/tn_body)"
}
# cari id pelanggan di shard berbeda dari hasil /customers/:id
shard_of() { curl -s "$API/customers/$1" | node -pe 'JSON.parse(require("fs").readFileSync(0)).shard'; }
A=1; B=2
while [ "$(shard_of $A)" = "$(shard_of $B)" ]; do B=$((B+1)); done
C=$((B+1)); while [ "$(shard_of $C)" != "$(shard_of $A)" ]; do C=$((C+1)); done
say "Pelanggan uji: A=$A ($(shard_of $A)) B=$B ($(shard_of $B))  C=$C ($(shard_of $C), satu shard dengan A)"

say "\n### 1. KONDISI NORMAL"
get GET /customers/$A; get GET "/customers?limit=3"; get GET /total-balance; get GET /products
get POST /transfer "{\"from_id\":$A,\"to_id\":$B,\"amount\":1000}"

T=1; while [ "$(shard_of $T)" != "shard3" ]; do T=$((T+1)); done   # pelanggan milik shard3
say "\n### 2. MATIKAN shard3 (simulasi node crash / partisi)"
docker compose stop shard3 >/dev/null; sleep 2
for id in 1 2 3 4 5 6; do get GET /customers/$id; done
get GET "/customers?limit=5"; get GET "/customers?limit=5&strict=1"
get GET /total-balance; get GET "/total-balance?strict=1"
get GET /products; get GET /products
get POST /products '{"id":999,"name":"Produk Baru","price":5000}'
get GET /health

say "\n### 3. TRANSFER LINTAS SHARD saat shard3 mati -> harus ABORT, saldo tidak berubah"
get POST /transfer "{\"from_id\":$A,\"to_id\":$T,\"amount\":500}"

say "\n### 4. NYALAKAN shard3 kembali"
docker compose start shard3 >/dev/null; sleep 4
get GET /health; get GET /total-balance

say "\n### 5. KOORDINATOR 2PC MATI SETELAH PREPARE (sebelum keputusan) -> in-doubt, presumed abort"
get POST /transfer "{\"from_id\":$A,\"to_id\":$B,\"amount\":2000,\"crash\":\"before-decision\"}"
get GET /in-doubt
say "  (transfer baru pada akun yang sama akan tertahan lock_timeout 2s = BLOCKING 2PC)"
get POST /transfer "{\"from_id\":$A,\"to_id\":$B,\"amount\":1,\"crash\":\"\"}"
get POST /recover; get GET /in-doubt

say "\n### 6. KOORDINATOR MATI SETELAH MENCATAT COMMIT -> recovery harus COMMIT"
get POST /transfer "{\"from_id\":$A,\"to_id\":$B,\"amount\":3000,\"crash\":\"after-decision\"}"
get GET /in-doubt
get POST /recover; get GET /in-doubt; get GET /total-balance
say "\nSelesai. Log: $OUT"
