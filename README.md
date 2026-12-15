# TokoNusa - Aplikasi E-commerce di atas Database Terdistribusi

Node.js (Express) + 3 shard PostgreSQL via Docker Compose. Fitur: hash sharding, replikasi tabel referensi, query satu shard, scatter-gather, agregasi lintas shard, transaksi lintas shard 2PC dengan recovery, uji kegagalan node, dan benchmark autocannon.

Desain, justifikasi, dan analisis CAP/PACELC: lihat [DESIGN.md](DESIGN.md).

## Prasyarat
Docker + Docker Compose v2, Node.js 18+ (diuji pada Node 22), koneksi internet untuk `npm install`.

## Cara menjalankan

```bash
npm install
docker compose up -d --wait          # 3 PostgreSQL: 5433, 5434, 5435
node seed.js 3                       # isi 1000 pelanggan + 20 produk (arg: jumlah shard)
node server.js                       # http://localhost:3000  (UI sederhana di /)
```
Pilih jumlah shard yang dipakai aplikasi: `ACTIVE_SHARDS=2 node server.js` (jalankan `node seed.js 2` dulu).

## Endpoint

| Endpoint | Fungsi |
|---|---|
| `GET /customers/:id` | Query satu shard |
| `GET /customers?limit=100[&strict=1]` | Scatter-gather |
| `GET /total-balance[?strict=1]` | Agregasi lintas shard (map/reduce) |
| `GET /products` | Baca replika + failover |
| `POST /products` | Tulis ke semua replika (2PC) |
| `POST /customers`, `POST /orders` | Transaksi lokal satu shard |
| `POST /transfer` `{from_id,to_id,amount,crash?}` | Lokal atau 2PC. `crash`: `before-decision` / `after-decision` |
| `GET /in-doubt`, `POST /recover` | Lihat dan selesaikan transaksi in-doubt |
| `GET /stats`, `GET /health` | Sebaran data dan status node |

Contoh:
```bash
curl localhost:3000/customers/7
curl -X POST localhost:3000/transfer -H 'Content-Type: application/json' -d '{"from_id":1,"to_id":2,"amount":1000}'
```

## Uji kegagalan (poin 5)
```bash
node server.js &            # server harus jalan
npm run failure-test   # hasil: results/failure-test.log
```
Skrip mematikan `shard3`, menguji tiap endpoint, mencoba transfer lintas shard, menyalakan kembali, lalu mensimulasikan koordinator 2PC mati dan menjalankan recovery.

## Benchmark (poin 6-7)
```bash
npm run bench
```
Untuk konfigurasi 1, 2, 3 shard, skrip melakukan seed ulang, menjalankan server, lalu:
```
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```
JSON mentah tersimpan di `results/raw/`, tabel ringkasan (requests/sec, latensi rata-rata, p99) di `results/summary.md`. Tempel tabel itu ke laporan. Tutup aplikasi berat lain saat benchmark, karena semua shard berbagi satu mesin.

## Struktur
```
docker-compose.yml  init.sql  common.js (routing hash)  server.js  seed.js
public/index.html   scripts/{benchmark.js,failure-test.js,summarize.js}   results/
```

## Berhenti / reset
`docker compose down -v` (menghapus semua data).
