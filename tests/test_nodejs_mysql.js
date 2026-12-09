const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { WizeHubRuntime, loadConfigHeaders } = require('../lib/gasRuntime');
const { buildStandaloneHtml } = require('../lib/htmlRenderer');
const { createApp } = require('../server');

const ROOT = path.resolve(__dirname, '..');

/**
 * Lightweight stateful MySQL SQL mock pool simulating DDL, transactional commits/rollbacks,
 * bulk INSERT ... ON DUPLICATE KEY UPDATE, DELETE ... WHERE PK IN (...), and SELECT * ORDER BY.
 */
function createMockMysqlPool() {
  const tables = new Map();
  let schemaCols = new Map();
  let activeTxSnapshot = null;
  let forceNextWriteFail = false;
  let txCommits = 0;
  let txRollbacks = 0;

  function cloneMapOfMaps(src) {
    const out = new Map();
    for (const [t, rowsMap] of src.entries()) {
      const m = new Map();
      for (const [k, row] of rowsMap.entries()) {
        m.set(k, Object.assign({}, row));
      }
      out.set(t, m);
    }
    return out;
  }

  function parseCreateTable(sql) {
    const m = sql.match(/CREATE TABLE IF NOT EXISTS\s+`([^`]+)`\s*\(([\s\S]+)\)/i);
    if (!m) return;
    const tName = m[1];
    if (!tables.has(tName)) tables.set(tName, new Map());
    const cols = [];
    let pk = null;
    for (const line of m[2].split(/\r?\n/)) {
      const pkM = line.match(/PRIMARY KEY\s*\(`([^`]+)`\)/i);
      if (pkM) { pk = pkM[1]; continue; }
      const colM = line.trim().match(/^`([^`]+)`\s+/);
      if (colM && !/^(?:PRIMARY|KEY|UNIQUE|INDEX|CONSTRAINT)\b/i.test(line.trim())) {
        cols.push(colM[1]);
      }
    }
    schemaCols.set(tName, { cols, pk: pk || cols[0] });
  }

  function execQuery(sql, params = []) {
    const trimmed = String(sql || '').trim();
    if (/^SELECT\s+1\b/i.test(trimmed)) {
      return [[{ ok: 1 }], []];
    }
    if (/^CREATE TABLE/i.test(trimmed)) {
      parseCreateTable(trimmed);
      return [{ affectedRows: 0 }, []];
    }
    const selM = trimmed.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+`([^`]+)`(?:\s+ORDER BY\s+`([^`]+)`\s+ASC)?/i);
    if (selM) {
      const tName = selM[2];
      const orderCol = selM[3];
      const rowsMap = tables.get(tName) || new Map();
      let list = Array.from(rowsMap.values()).map(r => Object.assign({}, r));
      if (orderCol) {
        list.sort((a, b) => (Number(a[orderCol]) || 0) - (Number(b[orderCol]) || 0));
      }
      return [list, []];
    }
    if (forceNextWriteFail && /^(?:INSERT|DELETE)/i.test(trimmed)) {
      forceNextWriteFail = false;
      throw new Error('Simulated MySQL transient write error');
    }
    const delM = trimmed.match(/^DELETE FROM\s+`([^`]+)`\s+WHERE\s+`([^`]+)`\s+(?:IN\s*\(([^)]+)\)|=\s*\?)/i);
    if (delM) {
      const tName = delM[1];
      const rowsMap = tables.get(tName) || new Map();
      params.forEach(p => rowsMap.delete(String(p)));
      return [{ affectedRows: params.length }, []];
    }
    const insM = trimmed.match(/^INSERT INTO\s+`([^`]+)`\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+?)\s+ON DUPLICATE KEY UPDATE/i);
    if (insM) {
      const tName = insM[1];
      const cols = insM[2].split(',').map(c => c.replace(/`/g, '').trim());
      const rowsMap = tables.get(tName) || new Map();
      tables.set(tName, rowsMap);
      const pkCol = (schemaCols.get(tName) && schemaCols.get(tName).pk) || cols[0];
      const rowCount = Math.floor(params.length / cols.length);
      for (let r = 0; r < rowCount; r++) {
        const obj = {};
        for (let c = 0; c < cols.length; c++) {
          obj[cols[c]] = params[r * cols.length + c];
        }
        rowsMap.set(String(obj[pkCol]), obj);
      }
      return [{ affectedRows: rowCount }, []];
    }
    throw new Error('Mock MySQL pool unsupported SQL: ' + trimmed.slice(0, 120));
  }

  return {
    query: async (sql, params) => execQuery(sql, params),
    getConnection: async () => ({
      beginTransaction: async () => { activeTxSnapshot = cloneMapOfMaps(tables); },
      query: async (sql, params) => execQuery(sql, params),
      commit: async () => { activeTxSnapshot = null; txCommits++; },
      rollback: async () => {
        if (activeTxSnapshot) {
          tables.clear();
          for (const [k, v] of activeTxSnapshot.entries()) tables.set(k, v);
          activeTxSnapshot = null;
        }
        txRollbacks++;
      },
      release: () => {}
    }),
    _setForceFailNextWrite: v => { forceNextWriteFail = !!v; },
    _stats: () => ({ txCommits, txRollbacks, tables })
  };
}

function httpRequest(urlStr, method = 'GET', bodyObj = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: bodyStr ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      } : {}
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function run() {
  console.log('1. Testing Standalone HTML Template Compiler (<?!= include(...) ?>)...');
  const compiledHtml = buildStandaloneHtml(ROOT);
  assert.ok(!compiledHtml.includes('<?!='), 'Standalone HTML must resolve every GAS include tag');
  assert.ok(compiledHtml.includes('id="authScreen"') && compiledHtml.includes('pixel-cabinet'), 'Compiled HTML must preserve 8-bit login portal');
  assert.ok(compiledHtml.includes('/api/rpc') && compiledHtml.includes('/assets/wizehub-logo-orange.png'), 'Compiled HTML must enable REST RPC bridge and static orange favicon');

  console.log('2. Testing MySQL Schema Coverage against Config.js HEADERS (16 tables + KV_STORE)...');
  const headersMap = loadConfigHeaders(ROOT);
  const schemaSql = fs.readFileSync(path.join(ROOT, 'sql', 'schema.sql'), 'utf8');
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS `KV_STORE`'));
  Object.keys(headersMap).forEach(tName => {
    assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS `' + tName + '`'), 'Missing table in sql/schema.sql: ' + tName);
    headersMap[tName].forEach(col => {
      assert.ok(schemaSql.includes('`' + col + '`'), `Missing column ${col} in table ${tName}`);
    });
  });

  console.log('3. Testing WizeHubRuntime + Mock MySQL Transactions, Seed Defaults & Restart Persistence...');
  const pool = createMockMysqlPool();
  const runtime1 = new WizeHubRuntime(pool, { rootDir: ROOT });
  await runtime1.init({ migrate: true, includeLocalFiles: false });

  const preAuth = await runtime1.callRpc('apiGetAuthState', ['']);
  assert.strictEqual(preAuth.needsBootstrap, true);

  const bootRes = await runtime1.callRpc('apiBootstrapSuperAdmin', [{
    email: 'admin@demo.local',
    name: 'Admin Standalone',
    password: 'StrongPassword123!',
    confirmPassword: 'StrongPassword123!'
  }]);
  assert.strictEqual(bootRes.authenticated, true);
  const token = bootRes.sessionToken;

  const custRes = await runtime1.callRpc('apiAddCustomer', [token, {
    customerName: 'PT MySQL Standalone Client',
    customerType: 'Corporate',
    phone: '081234567890',
    email: 'ops@mysqlclient.example',
    city: 'Jakarta'
  }]);
  assert.strictEqual(custRes.success, true);

  const tplRes = await runtime1.callRpc('apiDownloadImportTemplate', [token, 'datacenter']);
  assert.strictEqual(tplRes.success, true);
  assert.strictEqual(tplRes.sheetCount, 3);

  // Verify SQL Rollback restores clean state on transient MySQL error
  pool._setForceFailNextWrite(true);
  await assert.rejects(
    () => runtime1.callRpc('apiAddCustomer', [token, {
      customerName: 'PT Rollback Should Not Persist',
      customerType: 'Corporate',
      phone: '081299988877'
    }]),
    /Simulated MySQL transient write error/
  );
  const afterRollbackList = await runtime1.callRpc('apiGetCustomers', [token, { page: 1, pageSize: 50 }]);
  assert.strictEqual(afterRollbackList.items.some(c => c.CUSTOMER_NAME.includes('Rollback Should Not Persist')), false, 'Rolled back customer must not remain in memory');
  assert.ok(pool._stats().txRollbacks === 1 && pool._stats().txCommits >= 2);

  // Simulate full process restart -> new runtime reading strictly from MySQL tables & KV_STORE
  const runtime2 = new WizeHubRuntime(pool, { rootDir: ROOT });
  await runtime2.init({ migrate: false, includeLocalFiles: false });

  const postRestartSession = await runtime2.callRpc('apiGetAuthState', [token]);
  assert.strictEqual(postRestartSession.authenticated, true, 'User session in KV_STORE must survive server restart');
  const postRestartCustomers = await runtime2.callRpc('apiGetCustomers', [token, { page: 1, pageSize: 50 }]);
  assert.ok(postRestartCustomers.items.some(c => c.CUSTOMER_NAME === 'PT MySQL Standalone Client'), 'Customer record must persist in MySQL across restart');

  console.log('4. Testing Express Server (/health, /, /assets/*, /api/rpc whitelist & Auth)...');
  const app = createApp(runtime2, pool, { rootDir: ROOT });
  const srv = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const healthRes = await httpRequest(`${baseUrl}/health`);
    assert.strictEqual(healthRes.status, 200);
    const healthJson = JSON.parse(healthRes.body);
    assert.strictEqual(healthJson.ok, true);
    assert.strictEqual(healthJson.database, 'mysql');
    assert.strictEqual(healthJson.tables, 16);

    const rootRes = await httpRequest(`${baseUrl}/`);
    assert.strictEqual(rootRes.status, 200);
    assert.ok(rootRes.body.includes('WizeHub') && rootRes.body.includes('/api/rpc'));

    const assetRes = await httpRequest(`${baseUrl}/assets/wizehub-logo-orange.png`);
    assert.strictEqual(assetRes.status, 200);

    const rpcAuth = await httpRequest(`${baseUrl}/api/rpc`, 'POST', { fn: 'apiGetAuthState', args: [token] });
    assert.strictEqual(rpcAuth.status, 200);
    const rpcAuthJson = JSON.parse(rpcAuth.body);
    assert.strictEqual(rpcAuthJson.ok, true);
    assert.strictEqual(rpcAuthJson.result.authenticated, true);

    const rpcForbidden = await httpRequest(`${baseUrl}/api/rpc`, 'POST', { fn: 'requireAuth_', args: [] });
    assert.strictEqual(rpcForbidden.status, 400);
    assert.strictEqual(JSON.parse(rpcForbidden.body).ok, false);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }

  console.log('ALL NODE.JS + MYSQL STANDALONE TESTS PASSED!');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
