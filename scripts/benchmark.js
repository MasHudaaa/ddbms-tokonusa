// Benchmark 1, 2, 3 shard dengan autocannon (-c 20 -d 15). Jalan di Windows/Mac/Linux tanpa bash.
// Pakai: npm run bench
const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const rawDir = path.join(root, 'results', 'raw');
fs.mkdirSync(rawDir, { recursive: true });
const sh = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: 'inherit', ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scenarios = [
  ['customer_by_id', '/customers/7'],
  ['customers_scatter', '/customers'],
  ['products', '/products'],
];

async function waitHealthy() {
  for (let i = 0; i < 30; i++) {
    try { const r = await fetch('http://localhost:3000/health'); if (r.ok) return; } catch (_) {}
    await sleep(1000);
  }
  throw new Error('server tidak merespons /health');
}

(async () => {
  sh('docker compose up -d --wait');
  for (const n of [1, 2, 3]) {
    console.log(`\n=============== KONFIGURASI ${n} SHARD ===============`);
    sh(`node seed.js ${n} 1000`);
    const server = spawn(process.execPath, ['server.js'], {
      cwd: root, env: { ...process.env, ACTIVE_SHARDS: String(n), PORT: '3000' }, stdio: 'ignore',
    });
    try {
      await waitHealthy();
      await fetch('http://localhost:3000/customers/7'); // warm-up
      for (const [name, p] of scenarios) {
        console.log(`--- ${n} shard | ${p} (15 detik)...`);
        const out = execSync(`npx autocannon -c 20 -d 15 -j http://localhost:3000${p}`,
          { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
        fs.writeFileSync(path.join(rawDir, `${n}shard_${name}.json`), out);
      }
    } finally { server.kill(); await sleep(1000); }
  }
  sh('node scripts/summarize.js');
  console.log('\nSelesai. Tabel ada di results/summary.md');
})().catch((e) => { console.error('GAGAL:', e.message); process.exit(1); });
