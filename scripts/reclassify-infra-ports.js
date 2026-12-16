/******************************************************
 * SCRIPTS/RECLASSIFY-INFRA-PORTS.JS
 * Audit & reklasifikasi entitas infrastruktur non-pelanggan
 * (IXP / Peering, Upstream / IP Transit, Content / CDN,
 * Management / OOB, Uplink / Downlink / Backbone, dan
 * Artefak CLI seperti "Exit") keluar dari MASTER_PELANGGAN
 * ke peran port infrastruktur pada Switch Inventory.
 *
 * Penggunaan:
 *   node scripts/reclassify-infra-ports.js --dry-run   (default: audit & klasifikasi tanpa ubah DB)
 *   node scripts/reclassify-infra-ports.js --apply     (reklasifikasi HIGH confidence ke MySQL)
 *   node scripts/reclassify-infra-ports.js --dry-run --json
 ******************************************************/

require('dotenv').config();
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

function parseArgs(argv) {
  const args = argv.slice(2);
  const apply = args.includes('--apply');
  const includeMedium = args.includes('--include-medium');
  const asJson = args.includes('--json');
  let limit = 100;
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--limit=')) limit = Math.max(1, parseInt(args[i].slice('--limit='.length), 10) || 100);
    else if (args[i] === '--limit' && args[i + 1]) limit = Math.max(1, parseInt(args[++i], 10) || 100);
  }
  return { apply, dryRun: !apply, includeMedium, asJson, limit };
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

async function reclassifyInfraWithRuntime(runtime, opts = {}) {
  const sb = runtime.sandbox;
  const adminUser = resolveCliAdminUser(runtime);
  if (!adminUser) throw new Error('Tidak ada akun admin aktif di tabel USERS.');

  const token = sb.createSessionForUser_(adminUser);
  try {
    const auditBefore = await runtime.callRpc('apiAuditNonCustomerInfra', [token, {}]);
    let reclassifyResult = null;
    let portSyncResult = null;
    const hasCustWork = (auditBefore.summary.highConfidence > 0) ||
      (opts.includeMedium && auditBefore.summary.mediumConfidence > 0);
    if (opts.apply && hasCustWork) {
      reclassifyResult = await runtime.callRpc('apiReclassifyNonCustomerInfra', [token, {
        includeMedium: !!opts.includeMedium,
        skipValidation: false
      }]);
    }
    const needsPortSync = (auditBefore.summary.switchPorts && auditBefore.summary.switchPorts.needsRoleSyncCount > 0) || !!reclassifyResult;
    if (opts.apply && needsPortSync) {
      portSyncResult = await runtime.callRpc('apiSyncAllSwitchPortClassifications', [token]);
    }
    return {
      actor: sb.clean_(adminUser.EMAIL || adminUser.NAME),
      auditBefore,
      reclassifyResult,
      portSyncResult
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
      console.log(`[cis:infra-classify] Menghubungkan ke MySQL database "${dbName}"...`);
    }
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });

    const out = await reclassifyInfraWithRuntime(runtime, opts);
    if (opts.asJson) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const sum = out.auditBefore.summary || {};
    const byCat = sum.byCategory || {};
    const swSum = sum.switchPorts || { totalPorts: 0, infraPortsTotal: 0, clientPortsTotal: 0, unclassifiedLabeledTotal: 0, needsRoleSyncCount: 0, byCategory: {} };
    const swCat = swSum.byCategory || {};
    const items = out.auditBefore.items || [];
    const switchInfraPorts = out.auditBefore.switchInfraPorts || [];

    console.log(`[cis:infra-classify] Audit MASTER_PELANGGAN: ${sum.totalActiveCustomers} pelanggan aktif | Non-pelanggan terdeteksi=${sum.totalNonCustomerInfra} (HIGH=${sum.highConfidence}, MEDIUM=${sum.mediumConfidence})`);
    console.log(`                     Kategori non-pelanggan: IXP/Peering=${byCat.IXP_PEERING || 0}, Upstream/Transit=${byCat.UPSTREAM_TRANSIT || 0}, Content/CDN=${byCat.CONTENT_CDN || 0}, Uplink/Backbone=${byCat.UPLINK_DOWNLINK_BACKBONE || 0}, Management/OOB=${byCat.MANAGEMENT_OOB || 0}, Artefak CLI=${byCat.CLI_ARTIFACT || 0}`);
    console.log(`[cis:infra-classify] Audit Switch Inventory (${swSum.totalPorts} port): Infrastruktur=${swSum.infraPortsTotal} | Port Pelanggan=${swSum.clientPortsTotal} | Berlabel Lainnya=${swSum.unclassifiedLabeledTotal || 0} | Perlu Sinkron Role=${swSum.needsRoleSyncCount}`);
    console.log(`                     Rincian Port Switch: IXP/Peering=${swCat.IXP_PEERING || 0}, Upstream/Transit=${swCat.UPSTREAM_TRANSIT || 0}, Content/CDN=${swCat.CONTENT_CDN || 0}, Uplink/Backbone=${swCat.UPLINK_DOWNLINK_BACKBONE || 0}, Management/OOB=${swCat.MANAGEMENT_OOB || 0}`);

    if (items.length > 0) {
      const preview = items.slice(0, opts.limit);
      console.log(`\nDaftar kandidat non-pelanggan di MASTER_PELANGGAN (menampilkan ${preview.length} dari ${items.length}):`);
      preview.forEach((it, idx) => {
        const ports = (it.linkedPorts || []).map(p => `${p.switchHostname}:${p.portName}`).join(', ');
        console.log(`  ${idx + 1}. [${it.confidence}] [${it.categoryLabel}] ${it.customerId} · ${it.customerName} (Sumber: ${it.customerSource}${ports ? ' | Port: ' + ports : ''})`);
        console.log(`     -> ${it.reason}`);
      });
    }

    if (switchInfraPorts.length > 0) {
      const swPrev = switchInfraPorts.slice(0, Math.min(opts.limit, 40));
      console.log(`\nKatalog Port Infrastruktur pada Switch Inventory (menampilkan ${swPrev.length} dari ${switchInfraPorts.length}):`);
      swPrev.forEach((p, idx) => {
        const syncTag = p.needsRoleSync ? 'PERLU_SINKRON' : 'TERSINKRON';
        console.log(`  ${idx + 1}. [${p.categoryLabel}] [${syncTag}] ${p.dcCode || '-'} / ${p.switchHostname}:${p.portName} -> ${p.uplinkTarget || p.notes || p.lldpNeighbor || '-'}`);
      });
    }

    if (opts.dryRun) {
      console.log('\n[cis:infra-classify] Mode DRY-RUN (tidak ada perubahan ditulis ke database).');
      if (sum.highConfidence > 0 || swSum.needsRoleSyncCount > 0) {
        console.log('                     Jalankan "node scripts/reclassify-infra-ports.js --apply" untuk menyinkronkan klasifikasi port switch & mengeluarkan entitas non-pelanggan HIGH confidence.');
      }
    } else {
      if (out.reclassifyResult) {
        console.log(`\n[cis:infra-classify] ${out.reclassifyResult.message}`);
        console.log(`                     Sisa HIGH confidence: ${out.reclassifyResult.remainingHighConfidence}`);
      } else {
        console.log('\n[cis:infra-classify] MASTER_PELANGGAN sudah bersih dari entitas infrastruktur HIGH confidence.');
      }
      if (out.portSyncResult) {
        console.log(`[cis:infra-classify] ${out.portSyncResult.message}`);
      }
      console.log('                     Jalankan "supervisorctl restart customer-app" agar cache server live langsung memuat pembaruan.');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[cis:infra-classify] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = { reclassifyInfraWithRuntime, parseArgs };
