require('dotenv').config();
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

async function migrate() {
  const dbName = process.env.DB_NAME || 'wizehub_cis';
  const baseCfg = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || ''
  };

  // Ensure target database exists before running schema DDL
  const bootstrapConn = await mysql.createConnection(baseCfg);
  try {
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await bootstrapConn.end();
  }

  const pool = mysql.createPool(Object.assign({}, baseCfg, {
    database: dbName,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 5)
  }));

  try {
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({
      migrate: true,
      includeLocalFiles: process.env.ALLOW_LOCAL_SEEDS === 'true'
    });
    console.log(`[db:migrate] MySQL schema & default seed data ready on database "${dbName}".`);
  } finally {
    await pool.end();
  }
}

migrate().catch(err => {
  console.error('[db:migrate] Failed:', err.message);
  process.exit(1);
});
