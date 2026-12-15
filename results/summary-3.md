| Skenario | Shard | Requests/sec | Latensi rata-rata (ms) | Latensi p99 (ms) | Non-2xx |
|---|---|---|---|---|---|
| GET /customers/7 (1 shard) | 1 | 12017 | 1.13 | 3 | 0 |
| GET /customers/7 (1 shard) | 2 | 11943 | 1.12 | 2 | 0 |
| GET /customers/7 (1 shard) | 3 | 11288 | 1.19 | 2 | 0 |
| GET /customers (scatter-gather) | 1 | 7121 | 2.27 | 3 | 0 |
| GET /customers (scatter-gather) | 2 | 4032 | 4.45 | 6 | 0 |
| GET /customers (scatter-gather) | 3 | 2889 | 6.42 | 9 | 0 |
| GET /products (replika) | 1 | 12301 | 1.09 | 2 | 0 |
| GET /products (replika) | 2 | 11179 | 1.20 | 2 | 0 |
| GET /products (replika) | 3 | 11005 | 1.23 | 2 | 0 |
