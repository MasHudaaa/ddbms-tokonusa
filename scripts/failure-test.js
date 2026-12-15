// Uji kegagalan node + 2PC. Jalan di Windows/Mac/Linux tanpa bash.
// Prasyarat: docker compose up -d --wait, node seed.js 3, dan node server.js (terminal lain).
// Pakai: npm run failure-test      Hasil: results/failure-test.log
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { shardOf } = require('../common');

const root = path.join(__dirname, '..');
const API = 'http://localhost:3000';
const logFile = path.join(root, 'results', 'failure-test.log');
fs.mkdirSync(path.dirname(logFile), { recursive: true });
fs.writeFileSync(logFile, '');
const say = (s = '') => { console.log(s); fs.appendFileSync(logFile, s + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (cmd) => execSync(`docker compose ${cmd}`, { cwd: root, stdio: 'ignore' });

async function call(method, url, body) {
  const t = Date.now();
  let status, text;
  try {
    const r = await fetch(API + url, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000),
    });
    status = r.status; text = await r.text();
  } catch (e) { status = 'ERR'; text = e.message; }
  say(`  [${status}] ${method} ${url}${body ? ' ' + JSON.stringify(body) : ''}  (${Date.now() - t} ms)`);
  say(`        ${text.slice(0, 300)}`);
}

(async () => {
  try { await fetch(API + '/health'); } catch (_) {
    console.error('Server belum jalan. Jalankan "node server.js" di terminal lain dulu.'); process.exit(1);
  }
  // pilih pelanggan: A dan B beda shard, T milik shard3 (indeks 2)
  const A = 1;
  let B = 2; while (shardOf(B, 3) === shardOf(A, 3)) B++;
  let T = 1; while (shardOf(T, 3) !== 2) T++;
  say(`Pelanggan uji: A=${A} (shard${shardOf(A, 3) + 1}), B=${B} (shard${shardOf(B, 3) + 1}), T=${T} (shard3)`);

  say('\n### 1. KONDISI NORMAL');
  await call('GET', `/customers/${A}`);
  await call('GET', '/customers?limit=3');
  await call('GET', '/total-balance');
  await call('GET', '/products');
  await call('POST', '/transfer', { from_id: A, to_id: B, amount: 1000 });

  say('\n### 2. MATIKAN shard3 (simulasi node crash / partisi)');
  docker('stop shard3'); await sleep(2000);
  for (const id of [1, 2, 3, 4, 5, 6]) await call('GET', `/customers/${id}`);
  await call('GET', '/customers?limit=5');
  await call('GET', '/customers?limit=5&strict=1');
  await call('GET', '/total-balance');
  await call('GET', '/total-balance?strict=1');
  await call('GET', '/products'); await call('GET', '/products'); await call('GET', '/products');
  await call('POST', '/products', { id: 999, name: 'Produk Baru', price: 5000 });
  await call('GET', '/health');

  say('\n### 3. TRANSFER LINTAS SHARD saat shard3 mati -> harus ABORT, saldo tidak berubah');
  await call('POST', '/transfer', { from_id: A, to_id: T, amount: 500 });

  say('\n### 4. NYALAKAN shard3 kembali');
  docker('start shard3'); await sleep(5000);
  await call('GET', '/health');
  await call('GET', '/total-balance');

  say('\n### 5. KOORDINATOR MATI SETELAH PREPARE (sebelum keputusan) -> in-doubt, presumed abort');
  await call('POST', '/transfer', { from_id: A, to_id: B, amount: 2000, crash: 'before-decision' });
  await call('GET', '/in-doubt');
  say('  (transfer pada akun yang sama sekarang tertahan lock, gagal setelah 2 detik = sifat BLOCKING 2PC)');
  await call('POST', '/transfer', { from_id: A, to_id: B, amount: 1 });
  await call('POST', '/recover');
  await call('GET', '/in-doubt');

  say('\n### 6. KOORDINATOR MATI SETELAH MENCATAT COMMIT -> recovery harus COMMIT');
  await call('POST', '/transfer', { from_id: A, to_id: B, amount: 3000, crash: 'after-decision' });
  await call('GET', '/in-doubt');
  await call('POST', '/recover');
  await call('GET', '/in-doubt');
  await call('GET', '/total-balance');
  say(`\nSelesai. Log tersimpan di ${logFile}`);
})();
