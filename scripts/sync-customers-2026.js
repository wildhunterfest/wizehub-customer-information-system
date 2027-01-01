/******************************************************
 * SCRIPTS/SYNC-CUSTOMERS-2026.JS
 * Sinkronisasi & Rekonsiliasi Aman Dataset Pelanggan 2026
 * (CIFO 2026, SIMAYA 2026, FORTIVA 2026 + Backfill 01_CIFO)
 * langsung pada database MySQL WizeHub CIS.
 *
 * Fitur Utama:
 *   - Zero new dependencies: baca langsung .zip (via built-in zlib)
 *     atau folder hasil ekstrak CSV (--dir / --zip).
 *   - Backfill otomatis dari 01_CIFO.csv: SITE_ID yang hilang di
 *     12_CIFO 2026.csv, flag Localloop/Co Location/Compliment/Public area,
 *     serta baris No FB yang hilang (mis. FB/0526/039 - Sadam).
 *   - Pembersihan otomatis sel formula/error rusak (=AI(...), SMY-t"),
 *     #ERROR!, #REF!, dll.) dengan mempertahankan nilai valid di CIS.
 *   - Upsert aman & idempoten:
 *     * Pertahankan CUSTOMER_ID kanonis, PROVINCE, NOTES internal,
 *       IPAM, SNMP, Data Center, Switch, Port, VLAN & INTERKONEKSI.
 *     * Pisahkan Split Payment (Fresh Money + Barter/Walanja pada
 *       site fisik sama) dari Multi-Site Bundling (PELANGGAN_SITES).
 *     * Agregasi status induk multi-baris: Active > Suspended > Inactive.
 *   - Peringatan read-only konflik 09_OFF 2026.csv (tanpa auto-ubah).
 *   - Backup JSON otomatis (MASTER_PELANGGAN & PELANGGAN_SITES)
 *     sebelum menulis ke MySQL pada mode --apply.
 *
 * Penggunaan:
 *   node scripts/sync-customers-2026.js --dry-run
 *   node scripts/sync-customers-2026.js --dry-run --zip ./Database_Pelanggan_2026_akhir_CSV.zip
 *   node scripts/sync-customers-2026.js --dry-run --dir ./scratch/Database_Pelanggan_2026_akhir_CSV
 *   node scripts/sync-customers-2026.js --apply --zip ./Database_Pelanggan_2026_akhir_CSV.zip
 *   node scripts/sync-customers-2026.js --dry-run --json
 ******************************************************/

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const mysql = require('mysql2/promise');
const { WizeHubRuntime } = require('../lib/gasRuntime');

const MONTH_MAP = {
  januari: 1, jan: 1, january: 1,
  februari: 2, feb: 2, febuari: 2, february: 2,
  maret: 3, mar: 3, march: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, jun: 6, june: 6,
  juli: 7, jul: 7, july: 7,
  agustus: 8, agu: 8, aug: 8, agt: 8, august: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, oct: 10, october: 10,
  november: 11, nov: 11, nopember: 11,
  desember: 12, des: 12, dec: 12, december: 12
};

// Alias tambahan kolom CSV 2026 -> key kanonis EXTENDED_FIELDS_JSON
const EXTRA_HEADER_ALIASES = {
  'NAMA PERUSAHAAN': 'PERUSAHAAN',
  'COMPANY': 'PERUSAHAAN',
  'TAHUN MASUK': 'TAHUN',
  'CODE': 'KODE',
  'SEGMENT': 'SEGMEN',
  'SEGMENT TES': 'SEGMEN_TES',
  'LL': 'LOCALLOOP',
  'NAMA KLIEN BY TEKNIS': 'NAMA_BY_TEKNIS',
  'JENIS LAYANAN': 'LAYANAN_SITE',
  'NAMA LAYANAN': 'LAYANAN_SITE',
  'HARI INI': 'TANGGAL_SEKARANG',
  'TANGGAL BERHENTI BERLANGGAN': 'TANGGAL_BERHENTI_BERLANGGANAN',
  'BERITA ACARA DISMANTLE': 'BA_DISMANTLE',
  'FB / KBI': 'KONTRAK',
  'PRIORITAS': 'GRADE',
  // Kolom baru & teknis 2026 (disimpan aman di EXTENDED_FIELDS_JSON)
  'INTERKONEKSI': 'INTERKONEKSI_REF',
  'DATA CENTER (INTERKONEKSI)': 'INTERKONEKSI_REF',
  'SWITCH': 'SWITCH_REF',
  'VLAN': 'VLAN_REF',
  'MODE VLAN': 'MODE_VLAN_REF',
  'PORT': 'PORT_REF',
  'PAYMENT METHOD': 'PAYMENT_METHOD',
  'STATUS DISMANTLE': 'STATUS_DISMANTLE',
  'TANGGAL DISMANTLE': 'TANGGAL_DISMANTLE',
  'DETAIL DISMANTLE': 'DETAIL_DISMANTLE',
  'PERIODE KONTRAK': 'PERIODE_KONTRAK',
  'FILE KONTRAK': 'FILE_KONTRAK',
  'BAST': 'BAST',
  'PASANGAN': 'PASANGAN',
  'BAA - DOKUMEN': 'BAA_DOKUMEN',
  'BAI - DOKUMEN': 'BAI_DOKUMEN',
  'BAST - DOKUMEN': 'BAST_DOKUMEN',
  'ERP': 'ERP_FLAG'
};

const SKIP_COLUMN_NORMS = new Set(['NO', 'COLUMN 1']);

const PRIMARY_SOURCES = [
  { file: '12_CIFO 2026.csv', sheet: 'CIFO', label: '12_CIFO 2026.csv' },
  { file: '10_SIMAYA 2026.csv', sheet: 'SIMAYA', label: '10_SIMAYA 2026.csv' },
  { file: '11_FORTIVA 2026.csv', sheet: 'FORTIVA', label: '11_FORTIVA 2026.csv' }
];

const BACKFILL_CIFO_FILE = '01_CIFO.csv';
const OFF_2026_FILE = '09_OFF 2026.csv';

const CHECKBOX_KEYS = new Set([
  'CEKLIS_ERP', 'CEKLIS_LOYALTY', 'LOCALLOOP', 'CO_LOCATION',
  'COMPLIMENT', 'PUBLIC_AREA', 'ERP_FLAG'
]);

const STATUS_RANK = {
  Active: 4,
  Suspended: 3,
  Prospect: 2,
  Draft: 1,
  Inactive: 0
};

function parseArgs(argv) {
  const args = argv.slice(2);
  const out = {
    apply: false,
    dryRun: true,
    zipPath: '',
    dirPath: '',
    backupDir: '',
    asJson: false,
    noValidate: false
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--apply') { out.apply = true; out.dryRun = false; }
    else if (a === '--dry-run') { out.apply = false; out.dryRun = true; }
    else if (a === '--json') out.asJson = true;
    else if (a === '--no-validate') out.noValidate = true;
    else if (a === '--zip' && args[i + 1]) out.zipPath = args[++i];
    else if (a === '--dir' && args[i + 1]) out.dirPath = args[++i];
    else if (a === '--backup-dir' && args[i + 1]) out.backupDir = args[++i];
  }
  return out;
}

function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const minEocd = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`File ZIP tidak valid (EOCD tidak ditemukan): ${zipPath}`);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let ptr = cdOffset;

  for (let e = 0; e < totalEntries; e++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Header Central Directory ZIP rusak pada entri #${e}`);
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const rawName = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue;
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Local header ZIP rusak untuk entri: ${rawName}`);
    }
    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Ukuran data ZIP tidak valid untuk entri: ${rawName}`);
    }
    const compressed = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`Metode kompresi ZIP tidak didukung (${method}) pada ${rawName}`);
    }
    entries.set(path.basename(rawName), data);
  }
  return entries;
}

function loadCsvSourceFiles(opts, rootDir) {
  let sourceLabel = '';
  const files = new Map();

  if (opts.dirPath) {
    const absDir = path.resolve(opts.dirPath);
    if (!fs.existsSync(absDir)) throw new Error(`Folder CSV tidak ditemukan: ${absDir}`);
    sourceLabel = absDir;
    for (const name of fs.readdirSync(absDir)) {
      if (name.toLowerCase().endsWith('.csv')) {
        files.set(name, fs.readFileSync(path.join(absDir, name), 'utf8'));
      }
    }
    return { sourceLabel, files };
  }

  let zipCandidate = opts.zipPath ? path.resolve(opts.zipPath) : '';
  if (!zipCandidate) {
    const defaultZip = path.join(rootDir, 'Database_Pelanggan_2026_akhir_CSV.zip');
    const defaultDir = path.join(rootDir, 'scratch', 'Database_Pelanggan_2026_akhir_CSV');
    if (fs.existsSync(defaultZip)) {
      zipCandidate = defaultZip;
    } else if (fs.existsSync(defaultDir)) {
      sourceLabel = defaultDir;
      for (const name of fs.readdirSync(defaultDir)) {
        if (name.toLowerCase().endsWith('.csv')) {
          files.set(name, fs.readFileSync(path.join(defaultDir, name), 'utf8'));
        }
      }
      return { sourceLabel, files };
    } else {
      throw new Error(
        'Sumber CSV tidak ditemukan. Gunakan --zip <file.zip> atau --dir <folder_csv>.'
      );
    }
  }

  if (!fs.existsSync(zipCandidate)) throw new Error(`File ZIP tidak ditemukan: ${zipCandidate}`);
  sourceLabel = zipCandidate;
  const entries = readZipEntries(zipCandidate);
  for (const [name, buf] of entries.entries()) {
    if (name.toLowerCase().endsWith('.csv')) {
      files.set(name, buf.toString('utf8'));
    }
  }
  return { sourceLabel, files };
}

function parseCsv(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (cleanText[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function normalizeHeaderToken(h) {
  return String(h || '').replace(/[\r\n\s]+/g, ' ').trim().toUpperCase();
}

function detectCorruption(rawVal) {
  const s = String(rawVal === undefined || rawVal === null ? '' : rawVal).trim();
  if (!s) return { value: '', cleaned: false, kind: '' };
  if (/^=AI\s*\(/i.test(s)) return { value: '', cleaned: true, kind: 'formula' };
  if (/^#(?:REF!|NAME\?|VALUE!|N\/A|DIV\/0!|ERROR!|NUM!)/i.test(s)) return { value: '', cleaned: true, kind: 'error' };
  if (/t"\)$/i.test(s)) return { value: '', cleaned: true, kind: 'formula' };
  return { value: s, cleaned: false, kind: '' };
}

function isPlaceholderBooleanOnlyRow(rawRow) {
  return !rawRow.some(cell => {
    const v = String(cell || '').trim().toLowerCase();
    return v !== '' && v !== 'false' && v !== 'true';
  });
}

function buildColumnMap(headerRow, sb) {
  const schemaLookup = sb.getSchemaLookup_();
  const seenOcc = {};
  const cols = [];

  for (let c = 0; c < headerRow.length; c++) {
    const rawHeader = String(headerRow[c] || '').replace(/[\r\n\s]+/g, ' ').trim();
    if (!rawHeader) continue;
    const norm = normalizeHeaderToken(rawHeader);
    if (SKIP_COLUMN_NORMS.has(norm)) continue;

    seenOcc[norm] = (seenOcc[norm] || 0) + 1;
    const occ = seenOcc[norm];

    let key = '';
    let type = 'text';
    if (EXTRA_HEADER_ALIASES[norm]) {
      key = EXTRA_HEADER_ALIASES[norm];
      type = CHECKBOX_KEYS.has(key) ? 'checkbox' : 'text';
    } else if (schemaLookup[norm] && schemaLookup[norm].length > 0) {
      const candidates = schemaLookup[norm];
      const matched = candidates.find(item => (item.occurrence || 1) === occ) || candidates[0];
      key = matched.key;
      type = matched.type || 'text';
    } else {
      const safe = 'EXTRA_' + norm.replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      key = occ > 1 ? `${safe}_${occ}` : safe;
    }

    cols.push({ colIdx: c, rawHeader, norm, occ, key, type });
  }
  return cols;
}

function normalize2026Status(rawStatus, stopDate, stopReason, sb) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s) {
    if (s.includes('sementara') || s.includes('suspend') || s.includes('isolir') || s.includes('hold') || s.includes('temporary')) {
      return 'Suspended';
    }
    if (s.includes('berhenti') || s.includes('nonaktif') || s.includes('non aktif') ||
        s.includes('inactive') || s.includes('dismantle') || s.includes('terminat') ||
        s.includes('putus') || s.includes('stop')) {
      return 'Inactive';
    }
    if (s.includes('berlangganan') || s.includes('aktif') || s.includes('active') || s === 'on' || s.includes('running')) {
      return 'Active';
    }
    if (s.includes('draft')) return 'Draft';
    if (s.includes('prospect') || s.includes('calon') || s.includes('trial')) return 'Prospect';
  }
  return sb.normalizeSubscriptionStatus_(rawStatus, stopDate, stopReason);
}

function periodScore(ext) {
  const yrRaw = String(ext.TAHUN || '').match(/(\d{4})/);
  const yr = yrRaw ? parseInt(yrRaw[1], 10) : 0;
  const bln = String(ext.BULAN || '').trim().toLowerCase();
  let mo = 0;
  if (MONTH_MAP[bln]) {
    mo = MONTH_MAP[bln];
  } else {
    for (const [k, v] of Object.entries(MONTH_MAP)) {
      if (bln.startsWith(k)) { mo = v; break; }
    }
  }
  return yr * 100 + mo;
}

function formatDateIsoIfPossible(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:\s+00:00:00)?$/);
  if (m) return m[1];
  return s;
}

function detectHeaderRowIdx(grid, sb) {
  const schemaLookup = sb.getSchemaLookup_();
  const maxScan = Math.min(10, grid.length);
  let bestIdx = 0;
  let bestScore = -1;
  for (let r = 0; r < maxScan; r++) {
    const row = grid[r] || [];
    let score = 0;
    for (let c = 0; c < row.length; c++) {
      const norm = normalizeHeaderToken(row[c]);
      if (!norm) continue;
      if (EXTRA_HEADER_ALIASES[norm] || schemaLookup[norm]) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestScore >= 2 ? bestIdx : 0;
}

function parseSheetRecords(csvText, sourceSheet, fileLabel, sb, stats) {
  const grid = parseCsv(csvText);
  if (grid.length < 2) return [];
  const headerIdx = detectHeaderRowIdx(grid, sb);
  const headerRow = grid[headerIdx];
  const cols = buildColumnMap(headerRow, sb);
  const records = [];

  for (let r = headerIdx + 1; r < grid.length; r++) {
    const rawRow = grid[r];
    if (!rawRow || isPlaceholderBooleanOnlyRow(rawRow)) continue;

    const extMap = {};
    for (const col of cols) {
      const cell = rawRow[col.colIdx];
      if (cell === undefined || cell === null || String(cell).trim() === '') continue;

      const checked = detectCorruption(cell);
      if (checked.cleaned) {
        if (checked.kind === 'formula') stats.cleanedFormulaCells++;
        else stats.cleanedErrorCells++;
        const ck = `${fileLabel}:${col.rawHeader}`;
        stats.cleanedByColumn[ck] = (stats.cleanedByColumn[ck] || 0) + 1;
        continue;
      }

      let formatted = sb.formatCellValueForSync_(checked.value, col.type);
      if (col.type === 'date' && typeof formatted === 'string') {
        formatted = formatDateIsoIfPossible(formatted);
      }
      if (formatted === '' || formatted === undefined || formatted === null) continue;

      // Jangan timpa nilai kolom duplikat (mis. dua kolom Keterangan) jika keduanya berisi teks berbeda
      if (col.key === 'KETERANGAN' && extMap.KETERANGAN && String(extMap.KETERANGAN) !== String(formatted)) {
        extMap.KETERANGAN = `${extMap.KETERANGAN} | ${formatted}`;
      } else if (extMap[col.key] === undefined || extMap[col.key] === '' || extMap[col.key] === false) {
        extMap[col.key] = formatted;
      }
    }

    if (!sb.isMeaningfulSourceRow_(extMap, { columns: cols })) continue;

    // Bersihkan format campuran IP + VLAN serta label SITE_ID tertukar
    if (typeof sb.parseMixedIpVlanValue_ === 'function' && sb.clean_(extMap.IP_ADDRESS)) {
      const parsedIp = sb.parseMixedIpVlanValue_(extMap.IP_ADDRESS);
      if (parsedIp && parsedIp.needsFix) {
        if (parsedIp.primaryIp) extMap.IP_ADDRESS = parsedIp.primaryIp;
        else delete extMap.IP_ADDRESS;
        if (parsedIp.extraIps && parsedIp.extraIps.length > 0 && typeof sb.mergeCsvTokenStrings_ === 'function') {
          extMap.IP_ADDRESS_TAMBAHAN = sb.mergeCsvTokenStrings_(extMap.IP_ADDRESS_TAMBAHAN, parsedIp.extraIps);
        }
        if (parsedIp.vlans && parsedIp.vlans.length > 0 && typeof sb.mergeCsvTokenStrings_ === 'function') {
          extMap.VLAN_ID_TEKNIS = sb.mergeCsvTokenStrings_(extMap.VLAN_ID_TEKNIS, parsedIp.vlans);
        }
      }
    }
    if (sb.HYGIENE_MISPLACED_SITE_ID_LABELS && sb.clean_(extMap.SITE_ID)) {
      const sKind = sb.HYGIENE_MISPLACED_SITE_ID_LABELS[sb.clean_(extMap.SITE_ID).toUpperCase()];
      if (sKind) {
        if (sKind === 'COMPLIMENT') extMap.COMPLIMENT = true;
        delete extMap.SITE_ID;
      }
    }
    if (String(extMap.PAYMENT_METHOD || '').trim().toLowerCase() === 'compliment') {
      extMap.COMPLIMENT = true;
    }

    // Normalisasi tanggal dismantle jika ada
    if (extMap.TANGGAL_DISMANTLE) {
      extMap.TANGGAL_DISMANTLE = formatDateIsoIfPossible(extMap.TANGGAL_DISMANTLE);
      if (extMap.TANGGAL_DISMANTLE === '-') delete extMap.TANGGAL_DISMANTLE;
    }

    const rowNum = r + 1;
    const synced = sb.synchronizeCoreAndExtended_({
      SOURCE_SHEET: sourceSheet,
      SOURCE_ROW: rowNum,
      SOURCE_KEY: sb.buildSourceKeyFromExt_(extMap, rowNum),
      PROVINCE: ''
    }, extMap, true, sourceSheet);

    const rec = synced.record;
    const ext = synced.ext;
    // Override status agar "Off Sementara" tepat terpetakan menjadi "Suspended"
    rec.CUSTOMER_STATUS = normalize2026Status(
      ext.STATUS_BERLANGGANAN,
      ext.TANGGAL_BERHENTI_BERLANGGANAN,
      ext.ALASAN_BERHENTI_BERLANGGANAN,
      sb
    );
    // Pastikan BRAND selalu terisi rapi
    if (!sb.clean_(rec.BRAND)) rec.BRAND = sourceSheet;

    records.push({
      sourceSheet,
      fileLabel,
      rowNum,
      rec,
      ext,
      noFb: sb.clean_(ext.NO_FB).toUpperCase(),
      siteId: sb.clean_(ext.SITE_ID).toUpperCase(),
      validExtId: normalizeValidExtId(rec.ID_PELANGGAN, ext, sb),
      normName: normalizeSafeName(rec.COMPANY_NAME || rec.CUSTOMER_NAME, sb),
      period: periodScore(ext),
      filledCount: Object.keys(ext).length,
      backfilledFrom01: false
    });
  }

  return records;
}

function normalizeValidExtId(rawId, ext, sb) {
  const cleaned = detectCorruption(rawId);
  if (cleaned.cleaned || !cleaned.value) return '';
  if (typeof sb.normalizeExternalCustomerId_ === 'function') {
    const n = sb.normalizeExternalCustomerId_(cleaned.value, ext || {});
    return detectCorruption(n).cleaned ? '' : n;
  }
  return cleaned.value.toUpperCase();
}

function normalizeSafeName(rawName, sb) {
  const cleaned = detectCorruption(rawName);
  if (cleaned.cleaned || !cleaned.value) return '';
  if (typeof sb.normalizeDedupCompanyName_ === 'function') {
    return sb.normalizeDedupCompanyName_(cleaned.value);
  }
  return cleaned.value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function baseEntityKey(rawName, sb) {
  const cleaned = detectCorruption(rawName);
  if (cleaned.cleaned || !cleaned.value) return '';
  // Buang keterangan site/cabang setelah "Site ...", "(...)", atau tanda "-" cabang
  let s = cleaned.value
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bsite\b[\s\S]*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) s = cleaned.value;
  return normalizeSafeName(s, sb);
}

function diceSimilarity(strA, strB) {
  const a = String(strA || '').trim();
  const b = String(strB || '').trim();
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = bigrams.get(bg) || 0;
    if (cnt > 0) {
      hits++;
      bigrams.set(bg, cnt - 1);
    }
  }
  return (2 * hits) / ((a.length - 1) + (b.length - 1));
}

function areCompatibleEntityNames(nameA, nameB, sb) {
  const a = baseEntityKey(nameA, sb);
  const b = baseEntityKey(nameB, sb);
  if (!a || !b) return true;
  if (a === b) return true;
  // Toleransi typo kecil (mis. "Decathlon" vs "Decahtlon", "Kreasitama" vs "Krasitama")
  if (a.length >= 6 && b.length >= 6 && diceSimilarity(a, b) >= 0.78) {
    return true;
  }
  // Izinkan kecocokan prefix/substring jika salah satunya panjang & mewakili induk (mis. "universitas garut" vs "universitas garut fakultas ekonomi")
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 6 && (longer.startsWith(shorter + ' ') || longer.includes(' ' + shorter + ' '))) {
    return true;
  }
  // Hitung kecocokan token bermakna
  const stop = new Set(['dan', 'the', 'of', 'kab', 'kota', 'kabupaten', 'kec', 'kecamatan', 'desa', 'jalan', 'jl', 'indonesia', 'network', 'net', 'solusindo', 'media', 'data', 'telekomunikasi', 'teknologi', 'multimedia', 'internet', 'hotel', 'smk', 'sma', 'smp', 'sd', 'rs', 'klinik']);
  const tokA = a.split(/\s+/).filter(t => t.length >= 2 && !stop.has(t));
  const tokB = b.split(/\s+/).filter(t => t.length >= 2 && !stop.has(t));
  if (!tokA.length || !tokB.length) return a === b;
  const setB = new Set(tokB);
  const common = tokA.filter(t => setB.has(t)).length;
  return common >= 2 || (Math.min(tokA.length, tokB.length) === 1 && common === 1);
}

function buildBackfillFrom01Cifo(cifo2026Rows, cifo01Rows, sb, stats) {
  const byFb01 = new Map();
  for (const item of cifo01Rows) {
    if (item.noFb && !byFb01.has(item.noFb)) {
      byFb01.set(item.noFb, item);
    }
  }

  const seenFb2026 = new Set();
  for (const item of cifo2026Rows) {
    if (item.noFb) seenFb2026.add(item.noFb);
    const oldItem = item.noFb ? byFb01.get(item.noFb) : null;
    if (!oldItem) continue;

    // 1. Backfill SITE_ID jika kosong di 12_CIFO 2026.csv
    if (!sb.clean_(item.ext.SITE_ID) && sb.clean_(oldItem.ext.SITE_ID)) {
      const sRaw = sb.clean_(oldItem.ext.SITE_ID);
      if (sRaw.toUpperCase() === 'COMPLIMENT') {
        item.ext.COMPLIMENT = true;
      } else {
        item.ext.SITE_ID = sRaw;
        item.siteId = sRaw.toUpperCase();
        stats.backfilledSiteIds++;
      }
    }

    // 2. Backfill flag Localloop, Co Location, Compliment, Public area
    let flagAdded = false;
    for (const flagKey of ['LOCALLOOP', 'CO_LOCATION', 'COMPLIMENT', 'PUBLIC_AREA']) {
      if (item.ext[flagKey] === undefined && oldItem.ext[flagKey] === true) {
        item.ext[flagKey] = true;
        flagAdded = true;
      }
    }
    if (flagAdded) {
      stats.backfilledFlags++;
      // Hitung ulang tipe pelanggan jika flag Localloop baru masuk
      const isLL = sb.isLocalLoopValue_(item.ext.LOCALLOOP);
      item.rec.CUSTOMER_TYPE = sb.normalizeCustomerSegmentType_(
        isLL,
        sb.clean_(item.ext.SEGMEN) || sb.clean_(item.ext.SEGMEN_TES),
        sb.clean_(item.ext.LAYANAN)
      );
    }
    item.rec.EXTENDED_FIELDS_JSON = sb.serializeExtendedFieldsCompact_(item.ext);
  }

  // 3. Backfill baris No FB yang hanya ada di 01_CIFO.csv (mis. FB/0526/039 - Sadam)
  const missingRows = [];
  for (const oldItem of cifo01Rows) {
    if (!oldItem.noFb || seenFb2026.has(oldItem.noFb)) continue;
    seenFb2026.add(oldItem.noFb);
    oldItem.backfilledFrom01 = true;
    missingRows.push(oldItem);
    stats.backfilledMissingRows.push({
      noFb: oldItem.noFb,
      name: sb.clean_(oldItem.rec.COMPANY_NAME || oldItem.rec.CUSTOMER_NAME),
      status: oldItem.rec.CUSTOMER_STATUS
    });
  }
  return cifo2026Rows.concat(missingRows);
}

function buildOff2026Map(csvText, sb) {
  const map = new Map();
  if (!csvText) return map;
  const grid = parseCsv(csvText);
  if (grid.length < 2) return map;
  const hdrs = grid[0].map(h => normalizeHeaderToken(h));
  const fbIdx = hdrs.indexOf('NO FB');
  const compIdx = hdrs.indexOf('COMPANY');
  const dateIdx = hdrs.indexOf('TANGGAL OFF');
  const prodIdx = hdrs.indexOf('PRODUK');
  if (fbIdx < 0) return map;

  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    const fb = sb.clean_(row[fbIdx]).toUpperCase();
    if (!fb) continue;
    if (!map.has(fb)) {
      map.set(fb, {
        noFb: fb,
        company: compIdx >= 0 ? sb.clean_(row[compIdx]) : '',
        product: prodIdx >= 0 ? sb.clean_(row[prodIdx]) : '',
        offDate: dateIdx >= 0 ? formatDateIsoIfPossible(row[dateIdx]) : ''
      });
    }
  }
  return map;
}

function mergeSafeRecords(existingRec, incomingRec, incomingExt, sb, stats) {
  const existingExt = sb.parseExtendedFieldsSafe_(existingRec);
  const nextExt = {};

  // Salin field lama yang masih valid (bersihkan jika ternyata korup)
  for (const [k, v] of Object.entries(existingExt)) {
    if (typeof v === 'string') {
      const ck = detectCorruption(v);
      if (ck.cleaned) {
        stats.scrubbedExistingCells++;
        continue;
      }
      if (ck.value !== '') nextExt[k] = ck.value;
    } else if (v !== undefined && v !== null && v !== '') {
      nextExt[k] = v;
    }
  }

  // Timpa/tambah dengan field baru yang non-empty (field kosong/hasil scrub mempertahankan nilai CIS lama)
  for (const [k, v] of Object.entries(incomingExt)) {
    if (v === undefined || v === null || v === '') {
      if (nextExt[k] !== undefined && nextExt[k] !== '') stats.preservedExistingFields++;
      continue;
    }
    if (k === 'PAYMENT_SPLITS' || k === 'MERGED_FROM_IDS' || k === 'PAYMENT_SPLITS_JSON' || k === 'CUSTOMER_ID_ALIASES_JSON') continue;
    nextExt[k] = v;
  }

  // Lindungi field split-payment & alias kanonis yang sudah ada di CIS
  const hasExistingSplits = (Array.isArray(existingExt.PAYMENT_SPLITS) && existingExt.PAYMENT_SPLITS.length > 0) ||
    Boolean(existingExt.PAYMENT_SPLITS_JSON);
  if (Array.isArray(existingExt.PAYMENT_SPLITS) && existingExt.PAYMENT_SPLITS.length > 0) {
    nextExt.PAYMENT_SPLITS = existingExt.PAYMENT_SPLITS;
  }
  if (existingExt.PAYMENT_SPLITS_JSON) {
    nextExt.PAYMENT_SPLITS_JSON = existingExt.PAYMENT_SPLITS_JSON;
  }
  if (hasExistingSplits && existingExt.HARGA_SETELAH_PPN) {
    nextExt.HARGA_SETELAH_PPN = existingExt.HARGA_SETELAH_PPN;
  }
  if (Array.isArray(existingExt.MERGED_FROM_IDS) && existingExt.MERGED_FROM_IDS.length > 0) {
    nextExt.MERGED_FROM_IDS = existingExt.MERGED_FROM_IDS;
  }
  if (existingExt.CUSTOMER_ID_ALIASES_JSON && !nextExt.CUSTOMER_ID_ALIASES_JSON) {
    nextExt.CUSTOMER_ID_ALIASES_JSON = existingExt.CUSTOMER_ID_ALIASES_JSON;
  }

  const nextRec = Object.assign({}, existingRec);
  const coreFields = [
    'CUSTOMER_TYPE', 'CUSTOMER_NAME', 'COMPANY_NAME', 'CUSTOMER_CATEGORY',
    'CONTACT_PERSON', 'PHONE', 'ALTERNATIVE_PHONE', 'EMAIL', 'ADDRESS', 'CITY',
    'CUSTOMER_SOURCE', 'ASSIGNED_STAFF', 'SERVICE_TYPE',
    'SOURCE_SHEET', 'SOURCE_ROW', 'SOURCE_KEY',
    'ID_PELANGGAN', 'BRAND', 'BRANCH', 'SEGMENT', 'BANDWIDTH',
    'SITE_NAME', 'IP_ADDRESS', 'SN_ONU', 'CONTRACT_STATUS', 'MRR_AFTER_TAX'
  ];

  for (const f of coreFields) {
    // Jika pelanggan sudah memiliki Split Payment, pertahankan MRR total gabungan (jangan ditimpa 1 baris saja)
    if (f === 'MRR_AFTER_TAX' && hasExistingSplits && sb.clean_(existingRec.MRR_AFTER_TAX)) {
      nextRec.MRR_AFTER_TAX = existingRec.MRR_AFTER_TAX;
      continue;
    }
    const incVal = incomingRec[f];
    const oldVal = existingRec[f];
    const cleanOld = typeof oldVal === 'string' ? detectCorruption(oldVal) : { value: oldVal, cleaned: false };
    if (cleanOld.cleaned) stats.scrubbedExistingCells++;

    if (incVal !== undefined && incVal !== null && String(incVal).trim() !== '') {
      nextRec[f] = incVal;
    } else if (!cleanOld.cleaned && oldVal !== undefined && oldVal !== null && String(oldVal).trim() !== '') {
      nextRec[f] = oldVal;
      if (f === 'ID_PELANGGAN') stats.preservedIdsFromFallback++;
    } else {
      nextRec[f] = '';
    }
  }

  // Pertahankan catatan internal NOC (NOTES) bila sudah terisi di CIS;
  // nilai Keterangan CSV 2026 tetap tersimpan aman di EXTENDED_FIELDS_JSON.KETERANGAN.
  const oldNotesClean = detectCorruption(existingRec.NOTES);
  if (oldNotesClean.cleaned) {
    stats.scrubbedExistingCells++;
    nextRec.NOTES = sb.clean_(incomingRec.NOTES);
  } else if (oldNotesClean.value !== '') {
    nextRec.NOTES = existingRec.NOTES;
    if (sb.clean_(incomingRec.NOTES) && sb.clean_(incomingRec.NOTES) !== oldNotesClean.value) {
      stats.preservedExistingFields++;
    }
  } else {
    nextRec.NOTES = sb.clean_(incomingRec.NOTES);
  }

  // Pertahankan identitas kanonis, provinsi, & metadata audit asli
  nextRec.CUSTOMER_ID = existingRec.CUSTOMER_ID;
  nextRec.PROVINCE = sb.clean_(existingRec.PROVINCE) || sb.clean_(incomingRec.PROVINCE);
  nextRec.CUSTOMER_STATUS = incomingRec.CUSTOMER_STATUS || existingRec.CUSTOMER_STATUS;
  nextRec.EXTENDED_FIELDS_JSON = sb.serializeExtendedFieldsCompact_(nextExt);

  return { record: nextRec, ext: nextExt };
}

function compareHash(rec, sb) {
  return JSON.stringify([
    sb.clean_(rec.CUSTOMER_TYPE), sb.clean_(rec.CUSTOMER_NAME), sb.clean_(rec.COMPANY_NAME),
    sb.clean_(rec.CUSTOMER_CATEGORY), sb.clean_(rec.CUSTOMER_STATUS), sb.clean_(rec.CONTACT_PERSON),
    sb.clean_(rec.PHONE), sb.clean_(rec.ALTERNATIVE_PHONE), sb.clean_(rec.EMAIL),
    sb.clean_(rec.ADDRESS), sb.clean_(rec.CITY), sb.clean_(rec.CUSTOMER_SOURCE),
    sb.clean_(rec.ASSIGNED_STAFF), sb.clean_(rec.SERVICE_TYPE), sb.clean_(rec.NOTES),
    sb.clean_(rec.SOURCE_SHEET), sb.clean_(rec.SOURCE_KEY),
    sb.clean_(rec.ID_PELANGGAN), sb.clean_(rec.BRAND), sb.clean_(rec.BRANCH),
    sb.clean_(rec.SEGMENT), sb.clean_(rec.BANDWIDTH), sb.clean_(rec.SITE_NAME),
    sb.clean_(rec.IP_ADDRESS), sb.clean_(rec.SN_ONU), sb.clean_(rec.CONTRACT_STATUS),
    sb.clean_(rec.MRR_AFTER_TAX), sb.clean_(rec.EXTENDED_FIELDS_JSON)
  ]);
}

function buildExistingIndexes(customers, sites, sb) {
  const byCustId = new Map();
  const bySheetFb = new Map();
  const bySheetSiteFb = new Map();
  const bySheetSiteId = new Map();
  const bySheetExtId = new Map();
  const byGlobalExtId = new Map();
  const bySheetKey = new Map();
  const bySheetName = new Map();
  const bySheetBaseName = new Map();
  const byBlankSheetName = new Map();

  for (const c of customers) {
    if (sb.isTrue_(c.IS_DELETED)) continue;
    const cid = sb.clean_(c.CUSTOMER_ID);
    if (cid) byCustId.set(cid, c);
    const ext = sb.parseExtendedFieldsSafe_(c);
    const sSheet = sb.clean_(c.SOURCE_SHEET).toUpperCase();
    const fb = sb.clean_(ext.NO_FB).toUpperCase();
    const siteId = sb.clean_(ext.SITE_ID).toUpperCase();
    const extId = normalizeValidExtId(c.ID_PELANGGAN, ext, sb);
    const sKey = sb.clean_(c.SOURCE_KEY);
    const rawNm = c.COMPANY_NAME || c.CUSTOMER_NAME;
    const normName = normalizeSafeName(rawNm, sb);
    const baseName = baseEntityKey(rawNm, sb);

    if (sSheet && fb) {
      const k = `${sSheet}|${fb}`;
      if (!bySheetFb.has(k)) bySheetFb.set(k, []);
      bySheetFb.get(k).push(c);
    }
    if (sSheet && siteId && siteId !== 'COMPLIMENT' && !bySheetSiteId.has(`${sSheet}|${siteId}`)) {
      bySheetSiteId.set(`${sSheet}|${siteId}`, c);
    }
    if (sSheet && extId) {
      const k = `${sSheet}|${extId}`;
      if (!bySheetExtId.has(k)) bySheetExtId.set(k, []);
      bySheetExtId.get(k).push(c);
    }
    if (extId) {
      if (!byGlobalExtId.has(extId)) byGlobalExtId.set(extId, []);
      byGlobalExtId.get(extId).push(c);
    }
    if (sSheet && sKey && !/^ROW_\d+$/.test(sKey) && !bySheetKey.has(`${sSheet}|${sKey}`)) {
      bySheetKey.set(`${sSheet}|${sKey}`, c);
    }
    if (sSheet && normName) {
      const k = `${sSheet}|${normName}`;
      if (!bySheetName.has(k)) bySheetName.set(k, []);
      bySheetName.get(k).push(c);
    }
    if (sSheet && baseName && baseName.length >= 4) {
      const k = `${sSheet}|${baseName}`;
      if (!bySheetBaseName.has(k)) bySheetBaseName.set(k, []);
      bySheetBaseName.get(k).push(c);
    }
    if (!sSheet && normName && !byBlankSheetName.has(normName)) byBlankSheetName.set(normName, c);
    if (!sSheet && baseName && baseName.length >= 4 && !byBlankSheetName.has(baseName)) byBlankSheetName.set(baseName, c);
  }

  // Index NO_FB dari PELANGGAN_SITES agar baris sekunder & baris =AI() (ID kosong) tetap menempel ke induk kanonis
  for (const s of (sites || [])) {
    if (sb.isTrue_(s.IS_DELETED)) continue;
    const cid = sb.clean_(s.CUSTOMER_ID);
    const parent = cid ? byCustId.get(cid) : null;
    if (!parent) continue;
    const siteSh = sb.clean_(s.SOURCE_SHEET).toUpperCase();
    const parentSh = sb.clean_(parent.SOURCE_SHEET).toUpperCase();
    const fb = sb.clean_(s.NO_FB).toUpperCase();
    if (!fb) continue;
    if (siteSh && !bySheetSiteFb.has(`${siteSh}|${fb}`)) bySheetSiteFb.set(`${siteSh}|${fb}`, parent);
    if (parentSh && !bySheetSiteFb.has(`${parentSh}|${fb}`)) bySheetSiteFb.set(`${parentSh}|${fb}`, parent);
  }

  return {
    byCustId, bySheetFb, bySheetSiteFb, bySheetSiteId,
    bySheetExtId, byGlobalExtId, bySheetKey,
    bySheetName, bySheetBaseName, byBlankSheetName
  };
}

function isMissingCompanyIdentity(cand, sb) {
  if (!cand) return false;
  if (sb.clean_(cand.COMPANY_NAME) !== '') return false;
  const ext = sb.parseExtendedFieldsSafe_(cand);
  return sb.clean_(ext.PERUSAHAAN) === '';
}

function isCompatibleForExactKey(cand, row, groupName, sb, exactKeyIsFbOrSite) {
  if (areCompatibleEntityNames(groupName, sb.clean_(cand.COMPANY_NAME || cand.CUSTOMER_NAME), sb)) {
    return true;
  }
  // Tangani kasus impor lama SIMAYA saat COMPANY_NAME & ext.PERUSAHAAN kosong sehingga CUSTOMER_NAME jatuh ke NAMA_PIC:
  // (mis. CUSTOMER_NAME='Ivan Gumilar', COMPANY_NAME='', NO_FB='20260110' vs CSV 'CV Bambu Runcing Festival').
  if (isMissingCompanyIdentity(cand, sb)) {
    const ext = sb.parseExtendedFieldsSafe_(cand);
    const candFb = sb.clean_(ext.NO_FB).toUpperCase();
    const rowFb = sb.clean_(row && row.noFb).toUpperCase();
    if (exactKeyIsFbOrSite || (candFb && rowFb && candFb === rowFb)) {
      return true;
    }
    const candPic = normalizeSafeName(cand.CONTACT_PERSON || cand.CUSTOMER_NAME, sb);
    const rowPic = normalizeSafeName(row && row.ext && row.ext.NAMA_PIC, sb);
    if (candPic && rowPic && (candPic === rowPic || diceSimilarity(candPic, rowPic) >= 0.8)) {
      return true;
    }
  }
  return false;
}

function findMatchingCustomer(groupRows, idx, sb) {
  const sheet = groupRows[0].sourceSheet.toUpperCase();
  const groupName = sb.clean_(groupRows[0].rec.COMPANY_NAME || groupRows[0].rec.CUSTOMER_NAME);
  const groupBase = baseEntityKey(groupName, sb);
  const groupExtId = groupRows.find(r => r.validExtId)?.validExtId || '';

  // 1. Exact SOURCE_SHEET + NO_FB di MASTER_PELANGGAN (tahan re-numbering ID_PELANGGAN & tangani COMPANY_NAME kosong fallback PIC)
  for (const r of groupRows) {
    if (r.noFb && idx.bySheetFb.has(`${sheet}|${r.noFb}`)) {
      const cands = idx.bySheetFb.get(`${sheet}|${r.noFb}`);
      const compatible = cands.find(cand => isCompatibleForExactKey(cand, r, groupName, sb, true));
      if (compatible) return { customer: compatible, matchedViaSite: false, matchBy: 'NO_FB' };
    }
  }
  // 2. Exact SOURCE_SHEET + SITE_ID
  for (const r of groupRows) {
    if (r.siteId && r.siteId !== 'COMPLIMENT' && idx.bySheetSiteId.has(`${sheet}|${r.siteId}`)) {
      const cand = idx.bySheetSiteId.get(`${sheet}|${r.siteId}`);
      if (isCompatibleForExactKey(cand, r, groupName, sb, true)) {
        return { customer: cand, matchedViaSite: false, matchBy: 'SITE_ID' };
      }
    }
  }
  // 3. Exact SOURCE_SHEET + valid ID_PELANGGAN (wajib kompatibel nama / fuzzy >= 0.78 atau COMPANY_NAME kosong + NO_FB/PIC cocok)
  for (const r of groupRows) {
    if (r.validExtId && idx.bySheetExtId.has(`${sheet}|${r.validExtId}`)) {
      const cands = idx.bySheetExtId.get(`${sheet}|${r.validExtId}`);
      const compatible = cands.find(cand => isCompatibleForExactKey(cand, r, groupName, sb, false));
      if (compatible) return { customer: compatible, matchedViaSite: false, matchBy: 'ID_PELANGGAN' };
    }
  }
  // 4. Exact SOURCE_SHEET + Nama Perusahaan (normName / baseEntityKey) — menangani 453+ re-numbering ID_PELANGGAN dari 01_CIFO ke 12_CIFO 2026!
  const pickByName = (list) => {
    if (!list || !list.length) return null;
    if (groupExtId) {
      const exactId = list.find(c => normalizeValidExtId(c.ID_PELANGGAN, sb.parseExtendedFieldsSafe_(c), sb) === groupExtId);
      if (exactId) return exactId;
    }
    return list[0];
  };
  for (const r of groupRows) {
    if (r.normName && idx.bySheetName.has(`${sheet}|${r.normName}`)) {
      const cand = pickByName(idx.bySheetName.get(`${sheet}|${r.normName}`));
      if (cand) return { customer: cand, matchedViaSite: false, matchBy: 'NAME' };
    }
  }
  if (groupBase && groupBase.length >= 4 && idx.bySheetBaseName.has(`${sheet}|${groupBase}`)) {
    const cand = pickByName(idx.bySheetBaseName.get(`${sheet}|${groupBase}`));
    if (cand) return { customer: cand, matchedViaSite: false, matchBy: 'BASE_NAME' };
  }
  // 5. Exact SOURCE_SHEET + NO_FB di PELANGGAN_SITES (menyelamatkan 65 baris =AI() SIMAYA & 66 baris site CIFO agar tidak membuat CUS ganda!)
  for (const r of groupRows) {
    if (r.noFb && idx.bySheetSiteFb.has(`${sheet}|${r.noFb}`)) {
      const parent = idx.bySheetSiteFb.get(`${sheet}|${r.noFb}`);
      return { customer: parent, matchedViaSite: true, matchBy: 'SITE_NO_FB' };
    }
  }
  // 6. Global valid ID_PELANGGAN jika SOURCE_SHEET lama kosong atau sama & kompatibel
  for (const r of groupRows) {
    if (r.validExtId && idx.byGlobalExtId.has(r.validExtId)) {
      const cands = idx.byGlobalExtId.get(r.validExtId);
      const compatible = cands.find(cand => {
        const cs = sb.clean_(cand.SOURCE_SHEET).toUpperCase();
        return (!cs || cs === sheet) && isCompatibleForExactKey(cand, r, groupName, sb, false);
      });
      if (compatible) return { customer: compatible, matchedViaSite: false, matchBy: 'GLOBAL_ID' };
    }
  }
  // 7. Blank SOURCE_SHEET (mis. import Local Loop manual) cocok nama
  for (const r of groupRows) {
    if (!r.normName) continue;
    const cand = idx.byBlankSheetName.get(r.normName) || (groupBase.length >= 4 ? idx.byBlankSheetName.get(groupBase) : null);
    if (cand) return { customer: cand, matchedViaSite: false, matchBy: 'BLANK_SHEET_NAME' };
  }
  // 8. SOURCE_SHEET + SOURCE_KEY (dengan cek nama / PIC kosong)
  for (const r of groupRows) {
    const sk = sb.clean_(r.rec.SOURCE_KEY);
    if (sk && !/^ROW_\d+$/.test(sk) && idx.bySheetKey.has(`${sheet}|${sk}`)) {
      const cand = idx.bySheetKey.get(`${sheet}|${sk}`);
      if (isCompatibleForExactKey(cand, r, groupName, sb, false)) {
        return { customer: cand, matchedViaSite: false, matchBy: 'SOURCE_KEY' };
      }
    }
  }
  return null;
}

function groupIncomingRows(allRows, sb, stats) {
  const buckets = new Map();
  const bucketOrder = [];

  for (const item of allRows) {
    const rawName = sb.clean_(item.rec.COMPANY_NAME || item.rec.CUSTOMER_NAME);
    let bucketKey = '';
    if (item.validExtId) {
      bucketKey = `${item.sourceSheet}|ID:${item.validExtId}`;
    } else if (item.normName) {
      bucketKey = `${item.sourceSheet}|NAME:${item.normName}`;
    } else if (item.noFb) {
      bucketKey = `${item.sourceSheet}|FB:${item.noFb}`;
    } else {
      bucketKey = `${item.sourceSheet}|ROW:${item.rowNum}`;
    }

    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, []);
      bucketOrder.push(bucketKey);
    }
    const subGroups = buckets.get(bucketKey);

    if (item.validExtId) {
      // Cegah penggabungan salah akibat typo copy-paste ID_PELANGGAN antar perusahaan berbeda!
      let target = null;
      for (const sg of subGroups) {
        if (areCompatibleEntityNames(rawName, sg.repName, sb)) {
          target = sg;
          break;
        }
      }
      if (!target) {
        target = { repName: rawName, rows: [] };
        subGroups.push(target);
      }
      target.rows.push(item);
    } else {
      if (!subGroups.length) subGroups.push({ repName: rawName, rows: [] });
      subGroups[0].rows.push(item);
    }
  }

  const orderedGroups = [];
  for (const k of bucketOrder) {
    const subGroups = buckets.get(k);
    if (subGroups.length > 1 && stats && Array.isArray(stats.idCollisionsDetected)) {
      stats.idCollisionsDetected.push({
        key: k,
        entities: subGroups.map(sg => `${sg.repName} (${sg.rows.length} baris)`)
      });
    }
    for (const sg of subGroups) {
      const arr = sg.rows.slice().sort((a, b) => {
        const sa = STATUS_RANK[a.rec.CUSTOMER_STATUS] || 0;
        const sbRank = STATUS_RANK[b.rec.CUSTOMER_STATUS] || 0;
        if (sa !== sbRank) return sbRank - sa;
        if (a.period !== b.period) return b.period - a.period;
        if (a.filledCount !== b.filledCount) return b.filledCount - a.filledCount;
        return a.rowNum - b.rowNum;
      });
      orderedGroups.push(arr);
    }
  }
  return orderedGroups;
}

function pickAggregatedStatus(groupRows) {
  if (groupRows.some(r => r.rec.CUSTOMER_STATUS === 'Active')) return 'Active';
  if (groupRows.some(r => r.rec.CUSTOMER_STATUS === 'Suspended')) return 'Suspended';
  if (groupRows.some(r => r.rec.CUSTOMER_STATUS === 'Prospect')) return 'Prospect';
  if (groupRows.some(r => r.rec.CUSTOMER_STATUS === 'Draft')) return 'Draft';
  return 'Inactive';
}

function siteSignature(customerId, siteName, noFb, ipAddr, price, bw, sb) {
  return [
    sb.clean_(customerId),
    sb.clean_(siteName).toLowerCase(),
    sb.clean_(noFb).toLowerCase(),
    sb.clean_(ipAddr).toLowerCase(),
    sb.clean_(price).toLowerCase(),
    sb.clean_(bw).toLowerCase()
  ].join('|');
}

function buildSiteRowPayload(siteRecordId, customerId, companyName, item, actor, now, sb) {
  const rec = item.rec;
  const ext = item.ext;
  const siteLabel = sb.clean_(rec.SITE_NAME) || sb.clean_(ext.SITE) ||
    (sb.clean_(rec.SERVICE_TYPE)
      ? (sb.clean_(rec.SERVICE_TYPE) + (sb.clean_(rec.BANDWIDTH) ? ` ${sb.clean_(rec.BANDWIDTH)}` : ''))
      : `${item.sourceSheet} Row ${item.rowNum}`);
  const priceExc = sb.clean_(ext.HARGA_SEBELUM_PPN) || sb.clean_(rec.MRR_AFTER_TAX);
  return {
    SITE_RECORD_ID: siteRecordId,
    CUSTOMER_ID: customerId,
    COMPANY_NAME: companyName,
    SOURCE_SHEET: item.sourceSheet,
    SOURCE_TAB: 'SYNC_2026_CSV',
    NO_FB: sb.clean_(ext.NO_FB),
    EXTERNAL_CUSTOMER_ID: item.validExtId,
    SITE_NAME: siteLabel,
    BANDWIDTH: sb.clean_(rec.BANDWIDTH),
    SERVICE_NAME: sb.clean_(rec.SERVICE_TYPE),
    TECH_CLIENT_NAME: sb.clean_(ext.NAMA_BY_TEKNIS),
    SITE_BY_OLT: sb.clean_(ext.SITE_BY_OLT),
    SN_ONU: sb.clean_(rec.SN_ONU),
    TECH_SERVICE: sb.clean_(ext.LAYANAN_BY_TEKNIS),
    IP_ADDRESS: sb.clean_(rec.IP_ADDRESS),
    ADDITIONAL_IP: sb.clean_(ext.IP_ADDRESS_TAMBAHAN),
    START_DATE: sb.clean_(ext.TANGGAL_MASUK),
    END_DATE: sb.clean_(ext.TANGGAL_KELUAR || ext.TANGGAL_BERHENTI_BERLANGGANAN),
    INSTALL_ADDRESS: sb.clean_(rec.ADDRESS),
    PRICE_EXC_PPN: priceExc,
    SITE_STATUS: rec.CUSTOMER_STATUS || 'Active',
    MATCH_STATUS: 'Matched',
    STATUS_REASON: `Sinkronisasi dataset 2026 (${item.fileLabel} baris #${item.rowNum})`,
    NOTES: [
      `Row #${item.rowNum}`,
      sb.clean_(ext.PAYMENT_METHOD) ? `Payment: ${sb.clean_(ext.PAYMENT_METHOD)}` : '',
      sb.clean_(rec.MRR_AFTER_TAX) ? sb.clean_(rec.MRR_AFTER_TAX) : ''
    ].filter(Boolean).join(' | '),
    CREATED_AT: now,
    CREATED_BY: actor,
    UPDATED_AT: now,
    UPDATED_BY: actor,
    IS_DELETED: false
  };
}

function resolveCliAdminActor(sb) {
  const users = sb.readObjects_(sb.DB.USERS) || [];
  const active = users.filter(u => sb.clean_(u.STATUS).toLowerCase() === 'active');
  const picked = active.find(u => sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN) ||
    active.find(u => sb.clean_(u.ROLE) === sb.ROLES.ADMIN) ||
    active[0];
  return picked ? sb.clean_(picked.EMAIL || picked.NAME || 'SYNC_2026') : 'SYNC_2026';
}

function writeBackupSnapshot(backupDir, customers, sites, settingsRows) {
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const outFile = path.join(backupDir, `cis-customers-backup-${ts}.json`);
  const payload = {
    createdAt: new Date().toISOString(),
    tableCounts: {
      MASTER_PELANGGAN: customers.length,
      PELANGGAN_SITES: sites.length,
      PENGATURAN: settingsRows.length
    },
    MASTER_PELANGGAN: customers,
    PELANGGAN_SITES: sites,
    PENGATURAN_SYNC_KEYS: settingsRows.filter(r =>
      String(r.SETTING_KEY || '').startsWith('LAST_SOURCE_SYNC')
    )
  };
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf8');
  return outFile;
}

async function syncCustomers2026WithRuntime(runtime, opts = {}) {
  const rootDir = runtime.rootDir || path.resolve(__dirname, '..');
  const { sourceLabel, files } = loadCsvSourceFiles(opts, rootDir);
  const dryRun = opts.apply ? false : true;
  const backupDir = opts.backupDir
    ? path.resolve(opts.backupDir)
    : path.join(rootDir, 'scratch', 'backups');

  return runtime.store.enqueue(async () => {
    const sb = runtime.sandbox;
    const actor = resolveCliAdminActor(sb);
    const now = new Date();
    const nowIso = now.toISOString();

    const stats = {
      sourceLabel,
      mode: dryRun ? 'DRY_RUN' : 'APPLY',
      perSheetRows: {},
      cleanedFormulaCells: 0,
      cleanedErrorCells: 0,
      cleanedByColumn: {},
      scrubbedExistingCells: 0,
      preservedExistingFields: 0,
      preservedIdsFromFallback: 0,
      backfilledSiteIds: 0,
      backfilledFlags: 0,
      backfilledMissingRows: [],
      customersBefore: 0,
      customersInserted: 0,
      customersUpdated: 0,
      customersUnchanged: 0,
      sitesBefore: 0,
      sitesInserted: 0,
      sitesUpdated: 0,
      splitPaymentAdded: 0,
      groupedCanonicalEntities: 0,
      idPelangganRenumbered: 0,
      matchedViaSite: 0,
      matchBreakdown: {},
      insertedSamples: [],
      idCollisionsDetected: [],
      off2026Conflicts: [],
      backupFile: '',
      validation: null
    };

    // 1. Parse seluruh CSV utama + backfill 01_CIFO.csv
    const parsedBySheet = {};
    for (const src of PRIMARY_SOURCES) {
      const txt = files.get(src.file);
      if (!txt) {
        throw new Error(`File wajib tidak ditemukan dalam sumber CSV: ${src.file}`);
      }
      const rows = parseSheetRecords(txt, src.sheet, src.label, sb, stats);
      parsedBySheet[src.sheet] = rows;
      stats.perSheetRows[src.sheet] = rows.length;
    }

    if (files.has(BACKFILL_CIFO_FILE)) {
      const cifo01Rows = parseSheetRecords(
        files.get(BACKFILL_CIFO_FILE),
        'CIFO',
        BACKFILL_CIFO_FILE,
        sb,
        { cleanedFormulaCells: 0, cleanedErrorCells: 0, cleanedByColumn: {} }
      );
      parsedBySheet.CIFO = buildBackfillFrom01Cifo(parsedBySheet.CIFO, cifo01Rows, sb, stats);
      stats.perSheetRows.CIFO_AFTER_BACKFILL = parsedBySheet.CIFO.length;
    }

    const allIncoming = []
      .concat(parsedBySheet.CIFO || [])
      .concat(parsedBySheet.SIMAYA || [])
      .concat(parsedBySheet.FORTIVA || []);

    // 2. Deteksi peringatan konflik 09_OFF 2026.csv (read-only, tanpa auto-ubah status)
    const offMap = buildOff2026Map(files.get(OFF_2026_FILE), sb);
    for (const item of allIncoming) {
      if (!item.noFb || !offMap.has(item.noFb)) continue;
      if (item.rec.CUSTOMER_STATUS !== 'Inactive') {
        const off = offMap.get(item.noFb);
        stats.off2026Conflicts.push({
          noFb: item.noFb,
          sourceSheet: item.sourceSheet,
          company: sb.clean_(item.rec.COMPANY_NAME || item.rec.CUSTOMER_NAME),
          status2026: item.rec.CUSTOMER_STATUS,
          offDate: off.offDate
        });
      }
    }

    // 3. Muat snapshot existing CIS (clone pada dry-run agar cache tidak termutasi)
    const rawCustomers = sb.readObjects_(sb.DB.CUSTOMERS) || [];
    const rawSites = sb.readObjects_(sb.DB.SITES) || [];
    const rawSettings = sb.readObjects_(sb.DB.SETTINGS) || [];
    const existingCustomers = dryRun ? rawCustomers.map(c => Object.assign({}, c)) : rawCustomers;
    const existingSites = dryRun ? rawSites.map(s => Object.assign({}, s)) : rawSites;

    stats.customersBefore = existingCustomers.filter(c => !sb.isTrue_(c.IS_DELETED)).length;
    stats.sitesBefore = existingSites.filter(s => !sb.isTrue_(s.IS_DELETED)).length;

    // 4. Backup JSON sebelum menulis pada mode --apply
    if (!dryRun) {
      stats.backupFile = writeBackupSnapshot(backupDir, rawCustomers, rawSites, rawSettings);
    }

    // Hitung sequence ID terbesar
    let maxCusNum = 0;
    for (const c of existingCustomers) {
      const m = sb.clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
      if (m) maxCusNum = Math.max(maxCusNum, parseInt(m[1], 10));
    }
    const nextCusId = () => {
      maxCusNum++;
      return 'CUS-' + String(maxCusNum).padStart(4, '0');
    };

    let maxSiteNum = 0;
    const siteByCustFb = new Map();
    const siteBySig = new Map();
    for (const s of existingSites) {
      const m = sb.clean_(s.SITE_RECORD_ID).match(/^SIT-(\d+)$/i);
      if (m) maxSiteNum = Math.max(maxSiteNum, parseInt(m[1], 10));
      if (sb.isTrue_(s.IS_DELETED)) continue;
      const cid = sb.clean_(s.CUSTOMER_ID);
      const fb = sb.clean_(s.NO_FB).toUpperCase();
      if (cid && fb && !siteByCustFb.has(`${cid}|${fb}`)) siteByCustFb.set(`${cid}|${fb}`, s);
      const sig = siteSignature(cid, s.SITE_NAME, s.NO_FB, s.IP_ADDRESS, s.PRICE_EXC_PPN, s.BANDWIDTH, sb);
      if (!siteBySig.has(sig)) siteBySig.set(sig, s);
    }
    const nextSiteId = () => {
      maxSiteNum++;
      return 'SIT-' + String(maxSiteNum).padStart(4, '0');
    };

    const idx = buildExistingIndexes(existingCustomers, existingSites, sb);
    const groups = groupIncomingRows(allIncoming, sb, stats);
    stats.groupedCanonicalEntities = groups.length;

    const toInsertCust = [];
    const toUpdateCustMap = new Map();
    const toInsertSites = [];
    const toUpdateSitesMap = new Map();
    const claimedCustObj = new Map();

    const registerCustInIndexes = (custObj) => {
      const ext = sb.parseExtendedFieldsSafe_(custObj);
      const cid = sb.clean_(custObj.CUSTOMER_ID);
      if (cid) idx.byCustId.set(cid, custObj);
      const sh = sb.clean_(custObj.SOURCE_SHEET).toUpperCase();
      const fb = sb.clean_(ext.NO_FB).toUpperCase();
      const extId = normalizeValidExtId(custObj.ID_PELANGGAN, ext, sb);
      const rawNm = custObj.COMPANY_NAME || custObj.CUSTOMER_NAME;
      const nm = normalizeSafeName(rawNm, sb);
      const bn = baseEntityKey(rawNm, sb);
      if (sh && fb) {
        const k = `${sh}|${fb}`;
        if (!idx.bySheetFb.has(k)) idx.bySheetFb.set(k, []);
        idx.bySheetFb.get(k).push(custObj);
      }
      if (sh && extId) {
        const k = `${sh}|${extId}`;
        if (!idx.bySheetExtId.has(k)) idx.bySheetExtId.set(k, []);
        idx.bySheetExtId.get(k).push(custObj);
      }
      if (extId) {
        if (!idx.byGlobalExtId.has(extId)) idx.byGlobalExtId.set(extId, []);
        idx.byGlobalExtId.get(extId).push(custObj);
      }
      if (sh && nm) {
        const k = `${sh}|${nm}`;
        if (!idx.bySheetName.has(k)) idx.bySheetName.set(k, []);
        idx.bySheetName.get(k).push(custObj);
      }
      if (sh && bn && bn.length >= 4) {
        const k = `${sh}|${bn}`;
        if (!idx.bySheetBaseName.has(k)) idx.bySheetBaseName.set(k, []);
        idx.bySheetBaseName.get(k).push(custObj);
      }
    };

    // 5. Reconcile per entitas kanonis
    for (const groupRows of groups) {
      const primary = groupRows[0];
      const aggregatedStatus = pickAggregatedStatus(groupRows);
      const primaryRecCopy = Object.assign({}, primary.rec, { CUSTOMER_STATUS: aggregatedStatus });

      const matchRes = findMatchingCustomer(groupRows, idx, sb);
      const matchedExisting = matchRes ? matchRes.customer : null;
      const matchedViaSite = matchRes ? Boolean(matchRes.matchedViaSite) : false;
      if (matchRes) {
        stats.matchBreakdown[matchRes.matchBy] = (stats.matchBreakdown[matchRes.matchBy] || 0) + 1;
        if (matchedViaSite) stats.matchedViaSite++;
      }

      let masterObj = null;
      let masterExt = null;
      let isNewMaster = false;
      let secondaryStartIdx = 1;

      if (matchedExisting) {
        const alreadyClaimed = claimedCustObj.has(matchedExisting.CUSTOMER_ID);
        if (alreadyClaimed || matchedViaSite) {
          // Baris sekunder yang menempel ke induk existing (via PELANGGAN_SITES atau grup bentrok):
          // JANGAN timpa field utama induk! Proses seluruh baris grup ini sebagai site/split sekunder.
          masterObj = alreadyClaimed ? claimedCustObj.get(matchedExisting.CUSTOMER_ID) : matchedExisting;
          masterExt = sb.parseExtendedFieldsSafe_(masterObj);
          secondaryStartIdx = 0;
          // Naikkan status induk hanya jika ada baris sekunder berperingkat lebih tinggi (Active > Suspended > Inactive)
          const oldRank = STATUS_RANK[sb.clean_(masterObj.CUSTOMER_STATUS)] || 0;
          const incRank = STATUS_RANK[aggregatedStatus] || 0;
          if (incRank > oldRank) {
            masterObj.CUSTOMER_STATUS = aggregatedStatus;
            masterObj.UPDATED_AT = now;
            masterObj.UPDATED_BY = actor;
            masterObj.LAST_SYNCED_AT = nowIso;
            if (masterObj._row && !toUpdateCustMap.has(masterObj.CUSTOMER_ID)) {
              toUpdateCustMap.set(masterObj.CUSTOMER_ID, masterObj);
              stats.customersUpdated++;
            }
          }
          if (!alreadyClaimed) {
            claimedCustObj.set(masterObj.CUSTOMER_ID, masterObj);
          }
        } else {
          const oldExtIdClean = normalizeValidExtId(matchedExisting.ID_PELANGGAN, sb.parseExtendedFieldsSafe_(matchedExisting), sb);
          const newExtIdClean = normalizeValidExtId(primaryRecCopy.ID_PELANGGAN, primary.ext, sb);
          const beforeH = compareHash(matchedExisting, sb);
          const merged = mergeSafeRecords(matchedExisting, primaryRecCopy, primary.ext, sb, stats);
          masterObj = merged.record;
          masterExt = merged.ext;
          claimedCustObj.set(masterObj.CUSTOMER_ID, masterObj);
          if (oldExtIdClean && newExtIdClean && oldExtIdClean !== newExtIdClean) {
            stats.idPelangganRenumbered++;
          }
          const afterH = compareHash(masterObj, sb);
          if (beforeH !== afterH) {
            masterObj.UPDATED_AT = now;
            masterObj.UPDATED_BY = actor;
            masterObj.LAST_SYNCED_AT = nowIso;
            toUpdateCustMap.set(masterObj.CUSTOMER_ID, masterObj);
            stats.customersUpdated++;
          } else {
            stats.customersUnchanged++;
          }
        }
      } else {
        const newId = nextCusId();
        masterObj = Object.assign({
          CUSTOMER_ID: newId,
          CREATED_AT: now,
          CREATED_BY: actor,
          UPDATED_AT: '',
          UPDATED_BY: '',
          DELETED_AT: '',
          DELETED_BY: '',
          IS_DELETED: false,
          COMPLETENESS_STATUS: 'Incomplete',
          LAST_SYNCED_AT: nowIso
        }, primaryRecCopy);
        masterExt = sb.parseExtendedFieldsSafe_(masterObj);
        isNewMaster = true;
        toInsertCust.push(masterObj);
        claimedCustObj.set(newId, masterObj);
        registerCustInIndexes(masterObj);
        stats.customersInserted++;
        if (stats.insertedSamples.length < 25) {
          stats.insertedSamples.push({
            sheet: primary.sourceSheet,
            id: primary.validExtId || '(kosong)',
            noFb: primary.noFb || '-',
            name: sb.clean_(primary.rec.COMPANY_NAME || primary.rec.CUSTOMER_NAME),
            status: aggregatedStatus
          });
        }
      }

      const compDisplay = sb.clean_(masterObj.COMPANY_NAME || masterObj.CUSTOMER_NAME);
      const cid = sb.clean_(masterObj.CUSTOMER_ID);

      // Pastikan jika ada site existing untuk NO_FB baris utama, statusnya ikut terbarui
      if (secondaryStartIdx === 1 && primary.noFb && siteByCustFb.has(`${cid}|${primary.noFb}`)) {
        const existingPrimarySite = siteByCustFb.get(`${cid}|${primary.noFb}`);
        if (sb.clean_(existingPrimarySite.SITE_STATUS) !== primary.rec.CUSTOMER_STATUS) {
          existingPrimarySite.SITE_STATUS = primary.rec.CUSTOMER_STATUS;
          existingPrimarySite.UPDATED_AT = now;
          existingPrimarySite.UPDATED_BY = actor;
          if (existingPrimarySite._row) toUpdateSitesMap.set(existingPrimarySite.SITE_RECORD_ID, existingPrimarySite);
          stats.sitesUpdated++;
        }
      }

      // 6. Rekonsiliasi baris sekunder (Split Payment vs Multi-Site Bundling)
      for (let i = secondaryStartIdx; i < groupRows.length; i++) {
        const sec = groupRows[i];
        const samePhysical = typeof sb.isSamePhysicalSiteRecords_ === 'function'
          ? sb.isSamePhysicalSiteRecords_(masterObj, sec.rec, compDisplay)
          : (!sb.clean_(sec.rec.SITE_NAME) || sb.clean_(sec.rec.SITE_NAME).toLowerCase() === sb.clean_(masterObj.SITE_NAME).toLowerCase());

        const secPm = sb.clean_(sec.ext.PAYMENT_METHOD).toLowerCase();
        const masterPm = sb.clean_(masterExt.PAYMENT_METHOD).toLowerCase();
        const payBlob = [sec.rec.SERVICE_TYPE, sec.rec.BANDWIDTH, sec.rec.NOTES, sec.ext.LAYANAN, secPm].filter(Boolean).join(' ');
        const payMeta = typeof sb.detectPaymentComponentMeta_ === 'function'
          ? sb.detectPaymentComponentMeta_(payBlob, compDisplay)
          : { hasExplicitKeyword: false, method: 'Split Billing', partnerProduct: '' };
        const diffPaymentMethod = secPm && masterPm && secPm !== masterPm;

        if (samePhysical && (payMeta.hasExplicitKeyword || diffPaymentMethod) && typeof sb.ensureMasterBaseSplitComponent_ === 'function') {
          const pAmt = sb.parseCurrencyNumber_(sec.ext.HARGA_SEBELUM_PPN || sec.rec.MRR_AFTER_TAX) || 0;
          if (pAmt > 0 || payMeta.hasExplicitKeyword) {
            const spRes = sb.ensureMasterBaseSplitComponent_(masterObj, masterExt, {
              method: payMeta.hasExplicitKeyword ? payMeta.method : (sb.clean_(sec.ext.PAYMENT_METHOD) || 'Split Billing'),
              partnerProduct: payMeta.partnerProduct || '',
              serviceLabel: sb.clean_(sec.rec.SERVICE_TYPE || sec.ext.LAYANAN) + (sb.clean_(sec.rec.BANDWIDTH) ? ` ${sb.clean_(sec.rec.BANDWIDTH)}` : ''),
              noFb: sb.clean_(sec.ext.NO_FB),
              amount: pAmt,
              periodStart: sb.clean_(sec.ext.TANGGAL_MASUK),
              periodEnd: sb.clean_(sec.ext.TANGGAL_KELUAR || sec.ext.TANGGAL_BERHENTI_BERLANGGANAN),
              status: sec.rec.CUSTOMER_STATUS || 'Active',
              notes: `Split payment dari ${sec.fileLabel} baris #${sec.rowNum}`
            });
            if (spRes && spRes.added) {
              masterExt = spRes.ext;
              if (spRes.summary && spRes.summary.totalAmount > 0) {
                masterObj.MRR_AFTER_TAX = sb.formatRupiah_(spRes.summary.totalAmount);
                masterExt.HARGA_SETELAH_PPN = masterObj.MRR_AFTER_TAX;
              }
              masterObj.EXTENDED_FIELDS_JSON = sb.serializeExtendedFieldsCompact_(masterExt);
              masterObj.UPDATED_AT = now;
              masterObj.UPDATED_BY = actor;
              masterObj.LAST_SYNCED_AT = nowIso;
              if (!isNewMaster && masterObj._row) {
                toUpdateCustMap.set(masterObj.CUSTOMER_ID, masterObj);
              }
              stats.splitPaymentAdded++;
            }
          }
          continue;
        }

        // Multi-site bundling: upsert aman di PELANGGAN_SITES (prioritaskan signature persis agar NO_FB ganda tetap idempoten)
        const candPayload = buildSiteRowPayload('', cid, compDisplay, sec, actor, now, sb);
        const existingSite = siteBySig.get(siteSignature(cid, candPayload.SITE_NAME, candPayload.NO_FB, candPayload.IP_ADDRESS, candPayload.PRICE_EXC_PPN, candPayload.BANDWIDTH, sb)) ||
          (sec.noFb && siteByCustFb.get(`${cid}|${sec.noFb}`));

        if (existingSite) {
          let changed = false;
          const siteFields = [
            'SITE_NAME', 'BANDWIDTH', 'SERVICE_NAME', 'TECH_CLIENT_NAME',
            'SITE_BY_OLT', 'SN_ONU', 'TECH_SERVICE', 'IP_ADDRESS', 'ADDITIONAL_IP',
            'START_DATE', 'END_DATE', 'INSTALL_ADDRESS', 'PRICE_EXC_PPN', 'SITE_STATUS'
          ];
          for (const sf of siteFields) {
            const nv = sb.clean_(candPayload[sf]);
            if (nv && nv !== sb.clean_(existingSite[sf])) {
              existingSite[sf] = nv;
              changed = true;
            }
          }
          if (changed) {
            existingSite.UPDATED_AT = now;
            existingSite.UPDATED_BY = actor;
            if (existingSite._row) toUpdateSitesMap.set(existingSite.SITE_RECORD_ID, existingSite);
            stats.sitesUpdated++;
          }
        } else {
          candPayload.SITE_RECORD_ID = nextSiteId();
          toInsertSites.push(candPayload);
          if (sec.noFb) siteByCustFb.set(`${cid}|${sec.noFb}`, candPayload);
          siteBySig.set(
            siteSignature(cid, candPayload.SITE_NAME, candPayload.NO_FB, candPayload.IP_ADDRESS, candPayload.PRICE_EXC_PPN, candPayload.BANDWIDTH, sb),
            candPayload
          );
          stats.sitesInserted++;
        }
      }
    }

    // 7. Commit hanya jika mode --apply
    if (!dryRun) {
      const toUpdateCust = Array.from(toUpdateCustMap.values()).filter(r => r._row);
      const toUpdateSites = Array.from(toUpdateSitesMap.values()).filter(r => r._row);

      if (toInsertCust.length > 0) sb.appendObjectsBatch_(sb.DB.CUSTOMERS, toInsertCust);
      if (toUpdateCust.length > 0) sb.writeObjectsBatch_(sb.DB.CUSTOMERS, toUpdateCust);
      if (toInsertSites.length > 0) sb.appendObjectsBatch_(sb.DB.SITES, toInsertSites);
      if (toUpdateSites.length > 0) sb.writeObjectsBatch_(sb.DB.SITES, toUpdateSites);

      if (!opts.noValidate && (toInsertCust.length > 0 || toUpdateCust.length > 0 || toInsertSites.length > 0)) {
        stats.validation = sb.runBatchValidationNoLock_(actor, { skipNotifications: true });
      }

      const summary = [
        `Dataset 2026 (${path.basename(sourceLabel)})`,
        `+${stats.customersInserted} pelanggan baru`,
        `${stats.customersUpdated} update`,
        `+${stats.sitesInserted} site`,
        `${stats.sitesUpdated} site update`,
        `${stats.cleanedFormulaCells + stats.cleanedErrorCells} sel korup dibersihkan`,
        `backfill 01_CIFO: ${stats.backfilledSiteIds} SITE_ID / +${stats.backfilledMissingRows.length} baris`
      ].join(' | ');

      sb.upsertSetting_('LAST_SOURCE_SYNC_AT', nowIso, actor);
      sb.upsertSetting_('LAST_SOURCE_SYNC_SUMMARY', summary, actor);
      sb.logAction_(actor, 'SYNC', 'SYNC_2026_CSV', 'ALL', summary);

      await runtime.store.flushDirty();
    }

    return stats;
  });
}

function printHumanReport(out) {
  console.log('\n=== RINGKASAN SINKRONISASI DATASET PELANGGAN 2026 ===');
  console.log(`Mode                       : ${out.mode}`);
  console.log(`Sumber                     : ${out.sourceLabel}`);
  console.log(`Baris terbaca              : CIFO=${out.perSheetRows.CIFO || 0} (after backfill=${out.perSheetRows.CIFO_AFTER_BACKFILL || out.perSheetRows.CIFO || 0}), SIMAYA=${out.perSheetRows.SIMAYA || 0}, FORTIVA=${out.perSheetRows.FORTIVA || 0}`);
  console.log(`Entitas kanonis (grup)     : ${out.groupedCanonicalEntities}`);
  console.log(`Pelanggan di DB sebelum    : ${out.customersBefore}`);
  console.log(`Pelanggan BARU (+insert)   : ${out.customersInserted}`);
  console.log(`Pelanggan UPDATE           : ${out.customersUpdated} (ID_PELANGGAN di-renumber: ${out.idPelangganRenumbered || 0})`);
  console.log(`Pelanggan tidak berubah    : ${out.customersUnchanged}`);
  console.log(`Cocok via PELANGGAN_SITES  : ${out.matchedViaSite || 0}`);
  if (out.matchBreakdown && Object.keys(out.matchBreakdown).length > 0) {
    console.log(`Rincian kecocokan          : ${JSON.stringify(out.matchBreakdown)}`);
  }
  console.log(`Site existing sebelum      : ${out.sitesBefore}`);
  console.log(`Site BARU (+insert)        : ${out.sitesInserted}`);
  console.log(`Site UPDATE                : ${out.sitesUpdated}`);
  console.log(`Split Payment ditambahkan  : ${out.splitPaymentAdded}`);
  console.log(`Backfill 01_CIFO SITE_ID   : ${out.backfilledSiteIds}`);
  console.log(`Backfill 01_CIFO flags     : ${out.backfilledFlags}`);
  console.log(`Backfill baris hilang 01   : ${out.backfilledMissingRows.length}${out.backfilledMissingRows.length ? ' ' + JSON.stringify(out.backfilledMissingRows) : ''}`);
  console.log(`Formula korup dibersihkan  : ${out.cleanedFormulaCells}`);
  console.log(`Error sheet dibersihkan    : ${out.cleanedErrorCells}`);
  console.log(`Sel korup lama di DB bersih: ${out.scrubbedExistingCells}`);
  console.log(`Field valid DB dipertahan  : ${out.preservedExistingFields} (ID Pelanggan fallback: ${out.preservedIdsFromFallback})`);

  if (Object.keys(out.cleanedByColumn || {}).length > 0) {
    console.log('\nRincian kolom korup yang dibersihkan:');
    for (const [k, n] of Object.entries(out.cleanedByColumn)) {
      console.log(`  - ${k}: ${n} sel`);
    }
  }

  if (out.insertedSamples && out.insertedSamples.length > 0) {
    console.log(`\n[INFO] Sampel pelanggan BARU (+insert, max 25):`);
    for (const s of out.insertedSamples) {
      console.log(`  - ${s.sheet} | ${s.id} | ${s.noFb} | ${s.status} | ${s.name}`);
    }
  }

  if (out.idCollisionsDetected && out.idCollisionsDetected.length > 0) {
    console.log(`\n[INFO] ${out.idCollisionsDetected.length} ID Pelanggan bentrok antar perusahaan berbeda (dipisah aman, tidak digabung):`);
    for (const col of out.idCollisionsDetected) {
      console.log(`  - ${col.key}: ${col.entities.join(' | ')}`);
    }
  }

  if (out.off2026Conflicts && out.off2026Conflicts.length > 0) {
    console.log(`\n[PERINGATAN REVIEW MANUAL] ${out.off2026Conflicts.length} baris ada di 09_OFF 2026.csv tetapi statusnya belum Inactive (TIDAK diubah otomatis):`);
    for (const c of out.off2026Conflicts) {
      console.log(`  - ${c.noFb} | ${c.sourceSheet} | ${c.status2026} | ${c.company} | OFF=${c.offDate || '-'}`);
    }
  }

  if (out.mode === 'DRY_RUN') {
    console.log('\n[cis:sync2026] Mode DRY-RUN: tidak ada perubahan ditulis ke database MySQL.');
    console.log('               Jalankan dengan --apply untuk backup JSON otomatis + simpan ke MySQL.');
  } else {
    console.log(`\nBackup JSON tersimpan      : ${out.backupFile}`);
    console.log('[cis:sync2026] Selesai tersimpan ke MySQL. Jalankan "supervisorctl restart customer-app" agar cache server live langsung memuat data terbaru.');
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
      console.log(`[cis:sync2026] Menghubungkan ke MySQL database "${dbName}"...`);
    }
    const runtime = new WizeHubRuntime(pool);
    await runtime.init({ migrate: true });
    const out = await syncCustomers2026WithRuntime(runtime, opts);
    if (opts.asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      printHumanReport(out);
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[cis:sync2026] Gagal:', err.message);
    process.exit(1);
  });
}

module.exports = {
  syncCustomers2026WithRuntime,
  parseArgs,
  readZipEntries,
  parseCsv,
  detectCorruption,
  normalize2026Status
};
