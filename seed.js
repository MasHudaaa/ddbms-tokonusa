// Pakai: node seed.js [jumlah_shard=3] [jumlah_pelanggan=1000]
// Mengosongkan SEMUA shard lalu mengisi ulang sesuai konfigurasi N shard
// (hash sharding untuk customers/accounts, replikasi penuh untuk products).
process.env.ACTIVE_SHARDS = process.argv[2] || process.env.ACTIVE_SHARDS || '3';
const { ALL_SHARDS, N, makeShards, shardOf } = require('./common');

const TOTAL = parseInt(process.argv[3] || '1000', 10);
const PRODUCTS = 20;

(async () => {
  const all = makeShards(ALL_SHARDS.length, 5);
  for (const s of all) {
    try { await s.pool.query('TRUNCATE customers, accounts, orders, products, tx_log'); }
    catch (e) { console.log(`  ! ${s.name} dilewati: ${e.message}`); }
  }
  const active = all.slice(0, N);
  const buckets = active.map(() => ({ ids: [], names: [], regions: [] }));
  const regions = ['Jawa', 'Sumatera', 'Kalimantan', 'Sulawesi', 'Papua'];
  for (let id = 1; id <= TOTAL; id++) {
    const b = buckets[shardOf(id, N)];
    b.ids.push(id); b.names.push(`Pelanggan ${id}`); b.regions.push(regions[id % regions.length]);
  }
  for (let i = 0; i < N; i++) {
    const b = buckets[i];
    await active[i].pool.query('INSERT INTO customers SELECT * FROM unnest($1::int[],$2::text[],$3::text[])', [b.ids, b.names, b.regions]);
    await active[i].pool.query('INSERT INTO accounts SELECT id, 1000000 FROM unnest($1::int[]) AS id', [b.ids]);
    // products direplikasi penuh ke setiap shard aktif
    for (let p = 1; p <= PRODUCTS; p++)
      await active[i].pool.query('INSERT INTO products VALUES($1,$2,$3)', [p, `Produk ${p}`, 10000 * p]);
    console.log(`${active[i].name}: ${b.ids.length} pelanggan, ${PRODUCTS} produk`);
  }
  await Promise.all(all.map((s) => s.pool.end().catch(() => {})));
})();
