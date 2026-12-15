# Desain & Analisis - TokoNusa (e-commerce terdistribusi)

## 1. Arsitektur

```
Browser/autocannon --> Express API (router + scatter-gather + koordinator 2PC)
                          |-- shard1 (PostgreSQL :5433)  <- juga menyimpan tx_log
                          |-- shard2 (PostgreSQL :5434)
                          |-- shard3 (PostgreSQL :5435)
```
Lapisan aplikasi berperan sebagai DDBMS ringan (transparansi lokasi dilakukan router). Variabel `ACTIVE_SHARDS=1|2|3` menentukan berapa shard yang dipakai, agar konfigurasi 1/2/3 shard dapat dibandingkan dengan infrastruktur yang sama.

## 2. Fragmentasi dan alokasi (justifikasi)

| Tabel | Strategi | Kunci | Alasan |
|---|---|---|---|
| customers | Fragmentasi horizontal, **hash sharding** | `id` | Besar dan tumbuh cepat. Hash menyebar merata dan tidak hotspot (range akan menumpuk pada ID baru). |
| accounts | Horizontal, hash | `customer_id` | **Co-location**: akun selalu satu shard dengan pelanggannya, sehingga JOIN customers-accounts tetap lokal. |
| orders | Horizontal, hash | `customer_id` | Pesanan dibaca per pelanggan (1 shard). Memakai UUID agar ID tidak bentrok antar shard. |
| products | **Replikasi penuh** ke semua shard | - | Kecil, hampir read-only, selalu di-JOIN saat membuat order. Replika lokal menghilangkan JOIN lintas node dan membuat baca bisa di-failover. |
| tx_log | Hanya di shard pertama | `gid` | Log keputusan koordinator 2PC. |

Pemeriksaan tiga aturan kebenaran fragmentasi: **completeness** (setiap pelanggan masuk tepat satu bucket hash), **reconstruction** (`UNION ALL` seluruh shard, ini yang dilakukan scatter-gather), **disjointness** (`shardOf(id)` deterministik, satu baris hanya di satu shard).

Kelemahan yang diterima: `hash mod N` membuat resharding mahal. Jika N berubah, hampir semua kunci pindah (lihat Modul 6, solusinya consistent hashing). Pada benchmark ini data di-seed ulang tiap konfigurasi.

## 3. Jenis query

| Endpoint | Pola | Shard disentuh |
|---|---|---|
| `GET /customers/:id` | Satu shard (shard key diketahui) | 1 |
| `GET /customers` | Scatter-gather + merge-sort (LIMIT dipush ke tiap shard) | N |
| `GET /total-balance` | Agregasi lintas shard: map (SUM/COUNT per shard) lalu reduce (jumlahkan) | N |
| `GET /products` | Baca replika lokal, round-robin + failover | 1 |
| `POST /orders` | Transaksi lokal (JOIN products lokal) | 1 |

## 4. Transaksi lintas shard: 2PC

`POST /transfer` pada dua akun:
- **Satu shard**: transaksi lokal biasa (tanpa 2PC, jauh lebih murah).
- **Beda shard**: 2PC berbasis `PREPARE TRANSACTION` PostgreSQL.

Alur: (1) tiap partisipan menjalankan operasinya lalu `PREPARE TRANSACTION` (vote YES, lock tertahan, tersimpan di WAL). Vote NO terjadi jika `CHECK (balance >= 0)` gagal, akun tidak ada, lock timeout, atau node mati. (2) Koordinator **mencatat keputusan COMMIT ke `tx_log` sebelum fase 2**, lalu `COMMIT PREPARED`. Bila ada NO, semua `ROLLBACK PREPARED`.

### Penanganan kegagalan

| Titik kegagalan | Akibat | Penanganan |
|---|---|---|
| Partisipan mati/NO saat fase 1 | Belum ada keputusan | Koordinator ABORT semua, saldo tidak berubah |
| Koordinator mati setelah PREPARE, **sebelum** log keputusan | Partisipan in-doubt, lock tertahan | `/recover`: tidak ada catatan, maka *presumed abort* (ROLLBACK PREPARED) |
| Koordinator mati **setelah** log COMMIT | Partisipan in-doubt | `/recover`: ada catatan COMMIT, maka COMMIT PREPARED |
| Partisipan mati di fase 2 | Sebagian sudah commit | Dilaporkan `pending`; setelah node hidup `/recover` menyelesaikannya |
| Log koordinator tidak terjangkau saat recovery | Tidak aman menebak | Dibiarkan blocked, ini kelemahan blocking 2PC |

Selama in-doubt, baris akun terkunci. Transfer lain pada akun yang sama gagal setelah `lock_timeout` 2 detik. Ini peragaan nyata sifat **blocking** 2PC.

## 5. Analisis CAP / PACELC per fitur

Asumsi: saat shard mati/terpisah (P), apa yang dipilih tiap fitur?

| Fitur | Saat partisi (CAP) | Saat normal (PELC) | Perilaku yang diuji |
|---|---|---|---|
| `GET /customers/:id` | **CP**: data pemilik hanya ada di satu shard, shard mati maka 503, tidak menjawab data basi | **EC**: sumber tunggal, selalu konsisten | Id milik shard mati dapat 503, id lain tetap 200 |
| `GET /customers` | **AP**: jawab hasil parsial + `partial:true`. `?strict=1` mengubahnya jadi **CP** (503) | **EL**: parsial berarti cepat, strict berarti konsisten | Respons memuat daftar `down` |
| `GET /total-balance` | **AP** (lower bound + peringatan) atau **CP** dengan `strict=1` | **EC**: total harus akurat saat semua hidup | Total turun saat shard mati, ditandai parsial |
| `GET /products` | **AP**: failover ke replika lain, tetap 200 | **EL**: baca lokal tercepat, replika bisa tertinggal sesaat tetapi tabel hampir statis | `failover:true`, `served_by` berganti |
| `POST /products` | **CP**: tulis ke semua replika via 2PC, ada shard mati maka ditolak | **EC**: konsistensi di atas latensi (2PC 2 round-trip) | 503 saat shard mati |
| `POST /orders` | **CP** per shard: shard pemilik mati maka gagal, shard lain normal | **EC**: transaksi ACID lokal | Hanya pelanggan shard mati yang terdampak |
| `POST /transfer` lintas shard | **CP**: ABORT bila partisipan mati, uang tidak hilang/ganda | **EC**: bayar latensi 2PC demi atomisitas | Saldo tidak berubah |
| Koordinator mati | Blocking: konsisten tetapi tidak tersedia pada baris terkait sampai recovery | - | Bagian 5-6 `failure-test.js` |

Kesimpulan: data keuangan (saldo, transfer) memilih **konsistensi** (PC/EC). Data referensi dan tampilan (produk, daftar) memilih **ketersediaan** (PA/EL). Satu aplikasi memadukan keduanya per fitur.

## 6. Hasil yang diharapkan pada benchmark (hipotesis, BUKAN hasil ukur)

- `/customers/7`: hanya menyentuh 1 shard, throughput relatif sama untuk 1/2/3 shard. Penambahan shard tidak mempercepat satu query, tetapi menambah kapasitas total.
- `/customers`: scatter-gather, 3 shard bisa lebih lambat dari 1 shard pada satu mesin karena koneksi, merge, dan latensi terlambat menentukan (tail latency), padahal semua shard berbagi CPU laptop.
- `/products`: dibaca dari replika, throughput bisa naik dengan lebih banyak replika bila CPU DB menjadi batas.

Semua shard pada eksperimen ini berjalan di satu mesin, jadi peningkatan skala sebenarnya tidak terlihat sepenuhnya. Ini batasan yang harus ditulis di laporan.
