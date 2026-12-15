| Skenario | Shard | Requests/sec | Latensi rata-rata (ms) | Latensi p99 (ms) | Non-2xx |
|---|---|---|---|---|---|
| GET /customers/7 (1 shard) | 1 | 11515 | 1.16 | 2 | 0 |
| GET /customers/7 (1 shard) | 2 | 11623 | 1.15 | 2 | 0 |
| GET /customers/7 (1 shard) | 3 | 6174 | 2.74 | 5 | 0 |
| GET /customers (scatter-gather) | 1 | 6153 | 2.78 | 4 | 0 |
| GET /customers (scatter-gather) | 2 | 4044 | 4.44 | 6 | 0 |
| GET /customers (scatter-gather) | 3 | 1789 | 10.69 | 15 | 0 |
| GET /products (replika) | 1 | 11431 | 1.16 | 2 | 0 |
| GET /products (replika) | 2 | 10449 | 1.34 | 2 | 0 |
| GET /products (replika) | 3 | 8594 | 1.79 | 4 | 0 |
