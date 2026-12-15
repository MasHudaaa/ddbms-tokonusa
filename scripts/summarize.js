// Membaca results/raw/*.json -> results/summary.md (tabel siap tempel ke laporan)
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'results', 'raw');
const scen = [['customer_by_id', 'GET /customers/7 (1 shard)'], ['customers_scatter', 'GET /customers (scatter-gather)'], ['products', 'GET /products (replika)']];
let md = '| Skenario | Shard | Requests/sec | Latensi rata-rata (ms) | Latensi p99 (ms) | Non-2xx |\n|---|---|---|---|---|---|\n';
for (const [key, label] of scen) {
  for (const n of [1, 2, 3]) {
    const f = path.join(dir, `${n}shard_${key}.json`);
    if (!fs.existsSync(f)) { md += `| ${label} | ${n} | - | - | - | - |\n`; continue; }
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    md += `| ${label} | ${n} | ${j.requests.average.toFixed(0)} | ${j.latency.average.toFixed(2)} | ${j.latency.p99} | ${j.non2xx || 0} |\n`;
  }
}
fs.writeFileSync(path.join(__dirname, '..', 'results', 'summary.md'), md);
console.log(md);
