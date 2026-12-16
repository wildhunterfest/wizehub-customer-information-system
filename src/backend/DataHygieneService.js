/******************************************************
 * DATAHYGIENESERVICE.JS
 * Master Data Hygiene & Auto-Normalizer lintas modul:
 * 1. Pembersihan nilai placeholder ("none", "-", "N/A", "null")
 * 2. Pemisahan format campuran "vid XXX, <IP>" -> IP bersih + VLAN_ID_TEKNIS
 * 3. Reset status PENYESUAIAN_JARINGAN_BILLING="Done" bila datek kosong
 * 4. Pembersihan label non-ID pada SITE_ID (mis. "Compliment")
 * 5. Pembersihan 1-site redundan di PELANGGAN_SITES (bukan Multi-Site Bundling)
 * 6. Standarisasi ejaan & tautan klien IPAM + pengayaan VLAN/DC dari Interkoneksi/CIS
 * 7. Audit operasional (Kontrak kedaluwarsa aktif, Selisih bandwidth, Harga Rp 0 aktif,
 *    kelengkapan Datek Local Loop & IPAM) -> sinkronisasi otomatis ke DATA_ISSUES.
 ******************************************************/

var HYGIENE_PLACEHOLDER_RE = /^(?:-|—|–|none|null|n\/a|na|nil|kosong|belum\s+ada|belum|\.+|\?+)$/i;

var HYGIENE_TEXT_CORE_FIELDS = [
  "CONTACT_PERSON", "PHONE", "ALTERNATIVE_PHONE", "EMAIL", "ADDRESS",
  "CITY", "PROVINCE", "SITE_NAME", "IP_ADDRESS", "SN_ONU", "CONTRACT_STATUS"
];

var HYGIENE_SKIP_EXT_KEYS = {
  MERGED_FROM_IDS: true,
  PAYMENT_SPLITS: true,
  PAYMENT_SCHEME: true,
  HARGA_SEBELUM_PPN: true,
  PAJAK: true,
  HARGA_SETELAH_PPN: true,
  BIAYA_REGISTRASI: true,
  LOCALLOOP: true,
  CO_LOCATION: true,
  COMPLIMENT: true,
  PUBLIC_AREA: true,
  CEKLIS_ERP: true,
  CEKLIS_LOYALTY: true
};

var HYGIENE_MISPLACED_SITE_ID_LABELS = {
  COMPLIMENT: "COMPLIMENT",
  COMPLIMENTARY: "COMPLIMENT",
  GRATIS: "COMPLIMENT",
  FREE: "COMPLIMENT",
  ENTERPRISE: "CATEGORY",
  CORPORATE: "CATEGORY",
  DEDICATED: "CATEGORY",
  RETAIL: "CATEGORY",
  SOHO: "CATEGORY",
  ACTIVE: "STATUS",
  AKTIF: "STATUS",
  DONE: "STATUS",
  YA: "FLAG",
  TIDAK: "FLAG"
};

function isHygienePlaceholder_(val) {
  if (typeof val === "boolean" || typeof val === "number") return false;
  var s = clean_(val);
  if (!s) return false;
  return HYGIENE_PLACEHOLDER_RE.test(s);
}

/**
 * Parse field IP yang bercampur teks VLAN atau multi-IP.
 * Contoh:
 *  - "vid 960, 198.51.100.133" -> { needsFix: true, primaryIp: "198.51.100.133", extraIps: [], vlans: ["960"] }
 *  - "VLAN 3010 / 203.0.113.10/30" -> { needsFix: true, primaryIp: "203.0.113.10/30", extraIps: [], vlans: ["3010"] }
 *  - "198.51.100.10, 198.51.100.11" -> { needsFix: true, primaryIp: "198.51.100.10", extraIps: ["198.51.100.11"], vlans: [] }
 *  - "198.51.100.10/30" -> { needsFix: false, primaryIp: "198.51.100.10/30", extraIps: [], vlans: [] }
 */
function parseMixedIpVlanValue_(rawVal) {
  var s = clean_(rawVal);
  if (!s || isHygienePlaceholder_(s)) {
    return { needsFix: false, primaryIp: "", extraIps: [], vlans: [] };
  }
  // Sudah bersih: IPv4 tunggal atau CIDR IPv4 valid
  if (/^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?:\/(?:[0-9]|[12]\d|3[0-2]))?$/.test(s)) {
    return { needsFix: false, primaryIp: s, extraIps: [], vlans: [] };
  }
  // Sudah bersih IPv6 dasar
  if (/^[0-9a-fA-F:]+(?:\/\d{1,3})?$/.test(s) && s.indexOf(":") !== -1) {
    return { needsFix: false, primaryIp: s, extraIps: [], vlans: [] };
  }

  var ips = [];
  var ipSeen = {};
  var reIp = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?:\/(?:[0-9]|[12]\d|3[0-2]))?)\b/g;
  var m;
  while ((m = reIp.exec(s)) !== null) {
    var ipTok = m[1];
    if (ipTok.indexOf("0.0.0.0") === 0 || ipTok.indexOf("127.0.0.1") === 0) continue;
    if (!ipSeen[ipTok]) {
      ipSeen[ipTok] = true;
      ips.push(ipTok);
    }
  }

  var vlans = [];
  var vSeen = {};
  var reVlan = /\b(?:vid|vlan|v-?lan|s-?vlan|c-?vlan|tag)\s*[:=#\-]?\s*(\d{1,4})\b/gi;
  var mv;
  while ((mv = reVlan.exec(s)) !== null) {
    var vn = parseInt(mv[1], 10);
    if (vn >= 1 && vn <= 4094 && !vSeen[vn]) {
      vSeen[vn] = true;
      vlans.push(String(vn));
    }
  }

  if (ips.length === 0 && vlans.length === 0) {
    return { needsFix: false, primaryIp: s, extraIps: [], vlans: [] };
  }

  return {
    needsFix: true,
    primaryIp: ips[0] || "",
    extraIps: ips.slice(1),
    vlans: vlans
  };
}

function mergeCsvTokenStrings_(existingStr, newTokens) {
  var list = [];
  var seen = {};
  clean_(existingStr).split(/[,;\s]+/).filter(Boolean).forEach(function(tok) {
    if (!isHygienePlaceholder_(tok) && !seen[tok]) {
      seen[tok] = true;
      list.push(tok);
    }
  });
  (newTokens || []).forEach(function(tok) {
    var t = clean_(tok);
    if (t && !isHygienePlaceholder_(t) && !seen[t]) {
      seen[t] = true;
      list.push(t);
    }
  });
  return list.join(", ");
}

function parseIsoOrFlexibleDateMs_(rawDate) {
  if (!rawDate) return NaN;
  if (rawDate instanceof Date) return isNaN(rawDate.getTime()) ? NaN : rawDate.getTime();
  var s = clean_(rawDate);
  if (!s || isHygienePlaceholder_(s)) return NaN;
  // ISO YYYY-MM-DD
  var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    var dIso = new Date(parseInt(iso[1], 10), parseInt(iso[2], 10) - 1, parseInt(iso[3], 10));
    return isNaN(dIso.getTime()) ? NaN : dIso.getTime();
  }
  // DD/MM/YYYY atau DD-MM-YYYY
  var dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    var d1 = parseInt(dmy[1], 10);
    var m1 = parseInt(dmy[2], 10);
    var y1 = parseInt(dmy[3], 10);
    if (m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= 31) {
      var dDmy = new Date(y1, m1 - 1, d1);
      return isNaN(dDmy.getTime()) ? NaN : dDmy.getTime();
    }
  }
  var parsed = Date.parse(s);
  return isNaN(parsed) ? NaN : parsed;
}

function hygieneLevenshtein_(a, b) {
  if (a === b) return 0;
  var la = a.length;
  var lb = b.length;
  if (Math.abs(la - lb) > 2) return 3;
  var prev = [];
  var curr = [];
  for (var j = 0; j <= lb; j++) prev[j] = j;
  for (var i = 1; i <= la; i++) {
    curr[0] = i;
    var rowMin = curr[0];
    for (var j2 = 1; j2 <= lb; j2++) {
      var cost = a.charAt(i - 1) === b.charAt(j2 - 1) ? 0 : 1;
      curr[j2] = Math.min(prev[j2] + 1, curr[j2 - 1] + 1, prev[j2 - 1] + cost);
      if (curr[j2] < rowMin) rowMin = curr[j2];
    }
    if (rowMin > 2) return 3;
    var tmp = prev; prev = curr; curr = tmp;
  }
  return prev[lb];
}

function normalizeHygieneCompanyCompact_(raw) {
  var s = clean_(raw).toUpperCase();
  if (!s) return "";
  s = s.replace(/\([^)]*\)/g, " ");
  s = s.replace(/\b(PT|CV|UD|PD|FA|TBK|PERSERO|LTD|INC|CORP)\b/g, " ");
  return s.replace(/[^A-Z0-9]/g, "");
}

function buildCanonicalCompanyMatcher_(activeCustomers) {
  var exactMap = {};
  var byLenBucket = {};
  var byPrefix6 = {};
  var list = [];
  var memo = {};

  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var name = clean_(c.COMPANY_NAME || c.CUSTOMER_NAME);
    var key = normalizeHygieneCompanyCompact_(name);
    if (!key || key.length < 4) return;
    var entry = { customerId: cid, companyName: name, key: key, status: clean_(c.CUSTOMER_STATUS) };
    if (!exactMap[key]) exactMap[key] = [];
    exactMap[key].push(entry);
    list.push(entry);

    var len = key.length;
    if (!byLenBucket[len]) byLenBucket[len] = [];
    byLenBucket[len].push(entry);

    if (len >= 6) {
      var p6 = key.slice(0, 6);
      if (!byPrefix6[p6]) byPrefix6[p6] = [];
      byPrefix6[p6].push(entry);
    }
  });

  function findUniqueCanonical(rawName) {
    var k = normalizeHygieneCompanyCompact_(rawName);
    if (!k || k.length < 5) return null;
    if (memo.hasOwnProperty(k)) return memo[k];

    // 1. Exact compact match (unique customer) — O(1)
    if (exactMap[k] && exactMap[k].length === 1) {
      memo[k] = { match: exactMap[k][0], matchType: "EXACT_NORMALIZED", score: 100 };
      return memo[k];
    }

    // 2. Prefix match untuk nama terpotong Excel 31 karakter (minimal 12 karakter cocok persis di awal) — O(bucket)
    if (k.length >= 12) {
      var p6Candidates = byPrefix6[k.slice(0, 6)] || [];
      var prefHits = p6Candidates.filter(function(item) {
        return item.key.length > k.length && item.key.indexOf(k) === 0;
      });
      if (prefHits.length === 1) {
        memo[k] = { match: prefHits[0], matchType: "TRUNCATED_TAB_PREFIX", score: 94 };
        return memo[k];
      }
    }

    // 3. Typo 1 karakter (Levenshtein === 1) untuk nama panjang >= 10 karakter (bucketed by length +/-1 + quick char filter)
    if (k.length >= 10) {
      var fuzzyHits = [];
      var c0 = k.charAt(0);
      var c1 = k.charAt(1);
      var cLast = k.charAt(k.length - 1);
      var lengths = [k.length - 1, k.length, k.length + 1];
      for (var li = 0; li < lengths.length; li++) {
        var bucket = byLenBucket[lengths[li]];
        if (!bucket) continue;
        for (var i = 0; i < bucket.length; i++) {
          var item = bucket[i];
          var ik = item.key;
          // At least one of first two chars or last char must align for edit distance 1
          if (ik.charAt(0) !== c0 && ik.charAt(1) !== c1 && ik.charAt(ik.length - 1) !== cLast) continue;
          if (hygieneLevenshtein_(k, ik) === 1) {
            fuzzyHits.push(item);
            if (fuzzyHits.length > 1) break;
          }
        }
        if (fuzzyHits.length > 1) break;
      }
      if (fuzzyHits.length === 1) {
        memo[k] = { match: fuzzyHits[0], matchType: "TYPO_1CHAR_FIX", score: 92 };
        return memo[k];
      }
    }

    memo[k] = null;
    return null;
  }

  return { findUniqueCanonical: findUniqueCanonical };
}

function auditDataHygieneInternal_(options) {
  options = options || {};
  var nowMs = options.nowMs || new Date().getTime();
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var activeSites = (readObjects_(DB.SITES) || []).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var activeConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var activeIpamAddrs = (readObjects_(DB.IPAM_ADDRESSES) || []).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var activeIpamSubnets = (readObjects_(DB.IPAM_SUBNETS) || []).filter(function(s) { return !isTrue_(s.IS_DELETED); });

  var custById = {};
  var extByCid = {};
  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    custById[cid] = c;
    extByCid[cid] = parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {});
  });

  var sitesByCust = {};
  activeSites.forEach(function(s) {
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid) return;
    if (!sitesByCust[cid]) sitesByCust[cid] = [];
    sitesByCust[cid].push(s);
  });

  var connsByCust = {};
  activeConns.forEach(function(cn) {
    var cid = clean_(cn.CUSTOMER_ID);
    if (!cid) return;
    if (!connsByCust[cid]) connsByCust[cid] = [];
    connsByCust[cid].push(cn);
  });

  var placeholderItems = [];
  var mixedIpItems = [];
  var staleDoneItems = [];
  var misplacedSiteIdItems = [];
  var singleSiteBundlingItems = [];
  var expiredContractItems = [];
  var bandwidthMismatchItems = [];
  var zeroPriceActiveItems = [];
  var incompleteTechCount = 0;

  // Map IP bersih -> VLAN yang diekstrak dari MASTER_PELANGGAN / PELANGGAN_SITES untuk memperkaya IPAM
  var ipToExtractedVlan = {};

  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var comp = clean_(c.COMPANY_NAME || c.CUSTOMER_NAME);
    var ext = extByCid[cid] || {};
    var isActive = clean_(c.CUSTOMER_STATUS).toLowerCase() === "active";

    // 1. Placeholder fields pada MASTER_PELANGGAN
    var phFields = [];
    HYGIENE_TEXT_CORE_FIELDS.forEach(function(f) {
      if (isHygienePlaceholder_(c[f])) phFields.push(f);
    });
    Object.keys(ext).forEach(function(k) {
      if (HYGIENE_SKIP_EXT_KEYS[k]) return;
      if (isHygienePlaceholder_(ext[k]) && phFields.indexOf(k) === -1) phFields.push(k);
    });
    if (phFields.length > 0) {
      placeholderItems.push({
        entityType: "CUSTOMER",
        recordId: cid,
        customerId: cid,
        companyName: comp,
        fields: phFields
      });
    }

    // 2. Mixed IP + VLAN pada MASTER_PELANGGAN
    var rawIp = clean_(ext.IP_ADDRESS || c.IP_ADDRESS);
    var ipParsed = parseMixedIpVlanValue_(rawIp);
    if (ipParsed.needsFix) {
      mixedIpItems.push({
        entityType: "CUSTOMER",
        recordId: cid,
        customerId: cid,
        companyName: comp,
        rawValue: rawIp,
        cleanIp: ipParsed.primaryIp,
        extraIps: ipParsed.extraIps,
        extractedVlans: ipParsed.vlans
      });
      if (ipParsed.primaryIp && ipParsed.vlans.length > 0) {
        ipToExtractedVlan[ipParsed.primaryIp.split("/")[0]] = ipParsed.vlans[0];
      }
    }

    // 3. Stale PENYESUAIAN_JARINGAN_BILLING = Done padahal seluruh datek inti kosong
    var adjStatus = clean_(ext.PENYESUAIAN_JARINGAN_BILLING);
    var hasTechCore = [ext.NAMA_BY_TEKNIS, ext.SITE_BY_OLT, ext.SN_ONU || c.SN_ONU, ext.IP_ADDRESS || c.IP_ADDRESS]
      .some(function(v) { return clean_(v) !== "" && !isHygienePlaceholder_(v); });
    if (!hasTechCore) incompleteTechCount++;
    if (/^(done|selesai|ok|sudah)$/i.test(adjStatus) && !hasTechCore) {
      staleDoneItems.push({
        customerId: cid,
        companyName: comp,
        currentValue: adjStatus,
        reason: "Status Penyesuaian Jaringan & Billing tercatat '" + adjStatus + "' tetapi seluruh field Datek inti masih kosong."
      });
    }

    // 4. Misplaced non-ID label di SITE_ID (contoh: "Compliment")
    var rawSiteId = clean_(ext.SITE_ID);
    var siteIdUpper = rawSiteId.toUpperCase();
    if (rawSiteId && HYGIENE_MISPLACED_SITE_ID_LABELS[siteIdUpper]) {
      misplacedSiteIdItems.push({
        customerId: cid,
        companyName: comp,
        currentValue: rawSiteId,
        detectedKind: HYGIENE_MISPLACED_SITE_ID_LABELS[siteIdUpper]
      });
    }

    // 5. Kontrak kedaluwarsa tapi status masih Active
    if (isActive) {
      var endRaw = clean_(ext.TANGGAL_KELUAR);
      var endMs = parseIsoOrFlexibleDateMs_(endRaw);
      if (!isNaN(endMs) && endMs < nowMs) {
        var daysPast = Math.floor((nowMs - endMs) / 86400000);
        if (daysPast >= 1) {
          expiredContractItems.push({
            entityType: "CUSTOMER",
            recordId: cid,
            customerId: cid,
            companyName: comp,
            siteName: clean_(c.SITE_NAME),
            endDate: endRaw,
            daysExpired: daysPast,
            status: clean_(c.CUSTOMER_STATUS)
          });
        }
      }
    }

    // 6. Selisih Bandwidth ERP vs Teknis
    if (typeof extractBandwidthMbps_ === "function") {
      var erpBw = extractBandwidthMbps_(ext.BANDWIDTH || c.BANDWIDTH) || extractBandwidthMbps_(ext.LAYANAN_SITE) || extractBandwidthMbps_(ext.SID_ERP);
      var techBw = extractBandwidthMbps_(ext.LAYANAN_BY_TEKNIS);
      if (erpBw && techBw && Math.abs(erpBw - techBw) >= 1) {
        bandwidthMismatchItems.push({
          entityType: "CUSTOMER",
          recordId: cid,
          customerId: cid,
          companyName: comp,
          erpBandwidth: clean_(ext.BANDWIDTH || c.BANDWIDTH) || (erpBw + " Mbps"),
          techService: clean_(ext.LAYANAN_BY_TEKNIS),
          erpMbps: erpBw,
          techMbps: techBw
        });
      }
    }

    // 7. Layanan aktif tanpa harga (kecuali Compliment)
    var isCompliment = isTrue_(ext.COMPLIMENT) || /compliment/i.test(clean_(ext.SEGMEN) + " " + clean_(c.CUSTOMER_CATEGORY) + " " + rawSiteId);
    if (isActive && !isCompliment) {
      var mrrNum = parseCurrencyNumber_(c.MRR_AFTER_TAX || ext.HARGA_SETELAH_PPN || ext.HARGA_SEBELUM_PPN);
      var custSites = sitesByCust[cid] || [];
      var hasSitePrice = custSites.some(function(st) { return (parseCurrencyNumber_(st.PRICE_EXC_PPN) || 0) > 0; });
      if ((mrrNum === null || mrrNum <= 0) && !hasSitePrice) {
        zeroPriceActiveItems.push({
          entityType: "CUSTOMER",
          recordId: cid,
          customerId: cid,
          companyName: comp,
          siteName: clean_(c.SITE_NAME),
          service: clean_(c.SERVICE_TYPE || ext.LAYANAN)
        });
      }
    }
  });

  // Audit PELANGGAN_SITES
  activeSites.forEach(function(s) {
    var sid = clean_(s.SITE_RECORD_ID);
    var cid = clean_(s.CUSTOMER_ID);
    var parent = custById[cid];
    var comp = clean_(s.COMPANY_NAME || (parent && (parent.COMPANY_NAME || parent.CUSTOMER_NAME)));
    var stNorm = clean_(s.SITE_STATUS || "Active").toLowerCase();
    var isSiteActive = stNorm === "active" || stNorm === "aktif";

    // Placeholder di PELANGGAN_SITES
    var sPh = [];
    ["TECH_CLIENT_NAME", "SITE_BY_OLT", "SN_ONU", "TECH_SERVICE", "IP_ADDRESS", "ADDITIONAL_IP", "NO_FB", "BANDWIDTH"].forEach(function(f) {
      if (isHygienePlaceholder_(s[f])) sPh.push(f);
    });
    if (sPh.length > 0) {
      placeholderItems.push({
        entityType: "SITE",
        recordId: sid,
        customerId: cid,
        companyName: comp,
        fields: sPh
      });
    }

    // Mixed IP + VLAN di PELANGGAN_SITES
    var sRawIp = clean_(s.IP_ADDRESS);
    var sIpParsed = parseMixedIpVlanValue_(sRawIp);
    if (sIpParsed.needsFix) {
      mixedIpItems.push({
        entityType: "SITE",
        recordId: sid,
        customerId: cid,
        companyName: comp,
        siteName: clean_(s.SITE_NAME),
        rawValue: sRawIp,
        cleanIp: sIpParsed.primaryIp,
        extraIps: sIpParsed.extraIps,
        extractedVlans: sIpParsed.vlans
      });
      if (sIpParsed.primaryIp && sIpParsed.vlans.length > 0) {
        ipToExtractedVlan[sIpParsed.primaryIp.split("/")[0]] = sIpParsed.vlans[0];
      }
    }

    // Expired active site contract
    if (isSiteActive) {
      var sEndMs = parseIsoOrFlexibleDateMs_(s.END_DATE);
      if (!isNaN(sEndMs) && sEndMs < nowMs) {
        var sDays = Math.floor((nowMs - sEndMs) / 86400000);
        if (sDays >= 1) {
          expiredContractItems.push({
            entityType: "SITE",
            recordId: sid,
            customerId: cid,
            companyName: comp,
            siteName: clean_(s.SITE_NAME),
            endDate: clean_(s.END_DATE),
            daysExpired: sDays,
            status: clean_(s.SITE_STATUS)
          });
        }
      }
    }

    // Bandwidth discrepancy on site
    if (typeof extractBandwidthMbps_ === "function") {
      var sErpBw = extractBandwidthMbps_(s.BANDWIDTH || s.SERVICE_NAME);
      var sTechBw = extractBandwidthMbps_(s.TECH_SERVICE);
      if (sErpBw && sTechBw && Math.abs(sErpBw - sTechBw) >= 1) {
        bandwidthMismatchItems.push({
          entityType: "SITE",
          recordId: sid,
          customerId: cid,
          companyName: comp,
          siteName: clean_(s.SITE_NAME),
          erpBandwidth: clean_(s.BANDWIDTH || s.SERVICE_NAME),
          techService: clean_(s.TECH_SERVICE),
          erpMbps: sErpBw,
          techMbps: sTechBw
        });
      }
    }

    // Active site without price (exclude Bundling Induk & Compliment)
    if (isSiteActive && stNorm.indexOf("induk") === -1) {
      var sPrice = parseCurrencyNumber_(s.PRICE_EXC_PPN);
      var pExt = extByCid[cid] || {};
      var pComp = isTrue_(pExt.COMPLIMENT) || /compliment/i.test(clean_(s.SERVICE_NAME) + " " + clean_(s.NOTES));
      if (!pComp && (sPrice === null || sPrice <= 0)) {
        zeroPriceActiveItems.push({
          entityType: "SITE",
          recordId: sid,
          customerId: cid,
          companyName: comp,
          siteName: clean_(s.SITE_NAME),
          service: clean_(s.SERVICE_NAME)
        });
      }
    }
  });

  // 5b. Single-Site pelanggan yang masuk PELANGGAN_SITES (padahal Multi-Site Bundling khusus >1 lokasi fisik!)
  Object.keys(sitesByCust).forEach(function(cid) {
    var list = sitesByCust[cid];
    var nonInduk = list.filter(function(s) { return clean_(s.SITE_STATUS).toLowerCase().indexOf("induk") === -1; });
    if (nonInduk.length !== 1) return;
    var cust = custById[cid];
    if (!cust) return;
    var s = nonInduk[0];
    // Pastikan bukan 1 cabang tersisa dari multi-site historis (cek apakah pelanggan pernah punya site lain yang di-churn/terminate)
    if (list.length > 1) return;
    singleSiteBundlingItems.push({
      customerId: cid,
      companyName: clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME),
      siteRecordId: clean_(s.SITE_RECORD_ID),
      siteName: clean_(s.SITE_NAME),
      sourceTab: clean_(s.SOURCE_TAB),
      priceExcPpn: clean_(s.PRICE_EXC_PPN),
      reason: "Pelanggan hanya memiliki 1 baris site di tabel Multi-Site Bundling — dapat dikonsolidasikan langsung ke profil Master Pelanggan."
    });
  });

  // 6. Standarisasi Nama Klien & Pengayaan VLAN/DC pada IPAM (Addresses + Subnets)
  var matcher = buildCanonicalCompanyMatcher_(activeCustomers);
  var ipamReconcileCandidates = [];
  var ipamEnrichCandidates = [];
  var ipamMissingVlanCount = 0;
  var ipamMissingGatewaySubnets = 0;
  var ipamHostsWithoutClient = 0;

  activeIpamSubnets.forEach(function(sb) {
    if (!clean_(sb.GATEWAY)) ipamMissingGatewaySubnets++;
    if (!clean_(sb.CUSTOMER_ID) && clean_(sb.RAW_CLIENT_NAME)) {
      var mSub = matcher.findUniqueCanonical(sb.RAW_CLIENT_NAME);
      if (mSub) {
        ipamReconcileCandidates.push({
          entityType: "IPAM_SUBNET",
          recordId: clean_(sb.SUBNET_ID),
          ipOrCidr: clean_(sb.CIDR),
          rawClientName: clean_(sb.RAW_CLIENT_NAME),
          matchedCustomerId: mSub.match.customerId,
          matchedCompanyName: mSub.match.companyName,
          matchType: mSub.matchType
        });
      }
    }
  });

  activeIpamAddrs.forEach(function(a) {
    var hasVlan = clean_(a.VLAN_ID) !== "" && !isHygienePlaceholder_(a.VLAN_ID);
    if (!hasVlan) ipamMissingVlanCount++;
    if (!clean_(a.CUSTOMER_ID) && !clean_(a.RAW_CLIENT_NAME) && /customer/i.test(clean_(a.ASSIGNMENT_TYPE))) {
      ipamHostsWithoutClient++;
    }

    var targetCid = clean_(a.CUSTOMER_ID);
    if (!targetCid && clean_(a.RAW_CLIENT_NAME)) {
      var mAddr = matcher.findUniqueCanonical(a.RAW_CLIENT_NAME);
      if (mAddr) {
        targetCid = mAddr.match.customerId;
        ipamReconcileCandidates.push({
          entityType: "IPAM_ADDRESS",
          recordId: clean_(a.IP_RECORD_ID),
          ipOrCidr: clean_(a.IP_ADDRESS),
          rawClientName: clean_(a.RAW_CLIENT_NAME),
          matchedCustomerId: mAddr.match.customerId,
          matchedCompanyName: mAddr.match.companyName,
          matchType: mAddr.matchType
        });
      }
    }

    // Cek apakah VLAN atau DC dapat diperkaya secara faktual dari Interkoneksi / VLAN yang diekstrak dari CIS
    var enrichVlan = "";
    var enrichDc = "";
    var ipCleanKey = clean_(a.IP_ADDRESS).split("/")[0];
    if (!hasVlan && ipToExtractedVlan[ipCleanKey]) {
      enrichVlan = ipToExtractedVlan[ipCleanKey];
    }
    if (targetCid) {
      var cExt = extByCid[targetCid] || {};
      if (!hasVlan && !enrichVlan && clean_(cExt.VLAN_ID_TEKNIS)) {
        enrichVlan = clean_(cExt.VLAN_ID_TEKNIS).split(/[,;\s]+/)[0];
      }
      var cConns = connsByCust[targetCid] || [];
      if (cConns.length === 1) {
        var onlyConn = cConns[0];
        if (!hasVlan && !enrichVlan && clean_(onlyConn.VLAN_ID)) {
          enrichVlan = clean_(onlyConn.VLAN_ID).split(/[,;\s]+/)[0];
        }
        if (!clean_(a.DC_ID) && clean_(onlyConn.DATA_CENTER_ID)) {
          enrichDc = clean_(onlyConn.DATA_CENTER_ID);
        }
      }
    }
    if (enrichVlan || enrichDc) {
      ipamEnrichCandidates.push({
        recordId: clean_(a.IP_RECORD_ID),
        ipAddress: clean_(a.IP_ADDRESS),
        customerId: targetCid,
        enrichVlan: enrichVlan,
        enrichDc: enrichDc
      });
    }
  });

  var totalAutoFixable = placeholderItems.length + mixedIpItems.length + staleDoneItems.length +
    misplacedSiteIdItems.length + singleSiteBundlingItems.length +
    ipamReconcileCandidates.length + ipamEnrichCandidates.length;

  var totalOperationalAlerts = expiredContractItems.length + bandwidthMismatchItems.length + zeroPriceActiveItems.length;

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      totalActiveCustomers: activeCustomers.length,
      totalActiveSites: activeSites.length,
      totalAutoFixable: totalAutoFixable,
      totalOperationalAlerts: totalOperationalAlerts,
      placeholderRecords: placeholderItems.length,
      mixedIpVlanRecords: mixedIpItems.length,
      staleAdjustmentDone: staleDoneItems.length,
      misplacedSiteIdLabels: misplacedSiteIdItems.length,
      singleSiteBundlingRecords: singleSiteBundlingItems.length,
      ipamNameAutoMatchCandidates: ipamReconcileCandidates.length,
      ipamVlanDcEnrichCandidates: ipamEnrichCandidates.length,
      expiredActiveContracts: expiredContractItems.length,
      bandwidthDiscrepancies: bandwidthMismatchItems.length,
      zeroPriceActiveRecords: zeroPriceActiveItems.length,
      customersWithoutCoreTech: incompleteTechCount,
      ipamMissingVlanCount: ipamMissingVlanCount,
      ipamMissingGatewaySubnets: ipamMissingGatewaySubnets,
      ipamHostsWithoutClient: ipamHostsWithoutClient
    },
    categories: {
      placeholders: placeholderItems,
      mixedIpVlan: mixedIpItems,
      staleAdjustmentDone: staleDoneItems,
      misplacedSiteId: misplacedSiteIdItems,
      singleSiteBundling: singleSiteBundlingItems,
      ipamNameMatches: ipamReconcileCandidates,
      ipamEnrichment: ipamEnrichCandidates,
      expiredContracts: expiredContractItems,
      bandwidthMismatches: bandwidthMismatchItems,
      zeroPriceActive: zeroPriceActiveItems
    }
  };
}

function runDataHygieneFixNoLock_(actor, options) {
  options = options || {};
  var fixPlaceholders = options.fixPlaceholders !== false;
  var fixMixedIp = options.fixMixedIp !== false;
  var fixStaleDone = options.fixStaleDone !== false;
  var fixMisplacedSiteId = options.fixMisplacedSiteId !== false;
  var consolidateSingleSiteBundling = options.consolidateSingleSiteBundling !== false;
  var standardizeIpamNames = options.standardizeIpamNames !== false;
  var enrichIpamVlanDc = options.enrichIpamVlanDc !== false;
  var syncOperationalIssues = options.syncOperationalIssues !== false;

  var audit = auditDataHygieneInternal_({});
  var now = new Date();

  var allCustomers = readObjects_(DB.CUSTOMERS) || [];
  var custById = {};
  allCustomers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var allSites = readObjects_(DB.SITES) || [];
  var siteById = {};
  allSites.forEach(function(s) { siteById[clean_(s.SITE_RECORD_ID)] = s; });

  var dirtyCust = {};
  var dirtySite = {};
  var stats = {
    placeholdersCleaned: 0,
    mixedIpNormalized: 0,
    staleDoneReset: 0,
    misplacedSiteIdFixed: 0,
    singleSiteBundlingConsolidated: 0,
    ipamNamesStandardized: 0,
    ipamVlanDcEnriched: 0,
    operationalIssuesOpened: 0,
    operationalIssuesResolved: 0
  };

  function getCustExt(cid) {
    var c = custById[cid];
    if (!c) return null;
    if (!c._hygieneExt) c._hygieneExt = parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {});
    return c._hygieneExt;
  }
  function markCustDirty(cid) {
    var c = custById[cid];
    if (!c) return;
    c.UPDATED_AT = now;
    c.UPDATED_BY = actor;
    dirtyCust[cid] = c;
  }
  function markSiteDirty(sid) {
    var s = siteById[sid];
    if (!s) return;
    s.UPDATED_AT = now;
    s.UPDATED_BY = actor;
    dirtySite[sid] = s;
  }

  // 1. Clean Placeholders
  if (fixPlaceholders) {
    audit.categories.placeholders.forEach(function(item) {
      if (item.entityType === "CUSTOMER") {
        var c = custById[item.customerId];
        var ext = getCustExt(item.customerId);
        if (!c || !ext) return;
        item.fields.forEach(function(f) {
          if (HYGIENE_TEXT_CORE_FIELDS.indexOf(f) !== -1 && isHygienePlaceholder_(c[f])) c[f] = "";
          if (ext.hasOwnProperty(f) && isHygienePlaceholder_(ext[f])) delete ext[f];
        });
        markCustDirty(item.customerId);
        stats.placeholdersCleaned++;
      } else if (item.entityType === "SITE") {
        var s = siteById[item.recordId];
        if (!s) return;
        item.fields.forEach(function(f) {
          if (isHygienePlaceholder_(s[f])) s[f] = "";
        });
        markSiteDirty(item.recordId);
        stats.placeholdersCleaned++;
      }
    });
  }

  // 2. Normalize Mixed IP + VLAN ("vid 960, 198.51.100.133" -> IP bersih + VLAN_ID_TEKNIS)
  if (fixMixedIp) {
    audit.categories.mixedIpVlan.forEach(function(item) {
      if (item.entityType === "CUSTOMER") {
        var c = custById[item.customerId];
        var ext = getCustExt(item.customerId);
        if (!c || !ext) return;
        c.IP_ADDRESS = item.cleanIp;
        if (item.cleanIp) ext.IP_ADDRESS = item.cleanIp;
        else delete ext.IP_ADDRESS;
        if (item.extraIps && item.extraIps.length > 0) {
          ext.IP_ADDRESS_TAMBAHAN = mergeCsvTokenStrings_(ext.IP_ADDRESS_TAMBAHAN, item.extraIps);
        }
        if (item.extractedVlans && item.extractedVlans.length > 0) {
          ext.VLAN_ID_TEKNIS = mergeCsvTokenStrings_(ext.VLAN_ID_TEKNIS, item.extractedVlans);
        }
        markCustDirty(item.customerId);
        stats.mixedIpNormalized++;
      } else if (item.entityType === "SITE") {
        var s = siteById[item.recordId];
        if (!s) return;
        s.IP_ADDRESS = item.cleanIp;
        if (item.extraIps && item.extraIps.length > 0) {
          s.ADDITIONAL_IP = mergeCsvTokenStrings_(s.ADDITIONAL_IP, item.extraIps);
        }
        if (item.extractedVlans && item.extractedVlans.length > 0) {
          var vTag = "VLAN: " + item.extractedVlans.join(",");
          if (clean_(s.NOTES).indexOf(vTag) === -1) {
            s.NOTES = clean_(s.NOTES) ? (clean_(s.NOTES) + " | " + vTag) : vTag;
          }
        }
        markSiteDirty(item.recordId);
        stats.mixedIpNormalized++;
      }
    });
  }

  // 3. Reset stale PENYESUAIAN_JARINGAN_BILLING="Done" when core tech fields are blank
  if (fixStaleDone) {
    audit.categories.staleAdjustmentDone.forEach(function(item) {
      var ext = getCustExt(item.customerId);
      if (!ext) return;
      delete ext.PENYESUAIAN_JARINGAN_BILLING;
      markCustDirty(item.customerId);
      stats.staleDoneReset++;
    });
  }

  // 4. Clean misplaced non-ID label in SITE_ID (e.g., "Compliment" -> COMPLIMENT=true, SITE_ID="")
  if (fixMisplacedSiteId) {
    audit.categories.misplacedSiteId.forEach(function(item) {
      var ext = getCustExt(item.customerId);
      if (!ext) return;
      if (item.detectedKind === "COMPLIMENT") ext.COMPLIMENT = true;
      delete ext.SITE_ID;
      markCustDirty(item.customerId);
      stats.misplacedSiteIdFixed++;
    });
  }

  // 5. Consolidate single-site rows mistakenly sitting inside Multi-Site Bundling
  if (consolidateSingleSiteBundling) {
    audit.categories.singleSiteBundling.forEach(function(item) {
      var c = custById[item.customerId];
      var ext = getCustExt(item.customerId);
      var s = siteById[item.siteRecordId];
      if (!c || !ext || !s || isTrue_(s.IS_DELETED)) return;

      // Backfill field valid yang kosong di Master Pelanggan (tanpa menyalin datek bermasalah)
      var sTechConflict = typeof isTechnicalFieldConflictingForCustomer_ === "function" &&
        isTechnicalFieldConflictingForCustomer_(c, ext, "NAMA_BY_TEKNIS", s.TECH_CLIENT_NAME);
      if (!clean_(c.ADDRESS) && clean_(s.INSTALL_ADDRESS)) {
        c.ADDRESS = clean_(s.INSTALL_ADDRESS);
        ext.ALAMAT_PEMASANGAN = c.ADDRESS;
      }
      if (!clean_(c.BANDWIDTH) && clean_(s.BANDWIDTH)) {
        c.BANDWIDTH = clean_(s.BANDWIDTH);
        ext.BANDWIDTH = c.BANDWIDTH;
      }
      if (!clean_(ext.NO_FB) && clean_(s.NO_FB)) ext.NO_FB = clean_(s.NO_FB);
      if (!clean_(ext.TANGGAL_MASUK) && clean_(s.START_DATE)) ext.TANGGAL_MASUK = clean_(s.START_DATE);
      if (!clean_(ext.TANGGAL_KELUAR) && clean_(s.END_DATE)) ext.TANGGAL_KELUAR = clean_(s.END_DATE);
      if (!clean_(ext.HARGA_SEBELUM_PPN) && clean_(s.PRICE_EXC_PPN)) ext.HARGA_SEBELUM_PPN = clean_(s.PRICE_EXC_PPN);
      if (!clean_(c.MRR_AFTER_TAX) && clean_(s.PRICE_EXC_PPN)) c.MRR_AFTER_TAX = formatRupiah_(s.PRICE_EXC_PPN);

      if (!sTechConflict) {
        if (!clean_(c.SITE_NAME) && clean_(s.SITE_NAME) && !isHygienePlaceholder_(s.SITE_NAME)) {
          c.SITE_NAME = clean_(s.SITE_NAME);
          if (!clean_(ext.SITE)) ext.SITE = c.SITE_NAME;
        }
        if (!clean_(ext.SITE_BY_OLT) && clean_(s.SITE_BY_OLT) && !isHygienePlaceholder_(s.SITE_BY_OLT)) ext.SITE_BY_OLT = clean_(s.SITE_BY_OLT);
        if (!clean_(c.SN_ONU) && clean_(s.SN_ONU) && !isHygienePlaceholder_(s.SN_ONU)) {
          c.SN_ONU = clean_(s.SN_ONU);
          ext.SN_ONU = c.SN_ONU;
        }
        if (!clean_(c.IP_ADDRESS) && clean_(s.IP_ADDRESS) && !isHygienePlaceholder_(s.IP_ADDRESS)) {
          var cleanSiteIp = parseMixedIpVlanValue_(s.IP_ADDRESS);
          c.IP_ADDRESS = cleanSiteIp.needsFix ? cleanSiteIp.primaryIp : clean_(s.IP_ADDRESS);
          ext.IP_ADDRESS = c.IP_ADDRESS;
        }
      }

      s.IS_DELETED = true;
      s.STATUS_REASON = "Dikonsolidasikan ke Master Pelanggan (pelanggan 1-site, bukan Multi-Site Bundling)";
      markCustDirty(item.customerId);
      markSiteDirty(item.siteRecordId);
      stats.singleSiteBundlingConsolidated++;
    });
  }

  // Flush dirty MASTER_PELANGGAN & PELANGGAN_SITES
  var dirtyCustList = Object.keys(dirtyCust).map(function(cid) {
    var c = dirtyCust[cid];
    if (c._hygieneExt) {
      c.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(c._hygieneExt);
      delete c._hygieneExt;
    }
    return c;
  });
  var dirtySiteList = Object.keys(dirtySite).map(function(sid) { return dirtySite[sid]; });

  if (dirtyCustList.length > 0) writeObjectsBatch_(DB.CUSTOMERS, dirtyCustList);
  if (dirtySiteList.length > 0) writeObjectsBatch_(DB.SITES, dirtySiteList);

  // 6. IPAM Client Name Standardization & Factual VLAN/DC Enrichment
  var allIpamAddrs = readObjects_(DB.IPAM_ADDRESSES) || [];
  var allIpamSubnets = readObjects_(DB.IPAM_SUBNETS) || [];
  var addrById = {};
  allIpamAddrs.forEach(function(a) { addrById[clean_(a.IP_RECORD_ID)] = a; });
  var subById = {};
  allIpamSubnets.forEach(function(sb) { subById[clean_(sb.SUBNET_ID)] = sb; });

  var dirtyAddrs = {};
  var dirtySubs = {};

  if (standardizeIpamNames) {
    audit.categories.ipamNameMatches.forEach(function(m) {
      if (m.entityType === "IPAM_ADDRESS") {
        var a = addrById[m.recordId];
        if (!a || isTrue_(a.IS_DELETED)) return;
        a.CUSTOMER_ID = m.matchedCustomerId;
        a.MATCH_STATUS = "Auto-Matched";
        a.MATCH_SCORE = m.matchType === "EXACT_NORMALIZED" ? "100" : "92";
        a.MATCH_NOTE = "Standarisasi ejaan (" + m.matchType + "): '" + m.rawClientName + "' -> '" + m.matchedCompanyName + "'";
        a.UPDATED_AT = now;
        a.UPDATED_BY = actor;
        dirtyAddrs[m.recordId] = a;
        stats.ipamNamesStandardized++;
      } else if (m.entityType === "IPAM_SUBNET") {
        var sb = subById[m.recordId];
        if (!sb || isTrue_(sb.IS_DELETED)) return;
        sb.CUSTOMER_ID = m.matchedCustomerId;
        sb.MATCH_STATUS = "Auto-Matched";
        sb.MATCH_SCORE = m.matchType === "EXACT_NORMALIZED" ? "100" : "92";
        sb.MATCH_NOTE = "Standarisasi ejaan (" + m.matchType + "): '" + m.rawClientName + "' -> '" + m.matchedCompanyName + "'";
        sb.UPDATED_AT = now;
        sb.UPDATED_BY = actor;
        dirtySubs[m.recordId] = sb;
        stats.ipamNamesStandardized++;
      }
    });
  }

  if (enrichIpamVlanDc) {
    audit.categories.ipamEnrichment.forEach(function(en) {
      var a = addrById[en.recordId];
      if (!a || isTrue_(a.IS_DELETED)) return;
      var changed = false;
      if (en.enrichVlan && (!clean_(a.VLAN_ID) || isHygienePlaceholder_(a.VLAN_ID))) {
        a.VLAN_ID = en.enrichVlan;
        changed = true;
      }
      if (en.enrichDc && !clean_(a.DC_ID)) {
        a.DC_ID = en.enrichDc;
        changed = true;
      }
      if (changed) {
        a.UPDATED_AT = now;
        a.UPDATED_BY = actor;
        dirtyAddrs[en.recordId] = a;
        stats.ipamVlanDcEnriched++;
      }
    });
  }

  var dirtyAddrList = Object.keys(dirtyAddrs).map(function(id) { return dirtyAddrs[id]; });
  var dirtySubList = Object.keys(dirtySubs).map(function(id) { return dirtySubs[id]; });
  if (dirtyAddrList.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyAddrList);
  if (dirtySubList.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtySubList);

  // 7. Sinkronisasi Antrean Isu Operasional ke DATA_ISSUES (Kontrak Kedaluwarsa, Selisih Bandwidth, Harga Rp 0 Aktif)
  if (syncOperationalIssues) {
    var postFixAudit = auditDataHygieneInternal_({});
    var managedFields = { CONTRACT_EXPIRED: true, BANDWIDTH_MISMATCH: true, ZERO_PRICE_ACTIVE: true };
    var desiredMap = {};

    postFixAudit.categories.expiredContracts.forEach(function(it) {
      var key = it.customerId + "|CONTRACT_EXPIRED";
      if (!desiredMap[key]) {
        desiredMap[key] = {
          customerId: it.customerId,
          field: "CONTRACT_EXPIRED",
          severity: "High",
          description: "Kontrak melewati Tanggal Keluar (" + it.endDate + ", lewat " + it.daysExpired + " hari) namun status masih Active — verifikasi perpanjangan atau churn."
        };
      }
    });
    postFixAudit.categories.bandwidthMismatches.forEach(function(it) {
      var key = it.customerId + "|BANDWIDTH_MISMATCH";
      if (!desiredMap[key]) {
        desiredMap[key] = {
          customerId: it.customerId,
          field: "BANDWIDTH_MISMATCH",
          severity: "Medium",
          description: "Selisih kapasitas ERP (" + it.erpBandwidth + ") vs Layanan by Teknis (" + it.techService + ") — verifikasi upgrade/downgrade."
        };
      }
    });
    postFixAudit.categories.zeroPriceActive.forEach(function(it) {
      var key = it.customerId + "|ZERO_PRICE_ACTIVE";
      if (!desiredMap[key]) {
        desiredMap[key] = {
          customerId: it.customerId,
          field: "ZERO_PRICE_ACTIVE",
          severity: "Medium",
          description: "Layanan berstatus Active namun harga/MRR masih kosong atau Rp 0 (bukan Compliment)."
        };
      }
    });

    var existingIssues = readObjects_(DB.ISSUES) || [];
    var existingOpen = {};
    var issueUpdates = [];

    existingIssues.forEach(function(iss) {
      var fn = clean_(iss.FIELD_NAME);
      if (!managedFields[fn] || clean_(iss.ISSUE_STATUS) === "Resolved") return;
      var k = clean_(iss.CUSTOMER_ID) + "|" + fn;
      if (!desiredMap[k]) {
        iss.ISSUE_STATUS = "Resolved";
        iss.RESOLVED_AT = now;
        issueUpdates.push(iss);
        stats.operationalIssuesResolved++;
      } else {
        existingOpen[k] = true;
      }
    });

    var newIssues = [];
    Object.keys(desiredMap).forEach(function(k) {
      if (existingOpen[k]) return;
      var d = desiredMap[k];
      var cRef = custById[d.customerId];
      newIssues.push({
        ISSUE_ID: generateId_("ISS"),
        CUSTOMER_ID: d.customerId,
        INTERCONNECTION_ID: "",
        ISSUE_TYPE: "NEEDS_REVIEW",
        FIELD_NAME: d.field,
        ISSUE_DESCRIPTION: d.description,
        SEVERITY: d.severity,
        ISSUE_STATUS: "Open",
        ASSIGNED_TO: clean_(cRef && cRef.ASSIGNED_STAFF) || "ADMIN",
        DETECTED_AT: now,
        RESOLVED_AT: ""
      });
      stats.operationalIssuesOpened++;
    });

    if (issueUpdates.length > 0) writeObjectsBatch_(DB.ISSUES, issueUpdates);
    if (newIssues.length > 0) appendObjectsBatch_(DB.ISSUES, newIssues);
  }

  var totalMutations = stats.placeholdersCleaned + stats.mixedIpNormalized + stats.staleDoneReset +
    stats.misplacedSiteIdFixed + stats.singleSiteBundlingConsolidated +
    stats.ipamNamesStandardized + stats.ipamVlanDcEnriched;

  if (totalMutations > 0 && !options.skipValidation) {
    runBatchValidationNoLock_(actor, { skipNotifications: true });
  }

  if (totalMutations > 0 || stats.operationalIssuesOpened > 0 || stats.operationalIssuesResolved > 0) {
    logAction_(actor, "DATA_HYGIENE_FIX", "DATA_QUALITY", "ALL",
      "Auto-Normalizer Hygiene: placeholder=" + stats.placeholdersCleaned +
      ", ipVlanSplit=" + stats.mixedIpNormalized +
      ", staleDoneReset=" + stats.staleDoneReset +
      ", siteIdLabelFix=" + stats.misplacedSiteIdFixed +
      ", singleSiteConsolidated=" + stats.singleSiteBundlingConsolidated +
      ", ipamNameStd=" + stats.ipamNamesStandardized +
      ", ipamVlanDcEnrich=" + stats.ipamVlanDcEnriched +
      ", opIssuesOpened=" + stats.operationalIssuesOpened +
      ", opIssuesResolved=" + stats.operationalIssuesResolved);
  }

  var afterAudit = auditDataHygieneInternal_({});
  return {
    success: true,
    stats: stats,
    totalFixed: totalMutations,
    remainingAutoFixable: afterAudit.summary.totalAutoFixable,
    remainingOperationalAlerts: afterAudit.summary.totalOperationalAlerts,
    afterSummary: afterAudit.summary,
    message: totalMutations > 0
      ? ("Normalisasi Hygiene selesai: " + totalMutations + " perbaikan otomatis diterapkan (" +
         stats.placeholdersCleaned + " placeholder, " + stats.mixedIpNormalized + " IP/VLAN campuran, " +
         stats.staleDoneReset + " status Done semu, " + stats.misplacedSiteIdFixed + " SITE_ID tertukar, " +
         stats.singleSiteBundlingConsolidated + " bundling 1-site, " + stats.ipamNamesStandardized + " ejaan IPAM, " +
         stats.ipamVlanDcEnriched + " pengayaan VLAN/DC IPAM) + " + stats.operationalIssuesOpened + " antrean operasional disinkronkan.")
      : ("Seluruh data auto-hygiene sudah bersih (" + stats.operationalIssuesOpened + " isu operasional baru disinkronkan ke Data Quality).")
  };
}

function apiAuditDataHygiene(sessionToken, options) {
  requireAuth_(sessionToken, "customer:view");
  return auditDataHygieneInternal_(options || {});
}

/**
 * Endpoint ringan terpadu untuk memuat angka badge seluruh tab Data Quality Center
 * dalam 1 kali panggilan RPC (mencegah burst 5 RPC paralel berat saat membuka halaman).
 */
function apiGetQualityTabBadges(sessionToken) {
  requireAuth_(sessionToken, "customer:view");
  var dupSum = typeof auditCustomerDuplicatesInternal_ === "function"
    ? (auditCustomerDuplicatesInternal_({}).summary || {})
    : {};
  var techSum = typeof auditTechnicalIdentityMismatchesInternal_ === "function"
    ? (auditTechnicalIdentityMismatchesInternal_({}).summary || {})
    : {};
  var infraSum = typeof auditNonCustomerInfraRecordsInternal_ === "function"
    ? (auditNonCustomerInfraRecordsInternal_({}).summary || {})
    : {};
  var swNeedSync = (infraSum.switchPorts && infraSum.switchPorts.needsRoleSyncCount) || 0;
  var hygSum = auditDataHygieneInternal_({}).summary || {};

  return {
    duplicates: (dupSum.duplicateClusters || 0) + (dupSum.misclassifiedSplitPaymentCustomers || 0),
    techMismatch: techSum.highConfidence || techSum.totalMismatched || 0,
    infraClassify: (infraSum.highConfidence || infraSum.totalNonCustomerInfra || 0) + swNeedSync,
    hygiene: (hygSum.totalAutoFixable || 0) + (hygSum.totalOperationalAlerts || 0)
  };
}

function apiRunDataHygieneFix(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    return runDataHygieneFixNoLock_(auth.actor, options || {});
  });
}

/**
 * Eksekusi Paket Lengkap 3-Tahap dari 1 tombol/CLI:
 * 1. Konsolidasi duplikat CUSTOMER_ID & pemisahan Split Payment dari Bundling
 * 2. Pengosongan Datek yang tidak sesuai Identitas ERP (High Confidence)
 * 3. Master Data Hygiene & Auto-Normalizer + Sinkronisasi Isu Operasional
 */
function apiRunComprehensiveDataFix(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  options = options || {};
  return withLock_(function() {
    var dedupSummary = null;
    if (options.runDedup !== false && typeof auditCustomerDuplicatesInternal_ === "function" && typeof createDedupExecutionContext_ === "function") {
      var dAudit = auditCustomerDuplicatesInternal_({});
      var ctx = createDedupExecutionContext_();
      var recMerged = 0;
      dAudit.clusters.forEach(function(cl) {
        var dupIds = cl.duplicates.map(function(d) { return d.customerId; });
        var r = consolidateCustomerClusterNoLock_(auth.actor, cl.recommendedMasterId, dupIds, ctx);
        recMerged += r.mergedCount || 0;
      });
      if (recMerged > 0) flushDedupExecutionContext_(ctx);
      var splitMig = (typeof migrateSplitPaymentSitesNoLock_ === "function")
        ? migrateSplitPaymentSitesNoLock_(auth.actor, "")
        : { sitesMigrated: 0, splitsCreated: 0 };
      dedupSummary = {
        clustersMerged: dAudit.clusters.length,
        recordsMerged: recMerged,
        splitSitesMigrated: splitMig.sitesMigrated || 0
      };
    }

    var techClearSummary = null;
    if (options.runTechClear !== false && typeof clearMismatchedTechnicalFieldsNoLock_ === "function") {
      techClearSummary = clearMismatchedTechnicalFieldsNoLock_(auth.actor, {
        includeMedium: false,
        clearSiteRows: true,
        skipValidation: true
      });
    }

    var infraReclassSummary = null;
    if (options.runInfraReclassify !== false && typeof reclassifyInfraCustomersNoLock_ === "function") {
      infraReclassSummary = reclassifyInfraCustomersNoLock_(auth.actor, {
        includeMedium: false,
        skipValidation: true
      });
    }
    var portClassSyncSummary = null;
    if (options.runInfraReclassify !== false && typeof syncAllSwitchPortClassificationsNoLock_ === "function") {
      portClassSyncSummary = syncAllSwitchPortClassificationsNoLock_(auth.actor);
    }

    var hygieneSummary = runDataHygieneFixNoLock_(auth.actor, Object.assign({}, options, { skipValidation: true }));
    var valRes = runBatchValidationNoLock_(auth.actor, { skipNotifications: true });

    logAction_(auth.actor, "COMPREHENSIVE_FIX", "DATA_QUALITY", "ALL",
      "Paket Perbaikan Menyeluruh: dedup=" + (dedupSummary ? dedupSummary.recordsMerged : 0) +
      ", splitMigrated=" + (dedupSummary ? dedupSummary.splitSitesMigrated : 0) +
      ", techCleared=" + (techClearSummary ? techClearSummary.customersCleared : 0) +
      ", infraReclassified=" + (infraReclassSummary ? infraReclassSummary.reclassifiedCount : 0) +
      ", portsClassified=" + (portClassSyncSummary ? portClassSyncSummary.portsUpdated : 0) +
      ", hygieneFixed=" + (hygieneSummary ? hygieneSummary.totalFixed : 0));

    return {
      success: true,
      dedup: dedupSummary,
      technicalMismatchClear: techClearSummary,
      infraReclassify: infraReclassSummary,
      portClassSync: portClassSyncSummary,
      hygiene: hygieneSummary,
      validation: valRes,
      message: "Paket perbaikan menyeluruh selesai: " +
        (dedupSummary ? (dedupSummary.recordsMerged + " duplikat digabung, " + dedupSummary.splitSitesMigrated + " split payment dipisah, ") : "") +
        (techClearSummary ? (techClearSummary.customersCleared + " datek salah dikosongkan, ") : "") +
        (infraReclassSummary ? (infraReclassSummary.reclassifiedCount + " non-pelanggan infra direklasifikasi, ") : "") +
        (portClassSyncSummary && portClassSyncSummary.portsUpdated ? (portClassSyncSummary.portsUpdated + " port switch diklasifikasikan, ") : "") +
        (hygieneSummary ? (hygieneSummary.totalFixed + " normalisasi hygiene diterapkan.") : "")
    };
  });
}
