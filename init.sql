-- Dijalankan otomatis di setiap shard (skema identik di semua node)

-- Di-SHARD (hash customer_id). customers & accounts & orders memakai kunci yang sama
-- sehingga satu pelanggan selalu berada di satu shard (co-location -> JOIN tetap lokal).
CREATE TABLE customers (
  id     INT PRIMARY KEY,
  name   TEXT NOT NULL,
  region TEXT
);
CREATE TABLE accounts (
  customer_id INT PRIMARY KEY,
  balance     NUMERIC NOT NULL CHECK (balance >= 0)
);
CREATE TABLE orders (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),  -- UUID: tidak bentrok antar shard
  customer_id INT NOT NULL,
  product_id  INT NOT NULL,
  qty         INT NOT NULL CHECK (qty > 0),
  total       NUMERIC NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX orders_customer_idx ON orders (customer_id);

-- DIREPLIKASI PENUH (tabel referensi, kecil, sering dibaca/di-JOIN)
CREATE TABLE products (
  id    INT PRIMARY KEY,
  name  TEXT NOT NULL,
  price NUMERIC NOT NULL CHECK (price >= 0)
);

-- Log keputusan koordinator 2PC (dipakai hanya di shard pertama yang aktif).
-- Keputusan COMMIT harus tercatat DURABLE sebelum fase 2 dimulai.
CREATE TABLE tx_log (
  gid        TEXT PRIMARY KEY,
  decision   TEXT NOT NULL CHECK (decision IN ('COMMIT','ABORT')),
  created_at TIMESTAMPTZ DEFAULT now()
);
