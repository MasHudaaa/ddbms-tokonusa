// Konfigurasi & fungsi routing yang dipakai bersama oleh server.js dan seed.js
const crypto = require('crypto');
const { Pool } = require('pg');

const ALL_SHARDS = [
  { name: 'shard1', port: 5433 },
  { name: 'shard2', port: 5434 },
  { name: 'shard3', port: 5435 },
];

// Jumlah shard yang DIPAKAI aplikasi (1, 2, atau 3) -> untuk benchmark perbandingan konfigurasi
const N = Math.min(3, Math.max(1, parseInt(process.env.ACTIVE_SHARDS || '3', 10)));

function makeShards(count = N, poolMax = 20) {
  return ALL_SHARDS.slice(0, count).map((s) => {
    const pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      port: s.port,
      user: 'postgres',
      password: 'secret',
      database: 'shop',
      max: poolMax,
      connectionTimeoutMillis: 1500, // deteksi node mati dengan cepat
      idleTimeoutMillis: 30000,
    });
    pool.on('error', () => {}); // jangan crash saat node mati
    return { ...s, pool };
  });
}

// Hash sharding: md5(id) -> 32 bit -> mod jumlah shard (merata, tidak hotspot pada ID genap)
function shardOf(customerId, count = N) {
  const h = crypto.createHash('md5').update(String(customerId)).digest().readUInt32BE(0);
  return h % count;
}

module.exports = { ALL_SHARDS, N, makeShards, shardOf };
