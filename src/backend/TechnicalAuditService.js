/******************************************************
 * TECHNICALAUDITSERVICE.JS
 * Audit lintas-cek konsistensi Identitas & ERP terhadap
 * field Layanan & Teknis (Nama by Teknis, Site, OLT,
 * SN ONU, Layanan by Teknis, IP Address, Site ID Lama),
 * serta pembersihan aman (mengosongkan field teknis yang
 * tidak sesuai agar tidak menyesatkan operasional & API).
 ******************************************************/

var TECH_AUDIT_REGION_CATALOG = [
  { code: "BDG", label: "Bandung", aliases: ["BDG", "BANDUNG", "CIMAHI", "SOREANG", "PADALARANG", "LEMBANG", "SUMEDANG", "BANDUNG BARAT"] },
  { code: "CMS", label: "Ciamis", aliases: ["CMS", "CIAMIS", "BANJAR"] },
  { code: "TSM", label: "Tasikmalaya", aliases: ["TSM", "TSK", "TASIKMALAYA", "TASIK", "SINGAPARNA"] },
  { code: "PND", label: "Pangandaran", aliases: ["PND", "PANGANDARAN", "PARIGI"] },
  { code: "GRT", label: "Garut", aliases: ["GRT", "GARUT"] },
  { code: "CRB", label: "Cirebon", aliases: ["CRB", "CBN", "CIREBON", "INDRAMAYU", "KUNINGAN", "MAJALENGKA"] },
  { code: "JKT", label: "Jakarta", aliases: ["JKT", "JAKARTA", "DKI", "JAKPUS", "JAKSEL", "JAKBAR", "JAKTIM", "JAKUT"] },
  { code: "BGR", label: "Bogor", aliases: ["BGR", "BOGOR", "CIBINONG", "SENTUL"] },
  { code: "DPK", label: "Depok", aliases: ["DPK", "DEPOK"] },
  { code: "TNG", label: "Tangerang", aliases: ["TNG", "TANGERANG", "TANGSEL", "SERPONG", "BSD", "BINTARO"] },
  { code: "BKS", label: "Bekasi", aliases: ["BKS", "BEKASI", "CIKARANG", "KARAWANG"] },
  { code: "SKB", label: "Sukabumi", aliases: ["SKB", "SMI", "SUKABUMI", "CIANJUR"] },
  { code: "PWK", label: "Purwakarta", aliases: ["PWK", "PURWAKARTA", "SUBANG"] },
  { code: "SMG", label: "Semarang", aliases: ["SMG", "SEMARANG", "UNGARAN", "SALATIGA"] },
  { code: "YGY", label: "Yogyakarta", aliases: ["YGY", "JOG", "YOGYAKARTA", "JOGJA", "SLEMAN", "BANTUL"] },
  { code: "SLO", label: "Surakarta", aliases: ["SLO", "SOC", "SOLO", "SURAKARTA"] },
  { code: "SBY", label: "Surabaya", aliases: ["SBY", "SURABAYA", "SIDOARJO", "GRESIK"] },
  { code: "MLG", label: "Malang", aliases: ["MLG", "MALANG", "BATU"] },
  { code: "DPS", label: "Bali", aliases: ["DPS", "BLI", "DENPASAR", "BALI", "BADUNG", "KUTA"] },
  { code: "MDN", label: "Medan", aliases: ["MDN", "MEDAN"] },
  { code: "PLB", label: "Palembang", aliases: ["PLB", "PALEMBANG"] },
  { code: "PKU", label: "Pekanbaru", aliases: ["PKU", "PEKANBARU"] },
  { code: "BTM", label: "Batam", aliases: ["BTM", "BATAM"] },
  { code: "BPN", label: "Balikpapan", aliases: ["BPN", "BALIKPAPAN", "SAMARINDA"] },
  { code: "MKS", label: "Makassar", aliases: ["MKS", "MAKASSAR"] },
  { code: "PWT", label: "Purwokerto", aliases: ["PWT", "PURWOKERTO", "BANYUMAS", "CILACAP"] }
];

// Gugus wilayah metropolitan yang wajar berbagi POP/OLT tanpa dianggap salah wilayah
var TECH_AUDIT_METRO_GROUPS = {
  JKT: "JABODETABEK",
  BGR: "JABODETABEK",
  DPK: "JABODETABEK",
  TNG: "JABODETABEK",
  BKS: "JABODETABEK"
};

var TECH_AUDIT_CLEARABLE_EXT_FIELDS = [
  "NAMA_BY_TEKNIS",
  "SITE",
  "SITE_BY_OLT",
  "SN_ONU",
  "LAYANAN_BY_TEKNIS",
  "IP_ADDRESS",
  "IP_ADDRESS_TAMBAHAN",
  "DETAIL_PERANGKAT",
  "PENYESUAIAN_JARINGAN_BILLING",
  "SITE_ID_LAMA"
];

var TECH_AUDIT_PLACEHOLDER_RE = /^(?:-|—|–|none|null|n\/a|na|nil|kosong|belum|0|\.+)$/i;

function isPlaceholderTechValue_(val) {
  var s = clean_(val);
  return !s || TECH_AUDIT_PLACEHOLDER_RE.test(s);
}

function getTechAuditRegionByCode_(code) {
  var u = clean_(code).toUpperCase();
  if (!u) return null;
  for (var i = 0; i < TECH_AUDIT_REGION_CATALOG.length; i++) {
    var item = TECH_AUDIT_REGION_CATALOG[i];
    if (item.code === u || item.aliases.indexOf(u) !== -1) return item;
  }
  return null;
}

function areRegionsCompatible_(codeA, codeB) {
  if (!codeA || !codeB) return true;
  if (codeA === codeB) return true;
  var gA = TECH_AUDIT_METRO_GROUPS[codeA];
  var gB = TECH_AUDIT_METRO_GROUPS[codeB];
  return !!(gA && gB && gA === gB);
}

/**
 * Ekstrak kode wilayah 3 huruf dari teks kode ERP/Site seperti:
 * - SID ERP: ENT50CMS99010001-1 -> CMS
 * - Site Code: LLBDG9901001 - 1 -> BDG, LLPND9902002 - 3 -> PND
 */
function extractRegionFromCodeString_(rawText) {
  var s = clean_(rawText).toUpperCase();
  if (!s) return null;

  // Pola kode layanan/site eksplisit (LLBDG9901001, LLPND9902002, FOBDG..., ENT50CMS99010001)
  for (var i = 0; i < TECH_AUDIT_REGION_CATALOG.length; i++) {
    var item = TECH_AUDIT_REGION_CATALOG[i];
    for (var j = 0; j < item.aliases.length; j++) {
      var tok = item.aliases[j];
      if (tok.length !== 3) continue;
      // Diikuti minimal 4 digit tahun/urutan (misal LLBDG9901001 atau ENT50CMS99010001)
      var reCode = new RegExp("(?:^|[^A-Z]|LL|FO|BB|MT|GP|ST|IN|CL|ENT\\d+|DED\\d+|COR\\d+|SOHO\\d+|RET\\d+|METRO\\d+)" + tok + "(?=\\d{4,})", "i");
      if (reCode.test(s)) {
        return { code: item.code, label: item.label, matchedToken: tok };
      }
      // Atau diapit pemisah non-alfanumerik (misal OLT-BDG-01, POP_CMS_02)
      var reSep = new RegExp("(?:^|[^A-Z0-9])" + tok + "(?:$|[^A-Z0-9])");
      if (reSep.test(s)) {
        return { code: item.code, label: item.label, matchedToken: tok };
      }
    }
  }
  return null;
}

function extractRegionFromFreeText_(rawText) {
  var s = clean_(rawText).toUpperCase();
  if (!s) return null;
  for (var i = 0; i < TECH_AUDIT_REGION_CATALOG.length; i++) {
    var item = TECH_AUDIT_REGION_CATALOG[i];
    for (var j = 0; j < item.aliases.length; j++) {
      var alias = item.aliases[j];
      if (alias.length < 4) continue; // hindari 3 huruf pada free text agar tidak bentrok dengan singkatan
      var re = new RegExp("(?:^|[^A-Z0-9])" + alias.replace(/\s+/g, "\\s+") + "(?:$|[^A-Z0-9])");
      if (re.test(s)) {
        return { code: item.code, label: item.label, matchedToken: alias };
      }
    }
  }
  return null;
}

/**
 * Ekstrak semua ID Pelanggan eksternal yang tertanam pada field teknis
 * (contoh: "ID99990001-LLBDG9901001-1_PT-Demo" -> ["ID99990001"],
 *  "ID-DEMO-0001-LLBDG9901001-1_PT-Other" -> ["ID-DEMO-0001"]).
 */
function extractEmbeddedExternalIds_(rawText) {
  var s = clean_(rawText).toUpperCase();
  if (!s) return [];
  var out = [];
  var seen = {};
  function add(id) {
    var v = clean_(id).toUpperCase().replace(/\s+/g, "");
    if (v && !seen[v]) {
      seen[v] = true;
      out.push(v);
    }
  }
  var m;
  var reAll = /(?:^|[^A-Z0-9])(ID\d{6,12}|ID-[A-Z0-9]{2,12}-\d{3,10})(?=$|[^A-Z0-9])/g;
  while ((m = reAll.exec(s)) !== null) add(m[1]);

  return out;
}

function extractSiteCodes_(rawText) {
  var s = clean_(rawText).toUpperCase();
  if (!s) return [];
  var out = [];
  var seen = {};
  var re = /(?:^|[^A-Z0-9])((?:LL|FO|BB|MT|GP|ST)[A-Z]{3}\d{4,10})(?=$|[^A-Z0-9])/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var norm = m[1].replace(/\s+/g, "");
    if (!seen[norm]) {
      seen[norm] = true;
      out.push(norm);
    }
  }
  return out;
}

function extractIpv4List_(rawText) {
  var s = clean_(rawText);
  if (!s) return [];
  var out = [];
  var seen = {};
  var re = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var ip = m[0];
    if (ip === "0.0.0.0" || ip === "127.0.0.1" || ip === "255.255.255.255") continue;
    if (!seen[ip]) {
      seen[ip] = true;
      out.push(ip);
    }
  }
  return out;
}

function extractBandwidthMbps_(rawText) {
  var s = clean_(rawText).toUpperCase();
  if (!s) return null;
  // Contoh: "50 Mbps", "100M", "UP-100M", "DED-50M", "1 Gbps", "1G"
  var m = s.match(/(?:^|[^A-Z0-9])(?:UP|DN|DED|ENT|COR|SOHO|BW|LL|MT)?[-_\s]?(\d+(?:[.,]\d+)?)\s*(GBPS|GB|MBPS|MB|G|M)(?:$|[^A-Z0-9])/i);
  if (m) {
    var num = parseFloat(m[1].replace(",", "."));
    if (!isNaN(num) && num > 0) {
      var unit = m[2].toUpperCase();
      return (unit.charAt(0) === "G") ? (num * 1000) : num;
    }
  }
  // Pola di SID ERP seperti ENT50CMS99010001-1 atau DED100BDG...
  var mSid = s.match(/^(?:ENT|DED|COR|SOHO|RET|BB|LL|MT)(\d{1,4})(?:[A-Z]{3})\d{4,}/);
  if (mSid) {
    var nSid = parseFloat(mSid[1]);
    if (!isNaN(nSid) && nSid > 0 && nSid <= 10000) return nSid;
  }
  return null;
}

var TECH_AUDIT_NAME_STOPWORDS = {
  PT: true, CV: true, UD: true, PD: true, FA: true, TBK: true, PERSERO: true,
  LTD: true, INC: true, CORP: true, INDONESIA: true, NUSANTARA: true,
  SITE: true, OLT: true, POP: true, CABANG: true, KANTOR: true, PUSAT: true,
  GEDUNG: true, LANTAI: true, UNIT: true, BLOK: true, JALAN: true,
  MAIN: true, BACKUP: true, LINK: true, PRIMARY: true, SECONDARY: true,
  UP: true, DOWN: true, NEW: true, OLD: true, LAMA: true, BARU: true,
  LOCALLOOP: true, LOCAL: true, LOOP: true, METRO: true, DEDICATED: true,
  ENTERPRISE: true, CORPORATE: true, SOHO: true, RETAIL: true, COMPLIMENT: true,
  BANDUNG: true, CIAMIS: true, TASIKMALAYA: true, TASIK: true, PANGANDARAN: true,
  GARUT: true, CIREBON: true, JAKARTA: true, BOGOR: true, DEPOK: true,
  TANGERANG: true, BEKASI: true, SEMARANG: true, SURABAYA: true, YOGYAKARTA: true,
  BALI: true, MEDAN: true, MAKASSAR: true, MALANG: true, SUKABUMI: true
};

function tokenizeIdentityName_(rawName) {
  var s = clean_(rawName).toUpperCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  if (!s) return [];
  return s.split(/\s+/).filter(function(w) {
    if (w.length < 2) return false;
    if (/^\d+$/.test(w)) return false;
    if (TECH_AUDIT_NAME_STOPWORDS[w]) return false;
    return true;
  });
}

function buildNameAcronyms_(rawName) {
  var tokens = tokenizeIdentityName_(rawName);
  var out = {};
  if (tokens.length >= 2) {
    out[tokens.map(function(t) { return t.charAt(0); }).join("")] = true;
  }
  // Juga akronim menyertakan PT/CV di depan
  var allToks = clean_(rawName).toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (allToks.length >= 2) {
    out[allToks.map(function(t) { return t.charAt(0); }).join("")] = true;
  }
  return out;
}

/**
 * Ekstrak segmen nama entitas klien dari NAMA_BY_TEKNIS.
 * Contoh:
 *  - "ID99990001-LLBDG9901001-1_PT-OtherTech" -> { raw: "PT-OtherTech", hasCorpPrefix: true, tokens: ["OTHERTECH"] }
 *  - "ID99990100-LLCMS9901001_Demo_Corp" -> { raw: "Demo_Corp", hasCorpPrefix: false, tokens: ["DEMO"] }
 */
function extractCompanySegmentFromTechName_(rawTechName) {
  var s = clean_(rawTechName);
  if (isPlaceholderTechValue_(s)) return { raw: "", hasCorpPrefix: false, tokens: [], compact: "" };

  var working = s;
  // Jika ada underscore, biasanya bagian setelah underscore pertama adalah nama perusahaan/klien
  var underIdx = working.indexOf("_");
  if (underIdx !== -1 && underIdx < working.length - 2) {
    var afterUnder = working.slice(underIdx + 1).trim();
    if (afterUnder.length >= 3) working = afterUnder;
  }

  // Hapus ID tertanam & kode site
  working = working
    .replace(/\bID-[A-Z0-9]{2,12}-\d{3,10}\b/gi, " ")
    .replace(/\bID\d{6,12}\b/gi, " ")
    .replace(/\b(?:LL|FO|BB|MT|GP|ST)[A-Z]{3}\d{4,10}(?:\s*-\s*\d{1,3})?\b/gi, " ")
    .replace(/^\s*[-_\/|:]+\s*/, "")
    .replace(/\s*[-_\/|:]+\s*$/, "")
    .trim();

  var hasCorpPrefix = /(?:^|[\s_-])(PT|CV|UD|PD|YAYASAN|KOPERASI|RSUD|RS|HOTEL|BANK)(?:[\s._-]|$)/i.test(working);
  var tokens = tokenizeIdentityName_(working);
  var compact = tokens.join("");
  return {
    raw: working,
    hasCorpPrefix: hasCorpPrefix,
    tokens: tokens,
    compact: compact
  };
}

/**
 * Ekstrak segmen nama klien dari kolom SITE bila mengikuti pola "<Nama Klien> - LLXXX123456 - 1"
 */
function extractCompanySegmentFromSite_(rawSite) {
  var s = clean_(rawSite);
  if (isPlaceholderTechValue_(s)) return { raw: "", hasSiteCode: false, tokens: [], compact: "" };

  var codeMatch = s.match(/\b(?:LL|FO|BB|MT|GP|ST)[A-Z]{3}\d{4,10}\b/i);
  if (!codeMatch) {
    return { raw: "", hasSiteCode: false, tokens: [], compact: "" };
  }
  var prefix = s.slice(0, codeMatch.index).replace(/[-_\/|:\s]+$/, "").trim();
  var tokens = tokenizeIdentityName_(prefix);
  return {
    raw: prefix,
    hasSiteCode: true,
    tokens: tokens,
    compact: tokens.join("")
  };
}

function isNameConsistentWithCustomer_(segment, cust, ext) {
  if (!segment || !segment.tokens || segment.tokens.length === 0) return true;

  var candidateNames = [
    cust.COMPANY_NAME,
    cust.CUSTOMER_NAME,
    ext.PERUSAHAAN,
    cust.CONTACT_PERSON,
    ext.NAMA_PIC
  ].filter(function(x) { return clean_(x) !== ""; });

  if (candidateNames.length === 0) return true;

  var custTokens = [];
  var custCompactList = [];
  var custAcronyms = {};

  candidateNames.forEach(function(nm) {
    var toks = tokenizeIdentityName_(nm);
    toks.forEach(function(t) { custTokens.push(t); });
    if (toks.length) custCompactList.push(toks.join(""));
    var acr = buildNameAcronyms_(nm);
    Object.keys(acr).forEach(function(a) { custAcronyms[a] = true; });
  });

  if (custTokens.length === 0) return true;

  // 1. Cek akronim (contoh: "DAM" cocok dengan "PT Demo Akses Mandiri")
  for (var i = 0; i < segment.tokens.length; i++) {
    if (custAcronyms[segment.tokens[i]]) return true;
  }
  if (segment.compact && custAcronyms[segment.compact]) return true;

  // 2. Cek irisan token (exact atau prefix/substring >= 4 huruf)
  for (var a = 0; a < segment.tokens.length; a++) {
    var st = segment.tokens[a];
    for (var b = 0; b < custTokens.length; b++) {
      var ct = custTokens[b];
      if (st === ct) return true;
      if (st.length >= 4 && ct.length >= 4 && (st.indexOf(ct) !== -1 || ct.indexOf(st) !== -1)) {
        return true;
      }
    }
  }

  // 3. Cek compact string (misal "DEMOTECH" vs "DEMO TECH" atau "DEMOACCESS" vs "DEMO ACCESS")
  if (segment.compact && segment.compact.length >= 5) {
    for (var c = 0; c < custCompactList.length; c++) {
      var cc = custCompactList[c];
      if (cc.length >= 5 && (cc.indexOf(segment.compact) !== -1 || segment.compact.indexOf(cc) !== -1)) {
        return true;
      }
    }
  }

  return false;
}

function findForeignCompanyMatch_(segment, selfCustomerId, selfExtId, companyIndex) {
  if (!segment || !segment.compact || segment.compact.length < 4) return null;
  var direct = companyIndex.byCompact[segment.compact];
  if (direct) {
    for (var i = 0; i < direct.length; i++) {
      if (direct[i].customerId !== selfCustomerId && (!selfExtId || direct[i].externalId !== selfExtId)) {
        return direct[i];
      }
    }
  }
  // Cek substring kuat (>= 6 char) terhadap indeks perusahaan lain
  if (segment.compact.length >= 6) {
    var keys = Object.keys(companyIndex.byCompact);
    for (var k = 0; k < keys.length; k++) {
      var ck = keys[k];
      if (ck.length < 6) continue;
      if (ck === segment.compact || ck.indexOf(segment.compact) !== -1 || segment.compact.indexOf(ck) !== -1) {
        var list = companyIndex.byCompact[ck];
        for (var j = 0; j < list.length; j++) {
          if (list[j].customerId !== selfCustomerId && (!selfExtId || list[j].externalId !== selfExtId)) {
            return list[j];
          }
        }
      }
    }
  }
  return null;
}

function isLocalLoopLikeCustomer_(cust, ext) {
  var cType = clean_(cust.CUSTOMER_TYPE).toLowerCase();
  if (cType.indexOf("local") !== -1) return true;
  if (isTrue_(ext.LOCALLOOP)) return true;
  var svc = (clean_(cust.SERVICE_TYPE) + " " + clean_(ext.LAYANAN) + " " + clean_(ext.LAYANAN_SITE)).toLowerCase();
  return svc.indexOf("local loop") !== -1 || svc.indexOf("localloop") !== -1 || svc.indexOf("metro") !== -1 || svc.indexOf("p2p") !== -1;
}

function resolveCustomerErpRegion_(cust, ext) {
  // Prioritas 1: CABANG / BRANCH / CITY (paling otoritatif di ERP)
  var branchStr = clean_(ext.CABANG || cust.BRANCH || cust.CITY);
  var fromBranch = extractRegionFromFreeText_(branchStr) || extractRegionFromCodeString_(branchStr);
  if (fromBranch) return { code: fromBranch.code, label: fromBranch.label, source: "CABANG (" + branchStr + ")" };

  // Prioritas 2: SID ERP (contoh ENT50CMS99010001-1 -> CMS)
  var sidStr = clean_(ext.SID_ERP);
  var fromSid = extractRegionFromCodeString_(sidStr);
  if (fromSid) return { code: fromSid.code, label: fromSid.label, source: "SID_ERP (" + sidStr + ")" };

  // Prioritas 3: ALAMAT PEMASANGAN / ADDRESS
  var addrStr = clean_(ext.ALAMAT_PEMASANGAN || cust.ADDRESS);
  var fromAddr = extractRegionFromFreeText_(addrStr);
  if (fromAddr) return { code: fromAddr.code, label: fromAddr.label, source: "ALAMAT" };

  return null;
}

/**
 * Bangun indeks populasi pelanggan aktif:
 * - byExtId: lookup pemilik asli ID_PELANGGAN
 * - companyIndex: lookup pemilik asli nama perusahaan
 * - oltRegionProfile: pemetaan dinamis SITE_BY_OLT -> wilayah cabang dominan (100% data-driven, nol hardcode!)
 * - snOnuOwners & ipOwners: deteksi duplikasi hardware lintas pelanggan berbeda
 */
function buildTechnicalAuditContext_(activeCustomers) {
  var byExtId = {};
  var companyIndex = { byCompact: {} };
  var oltRegionVotes = {};
  var snOnuOwners = {};
  var ipOwners = {};
  var extCache = {};

  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var ext = parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {});
    extCache[cid] = ext;

    var extId = typeof normalizeExternalCustomerId_ === "function"
      ? normalizeExternalCustomerId_(c.ID_PELANGGAN, ext)
      : clean_(c.ID_PELANGGAN).toUpperCase();
    var compName = clean_(c.COMPANY_NAME || ext.PERUSAHAAN || c.CUSTOMER_NAME);
    var summary = { customerId: cid, externalId: extId, companyName: compName };

    if (extId && !byExtId[extId]) byExtId[extId] = summary;

    var compTokens = tokenizeIdentityName_(compName);
    var compCompact = compTokens.join("");
    if (compCompact.length >= 4) {
      if (!companyIndex.byCompact[compCompact]) companyIndex.byCompact[compCompact] = [];
      companyIndex.byCompact[compCompact].push(summary);
    }

    // Kumpulkan suara lokasi OLT HANYA dari pelanggan yang ID teknisnya tidak bertentangan dengan ID ERP-nya
    var oltRaw = clean_(ext.SITE_BY_OLT).toUpperCase().replace(/\s+/g, " ");
    if (oltRaw && !isPlaceholderTechValue_(oltRaw)) {
      var embIds = extractEmbeddedExternalIds_(ext.NAMA_BY_TEKNIS);
      var idConflict = extId && embIds.length > 0 && embIds.indexOf(extId) === -1;
      var erpReg = resolveCustomerErpRegion_(c, ext);
      if (!idConflict && erpReg) {
        if (!oltRegionVotes[oltRaw]) oltRegionVotes[oltRaw] = { total: 0, byCode: {} };
        oltRegionVotes[oltRaw].total++;
        oltRegionVotes[oltRaw].byCode[erpReg.code] = (oltRegionVotes[oltRaw].byCode[erpReg.code] || 0) + 1;
      }
    }

    var sn = clean_(ext.SN_ONU || c.SN_ONU).toUpperCase();
    if (sn && sn.length >= 6 && !isPlaceholderTechValue_(sn)) {
      if (!snOnuOwners[sn]) snOnuOwners[sn] = [];
      snOnuOwners[sn].push({ customer: c, ext: ext, summary: summary });
    }

    var ips = extractIpv4List_(ext.IP_ADDRESS || c.IP_ADDRESS);
    ips.forEach(function(ip) {
      if (!ipOwners[ip]) ipOwners[ip] = [];
      ipOwners[ip].push({ customer: c, ext: ext, summary: summary });
    });
  });

  // Finalisasi OLT -> dominan wilayah (>= 3 sampel valid & >= 75% sepakat di 1 wilayah)
  var oltRegionProfile = {};
  Object.keys(oltRegionVotes).forEach(function(oltKey) {
    var vote = oltRegionVotes[oltKey];
    if (vote.total < 3) return;
    var bestCode = "";
    var bestCnt = 0;
    Object.keys(vote.byCode).forEach(function(code) {
      if (vote.byCode[code] > bestCnt) {
        bestCnt = vote.byCode[code];
        bestCode = code;
      }
    });
    if (bestCode && (bestCnt / vote.total) >= 0.75) {
      var meta = getTechAuditRegionByCode_(bestCode);
      oltRegionProfile[oltKey] = {
        code: bestCode,
        label: meta ? meta.label : bestCode,
        votes: bestCnt,
        total: vote.total,
        ratio: Math.round((bestCnt / vote.total) * 100)
      };
    }
  });

  return {
    byExtId: byExtId,
    companyIndex: companyIndex,
    oltRegionProfile: oltRegionProfile,
    snOnuOwners: snOnuOwners,
    ipOwners: ipOwners,
    extCache: extCache
  };
}

/**
 * Evaluasi 1 pelanggan terhadap potensi ketidaksesuaian Identitas & ERP vs Layanan & Teknis.
 */
function evaluateCustomerTechnicalMismatch_(cust, ext, ctx) {
  ext = ext || parseJsonSafe_(cust && cust.EXTENDED_FIELDS_JSON, {});
  var cid = clean_(cust.CUSTOMER_ID);
  var extId = typeof normalizeExternalCustomerId_ === "function"
    ? normalizeExternalCustomerId_(cust.ID_PELANGGAN, ext)
    : clean_(cust.ID_PELANGGAN).toUpperCase();
  var validSelfIds = {};
  [cust.ID_PELANGGAN, ext.ID_PELANGGAN, ext.EXTERNAL_CUSTOMER_ID, ext.CID_ERP].forEach(function(v) {
    var u = clean_(v).toUpperCase().replace(/\s+/g, "");
    if (u && !isPlaceholderTechValue_(u)) validSelfIds[u] = true;
  });

  var compName = clean_(cust.COMPANY_NAME || ext.PERUSAHAAN || cust.CUSTOMER_NAME);
  var namaByTeknis = clean_(ext.NAMA_BY_TEKNIS);
  var siteVal = clean_(ext.SITE);
  var siteNameCore = clean_(cust.SITE_NAME);
  var siteByOlt = clean_(ext.SITE_BY_OLT);
  var snOnu = clean_(ext.SN_ONU || cust.SN_ONU);
  var layananByTeknis = clean_(ext.LAYANAN_BY_TEKNIS);
  var ipAddr = clean_(ext.IP_ADDRESS || cust.IP_ADDRESS);
  var ipAdd = clean_(ext.IP_ADDRESS_TAMBAHAN);
  var siteIdLama = clean_(ext.SITE_ID_LAMA);
  var detailPerangkat = clean_(ext.DETAIL_PERANGKAT);
  var penyesuaian = clean_(ext.PENYESUAIAN_JARINGAN_BILLING);

  // Jika seluruh field teknis sudah kosong, langsung lolos bersih
  var hasAnyTechData = [
    namaByTeknis, siteVal, siteByOlt, snOnu, layananByTeknis, ipAddr,
    isPlaceholderTechValue_(ipAdd) ? "" : ipAdd,
    siteIdLama
  ].some(function(v) { return !isPlaceholderTechValue_(v); });

  if (!hasAnyTechData) return null;

  var erpRegion = resolveCustomerErpRegion_(cust, ext);
  var isLocalLoop = isLocalLoopLikeCustomer_(cust, ext);
  var findings = [];
  var foreignOwners = [];
  var seenForeign = {};
  function recordForeignOwner(owner) {
    if (!owner || !owner.customerId || seenForeign[owner.customerId]) return;
    seenForeign[owner.customerId] = true;
    foreignOwners.push(owner);
  }

  var techBlockContaminated = false;
  var siteFieldContaminated = false;
  var siteIdLamaContaminated = false;
  var highSignals = 0;
  var mediumSignals = 0;

  // --- CHECK 1: Embedded External ID Mismatch di NAMA_BY_TEKNIS ---
  var techEmbIds = extractEmbeddedExternalIds_(namaByTeknis);
  if (techEmbIds.length > 0 && Object.keys(validSelfIds).length > 0) {
    var foreignIds = techEmbIds.filter(function(eid) { return !validSelfIds[eid]; });
    if (foreignIds.length > 0) {
      var ownerFromId = ctx && ctx.byExtId ? ctx.byExtId[foreignIds[0]] : null;
      if (ownerFromId && ownerFromId.customerId !== cid) recordForeignOwner(ownerFromId);
      findings.push({
        code: "EMBEDDED_ID_MISMATCH",
        severity: "High",
        field: "NAMA_BY_TEKNIS",
        message: "ID Pelanggan pada Nama by Teknis (" + foreignIds.join(", ") + ") berbeda dengan Identitas ERP (" + (extId || clean_(cust.ID_PELANGGAN)) + ")" +
          (ownerFromId && ownerFromId.customerId !== cid ? (" — terindikasi milik " + ownerFromId.customerId + " (" + ownerFromId.companyName + ")") : "") + "."
      });
      techBlockContaminated = true;
      highSignals++;
    }
  }

  // Cek juga ID tertanam di kolom SITE
  var siteEmbIds = extractEmbeddedExternalIds_(siteVal);
  if (siteEmbIds.length > 0 && Object.keys(validSelfIds).length > 0) {
    var foreignSiteIds = siteEmbIds.filter(function(eid) { return !validSelfIds[eid]; });
    if (foreignSiteIds.length > 0) {
      var ownerFromSiteId = ctx && ctx.byExtId ? ctx.byExtId[foreignSiteIds[0]] : null;
      if (ownerFromSiteId && ownerFromSiteId.customerId !== cid) recordForeignOwner(ownerFromSiteId);
      findings.push({
        code: "SITE_EMBEDDED_ID_MISMATCH",
        severity: "High",
        field: "SITE",
        message: "ID Pelanggan pada kolom Site (" + foreignSiteIds.join(", ") + ") berbeda dengan Identitas ERP (" + (extId || clean_(cust.ID_PELANGGAN)) + ")."
      });
      siteFieldContaminated = true;
      highSignals++;
    }
  }

  // --- CHECK 2: Embedded Company Name Mismatch di NAMA_BY_TEKNIS & SITE ---
  var techSeg = extractCompanySegmentFromTechName_(namaByTeknis);
  var techNameConsistent = isNameConsistentWithCustomer_(techSeg, cust, ext);
  if (techSeg.tokens.length > 0 && !techNameConsistent) {
    var foreignComp = ctx ? findForeignCompanyMatch_(techSeg, cid, extId, ctx.companyIndex) : null;
    if (foreignComp) {
      recordForeignOwner(foreignComp);
      findings.push({
        code: "EMBEDDED_COMPANY_FOREIGN_MATCH",
        severity: "High",
        field: "NAMA_BY_TEKNIS",
        message: "Nama by Teknis memuat entitas '" + techSeg.raw + "' yang tidak cocok dengan '" + compName +
          "' dan cocok dengan pelanggan lain: " + foreignComp.customerId + " (" + foreignComp.companyName + ")."
      });
      techBlockContaminated = true;
      highSignals++;
    } else if (techSeg.hasCorpPrefix || techEmbIds.length > 0 || extractSiteCodes_(namaByTeknis).length > 0) {
      findings.push({
        code: "EMBEDDED_COMPANY_MISMATCH",
        severity: "High",
        field: "NAMA_BY_TEKNIS",
        message: "Nama entitas pada Nama by Teknis ('" + techSeg.raw + "') tidak memiliki kecocokan dengan nama perusahaan ERP ('" + compName + "')."
      });
      techBlockContaminated = true;
      highSignals++;
    } else {
      findings.push({
        code: "TECH_NAME_REVIEW",
        severity: "Medium",
        field: "NAMA_BY_TEKNIS",
        message: "Nama by Teknis ('" + techSeg.raw + "') berbeda dari nama perusahaan ERP ('" + compName + "') — perlu verifikasi apakah nama brand/outlet."
      });
      mediumSignals++;
    }
  }

  var siteSeg = extractCompanySegmentFromSite_(siteVal);
  if (siteSeg.hasSiteCode && siteSeg.tokens.length > 0 && !isNameConsistentWithCustomer_(siteSeg, cust, ext)) {
    var foreignSiteComp = ctx ? findForeignCompanyMatch_(siteSeg, cid, extId, ctx.companyIndex) : null;
    if (foreignSiteComp) recordForeignOwner(foreignSiteComp);
    findings.push({
      code: foreignSiteComp ? "SITE_FOREIGN_COMPANY_MATCH" : "SITE_COMPANY_MISMATCH",
      severity: "High",
      field: "SITE",
      message: "Kolom Site memuat nama klien berbeda ('" + siteSeg.raw + "') dari Identitas ERP ('" + compName + "')" +
        (foreignSiteComp ? (" — cocok dengan " + foreignSiteComp.customerId + " (" + foreignSiteComp.companyName + ")") : "") + "."
    });
    siteFieldContaminated = true;
    highSignals++;
  }

  // --- CHECK 3: Region / Branch vs Site Code & OLT ---
  var techCodeReg = extractRegionFromCodeString_(namaByTeknis);
  var siteCodeReg = extractRegionFromCodeString_(siteVal);
  var siteIdLamaReg = extractRegionFromCodeString_(siteIdLama);
  var oltExplicitReg = extractRegionFromFreeText_(siteByOlt) || extractRegionFromCodeString_(siteByOlt);
  var oltKey = siteByOlt.toUpperCase().replace(/\s+/g, " ");
  var oltLearnedReg = (ctx && ctx.oltRegionProfile && oltKey) ? ctx.oltRegionProfile[oltKey] : null;
  var oltReg = oltExplicitReg || oltLearnedReg;

  var regionConflictFields = [];
  if (erpRegion) {
    if (techCodeReg && !areRegionsCompatible_(erpRegion.code, techCodeReg.code)) {
      regionConflictFields.push("NAMA_BY_TEKNIS=" + techCodeReg.label);
      findings.push({
        code: "REGION_CODE_MISMATCH",
        severity: isLocalLoop && highSignals === 0 ? "Medium" : "High",
        field: "NAMA_BY_TEKNIS",
        message: "Kode wilayah pada Nama by Teknis (" + techCodeReg.code + " / " + techCodeReg.label + ") bertentangan dengan wilayah ERP " + erpRegion.source + " (" + erpRegion.code + " / " + erpRegion.label + ")."
      });
      if (!isLocalLoop || highSignals > 0) {
        techBlockContaminated = true;
        highSignals++;
      } else {
        mediumSignals++;
      }
    }

    if (siteCodeReg && !areRegionsCompatible_(erpRegion.code, siteCodeReg.code)) {
      regionConflictFields.push("SITE=" + siteCodeReg.label);
      // Jika SITE bahkan berbeda wilayah dengan NAMA_BY_TEKNIS juga (3 wilayah bertabrakan), pasti HIGH
      var tripleConflict = !!(techCodeReg && !areRegionsCompatible_(siteCodeReg.code, techCodeReg.code));
      findings.push({
        code: "SITE_REGION_MISMATCH",
        severity: (tripleConflict || !isLocalLoop || highSignals > 0) ? "High" : "Medium",
        field: "SITE",
        message: "Kode wilayah pada kolom Site (" + siteCodeReg.code + " / " + siteCodeReg.label + ") bertentangan dengan wilayah ERP " + erpRegion.source + " (" + erpRegion.code + " / " + erpRegion.label + ")."
      });
      if (tripleConflict || !isLocalLoop || highSignals > 0) {
        siteFieldContaminated = true;
        highSignals++;
      } else {
        mediumSignals++;
      }
    }

    if (oltReg && !areRegionsCompatible_(erpRegion.code, oltReg.code)) {
      regionConflictFields.push("SITE_BY_OLT=" + oltReg.label);
      var oltNote = oltLearnedReg && !oltExplicitReg
        ? (" (berdasarkan " + oltLearnedReg.votes + "/" + oltLearnedReg.total + " pelanggan valid pada OLT ini di " + oltLearnedReg.label + ")")
        : "";
      findings.push({
        code: "OLT_BRANCH_MISMATCH",
        severity: (isLocalLoop && highSignals === 0) ? "Medium" : "High",
        field: "SITE_BY_OLT",
        message: "Site by OLT '" + siteByOlt + "' teridentifikasi di wilayah " + oltReg.label + oltNote +
          ", bertentangan dengan wilayah ERP " + erpRegion.source + " (" + erpRegion.label + ")."
      });
      if (!isLocalLoop || highSignals > 0) {
        techBlockContaminated = true;
        highSignals++;
      } else {
        mediumSignals++;
      }
    }

    if (siteIdLamaReg && !areRegionsCompatible_(erpRegion.code, siteIdLamaReg.code)) {
      // Cek apakah kode pada SITE_ID_LAMA identik dengan kode di NAMA_BY_TEKNIS yang bermasalah
      var lamaCodes = extractSiteCodes_(siteIdLama);
      var techCodes = extractSiteCodes_(namaByTeknis);
      var sharesContaminatedCode = lamaCodes.some(function(lc) { return techCodes.indexOf(lc) !== -1; });
      findings.push({
        code: "SITE_ID_LAMA_REGION_MISMATCH",
        severity: (sharesContaminatedCode && techBlockContaminated) ? "High" : "Medium",
        field: "SITE_ID_LAMA",
        message: "Site ID Lama (" + siteIdLama + " → " + siteIdLamaReg.label + ") bertentangan dengan wilayah ERP " + erpRegion.source + " (" + erpRegion.label + ")" +
          (sharesContaminatedCode ? " dan identik dengan kode pada Nama by Teknis yang salah." : ".")
      });
      if (sharesContaminatedCode && techBlockContaminated) {
        siteIdLamaContaminated = true;
        highSignals++;
      } else {
        mediumSignals++;
      }
    }
  } else {
    // Bahkan jika ERP region tidak diketahui, jika SITE_ID_LAMA identik dengan kode pada NAMA_BY_TEKNIS yang sudah terbukti ID-nya salah
    if (techBlockContaminated && siteIdLama) {
      var lCodes = extractSiteCodes_(siteIdLama);
      var tCodes = extractSiteCodes_(namaByTeknis);
      if (lCodes.some(function(lc) { return tCodes.indexOf(lc) !== -1; })) {
        siteIdLamaContaminated = true;
      }
    }
  }

  // --- CHECK 4: Cross-Customer Hardware / IP Ownership Collision ---
  if (ctx) {
    var selfIsVerifiedOwner = !techBlockContaminated && techEmbIds.length > 0 &&
      techEmbIds.some(function(eid) { return !!validSelfIds[eid]; });

    var snUpper = snOnu.toUpperCase();
    if (snUpper && snUpper.length >= 6 && !isPlaceholderTechValue_(snUpper) && ctx.snOnuOwners[snUpper] && ctx.snOnuOwners[snUpper].length > 1) {
      var otherSnOwners = ctx.snOnuOwners[snUpper].filter(function(o) {
        return o.summary.customerId !== cid && (!extId || o.summary.externalId !== extId) &&
          normalizeDedupCompanyName_(o.summary.companyName) !== normalizeDedupCompanyName_(compName);
      });
      if (otherSnOwners.length > 0) {
        var trueOwner = otherSnOwners.find(function(o) {
          var oEmb = extractEmbeddedExternalIds_(o.ext.NAMA_BY_TEKNIS);
          return o.summary.externalId && oEmb.indexOf(o.summary.externalId) !== -1;
        });
        var allOthersContaminatedBySelf = selfIsVerifiedOwner && otherSnOwners.every(function(o) {
          var oEmb = extractEmbeddedExternalIds_(o.ext.NAMA_BY_TEKNIS);
          return oEmb.length > 0 && oEmb.some(function(eid) { return !!validSelfIds[eid]; });
        });

        if (trueOwner && (techBlockContaminated || !techNameConsistent)) {
          recordForeignOwner(trueOwner.summary);
          findings.push({
            code: "HARDWARE_OWNERSHIP_COLLISION",
            severity: "High",
            field: "SN_ONU",
            message: "SN ONU " + snUpper + " dipakai bersama dan identitas teknisnya cocok dengan " + trueOwner.summary.customerId + " (" + trueOwner.summary.companyName + ")."
          });
          techBlockContaminated = true;
          highSignals++;
        } else if (!allOthersContaminatedBySelf) {
          findings.push({
            code: "SHARED_SN_ONU_REVIEW",
            severity: "Medium",
            field: "SN_ONU",
            message: "SN ONU " + snUpper + " tercatat juga pada " + otherSnOwners.length + " pelanggan berbeda (" + otherSnOwners[0].summary.customerId + " — " + otherSnOwners[0].summary.companyName + ")."
          });
          mediumSignals++;
        }
      }
    }

    var selfIps = extractIpv4List_(ipAddr);
    selfIps.forEach(function(ip) {
      if (!ctx.ipOwners[ip] || ctx.ipOwners[ip].length <= 1) return;
      var otherIpOwners = ctx.ipOwners[ip].filter(function(o) {
        return o.summary.customerId !== cid && (!extId || o.summary.externalId !== extId) &&
          normalizeDedupCompanyName_(o.summary.companyName) !== normalizeDedupCompanyName_(compName);
      });
      if (otherIpOwners.length > 0) {
        var trueIpOwner = otherIpOwners.find(function(o) {
          var oEmb = extractEmbeddedExternalIds_(o.ext.NAMA_BY_TEKNIS);
          return o.summary.externalId && oEmb.indexOf(o.summary.externalId) !== -1;
        });
        if (trueIpOwner && (techBlockContaminated || !techNameConsistent)) {
          recordForeignOwner(trueIpOwner.summary);
          findings.push({
            code: "IP_OWNERSHIP_COLLISION",
            severity: "High",
            field: "IP_ADDRESS",
            message: "IP Address " + ip + " dipakai bersama dan identitas teknisnya cocok dengan " + trueIpOwner.summary.customerId + " (" + trueIpOwner.summary.companyName + ")."
          });
          techBlockContaminated = true;
          highSignals++;
        }
      }
    });
  }

  // --- CHECK 5: Bandwidth / Service Mismatch (Supporting Signal) ---
  var erpBw = extractBandwidthMbps_(ext.BANDWIDTH || cust.BANDWIDTH) ||
    extractBandwidthMbps_(ext.LAYANAN_SITE) ||
    extractBandwidthMbps_(ext.SID_ERP);
  var techBw = extractBandwidthMbps_(layananByTeknis);
  if (erpBw && techBw && Math.abs(erpBw - techBw) >= 1) {
    findings.push({
      code: "BANDWIDTH_MISMATCH",
      severity: techBlockContaminated ? "High" : "Low",
      field: "LAYANAN_BY_TEKNIS",
      message: "Layanan by Teknis (" + layananByTeknis + " ≈ " + techBw + " Mbps) berbeda dengan bandwidth ERP (" +
        (clean_(ext.BANDWIDTH || cust.BANDWIDTH) || (erpBw + " Mbps")) + ")."
    });
  }

  if (findings.length === 0) return null;

  // Tentukan tingkat keyakinan (HIGH / MEDIUM / LOW)
  var confidence = "LOW";
  if (highSignals > 0) confidence = "HIGH";
  else if (mediumSignals > 0) confidence = "MEDIUM";

  // Tentukan daftar field teknis eksak yang aman & tepat untuk dikosongkan
  var fieldsToClear = [];
  function markClear(key, currentVal) {
    if (clean_(currentVal) === "") return;
    if (fieldsToClear.indexOf(key) === -1) fieldsToClear.push(key);
  }

  if (techBlockContaminated) {
    markClear("NAMA_BY_TEKNIS", namaByTeknis);
    markClear("SITE", siteVal);
    markClear("SITE_BY_OLT", siteByOlt);
    markClear("SN_ONU", snOnu);
    markClear("LAYANAN_BY_TEKNIS", layananByTeknis);
    markClear("IP_ADDRESS", ipAddr);
    markClear("IP_ADDRESS_TAMBAHAN", ipAdd);
    markClear("DETAIL_PERANGKAT", detailPerangkat);
    markClear("PENYESUAIAN_JARINGAN_BILLING", penyesuaian);
    if (siteIdLamaContaminated) markClear("SITE_ID_LAMA", siteIdLama);
  } else if (siteFieldContaminated) {
    markClear("SITE", siteVal);
    if (siteIdLamaContaminated) markClear("SITE_ID_LAMA", siteIdLama);
  }

  // Jangan pernah tandai LOW-only (misal hanya beda bandwidth) untuk auto-clear
  var recommendedAction = confidence === "HIGH" && fieldsToClear.length > 0
    ? "CLEAR_TECHNICAL_FIELDS"
    : "MANUAL_REVIEW";

  return {
    customerId: cid,
    externalId: extId || clean_(cust.ID_PELANGGAN),
    companyName: compName,
    customerType: clean_(cust.CUSTOMER_TYPE),
    sourceSheet: clean_(cust.SOURCE_SHEET || cust.BRAND),
    status: clean_(cust.CUSTOMER_STATUS),
    confidence: confidence,
    recommendedAction: recommendedAction,
    erpIdentity: {
      idPelanggan: extId || clean_(cust.ID_PELANGGAN),
      companyName: compName,
      branch: clean_(ext.CABANG || cust.BRANCH || cust.CITY),
      address: clean_(ext.ALAMAT_PEMASANGAN || cust.ADDRESS),
      sidErp: clean_(ext.SID_ERP),
      cidErp: clean_(ext.CID_ERP),
      noFb: clean_(ext.NO_FB),
      bandwidth: clean_(ext.BANDWIDTH || cust.BANDWIDTH),
      service: clean_(ext.LAYANAN || cust.SERVICE_TYPE),
      siteIdLama: siteIdLama,
      resolvedRegion: erpRegion ? (erpRegion.code + " · " + erpRegion.label) : ""
    },
    technicalSnapshot: {
      namaByTeknis: namaByTeknis,
      site: siteVal || siteNameCore,
      siteByOlt: siteByOlt,
      snOnu: snOnu,
      layananByTeknis: layananByTeknis,
      ipAddress: ipAddr,
      ipAddressTambahan: ipAdd,
      penyesuaian: penyesuaian
    },
    findings: findings,
    reasonCodes: findings.map(function(f) { return f.code; }).filter(function(v, idx, arr) { return arr.indexOf(v) === idx; }),
    foreignOwners: foreignOwners,
    fieldsToClear: fieldsToClear
  };
}

/**
 * Guard untuk mencegah backfill field teknis yang bertentangan saat konsolidasi duplikat.
 */
function isTechnicalFieldConflictingForCustomer_(master, masterExt, fieldKey, candidateValue) {
  var val = clean_(candidateValue);
  if (!val || isPlaceholderTechValue_(val)) return false;
  var key = clean_(fieldKey).toUpperCase();
  if (key !== "NAMA_BY_TEKNIS" && key !== "SITE" && key !== "SITE_NAME" && key !== "SITE_ID_LAMA") {
    return false;
  }

  var masterId = typeof normalizeExternalCustomerId_ === "function"
    ? normalizeExternalCustomerId_(master && master.ID_PELANGGAN, masterExt)
    : clean_(master && master.ID_PELANGGAN).toUpperCase();
  if (masterId) {
    var emb = extractEmbeddedExternalIds_(val);
    if (emb.length > 0 && emb.indexOf(masterId) === -1) {
      return true;
    }
  }

  if (key === "NAMA_BY_TEKNIS") {
    var seg = extractCompanySegmentFromTechName_(val);
    if (seg.hasCorpPrefix && seg.tokens.length > 0 && !isNameConsistentWithCustomer_(seg, master || {}, masterExt || {})) {
      return true;
    }
  }

  var erpReg = resolveCustomerErpRegion_(master || {}, masterExt || {});
  if (erpReg && !isLocalLoopLikeCustomer_(master || {}, masterExt || {})) {
    var valReg = extractRegionFromCodeString_(val);
    if (valReg && !areRegionsCompatible_(erpReg.code, valReg.code)) {
      return true;
    }
  }
  return false;
}

/**
 * Audit juga baris PELANGGAN_SITES yang kolom TECH_CLIENT_NAME-nya membawa ID Pelanggan berbeda dari induknya.
 */
function auditTechnicalMismatchSitesInternal_(activeCustomers, ctx) {
  var custById = {};
  activeCustomers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });
  var sites = (readObjects_(DB.SITES) || []).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var mismatchedSites = [];

  sites.forEach(function(s) {
    var cid = clean_(s.CUSTOMER_ID);
    var parentCust = custById[cid];
    if (!parentCust) return;
    var parentExt = ctx.extCache[cid] || parseJsonSafe_(parentCust.EXTENDED_FIELDS_JSON, {});
    var parentExtId = typeof normalizeExternalCustomerId_ === "function"
      ? normalizeExternalCustomerId_(parentCust.ID_PELANGGAN, parentExt)
      : clean_(parentCust.ID_PELANGGAN).toUpperCase();
    var siteExtId = clean_(s.EXTERNAL_CUSTOMER_ID).toUpperCase();
    var validIds = {};
    if (parentExtId) validIds[parentExtId] = true;
    if (siteExtId) validIds[siteExtId] = true;

    var techClient = clean_(s.TECH_CLIENT_NAME);
    if (!techClient || isPlaceholderTechValue_(techClient)) return;

    var emb = extractEmbeddedExternalIds_(techClient);
    var foreignIds = (Object.keys(validIds).length > 0)
      ? emb.filter(function(eid) { return !validIds[eid]; })
      : [];

    if (foreignIds.length > 0) {
      var owner = ctx.byExtId[foreignIds[0]] || null;
      mismatchedSites.push({
        siteRecordId: clean_(s.SITE_RECORD_ID),
        customerId: cid,
        companyName: clean_(parentCust.COMPANY_NAME || parentCust.CUSTOMER_NAME),
        parentExternalId: parentExtId,
        siteName: clean_(s.SITE_NAME),
        techClientName: techClient,
        siteByOlt: clean_(s.SITE_BY_OLT),
        snOnu: clean_(s.SN_ONU),
        ipAddress: clean_(s.IP_ADDRESS),
        foreignIds: foreignIds,
        foreignOwner: owner && owner.customerId !== cid ? owner : null,
        reason: "TECH_CLIENT_NAME pada site memuat ID pelanggan berbeda (" + foreignIds.join(", ") + " ≠ " + parentExtId + ")."
      });
    }
  });

  return mismatchedSites;
}

function auditTechnicalIdentityMismatchesInternal_(options) {
  options = options || {};
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var ctx = buildTechnicalAuditContext_(activeCustomers);

  var confidenceFilter = clean_(options.confidence).toUpperCase();
  var searchQ = clean_(options.search).toLowerCase();

  var items = [];
  var highCount = 0;
  var mediumCount = 0;
  var lowCount = 0;
  var byReason = {};

  activeCustomers.forEach(function(c) {
    var ext = ctx.extCache[clean_(c.CUSTOMER_ID)] || {};
    var res = evaluateCustomerTechnicalMismatch_(c, ext, ctx);
    if (!res) return;

    if (res.confidence === "HIGH") highCount++;
    else if (res.confidence === "MEDIUM") mediumCount++;
    else lowCount++;

    res.reasonCodes.forEach(function(rc) {
      byReason[rc] = (byReason[rc] || 0) + 1;
    });

    if (confidenceFilter && confidenceFilter !== "ALL" && res.confidence !== confidenceFilter) return;
    if (searchQ) {
      var hay = [
        res.customerId, res.externalId, res.companyName,
        res.erpIdentity.branch, res.technicalSnapshot.namaByTeknis,
        res.technicalSnapshot.site, res.technicalSnapshot.siteByOlt,
        res.technicalSnapshot.snOnu, res.technicalSnapshot.ipAddress
      ].join(" ").toLowerCase();
      if (hay.indexOf(searchQ) === -1) return;
    }

    items.push(res);
  });

  var confRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  items.sort(function(a, b) {
    var d = (confRank[a.confidence] || 9) - (confRank[b.confidence] || 9);
    if (d !== 0) return d;
    if (b.findings.length !== a.findings.length) return b.findings.length - a.findings.length;
    return String(a.companyName).localeCompare(String(b.companyName));
  });

  var mismatchedSites = auditTechnicalMismatchSitesInternal_(activeCustomers, ctx);

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      totalActiveCustomers: activeCustomers.length,
      totalMismatched: highCount + mediumCount + lowCount,
      highConfidence: highCount,
      mediumConfidence: mediumCount,
      lowConfidence: lowCount,
      autoClearCandidates: items.filter(function(it) { return it.recommendedAction === "CLEAR_TECHNICAL_FIELDS"; }).length,
      mismatchedSiteRows: mismatchedSites.length,
      learnedOltRegions: Object.keys(ctx.oltRegionProfile).length,
      byReason: byReason
    },
    items: items,
    mismatchedSites: mismatchedSites
  };
}

/**
 * Evaluasi cepat untuk 1 pelanggan (digunakan di halaman Detail Pelanggan).
 */
function evaluateSingleCustomerTechnicalAudit_(customer, extFields) {
  if (!customer || isTrue_(customer.IS_DELETED)) return null;
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var ctx = buildTechnicalAuditContext_(activeCustomers);
  return evaluateCustomerTechnicalMismatch_(customer, extFields || ctx.extCache[clean_(customer.CUSTOMER_ID)] || {}, ctx);
}

/**
 * Kosongkan field teknis yang tidak sesuai identitas ERP pada 1 atau banyak pelanggan (NoLock).
 * - Identitas ERP (ID_PELANGGAN, PERUSAHAAN, CABANG, SID_ERP, CID_ERP, NO_FB, BANDWIDTH, HARGA, dll.)
 *   TIDAK PERNAH DIHAPUS.
 * - Snapshot nilai lama dicatat di LOG_AKTIVITAS untuk jejak audit & pemulihan.
 * - Validasi dijalankan ulang agar status kelengkapan & Data Issues langsung akurat.
 */
function clearMismatchedTechnicalFieldsNoLock_(actor, options) {
  options = options || {};
  var targetCustomerId = clean_(options.customerId);
  var includeMedium = isTrue_(options.includeMedium);
  var clearSiteRows = options.clearSiteRows !== false;
  var explicitFields = Array.isArray(options.fields) && options.fields.length ? options.fields : null;

  var audit = auditTechnicalIdentityMismatchesInternal_({});
  var candidates = audit.items.filter(function(it) {
    if (targetCustomerId) return it.customerId === targetCustomerId;
    if (it.confidence === "HIGH" && it.fieldsToClear.length > 0) return true;
    if (includeMedium && it.confidence === "MEDIUM" && it.fieldsToClear.length > 0) return true;
    return false;
  });

  var allCustomers = readObjects_(DB.CUSTOMERS) || [];
  var byId = {};
  allCustomers.forEach(function(c) { byId[clean_(c.CUSTOMER_ID)] = c; });

  var now = new Date();
  var dirtyCustomers = [];
  var clearedDetails = [];
  var totalFieldsCleared = 0;

  candidates.forEach(function(item) {
    var cust = byId[item.customerId];
    if (!cust || isTrue_(cust.IS_DELETED)) return;

    var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});
    var targetFields = explicitFields
      ? explicitFields.filter(function(f) { return TECH_AUDIT_CLEARABLE_EXT_FIELDS.indexOf(clean_(f).toUpperCase()) !== -1; })
      : (item.fieldsToClear.length > 0 ? item.fieldsToClear : ["NAMA_BY_TEKNIS", "SITE", "SITE_BY_OLT", "SN_ONU", "LAYANAN_BY_TEKNIS", "IP_ADDRESS", "IP_ADDRESS_TAMBAHAN"]);

    var snapshotCleared = {};
    var clearedList = [];

    targetFields.forEach(function(fieldKey) {
      var key = clean_(fieldKey).toUpperCase();
      var prevVal = clean_(ext[key]);
      if (key === "SITE" && !prevVal) prevVal = clean_(cust.SITE_NAME);
      if (key === "IP_ADDRESS" && !prevVal) prevVal = clean_(cust.IP_ADDRESS);
      if (key === "SN_ONU" && !prevVal) prevVal = clean_(cust.SN_ONU);

      if (prevVal !== "") {
        snapshotCleared[key] = prevVal;
        clearedList.push(key);
      }

      if (ext.hasOwnProperty(key)) delete ext[key];

      if (key === "SITE") {
        // Jika SITE_BY_OLT tidak ikut dikosongkan, pertahankan SITE_NAME dari SITE_BY_OLT; jika ikut kosong, kosongkan SITE_NAME
        cust.SITE_NAME = targetFields.indexOf("SITE_BY_OLT") !== -1 ? "" : clean_(ext.SITE_BY_OLT);
      } else if (key === "SITE_BY_OLT" && targetFields.indexOf("SITE") !== -1) {
        cust.SITE_NAME = "";
      } else if (key === "IP_ADDRESS") {
        cust.IP_ADDRESS = "";
      } else if (key === "SN_ONU") {
        cust.SN_ONU = "";
      }
    });

    if (clearedList.length === 0) return;

    // Pastikan SITE_NAME konsisten dengan SITE/SITE_BY_OLT terbaru
    if (clearedList.indexOf("SITE") !== -1 && clearedList.indexOf("SITE_BY_OLT") !== -1) {
      cust.SITE_NAME = "";
    }

    cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
    cust.UPDATED_AT = now;
    cust.UPDATED_BY = actor;
    dirtyCustomers.push(cust);
    totalFieldsCleared += clearedList.length;

    clearedDetails.push({
      customerId: item.customerId,
      externalId: item.externalId,
      companyName: item.companyName,
      confidence: item.confidence,
      clearedFields: clearedList,
      previousValues: snapshotCleared,
      reasons: item.reasonCodes
    });

    logAction_(actor, "CLEAR_TECH_MISMATCH", "CUSTOMER", item.customerId,
      "Mengosongkan " + clearedList.length + " field teknis tidak sesuai ERP (" + clearedList.join(", ") +
      ") | Alasan: " + item.reasonCodes.join(", ") + " | Snapshot lama: " + JSON.stringify(snapshotCleared).slice(0, 600));
  });

  if (dirtyCustomers.length > 0) {
    writeObjectsBatch_(DB.CUSTOMERS, dirtyCustomers);
  }

  // Opsional: kosongkan field teknis yang salah pada baris PELANGGAN_SITES yang terbukti beda ID pelanggan
  var sitesCleared = 0;
  if (clearSiteRows && audit.mismatchedSites.length > 0) {
    var siteTargetIds = {};
    audit.mismatchedSites.forEach(function(ms) {
      if (!targetCustomerId || ms.customerId === targetCustomerId) {
        siteTargetIds[ms.siteRecordId] = ms;
      }
    });
    if (Object.keys(siteTargetIds).length > 0) {
      var allSites = readObjects_(DB.SITES) || [];
      var dirtySites = [];
      allSites.forEach(function(st) {
        var meta = siteTargetIds[clean_(st.SITE_RECORD_ID)];
        if (!meta || isTrue_(st.IS_DELETED)) return;
        var prevSnap = {
          TECH_CLIENT_NAME: clean_(st.TECH_CLIENT_NAME),
          SITE_BY_OLT: clean_(st.SITE_BY_OLT),
          SN_ONU: clean_(st.SN_ONU),
          TECH_SERVICE: clean_(st.TECH_SERVICE),
          IP_ADDRESS: clean_(st.IP_ADDRESS),
          ADDITIONAL_IP: clean_(st.ADDITIONAL_IP)
        };
        st.TECH_CLIENT_NAME = "";
        st.SITE_BY_OLT = "";
        st.SN_ONU = "";
        st.TECH_SERVICE = "";
        st.IP_ADDRESS = "";
        st.ADDITIONAL_IP = "";
        st.UPDATED_AT = now;
        st.UPDATED_BY = actor;
        dirtySites.push(st);
        sitesCleared++;
        logAction_(actor, "CLEAR_TECH_MISMATCH", "SITE", clean_(st.SITE_RECORD_ID),
          "Mengosongkan field teknis site tidak sesuai ID induk (" + meta.customerId + ") | Snapshot lama: " + JSON.stringify(prevSnap).slice(0, 500));
      });
      if (dirtySites.length > 0) writeObjectsBatch_(DB.SITES, dirtySites);
    }
  }

  // Buat/perbarui antrean DATA_ISSUES (MISSING_DATA / NEEDS_REVIEW) untuk field teknis yang dikosongkan
  if (clearedDetails.length > 0) {
    var existingIssues = readObjects_(DB.ISSUES) || [];
    var existingOpenTechKeys = {};
    existingIssues.forEach(function(iss) {
      if (clean_(iss.ISSUE_STATUS) !== "Resolved" && clean_(iss.FIELD_NAME) === "LAYANAN_TEKNIS") {
        existingOpenTechKeys[clean_(iss.CUSTOMER_ID)] = true;
      }
    });
    var newTechIssues = [];
    clearedDetails.forEach(function(det) {
      if (existingOpenTechKeys[det.customerId]) return;
      var custRef = byId[det.customerId];
      newTechIssues.push({
        ISSUE_ID: generateId_("ISS"),
        CUSTOMER_ID: det.customerId,
        INTERCONNECTION_ID: "",
        ISSUE_TYPE: "NEEDS_REVIEW",
        FIELD_NAME: "LAYANAN_TEKNIS",
        ISSUE_DESCRIPTION: "Field teknis tidak sesuai identitas ERP telah dikosongkan (" + det.clearedFields.join(", ") + "). Menunggu pembaruan data teknis valid.",
        SEVERITY: "Medium",
        ISSUE_STATUS: "Open",
        ASSIGNED_TO: clean_(custRef && custRef.ASSIGNED_STAFF) || "ADMIN",
        DETECTED_AT: now,
        RESOLVED_AT: ""
      });
    });
    if (newTechIssues.length > 0) appendObjectsBatch_(DB.ISSUES, newTechIssues);

    if (!options.skipValidation) {
      if (targetCustomerId && clearedDetails.length === 1) {
        validateCustomer_(targetCustomerId);
      } else {
        runBatchValidationNoLock_(actor, { skipNotifications: true });
      }
    }
  }

  var afterAudit = auditTechnicalIdentityMismatchesInternal_({});
  return {
    success: true,
    customersCleared: clearedDetails.length,
    totalFieldsCleared: totalFieldsCleared,
    sitesCleared: sitesCleared,
    details: clearedDetails,
    remainingHighConfidence: afterAudit.summary.highConfidence,
    remainingTotalMismatched: afterAudit.summary.totalMismatched,
    message: (clearedDetails.length > 0 || sitesCleared > 0)
      ? ("Pembersihan selesai: " + totalFieldsCleared + " field teknis pada " + clearedDetails.length +
         " pelanggan" + (sitesCleared ? (" dan " + sitesCleared + " baris site") : "") +
         " telah dikosongkan dan dicatat ke Audit Log.")
      : "Tidak ada pelanggan berisiko tinggi (High Confidence) yang perlu dikosongkan."
  };
}

function apiAuditTechnicalMismatches(sessionToken, filters) {
  requireAuth_(sessionToken, "customer:view");
  return auditTechnicalIdentityMismatchesInternal_(filters || {});
}

function apiClearMismatchedTechnicalFields(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    return clearMismatchedTechnicalFieldsNoLock_(auth.actor, options || {});
  });
}
