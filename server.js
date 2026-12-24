require('dotenv').config();
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('./lib/gasRuntime');
const { buildSplitWebBundle } = require('./lib/htmlRenderer');
const { SnmpTrapReceiver } = require('./lib/snmpTrapReceiver');
const { SnmpPoller } = require('./lib/snmpPoller');
const { IpamScanner } = require('./lib/ipamScanner');
const { LiveEventBus } = require('./lib/liveEventBus');
const { mountRestApiV1 } = require('./lib/restApiV1');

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
  const liveEventBus = opts.liveEventBus || (runtime && runtime.eventBus) || new LiveEventBus();
  if (runtime && !runtime.eventBus && typeof runtime.setEventBus === 'function') {
    runtime.setEventBus(liveEventBus);
  }
  const app = express();
  app.liveEventBus = liveEventBus;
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
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Session-Token');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  const webBundle = buildSplitWebBundle(rootDir);

  // Sliding-window per-IP rate limiter for /api/rpc (protects login & prevents runaway client floods)
  const rpcRateBuckets = new Map();
  function checkRpcRateLimit(bucketKey, limitPerMin) {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const limit = Math.max(5, Number(limitPerMin) || 600);
    if (rpcRateBuckets.size > 4000) {
      for (const [k, arr] of rpcRateBuckets.entries()) {
        if (!arr.length || (now - arr[arr.length - 1]) > windowMs) rpcRateBuckets.delete(k);
      }
    }
    let hits = rpcRateBuckets.get(bucketKey);
    if (!hits) { hits = []; rpcRateBuckets.set(bucketKey, hits); }
    while (hits.length && (now - hits[0]) > windowMs) hits.shift();
    if (hits.length >= limit) {
      const resetSec = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
      return { allowed: false, limit, remaining: 0, resetSec };
    }
    hits.push(now);
    return { allowed: true, limit, remaining: Math.max(0, limit - hits.length), resetSec: 60 };
  }

  function extractReqIp(req) {
    const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
    return (xff || String(req.ip || (req.socket && req.socket.remoteAddress) || '')).replace(/^::ffff:/, '') || 'unknown';
  }

  function sendPrecompressedAsset(req, res, contentType, rawBuf, gzBuf, etag) {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', `"${etag}"`);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === `"${etag}"`) {
      return res.status(304).end();
    }
    if (/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(gzBuf);
    }
    res.send(rawBuf);
  }

  function sendJsonCompressed(req, res, payload, statusCode = 200) {
    const raw = JSON.stringify(payload);
    const ae = String((req.headers && req.headers['accept-encoding']) || '');
    if (raw.length >= 2048 && /\bgzip\b/i.test(ae)) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Vary', 'Accept-Encoding');
      zlib.gzip(raw, { level: 4 }, (err, gz) => {
        if (err || res.headersSent) {
          if (!res.headersSent) res.status(statusCode).send(raw);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.status(statusCode).send(gz);
      });
      return;
    }
    res.status(statusCode).json(payload);
  }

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
        ipamScanner: ipamScanner ? ipamScanner.getStatus() : { enabled: false },
        liveSse: liveEventBus ? liveEventBus.getStatus() : { enabled: false, clients: 0 }
      });
    } catch (err) {
      res.status(503).json({ ok: false, error: err.message });
    }
  });

  app.get(webBundle.cssUrl, (req, res) => {
    sendPrecompressedAsset(req, res, 'text/css; charset=utf-8', webBundle.cssBuf, webBundle.cssGzip, webBundle.cssHash);
  });

  app.get(webBundle.jsUrl, (req, res) => {
    sendPrecompressedAsset(req, res, 'application/javascript; charset=utf-8', webBundle.jsBuf, webBundle.jsGzip, webBundle.jsHash);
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

  // Mount Real-Time NOC & Session Live Event Stream (Server-Sent Events)
  app.get('/api/events/stream', (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || '').trim();
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      const token = String((req.query && req.query.token) || req.headers['x-session-token'] || bearerToken || '').trim();
      const ctx = token && runtime && runtime.sandbox && typeof runtime.sandbox.getSessionContextByToken_ === 'function'
        ? runtime.sandbox.getSessionContextByToken_(token)
        : null;
      if (!ctx || !ctx.user || !ctx.session) {
        return res.status(401).json({ ok: false, error: 'Sesi tidak valid atau kedaluwarsa untuk Live Stream.' });
      }
      liveEventBus.addClient(req, res, {
        userId: ctx.user.USER_ID,
        email: ctx.user.EMAIL,
        sessionId: ctx.session.sessionId
      });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: err && err.message ? err.message : 'SSE initialization error' });
      }
    }
  });

  // Mount External Integration REST API Gateway v1 (/api/v1/* + /api/v1/openapi.json)
  mountRestApiV1(app, runtime, mapErrorStatus);

  app.post('/api/rpc', async (req, res) => {
    const fn = req.body && req.body.fn;
    const args = req.body && Array.isArray(req.body.args) ? req.body.args : [];
    const clientIp = extractReqIp(req);
    const userAgent = String((req.headers && req.headers['user-agent']) || '').slice(0, 300);
    const generalLimit = Number(opts.rpcRateLimitPerMin || process.env.RPC_RATE_LIMIT_PER_MIN || 600);
    const rlGen = checkRpcRateLimit('rpc:' + clientIp, generalLimit);
    if (!rlGen.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Terlalu banyak permintaan dari IP Anda. Coba lagi dalam ${rlGen.resetSec} detik.`
      });
    }
    if (fn === 'apiLogin' || fn === 'apiBootstrapSuperAdmin') {
      const loginLimit = Number(opts.loginRateLimitPerMin || process.env.LOGIN_RATE_LIMIT_PER_MIN || 30);
      const rlLogin = checkRpcRateLimit('login:' + clientIp, loginLimit);
      if (!rlLogin.allowed) {
        return res.status(429).json({
          ok: false,
          error: `Terlalu banyak percobaan login dari IP Anda. Coba lagi dalam ${rlLogin.resetSec} detik.`
        });
      }
    }
    try {
      let rpcArgs = args;
      if (fn === 'apiLogin') {
        rpcArgs = args.slice();
        const existingOpts = (rpcArgs[2] && typeof rpcArgs[2] === 'object') ? rpcArgs[2] : {};
        rpcArgs[2] = Object.assign({}, existingOpts, { clientIp, userAgent });
      } else if (fn === 'apiBootstrapSuperAdmin') {
        rpcArgs = args.slice();
        const existingPayload = (rpcArgs[0] && typeof rpcArgs[0] === 'object') ? rpcArgs[0] : {};
        rpcArgs[0] = Object.assign({}, existingPayload, { clientIp, userAgent });
      }
      const result = await runtime.callRpc(fn, rpcArgs);
      sendJsonCompressed(req, res, { ok: true, result }, 200);
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'Internal server error').replace(/^Error:\s*/i, '')
      });
    }
  });

  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Accept-Encoding');
    if (/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(webBundle.htmlGzip);
    }
    res.send(webBundle.htmlBuf);
  });

  return app;
}

function configureServerTimeouts(server) {
  if (!server) return server;
  // Harus lebih besar dari keepalive_timeout Nginx (default 65s) untuk mencegah race HTTP 502 Bad Gateway
  const keepAliveMs = Number(process.env.HTTP_KEEPALIVE_TIMEOUT_MS || 75000);
  const headersMs = Math.max(keepAliveMs + 5000, Number(process.env.HTTP_HEADERS_TIMEOUT_MS || 80000));
  const requestMs = Number(process.env.HTTP_REQUEST_TIMEOUT_MS || 300000);
  server.keepAliveTimeout = keepAliveMs;
  server.headersTimeout = headersMs;
  if ('requestTimeout' in server) server.requestTimeout = requestMs;
  if (typeof server.setTimeout === 'function') server.setTimeout(requestMs);
  return server;
}

async function startServer() {
  process.on('unhandledRejection', reason => {
    console.error('[WizeHub CIS] Unhandled Promise Rejection (guarded):', reason && reason.stack ? reason.stack : reason);
  });
  process.on('uncaughtException', err => {
    console.error('[WizeHub CIS] Uncaught Exception (guarded):', err && err.stack ? err.stack : err);
  });

  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME || 'wizehub_cis',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 15000),
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000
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
  if (process.env.SNMP_POLL_ENABLED !== 'false') {
    ipamScanner.startRouterSync({
      intervalMs: Number(process.env.ROUTER_SYNC_INTERVAL_SECONDS || 120) * 1000,
      syncOnStart: process.env.SNMP_POLL_ON_START !== 'false'
    });
  }

  let dailySchedulerTimer = null;
  if (String(process.env.ENABLE_SCHEDULER || 'true').toLowerCase() !== 'false') {
    const runDailyJob = () => {
      runtime.runScheduledMaintenance().catch(err => {
        console.warn('[WizeHub Scheduler] Maintenance job error:', err && err.message ? err.message : err);
      });
    };
    const intervalMs = Math.max(60 * 60 * 1000, Number(process.env.SCHEDULER_CHECK_INTERVAL_MINUTES || 60) * 60 * 1000);
    setTimeout(runDailyJob, 45000).unref();
    dailySchedulerTimer = setInterval(runDailyJob, intervalMs);
    dailySchedulerTimer.unref();
    console.log(`[WizeHub Scheduler] Daily validation, VLAN expiry, retention & SMTP digest active (check every ${Math.round(intervalMs / 60000)}m)`);
  }

  const liveEventBus = new LiveEventBus();
  runtime.setEventBus(liveEventBus);
  const app = createApp(runtime, pool, { snmpReceiver, snmpPoller, ipamScanner, liveEventBus });
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);

  const server = app.listen(port, host, () => {
    console.log(`[WizeHub CIS] Node.js + MySQL server listening on http://${host}:${port}`);
  });
  configureServerTimeouts(server);

  const shutdown = async signal => {
    console.log(`[WizeHub CIS] ${signal} received, shutting down gracefully...`);
    if (dailySchedulerTimer) {
      try { clearInterval(dailySchedulerTimer); } catch (e) {}
    }
    if (snmpPoller) {
      try { snmpPoller.stop(); } catch (e) {}
    }
    if (ipamScanner) {
      try { ipamScanner.stop(); } catch (e) {}
    }
    if (snmpReceiver) {
      try { await snmpReceiver.stop(); } catch (e) {}
    }
    if (liveEventBus) {
      try { liveEventBus.closeAll(); } catch (e) {}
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

module.exports = { createApp, startServer, mapErrorStatus, configureServerTimeouts };
