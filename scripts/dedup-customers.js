/******************************************************
 * SCRIPTS/DEDUP-CUSTOMERS.JS
 * Audit & konsolidasi duplikat pelanggan langsung pada
 * database MySQL WizeHub CIS (lossless FK cascade).
 *
 * Penggunaan:
 *   node scripts/dedup-customers.js --dry-run   (default: audit saja, tanpa ubah DB)
 *   node scripts/dedup-customers.js --apply     (gabung semua duplikat & simpan ke MySQL)
 ******************************************************/

require('dotenv').config();
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

function parseArgs(argv) {
  const args = argv.slice(2);
  const apply = args.includes('--apply');
  const limitIdx = args.indexOf('--limit');
  const showLimit = (limitIdx !== -1 && args[limitIdx + 1]) ? Math.max(1, parseInt(args[limitIdx + 1], 10) || 30) : 30;
  return { apply, dryRun: !apply, showLimit };
}

function resolveCliAdminUser(runtime) {
  const sb = runtime.sandbox;
  const users = sb.readObjects_(sb.DB.USERS) || [];
  const activeWithPass = users.filter(u =>
    sb.clean_(u.STATUS).toLowerCase() === 'active' &&
    sb.clean_(u.PASSWORD_HASH) !== '' &&
    sb.clean_(u.PASSWORD_SALT) !== ''
  );
  return activeWithPass.find(u => sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN) ||
    activeWithPass.find(u => sb.clean_(u.ROLE) === sb.ROLES.ADMIN) ||
    activeWithPass[0] ||
    users.find(u => sb.clean_(u.STATUS).toLowerCase() === 'active');
}

async function dedupCustomersWithRuntime(runtime, opts = {}) {
  const sb = runtime.sandbox;
  const adminUser = resolveCliAdminUser(runtime);
  if (!adminUser) {
    throw new Error('Tidak ada akun admin aktif di tabel USERS.');
  }
  const token = sb.createSessionForUser_(adminUser);
  try {
    const auditBefore = await runtime.callRpc('apiAuditCustomerDuplicates', [token]);
    let mergeResult = null;
    const needsWork = (auditBefore.summary.duplicateClusters > 0) ||
      ((auditBefore.summary.misclassifiedSplitPaymentSites || 0) > 0);
    if (opts.apply && needsWork) {
      mergeResult = await runtime.callRpc('apiConsolidateCustomerDuplicates', [token, { skipValidation: false, reclassifySplitSites: true }]);
    }
    return {
      actor: sb.clean_(adminUser.EMAIL || adminUser.NAME),
      auditBefore,
      mergeResult
    };
  } finally {
    try {
      sb.CacheService.getScriptCache().remove('SESSION_' + token);
    } catch (_e) {}
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  const dbName = process.env.DB_NAME || 'customer_app';
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_LIMIT || 6)
  });

  try {
    console.log(`[cis:dedup] Menghubungkan ke MySQL database "${dbName}"...`);
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });

    const out = await dedupCustomersWithRuntime(runtime, opts);
    const sum = out.auditBefore.summary;
    const clusters = out.auditBefore.clusters || [];
    const splitGroups = out.auditBefore.splitPaymentSites || [];
    const reviews = out.auditBefore.reviewClusters || [];

    console.log(`[cis:dedup] Audit selesai: ${sum.totalActiveCustomers} pelanggan aktif | ${sum.duplicateClusters} klaster duplikat (${sum.excessDuplicateRecords} CUSTOMER_ID ganda berlebih) -> ${sum.uniqueCustomersAfterDedup} pelanggan unik pasca-merge.`);
    console.log(`            Rincian klaster: ID_PELANGGAN identik=${sum.byExactExternalId}, Nama/Kontak sama=${sum.byNameAndContact}, Split Payment salah masuk Bundling=${sum.misclassifiedSplitPaymentSites || 0} baris (${sum.misclassifiedSplitPaymentCustomers || 0} pelanggan), Tinjauan manual (ID beda)=${sum.manualReviewClusters}`);

    if (clusters.length > 0) {
      const preview = clusters.slice(0, opts.showLimit);
      console.log(`\nDaftar klaster duplikat (menampilkan ${preview.length} dari ${clusters.length}):`);
      preview.forEach((cl, idx) => {
        const dupIds = cl.duplicates.map(d => d.customerId).join(', ');
        console.log(`  ${idx + 1}. ${cl.companyName}${cl.externalId ? ' [' + cl.externalId + ']' : ''} (${cl.sourceSheet || 'Portal'}) -> Master: ${cl.recommendedMasterId} | Merge: ${dupIds}`);
      });
    }

    if (splitGroups.length > 0) {
      const spPrev = splitGroups.slice(0, opts.showLimit);
      console.log(`\nDaftar Split Payment yang salah masuk Multi-Site Bundling (menampilkan ${spPrev.length} dari ${splitGroups.length}):`);
      spPrev.forEach((sg, idx) => {
        const compDesc = (sg.components || []).map(c => `${c.detectedMethod}${c.detectedPartnerProduct ? '(' + c.detectedPartnerProduct + ')' : ''} ${c.priceExcPpn}`).join(' + ');
        console.log(`  ${idx + 1}. ${sg.customerId} · ${sg.companyName} [Site: ${sg.siteName || '-'}] -> ${compDesc}`);
      });
    }

    if (reviews.length > 0) {
      console.log(`\nCatatan tinjauan manual (${reviews.length} grup nama sama dengan ID_PELANGGAN berbeda — TIDAK digabung otomatis):`);
      reviews.slice(0, 15).forEach((rv, idx) => {
        console.log(`  ${idx + 1}. ${rv.normalizedName}: ${rv.externalIds.join(' vs ')}`);
      });
    }

    if (opts.dryRun) {
      console.log('\n[cis:dedup] Mode DRY-RUN (tidak ada perubahan ditulis ke database).');
      if (clusters.length > 0 || splitGroups.length > 0) {
        console.log('            Jalankan "node scripts/dedup-customers.js --apply" untuk menggabungkan duplikat & memindahkan Split Payment dari Bundling secara lossless.');
      }
    } else if (out.mergeResult) {
      const mr = out.mergeResult;
      console.log(`\n[cis:dedup] ${mr.message}`);
      console.log(`            Sisa klaster duplikat: ${mr.remainingDuplicates} | Sisa Split Payment di Bundling: ${mr.remainingSplitPaymentSites || 0}`);
      console.log('            Jalankan "supervisorctl restart customer-app" agar cache server live langsung diperbarui.');
    } else {
      console.log('\n[cis:dedup] Database sudah bersih — 0 klaster duplikat & 0 salah klasifikasi Split Payment.');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[cis:dedup] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { dedupCustomersWithRuntime, parseArgs };
