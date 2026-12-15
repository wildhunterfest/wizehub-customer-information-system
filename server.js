require('dotenv').config();
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('./lib/gasRuntime');
const { buildStandaloneHtml } = require('./lib/htmlRenderer');
const { SnmpTrapReceiver } = require('./lib/snmpTrapReceiver');
const { SnmpPoller } = require('./lib/snmpPoller');
const { IpamScanner } = require('./lib/ipamScanner');

function mapErrorStatus(err) {
  if (err && err.statusCode) return err.statusCode;
  const msg = String((err && err.message) || '');
  if (/Sesi tidak valid|Sesi Anda telah berakhir/i.test(msg)) return 401;
  if (/Akses ditolak|tidak memiliki izin/i.test(msg)) return 403;
  if (/wajib diisi|tidak ditemukan|tidak valid|duplikat|konflik/i.test(msg)) return 400;
  return 500;
}

function createApp(runtime, pool, opts = {}) {
  const rootDir = opts.rootDir || path.resolve(__dirname);
  const snmpReceiver = opts.snmpReceiver || null;
  const snmpPoller = opts.snmpPoller || null;
  const ipamScanner = opts.ipamScanner || null;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '25mb' }));

  const corsOrigins = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (corsOrigins.length) {
    app.use((req, res, next) => {
      const origin = req.headers.origin;
      if (origin && corsOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  const cachedHtml = buildStandaloneHtml(rootDir);

  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1 AS ok');
      res.json({
        ok: true,
        app: 'WizeHub CIS Standalone',
        version: '1.3.0',
        database: 'mysql',
        tables: runtime.store.tableNames.length,
        snmpListener: snmpReceiver ? snmpReceiver.getStatus() : { listening: false },
        snmpPoller: snmpPoller ? snmpPoller.getStatus() : { enabled: false },
        ipamScanner: ipamScanner ? ipamScanner.getStatus() : { enabled: false }
      });
    } catch (err) {
      res.status(503).json({ ok: false, error: err.message });
    }
  });

  app.use('/assets', express.static(path.join(rootDir, 'assets'), {
    maxAge: '7d'
  }));

  app.post('/api/snmp/trap', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const headerSecret = String(req.headers['x-snmp-secret'] || body.secret || '').trim();
      const envSecret = String(process.env.SNMP_TRAP_WEBHOOK_SECRET || '').trim();
      if (envSecret && headerSecret !== envSecret) {
        return res.status(403).json({ ok: false, error: 'Akses ditolak: SNMP webhook secret tidak valid.' });
      }
      if (!body.sourceIp && req.ip) {
        body.sourceIp = String(req.ip).replace(/^::ffff:/, '');
      }
      const result = await runtime.callRpc('apiReceiveSnmpTrapWebhook_', [body, headerSecret]);
      res.json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'SNMP Trap ingestion error').replace(/^Error:\s*/i, '')
      });
    }
  });

  app.post('/api/snmp/poll', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const headerSecret = String(req.headers['x-snmp-secret'] || body.secret || '').trim();
      const envSecret = String(process.env.SNMP_TRAP_WEBHOOK_SECRET || '').trim();
      if (envSecret && headerSecret !== envSecret) {
        return res.status(403).json({ ok: false, error: 'Akses ditolak: SNMP webhook secret tidak valid.' });
      }
      const result = await runtime.callRpc('apiIngestSnmpPollSnapshot_', [body, headerSecret]);
      res.json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'SNMP Poll ingestion error').replace(/^Error:\s*/i, '')
      });
    }
  });

  app.post('/api/ipam/discovery', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const headerSecret = String(req.headers['x-snmp-secret'] || body.secret || '').trim();
      const envSecret = String(process.env.SNMP_TRAP_WEBHOOK_SECRET || '').trim();
      if (envSecret && headerSecret !== envSecret) {
        return res.status(403).json({ ok: false, error: 'Akses ditolak: secret discovery tidak valid.' });
      }
      const result = await runtime.callRpc('apiIngestIpamDiscoverySnapshot_', [body, headerSecret]);
      res.json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'IPAM discovery ingestion error').replace(/^Error:\s*/i, '')
      });
    }
  });

  // PRD-CIS-IPAM-001 Section 7.1: Lightweight REST API v1 for NOC Scripts, Bots & Monitoring Integrations
  async function withIpamRestAuth(req, res, handler, successStatus = 200) {
    let ephemeralToken = '';
    try {
      const authHeader = String(req.headers.authorization || '').trim();
      let token = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : String(req.headers['x-session-token'] || '').trim();
      const apiKey = String(req.headers['x-api-key'] || '').trim();
      const configuredApiKey = String(process.env.IPAM_API_KEY || '').trim();

      if (!token && configuredApiKey && apiKey && apiKey === configuredApiKey) {
        const sb = runtime.sandbox;
        const users = sb.readObjects_(sb.DB.USERS) || [];
        const activeAdmin = users.find(u => sb.clean_(u.STATUS).toLowerCase() === 'active' && sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN) ||
          users.find(u => sb.clean_(u.STATUS).toLowerCase() === 'active' && sb.clean_(u.ROLE) === sb.ROLES.ADMIN);
        if (!activeAdmin) {
          return res.status(401).json({ ok: false, error: 'Tidak ada akun admin aktif untuk API Key.' });
        }
        ephemeralToken = sb.createSessionForUser_(activeAdmin);
        token = ephemeralToken;
      }
      if (!token) {
        return res.status(401).json({ ok: false, error: 'Sesi tidak valid. Sertakan header Authorization: Bearer <token> atau X-API-Key.' });
      }
      const result = await handler(token);
      return res.status(successStatus).json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      return res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'IPAM REST API error').replace(/^Error:\s*/i, '')
      });
    } finally {
      if (ephemeralToken) {
        try {
          runtime.sandbox.CacheService.getScriptCache().remove('SESSION_' + ephemeralToken);
        } catch (_e) {}
      }
    }
  }

  app.get('/api/v1/ipam/dashboard', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGetIpamOverview', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      role: req.query.role || '',
      search: req.query.search || ''
    }])
  ));

  app.get('/api/v1/ipam/search', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiLookupIpam', [token, String(req.query.q || req.query.search || '')])
  ));

  app.get('/api/v1/ipam/prefixes', (req, res) => withIpamRestAuth(req, res, async token => {
    const ov = await runtime.callRpc('apiGetIpamOverview', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      role: req.query.role || '',
      search: req.query.search || ''
    }]);
    return { summary: ov.summary, entityCounts: ov.entityCounts, prefixes: ov.subnets };
  }));

  app.post('/api/v1/ipam/prefixes', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiSaveIpamSubnet', [token, req.body || {}]), 201
  ));

  app.delete('/api/v1/ipam/prefixes/:id', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiDeleteIpamSubnet', [token, req.params.id, req.query.force === 'true'])
  ));

  app.get('/api/v1/ipam/prefixes/:id/grid', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGetIpamSubnetDetail', [token, req.params.id])
  ));

  app.post('/api/v1/ipam/prefixes/:id/split', (req, res) => withIpamRestAuth(req, res, token => {
    const body = req.body || {};
    return runtime.callRpc('apiSplitIpamSubnet', [token, req.params.id, body.targetPrefixLen || body.prefixLen || 29, body]);
  }, 201));

  app.post('/api/v1/ipam/prefixes/merge', (req, res) => withIpamRestAuth(req, res, token => {
    const body = req.body || {};
    return runtime.callRpc('apiMergeIpamSubnets', [token, body.subnetIdA, body.subnetIdB, body.ticketNo || '']);
  }));

  app.get('/api/v1/ipam/smart-find', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiSmartFindFreeBlocks', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      dcId: req.query.dcId || '',
      prefixLen: parseInt(req.query.prefixLen || req.query.size || '29', 10),
      limit: parseInt(req.query.limit || '5', 10)
    }])
  ));

  app.post('/api/v1/ipam/assign', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiSaveIpamAddress', [token, req.body || {}]), 201
  ));

  app.post('/api/v1/ipam/addresses/:id/reclaim', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiReclaimIpamRecord', [token, Object.assign({}, req.body || {}, { recordType: 'ADDRESS', recordId: req.params.id })])
  ));

  app.post('/api/v1/ipam/prefixes/:id/reclaim', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiReclaimIpamRecord', [token, Object.assign({}, req.body || {}, { recordType: 'SUBNET', recordId: req.params.id })])
  ));

  app.get('/api/v1/ipam/addresses/:id/config-snippet', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGenerateIpamConfigSnippet', [token, {
      recordType: 'ADDRESS',
      recordId: req.params.id,
      vendor: req.query.vendor || 'mikrotik',
      interfaceName: req.query.interfaceName || '',
      vlanId: req.query.vlanId || ''
    }])
  ));

  app.get('/api/v1/ipam/prefixes/:id/config-snippet', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGenerateIpamConfigSnippet', [token, {
      recordType: 'SUBNET',
      recordId: req.params.id,
      vendor: req.query.vendor || 'mikrotik',
      interfaceName: req.query.interfaceName || '',
      vlanId: req.query.vlanId || ''
    }])
  ));

  app.get('/api/v1/ipam/audit-logs', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGetIpamAuditLogs', [token, {
      search: req.query.search || req.query.q || '',
      limit: parseInt(req.query.limit || '100', 10)
    }])
  ));

  app.post('/api/v1/ipam/normalize-entities', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiNormalizeIpamEntities', [token, req.body || { createAggregates: true }])
  ));

  app.get('/api/v1/ipam/slash-analytics', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGetIpamSlashAnalytics', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      dcId: req.query.dcId || '',
      prefixLen: req.query.prefixLen || req.query.slash || '',
      source: req.query.source || '',
      search: req.query.search || req.query.q || ''
    }])
  ));

  app.post('/api/v1/ipam/consolidate-clusters', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiConsolidateIpamHostClusters', [token, req.body || {}])
  ));

  app.get('/api/v1/ipam/availability', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiGetIpamFreeAvailability', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      regionCode: req.query.regionCode || req.query.region || '',
      dcId: req.query.dcId || '',
      vrf: req.query.vrf || '',
      prefixLen: parseInt(req.query.prefixLen || req.query.slash || '29', 10),
      quantity: parseInt(req.query.quantity || '1', 10),
      candidateLimit: parseInt(req.query.limit || '12', 10),
      strategy: req.query.strategy || 'best-fit'
    }])
  ));

  app.post('/api/v1/ipam/provision', (req, res) => withIpamRestAuth(req, res, token =>
    runtime.callRpc('apiProvisionFreeIpBlocks', [token, req.body || {}]), 201
  ));

  app.post('/api/rpc', async (req, res) => {
    const fn = req.body && req.body.fn;
    const args = req.body && Array.isArray(req.body.args) ? req.body.args : [];
    try {
      const result = await runtime.callRpc(fn, args);
      res.json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'Internal server error').replace(/^Error:\s*/i, '')
      });
    }
  });

  app.get('/', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(cachedHtml);
  });

  return app;
}

async function startServer() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME || 'wizehub_cis',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
    enableKeepAlive: true
  });

  const runtime = new WizeHubRuntime(pool);
  await runtime.init({
    migrate: process.env.AUTO_MIGRATE !== 'false',
    includeLocalFiles: process.env.ALLOW_LOCAL_SEEDS === 'true'
  });

  let snmpReceiver = null;
  if (process.env.SNMP_TRAP_ENABLED !== 'false') {
    const snmpHost = process.env.SNMP_TRAP_HOST || '0.0.0.0';
    const snmpPort = Number(process.env.SNMP_TRAP_PORT || 1162);
    snmpReceiver = new SnmpTrapReceiver(runtime, { host: snmpHost, port: snmpPort });
    try {
      const bound = await snmpReceiver.start();
      console.log(`[WizeHub SNMP] UDP Trap Listener active on ${bound.host}:${bound.port}`);
    } catch (snmpErr) {
      console.warn(`[WizeHub SNMP] Unable to bind UDP ${snmpHost}:${snmpPort} (${snmpErr.message}). HTTP webhook /api/snmp/trap remains active.`);
    }
  }

  let snmpPoller = null;
  if (process.env.SNMP_POLL_ENABLED !== 'false') {
    snmpPoller = new SnmpPoller(runtime, {
      port: Number(process.env.SNMP_POLL_PORT || 161),
      intervalMs: Number(process.env.SNMP_POLL_INTERVAL_SECONDS || 60) * 1000,
      timeoutMs: Number(process.env.SNMP_POLL_TIMEOUT_MS || 2500)
    });
    runtime.setSnmpPoller(snmpPoller);
    snmpPoller.start({ pollOnStart: process.env.SNMP_POLL_ON_START !== 'false' });
    console.log(`[WizeHub SNMP] Active Poller enabled (UDP :${snmpPoller.port}, every ${Math.round(snmpPoller.intervalMs / 1000)}s)`);
  }

  const ipamScanner = new IpamScanner(runtime, {
    snmpPort: Number(process.env.SNMP_POLL_PORT || 161),
    snmpTimeoutMs: Number(process.env.SNMP_POLL_TIMEOUT_MS || 2000),
    enablePing: process.env.IPAM_PING_ENABLED !== 'false'
  });
  runtime.setIpamScanner(ipamScanner);

  const app = createApp(runtime, pool, { snmpReceiver, snmpPoller, ipamScanner });
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);

  const server = app.listen(port, host, () => {
    console.log(`[WizeHub CIS] Node.js + MySQL server listening on http://${host}:${port}`);
  });

  const shutdown = async signal => {
    console.log(`[WizeHub CIS] ${signal} received, shutting down gracefully...`);
    if (snmpPoller) {
      try { snmpPoller.stop(); } catch (e) {}
    }
    if (snmpReceiver) {
      try { await snmpReceiver.stop(); } catch (e) {}
    }
    server.close(async () => {
      try { await pool.end(); } catch (e) {}
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  startServer().catch(err => {
    console.error('[WizeHub CIS] Failed to start:', err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer, mapErrorStatus };
