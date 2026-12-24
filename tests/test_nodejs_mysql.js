const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const vm = require('vm');
const assert = require('assert');
const { WizeHubRuntime, loadConfigHeaders } = require('../lib/gasRuntime');
const { buildStandaloneHtml, buildSplitWebBundle } = require('../lib/htmlRenderer');
const { sendSmtpEmail } = require('../lib/smtpMailer');
const { SnmpTrapReceiver } = require('../lib/snmpTrapReceiver');
const { SnmpPoller } = require('../lib/snmpPoller');
const { IpamScanner, pingSingleIpv4Detailed } = require('../lib/ipamScanner');
const {
  encodeSnmpV2TrapPacket,
  decodeSnmpPduPacket,
  encodeSnmpResponsePacket,
  encodeSnmpV3Packet,
  peekSnmpV3Header,
  decodeSnmpV3Packet
} = require('../lib/snmpTrapCodec');
const { createApp } = require('../server');
const { seedIpamWithRuntime } = require('../scripts/seed-ipam');
const os = require('os');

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
  let histAutoInc = 1;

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
    if (schemaCols.has(tName)) return; // Mirror MySQL CREATE TABLE IF NOT EXISTS keeping legacy schema intact
    const cols = [];
    const colTypes = {};
    let pk = null;
    for (const line of m[2].split(/\r?\n/)) {
      const pkM = line.match(/PRIMARY KEY\s*\(`([^`]+)`\)/i);
      if (pkM) { pk = pkM[1]; continue; }
      const colM = line.trim().match(/^`([^`]+)`\s+([A-Za-z]+)/);
      if (colM && !/^(?:PRIMARY|KEY|UNIQUE|INDEX|CONSTRAINT)\b/i.test(line.trim())) {
        cols.push(colM[1]);
        colTypes[colM[1]] = colM[2].toLowerCase();
      }
    }
    schemaCols.set(tName, { cols, colTypes, pk: pk || cols[0] });
  }

  function execQuery(sql, params = []) {
    const trimmed = String(sql || '').trim();
    if (/^SELECT\s+1\b/i.test(trimmed)) {
      return [[{ ok: 1 }], []];
    }
    if (/FROM\s+INFORMATION_SCHEMA\.COLUMNS\b/i.test(trimmed)) {
      const out = [];
      for (const [tName, meta] of schemaCols.entries()) {
        for (const c of meta.cols) {
          out.push({ TABLE_NAME: tName, COLUMN_NAME: c, DATA_TYPE: (meta.colTypes && meta.colTypes[c]) || 'varchar' });
        }
      }
      return [out, []];
    }
    const altM = trimmed.match(/^ALTER TABLE\s+`([^`]+)`\s+ADD COLUMN\s+`([^`]+)`\s+([A-Za-z]+)/i);
    if (altM) {
      const tName = altM[1];
      const cName = altM[2];
      const cType = altM[3].toLowerCase();
      const meta = schemaCols.get(tName);
      if (meta && !meta.cols.includes(cName)) {
        meta.cols.push(cName);
        if (!meta.colTypes) meta.colTypes = {};
        meta.colTypes[cName] = cType;
      }
      return [{ affectedRows: 0 }, []];
    }
    if (/^CREATE TABLE/i.test(trimmed)) {
      parseCreateTable(trimmed);
      return [{ affectedRows: 0 }, []];
    }
    // Direct SQL queries for SNMP_TELEMETRY_HISTORY (auto-increment time-series table)
    if (/^INSERT INTO\s+`SNMP_TELEMETRY_HISTORY`/i.test(trimmed)) {
      const mH = trimmed.match(/^INSERT INTO\s+`SNMP_TELEMETRY_HISTORY`\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+)/i);
      const cols = mH[1].split(',').map(c => c.replace(/`/g, '').trim());
      const rowsMap = tables.get('SNMP_TELEMETRY_HISTORY') || new Map();
      tables.set('SNMP_TELEMETRY_HISTORY', rowsMap);
      const rowCount = Math.floor(params.length / cols.length);
      for (let r = 0; r < rowCount; r++) {
        const id = histAutoInc++;
        const obj = { ID: id };
        for (let c = 0; c < cols.length; c++) {
          obj[cols[c]] = params[r * cols.length + c];
        }
        rowsMap.set(String(id), obj);
      }
      return [{ affectedRows: rowCount }, []];
    }
    if (/^SELECT\s+[\s\S]+?\s+FROM\s+`SNMP_TELEMETRY_HISTORY`\s+WHERE\s+`PORT_ID`\s*=\s*''\s+AND\s+`SAMPLED_AT_MS`\s*>=\s*\?/i.test(trimmed)) {
      const rowsMap = tables.get('SNMP_TELEMETRY_HISTORY') || new Map();
      const minTs = Number(params[0] || 0);
      const list = Array.from(rowsMap.values())
        .filter(r => String(r.PORT_ID || '') === '' && Number(r.SAMPLED_AT_MS) >= minTs)
        .sort((a, b) => String(a.SWITCH_ID).localeCompare(String(b.SWITCH_ID)) || (Number(a.SAMPLED_AT_MS) - Number(b.SAMPLED_AT_MS)))
        .map(r => Object.assign({}, r));
      return [list, []];
    }
    if (/^SELECT\s+[\s\S]+?\s+FROM\s+`SNMP_TELEMETRY_HISTORY`\s+WHERE\s+`PORT_ID`\s*<>\s*''\s+AND\s+`RX_DBM`\s+IS\s+NOT\s+NULL\s+AND\s+`SAMPLED_AT_MS`\s*>=\s*\?/i.test(trimmed)) {
      const rowsMap = tables.get('SNMP_TELEMETRY_HISTORY') || new Map();
      const minTs = Number(params[0] || 0);
      const list = Array.from(rowsMap.values())
        .filter(r => String(r.PORT_ID || '') !== '' && r.RX_DBM !== null && r.RX_DBM !== undefined && Number(r.SAMPLED_AT_MS) >= minTs)
        .sort((a, b) => String(a.SWITCH_ID).localeCompare(String(b.SWITCH_ID)) || String(a.PORT_ID).localeCompare(String(b.PORT_ID)) || (Number(a.SAMPLED_AT_MS) - Number(b.SAMPLED_AT_MS)))
        .map(r => Object.assign({}, r));
      return [list, []];
    }
    if (/^SELECT\s+[\s\S]+?\s+FROM\s+`SNMP_TELEMETRY_HISTORY`\s+WHERE\s+`SWITCH_ID`\s*=\s*\?\s+AND\s+`PORT_ID`\s*=\s*\?\s+AND\s+`SAMPLED_AT_MS`\s*>=\s*\?/i.test(trimmed)) {
      const rowsMap = tables.get('SNMP_TELEMETRY_HISTORY') || new Map();
      const [swId, portId, minTs] = params;
      const list = Array.from(rowsMap.values())
        .filter(r => String(r.SWITCH_ID) === String(swId) && String(r.PORT_ID) === String(portId) && Number(r.SAMPLED_AT_MS) >= Number(minTs))
        .sort((a, b) => Number(a.SAMPLED_AT_MS) - Number(b.SAMPLED_AT_MS))
        .map(r => Object.assign({}, r));
      return [list, []];
    }
    if (/^DELETE FROM\s+`SNMP_TELEMETRY_HISTORY`\s+WHERE\s+`SAMPLED_AT_MS`\s*<\s*\?/i.test(trimmed)) {
      const rowsMap = tables.get('SNMP_TELEMETRY_HISTORY') || new Map();
      const cutoff = Number(params[0]);
      let deleted = 0;
      for (const [k, r] of Array.from(rowsMap.entries())) {
        if (Number(r.SAMPLED_AT_MS) < cutoff) {
          rowsMap.delete(k);
          deleted++;
        }
      }
      return [{ affectedRows: deleted }, []];
    }
    const selM = trimmed.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+`([^`]+)`(?:\s+ORDER BY\s+`([^`]+)`\s+ASC)?/i);
    if (selM) {
      const tName = selM[2];
      const orderCol = selM[3];
      const meta = schemaCols.get(tName);
      if (meta) {
        const reqCols = selM[1].split(',').map(s => s.replace(/`/g, '').trim()).filter(Boolean);
        for (const rc of reqCols) {
          if (!meta.cols.includes(rc)) {
            const err = new Error(`Unknown column '${rc}' in 'SELECT'`);
            err.code = 'ER_BAD_FIELD_ERROR';
            err.errno = 1054;
            throw err;
          }
        }
      }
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
      const colTypes = (schemaCols.get(tName) && schemaCols.get(tName).colTypes) || {};
      const rowCount = Math.floor(params.length / cols.length);
      for (let r = 0; r < rowCount; r++) {
        const obj = {};
        for (let c = 0; c < cols.length; c++) {
          const val = params[r * cols.length + c];
          const dt = colTypes[cols[c]];
          if ((dt === 'datetime' || dt === 'timestamp') && val !== null && val !== undefined) {
            if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(val))) {
              throw new Error(`Incorrect datetime value: '${val}' for column '${tName}.${cols[c]}'`);
            }
          }
          if (dt === 'tinyint' && val !== null && val !== undefined && typeof val !== 'number') {
            throw new Error(`Incorrect integer value: '${val}' for column '${tName}.${cols[c]}'`);
          }
          obj[cols[c]] = val;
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

function httpRequest(urlStr, method = 'GET', bodyObj = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
    const headers = Object.assign({}, extraHeaders || {});
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers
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

  console.log('2. Testing MySQL Schema Coverage against Config.js HEADERS (20 tables + KV_STORE)...');
  const headersMap = loadConfigHeaders(ROOT);
  const schemaSql = fs.readFileSync(path.join(ROOT, 'sql', 'schema.sql'), 'utf8');
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS `KV_STORE`'));
  assert.strictEqual(Object.keys(headersMap).length, 20);
  Object.keys(headersMap).forEach(tName => {
    assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS `' + tName + '`'), 'Missing table in sql/schema.sql: ' + tName);
    headersMap[tName].forEach(col => {
      assert.ok(schemaSql.includes('`' + col + '`'), `Missing column ${col} in table ${tName}`);
    });
  });

  console.log('3. Testing WizeHubRuntime + Mock MySQL Legacy Migration, Transactions, Seed Defaults & Restart Persistence...');
  const pool = createMockMysqlPool();
  // Simulate an existing legacy database where USERS & MASTER_SWITCH had strict DATETIME/TINYINT columns and lacked ROW_SEQ / SNMP_*
  await pool.query('CREATE TABLE IF NOT EXISTS `USERS` (\n  `USER_ID` VARCHAR(64) NOT NULL,\n  `EMAIL` VARCHAR(191) NULL,\n  `NAME` VARCHAR(191) NULL,\n  `ROLE` VARCHAR(64) NULL,\n  `STATUS` VARCHAR(32) NULL,\n  `LAST_LOGIN_AT` DATETIME NULL,\n  `CREATED_AT` DATETIME NULL,\n  `UPDATED_AT` DATETIME NULL,\n  PRIMARY KEY (`USER_ID`)\n)');
  await pool.query('CREATE TABLE IF NOT EXISTS `MASTER_SWITCH` (\n  `SWITCH_ID` VARCHAR(64) NOT NULL,\n  `RACK_ID` VARCHAR(64) NULL,\n  `HOSTNAME` VARCHAR(191) NULL,\n  `SUPPORTS_HYBRID` TINYINT NULL,\n  PRIMARY KEY (`SWITCH_ID`)\n)');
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

  console.log('4. Testing Express Server (/health, /, /assets/*, /api/rpc, /api/snmp/trap) & Real UDP Binary SNMP Trap...');
  const snmpReceiver = new SnmpTrapReceiver(runtime2, { host: '127.0.0.1', port: 0 });
  const udpBound = await snmpReceiver.start();
  const snmpPoller = new SnmpPoller(runtime2, { port: 161, intervalMs: 60000 });
  runtime2.setSnmpPoller(snmpPoller);
  const app = createApp(runtime2, pool, { rootDir: ROOT, snmpReceiver, snmpPoller });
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
    assert.strictEqual(healthJson.tables, 20);
    assert.strictEqual(healthJson.snmpListener.listening, true);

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

    // 4a. Create Switch with IP 127.0.0.1 + 8 ports, then fire a REAL binary ASN.1/BER UDP SNMPv2c linkDown packet over UDP!
    const rackUdp = await runtime2.callRpc('apiSaveRack', [token, { dcId: 'DC-ALPHA', rackName: 'RACK-UDP-01', status: 'Active' }]);
    const swUdp = await runtime2.callRpc('apiSaveSwitch', [token, {
      dcId: 'DC-ALPHA',
      rackId: rackUdp.rackId,
      hostname: 'SW-UDP-REAL-01',
      vendor: 'Arista',
      model: 'DCS-7050S-52-R',
      managementIp: '127.0.0.1',
      snmpEnabled: true,
      snmpVersion: 'v2c',
      snmpCommunity: 'TrapSecretComm',
      initialPortCount: 8,
      portPrefix: 'Ethernet1/',
      status: 'Active'
    }]);
    assert.strictEqual(swUdp.success, true);

    const binaryTrap = encodeSnmpV2TrapPacket({
      community: 'TrapSecretComm',
      trapOid: '1.3.6.1.6.3.1.1.5.3', // linkDown
      varbinds: [
        { oid: '1.3.6.1.2.1.2.2.1.1.3', type: 'int', value: 3 },
        { oid: '1.3.6.1.2.1.2.2.1.2.3', type: 'octet', value: 'Et1/3' },
        { oid: '1.3.6.1.2.1.31.1.1.1.18.3', type: 'octet', value: 'CUSTOMER-LINK-A' }
      ]
    });

    await new Promise((resolve, reject) => {
      const sender = dgram.createSocket('udp4');
      sender.send(binaryTrap, udpBound.port, '127.0.0.1', err => {
        sender.close();
        if (err) reject(err);
        else resolve();
      });
    });

    // Wait briefly for UDP message + MySQL transaction flush
    let udpTrapProcessed = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const portsNow = await runtime2.callRpc('apiGetPortsBySwitch', [token, swUdp.switchId, true]);
      const p3 = portsNow.find(p => p.PORT_NAME === 'Ethernet1/3');
      if (p3 && p3.OPERATIONAL_STATUS === 'Down') {
        udpTrapProcessed = true;
        break;
      }
      await new Promise(r => setTimeout(r, 35));
    }
    assert.strictEqual(udpTrapProcessed, true, 'Real UDP binary SNMPv2c linkDown packet must auto-flip Ethernet1/3 to Down in MySQL');
    assert.strictEqual(snmpReceiver.getStatus().packetsProcessed, 1);

    // 4b. Send linkUp recovery via POST /api/snmp/trap HTTP webhook
    const webhookRes = await httpRequest(`${baseUrl}/api/snmp/trap`, 'POST', {
      sourceIp: '127.0.0.1',
      community: 'TrapSecretComm',
      trapOid: '1.3.6.1.6.3.1.1.5.4',
      ifIndex: '3'
    });
    assert.strictEqual(webhookRes.status, 200);
    const webhookJson = JSON.parse(webhookRes.body);
    assert.strictEqual(webhookJson.ok, true);
    assert.strictEqual(webhookJson.result.autoUpdated, true);
    assert.strictEqual(webhookJson.result.newStatus, 'Up');

    const postRestartPorts = await runtime2.callRpc('apiGetPortsBySwitch', [token, swUdp.switchId, true]);
    assert.strictEqual(postRestartPorts.find(p => p.PORT_NAME === 'Ethernet1/3').OPERATIONAL_STATUS, 'Up');

    console.log('5. Testing Real UDP SNMPv2c Active Poller (GetBulk/GetNext Walk -> Port Up/Down, Rate, VLAN, ifAlias)...');
    const oidCmp = (a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      const n = Math.min(pa.length, pb.length);
      for (let i = 0; i < n; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
      }
      return pa.length - pb.length;
    };
    const vlan3010Mask = Buffer.from([0x80, 0, 0, 0, 0, 0, 0x80]); // bridgePort 1 & 49
    const vlan3020Mask = Buffer.from([0x40, 0, 0, 0, 0, 0, 0x80]); // bridgePort 2 & 49
    const mockMib = [
      { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Arista Networks EOS version 4.29.2F running on an Arista Networks DCS-7050S-52' },
      { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.30065.1.3011.7050.3282.52' },
      { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-ARISTA-ZTP-01.corp.local' },
      { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: 'TenGigabitEthernet1/1' },
      { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: 'TenGigabitEthernet1/2' },
      { oid: '1.3.6.1.2.1.2.2.1.2.49', type: 'octet', value: 'FortyGigabitEthernet1/49' },
      { oid: '1.3.6.1.2.1.2.2.1.2.100', type: 'octet', value: 'Port-Channel1' },
      { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
      { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
      { oid: '1.3.6.1.2.1.2.2.1.3.49', type: 'int', value: 6 },
      { oid: '1.3.6.1.2.1.2.2.1.3.100', type: 'int', value: 161 }, // ieee8023adLag
      { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 2 }, // Down
      { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 }, // Up
      { oid: '1.3.6.1.2.1.2.2.1.8.49', type: 'int', value: 1 }, // Up
      { oid: '1.3.6.1.2.1.2.2.1.8.100', type: 'int', value: 1 }, // Up
      { oid: '1.3.6.1.2.1.17.1.4.1.2.1', type: 'int', value: 1 },
      { oid: '1.3.6.1.2.1.17.1.4.1.2.2', type: 'int', value: 2 },
      { oid: '1.3.6.1.2.1.17.1.4.1.2.49', type: 'int', value: 49 },
      { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.3010', type: 'octet', value: 'VLAN-CUST-3010' },
      { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.3020', type: 'octet', value: 'VLAN-CUST-3020' },
      { oid: '1.3.6.1.2.1.17.7.1.4.3.1.2.3010', type: 'octet', value: vlan3010Mask },
      { oid: '1.3.6.1.2.1.17.7.1.4.3.1.2.3020', type: 'octet', value: vlan3020Mask },
      { oid: '1.3.6.1.2.1.17.7.1.4.5.1.1.1', type: 'gauge', value: 3010 },
      { oid: '1.3.6.1.2.1.17.7.1.4.5.1.1.2', type: 'gauge', value: 3020 },
      { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 0 }, // Down port speed = 0, must infer 10G SFP+ from TenGigabitEthernet!
      { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 10000 },
      { oid: '1.3.6.1.2.1.31.1.1.1.15.49', type: 'gauge', value: 40000 },
      { oid: '1.3.6.1.2.1.31.1.1.1.15.100', type: 'gauge', value: 10000 },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.1', type: 'octet', value: 'CUST-MOCK-01' },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.2', type: 'octet', value: 'CUST-MOCK-02' },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.49', type: 'octet', value: 'Uplink Core-Z' },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.100', type: 'octet', value: 'LAG Customer Agg' },
      { oid: '1.2.840.10006.300.43.1.2.1.1.13.2', type: 'int', value: 100 } // port 2 attached to Port-Channel1 (100)
    ].sort((a, b) => oidCmp(a.oid, b.oid));

    const mockAgent = dgram.createSocket('udp4');
    mockAgent.on('message', (msg, rinfo) => {
      try {
        const reqPdu = decodeSnmpPduPacket(msg);
        if (reqPdu.community !== 'public-demo') return;
        const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
        const maxRep = reqPdu.pduTag === 0xA5 ? Math.max(1, Math.min(16, reqPdu.errorIndex || 8)) : 1;
        const outVbs = [];
        let cursor = startOid;
        for (let i = 0; i < maxRep; i++) {
          const nextEntry = mockMib.find(item => oidCmp(item.oid, cursor) > 0);
          if (!nextEntry) {
            outVbs.push({ oid: cursor, type: 'endOfMibView' });
            break;
          }
          outVbs.push(nextEntry);
          cursor = nextEntry.oid;
        }
        const respBuf = encodeSnmpResponsePacket({
          community: reqPdu.community,
          requestId: reqPdu.requestId,
          varbinds: outVbs
        });
        mockAgent.send(respBuf, rinfo.port, rinfo.address);
      } catch (_e) {}
    });

    await new Promise(resolve => mockAgent.bind(0, '127.0.0.1', resolve));
    const mockPort = mockAgent.address().port;

    try {
      snmpPoller.port = mockPort;
      // Save switch with ONLY DC, Rack, Management IP & SNMP Community (blank hostname/vendor/model!)
      const swPollRes = await runtime2.callRpc('apiSaveSwitch', [token, {
        dcId: 'DC-ALPHA',
        rackId: rackUdp.rackId,
        managementIp: '127.0.0.1',
        snmpCommunity: 'public-demo',
        status: 'Active'
      }]);
      assert.strictEqual(swPollRes.success, true);

      // Click "↻ SNMP" -> POST /api/rpc apiSyncSwitchSnmpNow -> live UDP walk -> full auto-discovery into MySQL!
      const syncRpc = await httpRequest(`${baseUrl}/api/rpc`, 'POST', {
        fn: 'apiSyncSwitchSnmpNow',
        args: [token, swPollRes.switchId]
      });
      assert.strictEqual(syncRpc.status, 200);
      const syncJson = JSON.parse(syncRpc.body);
      assert.strictEqual(syncJson.ok, true);
      assert.strictEqual(syncJson.result.vendor, 'Arista');
      assert.strictEqual(syncJson.result.model, 'DCS-7050S-52');
      assert.strictEqual(syncJson.result.hostname, 'SW-ARISTA-ZTP-01');
      assert.strictEqual(syncJson.result.totalPortsPolled, 4);
      assert.strictEqual(syncJson.result.upCount, 3);
      assert.strictEqual(syncJson.result.downCount, 1);
      assert.strictEqual(syncJson.result.createdPorts, 4);
      assert.strictEqual(syncJson.result.createdVlans, 2);

      const invPoll = await runtime2.callRpc('apiGetInventoryOverview', [token]);
      const polledPorts = invPoll.ports.filter(p => p.SWITCH_ID === swPollRes.switchId);
      const mp1 = polledPorts.find(p => p.PORT_NAME === 'TenGigabitEthernet1/1');
      const mp2 = polledPorts.find(p => p.PORT_NAME === 'TenGigabitEthernet1/2');
      const mp49 = polledPorts.find(p => p.PORT_NAME === 'FortyGigabitEthernet1/49');
      const mpLag = polledPorts.find(p => p.PORT_NAME === 'Port-Channel1');
      assert.strictEqual(mp1.OPERATIONAL_STATUS, 'Down');
      assert.strictEqual(mp1.PORT_TYPE, '10G SFP+'); // inferred even with speedMbps=0
      assert.ok(mp1.NOTES.includes('CUST-MOCK-01') && mp1.NOTES.includes('3010'));
      assert.strictEqual(mp2.BONDING_GROUP, 'Po1'); // mapped via dot3adAggPortAttachedAggID -> Port-Channel1
      assert.strictEqual(mp49.OPERATIONAL_STATUS, 'Up');
      assert.strictEqual(mp49.PORT_TYPE, '40G QSFP+');
      assert.strictEqual(mp49.PORT_ROLE, 'Uplink');
      assert.ok(mp49.NOTES.includes('3010') && mp49.NOTES.includes('3020'), 'Trunk port 49 must map both egress VLANs from Q-BRIDGE PortList bitmask');
      assert.strictEqual(mpLag.IS_BONDING, true);
      assert.strictEqual(mpLag.PORT_TYPE, 'LAG / Bonding');

      const swVlans = invPoll.vlans.filter(v => v.SWITCH_ID === swPollRes.switchId);
      assert.ok(swVlans.some(v => String(v.VLAN_ID) === '3010' && v.VLAN_NAME === 'VLAN-CUST-3010'));
      const polledSwObj = invPoll.switches.find(s => s.SWITCH_ID === swPollRes.switchId);
      assert.strictEqual(polledSwObj.HOSTNAME, 'SW-ARISTA-ZTP-01');
      assert.strictEqual(polledSwObj.VENDOR, 'Arista');
      assert.strictEqual(polledSwObj.MODEL, 'DCS-7050S-52');
      assert.strictEqual(polledSwObj.SNMP_HEALTH.state, 'connected');
      assert.strictEqual(polledSwObj.SNMP_HEALTH.label, 'SNMP Connected');

      // Now simulate port coming back Up on the live switch + background pollAllSwitches()!
      const op1 = mockMib.find(m => m.oid === '1.3.6.1.2.1.2.2.1.8.1');
      op1.value = 1;
      await snmpPoller.pollAllSwitches();
      const portsAfterPoll2 = await runtime2.callRpc('apiGetPortsBySwitch', [token, swPollRes.switchId, true]);
      assert.strictEqual(portsAfterPoll2.find(p => p.PORT_NAME === 'TenGigabitEthernet1/1').OPERATIONAL_STATUS, 'Up');

      // Close mock UDP switch agent -> pollAllSwitches() & manual sync must mark Switch as Disconnected cleanly!
      await new Promise(resolve => mockAgent.close(resolve));
      snmpPoller.timeoutMs = 500;
      await snmpPoller.pollAllSwitches();
      const invDisconnected = await runtime2.callRpc('apiGetInventoryOverview', [token]);
      const discSw = invDisconnected.switches.find(s => s.SWITCH_ID === swPollRes.switchId);
      assert.strictEqual(discSw.SNMP_HEALTH.state, 'disconnected');
      assert.strictEqual(discSw.SNMP_HEALTH.label, 'SNMP Disconnected');
      assert.ok(discSw.SNMP_HEALTH.reason.includes('SNMP v2c timeout'));

      console.log('6. Testing SNMP Version Selector (v2c / v1 / auto fallback), Saturated 32-bit ifSpeed & Cisco VTP/VM/Trunk VLAN MIBs...');
      // Build a Cisco trunk bitmask with VLAN 150 (byte 18, bit 6 -> 0x02) and VLAN 250 (byte 31, bit 2 -> 0x20)
      const ciscoTrunkMask = Buffer.alloc(128, 0);
      ciscoTrunkMask[Math.floor(150 / 8)] |= (0x80 >> (150 % 8));
      ciscoTrunkMask[Math.floor(250 / 8)] |= (0x80 >> (250 % 8));
      const ciscoV1Mib = [
        { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), WS-C2960X-24TS-L' },
        { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.9.1.1745' },
        { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-CISCO-V1-01.corp' },
        { oid: '1.3.6.1.2.1.2.2.1.2.10101', type: 'octet', value: 'GigabitEthernet1/0/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.10201', type: 'octet', value: 'TenGigabitEthernet1/0/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.10202', type: 'octet', value: 'TenGigabitEthernet1/0/2' },
        { oid: '1.3.6.1.2.1.2.2.1.3.10101', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.10201', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.10202', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.5.10101', type: 'gauge', value: 1000000000 },
        { oid: '1.3.6.1.2.1.2.2.1.5.10201', type: 'gauge', value: 4294967295 }, // 32-bit saturated >=10G!
        { oid: '1.3.6.1.2.1.2.2.1.5.10202', type: 'gauge', value: 0 },
        { oid: '1.3.6.1.2.1.2.2.1.8.10101', type: 'int', value: 1 }, // Up
        { oid: '1.3.6.1.2.1.2.2.1.8.10201', type: 'int', value: 1 }, // Up
        { oid: '1.3.6.1.2.1.2.2.1.8.10202', type: 'int', value: 2 }, // Down
        { oid: '1.3.6.1.2.1.31.1.1.1.1.10101', type: 'octet', value: 'Gi1/0/1' },
        { oid: '1.3.6.1.2.1.31.1.1.1.1.10201', type: 'octet', value: 'Te1/0/1' },
        { oid: '1.3.6.1.2.1.31.1.1.1.1.10202', type: 'octet', value: 'Te1/0/2' },
        { oid: '1.3.6.1.2.1.31.1.1.1.18.10101', type: 'octet', value: 'CUST-ACC-150' },
        { oid: '1.3.6.1.2.1.31.1.1.1.18.10201', type: 'octet', value: 'Uplink Dist-Core' },
        { oid: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.150', type: 'octet', value: 'CUST-VLAN-150' },
        { oid: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.250', type: 'octet', value: 'CORE-VLAN-250' },
        { oid: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.1002', type: 'octet', value: 'fddi-default' },
        { oid: '1.3.6.1.4.1.9.9.46.1.6.1.1.4.10201', type: 'octet', value: ciscoTrunkMask },
        { oid: '1.3.6.1.4.1.9.9.68.1.2.2.1.2.10101', type: 'int', value: 150 }
      ].sort((a, b) => oidCmp(a.oid, b.oid));

      const v1Agent = dgram.createSocket('udp4');
      let v1Hits = 0;
      let v2RejectedHits = 0;
      v1Agent.on('message', (msg, rinfo) => {
        try {
          const reqPdu = decodeSnmpPduPacket(msg);
          if (reqPdu.community !== 'v1-secret') return;
          if (reqPdu.versionNum !== 0) {
            v2RejectedHits++;
            return;
          }
          v1Hits++;
          const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
          const nextEntry = ciscoV1Mib.find(item => oidCmp(item.oid, startOid) > 0);
          const respBuf = encodeSnmpResponsePacket({
            version: 0,
            community: reqPdu.community,
            requestId: reqPdu.requestId,
            errorStatus: nextEntry ? 0 : 2, // SNMPv1 noSuchName at end of MIB
            errorIndex: nextEntry ? 0 : 1,
            varbinds: nextEntry ? [nextEntry] : [{ oid: startOid, type: 'null', value: null }]
          });
          v1Agent.send(respBuf, rinfo.port, rinfo.address);
        } catch (_e) {}
      });
      await new Promise(resolve => v1Agent.bind(0, '127.0.0.1', resolve));
      try {
        snmpPoller.port = v1Agent.address().port;
        snmpPoller.timeoutMs = 600;
        // 6a. Auto mode (v2c -> v1 fallback)
        const ciscoAutoSw = await runtime2.callRpc('apiSaveSwitch', [token, {
          dcId: 'DC-ALPHA',
          rackId: rackUdp.rackId,
          managementIp: '127.0.0.1',
          snmpVersion: 'auto',
          snmpCommunity: 'v1-secret',
          status: 'Active'
        }]);
        const ciscoSync = await snmpPoller.syncSwitchNow(ciscoAutoSw.switchId, 'TEST_AUTO_V1');
        assert.ok(v2RejectedHits >= 1 && v1Hits >= 5, 'Auto mode must try SNMPv2c first then fall back to SNMPv1 GetNext');
        // 6b. Explicit v1 mode must go straight to SNMPv1 with zero v2c attempts
        const v2BeforeExplicitV1 = v2RejectedHits;
        await runtime2.callRpc('apiSaveSwitch', [token, {
          switchId: ciscoAutoSw.switchId,
          dcId: 'DC-ALPHA',
          rackId: rackUdp.rackId,
          hostname: 'SW-CISCO-V1-01',
          vendor: 'Cisco',
          model: 'WS-C2960X-24TS-L',
          managementIp: '127.0.0.1',
          snmpVersion: 'v1',
          snmpCommunity: 'v1-secret',
          status: 'Active'
        }]);
        await snmpPoller.syncSwitchNow(ciscoAutoSw.switchId, 'TEST_DIRECT_V1');
        assert.strictEqual(v2RejectedHits, v2BeforeExplicitV1, 'Explicit SNMP v1 mode must skip v2c completely');
        assert.strictEqual(ciscoSync.vendor, 'Cisco');
        assert.strictEqual(ciscoSync.model, 'WS-C2960X-24TS-L');
        assert.strictEqual(ciscoSync.hostname, 'SW-CISCO-V1-01');
        const invV1 = await runtime2.callRpc('apiGetInventoryOverview', [token]);
        const v1Ports = invV1.ports.filter(p => p.SWITCH_ID === ciscoAutoSw.switchId);
        const gi1 = v1Ports.find(p => p.PORT_NAME === 'Gi1/0/1');
        const te1 = v1Ports.find(p => p.PORT_NAME === 'Te1/0/1');
        const te2 = v1Ports.find(p => p.PORT_NAME === 'Te1/0/2');
        assert.strictEqual(gi1.PORT_TYPE, '1G SFP');
        assert.ok(gi1.NOTES.includes('Access VLAN 150'), 'Cisco vmVlan must populate Access VLAN 150 on Gi1/0/1');
        assert.strictEqual(te1.PORT_TYPE, '10G SFP+', 'Saturated 32-bit ifSpeed 4294967295 must keep Te1/0/1 as 10G SFP+');
        assert.ok(te1.NOTES.includes('150') && te1.NOTES.includes('250'), 'Cisco vlanTrunkPortVlansEnabled must map Trunk VLANs 150 & 250 on Te1/0/1');
        assert.strictEqual(te2.PORT_TYPE, '10G SFP+', 'Down Te1/0/2 with speed 0 must stay 10G SFP+');
        const v1Vlans = invV1.vlans.filter(v => v.SWITCH_ID === ciscoAutoSw.switchId);
        assert.strictEqual(v1Vlans.some(v => String(v.VLAN_ID) === '150' && v.VLAN_NAME === 'CUST-VLAN-150'), true);
        assert.strictEqual(v1Vlans.some(v => String(v.VLAN_ID) === '250' && v.VLAN_NAME === 'CORE-VLAN-250'), true);
        assert.strictEqual(v1Vlans.some(v => String(v.VLAN_ID) === '1002'), false, 'Cisco reserved VLAN 1002 must be excluded');
      } finally {
        try { await new Promise(resolve => v1Agent.close(resolve)); } catch (_e) {}
      }

      console.log('7. Testing Universal Multi-Vendor LAG Discovery (ifStackStatus static/Down + dot3ad + Huawei hwTrunk + mid-walk GetBulk drop)...');
      // 7a. Arista switch where dot3adAggPortAttachedAggID returns 0 for static Po8 & Down Po3, while ifStackStatus carries all members + simulate 1 mid-walk GetBulk drop!
      const aristaLagMib = [
        { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Arista Networks EOS version 4.29 running on DCS-7060CX-32S' },
        { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.30065.1.3011.7060' },
        { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-ARISTA-LAG-LIVE' },
        { oid: '1.3.6.1.2.1.2.2.1.2.1001', type: 'octet', value: 'Ethernet1/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.2001', type: 'octet', value: 'Ethernet2/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.3001', type: 'octet', value: 'Ethernet3/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.1000003', type: 'octet', value: 'Port-Channel3' },
        { oid: '1.3.6.1.2.1.2.2.1.2.1000008', type: 'octet', value: 'Port-Channel8' },
        { oid: '1.3.6.1.2.1.2.2.1.3.1001', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.2001', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.3001', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.1000003', type: 'int', value: 161 },
        { oid: '1.3.6.1.2.1.2.2.1.3.1000008', type: 'int', value: 161 },
        { oid: '1.3.6.1.2.1.2.2.1.8.1001', type: 'int', value: 1 }, // Up
        { oid: '1.3.6.1.2.1.2.2.1.8.2001', type: 'int', value: 1 }, // Up
        { oid: '1.3.6.1.2.1.2.2.1.8.3001', type: 'int', value: 2 }, // Down
        { oid: '1.3.6.1.2.1.2.2.1.8.1000003', type: 'int', value: 2 }, // Down
        { oid: '1.3.6.1.2.1.2.2.1.8.1000008', type: 'int', value: 1 }, // Up
        { oid: '1.3.6.1.2.1.31.1.1.1.15.1001', type: 'gauge', value: 100000 },
        { oid: '1.3.6.1.2.1.31.1.1.1.15.2001', type: 'gauge', value: 100000 },
        { oid: '1.3.6.1.2.1.31.1.1.1.15.3001', type: 'gauge', value: 0 },
        { oid: '1.3.6.1.2.1.31.1.1.1.18.1000008', type: 'octet', value: 'Uplink Peer-Core-08' },
        // IF-MIB::ifStackStatus carries ALL static + Down LAG members!
        { oid: '1.3.6.1.2.1.31.1.2.1.3.1000003.3001', type: 'int', value: 1 },
        { oid: '1.3.6.1.2.1.31.1.2.1.3.1000008.1001', type: 'int', value: 1 },
        { oid: '1.3.6.1.2.1.31.1.2.1.3.1000008.2001', type: 'int', value: 1 },
        // dot3adAggPortAttachedAggID returns 0 for static & Down ports (previously caused ifStackStatus to be skipped!)
        { oid: '1.2.840.10006.300.43.1.2.1.1.13.1001', type: 'int', value: 0 },
        { oid: '1.2.840.10006.300.43.1.2.1.1.13.2001', type: 'int', value: 0 },
        { oid: '1.2.840.10006.300.43.1.2.1.1.13.3001', type: 'int', value: 0 }
      ].sort((a, b) => oidCmp(a.oid, b.oid));

      // 7b. Huawei switch using proprietary HUAWEI-IF-EXT-MIB hwTrunkIfIndex + hwTrunkMemStatus (static Eth-Trunk1)
      const hwLagMib = [
        { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Huawei Versatile Routing Platform Software CE6881-48S6CQ' },
        { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.2011.2.239.42' },
        { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-HW-LAG-LIVE' },
        { oid: '1.3.6.1.2.1.2.2.1.2.10', type: 'octet', value: '10GE1/0/1' },
        { oid: '1.3.6.1.2.1.2.2.1.2.11', type: 'octet', value: '10GE1/0/2' },
        { oid: '1.3.6.1.2.1.2.2.1.2.90', type: 'octet', value: 'Eth-Trunk1' },
        { oid: '1.3.6.1.2.1.2.2.1.3.10', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.11', type: 'int', value: 6 },
        { oid: '1.3.6.1.2.1.2.2.1.3.90', type: 'int', value: 161 },
        { oid: '1.3.6.1.2.1.2.2.1.8.10', type: 'int', value: 1 },
        { oid: '1.3.6.1.2.1.2.2.1.8.11', type: 'int', value: 1 },
        { oid: '1.3.6.1.2.1.2.2.1.8.90', type: 'int', value: 1 },
        { oid: '1.3.6.1.2.1.31.1.1.1.15.10', type: 'gauge', value: 10000 },
        { oid: '1.3.6.1.2.1.31.1.1.1.15.11', type: 'gauge', value: 10000 },
        { oid: '1.3.6.1.4.1.2011.5.25.41.1.3.3.1.4.1', type: 'int', value: 90 }, // hwTrunkIndex 1 -> ifIndex 90 (Eth-Trunk1)
        { oid: '1.3.6.1.4.1.2011.5.25.41.1.4.1.1.3.1.10', type: 'int', value: 1 }, // member 10GE1/0/1
        { oid: '1.3.6.1.4.1.2011.5.25.41.1.4.1.1.3.1.11', type: 'int', value: 1 }  // member 10GE1/0/2
      ].sort((a, b) => oidCmp(a.oid, b.oid));

      const lagAgent = dgram.createSocket('udp4');
      let droppedMidBulkOnce = false;
      lagAgent.on('message', (msg, rinfo) => {
        try {
          const reqPdu = decodeSnmpPduPacket(msg);
          const mib = reqPdu.community === 'arista-lag' ? aristaLagMib : (reqPdu.community === 'hw-lag' ? hwLagMib : null);
          if (!mib) return;
          const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
          // Simulate a mid-walk GetBulk drop on ifDescr after Ethernet1/1 to verify seamless GetNext recovery!
          if (reqPdu.community === 'arista-lag' && reqPdu.pduTag === 0xA5 && startOid === '1.3.6.1.2.1.2.2.1.2.1001' && !droppedMidBulkOnce) {
            droppedMidBulkOnce = true;
            return;
          }
          // Return small chunks (2 rows per bulk) on ifDescr so cursor advances through 1001 mid-walk
          const maxRep = reqPdu.pduTag === 0xA5 ? (startOid.startsWith('1.3.6.1.2.1.2.2.1.2') ? 1 : 8) : 1;
          const outVbs = [];
          let cursor = startOid;
          for (let i = 0; i < maxRep; i++) {
            const nextEntry = mib.find(item => oidCmp(item.oid, cursor) > 0);
            if (!nextEntry) {
              outVbs.push({ oid: cursor, type: 'endOfMibView' });
              break;
            }
            outVbs.push(nextEntry);
            cursor = nextEntry.oid;
          }
          const respBuf = encodeSnmpResponsePacket({
            community: reqPdu.community,
            requestId: reqPdu.requestId,
            varbinds: outVbs
          });
          lagAgent.send(respBuf, rinfo.port, rinfo.address);
        } catch (_e) {}
      });
      await new Promise(resolve => lagAgent.bind(0, '127.0.0.1', resolve));
      try {
        snmpPoller.port = lagAgent.address().port;
        snmpPoller.timeoutMs = 500;
        const arSw = await runtime2.callRpc('apiSaveSwitch', [token, {
          dcId: 'DC-ALPHA', rackId: rackUdp.rackId, managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'arista-lag', status: 'Active'
        }]);
        await snmpPoller.syncSwitchNow(arSw.switchId, 'TEST_ARISTA_LAG');
        const hwSw = await runtime2.callRpc('apiSaveSwitch', [token, {
          dcId: 'DC-ALPHA', rackId: rackUdp.rackId, managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'hw-lag', status: 'Active'
        }]);
        await snmpPoller.syncSwitchNow(hwSw.switchId, 'TEST_HW_LAG');

        const invLag = await runtime2.callRpc('apiGetInventoryOverview', [token]);
        const arPorts = invLag.ports.filter(p => p.SWITCH_ID === arSw.switchId);
        assert.strictEqual(droppedMidBulkOnce, true, 'Mid-walk GetBulk drop test must have triggered');
        assert.strictEqual(arPorts.length, 5, 'Mid-walk GetBulk->GetNext step-down must recover all 5 Arista interfaces without truncation');
        assert.strictEqual(arPorts.find(p => p.PORT_NAME === 'Ethernet1/1').BONDING_GROUP, 'Po8', 'Static Po8 member Ethernet1/1 must be discovered via ifStackStatus even when dot3adAttachedAggID=0');
        assert.strictEqual(arPorts.find(p => p.PORT_NAME === 'Ethernet2/1').BONDING_GROUP, 'Po8', 'Static Po8 member Ethernet2/1 must be discovered via ifStackStatus');
        assert.strictEqual(arPorts.find(p => p.PORT_NAME === 'Ethernet3/1').BONDING_GROUP, 'Po3', 'Down Po3 member Ethernet3/1 must be discovered via ifStackStatus');

        const hwPorts = invLag.ports.filter(p => p.SWITCH_ID === hwSw.switchId);
        assert.strictEqual(hwPorts.find(p => p.PORT_NAME === '10GE1/0/1').BONDING_GROUP, 'Eth-Trunk1', 'Huawei Eth-Trunk1 member 10GE1/0/1 must be discovered via hwTrunkMemTable');
        assert.strictEqual(hwPorts.find(p => p.PORT_NAME === '10GE1/0/2').BONDING_GROUP, 'Eth-Trunk1', 'Huawei Eth-Trunk1 member 10GE1/0/2 must be discovered via hwTrunkMemTable');

        console.log('8. Testing Full NOC Telemetry over UDP (Traffic 64-bit bps, CRC delta, LLDP Auto-Uplink, Optical DDM, Health, Tiered Fast Poll & Notification Alerts)...');
        let nocInOctets = 1000000000;
        let nocOutOctets = 500000000;
        let nocInErr = 10;
        let nocPort1Oper = 1; // Up initially, then flips Down on poll 2!
        const buildNocMib = () => ([
          { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Huawei Versatile Routing Platform Software CE6881-48S6CQ' },
          { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.2011.2.239.42' },
          { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 8640000 }, // 1 day uptime
          { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-NOC-UDP-01' },
          { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: '10GE1/0/1' },
          { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: '100GE1/0/1' },
          { oid: '1.3.6.1.2.1.2.2.1.2.3', type: 'octet', value: '10GE1/0/3' },
          { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
          { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
          { oid: '1.3.6.1.2.1.2.2.1.3.3', type: 'int', value: 6 },
          { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: nocPort1Oper },
          { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
          { oid: '1.3.6.1.2.1.2.2.1.8.3', type: 'int', value: 6 }, // RFC 2863 notPresent (empty SFP cage -> must be Down/Kosong!)
          { oid: '1.3.6.1.2.1.2.2.1.9.1', type: 'timeticks', value: 8600000 },
          { oid: '1.3.6.1.2.1.2.2.1.14.1', type: 'counter32', value: nocInErr },
          { oid: '1.3.6.1.2.1.31.1.1.1.6.1', type: 'gauge', value: nocInOctets },
          { oid: '1.3.6.1.2.1.31.1.1.1.10.1', type: 'gauge', value: nocOutOctets },
          { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 10000 },
          { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 100000 },
          { oid: '1.3.6.1.2.1.47.1.1.1.1.7.101', type: 'octet', value: '10GE1/0/1' },
          { oid: '1.0.8802.1.1.2.1.3.7.1.3.2', type: 'octet', value: '100GE1/0/1' },
          { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.2.1', type: 'octet', value: '100GE1/0/2' },
          { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.2.1', type: 'octet', value: 'SW-CORE-BDG.corp' },
          { oid: '1.3.6.1.2.1.17.7.1.2.2.1.2.100.1.2.3.4.5.6', type: 'int', value: 1 },
          { oid: '1.3.6.1.2.1.17.7.1.2.2.1.2.100.1.2.3.4.5.7', type: 'int', value: 1 },
          { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5.1', type: 'int', value: 31 },
          { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.7.1', type: 'int', value: 52 },
          { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.11.1', type: 'int', value: 43 },
          { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.8.101', type: 'int', value: -2680 }, // -26.8 dBm critical!
          { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.9.101', type: 'int', value: -290 }   // -2.9 dBm Tx
        ]).sort((a, b) => oidCmp(a.oid, b.oid));

        const nocAgent = dgram.createSocket('udp4');
        nocAgent.on('message', (msg, rinfo) => {
          try {
            const reqPdu = decodeSnmpPduPacket(msg);
            if (reqPdu.community !== 'noc-udp') return;
            const mib = buildNocMib();
            // Support exact GetRequest (0xA0) for single-port real-time live traffic polling!
            if (reqPdu.pduTag === 0xA0) {
              const outVbs = (reqPdu.varbinds || []).map(vb => {
                const exact = mib.find(item => item.oid === vb.oid);
                return exact || { oid: vb.oid, type: 'noSuchObject' };
              });
              nocAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
              return;
            }
            const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
            const maxRep = reqPdu.pduTag === 0xA5 ? 10 : 1;
            const outVbs = [];
            let cursor = startOid;
            for (let i = 0; i < maxRep; i++) {
              const nextEntry = mib.find(item => oidCmp(item.oid, cursor) > 0);
              if (!nextEntry) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
              outVbs.push(nextEntry);
              cursor = nextEntry.oid;
            }
            nocAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
          } catch (_e) {}
        });
        await new Promise(resolve => nocAgent.bind(0, '127.0.0.1', resolve));
        try {
          snmpPoller.port = nocAgent.address().port;
          const nocSwRes = await runtime2.callRpc('apiSaveSwitch', [token, {
            dcId: 'DC-ALPHA', rackId: rackUdp.rackId, managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'noc-udp', status: 'Active'
          }]);
          // Poll 1 (Full Tier): populates LLDP, Optics DDM, Health, MACs, initial counters
          const p1Res = await snmpPoller.syncSwitchNow(nocSwRes.switchId, 'TEST_NOC_1');
          assert.strictEqual(p1Res.telemetry.cpuPct, 31);
          assert.strictEqual(p1Res.telemetry.memPct, 52);
          assert.strictEqual(p1Res.telemetry.tempC, 43);
          assert.strictEqual(p1Res.telemetry.lldpCount, 1);
          assert.strictEqual(p1Res.telemetry.opticAlertCount, 1);

          // Wait 600ms, advance octets + CRC errors, flip 10GE1/0/1 Down -> Poll 2 (Fast Tier via walkSwitch!)
          await new Promise(r => setTimeout(r, 600));
          nocInOctets += 12500000;  // +100 Mb in ~0.6s -> >100 Mbps
          nocOutOctets += 6250000;
          nocInErr += 75;
          nocPort1Oper = 2; // Down!
          const fastSnap = await snmpPoller.walkSwitch(runtime2.getSwitchTarget(nocSwRes.switchId));
          assert.strictEqual(fastSnap.polledTier, 'fast', 'Second cycle within slowIntervalMs must run lightweight fast tier');
          await runtime2.ingestSnmpPollSnapshot(fastSnap, 'TEST_NOC_2');

          const invNoc = await runtime2.callRpc('apiGetInventoryOverview', [token]);
          const p1After = invNoc.ports.find(p => p.SWITCH_ID === nocSwRes.switchId && p.PORT_NAME === '10GE1/0/1');
          const p2After = invNoc.ports.find(p => p.SWITCH_ID === nocSwRes.switchId && p.PORT_NAME === '100GE1/0/1');
          const p3After = invNoc.ports.find(p => p.SWITCH_ID === nocSwRes.switchId && p.PORT_NAME === '10GE1/0/3');
          assert.ok(p3After && p3After.OPERATIONAL_STATUS === 'Down', 'UDP ifOperStatus=6 (notPresent empty cage) must be persisted as Down, NEVER Up');
          assert.ok(p1After.SNMP_METRICS.inBps > 0 && p1After.SNMP_METRICS.outBps > 0, 'Traffic bps must be computed across polls');
          assert.strictEqual(p1After.SNMP_METRICS.errDelta, 75, 'Error delta must reflect +75 CRC errors');
          assert.strictEqual(p1After.SNMP_METRICS.rxDbm, -26.8, 'Slow-tier optical Rx dBm must persist across fast-tier poll');
          assert.strictEqual(p1After.SNMP_METRICS.macCount, 2, 'Slow-tier MAC count must persist across fast-tier poll');
          assert.strictEqual(p2After.PORT_ROLE, 'Uplink', 'LLDP neighbor must auto-promote 100GE1/0/1 to Uplink');
          assert.ok(p2After.UPLINK_TARGET.includes('SW-CORE-BDG (100GE1/0/2)'));

          const ntfsUdp = await runtime2.callRpc('apiGetNotifications', [token, false]);
          assert.ok(ntfsUdp.some(n => n.TITLE.includes('Port Mati: SW-NOC-UDP-01 (10GE1/0/1)')), 'UDP port Down transition must push Notification Center alert');
          assert.ok(ntfsUdp.some(n => n.TITLE.includes('Optik Kritis: SW-NOC-UDP-01 (10GE1/0/1)')), 'UDP critical optic Rx -26.8 dBm must push Notification Center alert');

          // 8b. Verify Real-Time Single-Port Live Traffic SNMP GET (apiPollPortLiveTraffic)
          nocPort1Oper = 1;
          await new Promise(r => setTimeout(r, 850));
          nocInOctets += 25000000;  // +200 Mb
          nocOutOctets += 12500000; // +100 Mb
          const liveTick1 = await runtime2.callRpc('apiPollPortLiveTraffic', [token, nocSwRes.switchId, p1After.PORT_ID]);
          assert.strictEqual(liveTick1.supported, true, 'Single-port live SNMP GET must be supported on SNMP switch');
          assert.strictEqual(liveTick1.live, true);
          assert.strictEqual(liveTick1.operStatus, 'Up');
          assert.ok(liveTick1.inBps > 0 && liveTick1.outBps > 0, 'Tick 1 must bootstrap live bps seamlessly from poller counters');
          assert.ok(liveTick1.lastChangeAt && liveTick1.portUptimeSeconds >= 390 && liveTick1.portUptimeSeconds <= 420, 'Live SNMP GET must expose real portUptimeSeconds from ifLastChange & sysUpTime');

          await new Promise(r => setTimeout(r, 850));
          nocInOctets += 50000000;  // +400 Mb in ~0.85s
          nocOutOctets += 25000000; // +200 Mb in ~0.85s
          const liveTick2 = await runtime2.callRpc('apiPollPortLiveTraffic', [token, nocSwRes.switchId, p1After.PORT_ID]);
          assert.strictEqual(liveTick2.live, true);
          assert.strictEqual(liveTick2.waitingDelta, false);
          assert.ok(liveTick2.inBps > 100000000 && liveTick2.outBps > 50000000, 'Tick 2 must compute real-time bps from consecutive live UDP SNMP GET deltas');

          // 8c. Verify Active MAC Address decoding & Show-More on-demand FDB fetcher (apiGetPortActiveMacs)
          assert.ok(Array.isArray(p1After.SNMP_METRICS.macList) && p1After.SNMP_METRICS.macList.length === 2, 'macList must persist decoded MAC addresses from Q-BRIDGE FDB');
          assert.strictEqual(p1After.SNMP_METRICS.macList[0].mac, '01:02:03:04:05:06');
          assert.strictEqual(p1After.SNMP_METRICS.macList[0].vlan, '100');
          const macResCached = await runtime2.callRpc('apiGetPortActiveMacs', [token, nocSwRes.switchId, p1After.PORT_ID]);
          assert.strictEqual(macResCached.macs.length, 2);
          assert.strictEqual(macResCached.source, 'live_fdb_cache');
          // Simulate RAM cache miss (after restart) -> must walk FDB on-demand via UDP!
          snmpPoller._switchMacTable.clear();
          const macResLive = await runtime2.callRpc('apiGetPortActiveMacs', [token, nocSwRes.switchId, p1After.PORT_ID]);
          assert.strictEqual(macResLive.source, 'snmp_live_fdb');
          assert.strictEqual(macResLive.macs.length, 2);
          assert.ok(macResLive.macs.some(m => m.mac === '01:02:03:04:05:07' && m.vlan === '100'));

          console.log('9. Testing IPAM MySQL Persistence, CIS Client Reconciliation & Live UDP SNMP ARP Discovery...');
          const ipamScanner = new IpamScanner(runtime2, { snmpPort: 161, snmpTimeoutMs: 600, enablePing: false });
          runtime2.setIpamScanner(ipamScanner);

          const ipCust = await runtime2.callRpc('apiAddCustomer', [token, {
            customerName: 'PT Demo IPAM MySQL', companyName: 'PT Demo IPAM MySQL', customerType: 'Dedicated', status: 'Active', phone: '081900010001'
          }]);
          const ipSub = await runtime2.callRpc('apiSaveIpamSubnet', [token, {
            cidr: '198.51.100.0/24', subnetName: 'Test Pool ARP', vrf: 'Global Public', role: 'POP Pool', dcId: 'DC-ALPHA'
          }]);
          const ipImp = await runtime2.callRpc('apiCommitIpamImport', [token, {
            csvText: 'IP_OR_CIDR,NAMA_CLIENT,VRF,STATUS\n198.51.100.10,Demo IPAM MySQL,Global Public,Active\n198.51.100.20,CV Unmatched Test,Global Public,Active'
          }, { autoCreateParentSubnet: true }]);
          assert.strictEqual(ipImp.addressesInserted, 2);
          assert.strictEqual(ipImp.matchedCount, 1);

          const arpMib = [
            { oid: '1.3.6.1.2.1.4.22.1.2.10.198.51.100.10', type: 'octet', value: Buffer.from([0xaa, 0xbb, 0xcc, 0x01, 0x02, 0x03]) },
            { oid: '1.3.6.1.2.1.4.22.1.2.10.198.51.100.88', type: 'octet', value: Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x10, 0x20]) }
          ].sort((a, b) => oidCmp(a.oid, b.oid));
          const arpAgent = dgram.createSocket('udp4');
          arpAgent.on('message', (msg, rinfo) => {
            try {
              const reqPdu = decodeSnmpPduPacket(msg);
              const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
              const outVbs = [];
              let cursor = startOid;
              for (let i = 0; i < 10; i++) {
                const nextEntry = arpMib.find(item => oidCmp(item.oid, cursor) > 0);
                if (!nextEntry) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
                outVbs.push(nextEntry);
                cursor = nextEntry.oid;
              }
              arpAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
            } catch (_e) {}
          });
          await new Promise(resolve => arpAgent.bind(0, '127.0.0.1', resolve));
          try {
            ipamScanner.snmpPort = arpAgent.address().port;
            const scanRes = await runtime2.callRpc('apiTriggerIpamSubnetScan', [token, ipSub.subnetId, 'arp']);
            assert.strictEqual(scanRes.success, true);
            assert.strictEqual(scanRes.onlineCount, 2, 'ARP walk must discover both 198.51.100.10 and rogue 198.51.100.88');
            assert.strictEqual(scanRes.rogueDetected, 1, '198.51.100.88 must be flagged as rogue unrecorded active host');

            const ipamOv = await runtime2.callRpc('apiGetIpamOverview', [token, {}]);
            const addr10 = ipamOv.addresses.find(a => a.IP_ADDRESS === '198.51.100.10');
            assert.ok(addr10 && addr10.CUSTOMER_ID === ipCust.customerId && addr10.LIVE_STATUS === 'Online' && addr10.MAC_ADDRESS === 'AA:BB:CC:01:02:03');
            assert.ok(ipamOv.audit.liveAudit.some(l => l.ipAddress === '198.51.100.88' && l.macAddress === 'DE:AD:BE:EF:10:20'));

            const dbTables = pool._stats().tables;
            assert.ok(dbTables.get('IPAM_SUBNETS').size >= 1, 'IPAM_SUBNETS must persist in MySQL');
            assert.ok(dbTables.get('IPAM_ADDRESSES').size >= 3, 'IPAM_ADDRESSES must persist in MySQL');

            // 9b. Direct CLI MySQL Seeder (scripts/seed-ipam.js) using strictly dummy CSV (no UI upload required)
            const tmpCsv = path.join(os.tmpdir(), 'wizehub-ipam-cli-test-' + Date.now() + '.csv');
            fs.writeFileSync(tmpCsv, [
              'IP_OR_CIDR,RAW_CLIENT_NAME,VRF,ROLE,STATUS,NOTES',
              '203.0.113.0/24,,Global Public,POP Pool,Active,Dummy CLI Pool',
              '203.0.113.55,PT Demo IPAM MySQL,Global Public,Customer,Active,Administrator-DummyPass99'
            ].join('\n'), 'utf8');
            try {
              const cliRes = await seedIpamWithRuntime(runtime2, { filePath: tmpCsv, reconcileOnly: true, normalizeEntities: true });
              assert.strictEqual(cliRes.importResult.subnetsInserted, 1);
              assert.strictEqual(cliRes.importResult.addressesInserted, 1);
              assert.strictEqual(cliRes.importResult.matchedCount, 1, 'CLI seeder must auto-match existing CIS customer PT Demo IPAM MySQL');
              assert.strictEqual(cliRes.importResult.redactedCredentials, 1, 'CLI seeder must redact hyphenated Administrator- password');
              assert.ok(cliRes.reconcileResult && cliRes.reconcileResult.success === true);
              assert.ok(cliRes.normalizeResult && cliRes.normalizeResult.success === true);
              const persisted55 = Array.from(pool._stats().tables.get('IPAM_ADDRESSES').values()).find(r => r.IP_ADDRESS === '203.0.113.55');
              assert.ok(persisted55 && persisted55.CUSTOMER_ID === ipCust.customerId && !String(persisted55.NOTES).includes('DummyPass99'));
              assert.strictEqual(persisted55.OWNER_ENTITY, 'CIFO', 'Normalize CLI must persist OWNER_ENTITY in MySQL');
            } finally {
              try { fs.unlinkSync(tmpCsv); } catch (_e) {}
            }

            // 9c. PRD-CIS-IPAM-001 REST API v1 (/api/v1/ipam/*) + HTTP 409 Conflict + Smart Find + CLI Snippet
            const bearerHdr = { Authorization: 'Bearer ' + token };
            const unauthRest = await httpRequest(`${baseUrl}/api/v1/ipam/dashboard`, 'GET');
            assert.strictEqual(unauthRest.status, 401, 'Unauthenticated REST v1 call must return 401');

            const restDash = await httpRequest(`${baseUrl}/api/v1/ipam/dashboard?ownerEntity=CIFO`, 'GET', null, bearerHdr);
            assert.strictEqual(restDash.status, 200);
            assert.strictEqual(JSON.parse(restDash.body).ok, true);

            const restCreateA = await httpRequest(`${baseUrl}/api/v1/ipam/prefixes`, 'POST', {
              cidr: '198.18.10.0/24', subnetName: 'REST Pool BDG A', ownerEntity: 'CIFO', regionCode: 'BDG',
              vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-REST-01', vlanId: '410'
            }, bearerHdr);
            assert.strictEqual(restCreateA.status, 201);
            const restSubIdA = JSON.parse(restCreateA.body).result.subnetId;

            const restCreateB = await httpRequest(`${baseUrl}/api/v1/ipam/prefixes`, 'POST', {
              cidr: '198.18.11.0/24', subnetName: 'REST Pool BDG B', ownerEntity: 'CIFO', regionCode: 'BDG',
              vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-REST-01'
            }, bearerHdr);
            assert.strictEqual(restCreateB.status, 201);

            // Duplicate / overlap must return HTTP 409 Conflict over REST
            const restDup = await httpRequest(`${baseUrl}/api/v1/ipam/prefixes`, 'POST', {
              cidr: '198.18.10.0/24', vrf: 'Global Public'
            }, bearerHdr);
            assert.strictEqual(restDup.status, 409, 'Duplicate subnet via REST v1 must return HTTP 409 Conflict');

            const restSplit = await httpRequest(`${baseUrl}/api/v1/ipam/prefixes/${restSubIdA}/split`, 'POST', {
              targetPrefixLen: 29, count: 2, autoGateway: true, ticketNo: 'WO-REST-01'
            }, bearerHdr);
            assert.strictEqual(restSplit.status, 201);
            const splitChildId = JSON.parse(restSplit.body).result.subnets[0].subnetId;

            const restSmart = await httpRequest(`${baseUrl}/api/v1/ipam/smart-find?ownerEntity=CIFO&regionCode=BDG&prefixLen=29`, 'GET', null, bearerHdr);
            assert.strictEqual(restSmart.status, 200);
            assert.ok(JSON.parse(restSmart.body).result.recommendations.length >= 1);

            const restSnip = await httpRequest(`${baseUrl}/api/v1/ipam/prefixes/${splitChildId}/config-snippet?vendor=juniper`, 'GET', null, bearerHdr);
            assert.strictEqual(restSnip.status, 200);
            assert.ok(JSON.parse(restSnip.body).result.snippet.includes('set interfaces'));

            const restNorm = await httpRequest(`${baseUrl}/api/v1/ipam/normalize-entities`, 'POST', { createAggregates: true }, bearerHdr);
            assert.strictEqual(restNorm.status, 200);
            assert.ok(JSON.parse(restNorm.body).result.createdAggregateCidrs.includes('198.18.10.0/23'));

            const restLogs = await httpRequest(`${baseUrl}/api/v1/ipam/audit-logs?q=WO-REST-01`, 'GET', null, bearerHdr);
            assert.strictEqual(restLogs.status, 200);
            assert.ok(JSON.parse(restLogs.body).result.logs.length >= 1, 'REST audit logs must return WO-REST-01 split entry');

            // 9d. REST API v1 Slash Analytics, Free Availability Matrix & 1-Click Multi-Slash Provisioner
            const restSlash = await httpRequest(`${baseUrl}/api/v1/ipam/slash-analytics?ownerEntity=CIFO`, 'GET', null, bearerHdr);
            assert.strictEqual(restSlash.status, 200);
            const restSlashJson = JSON.parse(restSlash.body).result;
            assert.strictEqual(restSlashJson.bySlash.length, 9, 'Slash analytics must cover all 9 sizes (/24../32)');

            const restAvail = await httpRequest(`${baseUrl}/api/v1/ipam/availability?ownerEntity=CIFO&regionCode=BDG&prefixLen=30&quantity=2`, 'GET', null, bearerHdr);
            assert.strictEqual(restAvail.status, 200);
            const restAvailJson = JSON.parse(restAvail.body).result;
            assert.strictEqual(restAvailJson.matrix.length, 9);
            assert.ok(restAvailJson.candidates.length >= 2);

            const restProv = await httpRequest(`${baseUrl}/api/v1/ipam/provision`, 'POST', {
              prefixLen: 30, quantity: 2, ownerEntity: 'CIFO', regionCode: 'BDG',
              customerId: ipCust.customerId, status: 'Active', ticketNo: 'WO-REST-PROV', snippetVendor: 'mikrotik'
            }, bearerHdr);
            assert.strictEqual(restProv.status, 201);
            const restProvJson = JSON.parse(restProv.body).result;
            assert.strictEqual(restProvJson.count, 2);
            assert.ok(restProvJson.cliSnippet.includes('/ip address add'));

            const restProvDup = await httpRequest(`${baseUrl}/api/v1/ipam/provision`, 'POST', {
              prefixLen: 30, cidrs: [restProvJson.provisioned[0].cidr], ownerEntity: 'CIFO'
            }, bearerHdr);
            assert.strictEqual(restProvDup.status, 409, 'Re-provisioning occupied CIDR via REST must return 409 Conflict');

            const restCons = await httpRequest(`${baseUrl}/api/v1/ipam/consolidate-clusters`, 'POST', {}, bearerHdr);
            assert.strictEqual(restCons.status, 200);
            assert.strictEqual(JSON.parse(restCons.body).ok, true);

            console.log('10. Testing External CIS Integration REST API v1 (/api/v1/*, OpenAPI 3.0, DB API Keys, Scopes, Sanitization & Rate Limit 429)...');
            const openApiRes = await httpRequest(`${baseUrl}/api/v1/openapi.json`, 'GET');
            assert.strictEqual(openApiRes.status, 200);
            const openApiJson = JSON.parse(openApiRes.body);
            assert.strictEqual(openApiJson.openapi, '3.0.3');
            assert.ok(openApiJson.paths['/customers'] && openApiJson.paths['/inventory/switches'] && openApiJson.paths['/ipam/prefixes']);

            // Provision a DB-managed Read-Only API Key (rate limit 10/min)
            const createdKey = await runtime2.callRpc('apiCreateApiKey', [token, {
              name: 'External BI & NMS Connector',
              scopes: ['customers:read', 'bundling:read', 'inventory:read', 'interconnections:read', 'ipam:read', 'reports:read'],
              allowedIps: '127.0.0.1',
              rateLimitPerMin: 10
            }]);
            assert.strictEqual(createdKey.success, true);
            const apiKeyHdr = { 'X-API-Key': createdKey.plainKey };

            // 1) Status + Summary
            const stRes = await httpRequest(`${baseUrl}/api/v1/status`, 'GET', null, apiKeyHdr);
            assert.strictEqual(stRes.status, 200);
            assert.strictEqual(JSON.parse(stRes.body).result.authMode, 'api_key');
            assert.strictEqual(stRes.headers['x-ratelimit-limit'], '10');

            const sumRes = await httpRequest(`${baseUrl}/api/v1/summary`, 'GET', null, apiKeyHdr);
            assert.strictEqual(sumRes.status, 200);
            assert.ok(JSON.parse(sumRes.body).result.customers.totalCustomers >= 1);

            // 2) Customers + Detail
            const custListRes = await httpRequest(`${baseUrl}/api/v1/customers?page=1&pageSize=20`, 'GET', null, apiKeyHdr);
            assert.strictEqual(custListRes.status, 200);
            const custList = JSON.parse(custListRes.body).result;
            assert.ok(custList.items.some(c => c.CUSTOMER_ID === ipCust.customerId));

            const custDetRes = await httpRequest(`${baseUrl}/api/v1/customers/${ipCust.customerId}`, 'GET', null, apiKeyHdr);
            assert.strictEqual(custDetRes.status, 200);
            assert.strictEqual(JSON.parse(custDetRes.body).result.customer.CUSTOMER_ID, ipCust.customerId);

            // 3) Bundling, Sites & Interconnections
            const bndRes = await httpRequest(`${baseUrl}/api/v1/bundling`, 'GET', null, apiKeyHdr);
            assert.strictEqual(bndRes.status, 200);
            const siteRes = await httpRequest(`${baseUrl}/api/v1/sites`, 'GET', null, apiKeyHdr);
            assert.strictEqual(siteRes.status, 200);
            const connRes = await httpRequest(`${baseUrl}/api/v1/interconnections`, 'GET', null, apiKeyHdr);
            assert.strictEqual(connRes.status, 200);

            // 4) Inventory Switches — must NEVER expose SNMP_COMMUNITY and must mask MANAGEMENT_IP without inventory:mgmt_ip scope!
            const swListRes = await httpRequest(`${baseUrl}/api/v1/inventory/switches`, 'GET', null, apiKeyHdr);
            assert.strictEqual(swListRes.status, 200);
            const swApiItem = JSON.parse(swListRes.body).result.items.find(s => s.HOSTNAME === 'SW-UDP-REAL-01');
            assert.ok(swApiItem, 'External /api/v1/inventory/switches must return switch');
            assert.strictEqual(swApiItem.SNMP_COMMUNITY, undefined, 'REST API v1 must NEVER leak SNMP_COMMUNITY');
            assert.strictEqual(swApiItem.MANAGEMENT_IP, 'Restricted', 'REST API v1 must mask MANAGEMENT_IP without inventory:mgmt_ip scope');

            // 5) IPAM Addresses read allowed, but IPAM Write blocked (403 Forbidden) on Read-Only Key
            const addrApiRes = await httpRequest(`${baseUrl}/api/v1/ipam/addresses?ownerEntity=CIFO`, 'GET', null, apiKeyHdr);
            assert.strictEqual(addrApiRes.status, 200);
            assert.ok(Array.isArray(JSON.parse(addrApiRes.body).result.addresses));

            const forbiddenWrite = await httpRequest(`${baseUrl}/api/v1/ipam/provision`, 'POST', { prefixLen: 30, quantity: 1 }, apiKeyHdr);
            assert.strictEqual(forbiddenWrite.status, 403, 'Read-Only API Key must receive 403 on write endpoint');

            // 6) Trigger sliding-window Rate Limit (limit=10/min; we already sent 9 authorized requests above -> 10th OK, 11th -> 429!)
            const tenthReq = await httpRequest(`${baseUrl}/api/v1/inventory/data-centers`, 'GET', null, apiKeyHdr);
            assert.strictEqual(tenthReq.status, 200);
            const eleventhReq = await httpRequest(`${baseUrl}/api/v1/inventory/data-centers`, 'GET', null, apiKeyHdr);
            assert.strictEqual(eleventhReq.status, 429, 'Exceeding per-key rateLimitPerMin must return HTTP 429 Too Many Requests');
            assert.strictEqual(eleventhReq.headers['x-ratelimit-remaining'], '0');

            console.log('11. Testing Full-Section Check API (/api/v1/check/all, /check/:section & 100% CIS Module Coverage)...');
            assert.ok(openApiJson.paths['/check/all'] && openApiJson.paths['/check/{section}'] && openApiJson.paths['/inventory/snmp/status'] && openApiJson.paths['/settings/overview']);

            // Provision Full-Check Read-Only API Key (all 7 read scopes, rateLimit 120/min)
            const fullCheckKey = await runtime2.callRpc('apiCreateApiKey', [token, {
              name: 'NOC Full-Section Health Probe',
              scopes: ['customers:read', 'bundling:read', 'inventory:read', 'interconnections:read', 'ipam:read', 'reports:read', 'settings:read'],
              rateLimitPerMin: 120
            }]);
            const fullKeyHdr = { 'X-API-Key': fullCheckKey.plainKey };

            // 1) Unified /api/v1/check/all?includeData=true covers ALL 11 sections + 20 DB tables with strict sanitization
            const chkAllRes = await httpRequest(`${baseUrl}/api/v1/check/all?includeData=true&limit=10`, 'GET', null, fullKeyHdr);
            assert.strictEqual(chkAllRes.status, 200);
            const chkAll = JSON.parse(chkAllRes.body).result;
            assert.strictEqual(chkAll.summary.totalSections, 11);
            assert.strictEqual(chkAll.summary.checked, 11);
            assert.strictEqual(chkAll.summary.error, 0);
            assert.strictEqual(chkAll.summary.databaseTablesHealthy, 20);
            assert.ok(['OK', 'WARN', 'CRITICAL'].includes(chkAll.overallStatus));
            const chkSw = chkAll.sections.inventory.data.switches.find(s => s.HOSTNAME === 'SW-UDP-REAL-01');
            assert.ok(chkSw && chkSw.SNMP_COMMUNITY === undefined && chkSw.MANAGEMENT_IP === 'Restricted', '/check/all must sanitize switch credentials & MGMT IP');
            assert.ok(chkAll.sections.settings.data.users.every(u => u.PASSWORD_HASH === undefined && u.PASSWORD_SALT === undefined), '/check/all must never leak user password hashes');

            // 2) Single-section deep check + 404 unknown section + 403 missing scope
            const chkSnmpRes = await httpRequest(`${baseUrl}/api/v1/check/snmp`, 'GET', null, fullKeyHdr);
            assert.strictEqual(chkSnmpRes.status, 200);
            assert.strictEqual(JSON.parse(chkSnmpRes.body).result.section, 'snmp');

            const chk404Res = await httpRequest(`${baseUrl}/api/v1/check/not_a_section`, 'GET', null, fullKeyHdr);
            assert.strictEqual(chk404Res.status, 404);

            const limitedKey = await runtime2.callRpc('apiCreateApiKey', [token, {
              name: 'Customers Only Key',
              scopes: ['customers:read'],
              rateLimitPerMin: 60
            }]);
            const limHdr = { 'X-API-Key': limitedKey.plainKey };
            const limForb = await httpRequest(`${baseUrl}/api/v1/check/settings`, 'GET', null, limHdr);
            assert.strictEqual(limForb.status, 403, '/check/settings without settings:read must return 403');
            const limAll = await httpRequest(`${baseUrl}/api/v1/check/all`, 'GET', null, limHdr);
            assert.strictEqual(limAll.status, 200);
            const limAllBody = JSON.parse(limAll.body).result;
            assert.strictEqual(limAllBody.summary.checked, 1);
            assert.strictEqual(limAllBody.summary.skipped, 10);
            assert.strictEqual(limAllBody.sections.settings.status, 'SKIPPED_NO_SCOPE');

            // 3) Dedicated endpoints for every remaining section
            const allSectionEndpoints = [
              '/api/v1/interactions',
              `/api/v1/customers/${ipCust.customerId}/interactions`,
              '/api/v1/inventory/ports',
              '/api/v1/inventory/snmp/status',
              '/api/v1/inventory/snmp/traps',
              '/api/v1/ipam/prefix-analytics',
              '/api/v1/ipam/reconciliation',
              '/api/v1/ipam/audit',
              '/api/v1/notifications',
              '/api/v1/reports/customers',
              '/api/v1/reports/interconnections',
              '/api/v1/reports/quality',
              '/api/v1/reports/bundling',
              '/api/v1/reports/datacenter',
              '/api/v1/settings/overview',
              '/api/v1/settings/users',
              '/api/v1/settings/validation-rules',
              '/api/v1/settings/references',
              '/api/v1/settings/sync-status'
            ];
            for (const ep of allSectionEndpoints) {
              const r = await httpRequest(`${baseUrl}${ep}`, 'GET', null, fullKeyHdr);
              assert.strictEqual(r.status, 200, `Expected 200 for ${ep}, got ${r.status}: ${r.body}`);
            }

            // Double-check /api/v1/settings/users sanitization & /api/v1/inventory/snmp/status sanitization
            const usrRes = await httpRequest(`${baseUrl}/api/v1/settings/users`, 'GET', null, fullKeyHdr);
            assert.ok(JSON.parse(usrRes.body).result.items.every(u => u.PASSWORD_HASH === undefined && u.PASSWORD_SALT === undefined));
            const snmpStRes = await httpRequest(`${baseUrl}/api/v1/inventory/snmp/status`, 'GET', null, fullKeyHdr);
            const snmpStJson = JSON.parse(snmpStRes.body).result;
            assert.strictEqual(snmpStJson.listener.webhookSecret, undefined, 'SNMP status API must strip webhookSecret');
            assert.ok(snmpStJson.switchConnectivity.total >= 1);

            console.log('12. Testing Customer Duplicate Audit REST API, Split Payment Separation, CLI Dedup Script & Alias Resolution...');
            const { dedupCustomersWithRuntime } = require('../scripts/dedup-customers');
            const nowT12 = new Date();
            runtime2.sandbox.appendObjectsBatch_(runtime2.sandbox.DB.CUSTOMERS, [
              { CUSTOMER_ID: 'CUS-9101', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Bot Hotel Demo', COMPANY_NAME: 'PT Bot Hotel Demo', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-BOT-9100', SERVICE_TYPE: 'Enterprise 100 Mbps (Fresh Money)', MRR_AFTER_TAX: 'Rp 3.500.000', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-BOT-9100' }) },
              { CUSTOMER_ID: 'CUS-9102', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Bot Hotel Demo', COMPANY_NAME: 'PT Bot Hotel Demo', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-BOT-9100', SERVICE_TYPE: 'Enterprise 100 Mbps (Semi Barter 50:50)', MRR_AFTER_TAX: 'Rp 1.110.000', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-BOT-9100' }) }
            ]);
            const dupApiBefore = await httpRequest(`${baseUrl}/api/v1/customers/duplicates`, 'GET', null, fullKeyHdr);
            assert.strictEqual(dupApiBefore.status, 200);
            const dupBeforeJson = JSON.parse(dupApiBefore.body).result;
            assert.ok(dupBeforeJson.clusters.some(c => c.externalId === 'ID-BOT-9100'), '/api/v1/customers/duplicates must detect duplicate cluster');

            const cliDedupOut = await dedupCustomersWithRuntime(runtime2, { apply: true });
            assert.ok(cliDedupOut.mergeResult && cliDedupOut.mergeResult.recordsMerged >= 1);
            assert.strictEqual(cliDedupOut.mergeResult.remainingDuplicates, 0);

            // Bot exact externalId query returns strictly 1 canonical record with Split Payment (0 fake Bundling sites)!
            const botExtRes = await httpRequest(`${baseUrl}/api/v1/customers?externalId=ID-BOT-9100`, 'GET', null, fullKeyHdr);
            assert.strictEqual(botExtRes.status, 200);
            const botExtJson = JSON.parse(botExtRes.body).result;
            assert.strictEqual(botExtJson.items.length, 1, 'After dedup, externalId query must return exactly 1 canonical customer');
            assert.strictEqual(botExtJson.items[0].CUSTOMER_ID, 'CUS-9101');
            assert.strictEqual(botExtJson.items[0].IS_SPLIT_PAYMENT, true);
            assert.strictEqual(botExtJson.items[0].SITE_TOTAL, 0, 'Same-site Split Payment must NOT create fake Bundling Sites');

            // Bot ?paymentScheme=split & /customers/:id/payment-splits endpoints
            const botSplitList = await httpRequest(`${baseUrl}/api/v1/customers?paymentScheme=split`, 'GET', null, fullKeyHdr);
            assert.strictEqual(botSplitList.status, 200);
            assert.ok(JSON.parse(botSplitList.body).result.items.some(c => c.CUSTOMER_ID === 'CUS-9101'));

            const botSplitsRes = await httpRequest(`${baseUrl}/api/v1/customers/CUS-9101/payment-splits`, 'GET', null, fullKeyHdr);
            assert.strictEqual(botSplitsRes.status, 200);
            const botSplitsJson = JSON.parse(botSplitsRes.body).result.paymentSummary;
            assert.strictEqual(botSplitsJson.freshMoneyAmount, 3500000);
            assert.strictEqual(botSplitsJson.barterAmount, 1110000);
            assert.strictEqual(botSplitsJson.totalAmount, 4610000);
            assert.ok(botSplitsJson.partnerProducts.includes('Walanja'));

            // Bot sites query unwraps cleanly (0 sites for single-site split payment client)
            const botSitesRes = await httpRequest(`${baseUrl}/api/v1/sites?customerId=CUS-9101`, 'GET', null, fullKeyHdr);
            assert.strictEqual(botSitesRes.status, 200);
            assert.strictEqual(JSON.parse(botSitesRes.body).result.total, 0);

            // Bot lookup via retired CUS-9102 alias resolves cleanly to canonical CUS-9101
            const botAliasRes = await httpRequest(`${baseUrl}/api/v1/customers/CUS-9102`, 'GET', null, fullKeyHdr);
            assert.strictEqual(botAliasRes.status, 200);
            const botAliasJson = JSON.parse(botAliasRes.body).result;
            assert.strictEqual(botAliasJson.canonicalCustomerId, 'CUS-9101');
            assert.strictEqual(botAliasJson.resolvedFromMergedId, 'CUS-9102');

            console.log('13. Testing ERP vs Technical Mismatch REST API & MySQL CLI Audit Script...');
            const { auditTechnicalMismatchWithRuntime } = require('../scripts/audit-technical-mismatch');
            runtime2.sandbox.appendObjectsBatch_(runtime2.sandbox.DB.CUSTOMERS, [
              {
                CUSTOMER_ID: 'CUS-9201',
                CUSTOMER_TYPE: 'Enterprise',
                CUSTOMER_NAME: 'PT Demo Wilayah Ciamis',
                COMPANY_NAME: 'PT Demo Wilayah Ciamis',
                CUSTOMER_STATUS: 'Active',
                SOURCE_SHEET: 'CIFO',
                ID_PELANGGAN: 'ID-DEMO-9201',
                BRANCH: 'Ciamis',
                CITY: 'Ciamis',
                BANDWIDTH: '50 Mbps',
                SITE_NAME: 'Other Cell - LLPND9909001 - 1',
                SN_ONU: 'DEMOONU9201XX',
                IP_ADDRESS: '198.51.100.201',
                IS_DELETED: false,
                CREATED_AT: nowT12,
                EXTENDED_FIELDS_JSON: JSON.stringify({
                  ID_PELANGGAN: 'ID-DEMO-9201',
                  PERUSAHAAN: 'PT Demo Wilayah Ciamis',
                  CABANG: 'Ciamis',
                  SID_ERP: 'ENT50CMS99010101-1',
                  BANDWIDTH: '50 Mbps',
                  SITE_ID_LAMA: 'LLBDG9909002 - 1',
                  SITE: 'Other Cell - LLPND9909001 - 1',
                  NAMA_BY_TEKNIS: 'ID-DEMO-9999-LLBDG9909002-1_PT-ForeignNet',
                  SITE_BY_OLT: 'OLT-BDG-DEMO',
                  SN_ONU: 'DEMOONU9201XX',
                  LAYANAN_BY_TEKNIS: 'UP-100M',
                  IP_ADDRESS: '198.51.100.201'
                })
              }
            ]);

            const techApiBefore = await httpRequest(`${baseUrl}/api/v1/data-quality/technical-mismatches?confidence=HIGH`, 'GET', null, fullKeyHdr);
            assert.strictEqual(techApiBefore.status, 200);
            const techApiJson = JSON.parse(techApiBefore.body).result;
            assert.ok(techApiJson.items.some(x => x.customerId === 'CUS-9201'), '/api/v1/data-quality/technical-mismatches must detect CUS-9201');

            const cliTechDry = await auditTechnicalMismatchWithRuntime(runtime2, { apply: false, confidence: 'HIGH' });
            assert.strictEqual(cliTechDry.clearResult, null, 'Dry-run must not mutate database');
            assert.ok(cliTechDry.auditBefore.summary.highConfidence >= 1);

            const cliTechApply = await auditTechnicalMismatchWithRuntime(runtime2, { apply: true, customerId: 'CUS-9201' });
            assert.ok(cliTechApply.clearResult && cliTechApply.clearResult.customersCleared === 1);

            const techApiAfter = await httpRequest(`${baseUrl}/api/v1/data-quality/technical-mismatches?confidence=HIGH`, 'GET', null, fullKeyHdr);
            assert.strictEqual(techApiAfter.status, 200);
            assert.ok(!JSON.parse(techApiAfter.body).result.items.some(x => x.customerId === 'CUS-9201'), 'CUS-9201 must be clean after CLI --apply');

            const det9201 = await httpRequest(`${baseUrl}/api/v1/customers/CUS-9201`, 'GET', null, fullKeyHdr);
            assert.strictEqual(det9201.status, 200);
            const d9201 = JSON.parse(det9201.body).result;
            assert.strictEqual(d9201.customer.ID_PELANGGAN, 'ID-DEMO-9201');
            assert.strictEqual(d9201.customer.BRANCH, 'Ciamis');
            assert.strictEqual(d9201.extendedFields.NAMA_BY_TEKNIS || '', '');
            assert.strictEqual(d9201.extendedFields.SITE_BY_OLT || '', '');
            assert.strictEqual(d9201.customer.SN_ONU, '');
            assert.strictEqual(d9201.customer.IP_ADDRESS, '');

            console.log('14. Testing Master Data Hygiene REST API & All-in-One 3-Stage MySQL CLI Script...');
            const { fixAllDataHygieneWithRuntime } = require('../scripts/fix-all-data-hygiene');
            runtime2.sandbox.appendObjectsBatch_(runtime2.sandbox.DB.CUSTOMERS, [
              {
                CUSTOMER_ID: 'CUS-9301',
                CUSTOMER_TYPE: 'Enterprise',
                CUSTOMER_NAME: 'PT Hygiene Server Demo',
                COMPANY_NAME: 'PT Hygiene Server Demo',
                CUSTOMER_STATUS: 'Active',
                SOURCE_SHEET: 'CIFO',
                ID_PELANGGAN: 'ID-DEMO-9301',
                BRANCH: 'Bandung',
                BANDWIDTH: '50 Mbps',
                IP_ADDRESS: 'vid 410, 203.0.113.210',
                MRR_AFTER_TAX: 'Rp 3.000.000',
                IS_DELETED: false,
                CREATED_AT: nowT12,
                EXTENDED_FIELDS_JSON: JSON.stringify({
                  ID_PELANGGAN: 'ID-DEMO-9301',
                  PERUSAHAAN: 'PT Hygiene Server Demo',
                  SITE_ID: 'Compliment',
                  BANDWIDTH: '50 Mbps',
                  LAYANAN_BY_TEKNIS: 'UP-100M',
                  IP_ADDRESS: 'vid 410, 203.0.113.210',
                  IP_ADDRESS_TAMBAHAN: 'none',
                  TANGGAL_KELUAR: '2025-02-01'
                })
              }
            ]);

            const hygApiBefore = await httpRequest(`${baseUrl}/api/v1/data-quality/hygiene`, 'GET', null, fullKeyHdr);
            assert.strictEqual(hygApiBefore.status, 200);
            const hygBeforeJson = JSON.parse(hygApiBefore.body).result;
            assert.ok(hygBeforeJson.summary.mixedIpVlanRecords >= 1, '/api/v1/data-quality/hygiene must detect mixed IP+VLAN');
            assert.ok(hygBeforeJson.summary.misplacedSiteIdLabels >= 1, 'Must detect misplaced SITE_ID');
            assert.ok(hygBeforeJson.summary.expiredActiveContracts >= 1, 'Must detect expired active contract');

            const cliHygDry = await fixAllDataHygieneWithRuntime(runtime2, { apply: false });
            assert.strictEqual(cliHygDry.fixResult, null);

            const cliHygApply = await fixAllDataHygieneWithRuntime(runtime2, { apply: true });
            assert.strictEqual(cliHygApply.fixResult.success, true);
            assert.strictEqual(cliHygApply.fixResult.hygiene.remainingAutoFixable, 0);

            const det9301 = await httpRequest(`${baseUrl}/api/v1/customers/CUS-9301`, 'GET', null, fullKeyHdr);
            const d9301 = JSON.parse(det9301.body).result;
            assert.strictEqual(d9301.customer.IP_ADDRESS, '203.0.113.210');
            assert.strictEqual(d9301.extendedFields.VLAN_ID_TEKNIS, '410');
            assert.strictEqual(d9301.extendedFields.IP_ADDRESS_TAMBAHAN || '', '');
            assert.strictEqual(d9301.extendedFields.SITE_ID || '', '');
            assert.strictEqual(d9301.extendedFields.COMPLIMENT, true);
            assert.ok(d9301.issues.some(i => i.FIELD_NAME === 'CONTRACT_EXPIRED' && i.ISSUE_STATUS === 'Open'));

            console.log('15. Testing Non-Customer Infrastructure Classification REST API, Switch Port Catalog & Reclassify MySQL CLI...');
            const { reclassifyInfraWithRuntime } = require('../scripts/reclassify-infra-ports');
            runtime2.sandbox.appendObjectsBatch_(runtime2.sandbox.DB.CUSTOMERS, [
              { CUSTOMER_ID: 'CUS-9401', CUSTOMER_TYPE: 'Local Loop', CUSTOMER_NAME: 'APJII CIFO 100g', COMPANY_NAME: 'APJII CIFO 100g', CUSTOMER_STATUS: 'Active', CUSTOMER_SOURCE: 'Switch CLI Config', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: '{}' },
              { CUSTOMER_ID: 'CUS-9402', CUSTOMER_TYPE: 'Local Loop', CUSTOMER_NAME: 'Mgmt To Mkt', COMPANY_NAME: 'Mgmt To Mkt', CUSTOMER_STATUS: 'Active', CUSTOMER_SOURCE: 'Switch CLI Config', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: '{}' },
              { CUSTOMER_ID: 'CUS-9403', CUSTOMER_TYPE: 'Local Loop', CUSTOMER_NAME: 'Exit', COMPANY_NAME: 'Exit', CUSTOMER_STATUS: 'Active', CUSTOMER_SOURCE: 'Switch CLI Config', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: '{}' },
              { CUSTOMER_ID: 'CUS-9404', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Demo Hospitality Management', COMPANY_NAME: 'PT Demo Hospitality Management', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-DEMO-9404', PHONE: '081200009404', MRR_AFTER_TAX: 'Rp 4.500.000', IS_DELETED: false, CREATED_AT: nowT12, EXTENDED_FIELDS_JSON: '{"ID_PELANGGAN":"ID-DEMO-9404"}' }
            ]);
            // Also seed an un-synced switch port with IXP description directly on MASTER_PORT
            const anySw = (runtime2.sandbox.readObjects_(runtime2.sandbox.DB.SWITCH) || [])[0];
            assert.ok(anySw && anySw.SWITCH_ID, 'At least one switch must exist for Stage 15 port catalog test');
            await runtime2.callRpc('apiSavePort', [token, {
              switchId: anySw.SWITCH_ID, portName: '100GE0/0/99', portType: '100G QSFP28',
              operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client',
              notes: 'APJII-DEMO-PEERING-100G'
            }]);

            const ncApiBefore = await httpRequest(`${baseUrl}/api/v1/data-quality/non-customers`, 'GET', null, fullKeyHdr);
            assert.strictEqual(ncApiBefore.status, 200);
            const ncJson = JSON.parse(ncApiBefore.body).result;
            assert.ok(ncJson.items.some(x => x.customerId === 'CUS-9401' && x.category === 'IXP_PEERING'));
            assert.ok(ncJson.items.some(x => x.customerId === 'CUS-9402' && x.category === 'MANAGEMENT_OOB'));
            assert.ok(ncJson.items.some(x => x.customerId === 'CUS-9403' && x.category === 'CLI_ARTIFACT'));
            assert.ok(!ncJson.items.some(x => x.customerId === 'CUS-9404'), 'Commercial ERP customer "Hospitality Management" must NEVER trigger Management/OOB false positive');
            assert.ok(ncJson.summary.switchPorts && ncJson.summary.switchPorts.needsRoleSyncCount >= 1, 'Switch port catalog must detect un-synced APJII port');
            assert.ok(ncJson.switchInfraPorts.some(p => p.portName === '100GE0/0/99' && p.category === 'IXP_PEERING' && p.needsRoleSync === true));

            const cliInfraRes = await reclassifyInfraWithRuntime(runtime2, { apply: true });
            assert.ok(cliInfraRes.reclassifyResult && cliInfraRes.reclassifyResult.reclassifiedCount >= 3);
            assert.strictEqual(cliInfraRes.reclassifyResult.remainingHighConfidence, 0);
            assert.ok(cliInfraRes.portSyncResult && cliInfraRes.portSyncResult.portsUpdated >= 1, 'CLI --apply must sync un-synced switch infrastructure ports');

            const ncApiAfter = await httpRequest(`${baseUrl}/api/v1/data-quality/non-customers?confidence=HIGH`, 'GET', null, fullKeyHdr);
            assert.strictEqual(ncApiAfter.status, 200);
            const ncAfterJson = JSON.parse(ncApiAfter.body).result;
            assert.strictEqual(ncAfterJson.items.length, 0);
            assert.strictEqual(ncAfterJson.summary.switchPorts.needsRoleSyncCount, 0, 'Zero switch ports should need sync after CLI --apply');

            // Verify HTTP 502 prevention timeouts & unified lightweight quality badge RPC
            const { configureServerTimeouts } = require('../server');
            configureServerTimeouts(srv);
            assert.ok(srv.keepAliveTimeout >= 75000, 'keepAliveTimeout must exceed Nginx 65s to prevent HTTP 502 race');
            assert.ok(srv.headersTimeout > srv.keepAliveTimeout, 'headersTimeout must exceed keepAliveTimeout');
            const badgeRpc = await httpRequest(`${baseUrl}/api/rpc`, 'POST', { fn: 'apiGetQualityTabBadges', args: [token] });
            assert.strictEqual(badgeRpc.status, 200);
            const badgeObj = JSON.parse(badgeRpc.body).result;
            assert.ok(typeof badgeObj.duplicates === 'number' && typeof badgeObj.techMismatch === 'number' && typeof badgeObj.infraClassify === 'number' && typeof badgeObj.hygiene === 'number');

            console.log('16. Testing Global Search, Network Topology Map & Capacity Planning REST API v1 (RBAC & Sanitization)...');
            // 1) Unauthenticated guard (401)
            const unauthSearch = await httpRequest(`${baseUrl}/api/v1/search?q=Hospitality`, 'GET');
            assert.strictEqual(unauthSearch.status, 401);

            // 2) Global search with fullKeyHdr (allowMgmtIp = false -> must mask Mgmt IP)
            const searchCustRes = await httpRequest(`${baseUrl}/api/v1/search?q=Hospitality`, 'GET', null, fullKeyHdr);
            assert.strictEqual(searchCustRes.status, 200);
            const searchCustJson = JSON.parse(searchCustRes.body).result;
            assert.ok(searchCustJson.items.some(it => it.type === 'customer' && it.id === 'CUS-9404'), 'Global search REST must match customer');

            const searchPortRes = await httpRequest(`${baseUrl}/api/v1/search?q=100GE0/0/99`, 'GET', null, fullKeyHdr);
            assert.strictEqual(searchPortRes.status, 200);
            const searchPortJson = JSON.parse(searchPortRes.body).result;
            assert.ok(searchPortJson.items.some(it => it.type === 'port' && it.title.includes('100GE0/0/99')), 'Global search REST must match switch port');

            // Search Mgmt IP of SW-UDP-REAL-01 with non-mgmt key must NOT leak IP or return match solely via hidden Mgmt IP
            const swUdpObj = (runtime2.sandbox.readObjects_(runtime2.sandbox.DB.SWITCH) || []).find(s => s.HOSTNAME === 'SW-UDP-REAL-01');
            if (swUdpObj && swUdpObj.MANAGEMENT_IP) {
              const searchHiddenMgmt = await httpRequest(`${baseUrl}/api/v1/search?q=${encodeURIComponent(swUdpObj.MANAGEMENT_IP)}`, 'GET', null, fullKeyHdr);
              assert.strictEqual(searchHiddenMgmt.status, 200);
              const hiddenItems = JSON.parse(searchHiddenMgmt.body).result.items || [];
              assert.ok(!hiddenItems.some(it => it.type === 'switch' && it.id === swUdpObj.SWITCH_ID), 'Search by switch Mgmt IP without allowMgmtIp must not reveal switch');
            }
            const searchSwByName = await httpRequest(`${baseUrl}/api/v1/search?q=SW-UDP-REAL-01`, 'GET', null, fullKeyHdr);
            assert.strictEqual(searchSwByName.status, 200);
            const swNameItem = (JSON.parse(searchSwByName.body).result.items || []).find(it => it.type === 'switch');
            assert.ok(swNameItem && !swNameItem.subtitle.includes('198.51.100.'), 'Switch subtitle must redact raw Mgmt IP when allowMgmtIp=false');

            // Limited key (customers:read only) gets customer results only, never ports/switches/ipam/infra similarity, and 403 on topology/capacity
            const limSearchRes = await httpRequest(`${baseUrl}/api/v1/search?q=100GE0/0/99&mode=port`, 'GET', null, limHdr);
            assert.strictEqual(limSearchRes.status, 200);
            const limSearchJson = JSON.parse(limSearchRes.body).result;
            assert.strictEqual(limSearchJson.items.filter(it => it.category === 'ports' || it.category === 'switches').length, 0);
            assert.ok((limSearchJson.similarity || []).every(s => s.kind === 'customer_fuzzy'), 'Limited customers:read key must not leak switch/port similarity');

            // Search By Port & By VLAN via REST API v1 returns structured details + similarity recommendations
            const searchPortModeRes = await httpRequest(`${baseUrl}/api/v1/search?q=100GE0/0/99&mode=port`, 'GET', null, fullKeyHdr);
            assert.strictEqual(searchPortModeRes.status, 200);
            const spmJson = JSON.parse(searchPortModeRes.body).result;
            assert.strictEqual(spmJson.intentMode, 'port');
            assert.ok(spmJson.items.some(it => it.type === 'port' && it.details && it.details.portName === '100GE0/0/99'));
            const searchVlanModeRes = await httpRequest(`${baseUrl}/api/v1/search?q=301&mode=vlan`, 'GET', null, fullKeyHdr);
            assert.strictEqual(searchVlanModeRes.status, 200);
            const svmJson = JSON.parse(searchVlanModeRes.body).result;
            assert.strictEqual(svmJson.intentMode, 'vlan');
            assert.ok(Array.isArray(svmJson.similarity) && svmJson.similarity.some(s => s.kind === 'vlan_free_candidate' || s.kind === 'vlan_neighbor'));

            const limTopo403 = await httpRequest(`${baseUrl}/api/v1/topology`, 'GET', null, limHdr);
            assert.strictEqual(limTopo403.status, 403, '/api/v1/topology without interconnections:read must return 403');
            const limCap403 = await httpRequest(`${baseUrl}/api/v1/capacity`, 'GET', null, limHdr);
            assert.strictEqual(limCap403.status, 403, '/api/v1/capacity without reports:read must return 403');

            // 3) Network Topology Map REST API + Mgmt IP redaction
            const topoApiRes = await httpRequest(`${baseUrl}/api/v1/topology`, 'GET', null, fullKeyHdr);
            assert.strictEqual(topoApiRes.status, 200);
            const topoJson = JSON.parse(topoApiRes.body).result;
            assert.ok(topoJson.summary && topoJson.summary.totalSwitches >= 1 && Array.isArray(topoJson.nodes) && Array.isArray(topoJson.links));
            assert.ok(topoJson.nodes.every(n => !n.managementIp || n.managementIp === 'Restricted'), 'Topology REST must mask switch managementIp when allowMgmtIp=false');
            assert.ok(topoJson.links.some(l => l.category === 'IXP_PEERING'), 'Topology REST must auto-detect seeded APJII IXP peering port');

            // 4) Capacity Planning REST API
            const capApiRes = await httpRequest(`${baseUrl}/api/v1/capacity`, 'GET', null, fullKeyHdr);
            assert.strictEqual(capApiRes.status, 200);
            const capJson = JSON.parse(capApiRes.body).result;
            assert.ok(capJson.summary && Array.isArray(capJson.alerts) && Array.isArray(capJson.switchCapacity) && Array.isArray(capJson.linkCapacity) && Array.isArray(capJson.ipamCapacity) && Array.isArray(capJson.ipamEntitySummary));

            console.log('17. Testing MikroTik Router Gateway SNMP (UDP ipAddrTable + ARP + Bounded Routes), REST v1 & Live Ping/Router Verification...');
            const pingLocal = await pingSingleIpv4Detailed('127.0.0.1', 600);
            assert.strictEqual(pingLocal.alive, true, 'pingSingleIpv4Detailed must detect live loopback TTL reply');

            const rtMib = [
              { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'RouterOS CCR2116-12G-4S+ v7.14.2' },
              { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.14988.1' },
              { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 8640000 },
              { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'RT-GATEWAY-MOCK-01' },
              { oid: '1.3.6.1.2.1.31.1.1.1.1.1', type: 'octet', value: 'sfp-sfpplus1' },
              { oid: '1.3.6.1.2.1.31.1.1.1.1.2', type: 'octet', value: 'ether2-wan' },
              { oid: '1.3.6.1.2.1.4.20.1.2.198.51.100.129', type: 'int', value: 2 },
              { oid: '1.3.6.1.2.1.4.20.1.2.203.0.113.1', type: 'int', value: 1 },
              { oid: '1.3.6.1.2.1.4.20.1.3.198.51.100.129', type: 'ipaddress', value: '255.255.255.240' },
              { oid: '1.3.6.1.2.1.4.20.1.3.203.0.113.1', type: 'ipaddress', value: '255.255.255.0' },
              { oid: '1.3.6.1.2.1.4.22.1.2.1.203.0.113.42', type: 'octet', value: Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x42]) },
              { oid: '1.3.6.1.2.1.4.24.4.1.4.203.0.113.24.255.255.255.248.0.198.51.100.2', type: 'ipaddress', value: '198.51.100.2' },
              { oid: '1.3.6.1.4.1.14988.1.1.4.1.0', type: 'octet', value: 'MT77-DEMO' }
            ].sort((a, b) => oidCmp(a.oid, b.oid));

            let rtAgentClosed = false;
            const rtAgent = dgram.createSocket('udp4');
            rtAgent.on('message', (msg, rinfo) => {
              try {
                const reqPdu = decodeSnmpPduPacket(msg);
                if (reqPdu.community !== 'mt-gw-ro') {
                  if (reqPdu.community === 'bad-auth-comm') {
                    rtAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, errorStatus: 16, varbinds: reqPdu.varbinds }), rinfo.port, rinfo.address);
                  }
                  return;
                }
                if (reqPdu.pduTag === 0xA0) {
                  const outVbs = (reqPdu.varbinds || []).map(vb => {
                    const hit = rtMib.find(item => item.oid === vb.oid);
                    return hit || { oid: vb.oid, type: 'noSuchObject' };
                  });
                  rtAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
                  return;
                }
                const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
                const outVbs = [];
                let cursor = startOid;
                for (let i = 0; i < 10; i++) {
                  const nextEntry = rtMib.find(item => oidCmp(item.oid, cursor) > 0);
                  if (!nextEntry) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
                  outVbs.push(nextEntry);
                  cursor = nextEntry.oid;
                }
                rtAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
              } catch (_e) {}
            });
            await new Promise(resolve => rtAgent.bind(0, '127.0.0.1', resolve));
            const rtPort = rtAgent.address().port;
            let savedRtId = '';
            try {
              // RBAC checks on new endpoints
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/ipam/routers`, 'GET')).status, 401);
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/ipam/routers`, 'GET', null, limHdr)).status, 403);
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/ipam/verify-live`, 'POST', { cidrs: ['203.0.113.64/29'] }, limHdr)).status, 403);

              // Save MikroTik Router Gateway via REST API v1
              const saveRtRes = await httpRequest(`${baseUrl}/api/v1/ipam/routers`, 'POST', {
                name: 'RT-GATEWAY-MOCK-01',
                vendor: 'MikroTik',
                managementIp: `127.0.0.1:${rtPort}`,
                snmpVersion: 'v2c',
                snmpCommunity: 'mt-gw-ro',
                role: 'Core / Gateway',
                vrf: 'Global Public'
              }, bearerHdr);
              assert.strictEqual(saveRtRes.status, 201);
              const saveRtJson = JSON.parse(saveRtRes.body).result;
              savedRtId = saveRtJson.routerId;
              assert.ok(savedRtId && saveRtJson.router && saveRtJson.router.snmpCommunity === undefined);

              // Real UDP SNMP sync of MikroTik Router Gateway
              const syncRtRes = await httpRequest(`${baseUrl}/api/v1/ipam/routers/${savedRtId}/sync`, 'POST', {}, bearerHdr);
              assert.strictEqual(syncRtRes.status, 200);
              const syncRtJson = JSON.parse(syncRtRes.body).result;
              assert.strictEqual(syncRtJson.success, true);
              assert.strictEqual(syncRtJson.snmpStatus, 'connected');
              assert.strictEqual(syncRtJson.softwareId, 'MT77-DEMO');
              assert.strictEqual(syncRtJson.interfaceIpCount, 2);
              assert.strictEqual(syncRtJson.arpCount, 1);
              assert.strictEqual(syncRtJson.routeCount, 1);

              // GET /api/v1/ipam/routers with Admin Bearer vs Sanitized API Key (allowMgmtIp = false)
              const listRtAdmin = JSON.parse((await httpRequest(`${baseUrl}/api/v1/ipam/routers`, 'GET', null, bearerHdr)).body).result;
              assert.strictEqual(listRtAdmin.summary.connected, 1);
              const rtAdminObj = listRtAdmin.routers.find(r => r.routerId === savedRtId);
              assert.ok(rtAdminObj && rtAdminObj.model === 'CCR2116-12G-4S+ v7.14.2' && rtAdminObj.managementIp === `127.0.0.1:${rtPort}`);
              const sub203Info = rtAdminObj.telemetry.connectedSubnets.find(s => s.cidr === '203.0.113.0/24');
              const sub198Info = rtAdminObj.telemetry.connectedSubnets.find(s => s.cidr === '198.51.100.128/28');
              assert.strictEqual(sub203Info.inIpam, true, 'Connected subnet 203.0.113.0/24 already in IPAM must be marked inIpam=true');
              assert.strictEqual(sub198Info.inIpam, false, 'Unregistered router subnet 198.51.100.128/28 must be flagged inIpam=false');

              const listRtSanitized = JSON.parse((await httpRequest(`${baseUrl}/api/v1/ipam/routers`, 'GET', null, fullKeyHdr)).body).result;
              const rtKeyObj = listRtSanitized.routers.find(r => r.routerId === savedRtId);
              assert.strictEqual(rtKeyObj.managementIp, 'Restricted', 'API Key without allowMgmtIp must mask Router Gateway managementIp');
              assert.strictEqual(rtKeyObj.snmpCommunity, undefined);

              // Live Candidate Verification via /api/v1/ipam/verify-live
              const verifyRes = await httpRequest(`${baseUrl}/api/v1/ipam/verify-live`, 'POST', {
                vrf: 'Global Public',
                cidrs: ['203.0.113.64/29', '203.0.113.40/29', '203.0.113.24/29', '203.0.113.0/29']
              }, fullKeyHdr);
              assert.strictEqual(verifyRes.status, 200);
              const verifyJson = JSON.parse(verifyRes.body).result;
              assert.strictEqual(verifyJson.routersChecked, 1);
              const vMap = {};
              verifyJson.results.forEach(item => { vMap[item.cidr] = item; });
              assert.strictEqual(vMap['203.0.113.64/29'].verdict, 'VERIFIED_FREE');
              assert.strictEqual(vMap['203.0.113.64/29'].verifiedClean, true);
              assert.strictEqual(vMap['203.0.113.40/29'].verdict, 'IN_USE_LIVE');
              assert.ok(vMap['203.0.113.40/29'].arpHits.some(a => a.ip === '203.0.113.42' && a.mac === 'CA:FE:BA:BE:00:42'));
              assert.strictEqual(vMap['203.0.113.24/29'].verdict, 'IN_USE_LIVE');
              assert.ok(vMap['203.0.113.24/29'].routeHits.some(r => r.cidr === '203.0.113.24/29' && r.type === 'route'));
              assert.strictEqual(vMap['203.0.113.0/29'].verdict, 'IN_USE_LIVE');
              assert.ok(vMap['203.0.113.0/29'].routeHits.some(r => r.cidr === '203.0.113.1/32' && r.type === 'interface'));

              // Subnet Inspector scanSubnet picks up Router Gateway ARP + reports confirmedFreeCount
              const ov203 = await runtime2.callRpc('apiGetIpamOverview', [token, { search: '203.0.113.0/24' }]);
              const sub203Obj = (ov203.subnets || []).find(s => s.CIDR === '203.0.113.0/24');
              assert.ok(sub203Obj, '203.0.113.0/24 subnet must exist from seeded CLI test');
              const scan203Res = await runtime2.callRpc('apiTriggerIpamSubnetScan', [token, sub203Obj.SUBNET_ID, 'arp']);
              assert.strictEqual(scan203Res.success, true);
              assert.ok(scan203Res.arpCount >= 1, 'scanSubnet must ingest ARP entry 203.0.113.42 from Router Gateway');
              assert.ok(scan203Res.confirmedFreeCount >= 200, 'scanSubnet must report confirmedFreeCount');

              // Close UDP socket -> sync must gracefully transition router health to disconnected
              await new Promise(resolve => rtAgent.close(() => { rtAgentClosed = true; resolve(); }));
              const discSync = JSON.parse((await httpRequest(`${baseUrl}/api/v1/ipam/routers/${savedRtId}/sync`, 'POST', {}, bearerHdr)).body).result;
              assert.strictEqual(discSync.success, false);
              assert.strictEqual(discSync.snmpStatus, 'disconnected');

              // Cleanup delete via REST API v1
              const delRtRes = await httpRequest(`${baseUrl}/api/v1/ipam/routers/${savedRtId}`, 'DELETE', null, bearerHdr);
              assert.strictEqual(delRtRes.status, 200);
            } finally {
              if (!rtAgentClosed) {
                try { await new Promise(resolve => rtAgent.close(resolve)); } catch (_e) {}
              }
            }

            console.log('18. Testing Global VLAN Database REST API v1, Real UDP VLAN Walk & Live ifAlias Sync...');
            let vlnAliasLive = 'PT-NODE-AWAL';
            const bulkEgressVbs = [];
            for (let bv = 700; bv <= 849; bv++) {
              bulkEgressVbs.push({ oid: `1.3.6.1.2.1.17.7.1.4.2.1.4.0.${bv}`, type: 'octet', value: Buffer.from([0x40]) }); // Port ifIndex 2 (bulk VLAN ALL test)
            }
            const getVlnSwMib = () => ([
              { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Huawei CE6881-48S6CQ' },
              { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.2011.2.239.5' },
              { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 123400 },
              { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-VLAN-UDP-LIVE' },
              { oid: '1.3.6.1.2.1.2.2.1.1.1', type: 'int', value: 1 },
              { oid: '1.3.6.1.2.1.2.2.1.1.2', type: 'int', value: 2 },
              { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: '10GE1/0/1' },
              { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: '10GE1/0/2' },
              { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
              { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
              { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 1 },
              { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
              { oid: '1.3.6.1.2.1.17.7.1.4.2.1.4.0.2600', type: 'octet', value: Buffer.from([0x80]) },
              ...bulkEgressVbs,
              { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.16', type: 'octet', value: 'VLAN-16' },
              { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.2600', type: 'octet', value: 'VLAN-NODE-2600' },
              { oid: '1.3.6.1.2.1.17.7.1.4.5.1.1', type: 'int', value: 2600 },
              { oid: '1.3.6.1.2.1.17.7.1.4.5.1.2', type: 'int', value: 750 },
              { oid: '1.3.6.1.2.1.31.1.1.1.1.1', type: 'octet', value: '10GE1/0/1' },
              { oid: '1.3.6.1.2.1.31.1.1.1.1.2', type: 'octet', value: '10GE1/0/2' },
              { oid: '1.3.6.1.2.1.31.1.1.1.10.1', type: 'counter64', value: 420000n },
              { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'int', value: 10000 },
              { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'int', value: 10000 },
              { oid: '1.3.6.1.2.1.31.1.1.1.18.1', type: 'octet', value: vlnAliasLive },
              { oid: '1.3.6.1.2.1.31.1.1.1.18.2', type: 'octet', value: 'TRUNK-BULK-ALL' },
              { oid: '1.3.6.1.2.1.31.1.1.1.6.1', type: 'counter64', value: 840000n }
            ].sort((a, b) => oidCmp(a.oid, b.oid)));

            const vlnSwAgent = dgram.createSocket('udp4');
            vlnSwAgent.on('message', (msg, rinfo) => {
              try {
                const reqPdu = decodeSnmpPduPacket(msg);
                if (reqPdu.community !== 'vln-udp-ro') return;
                const mibNow = getVlnSwMib();
                if (reqPdu.pduTag === 0xA0) {
                  const outVbs = (reqPdu.varbinds || []).map(vb => {
                    const hit = mibNow.find(item => item.oid === vb.oid);
                    return hit || { oid: vb.oid, type: 'noSuchObject' };
                  });
                  vlnSwAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
                  return;
                }
                const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
                const outVbs = [];
                let cursor = startOid;
                for (let i = 0; i < 8; i++) {
                  const nextEntry = mibNow.find(item => oidCmp(item.oid, cursor) > 0);
                  if (!nextEntry) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
                  outVbs.push(nextEntry);
                  cursor = nextEntry.oid;
                }
                vlnSwAgent.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
              } catch (_e) {}
            });
            await new Promise(resolve => vlnSwAgent.bind(0, '127.0.0.1', resolve));
            const vlnSwPort = vlnSwAgent.address().port;
            const prevPollerPort = snmpPoller.port;
            snmpPoller.port = vlnSwPort;
            let savedVlnSwId = '';
            try {
              const invForVln = await runtime2.callRpc('apiGetInventoryOverview', [token]);
              const baseRack = (invForVln.racks || [])[0];
              assert.ok(baseRack && baseRack.RACK_ID);
              const saveVlnSw = await runtime2.callRpc('apiSaveSwitch', [token, {
                dcId: baseRack.DC_ID,
                rackId: baseRack.RACK_ID,
                hostname: 'SW-VLAN-UDP-LIVE',
                vendor: 'Huawei',
                model: 'CE6881-48S6CQ',
                managementIp: '127.0.0.1',
                snmpEnabled: true,
                snmpVersion: 'v2c',
                snmpCommunity: 'vln-udp-ro',
                status: 'Active'
              }]);
              savedVlnSwId = saveVlnSw.switchId;

              // RBAC + OpenAPI presence checks
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/vlans`, 'GET')).status, 401);
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/vlans`, 'GET', null, limHdr)).status, 403);
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/vlans/bookings`, 'POST', { vlanSpec: '2600', customerName: 'Blocked' }, limHdr)).status, 403);
              const oapiSpec = JSON.parse((await httpRequest(`${baseUrl}/api/v1/openapi.json`, 'GET')).body);
              assert.ok(oapiSpec.paths['/vlans'] && oapiSpec.paths['/vlans/availability'] && oapiSpec.paths['/vlans/bookings'] && oapiSpec.paths['/vlans/sync']);

              // Book VLAN 2600 via REST before SNMP poll sees it on switch (read-only API key rejected 403; Admin bearer succeeds 201)
              assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/vlans/bookings`, 'POST', { vlanSpec: '2600', customerId: 'CUS-9404' }, fullKeyHdr)).status, 403);
              const bookRes = await httpRequest(`${baseUrl}/api/v1/vlans/bookings`, 'POST', {
                vlanSpec: '2600',
                customerId: 'CUS-9404',
                targetSwitchId: savedVlnSwId,
                ticketNo: 'WO-UDP-2600'
              }, bearerHdr);
              assert.strictEqual(bookRes.status, 201);
              const availBefore = JSON.parse((await httpRequest(`${baseUrl}/api/v1/vlans/availability?checkVlan=2600`, 'GET', null, fullKeyHdr)).body).result;
              assert.strictEqual(availBefore.available, false);
              assert.strictEqual(availBefore.status, 'BOOKED');

              // POST /api/v1/vlans/sync -> executes SnmpPoller.syncAllSwitchesNow() over real UDP -> reads VLAN 2600 & auto-activates booking!
              const vlanSyncRes = await httpRequest(`${baseUrl}/api/v1/vlans/sync`, 'POST', {}, bearerHdr);
              assert.strictEqual(vlanSyncRes.status, 200);
              const vlanSyncJson = JSON.parse(vlanSyncRes.body).result;
              assert.strictEqual(vlanSyncJson.mode, 'snmp_poller_full');
              assert.ok(vlanSyncJson.okCount >= 1);

              const vlansOv = JSON.parse((await httpRequest(`${baseUrl}/api/v1/vlans`, 'GET', null, fullKeyHdr)).body).result;
              const actBk = (vlansOv.bookings || []).find(b => Number(b.vlanId) === 2600);
              assert.ok(actBk && actBk.status === 'Activated' && actBk.activatedPortName === '10GE1/0/1', 'POST /api/v1/vlans/sync must auto-activate booked VLAN 2600 from UDP SNMP walk');

              // Strict VLAN ALL / Bulk port + Default VLAN-16 name MUST remain AVAILABLE!
              const avail750 = JSON.parse((await httpRequest(`${baseUrl}/api/v1/vlans/availability?checkVlan=750`, 'GET', null, fullKeyHdr)).body).result;
              assert.strictEqual(avail750.available, true, 'Bulk VLAN ALL port (700-849 + pvid 750) must NOT mark 750 as used');
              const avail16 = JSON.parse((await httpRequest(`${baseUrl}/api/v1/vlans/availability?checkVlan=16`, 'GET', null, fullKeyHdr)).body).result;
              assert.strictEqual(avail16.available, true, 'Default VLAN-16 name in MIB must remain AVAILABLE');

              // Mutate ifAlias dynamically on mock switch -> verify live 2s poll returns new ifAlias AND full sync updates PORT.NOTES!
              const invWithVlnSw = await runtime2.callRpc('apiGetInventoryOverview', [token]);
              const vlnPort1 = (invWithVlnSw.ports || []).find(p => p.SWITCH_ID === savedVlnSwId && p.PORT_NAME === '10GE1/0/1');
              const vlnPort2 = (invWithVlnSw.ports || []).find(p => p.SWITCH_ID === savedVlnSwId && p.PORT_NAME === '10GE1/0/2');
              assert.ok(vlnPort2 && vlnPort2.SNMP_METRICS && vlnPort2.SNMP_METRICS.isBulkVlanAll === true, '150-VLAN trunk port must be summarized as isBulkVlanAll');
              assert.ok(vlnPort1 && vlnPort1.NOTES.includes('PT-NODE-AWAL'));

              vlnAliasLive = 'PT-NODE-BERUBAH';
              const liveVlnPort = await runtime2.callRpc('apiPollPortLiveTraffic', [token, savedVlnSwId, vlnPort1.PORT_ID]);
              assert.strictEqual(liveVlnPort.live, true);
              assert.strictEqual(liveVlnPort.ifAlias, 'PT-NODE-BERUBAH', 'pollSinglePortLive must immediately reflect updated switch ifAlias');

              await runtime2.callRpc('apiSyncSwitchSnmpNow', [token, savedVlnSwId]);
              const invAfterAlias = await runtime2.callRpc('apiGetInventoryOverview', [token]);
              const p1After = (invAfterAlias.ports || []).find(p => p.PORT_ID === vlnPort1.PORT_ID);
              assert.ok(p1After && p1After.NOTES.includes('PT-NODE-BERUBAH') && !p1After.NOTES.includes('PT-NODE-AWAL'), 'Full sync must overwrite stale port NOTES with updated ifAlias');
              assert.strictEqual(p1After.SNMP_METRICS.ifAlias, 'PT-NODE-BERUBAH');

              console.log('19. Testing Zero-Write Read Sessions, Split Immutable Assets, Real Outbound Webhook, SMTP Client, RPC Rate Limit & Daily Scheduler...');
              // 19a. Zero MySQL commits on consecutive read-only RPCs (SESSION_ touch throttled)
              await runtime2.callRpc('apiGetDashboardData', [token]);
              const commitsBeforeReads = pool._stats().txCommits;
              await runtime2.callRpc('apiGetDashboardData', [token]);
              await runtime2.callRpc('apiGetInventoryOverview', [token]);
              await runtime2.callRpc('apiGetVlanDatabaseOverview', [token, {}]);
              assert.strictEqual(pool._stats().txCommits, commitsBeforeReads, 'Read-only RPCs within 10m window must trigger ZERO MySQL commits');

              // 19b. Split static bundle (immutable hashed CSS/JS + lightweight HTML shell with preserved <head> deps)
              const splitBundle = buildSplitWebBundle(ROOT);
              assert.ok(splitBundle.html.includes(splitBundle.cssUrl) && splitBundle.html.includes(splitBundle.jsUrl));
              const rootHtmlRes = await httpRequest(`${baseUrl}/`);
              assert.ok(rootHtmlRes.body.length < compiledHtml.length * 0.4, 'HTML shell must be dramatically smaller than monolith');
              assert.ok(rootHtmlRes.body.includes('https://cdn.tailwindcss.com'), 'HTML <head> must preserve Tailwind CDN script');
              assert.ok(rootHtmlRes.body.includes('chart.umd.min.js'), 'HTML <head> must preserve Chart.js script');
              assert.ok(rootHtmlRes.body.includes('tailwind.config'), 'HTML <head> must preserve tailwind.config script');
              assert.ok(rootHtmlRes.body.includes('fonts.googleapis.com'), 'HTML <head> must preserve Google Fonts link');
              assert.ok(rootHtmlRes.body.includes("localStorage.getItem('cis_theme')"), 'HTML <head> must preserve theme bootstrap script');
              assert.ok(rootHtmlRes.body.includes(`<link rel="stylesheet" href="${splitBundle.cssUrl}">`), 'HTML <head> must link extracted stylesheet');
              assert.ok(rootHtmlRes.body.includes(`<script src="${splitBundle.jsUrl}"></script>`), 'HTML <body> must load extracted app JS synchronously');
              assert.ok(!/<style\b/i.test(rootHtmlRes.body), 'HTML shell must not inline raw <style> block');

              const cssAssetRes = await httpRequest(`${baseUrl}${splitBundle.cssUrl}`);
              const jsAssetRes = await httpRequest(`${baseUrl}${splitBundle.jsUrl}`);
              assert.strictEqual(cssAssetRes.status, 200);
              assert.strictEqual(jsAssetRes.status, 200);
              assert.ok(cssAssetRes.body.trimStart().startsWith(':root'), 'Extracted CSS bundle must begin cleanly with :root rules');
              assert.ok(!/<script\b|<link\b|<style\b|<\/style>/i.test(cssAssetRes.body), 'Extracted CSS bundle must not contain HTML <script>/<link>/<style> tags');
              assert.ok(!/<script\b|<\/script>/i.test(jsAssetRes.body), 'Extracted JS bundle must not contain <script> wrapper tags');
              new vm.Script(jsAssetRes.body, { filename: splitBundle.jsUrl });
              assert.ok(String(jsAssetRes.headers['cache-control'] || '').includes('immutable'), 'Hashed JS bundle must send Cache-Control: immutable');
              const jsNotModRes = await httpRequest(`${baseUrl}${splitBundle.jsUrl}`, 'GET', null, { 'If-None-Match': `"${splitBundle.jsHash}"` });
              assert.strictEqual(jsNotModRes.status, 304, 'Matching ETag must return 304 Not Modified');

              // 19c. Real HTTP Webhook alert test via apiTestOutboundAlert
              const receivedHooks = [];
              const hookSrv = http.createServer((req, res) => {
                let raw = '';
                req.on('data', ch => { raw += ch; });
                req.on('end', () => {
                  receivedHooks.push(JSON.parse(raw || '{}'));
                  res.writeHead(200, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ received: true }));
                });
              });
              await new Promise(resolve => hookSrv.listen(0, '127.0.0.1', resolve));
              try {
                const hookUrl = `http://127.0.0.1:${hookSrv.address().port}/hook`;
                await runtime2.callRpc('apiSaveSystemSettings', [token, [{ key: 'SNMP_ALERT_WEBHOOK_URL', value: hookUrl }]]);
                const testAlertRes = await runtime2.callRpc('apiTestOutboundAlert', [token]);
                assert.strictEqual(testAlertRes.success, true);
                assert.ok(testAlertRes.sentChannels.some(c => c.includes('Webhook')));
                assert.strictEqual(receivedHooks.length, 1);
                assert.strictEqual(receivedHooks[0].event, 'wizehub_alert_test');
                await runtime2.callRpc('apiSaveSystemSettings', [token, [{ key: 'SNMP_ALERT_WEBHOOK_URL', value: '', clear: true }]]);
              } finally {
                await new Promise(resolve => hookSrv.close(resolve));
              }

              // 19d. Native Zero-Dependency SMTP client test against local mock TCP SMTP server
              const smtpTranscript = [];
              const smtpSrv = net.createServer(sock => {
                sock.write('220 mock-smtp.local ESMTP Ready\r\n');
                let inData = false;
                let buf = '';
                sock.on('data', chunk => {
                  buf += chunk.toString('utf8');
                  while (true) {
                    const nl = buf.indexOf('\r\n');
                    if (nl === -1) break;
                    const line = buf.slice(0, nl);
                    buf = buf.slice(nl + 2);
                    if (inData) {
                      if (line === '.') {
                        inData = false;
                        smtpTranscript.push('DATA_END');
                        sock.write('250 2.0.0 OK queued\r\n');
                      }
                      continue;
                    }
                    smtpTranscript.push(line);
                    if (/^EHLO\b/i.test(line)) sock.write('250-mock-smtp.local\r\n250 AUTH PLAIN LOGIN\r\n');
                    else if (/^AUTH PLAIN\b/i.test(line)) sock.write('235 2.7.0 Authentication successful\r\n');
                    else if (/^MAIL FROM:/i.test(line)) sock.write('250 OK\r\n');
                    else if (/^RCPT TO:/i.test(line)) sock.write('250 OK\r\n');
                    else if (/^DATA$/i.test(line)) { inData = true; sock.write('354 Start mail input\r\n'); }
                    else if (/^QUIT$/i.test(line)) { sock.write('221 Bye\r\n'); sock.end(); }
                    else sock.write('250 OK\r\n');
                  }
                });
              });
              await new Promise(resolve => smtpSrv.listen(0, '127.0.0.1', resolve));
              try {
                const smtpRes = await sendSmtpEmail({
                  host: '127.0.0.1',
                  port: smtpSrv.address().port,
                  secure: false,
                  user: 'noc@company.local',
                  pass: 'SecretSmtp!',
                  from: 'WizeHub CIS <noc@company.local>'
                }, {
                  to: 'admin@company.local',
                  subject: 'Digest Test',
                  htmlBody: '<p>Hello NOC</p>'
                });
                assert.strictEqual(smtpRes.success, true);
                assert.ok(smtpTranscript.some(l => l.startsWith('AUTH PLAIN ')) && smtpTranscript.includes('DATA_END'));
              } finally {
                await new Promise(resolve => smtpSrv.close(resolve));
              }

              // 19e. Per-IP /api/rpc login rate limit (429) & Scheduled daily maintenance
              const rlApp = createApp(runtime2, pool, { rootDir: ROOT, loginRateLimitPerMin: 5 });
              const rlSrv = await new Promise(resolve => { const s = rlApp.listen(0, '127.0.0.1', () => resolve(s)); });
              try {
                const rlUrl = `http://127.0.0.1:${rlSrv.address().port}/api/rpc`;
                let hit429 = false;
                for (let k = 0; k < 7; k++) {
                  const r = await httpRequest(rlUrl, 'POST', { fn: 'apiLogin', args: ['nobody@example.com', 'WrongPass123!'] });
                  if (r.status === 429) { hit429 = true; break; }
                }
                assert.strictEqual(hit429, true, '/api/rpc login rate limiter must return HTTP 429 when burst limit exceeded');
              } finally {
                await new Promise(resolve => rlSrv.close(resolve));
              }

              const schedOut = await runtime2.runScheduledMaintenance();
              assert.ok(schedOut && schedOut.ranAt && schedOut.validation, 'runScheduledMaintenance must execute cleanly via WizeHubRuntime');

              console.log('20. Testing Real UDP SNMPv3 (Discovery + authPriv SHA256/AES-128 + authNoPriv + Bad Auth + Live Poll + v3 Trap) & MySQL Time-Series History (7d)...');
              const agentEngineId = Buffer.from('800007db03001122334455', 'hex');
              const agentBoots = 7;
              const agentTime = 4200;
              const v3Users = {
                noc_aes256: {
                  username: 'noc_aes256',
                  securityLevel: 'authPriv',
                  authProtocol: 'SHA256',
                  authPassword: 'V3AuthPassword256!',
                  privProtocol: 'AES',
                  privPassword: 'V3PrivPassword128!'
                },
                noc_sha1: {
                  username: 'noc_sha1',
                  securityLevel: 'authNoPriv',
                  authProtocol: 'SHA',
                  authPassword: 'V3Sha1AuthPass!'
                }
              };
              let v3InOctets = 500000000;
              let v3OutOctets = 250000000;
              let v3Port1Oper = 1;
              let v3DiscoveryCount = 0;
              const buildV3Mib = () => ([
                { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Huawei Versatile Routing Platform Software CE6881-48S6CQ' },
                { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.2011.2.239.42' },
                { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 18000000 },
                { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-SNMPV3-LIVE-01' },
                { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: '10GE1/0/1' },
                { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: '100GE1/0/1' },
                { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
                { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
                { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: v3Port1Oper },
                { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
                { oid: '1.3.6.1.2.1.2.2.1.9.1', type: 'timeticks', value: 17900000 },
                { oid: '1.3.6.1.2.1.2.2.1.14.1', type: 'counter32', value: 4 },
                { oid: '1.3.6.1.2.1.31.1.1.1.6.1', type: 'gauge', value: v3InOctets },
                { oid: '1.3.6.1.2.1.31.1.1.1.10.1', type: 'gauge', value: v3OutOctets },
                { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 10000 },
                { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 100000 },
                { oid: '1.3.6.1.2.1.31.1.1.1.18.1', type: 'octet', value: 'PT-CLIENT-SNMPV3-VIP' },
                { oid: '1.3.6.1.2.1.47.1.1.1.1.7.101', type: 'octet', value: '10GE1/0/1' },
                { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5.1', type: 'int', value: 24 },
                { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.7.1', type: 'int', value: 49 },
                { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.11.1', type: 'int', value: 39 },
                { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.8.101', type: 'int', value: -1450 }, // -14.5 dBm
                { oid: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.9.101', type: 'int', value: -230 }   // -2.3 dBm
              ]).sort((a, b) => oidCmp(a.oid, b.oid));

              const v3Agent = dgram.createSocket('udp4');
              v3Agent.on('message', (msg, rinfo) => {
                try {
                  // Peek header/USM first without attempting decryption
                  const peek = peekSnmpV3Header(msg);
                  if (!peek.engineId || peek.engineId.length === 0) {
                    v3DiscoveryCount++;
                    const repBuf = encodeSnmpV3Packet({
                      msgId: peek.msgId,
                      requestId: 0,
                      pduType: 'report',
                      varbinds: [{ oid: '1.3.6.1.6.3.15.1.1.4.0', type: 'counter32', value: v3DiscoveryCount }],
                      engineId: agentEngineId,
                      engineBoots: agentBoots,
                      engineTime: agentTime,
                      username: '',
                      securityLevel: 'noAuthNoPriv',
                      reportable: false
                    });
                    v3Agent.send(repBuf, rinfo.port, rinfo.address);
                    return;
                  }
                  const userRec = v3Users[peek.username];
                  if (!userRec) {
                    const repBuf = encodeSnmpV3Packet({
                      msgId: peek.msgId,
                      requestId: 0,
                      pduType: 'report',
                      varbinds: [{ oid: '1.3.6.1.6.3.15.1.1.3.0', type: 'counter32', value: 1 }],
                      engineId: agentEngineId,
                      engineBoots: agentBoots,
                      engineTime: agentTime,
                      username: peek.username,
                      securityLevel: 'noAuthNoPriv',
                      reportable: false
                    });
                    v3Agent.send(repBuf, rinfo.port, rinfo.address);
                    return;
                  }
                  let reqPdu;
                  try {
                    reqPdu = decodeSnmpV3Packet(msg, userRec);
                  } catch (cryptoErr) {
                    const reportOid = /decryptionError/i.test(String(cryptoErr.message))
                      ? '1.3.6.1.6.3.15.1.1.6.0'
                      : '1.3.6.1.6.3.15.1.1.5.0';
                    const repBuf = encodeSnmpV3Packet({
                      msgId: peek.msgId,
                      requestId: 0,
                      pduType: 'report',
                      varbinds: [{ oid: reportOid, type: 'counter32', value: 1 }],
                      engineId: agentEngineId,
                      engineBoots: agentBoots,
                      engineTime: agentTime,
                      username: peek.username,
                      securityLevel: 'noAuthNoPriv',
                      reportable: false
                    });
                    v3Agent.send(repBuf, rinfo.port, rinfo.address);
                    return;
                  }

                  const mib = buildV3Mib();
                  let outVbs = [];
                  if (reqPdu.pduTag === 0xA0) {
                    outVbs = (reqPdu.varbinds || []).map(vb => mib.find(item => item.oid === vb.oid) || { oid: vb.oid, type: 'noSuchObject' });
                  } else {
                    const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
                    const maxRep = reqPdu.pduTag === 0xA5 ? 10 : 1;
                    let cursor = startOid;
                    for (let i = 0; i < maxRep; i++) {
                      const nextEntry = mib.find(item => oidCmp(item.oid, cursor) > 0);
                      if (!nextEntry) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
                      outVbs.push(nextEntry);
                      cursor = nextEntry.oid;
                    }
                  }
                  const respBuf = encodeSnmpV3Packet({
                    msgId: reqPdu.msgId,
                    requestId: reqPdu.requestId,
                    pduType: 'response',
                    varbinds: outVbs,
                    engineId: agentEngineId,
                    engineBoots: agentBoots,
                    engineTime: agentTime,
                    username: userRec.username,
                    securityLevel: userRec.securityLevel,
                    authProtocol: userRec.authProtocol,
                    authPassword: userRec.authPassword,
                    privProtocol: userRec.privProtocol || '',
                    privPassword: userRec.privPassword || '',
                    contextName: reqPdu.contextName || '',
                    reportable: false
                  });
                  v3Agent.send(respBuf, rinfo.port, rinfo.address);
                } catch (_e) {}
              });
              await new Promise(resolve => v3Agent.bind(0, '127.0.0.1', resolve));
              const v3AgentPort = v3Agent.address().port;
              const prevPort20 = snmpPoller.port;
              let savedV3SwId = '';
              try {
                snmpPoller.port = v3AgentPort;
                const inv20 = await runtime2.callRpc('apiGetInventoryOverview', [token]);
                const rack20 = inv20.racks[0];

                // 20a. Save SNMPv3 authPriv (SHA-256 + AES-128) switch & run real UDP Discovery + Walk!
                const saveV3 = await runtime2.callRpc('apiSaveSwitch', [token, {
                  dcId: rack20.DC_ID,
                  rackId: rack20.RACK_ID,
                  managementIp: '127.0.0.1',
                  snmpVersion: 'v3',
                  snmpV3: v3Users.noc_aes256,
                  status: 'Active'
                }]);
                savedV3SwId = saveV3.switchId;
                assert.ok(runtime2.getPollerTargets().some(s => s.SWITCH_ID === savedV3SwId), 'getPollerTargets must include SNMPv3 switches');

                const v3Sync1 = await snmpPoller.syncSwitchNow(savedV3SwId, 'TEST_V3_1');
                assert.ok(v3DiscoveryCount >= 1, 'SNMPv3 poller must perform RFC 3414 engine discovery');
                assert.strictEqual(v3Sync1.hostname, 'SW-SNMPV3-LIVE-01');
                assert.strictEqual(v3Sync1.vendor, 'Huawei');
                assert.strictEqual(v3Sync1.telemetry.cpuPct, 24);
                assert.strictEqual(v3Sync1.telemetry.tempC, 39);

                // 20b. Real UDP Live 2s Port Polling over SNMPv3 authPriv!
                const invAfterV3 = await runtime2.callRpc('apiGetInventoryOverview', [token]);
                const v3P1 = invAfterV3.ports.find(p => p.SWITCH_ID === savedV3SwId && p.PORT_NAME === '10GE1/0/1');
                assert.ok(v3P1 && v3P1.SNMP_METRICS && v3P1.SNMP_METRICS.rxDbm === -14.5, 'SNMPv3 authPriv walk must populate optical Rx -14.5 dBm');
                assert.ok(v3P1.NOTES.includes('PT-CLIENT-SNMPV3-VIP'));

                await new Promise(r => setTimeout(r, 850));
                v3InOctets += 30000000;
                v3OutOctets += 15000000;
                const v3Live1 = await runtime2.callRpc('apiPollPortLiveTraffic', [token, savedV3SwId, v3P1.PORT_ID]);
                assert.strictEqual(v3Live1.supported, true);
                assert.strictEqual(v3Live1.live, true);
                assert.strictEqual(v3Live1.ifAlias, 'PT-CLIENT-SNMPV3-VIP');
                assert.ok(v3Live1.inBps > 0 && v3Live1.outBps > 0, 'SNMPv3 live port poll must compute bps over encrypted Counter64 GET');

                // 20c. Wrong SNMPv3 Auth Password must fail fast with SNMP Auth Error!
                const badSw = await runtime2.callRpc('apiSaveSwitch', [token, {
                  dcId: rack20.DC_ID,
                  rackId: rack20.RACK_ID,
                  hostname: 'SW-V3-WRONG-AUTH',
                  managementIp: '127.0.0.1',
                  snmpVersion: 'v3',
                  snmpV3: Object.assign({}, v3Users.noc_aes256, { authPassword: 'CompletelyWrongPassword!' }),
                  status: 'Active'
                }]);
                let badAuthMsg = '';
                try {
                  await snmpPoller.syncSwitchNow(badSw.switchId, 'TEST_V3_BAD');
                } catch (e) {
                  badAuthMsg = String(e.message || e);
                }
                assert.ok(/Auth Error|wrongDigest|usmStatsWrongDigests/i.test(badAuthMsg), 'Wrong SNMPv3 password must be rejected with USM Auth Error, got: ' + badAuthMsg);
                const invAfterBad = await runtime2.callRpc('apiGetInventoryOverview', [token]);
                const badSwRec = invAfterBad.switches.find(s => s.SWITCH_ID === badSw.switchId);
                assert.strictEqual(badSwRec.SNMP_HEALTH.state, 'auth_error', 'Failed SNMPv3 auth must classify switch health as auth_error');
                await runtime2.callRpc('apiDeleteSwitch', [token, badSw.switchId, true]);

                // 20d. Real UDP SNMPv3 Trap (authPriv SHA-256 + AES-128) -> auto-updates port Down!
                const v3TrapBuf = encodeSnmpV3Packet({
                  msgId: 9001,
                  requestId: 9001,
                  pduType: 'trap',
                  varbinds: [
                    { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 18500000 },
                    { oid: '1.3.6.1.6.3.1.1.4.1.0', type: 'oid', value: '1.3.6.1.6.3.1.1.5.3' },
                    { oid: '1.3.6.1.2.1.2.2.1.1.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: '10GE1/0/1' },
                    { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 2 }
                  ],
                  engineId: agentEngineId,
                  engineBoots: agentBoots,
                  engineTime: agentTime + 10,
                  username: v3Users.noc_aes256.username,
                  securityLevel: v3Users.noc_aes256.securityLevel,
                  authProtocol: v3Users.noc_aes256.authProtocol,
                  authPassword: v3Users.noc_aes256.authPassword,
                  privProtocol: v3Users.noc_aes256.privProtocol,
                  privPassword: v3Users.noc_aes256.privPassword,
                  reportable: false
                });
                const v3TrapSender = dgram.createSocket('udp4');
                await new Promise((resolve, reject) => v3TrapSender.send(v3TrapBuf, snmpReceiver.boundPort, '127.0.0.1', err => err ? reject(err) : resolve()));
                v3TrapSender.close();
                await new Promise(r => setTimeout(r, 250));
                const invAfterV3Trap = await runtime2.callRpc('apiGetInventoryOverview', [token]);
                const v3P1AfterTrap = invAfterV3Trap.ports.find(p => p.PORT_ID === v3P1.PORT_ID);
                assert.strictEqual(v3P1AfterTrap.OPERATIONAL_STATUS, 'Down', 'Encrypted SNMPv3 UDP linkDown trap must auto-update port status to Down');

                // 20e. MySQL SNMP_TELEMETRY_HISTORY time-series recording, REST API v1 /api/v1/telemetry/history & 7-day retention pruning!
                const now20 = Date.now();
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now20 - 10 * 86400 * 1000, // 10 days old -> must be pruned!
                  force: true,
                  switchSample: { operUp: 1, inBps: 1000000, outBps: 500000, cpuPct: 10, memPct: 20, tempC: 30, upPorts: 2, downPorts: 0 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 1000000, outBps: 500000, rxDbm: -13.0, txDbm: -2.0, errDelta: 0 }]
                });
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now20 - 2 * 3600 * 1000,
                  force: true,
                  switchSample: { operUp: 1, inBps: 350000000, outBps: 140000000, cpuPct: 33, memPct: 51, tempC: 42, upPorts: 2, downPorts: 0 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 350000000, outBps: 140000000, rxDbm: -14.8, txDbm: -2.3, errDelta: 2 }]
                });
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now20 - 1 * 3600 * 1000,
                  force: true,
                  switchSample: { operUp: 1, inBps: 0, outBps: 0, cpuPct: 31, memPct: 50, tempC: 41, upPorts: 1, downPorts: 1 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 0, inBps: 0, outBps: 0, rxDbm: -27.2, txDbm: -2.4, errDelta: 8 }]
                });

                const histRpc = await runtime2.callRpc('apiGetTelemetryHistory', [token, { switchId: savedV3SwId, portId: v3P1.PORT_ID, range: '7d' }]);
                assert.strictEqual(histRpc.success, true);
                assert.strictEqual(histRpc.source, 'mysql_history', 'Node.js runtime must serve time-series history from MySQL SNMP_TELEMETRY_HISTORY');
                assert.ok(histRpc.points.length >= 3, 'MySQL history must include polled + recorded samples');
                assert.strictEqual(histRpc.stats.peakInBps, 350000000);
                assert.strictEqual(histRpc.stats.minRxDbm, -27.2);
                assert.ok(histRpc.sla.uptimePct < 100 && histRpc.sla.outageCount >= 1);

                // Verify REST API v1 /api/v1/telemetry/history (RBAC + OpenAPI)
                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/telemetry/history?switchId=${savedV3SwId}`, 'GET')).status, 401);
                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/telemetry/history?switchId=${savedV3SwId}`, 'GET', null, limHdr)).status, 403);
                const histApiRes = await httpRequest(`${baseUrl}/api/v1/telemetry/history?switchId=${savedV3SwId}&portId=${v3P1.PORT_ID}&range=24h`, 'GET', null, fullKeyHdr);
                assert.strictEqual(histApiRes.status, 200);
                const histApiJson = JSON.parse(histApiRes.body).result;
                assert.strictEqual(histApiJson.source, 'mysql_history');
                assert.strictEqual(histApiJson.stats.peakInBps, 350000000);
                const oapi20 = JSON.parse((await httpRequest(`${baseUrl}/api/v1/openapi.json`, 'GET')).body);
                assert.ok(oapi20.paths['/telemetry/history'], 'OpenAPI must document /telemetry/history');

                // Verify CSV export & 7-day retention pruning
                const csv20 = await runtime2.callRpc('apiExportTelemetryHistoryCsv', [token, { switchId: savedV3SwId, portId: v3P1.PORT_ID, range: '7d' }]);
                assert.strictEqual(csv20.success, true);
                assert.ok(csv20.content.includes('Timestamp_ISO,Switch,Port') && csv20.rowCount >= 3);
                const pruneRes = await runtime2.telemetryHistory.pruneOlderThan(7);
                assert.ok(pruneRes.deleted >= 2, '7-day retention pruner must remove 10-day-old switch + port samples');

                console.log('21. Testing Real UDP Multi-Vendor MSTP SNMP Walks (Huawei + Arista IEEE + Ruijie CIST), REST /api/v1/topology/mstp-trace & Failover...');
                const makeVlanBitmask4k = (vids, oneBased) => {
                  const buf = Buffer.alloc(128, 0);
                  for (const v of vids) {
                    const bitPos = v - 3072 - (oneBased ? 1 : 0);
                    if (bitPos >= 0 && bitPos < 1024) {
                      buf[Math.floor(bitPos / 8)] |= (0x80 >> (bitPos % 8));
                    }
                  }
                  return buf;
                };
                const makeHwVlanBitmaskHigh = (vids) => {
                  const buf = Buffer.alloc(256, 0);
                  for (const v of vids) {
                    const bitPos = v - 2048;
                    if (bitPos >= 0 && bitPos < 2048) {
                      buf[Math.floor(bitPos / 8)] |= (0x80 >> (bitPos % 8));
                    }
                  }
                  return buf;
                };
                const makeBridgeIdBuf = (prio, macHex) => {
                  const bytes = macHex.split(':').map(h => parseInt(h, 16));
                  return Buffer.from([(prio >> 8) & 0xff, prio & 0xff, ...bytes]);
                };
                const msti1Range = [];
                for (let v = 3900; v <= 3950; v++) msti1Range.push(v);
                const hwVlanMaskHigh = makeHwVlanBitmaskHigh(msti1Range);
                const ieeeVlanMask3 = makeVlanBitmask4k(msti1Range, true);
                const rootBidBuf = makeBridgeIdBuf(4096, 'AA:00:00:00:00:01');
                const ariBidBuf = makeBridgeIdBuf(16384, 'BB:00:00:00:00:02');

                const startMultiCommunityV2Agent = async (mibsByCommunity) => {
                  const sortedByComm = {};
                  for (const [comm, entries] of Object.entries(mibsByCommunity)) {
                    sortedByComm[comm] = entries.slice().sort((a, b) => oidCmp(a.oid, b.oid));
                  }
                  const sock = dgram.createSocket('udp4');
                  sock.on('message', (msg, rinfo) => {
                    try {
                      const reqPdu = decodeSnmpPduPacket(msg);
                      const sorted = sortedByComm[reqPdu.community];
                      if (!sorted) return;
                      let outVbs = [];
                      if (reqPdu.pduTag === 0xA0) {
                        outVbs = (reqPdu.varbinds || []).map(vb => sorted.find(it => it.oid === vb.oid) || { oid: vb.oid, type: 'noSuchObject' });
                      } else {
                        const startOid = (reqPdu.varbinds[0] && reqPdu.varbinds[0].oid) || '1';
                        const maxRep = reqPdu.pduTag === 0xA5 ? 10 : 1;
                        let cursor = startOid;
                        for (let i = 0; i < maxRep; i++) {
                          const nxt = sorted.find(it => oidCmp(it.oid, cursor) > 0);
                          if (!nxt) { outVbs.push({ oid: cursor, type: 'endOfMibView' }); break; }
                          outVbs.push(nxt);
                          cursor = nxt.oid;
                        }
                      }
                      sock.send(encodeSnmpResponsePacket({ community: reqPdu.community, requestId: reqPdu.requestId, varbinds: outVbs }), rinfo.port, rinfo.address);
                    } catch (_e) {}
                  });
                  await new Promise(resolve => sock.bind(0, '127.0.0.1', resolve));
                  return { sock, port: sock.address().port };
                };

                // 3-Switch Multi-Vendor MSTP Ring on single multi-community UDP agent
                const mstpAgent21 = await startMultiCommunityV2Agent({
                  // Switch 1: Huawei CE6881 (HUAWEI-MSTP-MIB, Root Bridge for CIST 0 & MSTI 1 VLAN 3900-3950)
                  'mstp-hw': [
                    { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Huawei Versatile Routing Platform Software CE6881-48S6CQ' },
                    { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.2011.2.239.5' },
                    { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 900000 },
                    { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-MSTP-HW-ROOT' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: '100GE1/0/1' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: '100GE1/0/2' },
                    { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 100000 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 100000 },
                    { oid: '1.3.6.1.2.1.17.1.1.0', type: 'octet', value: Buffer.from([0xAA, 0x00, 0x00, 0x00, 0x00, 0x01]) },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.2', type: 'int', value: 2 },
                    { oid: '1.3.6.1.2.1.17.2.2.0', type: 'int', value: 4096 },
                    { oid: '1.3.6.1.2.1.17.2.5.0', type: 'octet', value: rootBidBuf },
                    { oid: '1.3.6.1.2.1.17.2.6.0', type: 'int', value: 0 },
                    { oid: '1.3.6.1.2.1.17.2.7.0', type: 'int', value: 0 },
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.1', type: 'int', value: 5 },
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.2', type: 'int', value: 5 },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.3910', type: 'octet', value: 'VLAN-MSTP-3910' },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.2.3910', type: 'octet', value: Buffer.from([0xC0]) }, // bridgePorts 1,2
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.1', type: 'octet', value: '100GE1/0/1' },
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.2', type: 'octet', value: '100GE1/0/2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.1.1', type: 'octet', value: 'Ethernet1' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.2.1', type: 'octet', value: 'Te0/1' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.1.1', type: 'octet', value: 'SW-MSTP-ARI-AGG' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.2.1', type: 'octet', value: 'SW-MSTP-RUI-EDGE' },
                    // Official HUAWEI-MSTP-MIB (.4.1.11/12 region/rev, .4.1.19 instance table, .4.1.20 port table)
                    // Include real-world .4.1.2=3 (hwMstpMode=mstp), .4.1.3=65535 & empty MSTI 17 to prove zero phantom pollution!
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.2.0', type: 'int', value: 3 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.3.0', type: 'int', value: 65535 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.11.0', type: 'octet', value: 'CIFO-CORE' },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.12.0', type: 'int', value: 2 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.19.1.3.1', type: 'int', value: 4096 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.19.1.4.1', type: 'octet', value: rootBidBuf },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.19.1.4.17', type: 'octet', value: rootBidBuf }, // Empty phantom MSTI 17 -> must be ignored!
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.19.1.5.1', type: 'int', value: 0 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.19.1.12.1', type: 'octet', value: hwVlanMaskHigh },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.2.1.1', type: 'int', value: 5 }, // hwMstpiState 5=forwarding
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.2.1.2', type: 'int', value: 5 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.4.1.1', type: 'int', value: 200 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.4.1.2', type: 'int', value: 200 },
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.33.1.1', type: 'int', value: 5 }, // hwMstpiPortRole 5=designated
                    { oid: '1.3.6.1.4.1.2011.5.25.42.4.1.20.1.33.1.2', type: 'int', value: 5 }
                  ],
                  // Switch 2: Arista DCS-7050S (IEEE8021-MSTP-MIB, Non-root, VLAN 3910 Access + FDB MAC)
                  'mstp-ari': [
                    { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Arista Networks EOS version 4.28.3M DCS-7050S-52' },
                    { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.30065.1.3011' },
                    { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 900000 },
                    { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-MSTP-ARI-AGG' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: 'Ethernet1' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: 'Ethernet2' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.3', type: 'octet', value: 'Ethernet10' },
                    { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.3.3', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.3', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 100000 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 10000 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.3', type: 'gauge', value: 10000 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.18.3', type: 'octet', value: 'PT-MSTP-LIVE-CLIENT' },
                    { oid: '1.3.6.1.2.1.17.1.1.0', type: 'octet', value: Buffer.from([0xBB, 0x00, 0x00, 0x00, 0x00, 0x02]) },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.2', type: 'int', value: 2 },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.3', type: 'int', value: 3 },
                    { oid: '1.3.6.1.2.1.17.2.2.0', type: 'int', value: 16384 },
                    { oid: '1.3.6.1.2.1.17.2.5.0', type: 'octet', value: rootBidBuf },
                    { oid: '1.3.6.1.2.1.17.2.6.0', type: 'int', value: 200 },
                    { oid: '1.3.6.1.2.1.17.2.7.0', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.1', type: 'int', value: 5 },
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.2', type: 'int', value: 5 },
                    // Q-BRIDGE FDB MAC on VLAN 3910 -> bridgePort 3 (Ethernet10)
                    { oid: '1.3.6.1.2.1.17.7.1.2.2.1.2.3910.222.173.190.239.57.16', type: 'int', value: 3 },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.3910', type: 'octet', value: 'VLAN-MSTP-3910' },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.2.3910', type: 'octet', value: Buffer.from([0xE0]) }, // bridgePorts 1,2,3
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.4.3910', type: 'octet', value: Buffer.from([0x20]) }, // bridgePort 3 untagged
                    { oid: '1.3.6.1.2.1.17.7.1.4.5.1.1.3', type: 'int', value: 3910 },
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.1', type: 'octet', value: 'Ethernet1' },
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.2', type: 'octet', value: 'Ethernet2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.1.1', type: 'octet', value: '100GE1/0/1' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.2.1', type: 'octet', value: 'Te0/2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.1.1', type: 'octet', value: 'SW-MSTP-HW-ROOT' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.2.1', type: 'octet', value: 'SW-MSTP-RUI-EDGE' },
                    // IEEE8021-MSTP-MIB
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.4.1.1', type: 'octet', value: rootBidBuf },
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.5.1.1', type: 'int', value: 200 },
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.6.1.1', type: 'int', value: 1 },
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.7.1.1', type: 'int', value: 16384 },
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.8.1.1', type: 'octet', value: Buffer.alloc(128, 0) },
                    { oid: '1.3.111.2.802.1.1.6.1.2.1.11.1.1', type: 'octet', value: ieeeVlanMask3 },
                    { oid: '1.3.111.2.802.1.1.6.1.4.1.4.1.1.1', type: 'int', value: 5 }, // Forwarding
                    { oid: '1.3.111.2.802.1.1.6.1.4.1.4.1.1.2', type: 'int', value: 5 }, // Forwarding
                    { oid: '1.3.111.2.802.1.1.6.1.4.1.11.1.1.1', type: 'int', value: 1 }, // IEEE 1=root
                    { oid: '1.3.111.2.802.1.1.6.1.4.1.11.1.1.2', type: 'int', value: 3 }, // IEEE 3=designated
                    { oid: '1.3.111.2.802.1.1.6.1.7.1.2.1', type: 'octet', value: 'CIFO-CORE' },
                    { oid: '1.3.111.2.802.1.1.6.1.7.1.3.1', type: 'int', value: 2 }
                  ],
                  // Switch 3: Ruijie RG-S6120 (RUIJIE-MSTP-MIB region + universal BRIDGE-MIB CIST with Te0/2 Blocking/Alternate!)
                  'mstp-rui': [
                    { oid: '1.3.6.1.2.1.1.1.0', type: 'octet', value: 'Ruijie 10G Ethernet Switch RG-S6120-20XS4VS2QXS' },
                    { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.4881.1.1.10.1.150' },
                    { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 900000 },
                    { oid: '1.3.6.1.2.1.1.5.0', type: 'octet', value: 'SW-MSTP-RUI-EDGE' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.1', type: 'octet', value: 'Te0/1' },
                    { oid: '1.3.6.1.2.1.2.2.1.2.2', type: 'octet', value: 'Te0/2' },
                    { oid: '1.3.6.1.2.1.2.2.1.3.1', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.3.2', type: 'int', value: 6 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.2.2.1.8.2', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.1', type: 'gauge', value: 10000 },
                    { oid: '1.3.6.1.2.1.31.1.1.1.15.2', type: 'gauge', value: 10000 },
                    { oid: '1.3.6.1.2.1.17.1.1.0', type: 'octet', value: Buffer.from([0xCC, 0x00, 0x00, 0x00, 0x00, 0x03]) },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.1', type: 'int', value: 1 },
                    { oid: '1.3.6.1.2.1.17.1.4.1.2.2', type: 'int', value: 2 },
                    { oid: '1.3.6.1.2.1.17.2.2.0', type: 'int', value: 32768 },
                    { oid: '1.3.6.1.2.1.17.2.5.0', type: 'octet', value: rootBidBuf },
                    { oid: '1.3.6.1.2.1.17.2.6.0', type: 'int', value: 2000 },
                    { oid: '1.3.6.1.2.1.17.2.7.0', type: 'int', value: 1 }, // Root port = Te0/1
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.1', type: 'int', value: 5 }, // Forwarding -> Root
                    { oid: '1.3.6.1.2.1.17.2.15.1.3.2', type: 'int', value: 2 }, // Blocking/Discarding -> Alternate!
                    { oid: '1.3.6.1.2.1.17.2.15.1.8.2', type: 'octet', value: ariBidBuf },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.1.3910', type: 'octet', value: 'VLAN-MSTP-3910' },
                    { oid: '1.3.6.1.2.1.17.7.1.4.3.1.2.3910', type: 'octet', value: Buffer.from([0xC0]) },
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.1', type: 'octet', value: 'Te0/1' },
                    { oid: '1.0.8802.1.1.2.1.3.7.1.3.2', type: 'octet', value: 'Te0/2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.1.1', type: 'octet', value: '100GE1/0/2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.7.0.2.1', type: 'octet', value: 'Ethernet2' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.1.1', type: 'octet', value: 'SW-MSTP-HW-ROOT' },
                    { oid: '1.0.8802.1.1.2.1.4.1.1.9.0.2.1', type: 'octet', value: 'SW-MSTP-ARI-AGG' },
                    { oid: '1.3.6.1.4.1.4881.1.1.10.2.16.1.1.1.0', type: 'octet', value: 'CIFO-CORE' },
                    { oid: '1.3.6.1.4.1.4881.1.1.10.2.16.1.1.2.0', type: 'int', value: 2 }
                  ]
                });

                const prevPort21 = snmpPoller.port;
                const savedMstpIds = [];
                try {
                  snmpPoller.port = mstpAgent21.port;
                  const swHw21 = await runtime2.callRpc('apiSaveSwitch', [token, {
                    dcId: rack20.DC_ID, rackId: rack20.RACK_ID, hostname: 'SW-MSTP-HW-ROOT',
                    managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'mstp-hw', status: 'Active'
                  }]);
                  savedMstpIds.push(swHw21.switchId);
                  const swAri21 = await runtime2.callRpc('apiSaveSwitch', [token, {
                    dcId: rack20.DC_ID, rackId: rack20.RACK_ID, hostname: 'SW-MSTP-ARI-AGG',
                    managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'mstp-ari', status: 'Active'
                  }]);
                  savedMstpIds.push(swAri21.switchId);
                  const swRui21 = await runtime2.callRpc('apiSaveSwitch', [token, {
                    dcId: rack20.DC_ID, rackId: rack20.RACK_ID, hostname: 'SW-MSTP-RUI-EDGE',
                    managementIp: '127.0.0.1', snmpVersion: 'v2c', snmpCommunity: 'mstp-rui', status: 'Active'
                  }]);
                  savedMstpIds.push(swRui21.switchId);

                  await snmpPoller.syncSwitchNow(swHw21.switchId, 'TEST_MSTP_HW');
                  await snmpPoller.syncSwitchNow(swAri21.switchId, 'TEST_MSTP_ARI');
                  await snmpPoller.syncSwitchNow(swRui21.switchId, 'TEST_MSTP_RUI');

                  // Verify fast-tier poll preserves slow-tier MSTP telemetry (does not wipe it!)
                  const fastHwSnap = await snmpPoller.walkSwitch(runtime2.getSwitchTarget(swHw21.switchId), { forceSlow: false });
                  assert.strictEqual(fastHwSnap.polledTier, 'fast');
                  assert.strictEqual(fastHwSnap.mstp, undefined, 'Fast-tier poll must skip MSTP SNMP walks to keep 60s polls lightweight');
                  await runtime2.ingestSnmpPollSnapshot(fastHwSnap);

                  // Verify topology MSTP enrichment across all 3 vendors
                  const topo21Res = await httpRequest(`${baseUrl}/api/v1/topology`, 'GET', null, fullKeyHdr);
                  assert.strictEqual(topo21Res.status, 200);
                  const topo21 = JSON.parse(topo21Res.body).result;
                  assert.ok(topo21.mstpOverview && topo21.mstpOverview.stpEnabledSwitches >= 3, 'All 3 polled switches must expose STP/MSTP telemetry');
                  const hwNode21 = topo21.nodes.find(n => n.switchId === swHw21.switchId);
                  const ariNode21 = topo21.nodes.find(n => n.switchId === swAri21.switchId);
                  const ruiNode21 = topo21.nodes.find(n => n.switchId === swRui21.switchId);
                  assert.ok(hwNode21 && hwNode21.mstp && hwNode21.mstp.regionName === 'CIFO-CORE' && hwNode21.mstp.revision === 2 && hwNode21.mstp.instances['1'] && hwNode21.mstp.instances['1'].isRoot === true, 'Huawei switch must be detected as MSTI 1 Root Bridge with official .4.1.11/12 region & revision');
                  assert.strictEqual(hwNode21.mstp.instances['17'], undefined, 'Unconfigured empty Huawei MSTI 17 must be filtered out');
                  assert.strictEqual(hwNode21.mstp.instances['1'].vlans, '3900-3950');
                  assert.ok(ariNode21 && ariNode21.mstp && ariNode21.mstp.instances['1'] && ariNode21.mstp.instances['1'].vlans === '3900-3950', 'Arista IEEE8021-MSTP-MIB 1-based VLAN bitmask must decode to 3900-3950');
                  assert.ok(ruiNode21 && ruiNode21.mstp && ruiNode21.mstp.regionName === 'CIFO-CORE' && ruiNode21.mstp.instances['0'], 'Ruijie switch must expose Region + BRIDGE-MIB CIST');

                  // RBAC & OpenAPI verification for /api/v1/topology/mstp-trace
                  assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/topology/mstp-trace?query=3910`, 'GET')).status, 401);
                  assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/topology/mstp-trace?query=3910`, 'GET', null, limHdr)).status, 403);
                  assert.ok(oapi20.paths['/topology/mstp-trace'], 'OpenAPI must document /topology/mstp-trace');

                  // Trace VLAN 3910 via REST API v1
                  const trace21Res = await httpRequest(`${baseUrl}/api/v1/topology/mstp-trace?query=3910`, 'GET', null, fullKeyHdr);
                  assert.strictEqual(trace21Res.status, 200);
                  const trace21 = JSON.parse(trace21Res.body).result;
                  assert.strictEqual(trace21.vlanId, 3910);
                  assert.strictEqual(trace21.instanceId, 1, 'VLAN 3910 must auto-resolve to MSTI 1');
                  assert.ok(trace21.rootSwitchIds.includes(swHw21.switchId), 'Huawei CE6881 must be MSTI 1 Root Bridge');
                  assert.strictEqual(trace21.summary.activeForwardLinks, 2, '3-switch ring must have 2 active forwarding links');
                  assert.strictEqual(trace21.summary.blockedBackupLinks, 1, '3-switch ring must have 1 MSTP blocked backup link (Te0/2)');
                  assert.strictEqual(trace21.summary.mismatchLinks, 0);
                  assert.ok(trace21.summary.fdbConfirmedNodes >= 1, 'FDB MAC de:ad:be:ef:39:10 on VLAN 3910 must confirm Arista switch hop');
                  assert.ok(trace21.endpoints.some(ep => ep.switchId === swAri21.switchId && ep.portName === 'Ethernet10'), 'Access port Ethernet10 must appear as VLAN 3910 endpoint');

                  // Simulate fiber cut on HW <-> ARI link -> Ruijie blocked Alternate link must become failover_reroute!
                  const hwAriLink = topo21.links.find(l =>
                    (l.sourceId === swHw21.switchId && l.targetId === swAri21.switchId) ||
                    (l.sourceId === swAri21.switchId && l.targetId === swHw21.switchId)
                  );
                  assert.ok(hwAriLink && trace21.linkStates[hwAriLink.linkId] && trace21.linkStates[hwAriLink.linkId].status === 'active_forward');
                  const fail21Res = await httpRequest(`${baseUrl}/api/v1/topology/mstp-trace?query=3910&failedLinkId=${encodeURIComponent(hwAriLink.linkId)}`, 'GET', null, fullKeyHdr);
                  assert.strictEqual(fail21Res.status, 200);
                  const fail21 = JSON.parse(fail21Res.body).result;
                  assert.ok(Array.isArray(fail21.failoverRerouteLinkIds) && fail21.failoverRerouteLinkIds.length >= 1, 'Simulated fiber cut must calculate failover path via blocked backup link');
                  assert.strictEqual(fail21.linkStates[hwAriLink.linkId].status, 'link_down');
                  assert.strictEqual(fail21.linkStates[fail21.failoverRerouteLinkIds[0]].status, 'failover_reroute');
                } finally {
                  snmpPoller.port = prevPort21;
                  for (const id of savedMstpIds) {
                    try { await runtime2.callRpc('apiDeleteSwitch', [token, id, true]); } catch (_e) {}
                  }
                  try { await new Promise(resolve => mstpAgent21.sock.close(resolve)); } catch (_e) {}
                }

                console.log('22. Testing Session Pro HTTP IP/UA, Real-Time SSE Live Push (/api/events/stream), 30d MySQL SLA & Optical Degradation + REST v1...');
                // 22a. HTTP /api/rpc apiLogin captures real client IP + User-Agent + rememberMe, exposed sanitized via /api/v1/settings/sessions
                const login22Res = await httpRequest(`${baseUrl}/api/rpc`, 'POST', {
                  fn: 'apiLogin',
                  args: ['admin@demo.local', 'StrongPassword123!', { rememberMe: true }]
                }, {
                  'X-Forwarded-For': '10.20.30.40',
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36'
                });
                assert.strictEqual(login22Res.status, 200);
                const login22 = JSON.parse(login22Res.body).result;
                assert.strictEqual(login22.authenticated, true);
                assert.ok(login22.sessionMeta && login22.sessionMeta.ip === '10.20.30.40', 'apiLogin via /api/rpc must record X-Forwarded-For client IP');
                assert.ok(login22.sessionMeta.deviceLabel.includes('Chrome') && login22.sessionMeta.deviceLabel.includes('Windows'), 'apiLogin must parse device label from User-Agent');
                assert.strictEqual(login22.sessionMeta.rememberMe, true);

                // Verify REST /api/v1/settings/sessions RBAC & strict token sanitization
                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/settings/sessions`, 'GET')).status, 401);
                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/settings/sessions`, 'GET', null, limHdr)).status, 403);
                const sessApiRes = await httpRequest(`${baseUrl}/api/v1/settings/sessions`, 'GET', null, fullKeyHdr);
                assert.strictEqual(sessApiRes.status, 200);
                assert.ok(!sessApiRes.body.includes(login22.sessionToken), '/api/v1/settings/sessions must NEVER expose raw session token');
                const sessApiJson = JSON.parse(sessApiRes.body).result;
                const foundSes22 = (sessApiJson.sessions || []).find(s => s.sessionId === login22.sessionMeta.sessionId);
                assert.ok(foundSes22 && foundSes22.ip === '10.20.30.40' && foundSes22.rememberMe === true, 'Active login session must appear in /api/v1/settings/sessions without ephemeral API Key pollution');
                assert.ok(!(sessApiJson.sessions || []).some(s => String(s.sessionId).startsWith('EPH-')), 'Ephemeral API key tokens must NOT pollute SESSION_REGISTRY_V1');

                // 22b. Real-Time Server-Sent Events (GET /api/events/stream): auth guard, connected, live snmp_event, live session_revoked!
                assert.strictEqual((await httpRequest(`${baseUrl}/api/events/stream`, 'GET')).status, 401, 'SSE stream without token must return 401');
                assert.strictEqual((await httpRequest(`${baseUrl}/api/events/stream?token=invalid_tok`, 'GET')).status, 401, 'SSE stream with bad token must return 401');

                const sseEvents = [];
                const sseConn = await new Promise((resolve, reject) => {
                  const u = new URL(`${baseUrl}/api/events/stream?token=${encodeURIComponent(login22.sessionToken)}`);
                  const reqSse = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET' }, resSse => {
                    assert.strictEqual(resSse.statusCode, 200);
                    assert.ok(String(resSse.headers['content-type'] || '').includes('text/event-stream'));
                    assert.strictEqual(String(resSse.headers['x-accel-buffering'] || ''), 'no', 'SSE must send X-Accel-Buffering: no for Nginx');
                    let buf = '';
                    resSse.on('data', chunk => {
                      buf += chunk.toString('utf8');
                      const frames = buf.split('\n\n');
                      buf = frames.pop();
                      for (const frame of frames) {
                        const evM = frame.match(/^event:\s*(.+)$/m);
                        const daM = frame.match(/^data:\s*(.+)$/m);
                        if (evM && daM) {
                          try { sseEvents.push({ event: evM[1].trim(), data: JSON.parse(daM[1]) }); } catch (_e) {}
                        }
                      }
                    });
                    resolve({ reqSse, resSse });
                  });
                  reqSse.on('error', reject);
                  reqSse.end();
                });

                try {
                  await new Promise(r => setTimeout(r, 120));
                  assert.ok(sseEvents.some(e => e.event === 'connected' && e.data.sessionId === login22.sessionMeta.sessionId), 'SSE must immediately emit connected event');

                  // Verify /health exposes liveSse client count >= 1
                  const health22 = JSON.parse((await httpRequest(`${baseUrl}/health`, 'GET')).body);
                  assert.ok(health22.liveSse && health22.liveSse.clients >= 1, '/health must report connected SSE clients');

                  // Trigger SNMP trap -> verify real-time snmp_event arrives on SSE stream!
                  await runtime2.ingestSnmpTrap({
                    switchId: savedV3SwId,
                    sourceIp: '127.0.0.1',
                    hostname: 'SW-SNMPV3-LIVE-01',
                    trapType: 'linkDown',
                    portId: v3P1.PORT_ID,
                    portName: '10GE1/0/1',
                    ifIndex: '1'
                  }, 'TEST_SSE_TRAP');
                  await new Promise(r => setTimeout(r, 120));
                  assert.ok(sseEvents.some(e => e.event === 'snmp_event' && e.data.switchId === savedV3SwId && e.data.trapType === 'linkDown'), 'SNMP trap must push live snmp_event over SSE');

                  // Trigger Router Gateway snapshot with brand-new unregistered CIDR -> verify real-time discovery_alert arrives on SSE!
                  const rtDisc22 = await runtime2.callRpc('apiSaveIpamRouter', [token, {
                    name: 'RO-SSE-DISC-22', vendor: 'MikroTik', managementIp: '10.88.88.1',
                    snmpCommunity: 'sse-ro', vrf: 'Global Public', snmpEnabled: true
                  }]);
                  await runtime2.callRpc('apiIngestRouterGatewaySnapshot_', [{
                    routerId: rtDisc22.router.routerId,
                    connectedSubnets: [{ cidr: '103.56.80.104/30', ip: '103.56.80.105', prefixLen: 30 }],
                    interfaceIpCount: 1, arpCount: 1, routeCount: 1
                  }, '']);
                  await new Promise(r => setTimeout(r, 120));
                  assert.ok(sseEvents.some(e => e.event === 'discovery_alert' && e.data.kind === 'ip' && Array.isArray(e.data.cidrs) && e.data.cidrs.includes('103.56.80.104/30')), 'New unregistered router subnet must push live discovery_alert over SSE');
                  const pend22 = await runtime2.callRpc('apiGetPendingDiscoveryItems', [token]);
                  assert.ok((pend22.ipItems || []).some(i => i.cidr === '103.56.80.104/30'));
                  await runtime2.callRpc('apiDeleteIpamRouter', [token, rtDisc22.router.routerId]);

                  // Admin revokes login22 session -> verify targeted session_revoked event arrives on SSE stream!
                  await runtime2.callRpc('apiRevokeSession', [token, login22.sessionMeta.sessionId]);
                  await new Promise(r => setTimeout(r, 120));
                  assert.ok(sseEvents.some(e => e.event === 'session_revoked' && e.data.sessionId === login22.sessionMeta.sessionId), 'apiRevokeSession must push targeted session_revoked event over SSE');
                } finally {
                  try { sseConn.reqSse.destroy(); } catch (_e) {}
                  try { sseConn.resSse.destroy(); } catch (_e) {}
                }

                // 22c. 30-Day MySQL Monthly SLA & SFP Optical Degradation Analytics + .xlsx export
                const now22 = Date.now();
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now22 - 20 * 86400 * 1000,
                  force: true,
                  switchSample: { operUp: 1, inBps: 200000000, outBps: 100000000, cpuPct: 22, memPct: 45, tempC: 38, upPorts: 2, downPorts: 0 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 200000000, outBps: 100000000, rxDbm: -14.0, txDbm: -2.1, errDelta: 0 }]
                });
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now22 - 15 * 86400 * 1000,
                  force: true,
                  switchSample: { operUp: 1, inBps: 210000000, outBps: 110000000, cpuPct: 25, memPct: 46, tempC: 39, upPorts: 2, downPorts: 0 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 210000000, outBps: 110000000, rxDbm: -14.2, txDbm: -2.1, errDelta: 0 }]
                });
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now22 - 2 * 86400 * 1000,
                  force: true,
                  switchSample: { operUp: 0, inBps: 0, outBps: 0, cpuPct: null, memPct: null, tempC: null, upPorts: 0, downPorts: 2 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 180000000, outBps: 90000000, rxDbm: -17.6, txDbm: -2.2, errDelta: 1 }]
                });
                await runtime2.telemetryHistory.recordSnapshot({
                  switchId: savedV3SwId,
                  sampledAtMs: now22 - 1 * 86400 * 1000,
                  force: true,
                  switchSample: { operUp: 1, inBps: 420000000, outBps: 190000000, cpuPct: 36, memPct: 52, tempC: 43, upPorts: 2, downPorts: 0 },
                  portSamples: [{ portId: v3P1.PORT_ID, operUp: 1, inBps: 420000000, outBps: 190000000, rxDbm: -17.8, txDbm: -2.2, errDelta: 2 }]
                });

                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/reports/sla-monthly?days=30`, 'GET')).status, 401);
                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/reports/sla-monthly?days=30`, 'GET', null, limHdr)).status, 403);
                const slaApiRes = await httpRequest(`${baseUrl}/api/v1/reports/sla-monthly?days=30`, 'GET', null, fullKeyHdr);
                assert.strictEqual(slaApiRes.status, 200);
                const slaApiJson = JSON.parse(slaApiRes.body).result;
                assert.strictEqual(slaApiJson.source, 'mysql_history', 'Monthly SLA report on Node.js must aggregate from MySQL SNMP_TELEMETRY_HISTORY');
                const swSla22 = (slaApiJson.switches || []).find(s => s.switchId === savedV3SwId);
                assert.ok(swSla22 && swSla22.slaPct < 100 && swSla22.outageCount >= 1 && swSla22.downtimeMinutes > 0, 'Switch SLA must compute outage & downtime from MySQL 30d history');
                const optDeg22 = (slaApiJson.opticalDegradation || []).find(o => o.switchId === savedV3SwId && o.portId === v3P1.PORT_ID);
                assert.ok(optDeg22 && optDeg22.severity === 'DEGRADING' && optDeg22.deltaDb <= -2.0, 'SFP optical Rx drop from -14.0 -> -17.8 dBm must trigger DEGRADING watchlist alert');

                const slaXlsx22 = await runtime2.callRpc('apiExportSlaMonthlyExcel', [token, { days: 30 }]);
                assert.strictEqual(slaXlsx22.success, true);
                assert.strictEqual(slaXlsx22.sheetCount, 3);
                assert.ok(Buffer.from(slaXlsx22.base64Content, 'base64').slice(0, 2).toString('utf8') === 'PK', 'Exported Monthly SLA file must be valid ZIP/XLSX');

                // 22d. REST API v1 Manual Backbone Links + OpenAPI 3.0 spec completeness
                const oapi22 = JSON.parse((await httpRequest(`${baseUrl}/api/v1/openapi.json`, 'GET')).body);
                assert.ok(oapi22.paths['/settings/sessions'], 'OpenAPI must document /settings/sessions');
                assert.ok(oapi22.paths['/reports/sla-monthly'], 'OpenAPI must document /reports/sla-monthly');
                assert.ok(oapi22.paths['/topology/manual-links'] && oapi22.paths['/topology/manual-links/{id}'], 'OpenAPI must document /topology/manual-links');

                assert.strictEqual((await httpRequest(`${baseUrl}/api/v1/topology/manual-links`, 'GET')).status, 401);
                const saveMl22 = await httpRequest(`${baseUrl}/api/v1/topology/manual-links`, 'POST', {
                  sourceSwitchId: savedV3SwId,
                  targetSwitchId: savedVlnSwId,
                  sourcePortName: '100GE1/0/1',
                  targetPortName: '10GE1/0/2',
                  bandwidthGbps: 10,
                  mediaType: 'Metro Ethernet',
                  notes: 'REST v1 Backbone Link'
                }, bearerHdr);
                assert.strictEqual(saveMl22.status, 201);
                const mlId22 = JSON.parse(saveMl22.body).result.item.id;
                const listMl22 = JSON.parse((await httpRequest(`${baseUrl}/api/v1/topology/manual-links`, 'GET', null, fullKeyHdr)).body).result;
                assert.ok((listMl22.items || []).some(l => l.id === mlId22));
                const delMl22 = await httpRequest(`${baseUrl}/api/v1/topology/manual-links/${encodeURIComponent(mlId22)}`, 'DELETE', null, bearerHdr);
                assert.strictEqual(delMl22.status, 200);
              } finally {
                snmpPoller.port = prevPort20;
                if (savedV3SwId) {
                  try { await runtime2.callRpc('apiDeleteSwitch', [token, savedV3SwId, true]); } catch (_e) {}
                }
                try { await new Promise(resolve => v3Agent.close(resolve)); } catch (_e) {}
              }
            } finally {
              snmpPoller.port = prevPollerPort;
              if (savedVlnSwId) {
                try { await runtime2.callRpc('apiDeleteSwitch', [token, savedVlnSwId, true]); } catch (_e) {}
              }
              try { await new Promise(resolve => vlnSwAgent.close(resolve)); } catch (_e) {}
            }
          } finally {
            try { await new Promise(resolve => arpAgent.close(resolve)); } catch (_e) {}
          }
        } finally {
          try { await new Promise(resolve => nocAgent.close(resolve)); } catch (_e) {}
        }
      } finally {
        try { await new Promise(resolve => lagAgent.close(resolve)); } catch (_e) {}
      }
    } finally {
      try { await new Promise(resolve => mockAgent.close(resolve)); } catch (_e) {}
    }
  } finally {
    if (app && app.liveEventBus) app.liveEventBus.closeAll();
    snmpPoller.stop();
    await snmpReceiver.stop();
    await new Promise(resolve => srv.close(resolve));
  }

  console.log('ALL NODE.JS + MYSQL STANDALONE TESTS PASSED!');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
