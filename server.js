// TokoNusa - DDBMS ringan di lapisan aplikasi:
// shard router + scatter-gather + koordinator 2PC (+ recovery)
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { N, makeShards, shardOf } = require('./common');

const shards = makeShards(N);
const COORD = 0; // shard yang menyimpan tx_log (log keputusan koordinator)
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => res.status(500).json({ error: e.message }));

// Jalankan fn pada semua shard, kembalikan hasil sukses + daftar shard gagal
async function onAll(fn) {
  const settled = await Promise.allSettled(shards.map((s, i) => fn(s, i)));
  const ok = [];
  const failed = [];
  settled.forEach((r, i) => (r.status === 'fulfilled' ? ok.push(r.value) : failed.push(shards[i].name)));
  return { ok, failed };
}

// ------------------------------------------------------------------ INFO
app.get('/health', wrap(async (req, res) => {
  const { ok, failed } = await onAll((s) => s.pool.query('SELECT 1').then(() => s.name));
  res.status(failed.length ? 503 : 200).json({ active_shards: N, up: ok, down: failed });
}));

app.get('/stats', wrap(async (req, res) => {
  const per = await Promise.all(shards.map((s) =>
    s.pool.query('SELECT (SELECT COUNT(*) FROM customers)::int c, (SELECT COUNT(*) FROM products)::int p, (SELECT COUNT(*) FROM orders)::int o')
      .then((r) => ({ shard: s.name, status: 'up', customers: r.rows[0].c, products: r.rows[0].p, orders: r.rows[0].o }))
      .catch(() => ({ shard: s.name, status: 'DOWN' }))));
  res.json({ active_shards: N, per_shard: per });
}));

// ------------------------------------------------------- QUERY SATU SHARD
// Shard key (customer id) diketahui -> router hanya menghubungi 1 node.
app.get('/customers/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'id harus angka' });
  const i = shardOf(id);
  try {
    const r = await shards[i].pool.query(
      'SELECT c.id, c.name, c.region, a.balance FROM customers c JOIN accounts a ON a.customer_id = c.id WHERE c.id = $1', [id]);
    if (!r.rows.length) return res.status(404).json({ error: 'tidak ditemukan', shard: shards[i].name });
    res.json({ ...r.rows[0], shard: shards[i].name, shards_hit: 1 });
  } catch (e) {
    // Data milik shard yang mati TIDAK bisa dilayani oleh node lain -> pilih konsistensi (CP)
    res.status(503).json({ error: `${shards[i].name} tidak tersedia`, shards_hit: 1 });
  }
}));

// ------------------------------------------------------------ SCATTER-GATHER
// Tanpa shard key -> kirim ke semua shard, gabungkan (merge-sort) hasilnya.
app.get('/customers', wrap(async (req, res) => {
  const limit = Math.min(1000, parseInt(req.query.limit, 10) || 100);
  const { ok, failed } = await onAll((s) =>
    s.pool.query('SELECT c.id, c.name, c.region, a.balance FROM customers c JOIN accounts a ON a.customer_id = c.id ORDER BY c.id LIMIT $1', [limit])
      .then((r) => r.rows));
  if (failed.length && req.query.strict === '1')
    return res.status(503).json({ error: 'strict mode: ada shard mati', down: failed });
  const rows = ok.flat().sort((a, b) => a.id - b.id).slice(0, limit);
  // AP: tetap menjawab dengan hasil parsial + penanda eksplisit
  res.json({ shards_hit: N, partial: failed.length > 0, down: failed, count: rows.length, rows });
}));

// -------------------------------------------------- AGREGASI LINTAS SHARD
// Fase map: SUM/COUNT per shard. Fase reduce: dijumlahkan di aplikasi.
app.get('/total-balance', wrap(async (req, res) => {
  const { ok, failed } = await onAll((s) =>
    s.pool.query('SELECT COALESCE(SUM(balance),0)::float8 AS s, COUNT(*)::int AS n FROM accounts').then((r) => r.rows[0]));
  if (failed.length && req.query.strict === '1')
    return res.status(503).json({ error: 'strict mode: total tidak akurat, ada shard mati', down: failed });
  const total = ok.reduce((a, r) => a + r.s, 0);
  const accounts = ok.reduce((a, r) => a + r.n, 0);
  res.json({ total_balance: total, accounts, partial: failed.length > 0, down: failed,
    note: failed.length ? 'nilai ini batas bawah (lower bound), bukan total sebenarnya' : undefined });
}));

// -------------------------------------------- TABEL REPLIKASI (products)
// Baca dari replika lokal mana saja (round-robin) + failover otomatis -> AP/available.
let rr = 0;
app.get('/products', wrap(async (req, res) => {
  const start = rr++ % N;
  for (let k = 0; k < N; k++) {
    const s = shards[(start + k) % N];
    try {
      const r = await s.pool.query('SELECT id, name, price FROM products ORDER BY id');
      return res.json({ served_by: s.name, failover: k > 0, count: r.rows.length, rows: r.rows });
    } catch (_) { /* coba replika berikutnya */ }
  }
  res.status(503).json({ error: 'semua replika mati' });
}));

// Tulis produk -> harus ke SEMUA replika secara atomik (2PC). Bila ada shard mati: tolak (CP).
app.post('/products', wrap(async (req, res) => {
  const { id, name, price } = req.body;
  const out = await twoPC(shards.map((_, i) => ({
    shard: i,
    run: (c) => c.query('INSERT INTO products(id,name,price) VALUES($1,$2,$3) ON CONFLICT (id) DO UPDATE SET name=$2, price=$3', [id, name, price]),
  })));
  res.status(out.committed ? 201 : 503).json(out);
}));

// ------------------------------------------------ TRANSAKSI SATU SHARD
// customer, account, orders, products(replika) ada di shard yang sama -> transaksi lokal biasa.
app.post('/customers', wrap(async (req, res) => {
  const { id, name, region, balance = 0 } = req.body;
  const s = shards[shardOf(id)];
  const c = await s.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO customers(id,name,region) VALUES($1,$2,$3)', [id, name, region]);
    await c.query('INSERT INTO accounts(customer_id,balance) VALUES($1,$2)', [id, balance]);
    await c.query('COMMIT');
    res.status(201).json({ id, shard: s.name });
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    res.status(409).json({ error: e.message });
  } finally { c.release(); }
}));

app.post('/orders', wrap(async (req, res) => {
  const { customer_id, product_id, qty = 1 } = req.body;
  const s = shards[shardOf(customer_id)];
  const c = await s.pool.connect();
  try {
    await c.query('BEGIN');
    const p = await c.query('SELECT price FROM products WHERE id=$1', [product_id]); // JOIN lokal ke replika
    if (!p.rows.length) throw new Error('produk tidak ada');
    const total = Number(p.rows[0].price) * qty;
    const u = await c.query('UPDATE accounts SET balance = balance - $1 WHERE customer_id=$2', [total, customer_id]);
    if (!u.rowCount) throw new Error('akun tidak ada di shard ini');
    const o = await c.query('INSERT INTO orders(customer_id,product_id,qty,total) VALUES($1,$2,$3,$4) RETURNING id', [customer_id, product_id, qty, total]);
    await c.query('COMMIT');
    res.status(201).json({ order_id: o.rows[0].id, total, shard: s.name });
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    res.status(400).json({ error: e.message });
  } finally { c.release(); }
}));

// ===================================================== TRANSAKSI LINTAS SHARD: 2PC
// ops = [{shard, run:async(client)=>...}]
// opts.crash = 'before-decision' | 'after-decision'  (simulasi koordinator mati)
async function twoPC(ops, opts = {}) {
  const gid = `ddb_${crypto.randomUUID()}`;
  const parts = [];
  const log = [];
  const abortAll = async () => {
    for (const p of parts) {
      try {
        if (p.prepared) await p.c.query(`ROLLBACK PREPARED '${gid}'`);
        else await p.c.query('ROLLBACK');
      } catch (_) { /* akan diselesaikan oleh /recover */ }
      p.c.release();
    }
  };

  // ---- FASE 1: PREPARE (voting)
  try {
    for (const op of ops) {
      const c = await shards[op.shard].pool.connect();
      parts.push({ c, shard: op.shard, prepared: false });
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout = '2s'"); // jangan menunggu lock selamanya
      await op.run(c);
    }
    await Promise.all(parts.map(async (p) => {
      await p.c.query(`PREPARE TRANSACTION '${gid}'`); // vote YES + lock tertahan + tulis WAL
      p.prepared = true;
    }));
    log.push('fase 1: semua partisipan vote YES');
  } catch (e) {
    await abortAll();
    return { gid, committed: false, decision: 'ABORT', reason: e.message, log: [...log, 'fase 1: ada vote NO / node gagal -> ABORT'] };
  }

  if (opts.crash === 'before-decision') {
    parts.forEach((p) => p.c.release());
    return { gid, committed: false, decision: 'UNKNOWN', crashed: true, log: [...log, 'KOORDINATOR MATI sebelum mencatat keputusan -> partisipan in-doubt. Jalankan POST /recover (presumed abort).'] };
  }

  // ---- Catat keputusan COMMIT secara durable di log koordinator SEBELUM fase 2
  try {
    await shards[COORD].pool.query("INSERT INTO tx_log(gid,decision) VALUES($1,'COMMIT')", [gid]);
    log.push('keputusan COMMIT dicatat di tx_log');
  } catch (e) {
    await abortAll();
    return { gid, committed: false, decision: 'ABORT', reason: 'log koordinator tidak bisa ditulis', log };
  }

  if (opts.crash === 'after-decision') {
    parts.forEach((p) => p.c.release());
    return { gid, committed: false, decision: 'COMMIT', crashed: true, log: [...log, 'KOORDINATOR MATI setelah mencatat COMMIT -> partisipan in-doubt. Jalankan POST /recover (akan COMMIT).'] };
  }

  // ---- FASE 2: COMMIT PREPARED
  const pending = [];
  for (const p of parts) {
    try { await p.c.query(`COMMIT PREPARED '${gid}'`); }
    catch (_) { pending.push(shards[p.shard].name); }
    p.c.release();
  }
  log.push(pending.length ? `fase 2: ${pending.join(',')} belum menerima COMMIT -> menunggu /recover` : 'fase 2: semua COMMIT PREPARED sukses');
  return { gid, committed: pending.length === 0, decision: 'COMMIT', pending, log };
}

app.post('/transfer', wrap(async (req, res) => {
  const { from_id, to_id, amount, crash } = req.body;
  const amt = Number(amount);
  if (!(amt > 0)) return res.status(400).json({ error: 'amount harus > 0' });
  const a = shardOf(from_id);
  const b = shardOf(to_id);
  const debit = async (c) => {
    const r = await c.query('UPDATE accounts SET balance = balance - $1 WHERE customer_id=$2', [amt, from_id]);
    if (!r.rowCount) throw new Error('akun pengirim tidak ada');
  };
  const credit = async (c) => {
    const r = await c.query('UPDATE accounts SET balance = balance + $1 WHERE customer_id=$2', [amt, to_id]);
    if (!r.rowCount) throw new Error('akun penerima tidak ada');
  };

  if (a === b) { // transaksi lokal biasa, tanpa 2PC (jauh lebih murah)
    const c = await shards[a].pool.connect();
    try {
      await c.query('BEGIN'); await debit(c); await credit(c); await c.query('COMMIT');
      return res.json({ mode: 'local', committed: true, shard: shards[a].name });
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      return res.status(400).json({ mode: 'local', committed: false, error: e.message });
    } finally { c.release(); }
  }
  const out = await twoPC([{ shard: a, run: debit }, { shard: b, run: credit }], { crash });
  res.status(out.committed ? 200 : out.crashed ? 202 : 409).json({ mode: '2pc', from_shard: shards[a].name, to_shard: shards[b].name, ...out });
}));

// Daftar transaksi in-doubt (prepared tapi belum diputus)
app.get('/in-doubt', wrap(async (req, res) => {
  const { ok, failed } = await onAll((s) =>
    s.pool.query("SELECT gid, prepared FROM pg_prepared_xacts WHERE gid LIKE 'ddb_%'").then((r) => r.rows.map((x) => ({ shard: s.name, ...x }))));
  res.json({ in_doubt: ok.flat(), unreachable: failed });
}));

// Recovery koordinator: baca tx_log. Ada COMMIT -> COMMIT PREPARED. Tidak ada -> ROLLBACK PREPARED (presumed abort).
app.post('/recover', wrap(async (req, res) => {
  const actions = [];
  for (let i = 0; i < shards.length; i++) {
    let rows;
    try { rows = (await shards[i].pool.query("SELECT gid FROM pg_prepared_xacts WHERE gid LIKE 'ddb_%'")).rows; }
    catch (_) { actions.push({ shard: shards[i].name, status: 'unreachable' }); continue; }
    for (const { gid } of rows) {
      let decision;
      try {
        const d = await shards[COORD].pool.query('SELECT decision FROM tx_log WHERE gid=$1', [gid]);
        decision = d.rows.length ? d.rows[0].decision : 'ABORT';
      } catch (_) { // log tidak terjangkau -> TIDAK BOLEH menebak, tetap blocked
        actions.push({ shard: shards[i].name, gid, status: 'blocked: log koordinator tidak terjangkau' });
        continue;
      }
      try {
        await shards[i].pool.query(decision === 'COMMIT' ? `COMMIT PREPARED '${gid}'` : `ROLLBACK PREPARED '${gid}'`);
        actions.push({ shard: shards[i].name, gid, status: decision === 'COMMIT' ? 'committed' : 'rolled back' });
      } catch (e) { actions.push({ shard: shards[i].name, gid, status: 'error: ' + e.message }); }
    }
  }
  res.json({ actions });
}));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`TokoNusa DDBMS di http://localhost:${PORT} (shard aktif: ${N})`));
