/******************************************************
 * SCRIPTS/FIX-ALL-DATA-HYGIENE.JS
 * Audit & Perbaikan Menyeluruh 3-Tahap langsung pada
 * database MySQL WizeHub CIS:
 *   Tahap 1: Konsolidasi duplikat CUSTOMER_ID & pemisahan
 *            Split Payment (Fresh Money + Barter/Walanja)
 *            keluar dari Multi-Site Bundling
 *   Tahap 2: Audit & pengosongan field Layanan & Teknis
 *            yang tidak sesuai Identitas ERP (High Confidence)
 *   Tahap 3: Master Data Hygiene & Auto-Normalizer
 *            (placeholder, IP+VLAN campuran, status Done semu,
 *            SITE_ID tertukar, bundling 1-site, standarisasi
 *            ejaan & VLAN/DC IPAM, serta sinkronisasi antrean
 *            DATA_ISSUES untuk kontrak kedaluwarsa, selisih BW,
 *            dan layanan aktif Rp 0)
 *
 * Penggunaan:
 *   node scripts/fix-all-data-hygiene.js --dry-run    (default: audit penuh tanpa ubah DB)
 *   node scripts/fix-all-data-hygiene.js --apply      (eksekusi semua 3 tahap & simpan ke MySQL)
 *   node scripts/fix-all-data-hygiene.js --hygiene-only --apply
 *   node scripts/fix-all-data-hygiene.js --dry-run --json
 ******************************************************/

require('dotenv').config();
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

function parseArgs(argv) {
  const args = argv.slice(2);
  const apply = args.includes('--apply');
  const hygieneOnly = args.includes('--hygiene-only');
  const asJson = args.includes('--json');
  return { apply, dryRun: !apply, hygieneOnly, asJson };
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

async function fixAllDataHygieneWithRuntime(runtime, opts = {}) {
  const sb = runtime.sandbox;
  const adminUser = resolveCliAdminUser(runtime);
  if (!adminUser) {
    throw new Error('Tidak ada akun admin aktif di tabel USERS.');
  }
  const token = sb.createSessionForUser_(adminUser);
  try {
    const dupAudit = await runtime.callRpc('apiAuditCustomerDuplicates', [token]);
    const techAudit = await runtime.callRpc('apiAuditTechnicalMismatches', [token, {}]);
    const infraAudit = await runtime.callRpc('apiAuditNonCustomerInfra', [token, {}]);
    const hygieneAudit = await runtime.callRpc('apiAuditDataHygiene', [token, {}]);

    let fixResult = null;
    if (opts.apply) {
      if (opts.hygieneOnly) {
        fixResult = {
          mode: 'hygiene_only',
          hygiene: await runtime.callRpc('apiRunDataHygieneFix', [token, {}])
        };
      } else {
        fixResult = await runtime.callRpc('apiRunComprehensiveDataFix', [token, {
          runDedup: true,
          runTechClear: true,
          runInfraReclassify: true
        }]);
      }
    }

    return {
      actor: sb.clean_(adminUser.EMAIL || adminUser.NAME),
      before: {
        duplicates: dupAudit.summary,
        technicalMismatches: techAudit.summary,
        nonCustomerInfra: infraAudit.summary,
        hygiene: hygieneAudit.summary
      },
      fixResult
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
      console.log(`[cis:hygiene] Menghubungkan ke MySQL database "${dbName}"...`);
    }
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });

    const out = await fixAllDataHygieneWithRuntime(runtime, opts);
    if (opts.asJson) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const d = out.before.duplicates || {};
    const t = out.before.technicalMismatches || {};
    const n = out.before.nonCustomerInfra || {};
    const h = out.before.hygiene || {};

    console.log('\n=== RINGKASAN AUDIT MENYELURUH (SEBELUM PERBAIKAN) ===');
    console.log(`Pelanggan Aktif                        : ${h.totalActiveCustomers || 0} (Site aktif: ${h.totalActiveSites || 0})`);
    console.log(`[Tahap 1] Duplikat CUSTOMER_ID         : ${d.duplicateClusters || 0} klaster (${d.excessDuplicateRecords || 0} ID ganda berlebih)`);
    console.log(`[Tahap 1] Split Payment salah Bundling : ${d.misclassifiedSplitPaymentSites || 0} baris (${d.misclassifiedSplitPaymentCustomers || 0} pelanggan)`);
    console.log(`[Tahap 2] Datek != Identitas ERP (HIGH): ${t.highConfidence || 0} pelanggan (Medium: ${t.mediumConfidence || 0}, Site: ${t.mismatchedSiteRows || 0})`);
    console.log(`[Tahap 3] Infra / Non-Pelanggan (HIGH) : ${n.highConfidence || 0} entitas (IXP=${(n.byCategory && n.byCategory.IXP_PEERING) || 0}, Transit=${(n.byCategory && n.byCategory.UPSTREAM_TRANSIT) || 0}, Content=${(n.byCategory && n.byCategory.CONTENT_CDN) || 0}, Uplink/BB=${(n.byCategory && n.byCategory.UPLINK_DOWNLINK_BACKBONE) || 0}, Mgmt=${(n.byCategory && n.byCategory.MANAGEMENT_OOB) || 0}, CLI=${(n.byCategory && n.byCategory.CLI_ARTIFACT) || 0})`);
    console.log(`[Tahap 4] Auto-Hygiene Siap Dinormalkan: ${h.totalAutoFixable || 0} total`);
    console.log(`          - Placeholder ("none"/"-")   : ${h.placeholderRecords || 0}`);
    console.log(`          - Format IP+VLAN campuran    : ${h.mixedIpVlanRecords || 0}`);
    console.log(`          - Status Done semu (datek 0) : ${h.staleAdjustmentDone || 0}`);
    console.log(`          - Label non-ID di SITE_ID    : ${h.misplacedSiteIdLabels || 0}`);
    console.log(`          - Bundling 1-site redundan   : ${h.singleSiteBundlingRecords || 0}`);
    console.log(`          - Standarisasi ejaan IPAM    : ${h.ipamNameAutoMatchCandidates || 0}`);
    console.log(`          - Pengayaan VLAN/DC IPAM     : ${h.ipamVlanDcEnrichCandidates || 0}`);
    console.log(`[Watchdog] Antrean Verifikasi Operasional:`);
    console.log(`          - Kontrak aktif lewat tempo  : ${h.expiredActiveContracts || 0}`);
    console.log(`          - Selisih bandwidth ERP/Tech : ${h.bandwidthDiscrepancies || 0}`);
    console.log(`          - Layanan aktif Rp 0         : ${h.zeroPriceActiveRecords || 0}`);
    console.log(`          - Pelanggan tanpa datek inti : ${h.customersWithoutCoreTech || 0}`);
    console.log(`          - IPAM tanpa VLAN / Gateway  : ${h.ipamMissingVlanCount || 0} IP / ${h.ipamMissingGatewaySubnets || 0} subnet`);

    if (opts.dryRun) {
      console.log('\n[cis:hygiene] Mode DRY-RUN (tidak ada perubahan ditulis ke database).');
      console.log('              Jalankan "node scripts/fix-all-data-hygiene.js --apply" untuk mengeksekusi seluruh 3 tahap secara aman.');
    } else if (out.fixResult) {
      const fr = out.fixResult;
      console.log('\n=== HASIL EKSEKUSI PERBAIKAN ===');
      if (fr.message) console.log('[cis:hygiene]', fr.message);
      if (fr.dedup) console.log('  Tahap 1 (Dedup & Split):', JSON.stringify(fr.dedup));
      if (fr.technicalMismatchClear) {
        console.log('  Tahap 2 (Datek Clear)  :', fr.technicalMismatchClear.message);
      }
      if (fr.infraReclassify) {
        console.log('  Tahap 3 (Infra Port)   :', fr.infraReclassify.message);
      }
      if (fr.hygiene) {
        console.log('  Tahap 4 (Hygiene)      :', fr.hygiene.message);
        console.log('  Rincian Hygiene        :', JSON.stringify(fr.hygiene.stats));
      }
      console.log('\n[cis:hygiene] Selesai tersimpan ke MySQL. Jalankan "supervisorctl restart customer-app" agar cache server live langsung memuat hasil terbaru.');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[cis:hygiene] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { fixAllDataHygieneWithRuntime, parseArgs };
