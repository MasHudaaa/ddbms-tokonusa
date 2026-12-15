| Skenario | Shard | Requests/sec | Latensi rata-rata (ms) | Latensi p99 (ms) | Non-2xx |
|---|---|---|---|---|---|
| GET /customers/7 (1 shard) | 1 | 6783 | 2.38 | 12 | 0 |
| GET /customers/7 (1 shard) | 2 | 11151 | 1.23 | 3 | 0 |
| GET /customers/7 (1 shard) | 3 | 10815 | 1.27 | 2 | 0 |
| GET /customers (scatter-gather) | 1 | 1998 | 9.51 | 21 | 0 |
| GET /customers (scatter-gather) | 2 | 3977 | 4.52 | 7 | 0 |
| GET /customers (scatter-gather) | 3 | 2784 | 6.69 | 9 | 0 |
| GET /products (replika) | 1 | 10446 | 1.34 | 2 | 0 |
| GET /products (replika) | 2 | 11275 | 1.19 | 2 | 0 |
| GET /products (replika) | 3 | 10818 | 1.26 | 2 | 0 |
