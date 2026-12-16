/******************************************************
 * SCRIPTS/AUDIT-TECHNICAL-MISMATCH.JS
 * Audit lintas-cek Identitas & ERP terhadap field Layanan &
 * Teknis langsung pada database MySQL WizeHub CIS, serta
 * pengosongan aman untuk field teknis yang tidak sesuai.
 *
 * Penggunaan:
 *   node scripts/audit-technical-mismatch.js --dry-run             (default: audit saja, tanpa ubah DB)
 *   node scripts/audit-technical-mismatch.js --apply               (kosongkan field teknis HIGH confidence)
 *   node scripts/audit-technical-mismatch.js --apply --customer=CUS-0123
 *   node scripts/audit-technical-mismatch.js --dry-run --limit=100
 *   node scripts/audit-technical-mismatch.js --dry-run --json
 ******************************************************/

require('dotenv').config();
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

function parseArgs(argv) {
  const args = argv.slice(2);
  const apply = args.includes('--apply');
  const includeMedium = args.includes('--include-medium');
  const asJson = args.includes('--json');

  let customerId = '';
  let showLimit = 50;
  let confidence = 'ALL';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--customer=')) customerId = a.slice('--customer='.length).trim();
    else if (a === '--customer' && args[i + 1]) customerId = String(args[++i]).trim();
    else if (a.startsWith('--limit=')) showLimit = Math.max(1, parseInt(a.slice('--limit='.length), 10) || 50);
    else if (a === '--limit' && args[i + 1]) showLimit = Math.max(1, parseInt(args[++i], 10) || 50);
    else if (a.startsWith('--confidence=')) confidence = a.slice('--confidence='.length).trim().toUpperCase();
    else if (a === '--confidence' && args[i + 1]) confidence = String(args[++i]).trim().toUpperCase();
  }

  return { apply, dryRun: !apply, includeMedium, customerId, showLimit, confidence, asJson };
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

async function auditTechnicalMismatchWithRuntime(runtime, opts = {}) {
  const sb = runtime.sandbox;
  const adminUser = resolveCliAdminUser(runtime);
  if (!adminUser) {
    throw new Error('Tidak ada akun admin aktif di tabel USERS.');
  }
  const token = sb.createSessionForUser_(adminUser);
  try {
    const auditBefore = await runtime.callRpc('apiAuditTechnicalMismatches', [token, {
      confidence: opts.confidence || 'ALL'
    }]);
    let clearResult = null;
    const hasWork = opts.customerId
      ? auditBefore.items.some(it => it.customerId === opts.customerId && it.fieldsToClear.length > 0)
      : ((auditBefore.summary.highConfidence > 0) ||
         (opts.includeMedium && auditBefore.summary.mediumConfidence > 0) ||
         (auditBefore.summary.mismatchedSiteRows > 0));

    if (opts.apply && hasWork) {
      clearResult = await runtime.callRpc('apiClearMismatchedTechnicalFields', [token, {
        customerId: opts.customerId || '',
        includeMedium: !!opts.includeMedium,
        clearSiteRows: true,
        skipValidation: false
      }]);
    }

    return {
      actor: sb.clean_(adminUser.EMAIL || adminUser.NAME),
      auditBefore,
      clearResult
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
    if (!opts.asJson) {
      console.log(`[cis:tech-audit] Menghubungkan ke MySQL database "${dbName}"...`);
    }
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });

    const out = await auditTechnicalMismatchWithRuntime(runtime, opts);

    if (opts.asJson) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const sum = out.auditBefore.summary || {};
    let items = out.auditBefore.items || [];
    if (opts.customerId) {
      items = items.filter(it => it.customerId === opts.customerId);
    }
    const mismatchedSites = out.auditBefore.mismatchedSites || [];

    console.log(`[cis:tech-audit] Audit selesai: ${sum.totalActiveCustomers} pelanggan aktif | Total temuan=${sum.totalMismatched} (HIGH=${sum.highConfidence}, MEDIUM=${sum.mediumConfidence}, LOW=${sum.lowConfidence}) | Site bermasalah=${sum.mismatchedSiteRows} | OLT terpetakan=${sum.learnedOltRegions}.`);

    if (items.length > 0) {
      const preview = items.slice(0, opts.showLimit);
      console.log(`\nDaftar ketidaksesuaian Identitas ERP vs Layanan & Teknis (menampilkan ${preview.length} dari ${items.length}):`);
      preview.forEach((it, idx) => {
        const erp = it.erpIdentity || {};
        const tech = it.technicalSnapshot || {};
        console.log(`  ${idx + 1}. [${it.confidence}] ${it.customerId} · ${it.companyName} (${it.externalId || '-'}) | Cabang ERP: ${erp.branch || '-'} | BW ERP: ${erp.bandwidth || '-'}`);
        console.log(`     Teknis   : Nama="${tech.namaByTeknis || '-'}" | Site="${tech.site || '-'}" | OLT="${tech.siteByOlt || '-'}" | SN="${tech.snOnu || '-'}" | IP="${tech.ipAddress || '-'}" | TechSvc="${tech.layananByTeknis || '-'}"`);
        console.log(`     Alasan   : ${(it.reasonCodes || []).join(', ')}`);
        if ((it.fieldsToClear || []).length > 0) {
          console.log(`     Kosongkan: ${it.fieldsToClear.join(', ')}`);
        }
      });
    }

    if (mismatchedSites.length > 0) {
      console.log(`\nBaris PELANGGAN_SITES dengan ID teknis berbeda (${mismatchedSites.length}):`);
      mismatchedSites.slice(0, opts.showLimit).forEach((ms, idx) => {
        console.log(`  ${idx + 1}. ${ms.siteRecordId} (${ms.customerId} · ${ms.companyName}) | TECH_CLIENT_NAME="${ms.techClientName}" -> ${ms.reason}`);
      });
    }

    if (opts.dryRun) {
      console.log('\n[cis:tech-audit] Mode DRY-RUN (tidak ada perubahan ditulis ke database).');
      if (sum.highConfidence > 0 || mismatchedSites.length > 0) {
        console.log('                 Jalankan "node scripts/audit-technical-mismatch.js --apply" untuk mengosongkan seluruh field teknis HIGH confidence secara aman.');
      }
    } else if (out.clearResult) {
      const cr = out.clearResult;
      console.log(`\n[cis:tech-audit] ${cr.message}`);
      console.log(`                 Sisa HIGH confidence: ${cr.remainingHighConfidence} | Sisa total temuan: ${cr.remainingTotalMismatched}`);
      console.log('                 Jalankan "supervisorctl restart customer-app" agar cache server live langsung memuat pembaruan.');
    } else {
      console.log('\n[cis:tech-audit] Tidak ada field teknis HIGH confidence yang perlu dikosongkan.');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[cis:tech-audit] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { auditTechnicalMismatchWithRuntime, parseArgs };
