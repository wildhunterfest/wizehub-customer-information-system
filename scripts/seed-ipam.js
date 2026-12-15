require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const opts = {
    filePath: '',
    dryRun: false,
    reconcileOnly: false,
    syncCis: false,
    normalizeEntities: false,
    consolidateClusters: false
  };
  for (const arg of args) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--reconcile-only') opts.reconcileOnly = true;
    else if (arg === '--sync-cis') opts.syncCis = true;
    else if (arg === '--normalize-entities') opts.normalizeEntities = true;
    else if (arg === '--consolidate-clusters') opts.consolidateClusters = true;
    else if (!arg.startsWith('--') && !opts.filePath) opts.filePath = arg;
  }
  return opts;
}

function resolveCliAdminUser(runtime) {
  const sb = runtime.sandbox;
  const users = sb.readObjects_(sb.DB.USERS) || [];
  const activeWithPass = users.filter(u =>
    sb.clean_(u.STATUS).toLowerCase() === 'active' &&
    sb.clean_(u.PASSWORD_HASH) !== '' &&
    sb.clean_(u.PASSWORD_SALT) !== ''
  );
  const superAdmin = activeWithPass.find(u => sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN);
  if (superAdmin) return superAdmin;
  const admin = activeWithPass.find(u => sb.clean_(u.ROLE) === sb.ROLES.ADMIN);
  if (admin) return admin;
  if (activeWithPass.length) return activeWithPass[0];
  throw new Error('Tidak ada akun admin aktif di tabel USERS. Login / bootstrap Super Admin terlebih dahulu.');
}

function buildPayloadFromFile(filePath) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error('File tidak ditemukan: ' + absPath);
  }
  const ext = path.extname(absPath).toLowerCase();
  if (ext === '.xlsx') {
    return {
      xlsxBase64: fs.readFileSync(absPath).toString('base64'),
      filename: path.basename(absPath)
    };
  }
  const csvText = fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '');
  return { csvText, filename: path.basename(absPath) };
}

async function seedIpamWithRuntime(runtime, opts = {}) {
  const sb = runtime.sandbox;
  const adminUser = resolveCliAdminUser(runtime);
  const token = sb.createSessionForUser_(adminUser);
  const summary = {
    actor: sb.clean_(adminUser.EMAIL || adminUser.NAME),
    dryRun: !!opts.dryRun,
    importResult: null,
    reconcileResult: null,
    syncCisResult: null,
    normalizeResult: null,
    consolidateResult: null
  };

  try {
    if (opts.filePath) {
      const payload = buildPayloadFromFile(opts.filePath);
      if (opts.dryRun) {
        summary.importResult = await runtime.callRpc('apiPreviewIpamImport', [token, payload]);
      } else {
        summary.importResult = await runtime.callRpc('apiCommitIpamImport', [
          token,
          payload,
          { autoCreateParentSubnet: true }
        ]);
      }
    }

    if (opts.reconcileOnly && !opts.dryRun) {
      summary.reconcileResult = await runtime.callRpc('apiReconcileIpamClients', [token]);
    }

    if (opts.syncCis && !opts.dryRun) {
      summary.syncCisResult = await runtime.callRpc('apiSyncIpamFromCis', [token]);
    }

    if (opts.normalizeEntities && !opts.dryRun) {
      summary.normalizeResult = await runtime.callRpc('apiNormalizeIpamEntities', [token, { createAggregates: true }]);
    }

    if (opts.consolidateClusters && !opts.dryRun) {
      summary.consolidateResult = await runtime.callRpc('apiConsolidateIpamHostClusters', [token, {}]);
    }

    return summary;
  } finally {
    try {
      await runtime.store.enqueue(async () => {
        sb.CacheService.getScriptCache().remove('SESSION_' + token);
        await runtime.store.flushDirty();
      });
    } catch (e) {}
  }
}

async function main() {
  const opts = parseCliArgs(process.argv);
  if (!opts.filePath && !opts.reconcileOnly && !opts.syncCis && !opts.normalizeEntities && !opts.consolidateClusters) {
    console.log('Penggunaan:');
    console.log('  node scripts/seed-ipam.js <path-ke-file.xlsx-atau-.csv> [--dry-run] [--sync-cis] [--normalize-entities] [--consolidate-clusters]');
    console.log('  node scripts/seed-ipam.js --reconcile-only [--sync-cis] [--normalize-entities] [--consolidate-clusters]');
    console.log('  node scripts/seed-ipam.js --normalize-entities --consolidate-clusters');
    process.exit(1);
  }

  const dbName = process.env.DB_NAME || 'wizehub_cis';
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 5)
  });

  try {
    console.log(`[ipam:seed] Menghubungkan ke MySQL database "${dbName}"...`);
    const tInit = Date.now();
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });
    console.log(`[ipam:seed] Database dimuat (${Date.now() - tInit} ms). Memproses & mencocokkan ke Master Pelanggan CIS...`);

    const t0 = Date.now();
    const out = await seedIpamWithRuntime(runtime, opts);
    const elapsed = Date.now() - t0;

    if (out.importResult) {
      const r = out.importResult;
      if (opts.dryRun) {
        console.log(`[ipam:seed] DRY-RUN selesai (${elapsed} ms): ${r.totalRows} baris (${r.subnetRows} subnet, ${r.addressRows} host, ${r.invalidCount} invalid).`);
        console.log(`            Cocok CIS otomatis: ${r.matchedCount} | Perlu konfirmasi: ${r.reviewCount} | Belum di CIS: ${r.unmatchedCount} | Infra/Free: ${r.infraCount}`);
      } else {
        console.log(`[ipam:seed] ${r.message} (${elapsed} ms)`);
        console.log(`            Subnets: +${r.subnetsInserted} baru (${r.subnetsUpdated} update) | IP Host: +${r.addressesInserted} baru (${r.addressesUpdated} update)`);
        console.log(`            Auto-Match CIS: ${r.matchedCount} | Review: ${r.reviewCount} | Belum di CIS: ${r.unmatchedCount} | Password Disanitasi: ${r.redactedCredentials || 0}`);
      }
      if (r.sheetsRead && r.sheetsRead.length) {
        console.log(`            Sheets (${r.sheetsRead.length}): ${r.sheetsRead.join(', ')}`);
      }
    }

    if (out.reconcileResult) {
      console.log(`[ipam:seed] Rekonsiliasi CIS: ${out.reconcileResult.message}`);
    }
    if (out.syncCisResult) {
      console.log(`[ipam:seed] Sync CIS & Switch: ${out.syncCisResult.message}`);
    }
    if (out.normalizeResult) {
      console.log(`[ipam:seed] Normalisasi Multi-Entity: ${out.normalizeResult.message}`);
    }
    if (out.consolidateResult) {
      console.log(`[ipam:seed] Klasifikasi Cluster Host: ${out.consolidateResult.message}`);
    }

    if (!opts.dryRun) {
      console.log('[ipam:seed] Selesai tersimpan langsung ke MySQL. Jalankan "supervisorctl restart customer-app" agar cache server live langsung memuat data terbaru.');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[ipam:seed] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { seedIpamWithRuntime, parseCliArgs };
