/******************************************************
 * VLANSERVICE.JS
 * Database VLAN Regional / L2 Broadcast Domain (2-4094):
 * - Memisahkan pool per Daerah / L2 Domain (Jakarta, Bandung,
 *   Tasikmalaya / Ciamis, dll.) + dukungan cek/booking Lintas Daerah.
 * - Mengecualikan port "VLAN ALL", trunk Uplink / Backbone / Metro-E,
 *   port Down kosong, serta nama VLAN default switch (VLAN-16, VLAN-101).
 * - Menyediakan pencarian VLAN kosong anti-konflik, Booking/Reservasi,
 *   & Auto-Aktivasi Real-Time dari SNMP Switch.
 ******************************************************/

var VLAN_BOOKINGS_SETTING_KEY = "VLAN_BOOKINGS_JSON";
var VLAN_DOMAIN_MAP_SETTING_KEY = "VLAN_DOMAINS_JSON";
var VLAN_POOL_MIN_ID = 2;
var VLAN_POOL_MAX_ID = 4094;
var VLAN_BULK_TRUNK_THRESHOLD = 100;

var VLAN_STATUS_META = {
  AVAILABLE: { key: "AVAILABLE", code: "A", label: "Available", badge: "badge-green", hex: "#10b981" },
  CLIENT_USED: { key: "CLIENT_USED", code: "C", label: "Used · Client", badge: "badge-blue", hex: "#2563eb" },
  BOOKED: { key: "BOOKED", code: "B", label: "Booked", badge: "badge-amber", hex: "#f59e0b" },
  UNMATCHED_SWITCH: { key: "UNMATCHED_SWITCH", code: "U", label: "Switch (Belum Taut Client)", badge: "badge-amber", hex: "#eab308" },
  INFRA: { key: "INFRA", code: "I", label: "Used · Infra / Peering", badge: "badge-purple", hex: "#7c3aed" },
  MGMT: { key: "MGMT", code: "M", label: "Management / OOB", badge: "badge-cyan", hex: "#0891b2" },
  SERVER_FARM: { key: "SERVER_FARM", code: "S", label: "Server Farm / Internal", badge: "badge-indigo", hex: "#4f46e5" },
  IDLE_SWITCH: { key: "IDLE_SWITCH", code: "D", label: "Idle (Switch Config)", badge: "badge-gray", hex: "#f97316" },
  ZOMBIE: { key: "ZOMBIE", code: "Z", label: "Zombie (Client Non-Aktif)", badge: "badge-rose", hex: "#ec4899" },
  CONFLICT: { key: "CONFLICT", code: "X", label: "Konflik / Duplikat", badge: "badge-red", hex: "#e11d48" },
  RESERVED: { key: "RESERVED", code: "R", label: "Reserved Sistem", badge: "badge-gray", hex: "#64748b" }
};

function readVlanDomainMapRaw_(settingsMap) {
  var map = settingsMap || getSettingsMap_();
  var raw = map[VLAN_DOMAIN_MAP_SETTING_KEY] || "{}";
  var parsed = parseJsonSafe_(raw, {});
  if (!parsed || typeof parsed !== "object") parsed = {};
  var dcOverrides = (parsed.dcOverrides && typeof parsed.dcOverrides === "object") ? parsed.dcOverrides : {};
  return { dcOverrides: dcOverrides };
}

function normalizeVlanDomainKey_(rawKey) {
  return clean_(rawKey).toUpperCase().replace(/[^A-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
}

function resolveVlanDomainForDc_(dcObj, domainCfg, fallbackSwHost) {
  var cfg = domainCfg || { dcOverrides: {} };
  var dcId = dcObj ? clean_(dcObj.DC_ID) : "";
  var dcCode = dcObj ? clean_(dcObj.DC_CODE) : "";

  var ov = (dcId && cfg.dcOverrides[dcId]) || (dcCode && cfg.dcOverrides[dcCode]) || null;
  if (ov && clean_(ov.domainKey)) {
    return {
      key: normalizeVlanDomainKey_(ov.domainKey),
      label: clean_(ov.domainLabel) || clean_(ov.domainKey),
      isManualOverride: true
    };
  }

  var loc = dcObj ? clean_(dcObj.LOCATION) : "";
  var name = dcObj ? clean_(dcObj.DC_NAME) : "";
  var host = clean_(fallbackSwHost);
  var combined = [loc, name, dcCode, host].filter(Boolean).join(" ").toLowerCase();

  // 1. Priangan Timur (Tasikmalaya / Ciamis / Garut / Banjar)
  if (/\b(?:tasik|tasikmalaya|ciamis|garut|banjar|pangandaran|singaparna|priangan|tsm)\b/i.test(combined)) {
    return { key: "TSM", label: "Tasikmalaya / Ciamis", isManualOverride: false };
  }
  // 2. Jakarta / Jabodetabek
  if (/\b(?:jakarta|jkt|jak|duren[\s_-]*tiga|idc|cyber\d*|kuningan[\s_-]*jakarta|mampang|gatsu|bekasi|tangerang|depok|bogor|cibitung|cikarang|karawang|bsd|serpong|banten)\b/i.test(combined)) {
    return { key: "JKT", label: "Jakarta", isManualOverride: false };
  }
  // 3. Cirebon / Sukabumi / Purwakarta / Subang
  if (/\b(?:cirebon|indramayu|majalengka|subang|purwakarta|sukabumi|cianjur)\b/i.test(combined)) {
    return { key: "JB_LAIN", label: "Cirebon / Sukabumi", isManualOverride: false };
  }
  // 4. Bandung Raya
  if (/\b(?:bandung|bdg|bbu|neuviz|neucentrix|ncix|cndc|lembong|asia[\s_-]*afrika|bumiputera|patuha|buahbatu|dago|cimahi|sumedang|jawa[\s_-]*barat)\b/i.test(combined)) {
    return { key: "BDG", label: "Bandung", isManualOverride: false };
  }
  // 5. Jawa Tengah & DIY
  if (/\b(?:semarang|solo|surakarta|yogyakarta|jogja|sleman|purwokerto|tegal|magelang|jawa[\s_-]*tengah)\b/i.test(combined)) {
    return { key: "JTG", label: "Jawa Tengah & DIY", isManualOverride: false };
  }
  // 6. Jawa Timur
  if (/\b(?:surabaya|malang|sidoarjo|gresik|kediri|jawa[\s_-]*timur|jatim|sby)\b/i.test(combined)) {
    return { key: "JTM", label: "Jawa Timur", isManualOverride: false };
  }
  // 7. Bali / Sumatera / Kalimantan / Sulawesi / Batam
  if (/\b(?:batam|medan|palembang|pekanbaru|lampung|padang)\b/i.test(combined)) {
    return { key: "SUM", label: "Sumatera / Batam", isManualOverride: false };
  }
  if (/\b(?:bali|denpasar|makassar|balikpapan|samarinda|banjarmasin|manado)\b/i.test(combined)) {
    return { key: "KTI", label: "Bali / Indonesia Timur", isManualOverride: false };
  }

  // Fallback per kota di LOCATION atau DC_CODE agar DC non-kota tidak tercampur paksa
  if (loc) {
    var citySeg = loc.split(",")[0].replace(/^(?:kota|kab\.?|kabupaten)\s+/i, "").trim();
    if (citySeg.length >= 3) {
      return {
        key: "REG_" + normalizeVlanDomainKey_(citySeg).slice(0, 14),
        label: citySeg,
        isManualOverride: false
      };
    }
  }
  if (dcObj) {
    var dcFallback = clean_(dcCode || dcId) || "DEFAULT";
    return {
      key: "DC_" + normalizeVlanDomainKey_(dcFallback).slice(0, 16),
      label: clean_(name || dcFallback),
      isManualOverride: false
    };
  }
  return { key: "UNASSIGNED", label: "POP Lainnya", isManualOverride: false };
}

function readVlanBookingsRaw_() {
  var map = getSettingsMap_();
  var raw = map[VLAN_BOOKINGS_SETTING_KEY] || "[]";
  var parsed = parseJsonSafe_(raw, []);
  if (!Array.isArray(parsed)) return [];
  var todayIso = new Date().toISOString().slice(0, 10);
  return parsed
    .filter(function(b) { return b && typeof b === "object" && clean_(b.bookingId); })
    .map(function(b) {
      var copy = Object.assign({}, b);
      var st = clean_(copy.status) || "Booked";
      if (st === "Booked" && clean_(copy.expiresAt) && clean_(copy.expiresAt).slice(0, 10) < todayIso) {
        copy.status = "Expired";
      }
      return copy;
    });
}

function writeVlanBookingsRaw_(list, actor) {
  var arr = Array.isArray(list) ? list : [];
  var active = [];
  var history = [];
  arr.forEach(function(b) {
    if (!b || !b.vlanId) return;
    if (clean_(b.status) === "Booked") active.push(b);
    else history.push(b);
  });
  history.sort(function(a, b) {
    return new Date(b.updatedAt || b.bookedAt || 0).getTime() - new Date(a.updatedAt || a.bookedAt || 0).getTime();
  });
  var trimmed = active.concat(history.slice(0, 220));
  upsertSetting_(VLAN_BOOKINGS_SETTING_KEY, JSON.stringify(trimmed), actor || "SYSTEM");
}

function isVlanAllString_(rawSpec) {
  var s = clean_(rawSpec);
  if (!s) return false;
  if (/\b(?:vlan[\s_-]*all|allow[-\s]*pass\s+(?:vlan\s+)?all|all[\s_-]*vlans?)\b/i.test(s)) return true;
  if (/^(?:all|any)$/i.test(s.replace(/^(?:Trunk|Access|Hybrid|QinQ)\s+/i, "").trim())) return true;
  if (/\b(?:1|2)\s*-\s*409[0-4]\b/.test(s)) return true;
  return false;
}

function expandBoundedVlanSpec_(rawSpec, cap) {
  var limit = cap || VLAN_BULK_TRUNK_THRESHOLD;
  var text = clean_(rawSpec);
  if (!text) return { valid: true, vlans: [], intervals: [], approxCount: 0, isBulkPassThrough: false, isBulkVlanAll: false, maxSpan: 0 };

  if (isVlanAllString_(text)) {
    return {
      valid: true,
      vlans: [],
      intervals: [[VLAN_POOL_MIN_ID, VLAN_POOL_MAX_ID]],
      approxCount: VLAN_POOL_MAX_ID - VLAN_POOL_MIN_ID + 1,
      isBulkPassThrough: true,
      isBulkVlanAll: true,
      maxSpan: VLAN_POOL_MAX_ID - VLAN_POOL_MIN_ID + 1
    };
  }

  var tokens = text.split(/[,\s;]+/).filter(Boolean);
  var intervals = [];
  var approxCount = 0;
  var maxSpan = 0;

  for (var i = 0; i < tokens.length; i++) {
    var tk = tokens[i].trim();
    if (/^\d+$/.test(tk)) {
      var single = parseInt(tk, 10);
      if (single >= 1 && single <= VLAN_POOL_MAX_ID) {
        intervals.push([single, single]);
        approxCount += 1;
        if (maxSpan < 1) maxSpan = 1;
      }
      continue;
    }
    var rm = tk.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rm) {
      var a = parseInt(rm[1], 10);
      var b = parseInt(rm[2], 10);
      var lo = Math.max(1, Math.min(a, b));
      var hi = Math.min(VLAN_POOL_MAX_ID, Math.max(a, b));
      if (lo <= hi) {
        var span = hi - lo + 1;
        intervals.push([lo, hi]);
        approxCount += span;
        if (span > maxSpan) maxSpan = span;
      }
    }
  }

  if (approxCount > limit) {
    return {
      valid: true,
      vlans: [],
      intervals: intervals,
      approxCount: approxCount,
      isBulkPassThrough: true,
      isBulkVlanAll: approxCount >= 1000,
      maxSpan: maxSpan
    };
  }

  var set = {};
  var vlans = [];
  intervals.forEach(function(iv) {
    for (var v = iv[0]; v <= iv[1]; v++) {
      if (!set[v]) {
        set[v] = true;
        vlans.push(v);
      }
    }
  });
  vlans.sort(function(x, y) { return x - y; });
  return {
    valid: true,
    vlans: vlans,
    intervals: intervals,
    approxCount: vlans.length,
    isBulkPassThrough: false,
    isBulkVlanAll: false,
    maxSpan: maxSpan
  };
}

function intervalsContainVlan_(intervals, vlanId) {
  if (!Array.isArray(intervals) || !intervals.length) return false;
  for (var i = 0; i < intervals.length; i++) {
    if (vlanId >= intervals[i][0] && vlanId <= intervals[i][1]) return true;
  }
  return false;
}

function extractSwitchPortVlanSpecs_(portObj, portTel) {
  var collectedIntervals = [];
  var explicitMap = {};
  var explicitList = [];
  var rawSpecs = [];
  var isBulkPassThrough = false;
  var isBulkVlanAll = false;
  var approxCount = 0;
  var maxSpan = 0;
  var detectedMode = clean_(portTel && portTel.vlanMode);

  var notesStr = clean_(portObj && portObj.NOTES).replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "").trim();
  var telSummary = clean_(portTel && (portTel.allowedVlanRanges || portTel.vlanSummary));
  if (isTrue_(portTel && portTel.isBulkVlanAll) ||
      isVlanAllString_(telSummary) ||
      isVlanAllString_(notesStr) ||
      (portTel && Number(portTel.vlanCount || 0) > VLAN_BULK_TRUNK_THRESHOLD)) {
    var allParsed = expandBoundedVlanSpec_(telSummary || "2-4094", VLAN_BULK_TRUNK_THRESHOLD);
    var totalV = Math.max(allParsed.approxCount || 0, Number((portTel && portTel.vlanCount) || 0), 4093);
    return {
      vlans: [],
      intervals: allParsed.intervals.length ? allParsed.intervals : [[VLAN_POOL_MIN_ID, VLAN_POOL_MAX_ID]],
      isBulkPassThrough: true,
      isBulkVlanAll: true,
      approxCount: totalV,
      maxSpan: Math.max(allParsed.maxSpan || 0, totalV),
      mode: detectedMode || "Trunk",
      summaryText: telSummary || "VLAN ALL"
    };
  }

  var ingestSpec = function(rawSpec, weightCap) {
    var cleanStr = clean_(rawSpec).replace(/^(?:Trunk|Access|Hybrid|QinQ)\s+/i, "").replace(/^(?:VLANs?|PVID)\s*[:=]?\s*/i, "").trim();
    if (!cleanStr) return;
    rawSpecs.push(cleanStr);
    var parsed = expandBoundedVlanSpec_(cleanStr, weightCap || VLAN_BULK_TRUNK_THRESHOLD);
    if (parsed.maxSpan > maxSpan) maxSpan = parsed.maxSpan;
    if (parsed.isBulkVlanAll) {
      isBulkVlanAll = true;
      isBulkPassThrough = true;
      approxCount = Math.max(approxCount, parsed.approxCount);
      parsed.intervals.forEach(function(iv) { collectedIntervals.push(iv); });
      return;
    }
    if (parsed.isBulkPassThrough) {
      isBulkPassThrough = true;
      approxCount = Math.max(approxCount, parsed.approxCount);
      parsed.intervals.forEach(function(iv) { collectedIntervals.push(iv); });
    } else {
      parsed.vlans.forEach(function(v) {
        if (!explicitMap[v]) {
          explicitMap[v] = true;
          explicitList.push(v);
        }
      });
    }
  };

  if (portTel) {
    if (Array.isArray(portTel.allowedVlans) && portTel.allowedVlans.length) {
      ingestSpec(portTel.allowedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
    if (Array.isArray(portTel.taggedVlans) && portTel.taggedVlans.length) {
      ingestSpec(portTel.taggedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
    if (Array.isArray(portTel.untaggedVlans) && portTel.untaggedVlans.length) {
      ingestSpec(portTel.untaggedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
    // Abaikan PVID bila port sudah terbukti bulk trunk / vlan all
    if (!isBulkVlanAll && !isBulkPassThrough) {
      if (clean_(portTel.vlan)) ingestSpec(String(portTel.vlan), 40);
      if (clean_(portTel.pvid)) ingestSpec(String(portTel.pvid), 40);
    }
  }

  // Fallback / enrichment dari NOTES switch port (contoh: "PT-X · Trunk 310,418" atau "VLAN 61,87,89-100")
  if (notesStr) {
    notesStr.split(/\s*·\s*/).forEach(function(seg) {
      var m = seg.match(/^(Trunk|Access|Hybrid|QinQ)\s+(?:VLANs?\s+)?([0-9,\-\s;]+|all)$/i);
      if (m) {
        if (!detectedMode) detectedMode = m[1].toLowerCase() === "qinq" ? "QinQ" : (m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase());
        ingestSpec(m[2], VLAN_BULK_TRUNK_THRESHOLD);
        return;
      }
      var m2 = seg.match(/^(?:VLANs?|PVID)\s*[:=]?\s*([0-9,\-\s;]+|all)$/i);
      if (m2) {
        ingestSpec(m2[1], VLAN_BULK_TRUNK_THRESHOLD);
      }
    });
  }

  if (isBulkVlanAll || isBulkPassThrough || explicitList.length > VLAN_BULK_TRUNK_THRESHOLD) {
    if (!isBulkPassThrough && explicitList.length > VLAN_BULK_TRUNK_THRESHOLD) {
      isBulkPassThrough = true;
      approxCount = explicitList.length;
      collectedIntervals = collectedIntervals.concat(explicitList.map(function(v) { return [v, v]; }));
    }
    return {
      vlans: [],
      intervals: collectedIntervals.length ? collectedIntervals : [[VLAN_POOL_MIN_ID, VLAN_POOL_MAX_ID]],
      isBulkPassThrough: true,
      isBulkVlanAll: isBulkVlanAll || approxCount >= 1000,
      approxCount: Math.max(approxCount, explicitList.length),
      maxSpan: maxSpan,
      mode: detectedMode || "Trunk",
      summaryText: rawSpecs[0] || telSummary || "VLAN ALL"
    };
  }

  return {
    vlans: explicitList,
    intervals: collectedIntervals,
    isBulkPassThrough: false,
    isBulkVlanAll: false,
    approxCount: explicitList.length,
    maxSpan: maxSpan,
    mode: detectedMode || (explicitList.length > 1 ? "Trunk" : (explicitList.length === 1 ? "Access" : "")),
    summaryText: rawSpecs[0] || ""
  };
}

function cleanSwitchPortLabelForClientMatch_(rawText) {
  var s = typeof stripInfraTagText_ === "function" ? stripInfraTagText_(rawText) : clean_(rawText);
  if (!s) return "";
  var segs = s.split(/\s*·\s*/).map(function(x) { return x.trim(); }).filter(Boolean);
  var out = [];
  segs.forEach(function(seg) {
    if (/^(?:connected|notconnect|not\s*connected|not\s*present|notpresent|sfp\s*absent|down|up|disabled|err-disabled|shutdown|inactive|available|-+|none)$/i.test(seg)) return;
    if (/^(?:Trunk|Access|Hybrid|QinQ|VLANs?|PVID)\b/i.test(seg)) return;
    if (/^to[-_\s]+(?:sw|rtr|pop|dc|core|agg|dist|cyber|metro|cndc)\b/i.test(seg)) return;
    out.push(seg);
  });
  return out.join(" · ").replace(/^(?:TO|FROM|CLIENT|CUST|PTP|B2B|DIA|LL)[-_:\s]+/i, "").trim();
}

function buildCustomerLookupForVlan_() {
  var customers = readObjects_(DB.CUSTOMERS) || [];
  var sites = readObjects_(DB.SITES) || [];
  var byId = {};
  var candidates = [];
  var byExactNorm = {};
  var byToken = {};
  var stopTok = { pt: 1, cv: 1, tbk: 1, ud: 1, fa: 1, co: 1, ltd: 1, inc: 1, group: 1, indo: 1, indonesia: 1, network: 1, networks: 1, solusi: 1, sistem: 1, digital: 1, media: 1, teknologi: 1, global: 1 };

  var tokenizeNorm = function(str) {
    var cleanS = clean_(str).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!cleanS) return [];
    return cleanS.split(/\s+/).filter(function(t) { return t.length >= 3 && !stopTok[t]; });
  };

  var indexLabel = function(c, lbl) {
    var val = clean_(lbl);
    if (!val) return;
    c._labels.push(val);
    var norm = typeof normalizeCompanyKey_ === "function"
      ? normalizeCompanyKey_(val)
      : val.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (norm && norm.length >= 4) {
      c._normSet.push(norm);
      if (!byExactNorm[norm]) byExactNorm[norm] = c;
    }
    var toks = tokenizeNorm(val);
    toks.forEach(function(tk) {
      if (!byToken[tk]) byToken[tk] = [];
      if (byToken[tk].indexOf(c) === -1) byToken[tk].push(c);
    });
  };

  customers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    if (!cid) return;
    var isDel = isTrue_(c.IS_DELETED);
    var st = clean_(c.CUSTOMER_STATUS) || "Active";
    var isTerm = isDel || /^(?:terminate|terminated|inactive|churn|archived)$/i.test(st);
    var info = {
      customerId: cid,
      customerName: clean_(c.COMPANY_NAME) || clean_(c.CUSTOMER_NAME) || cid,
      altName: clean_(c.CUSTOMER_NAME),
      externalId: clean_(c.ID_PELANGGAN),
      status: isDel ? "Archived" : st,
      isTerminated: isTerm,
      _labels: [],
      _normSet: []
    };
    byId[cid] = info;
    if (!isDel) {
      candidates.push(info);
      indexLabel(info, info.customerName);
      if (info.altName && info.altName !== info.customerName) indexLabel(info, info.altName);
      if (info.externalId) indexLabel(info, info.externalId);
    }
  });

  var siteNamesByCust = {};
  sites.forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid || !byId[cid]) return;
    var st = clean_(s.SITE_STATUS) || "Active";
    if (/^(?:churn|terminate)/i.test(st)) return;
    if (!siteNamesByCust[cid]) siteNamesByCust[cid] = [];
    var custInfo = byId[cid];
    [s.SITE_NAME, s.TECH_CLIENT_NAME, s.COMPANY_NAME].forEach(function(lbl) {
      var val = clean_(lbl);
      if (val) {
        siteNamesByCust[cid].push(val);
        if (!isTrue_(custInfo.IS_DELETED) && byId[cid]._labels) indexLabel(custInfo, val);
      }
    });
  });

  return {
    byId: byId,
    candidates: candidates,
    siteNamesByCust: siteNamesByCust,
    byExactNorm: byExactNorm,
    byToken: byToken,
    tokenizeNorm: tokenizeNorm,
    matchCache: {}
  };
}

function matchLabelToCustomerForVlan_(rawLabel, custLookup) {
  var cleaned = cleanSwitchPortLabelForClientMatch_(rawLabel);
  if (!cleaned || cleaned.length < 3) return null;
  var cacheKey = cleaned.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(custLookup.matchCache, cacheKey)) {
    return custLookup.matchCache[cacheKey];
  }

  var normInput = typeof normalizeCompanyKey_ === "function"
    ? normalizeCompanyKey_(cleaned)
    : cleaned.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!normInput || normInput.length < 4) {
    custLookup.matchCache[cacheKey] = null;
    return null;
  }

  var exact = custLookup.byExactNorm[normInput];
  if (exact) {
    var exactRes = {
      customerId: exact.customerId,
      customerName: exact.customerName,
      customerStatus: exact.status,
      isTerminated: exact.isTerminated,
      matchScore: 100
    };
    custLookup.matchCache[cacheKey] = exactRes;
    return exactRes;
  }

  // Filter kandidat O(1) berdasar token kata kunci (hindari loop O(1400) penuh pada label yang jelas berbeda)
  var qTokens = custLookup.tokenizeNorm(cleaned);
  var hitCounts = {};
  var shortlisted = [];
  for (var qi = 0; qi < qTokens.length; qi++) {
    var bucket = custLookup.byToken[qTokens[qi]];
    if (!bucket || bucket.length > 180) continue;
    for (var bi = 0; bi < bucket.length; bi++) {
      var cand = bucket[bi];
      if (!hitCounts[cand.customerId]) {
        hitCounts[cand.customerId] = { cust: cand, hits: 1 };
        shortlisted.push(hitCounts[cand.customerId]);
      } else {
        hitCounts[cand.customerId].hits++;
      }
    }
  }

  // Fallback hanya jika label pendek berupa substring (tanpa token terpisah spasi) & kandidat total kecil (< 250)
  var candPool;
  if (shortlisted.length > 0) {
    shortlisted.sort(function(a, b) { return b.hits - a.hits; });
    candPool = shortlisted.slice(0, 24).map(function(x) { return x.cust; });
  } else if (custLookup.candidates.length <= 200) {
    candPool = custLookup.candidates;
  } else {
    custLookup.matchCache[cacheKey] = null;
    return null;
  }

  var best = null;
  var bestScore = 0;
  for (var ci = 0; ci < candPool.length; ci++) {
    var c = candPool[ci];
    var labels = c._labels;
    for (var i = 0; i < labels.length; i++) {
      var target = labels[i];
      var normTarget = c._normSet[i] || "";
      var score = 0;
      if (normTarget === normInput) {
        score = 100;
      } else if (typeof computeCompanyMatchScore_ === "function") {
        score = computeCompanyMatchScore_(cleaned, target);
      } else if (normTarget.length >= 6 && normInput.length >= 6 &&
        (normTarget.indexOf(normInput) !== -1 || normInput.indexOf(normTarget) !== -1)) {
        score = 80;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
      if (bestScore === 100) break;
    }
    if (bestScore === 100) break;
  }

  var outRes = (best && bestScore >= 78) ? {
    customerId: best.customerId,
    customerName: best.customerName,
    customerStatus: best.status,
    isTerminated: best.isTerminated,
    matchScore: bestScore
  } : null;
  custLookup.matchCache[cacheKey] = outRes;
  return outRes;
}

function isSwitchLldpPeer_(lldpText, switchMetaMap) {
  var t = clean_(lldpText);
  if (!t) return false;
  var low = t.toLowerCase();
  if (/(?:^|[\s_-])(?:sw|switch|core|dist|agg|bb|olt|ce\d{4}|qfx\d|dcs-|rg-s\d|n9k|n3k|c\d{4}|mx\d|ne\d|ccr\d|crs\d|arista|huawei|ruijie|juniper)(?:$|[\s_(-])/i.test(t)) {
    return true;
  }
  var swKeys = Object.keys(switchMetaMap || {});
  for (var i = 0; i < swKeys.length; i++) {
    var hn = clean_(switchMetaMap[swKeys[i]].hostname).toLowerCase();
    if (hn && hn.length >= 3 && low.indexOf(hn) !== -1) return true;
  }
  return false;
}

function isBookingActiveInDomain_(booking, domainKey) {
  if (!booking || clean_(booking.status) !== "Booked") return false;
  var dKey = clean_(domainKey).toUpperCase();
  if (!dKey || dKey === "ALL") return true;
  var bDom = clean_(booking.domainKey).toUpperCase();
  if (bDom === "ALL" || bDom === "GLOBAL") return true;
  if (bDom && bDom === dKey) return true;
  if (Array.isArray(booking.targetDomainKeys) && booking.targetDomainKeys.length) {
    for (var i = 0; i < booking.targetDomainKeys.length; i++) {
      if (clean_(booking.targetDomainKeys[i]).toUpperCase() === dKey) return true;
    }
  }
  if (!bDom && !Array.isArray(booking.targetDomainKeys)) return true; // Legacy global booking fallback
  return false;
}

function parseRequestedDomainKeys_(filters, dcDomainMap, switchMetaMap, allDomainKeys) {
  var rawArr = [];
  if (Array.isArray(filters && filters.domainKeys) && filters.domainKeys.length) {
    filters.domainKeys.forEach(function(x) {
      var k = normalizeVlanDomainKey_(x);
      if (k && k !== "ALL") rawArr.push(k);
    });
  } else if (clean_(filters && filters.domainKey) && clean_(filters.domainKey).toUpperCase() !== "ALL") {
    clean_(filters.domainKey).split(",").forEach(function(x) {
      var k = normalizeVlanDomainKey_(x);
      if (k && k !== "ALL") rawArr.push(k);
    });
  }
  if (!rawArr.length && clean_(filters && filters.switchId) && switchMetaMap[clean_(filters.switchId)]) {
    rawArr.push(switchMetaMap[clean_(filters.switchId)].domainKey);
  }
  if (!rawArr.length && clean_(filters && filters.dcId) && dcDomainMap[clean_(filters.dcId)]) {
    rawArr.push(dcDomainMap[clean_(filters.dcId)].key);
  }
  var seen = {};
  var out = [];
  rawArr.forEach(function(k) {
    if (k && !seen[k]) {
      seen[k] = true;
      out.push(k);
    }
  });
  return out;
}

function buildVlanInventoryIndex_(filters) {
  filters = filters || {};
  var settingsMap = getSettingsMap_();
  var reservedSet = getReservedVlanSet_(settingsMap);
  var domainCfg = readVlanDomainMapRaw_(settingsMap);
  var dcs = readObjects_(DB.DC) || [];
  var racks = readObjects_(DB.RACK) || [];
  var switches = readObjects_(DB.SWITCH) || [];
  var ports = readObjects_(DB.PORT) || [];
  var vlanPolicies = readObjects_(DB.VLAN) || [];
  var connections = readObjects_(DB.CONNECTIONS) || [];
  var bookings = readVlanBookingsRaw_();
  var custLookup = buildCustomerLookupForVlan_();

  var dcMap = {};
  var dcDomainMap = {};
  var domainCatalogMap = {};
  var ensureDomainMeta = function(dKey, dLabel) {
    if (!domainCatalogMap[dKey]) {
      domainCatalogMap[dKey] = {
        domainKey: dKey,
        domainLabel: dLabel || dKey,
        dcCount: 0,
        switchCount: 0,
        dcCodes: [],
        _dcSeen: {}
      };
    }
    return domainCatalogMap[dKey];
  };

  dcs.forEach(function(d) {
    var did = clean_(d.DC_ID);
    dcMap[did] = d;
    var dom = resolveVlanDomainForDc_(d, domainCfg, "");
    dcDomainMap[did] = dom;
    var dm = ensureDomainMeta(dom.key, dom.label);
    dm.dcCount++;
    if (!dm._dcSeen[did]) {
      dm._dcSeen[did] = true;
      dm.dcCodes.push(clean_(d.DC_CODE || d.DC_NAME || did));
    }
  });

  var rackMap = {};
  racks.forEach(function(r) { rackMap[clean_(r.RACK_ID)] = r; });

  var switchMap = {};
  var switchMetaMap = {};
  switches.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    if (!swId) return;
    switchMap[swId] = sw;
    var rk = rackMap[clean_(sw.RACK_ID)];
    var dc = rk ? dcMap[clean_(rk.DC_ID)] : null;
    var dom = dc ? (dcDomainMap[clean_(dc.DC_ID)] || resolveVlanDomainForDc_(dc, domainCfg, sw.HOSTNAME))
      : resolveVlanDomainForDc_(null, domainCfg, sw.HOSTNAME);
    var dm = ensureDomainMeta(dom.key, dom.label);
    dm.switchCount++;

    var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
    var lastTrap = clean_(sw.LAST_TRAP_TYPE);
    var updatedAt = clean_((tel && tel.updatedAt) || sw.LAST_TRAP_AT);
    switchMetaMap[swId] = {
      switchId: swId,
      hostname: clean_(sw.HOSTNAME) || swId,
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      dcId: dc ? clean_(dc.DC_ID) : "",
      dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
      dcName: dc ? clean_(dc.DC_NAME) : "",
      rackName: rk ? clean_(rk.RACK_NAME) : "",
      domainKey: dom.key,
      domainLabel: dom.label,
      snmpSynced: (lastTrap === "SNMP Poll" || lastTrap === "SNMP Recovery" || isTrue_(sw.SNMP_ENABLED)),
      portMetrics: (tel && tel.ports && typeof tel.ports === "object") ? tel.ports : {},
      updatedAt: updatedAt
    };
  });

  var domainsList = Object.keys(domainCatalogMap)
    .map(function(k) {
      var m = domainCatalogMap[k];
      return {
        domainKey: m.domainKey,
        domainLabel: m.domainLabel,
        dcCount: m.dcCount,
        switchCount: m.switchCount,
        dcCodes: m.dcCodes
      };
    })
    .filter(function(d) { return d.switchCount > 0 || d.dcCount > 0; })
    .sort(function(a, b) { return (b.switchCount - a.switchCount) || a.domainLabel.localeCompare(b.domainLabel); });

  var allDomainKeys = domainsList.map(function(d) { return d.domainKey; });
  var requestedDomainKeys = parseRequestedDomainKeys_(filters, dcDomainMap, switchMetaMap, allDomainKeys);
  if (isTrue_(filters.autoSelectDefaultDomain) && !requestedDomainKeys.length && domainsList.length > 1) {
    requestedDomainKeys = [domainsList[0].domainKey];
  }
  var focusVlanId = parseInt(clean_(filters.focusVlanId), 10) || 0;
  var collectAllDomainsForFocus = !!(focusVlanId && isTrue_(filters.includeAllDomainsBreakdown));
  var activeScopeSet = null;
  if (requestedDomainKeys.length > 0) {
    activeScopeSet = {};
    requestedDomainKeys.forEach(function(k) { activeScopeSet[k] = true; });
  }

  var isDomainInScope = function(dKey) {
    return collectAllDomainsForFocus || !activeScopeSet || !!activeScopeSet[dKey];
  };
  var portMap = {};
  ports.forEach(function(pr) {
    var prid = clean_(pr.PORT_ID);
    if (prid) portMap[prid] = pr;
  });

  var switchesSyncedCount = 0;
  var scopedTotalSwitches = 0;
  var latestSnmpAt = "";
  Object.keys(switchMetaMap).forEach(function(swId) {
    var sm = switchMetaMap[swId];
    if (!isDomainInScope(sm.domainKey)) return;
    scopedTotalSwitches++;
    if (sm.snmpSynced) switchesSyncedCount++;
    if (sm.updatedAt && (!latestSnmpAt || sm.updatedAt > latestSnmpAt)) {
      latestSnmpAt = sm.updatedAt;
    }
  });

  // Index explicit connections by portId (in scope)
  var connsByPort = {};
  connections.forEach(function(cn) {
    if (isTrue_(cn.IS_DELETED)) return;
    if (clean_(cn.CONNECTION_STATUS).toLowerCase() === "inactive") return;
    var swId = clean_(cn.SWITCH_ID);
    var sm = switchMetaMap[swId];
    if (sm && !isDomainInScope(sm.domainKey)) return;
    var pid = clean_(cn.PORT_ID);
    if (pid) {
      if (!connsByPort[pid]) connsByPort[pid] = [];
      connsByPort[pid].push(cn);
    }
  });

  var buckets = {};
  var ensureDomainSubBucket = function(bk, dKey, dLabel) {
    if (!bk.byDomain[dKey]) {
      bk.byDomain[dKey] = {
        domainKey: dKey,
        domainLabel: dLabel || (domainCatalogMap[dKey] && domainCatalogMap[dKey].domainLabel) || dKey,
        activeClientKeys: {},
        terminatedClientKeys: {},
        clientSummaries: [],
        _clientSeen: {},
        edgeBindings: [],
        infraBindings: [],
        switchPolicies: [],
        switchVlanNames: [],
        _nameSeen: {},
        bookings: []
      };
    }
    return bk.byDomain[dKey];
  };

  var getBucket = function(vidNum) {
    if (!buckets[vidNum]) {
      buckets[vidNum] = {
        vlanId: vidNum,
        byDomain: {},
        switchVlanNames: [],
        _nameSeen: {},
        switchPolicies: [],
        edgeBindings: [],
        _edgeSeen: {},
        infraBindings: [],
        _infraSeen: {},
        bookings: [],
        activeClientKeys: {},
        terminatedClientKeys: {},
        clientSummaries: [],
        _clientSeen: {},
        totalMacCount: 0,
        lastSeenAt: ""
      };
    }
    return buckets[vidNum];
  };

  var registerClientForBucket = function(bk, dKey, dLabel, custInfo) {
    if (!custInfo) return;
    var key = custInfo.customerId ? ("ID:" + custInfo.customerId) : ("RAW:" + custInfo.customerName.toLowerCase());
    var dbk = ensureDomainSubBucket(bk, dKey, dLabel);
    if (custInfo.isTerminated) {
      bk.terminatedClientKeys[key] = custInfo;
      dbk.terminatedClientKeys[key] = custInfo;
    } else {
      bk.activeClientKeys[key] = custInfo;
      dbk.activeClientKeys[key] = custInfo;
    }
    if (!bk._clientSeen[key]) {
      bk._clientSeen[key] = true;
      bk.clientSummaries.push(Object.assign({ domainKey: dKey, domainLabel: dbk.domainLabel }, custInfo));
    }
    if (!dbk._clientSeen[key]) {
      dbk._clientSeen[key] = true;
      dbk.clientSummaries.push(custInfo);
    }
  };

  var bulkCarriers = []; // Uplinks, ports with VLAN ALL & wide trunks indexed once without polluting pool buckets

  // 1. Ingest Switch VLAN table (MASTER_VLAN) — HANYA VLAN bernama custom non-default
  vlanPolicies.forEach(function(vp) {
    var vNum = parseInt(clean_(vp.VLAN_ID), 10);
    if (isNaN(vNum) || vNum < 1 || vNum > VLAN_POOL_MAX_ID) return;
    if (focusVlanId && vNum !== focusVlanId) return;
    if (clean_(vp.STATUS).toLowerCase() === "inactive") return;
    var swId = clean_(vp.SWITCH_ID);
    var swMeta = switchMetaMap[swId];
    if (!swMeta || !isDomainInScope(swMeta.domainKey)) return;

    var vName = clean_(vp.VLAN_NAME);
    var isDefaultAuto = typeof isDefaultAutoVlanName_ === "function"
      ? isDefaultAutoVlanName_(vNum, vName)
      : (!vName || /^(?:default|native|vlan[-_\s]*default)$/i.test(vName) || new RegExp("^VLAN[\\s_\\-]*0*" + vNum + "$", "i").test(vName));

    // Kritis: VLAN bernama standar/default ("VLAN-16", "VLAN-101", "VLAN0200", "default") dari tabel VLAN / VLAN ALL switch TIDAK boleh menandai VLAN sebagai terpakai!
    if (isDefaultAuto) return;

    var bk = getBucket(vNum);
    var dbk = ensureDomainSubBucket(bk, swMeta.domainKey, swMeta.domainLabel);
    var polObj = {
      vlanPolicyId: clean_(vp.VLAN_POLICY_ID),
      switchId: swId,
      switchHostname: swMeta.hostname,
      dcId: swMeta.dcId,
      dcCode: swMeta.dcCode,
      domainKey: swMeta.domainKey,
      domainLabel: swMeta.domainLabel,
      vlanName: vName,
      modeAllowed: clean_(vp.MODE_ALLOWED) || "All"
    };
    bk.switchPolicies.push(polObj);
    dbk.switchPolicies.push(polObj);

    if (!bk._nameSeen[vName.toLowerCase()]) {
      bk._nameSeen[vName.toLowerCase()] = true;
      bk.switchVlanNames.push(vName);
    }
    if (!dbk._nameSeen[vName.toLowerCase()]) {
      dbk._nameSeen[vName.toLowerCase()] = true;
      dbk.switchVlanNames.push(vName);
    }
  });

  // 2. Ingest Switch Ports + SNMP Telemetry + Interkoneksi
  ports.forEach(function(p) {
    var pid = clean_(p.PORT_ID);
    var swId = clean_(p.SWITCH_ID);
    var swMeta = switchMetaMap[swId];
    if (!pid || !swMeta || !isDomainInScope(swMeta.domainKey)) return;

    var dKey = swMeta.domainKey;
    var dLabel = swMeta.domainLabel;
    var pTel = swMeta.portMetrics[pid] || null;
    var portConns = connsByPort[pid] || [];
    var hasExplicitConn = portConns.length > 0;
    var isBond = typeof isBondingPortRow_ === "function"
      ? isBondingPortRow_(p)
      : /^(?:po|ag|eth-?trunk|ae|bagg|trk|lag|bond)/i.test(clean_(p.PORT_NAME));
    var lldpNeighbor = clean_(pTel && pTel.lldpNeighbor);
    var rawAlias = clean_(pTel && pTel.ifAlias);
    var rawDesc = rawAlias || cleanSwitchPortLabelForClientMatch_(p.NOTES) || clean_(p.UPLINK_TARGET);
    var infraCls = typeof classifyNetworkPortDescription_ === "function"
      ? classifyNetworkPortDescription_(rawAlias || p.NOTES || p.UPLINK_TARGET, { isFromSwitch: true })
      : null;

    var macList = (pTel && Array.isArray(pTel.macList)) ? pTel.macList : [];
    var macsByVlan = {};
    macList.forEach(function(entry) {
      if (!entry || typeof entry !== "object") return;
      var mv = parseInt(clean_(entry.vlan), 10);
      if (!isNaN(mv) && mv >= 1 && mv <= VLAN_POOL_MAX_ID) {
        macsByVlan[mv] = (macsByVlan[mv] || 0) + 1;
      }
    });

    // 2a. Explicit Interconnections pada port ini
    portConns.forEach(function(cn) {
      var cid = clean_(cn.CUSTOMER_ID);
      var custObj = custLookup.byId[cid] || {
        customerId: cid,
        customerName: cid || "Pelanggan CIS",
        status: "Active",
        isTerminated: false
      };
      var connVlans = typeof getAllVlansFromConnection_ === "function"
        ? getAllVlansFromConnection_(cn)
        : expandBoundedVlanSpec_(cn.ALLOWED_VLANS || cn.VLAN_ID, 256).vlans;
      connVlans.forEach(function(vNum) {
        if (focusVlanId && vNum !== focusVlanId) return;
        var bk = getBucket(vNum);
        var dbk = ensureDomainSubBucket(bk, dKey, dLabel);
        var eKey = pid + "::" + (cid || "CONN");
        if (!bk._edgeSeen[eKey]) {
          bk._edgeSeen[eKey] = true;
          var ebObj = {
            source: "interconnection",
            interconnectionId: clean_(cn.INTERCONNECTION_ID),
            switchId: swId,
            switchHostname: swMeta.hostname,
            dcId: swMeta.dcId,
            dcCode: swMeta.dcCode,
            domainKey: dKey,
            domainLabel: dLabel,
            portId: pid,
            portName: clean_(p.PORT_NAME),
            operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
            vlanMode: clean_(cn.VLAN_MODE) || "Access",
            portDescription: rawDesc || custObj.customerName,
            customerId: custObj.customerId,
            customerName: custObj.customerName,
            customerStatus: custObj.status,
            isTerminated: custObj.isTerminated,
            macCount: macsByVlan[vNum] || 0,
            inBps: pTel && pTel.inBps !== undefined ? pTel.inBps : null,
            outBps: pTel && pTel.outBps !== undefined ? pTel.outBps : null
          };
          bk.edgeBindings.push(ebObj);
          dbk.edgeBindings.push(ebObj);
          bk.totalMacCount += (macsByVlan[vNum] || 0);
        }
        registerClientForBucket(bk, dKey, dLabel, Object.assign({ source: "INTERKONEKSI", matchScore: 100 }, custObj));
        if (swMeta.updatedAt && (!bk.lastSeenAt || swMeta.updatedAt > bk.lastSeenAt)) {
          bk.lastSeenAt = swMeta.updatedAt;
        }
      });
    });

    // 2b. Switch SNMP Port VLAN Telemetry
    if (infraCls && infraCls.category === "CLI_ARTIFACT" && !hasExplicitConn) return;

    var pVlanMeta = extractSwitchPortVlanSpecs_(p, pTel);
    if (!pVlanMeta.vlans.length && !pVlanMeta.intervals.length) return;

    var isInfraDedicated = !!(infraCls && (infraCls.category === "MANAGEMENT_OOB" || infraCls.category === "SERVER_FARM" || infraCls.category === "IXP_PEERING" || infraCls.category === "UPSTREAM_TRANSIT" || infraCls.category === "CONTENT_CDN"));
    var matchedFromPort = (!hasExplicitConn && !isInfraDedicated && rawDesc)
      ? matchLabelToCustomerForVlan_(rawDesc, custLookup)
      : null;

    // Abaikan port Down tanpa client/deskripsi bila tidak ada interkoneksi eksplisit
    if (!hasExplicitConn && !matchedFromPort && !isInfraDedicated && clean_(p.OPERATIONAL_STATUS).toLowerCase() === "down" && !rawAlias) {
      return;
    }

    // Trunk distribusi regional atau port pembawa >=35 VLAN tanpa customer cocok (mis. Ciamis 401-478 = 78 VLAN) -> Carry Trunk!
    var isWideRegionalTrunk = !hasExplicitConn && !matchedFromPort && (pVlanMeta.approxCount >= 35 || pVlanMeta.maxSpan >= 25);
    var isBackboneCarry = !hasExplicitConn && (
      pVlanMeta.isBulkPassThrough ||
      pVlanMeta.isBulkVlanAll ||
      isWideRegionalTrunk ||
      isBond ||
      clean_(p.PORT_ROLE) === "Uplink" ||
      (infraCls && infraCls.isInfra && infraCls.category === "UPLINK_DOWNLINK_BACKBONE") ||
      isSwitchLldpPeer_(lldpNeighbor, switchMetaMap)
    );

    if (isBackboneCarry && !isInfraDedicated) {
      var carryIntervals = pVlanMeta.intervals.slice();
      if (!carryIntervals.length && pVlanMeta.vlans.length) {
        pVlanMeta.vlans.forEach(function(vv) { carryIntervals.push([vv, vv]); });
      }
      bulkCarriers.push({
        switchId: swId,
        switchHostname: swMeta.hostname,
        dcId: swMeta.dcId,
        dcCode: swMeta.dcCode,
        domainKey: dKey,
        domainLabel: dLabel,
        portId: pid,
        portName: clean_(p.PORT_NAME),
        operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
        lldpNeighbor: lldpNeighbor,
        vlanMode: pVlanMeta.mode || "Trunk",
        summaryText: pVlanMeta.summaryText || (pVlanMeta.approxCount + " VLANs"),
        approxCount: pVlanMeta.approxCount,
        isBulkVlanAll: !!pVlanMeta.isBulkVlanAll,
        vlans: [],
        intervals: carryIntervals
      });
      return;
    }

    // Edge port atau Dedicated Infra VLAN (MGMT / IXP / Transit / CDN)
    pVlanMeta.vlans.forEach(function(vNum) {
      if (focusVlanId && vNum !== focusVlanId) return;
      var bk = getBucket(vNum);
      var dbk = ensureDomainSubBucket(bk, dKey, dLabel);
      if (isInfraDedicated) {
        var iKey = pid + "::INFRA";
        if (!bk._infraSeen[iKey]) {
          bk._infraSeen[iKey] = true;
          var ibObj = {
            category: infraCls ? infraCls.category : "INFRA",
            switchId: swId,
            switchHostname: swMeta.hostname,
            dcId: swMeta.dcId,
            dcCode: swMeta.dcCode,
            domainKey: dKey,
            domainLabel: dLabel,
            portId: pid,
            portName: clean_(p.PORT_NAME),
            operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
            vlanMode: pVlanMeta.mode,
            portDescription: rawDesc || clean_(p.UPLINK_TARGET) || clean_(p.NOTES),
            macCount: macsByVlan[vNum] || 0
          };
          bk.infraBindings.push(ibObj);
          dbk.infraBindings.push(ibObj);
          bk.totalMacCount += (macsByVlan[vNum] || 0);
        }
        return;
      }

      var alreadyConnOnPort = bk.edgeBindings.some(function(eb) { return eb.portId === pid && eb.source === "interconnection"; });
      if (alreadyConnOnPort) return;

      var matched = matchedFromPort;
      if (!matched && dbk.switchVlanNames.length) {
        if (!dbk._policyMatchComputed) {
          dbk._policyMatchComputed = true;
          dbk._policyMatchVal = null;
          for (var vi = 0; vi < dbk.switchVlanNames.length; vi++) {
            var vCust = matchLabelToCustomerForVlan_(dbk.switchVlanNames[vi], custLookup);
            if (vCust) {
              dbk._policyMatchVal = vCust;
              break;
            }
          }
        }
        matched = dbk._policyMatchVal;
      }

      var rawPortCustKey = matched
        ? ("ID:" + matched.customerId)
        : (rawDesc ? ("SWLBL:" + rawDesc.toLowerCase()) : ("PORT:" + swId + "/" + pid));
      var eKey2 = pid + "::" + rawPortCustKey;
      if (!bk._edgeSeen[eKey2]) {
        bk._edgeSeen[eKey2] = true;
        var eb2 = {
          source: "switch_snmp",
          switchId: swId,
          switchHostname: swMeta.hostname,
          dcId: swMeta.dcId,
          dcCode: swMeta.dcCode,
          domainKey: dKey,
          domainLabel: dLabel,
          portId: pid,
          portName: clean_(p.PORT_NAME),
          operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
          vlanMode: pVlanMeta.mode,
          portDescription: rawDesc || dbk.switchVlanNames[0] || ("Port " + clean_(p.PORT_NAME)),
          customerId: matched ? matched.customerId : "",
          customerName: matched ? matched.customerName : "",
          customerStatus: matched ? matched.status : "",
          isTerminated: matched ? matched.isTerminated : false,
          matchScore: matched ? matched.matchScore : 0,
          macCount: macsByVlan[vNum] || 0,
          inBps: pTel && pTel.inBps !== undefined ? pTel.inBps : null,
          outBps: pTel && pTel.outBps !== undefined ? pTel.outBps : null
        };
        bk.edgeBindings.push(eb2);
        dbk.edgeBindings.push(eb2);
        bk.totalMacCount += (macsByVlan[vNum] || 0);
      }

      if (matched) {
        registerClientForBucket(bk, dKey, dLabel, Object.assign({ source: "Switch SNMP Auto-Match", matchScore: matched.matchScore }, matched));
      } else if (rawDesc || dbk.switchVlanNames.length) {
        var lbl = rawDesc || dbk.switchVlanNames[0];
        var rawNorm = typeof normalizeCompanyKey_ === "function" ? normalizeCompanyKey_(lbl) : lbl.toLowerCase().replace(/[^a-z0-9]/g, "");
        var rawObj = {
          customerId: "",
          customerName: lbl,
          status: "Unmatched Switch",
          isTerminated: false,
          source: "Switch SNMP"
        };
        bk.activeClientKeys["LBL:" + (rawNorm || lbl.toLowerCase())] = rawObj;
        dbk.activeClientKeys["LBL:" + (rawNorm || lbl.toLowerCase())] = rawObj;
      } else {
        var portObj = {
          customerId: "",
          customerName: swMeta.hostname + " / " + clean_(p.PORT_NAME),
          status: "Port Active",
          isTerminated: false,
          source: "Switch SNMP"
        };
        bk.activeClientKeys["PORT:" + swId + "/" + pid] = portObj;
        dbk.activeClientKeys["PORT:" + swId + "/" + pid] = portObj;
      }
      if (swMeta.updatedAt && (!bk.lastSeenAt || swMeta.updatedAt > bk.lastSeenAt)) {
        bk.lastSeenAt = swMeta.updatedAt;
      }
    });
  });

  // 3. Pasangkan nama VLAN switch ke customer bila belum punya edge port (IDLE atau INFRA)
  Object.keys(buckets).forEach(function(k) {
    var bk = buckets[k];
    Object.keys(bk.byDomain).forEach(function(dKey) {
      var dbk = bk.byDomain[dKey];
      if (dbk.edgeBindings.length === 0 && dbk.infraBindings.length === 0 && dbk.switchVlanNames.length > 0) {
        for (var i = 0; i < dbk.switchVlanNames.length; i++) {
          var vnm = dbk.switchVlanNames[i];
          var infraV = typeof classifyNetworkPortDescription_ === "function"
            ? classifyNetworkPortDescription_(vnm, { isFromSwitch: true })
            : null;
          if (infraV && infraV.category !== "CLI_ARTIFACT") {
            var ibP = {
              category: infraV.category,
              switchId: dbk.switchPolicies[0] ? dbk.switchPolicies[0].switchId : "",
              switchHostname: dbk.switchPolicies[0] ? dbk.switchPolicies[0].switchHostname : "",
              dcId: dbk.switchPolicies[0] ? dbk.switchPolicies[0].dcId : "",
              dcCode: dbk.switchPolicies[0] ? dbk.switchPolicies[0].dcCode : "",
              domainKey: dKey,
              domainLabel: dbk.domainLabel,
              portId: "",
              portName: "VLAN Policy Switch",
              operStatus: "Configured",
              vlanMode: dbk.switchPolicies[0] ? dbk.switchPolicies[0].modeAllowed : "",
              portDescription: vnm,
              macCount: 0
            };
            bk.infraBindings.push(ibP);
            dbk.infraBindings.push(ibP);
            break;
          }
          var mc = matchLabelToCustomerForVlan_(vnm, custLookup);
          if (mc) {
            registerClientForBucket(bk, dKey, dbk.domainLabel, Object.assign({ source: "Switch VLAN Name", matchScore: mc.matchScore }, mc));
            break;
          }
        }
      }
    });
  });

  // 4. Ingest Bookings (hanya yang cocok scope domain!)
  var activeBookingsByVlan = {};
  var evaluateKeysForBookings = (requestedDomainKeys.length && !collectAllDomainsForFocus) ? requestedDomainKeys : ["ALL"];
  bookings.forEach(function(b) {
    var vid = parseInt(b.vlanId, 10);
    if (isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) return;
    if (focusVlanId && vid !== focusVlanId) return;
    if (clean_(b.status) !== "Booked") return;

    var appliesToScope = evaluateKeysForBookings.some(function(dk) { return isBookingActiveInDomain_(b, dk); });
    if (!appliesToScope) return;

    var bTargetDoms = Array.isArray(b.targetDomainKeys) && b.targetDomainKeys.length
      ? b.targetDomainKeys
      : [clean_(b.domainKey) || "GLOBAL"];
    var bk = getBucket(vid);
    var inRequestedScope = !requestedDomainKeys.length || requestedDomainKeys.some(function(dk) { return isBookingActiveInDomain_(b, dk); });
    if (inRequestedScope) {
      if (!activeBookingsByVlan[vid]) activeBookingsByVlan[vid] = [];
      activeBookingsByVlan[vid].push(b);
      bk.bookings.push(b);
    }

    bTargetDoms.forEach(function(bdKey) {
      if (!collectAllDomainsForFocus && activeScopeSet && bdKey !== "GLOBAL" && bdKey !== "ALL" && !activeScopeSet[bdKey]) return;
      var dbk = ensureDomainSubBucket(bk, bdKey, clean_(b.domainLabel) || (domainCatalogMap[bdKey] && domainCatalogMap[bdKey].domainLabel) || bdKey);
      dbk.bookings.push(b);
    });
  });

  var activeDomainLabel = requestedDomainKeys.length === 0
    ? "Semua Daerah (Lintas POP)"
    : requestedDomainKeys.map(function(dk) {
      return (domainCatalogMap[dk] && domainCatalogMap[dk].domainLabel) || dk;
    }).join(" + ");

  // Helper klasifikasi kategori fungsional VLAN (Management / OOB, Server Farm, Infra/Peering, Backbone)
  // untuk membedakan VLAN bersama yang sah dari konflik pelanggan nyata.
  var classifyVlanUsageForDomain = function(dbk) {
    var result = {
      primaryCategory: "",
      primaryLabel: "",
      reason: "",
      tags: []
    };
    var tagSeen = {};
    var addTag = function(catKey, label, reason) {
      if (!catKey || tagSeen[catKey]) return;
      tagSeen[catKey] = true;
      result.tags.push(catKey);
      if (!result.primaryCategory) {
        result.primaryCategory = catKey;
        result.primaryLabel = label;
        result.reason = reason || "";
      }
    };

    // 1. Prioritaskan nama VLAN switch eksplisit (paling kuat untuk membedakan VLAN-MGMT / SERVER-FARM)
    if (typeof classifyNetworkPortDescription_ === "function") {
      for (var vi = 0; vi < dbk.switchVlanNames.length; vi++) {
        var vn = clean_(dbk.switchVlanNames[vi]);
        if (!vn) continue;
        var clsV = classifyNetworkPortDescription_(vn, { isFromSwitch: true });
        if (clsV && clsV.category !== "CLI_ARTIFACT") {
          addTag(clsV.category, clsV.label, "Terdeteksi dari nama VLAN switch '" + vn + "'");
        }
      }
    }

    // 2. Periksa binding infrastruktur yang sudah diklasifikasikan
    var infraCounts = {};
    dbk.infraBindings.forEach(function(ib) {
      var cat = clean_(ib.category).toUpperCase();
      if (!cat || cat === "CLI_ARTIFACT") return;
      infraCounts[cat] = (infraCounts[cat] || 0) + 1;
    });
    ["MANAGEMENT_OOB", "SERVER_FARM", "IXP_PEERING", "UPSTREAM_TRANSIT", "CONTENT_CDN", "UPLINK_DOWNLINK_BACKBONE"].forEach(function(cat) {
      if (infraCounts[cat]) {
        var meta = (typeof INFRA_PORT_CATEGORIES !== "undefined" && INFRA_PORT_CATEGORIES[cat]) || null;
        addTag(cat, meta ? meta.label : cat, infraCounts[cat] + " port terklasifikasi sebagai " + (meta ? meta.label : cat));
      }
    });

    // 3. Periksa deskripsi port mentah yang belum tertaut pelanggan ERP (mis. "SRV-01", "PROXMOX-02", "SW-MGMT", "OLT-MGMT")
    if (typeof classifyNetworkPortDescription_ === "function") {
      var edgeCatHits = {};
      var edgeUnlinkedCount = 0;
      dbk.edgeBindings.forEach(function(eb) {
        if (eb.customerId) return;
        edgeUnlinkedCount++;
        var desc = clean_(eb.portDescription);
        if (!desc) return;
        var clsE = classifyNetworkPortDescription_(desc, { isFromSwitch: true });
        if (clsE && clsE.category !== "CLI_ARTIFACT") {
          edgeCatHits[clsE.category] = (edgeCatHits[clsE.category] || 0) + 1;
        }
      });
      ["MANAGEMENT_OOB", "SERVER_FARM", "IXP_PEERING", "UPSTREAM_TRANSIT", "CONTENT_CDN", "UPLINK_DOWNLINK_BACKBONE"].forEach(function(cat) {
        if (edgeCatHits[cat]) {
          var meta = (typeof INFRA_PORT_CATEGORIES !== "undefined" && INFRA_PORT_CATEGORIES[cat]) || null;
          addTag(cat, meta ? meta.label : cat, edgeCatHits[cat] + "/" + Math.max(edgeUnlinkedCount, 1) + " port terdeteksi " + (meta ? meta.label : cat));
        }
      });
    }

    // 4. Cek nama VLAN pada booking aktif bila ada
    if (!result.primaryCategory && typeof classifyNetworkPortDescription_ === "function") {
      for (var bi = 0; bi < dbk.bookings.length; bi++) {
        var bv = clean_(dbk.bookings[bi] && dbk.bookings[bi].vlanName);
        if (!bv) continue;
        var clsB = classifyNetworkPortDescription_(bv, { isFromSwitch: true });
        if (clsB && clsB.category !== "CLI_ARTIFACT") {
          addTag(clsB.category, clsB.label, "Terdeteksi dari booking VLAN '" + bv + "'");
        }
      }
    }

    return result;
  };

  // Helper evaluasi status di dalam 1 domain sub-bucket
  var evaluateSingleDomainBucket = function(dbk) {
    var aKeys = Object.keys(dbk.activeClientKeys);
    var linkedErpKeys = aKeys.filter(function(k) { return k.indexOf("ID:") === 0; });
    var tKeys = Object.keys(dbk.terminatedClientKeys);
    var aBooked = dbk.bookings.filter(function(b) { return clean_(b.status) === "Booked"; });
    var usageCls = classifyVlanUsageForDomain(dbk);

    var buildRes = function(st, reason, conflictType, usageCat, usageLbl, autoReason) {
      return {
        status: st,
        reason: reason || "",
        conflictType: conflictType || "",
        usageCategory: usageCat || usageCls.primaryCategory || "",
        usageCategoryLabel: usageLbl || usageCls.primaryLabel || "",
        autoCategoryReason: autoReason || usageCls.reason || "",
        detectedTags: usageCls.tags
      };
    };

    // Booking ganda / tabrakan booking tetap menjadi konflik nyata
    if (aBooked.length > 1) {
      return buildRes("CONFLICT", "Lebih dari 1 booking aktif untuk VLAN yang sama di " + dbk.domainLabel + ".", "BOOKING_CONFLICT", "BOOKING_CONFLICT", "Konflik Booking", "");
    }
    if (aBooked.length === 1 && (aKeys.length >= 1 || dbk.infraBindings.length >= 1)) {
      var b0 = aBooked[0];
      var bKey = b0.customerId ? ("ID:" + b0.customerId) : "";
      var sameEnt = (bKey && dbk.activeClientKeys[bKey]) ||
        (dbk.clientSummaries.length === 1 && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(b0.customerName, dbk.clientSummaries[0].customerName) >= 78);
      if (sameEnt) return buildRes("CLIENT_USED", "", "", "CLIENT", "Client / Komersial", "");
      return buildRes("CONFLICT", "Booking untuk " + (b0.customerName || "-") + " bertabrakan dengan pemakai di " + dbk.domainLabel + ".", "BOOKING_CONFLICT", "BOOKING_CONFLICT", "Konflik Booking", "");
    }

    // Konflik NYATA: >= 2 pelanggan komersial ERP berbeda memakai VLAN yang sama di 1 daerah
    if (linkedErpKeys.length > 1) {
      return buildRes("CONFLICT", "Dipakai bersamaan oleh " + linkedErpKeys.length + " pelanggan ERP berbeda di " + dbk.domainLabel + ".", "MULTI_CLIENT", "MULTI_CLIENT", "Konflik >1 Client", "");
    }

    // VLAN Management / OOB (bersama banyak switch/OLT/AP adalah NORMAL, bukan konflik!)
    if (linkedErpKeys.length === 0 && usageCls.tags.indexOf("MANAGEMENT_OOB") !== -1) {
      return buildRes("MGMT", "", "", "MGMT", "Management / OOB", usageCls.reason || "VLAN Management / OOB bersama.");
    }

    // VLAN Server Farm / Virtualisasi / Storage / Internal DC (bersama banyak host/server adalah NORMAL, bukan konflik!)
    if (linkedErpKeys.length === 0 && usageCls.tags.indexOf("SERVER_FARM") !== -1) {
      return buildRes("SERVER_FARM", "", "", "SERVER_FARM", "Server Farm / Internal", usageCls.reason || "VLAN Server Farm / Internal DC bersama.");
    }

    // VLAN Infra / Peering / Transit / CDN / Backbone (tanpa 2 pelanggan ERP berbeda -> NORMAL!)
    if (linkedErpKeys.length === 0 && usageCls.primaryCategory && usageCls.primaryCategory !== "CLI_ARTIFACT") {
      var infraLbl = usageCls.primaryLabel || "Infra / Peering";
      return buildRes("INFRA", "", "", usageCls.primaryCategory, infraLbl, usageCls.reason);
    }

    // Jika > 1 label port mentah (belum tertaut pelanggan ERP) tanpa kategori Mgmt/Server Farm/Infra -> tandai sebagai Duplikat Belum Taut
    if (aKeys.length > 1) {
      if (linkedErpKeys.length === 1) {
        // 1 pelanggan ERP + label mentah di port switch lain (bisa Mgmt/Server Farm atau port cabang belum tertaut)
        if (usageCls.tags.indexOf("MANAGEMENT_OOB") !== -1) {
          return buildRes("MGMT", "", "", "MGMT", "Management / OOB", usageCls.reason);
        }
        if (usageCls.tags.indexOf("SERVER_FARM") !== -1) {
          return buildRes("SERVER_FARM", "", "", "SERVER_FARM", "Server Farm / Internal", usageCls.reason);
        }
      }
      return buildRes("CONFLICT", "Dipakai oleh " + aKeys.length + " entitas/label port berbeda di " + dbk.domainLabel + " (perlu cek apakah Management, Server Farm, atau pelanggan).", "MULTI_PORT_UNMATCHED", "MULTI_PORT_UNMATCHED", "Duplikat Port Belum Taut", "");
    }

    if (tKeys.length > 0 && aKeys.length === 0) return buildRes("ZOMBIE", "", "", "ZOMBIE", "Zombie (Non-Aktif)", "");
    if (dbk.clientSummaries.length > 0) return buildRes("CLIENT_USED", "", "", "CLIENT", "Client / Komersial", "");
    if (dbk.infraBindings.length > 0 && dbk.edgeBindings.length === 0) {
      var firstInfCat = clean_(dbk.infraBindings[0].category).toUpperCase();
      if (firstInfCat === "MANAGEMENT_OOB") return buildRes("MGMT", "", "", "MGMT", "Management / OOB", usageCls.reason);
      if (firstInfCat === "SERVER_FARM") return buildRes("SERVER_FARM", "", "", "SERVER_FARM", "Server Farm / Internal", usageCls.reason);
      return buildRes("INFRA", "", "", firstInfCat || "INFRA", usageCls.primaryLabel || "Infra / Peering", usageCls.reason);
    }
    if (dbk.edgeBindings.length > 0) return buildRes("UNMATCHED_SWITCH", "", "", "UNMATCHED_SWITCH", "Switch Belum Taut", "");
    if (aBooked.length > 0) return buildRes("BOOKED", "", "", "BOOKED", "Booked", "");
    if (dbk.switchPolicies.length > 0) return buildRes("IDLE_SWITCH", "", "", "IDLE_SWITCH", "Idle Switch", "");
    return buildRes("AVAILABLE", "", "", "", "", "");
  };

  // 5. Evaluasi status pool 1..4094 berdasarkan Scope Region/Domain
  var kpis = {
    totalPool: (VLAN_POOL_MAX_ID - VLAN_POOL_MIN_ID + 1),
    availableCount: 0,
    clientUsedCount: 0,
    bookedCount: 0,
    infraCount: 0,
    mgmtCount: 0,
    serverFarmCount: 0,
    unmatchedSwitchCount: 0,
    idleSwitchCount: 0,
    conflictCount: 0,
    realConflictCount: 0,
    unmatchedConflictCount: 0,
    zombieCount: 0,
    reservedCount: 0,
    switchesSyncedCount: switchesSyncedCount,
    totalSwitchesCount: scopedTotalSwitches,
    lastSnmpSyncAt: latestSnmpAt
  };

  var categoryCounts = {
    ALL: 0,
    MGMT: 0,
    SERVER_FARM: 0,
    INFRA: 0,
    CLIENT: 0,
    MULTI_CLIENT: 0,
    MULTI_PORT_UNMATCHED: 0
  };

  var compactNonAvailable = {};
  var evaluatedByVlan = {};

  for (var vid = (focusVlanId || 1); vid <= (focusVlanId || VLAN_POOL_MAX_ID); vid++) {
    var isPoolVlan = vid >= VLAN_POOL_MIN_ID;
    var bk = buckets[vid] || null;
    var stKey = "AVAILABLE";
    var conflictReason = "";
    var conflictType = "";
    var usageCategory = "";
    var usageCategoryLabel = "";
    var autoCategoryReason = "";
    var detectedTags = [];
    var domainBreakdown = [];

    if (reservedSet[vid]) {
      stKey = "RESERVED";
      usageCategory = "RESERVED";
      usageCategoryLabel = "Reserved Sistem";
    } else if (bk) {
      var domKeysPresent = Object.keys(bk.byDomain);
      var conflictedDomains = [];
      var nonAvailDomainResults = [];

      domKeysPresent.forEach(function(dk) {
        var dbk = bk.byDomain[dk];
        var ev = evaluateSingleDomainBucket(dbk);
        var sumLabel = (dbk.clientSummaries[0] && dbk.clientSummaries[0].customerName) ||
          (dbk.bookings[0] && dbk.bookings[0].customerName) ||
          (dbk.edgeBindings[0] && dbk.edgeBindings[0].portDescription) ||
          (dbk.infraBindings[0] && dbk.infraBindings[0].portDescription) ||
          (dbk.switchVlanNames[0] || "");
        domainBreakdown.push({
          domainKey: dk,
          domainLabel: dbk.domainLabel,
          status: ev.status,
          usageCategory: ev.usageCategory || "",
          label: sumLabel
        });
        // Jika collectAllDomainsForFocus aktif, domain di luar filter masuk domainBreakdown saja (tidak memblokir status area fokus)
        if (activeScopeSet && !activeScopeSet[dk]) return;
        if (ev.status === "CONFLICT") {
          conflictedDomains.push(ev);
        } else if (ev.status !== "AVAILABLE") {
          nonAvailDomainResults.push({ dk: dk, st: ev.status, ev: ev, label: sumLabel });
        }
      });

      // Cek booking lintas domain ("GLOBAL") jika ada di bucket
      var globalBooked = bk.bookings.filter(function(b) {
        return clean_(b.status) === "Booked" && (clean_(b.domainKey) === "GLOBAL" || !clean_(b.domainKey));
      });

      if (conflictedDomains.length > 0) {
        // Prioritaskan MULTI_CLIENT / BOOKING_CONFLICT di atas MULTI_PORT_UNMATCHED
        conflictedDomains.sort(function(a, b) {
          var ra = (a.conflictType === "MULTI_CLIENT" || a.conflictType === "BOOKING_CONFLICT") ? 0 : 1;
          var rb = (b.conflictType === "MULTI_CLIENT" || b.conflictType === "BOOKING_CONFLICT") ? 0 : 1;
          return ra - rb;
        });
        var topConf = conflictedDomains[0];
        stKey = "CONFLICT";
        conflictReason = topConf.reason;
        conflictType = topConf.conflictType;
        usageCategory = topConf.usageCategory;
        usageCategoryLabel = topConf.usageCategoryLabel;
        autoCategoryReason = topConf.autoCategoryReason;
        detectedTags = topConf.detectedTags || [];
      } else {
        // Prioritas status gabungan tanpa pernah menandai pemakaian valid di daerah berbeda sebagai Konflik!
        var priorityOrder = ["ZOMBIE", "CLIENT_USED", "UNMATCHED_SWITCH", "MGMT", "SERVER_FARM", "INFRA", "BOOKED", "IDLE_SWITCH"];
        for (var pi = 0; pi < priorityOrder.length; pi++) {
          var foundR = nonAvailDomainResults.find(function(r) { return r.st === priorityOrder[pi]; });
          if (foundR) {
            stKey = priorityOrder[pi];
            usageCategory = foundR.ev.usageCategory || stKey;
            usageCategoryLabel = foundR.ev.usageCategoryLabel || (VLAN_STATUS_META[stKey] ? VLAN_STATUS_META[stKey].label : stKey);
            autoCategoryReason = foundR.ev.autoCategoryReason || "";
            detectedTags = foundR.ev.detectedTags || [];
            break;
          }
        }
        if (stKey === "AVAILABLE" && globalBooked.length > 0) {
          stKey = "BOOKED";
          usageCategory = "BOOKED";
          usageCategoryLabel = "Booked";
        }
      }
    }

    if (isPoolVlan) {
      if (stKey === "AVAILABLE") kpis.availableCount++;
      else if (stKey === "CLIENT_USED") kpis.clientUsedCount++;
      else if (stKey === "BOOKED") kpis.bookedCount++;
      else if (stKey === "MGMT") kpis.mgmtCount++;
      else if (stKey === "SERVER_FARM") kpis.serverFarmCount++;
      else if (stKey === "INFRA") kpis.infraCount++;
      else if (stKey === "UNMATCHED_SWITCH") kpis.unmatchedSwitchCount++;
      else if (stKey === "IDLE_SWITCH") kpis.idleSwitchCount++;
      else if (stKey === "CONFLICT") {
        kpis.conflictCount++;
        if (conflictType === "MULTI_PORT_UNMATCHED") kpis.unmatchedConflictCount++;
        else kpis.realConflictCount++;
      }
      else if (stKey === "ZOMBIE") kpis.zombieCount++;
      else if (stKey === "RESERVED") kpis.reservedCount++;
    }

    if (stKey !== "AVAILABLE") {
      if (vid !== 1) {
        categoryCounts.ALL++;
        if (stKey === "MGMT") categoryCounts.MGMT++;
        else if (stKey === "SERVER_FARM") categoryCounts.SERVER_FARM++;
        else if (stKey === "INFRA") categoryCounts.INFRA++;
        else if (stKey === "CLIENT_USED") categoryCounts.CLIENT++;
        else if (stKey === "CONFLICT") {
          if (conflictType === "MULTI_PORT_UNMATCHED") categoryCounts.MULTI_PORT_UNMATCHED++;
          else categoryCounts.MULTI_CLIENT++;
        }
      }
      var stMeta = VLAN_STATUS_META[stKey];
      var activeB0 = (bk && bk.bookings && bk.bookings[0]) || null;
      var primaryLbl = "";
      if (bk && bk.clientSummaries.length > 1 && requestedDomainKeys.length !== 1) {
        primaryLbl = bk.clientSummaries.length + " Daerah: " + bk.clientSummaries[0].customerName;
      } else if (bk && bk.clientSummaries.length) {
        primaryLbl = bk.clientSummaries[0].customerName;
      } else if (activeB0) {
        primaryLbl = activeB0.customerName;
      } else if (bk && bk.switchVlanNames.length) {
        primaryLbl = bk.switchVlanNames[0];
      } else if (bk && bk.edgeBindings.length) {
        primaryLbl = bk.edgeBindings[0].portDescription;
      } else if (bk && bk.infraBindings.length) {
        primaryLbl = bk.infraBindings[0].portDescription;
      } else if (stKey === "RESERVED") {
        primaryLbl = "Reserved Sistem";
      }

      compactNonAvailable[vid] = {
        s: stMeta.code,
        k: stKey,
        l: primaryLbl.slice(0, 48)
      };

      var carryCount = 0;
      var carryPreview = [];
      for (var ci = 0; ci < bulkCarriers.length; ci++) {
        var cr = bulkCarriers[ci];
        if (intervalsContainVlan_(cr.intervals, vid)) {
          carryCount++;
          if (carryPreview.length < 4) {
            carryPreview.push(cr.switchHostname + ":" + cr.portName);
          }
        }
      }

      var primarySwitchHost = "";
      if (bk && bk.edgeBindings.length) primarySwitchHost = bk.edgeBindings[0].switchHostname;
      else if (bk && bk.infraBindings.length) primarySwitchHost = bk.infraBindings[0].switchHostname;
      else if (bk && bk.switchPolicies.length) primarySwitchHost = bk.switchPolicies[0].switchHostname;
      else if (activeB0 && switchMetaMap[activeB0.targetSwitchId]) primarySwitchHost = switchMetaMap[activeB0.targetSwitchId].hostname;

      evaluatedByVlan[vid] = {
        vlanId: vid,
        status: stKey,
        statusLabel: stMeta.label,
        badgeClass: stMeta.badge,
        usageCategory: usageCategory || stKey,
        usageCategoryLabel: usageCategoryLabel || stMeta.label,
        autoCategoryReason: autoCategoryReason || "",
        conflictType: conflictType || "",
        detectedTags: detectedTags || [],
        primaryLabel: primaryLbl || ("VLAN " + vid),
        primarySwitchHostname: primarySwitchHost,
        domainBreakdown: domainBreakdown,
        isMultiDomain: domainBreakdown.filter(function(x) { return x.status !== "AVAILABLE"; }).length > 1,
        switchVlanNames: bk ? bk.switchVlanNames : [],
        clients: bk ? bk.clientSummaries : [],
        edgeBindings: bk ? bk.edgeBindings : [],
        infraBindings: bk ? bk.infraBindings : [],
        switchPolicies: bk ? bk.switchPolicies : [],
        bookings: bk ? bk.bookings : [],
        carryUplinkCount: carryCount,
        carryUplinkPreview: carryPreview,
        totalMacCount: bk ? bk.totalMacCount : 0,
        lastSeenAt: bk ? bk.lastSeenAt : "",
        conflictReason: conflictReason
      };
    }
  }

  // Filter items untuk Direktori VLAN
  var fDc = clean_(filters.dcId);
  var fSw = clean_(filters.switchId);
  var fSt = clean_(filters.status).toUpperCase();
  var fCat = clean_(filters.category).toUpperCase();
  var fSearch = clean_(filters.search).toLowerCase();

  var items = Object.keys(evaluatedByVlan)
    .map(function(k) { return evaluatedByVlan[k]; })
    .filter(function(item) {
      if (item.vlanId === 1 && !fSt && !fCat && !fSearch) return false;
      if (fSt && item.status !== fSt) return false;
      if (fCat) {
        if (fCat === "MGMT") {
          if (item.status !== "MGMT" && item.usageCategory !== "MGMT" && (item.detectedTags || []).indexOf("MANAGEMENT_OOB") === -1) return false;
        } else if (fCat === "SERVER_FARM") {
          if (item.status !== "SERVER_FARM" && item.usageCategory !== "SERVER_FARM" && (item.detectedTags || []).indexOf("SERVER_FARM") === -1) return false;
        } else if (fCat === "INFRA") {
          if (item.status !== "INFRA") return false;
        } else if (fCat === "CLIENT") {
          if (item.status !== "CLIENT_USED") return false;
        } else if (fCat === "MULTI_CLIENT") {
          if (item.status !== "CONFLICT" || item.conflictType === "MULTI_PORT_UNMATCHED") return false;
        } else if (fCat === "MULTI_PORT_UNMATCHED") {
          if (item.status !== "CONFLICT" || item.conflictType !== "MULTI_PORT_UNMATCHED") return false;
        } else if (item.usageCategory !== fCat) {
          return false;
        }
      }
      if (fDc) {
        var matchDc = item.edgeBindings.some(function(b) { return b.dcId === fDc; }) ||
          item.infraBindings.some(function(b) { return b.dcId === fDc; }) ||
          item.switchPolicies.some(function(p) { return p.dcId === fDc; }) ||
          item.bookings.some(function(b) { return clean_(b.targetDcId) === fDc; });
        if (!matchDc) return false;
      }
      if (fSw) {
        var matchSw = item.edgeBindings.some(function(b) { return b.switchId === fSw; }) ||
          item.infraBindings.some(function(b) { return b.switchId === fSw; }) ||
          item.switchPolicies.some(function(p) { return p.switchId === fSw; }) ||
          item.bookings.some(function(b) { return clean_(b.targetSwitchId) === fSw; });
        if (!matchSw) return false;
      }
      if (fSearch) {
        var hay = [
          String(item.vlanId),
          "vlan " + item.vlanId,
          item.primaryLabel,
          item.statusLabel,
          item.domainBreakdown.map(function(x) { return x.domainLabel + " " + x.label; }).join(" "),
          item.switchVlanNames.join(" "),
          item.clients.map(function(c) { return [c.customerId, c.customerName, c.externalId].join(" "); }).join(" "),
          item.edgeBindings.map(function(b) { return [b.switchHostname, b.dcCode, b.portName, b.portDescription, b.customerName].join(" "); }).join(" "),
          item.infraBindings.map(function(b) { return [b.switchHostname, b.portName, b.portDescription].join(" "); }).join(" "),
          item.bookings.map(function(b) { return [b.bookingId, b.customerName, b.vlanName, b.ticketNo].join(" "); }).join(" ")
        ].join(" ").toLowerCase();
        if (hay.indexOf(fSearch) === -1) return false;
      }
      return true;
    })
    .sort(function(a, b) {
      if (a.status === "CONFLICT" && b.status !== "CONFLICT") return -1;
      if (b.status === "CONFLICT" && a.status !== "CONFLICT") return 1;
      if (a.status === "CONFLICT" && b.status === "CONFLICT") {
        var ra = a.conflictType === "MULTI_PORT_UNMATCHED" ? 1 : 0;
        var rb = b.conflictType === "MULTI_PORT_UNMATCHED" ? 1 : 0;
        if (ra !== rb) return ra - rb;
      }
      return a.vlanId - b.vlanId;
    });

  var scopedDcs = dcs.filter(function(d) {
    var dom = dcDomainMap[clean_(d.DC_ID)];
    return !dom || isDomainInScope(dom.key);
  });
  var scopedSwitches = switches.filter(function(sw) {
    var m = switchMetaMap[clean_(sw.SWITCH_ID)];
    return !m || isDomainInScope(m.domainKey);
  });

  var dcMappings = dcs.map(function(d) {
    var did = clean_(d.DC_ID);
    var dom = dcDomainMap[did] || resolveVlanDomainForDc_(d, domainCfg, "");
    return {
      dcId: did,
      dcCode: clean_(d.DC_CODE || d.DC_NAME),
      dcName: clean_(d.DC_NAME),
      location: clean_(d.LOCATION),
      domainKey: dom.key,
      domainLabel: dom.label,
      isManualOverride: !!dom.isManualOverride
    };
  });

  return {
    activeDomainKey: requestedDomainKeys.length === 0 ? "ALL" : requestedDomainKeys.join(","),
    activeDomainKeys: requestedDomainKeys,
    activeDomainLabel: activeDomainLabel,
    domains: domainsList,
    dcMappings: dcMappings,
    kpis: kpis,
    categoryCounts: categoryCounts,
    compactNonAvailable: compactNonAvailable,
    evaluatedByVlan: evaluatedByVlan,
    items: items,
    bookings: bookings.filter(function(b) {
      if (!requestedDomainKeys.length) return true;
      return requestedDomainKeys.some(function(dk) { return isBookingActiveInDomain_(b, dk) || clean_(b.domainKey) === dk; });
    }),
    bulkCarriers: bulkCarriers,
    portMap: portMap,
    switchMetaMap: switchMetaMap,
    filterOptions: {
      dataCenters: scopedDcs.map(function(d) {
        var dom = dcDomainMap[clean_(d.DC_ID)] || {};
        return {
          dcId: clean_(d.DC_ID),
          dcCode: clean_(d.DC_CODE || d.DC_NAME),
          dcName: clean_(d.DC_NAME),
          domainKey: dom.key || "",
          domainLabel: dom.label || ""
        };
      }),
      switches: scopedSwitches.map(function(sw) {
        var m = switchMetaMap[clean_(sw.SWITCH_ID)] || {};
        return {
          switchId: clean_(sw.SWITCH_ID),
          hostname: clean_(sw.HOSTNAME),
          dcId: m.dcId || "",
          dcCode: m.dcCode || "",
          domainKey: m.domainKey || "",
          domainLabel: m.domainLabel || "",
          snmpEnabled: isTrue_(sw.SNMP_ENABLED)
        };
      })
    }
  };
}

function reconcileVlanBookingsFromSnmp_(sw, polledVlans, polledPorts, actor) {
  var rawBkSetting = clean_(getSettingsMap_()[VLAN_BOOKINGS_SETTING_KEY]);
  if (!rawBkSetting || rawBkSetting.indexOf('"Booked"') === -1) return { activatedCount: 0 };
  var bookings = readVlanBookingsRaw_();
  var activeBooked = bookings.filter(function(b) { return clean_(b.status) === "Booked"; });
  if (!activeBooked.length) return { activatedCount: 0 };

  var settingsMap = getSettingsMap_();
  var domainCfg = readVlanDomainMapRaw_(settingsMap);
  var rk = clean_(sw && sw.RACK_ID) ? findById_(DB.RACK, "RACK_ID", clean_(sw.RACK_ID)) : null;
  var dc = (rk && clean_(rk.DC_ID)) ? findById_(DB.DC, "DC_ID", clean_(rk.DC_ID)) : null;
  var swDomain = resolveVlanDomainForDc_(dc, domainCfg, clean_(sw && sw.HOSTNAME));

  var bookedByVid = {};
  activeBooked.forEach(function(b) {
    if (!isBookingActiveInDomain_(b, swDomain.key)) return;
    var vid = parseInt(b.vlanId, 10);
    if (!isNaN(vid)) {
      if (!bookedByVid[vid]) bookedByVid[vid] = [];
      bookedByVid[vid].push(b);
    }
  });

  var swId = clean_(sw && sw.SWITCH_ID);
  var swHost = clean_(sw && sw.HOSTNAME) || swId;
  var detectedVids = {};

  (Array.isArray(polledVlans) ? polledVlans : []).forEach(function(vItem) {
    var vid = parseInt(clean_(vItem && (vItem.vlanId || vItem.id)), 10);
    if (isNaN(vid) || !bookedByVid[vid]) return;
    var vName = clean_(vItem && (vItem.vlanName || vItem.name));
    var isDef = typeof isDefaultAutoVlanName_ === "function" ? isDefaultAutoVlanName_(vid, vName) : (!vName);
    var bookedTargetsThisSw = bookedByVid[vid].some(function(b) { return clean_(b.targetSwitchId) === swId; });
    if (!isDef || bookedTargetsThisSw) {
      detectedVids[vid] = detectedVids[vid] || { portName: "", vlanName: vName };
    }
  });

  (Array.isArray(polledPorts) ? polledPorts : []).forEach(function(pItem) {
    if (!pItem || typeof pItem !== "object") return;
    var pName = clean_(pItem.portName || pItem.ifName || pItem.ifDescr);
    var isBond = typeof isBondingPortName_ === "function" && isBondingPortName_(pName);
    var lldp = clean_(pItem.lldpNeighbor);
    if (isBond || lldp) return;
    var pMeta = extractSwitchPortVlanSpecs_(
      { NOTES: clean_(pItem.ifAlias) },
      pItem
    );
    if (pMeta.isBulkPassThrough || pMeta.isBulkVlanAll || pMeta.approxCount >= 35) return;
    pMeta.vlans.forEach(function(vid) {
      if (!bookedByVid[vid]) return;
      detectedVids[vid] = { portName: pName, vlanName: clean_(pItem.ifAlias) || clean_(pItem.vlanSummary) };
    });
  });

  var nowIso = new Date().toISOString();
  var activated = [];
  bookings.forEach(function(b) {
    if (clean_(b.status) !== "Booked") return;
    if (!isBookingActiveInDomain_(b, swDomain.key)) return;
    var vid = parseInt(b.vlanId, 10);
    var hit = detectedVids[vid];
    if (!hit) return;
    b.status = "Activated";
    b.activatedAt = nowIso;
    b.activatedSwitchId = swId;
    b.activatedSwitchName = swHost;
    b.activatedPortName = hit.portName || "";
    b.updatedAt = nowIso;
    activated.push(b);
  });

  if (activated.length > 0) {
    writeVlanBookingsRaw_(bookings, actor || "SNMP_AUTO_POLLER");
    activated.forEach(function(ab) {
      var msg = "VLAN " + ab.vlanId + " [" + swDomain.label + "] (Booking " + ab.bookingId + " untuk " + (ab.customerName || ab.vlanName || "-") + ") otomatis berstatus Activated di switch " + swHost + (ab.activatedPortName ? (" port " + ab.activatedPortName) : "") + ".";
      logAction_(actor || "SNMP_AUTO_POLLER", "SYNC", "VLAN_BOOKING", ab.bookingId, msg);
      if (typeof createNotification_ === "function") {
        try {
          createNotification_("admin", "VLAN_BOOKING_ACTIVATED", "VLAN Booking Aktif di Switch", msg, "VLAN_BOOKING", ab.bookingId);
        } catch (_nErr) {}
      }
    });
  }

  return { activatedCount: activated.length, activated: activated };
}

function apiGetVlanDatabaseOverview(sessionToken, filters) {
  requireAuth_(sessionToken, "interconnection:view");
  var idx = buildVlanInventoryIndex_(filters || {});
  return {
    activeDomainKey: idx.activeDomainKey,
    activeDomainKeys: idx.activeDomainKeys,
    activeDomainLabel: idx.activeDomainLabel,
    domains: idx.domains,
    dcMappings: idx.dcMappings,
    kpis: idx.kpis,
    categoryCounts: idx.categoryCounts || {},
    compactNonAvailable: idx.compactNonAvailable,
    items: idx.items,
    bookings: idx.bookings,
    filterOptions: idx.filterOptions
  };
}

function apiGetVlanDetail(sessionToken, vlanId, opts) {
  requireAuth_(sessionToken, "interconnection:view");
  opts = opts || {};
  var vid = parseInt(clean_(vlanId), 10);
  if (isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) {
    throw new Error("VLAN ID harus berupa angka valid 1–4094.");
  }
  var idxScoped = buildVlanInventoryIndex_(Object.assign({}, opts, {
    focusVlanId: vid,
    includeAllDomainsBreakdown: true
  }));
  var existingScoped = idxScoped.evaluatedByVlan[vid];
  var scopeSet = idxScoped.activeDomainKeys.length ? idxScoped.activeDomainKeys : null;
  var inScopeDom = function(dKey) { return !scopeSet || scopeSet.indexOf(dKey) !== -1; };

  // Ambil daftar MAC aktif pada VLAN ini memakai portMap O(1)
  var liveMacs = [];
  Object.keys(idxScoped.switchMetaMap).forEach(function(swId) {
    var swMeta = idxScoped.switchMetaMap[swId];
    if (!inScopeDom(swMeta.domainKey)) return;
    var pMetrics = swMeta.portMetrics || {};
    Object.keys(pMetrics).forEach(function(pid) {
      var pm = pMetrics[pid];
      var mList = Array.isArray(pm && pm.macList) ? pm.macList : [];
      if (!mList.length) return;
      var portObj = idxScoped.portMap[pid];
      mList.forEach(function(entry) {
        if (!entry || typeof entry !== "object") return;
        if (parseInt(clean_(entry.vlan), 10) === vid) {
          liveMacs.push({
            switchHostname: swMeta.hostname,
            domainLabel: swMeta.domainLabel,
            portName: portObj ? clean_(portObj.PORT_NAME) : pid,
            mac: clean_(entry.mac)
          });
        }
      });
    });
  });

  // Jalur uplink/backbone trunk atau VLAN ALL yang membawa VLAN ini dalam domain aktif
  var carriers = [];
  idxScoped.bulkCarriers.forEach(function(cr) {
    if (!inScopeDom(cr.domainKey)) return;
    if (intervalsContainVlan_(cr.intervals, vid)) {
      carriers.push({
        switchId: cr.switchId,
        switchHostname: cr.switchHostname,
        dcCode: cr.dcCode,
        domainLabel: cr.domainLabel,
        portId: cr.portId,
        portName: cr.portName,
        operStatus: cr.operStatus,
        lldpNeighbor: cr.lldpNeighbor,
        vlanMode: cr.vlanMode,
        isBulkVlanAll: !!cr.isBulkVlanAll
      });
    }
  });

  var rawBreakdown = existingScoped && Array.isArray(existingScoped.domainBreakdown)
    ? existingScoped.domainBreakdown
    : [];

  if (!existingScoped) {
    return {
      vlanId: vid,
      domainKey: idxScoped.activeDomainKey,
      domainLabel: idxScoped.activeDomainLabel,
      status: "AVAILABLE",
      statusLabel: VLAN_STATUS_META.AVAILABLE.label,
      badgeClass: VLAN_STATUS_META.AVAILABLE.badge,
      isGloballyFree: true,
      isFreeInDomain: true,
      primaryLabel: "Bebas di " + idxScoped.activeDomainLabel,
      perDomainSummary: rawBreakdown,
      switchVlanNames: [],
      clients: [],
      edgeBindings: [],
      infraBindings: [],
      switchPolicies: [],
      bookings: [],
      carryUplinkCount: carriers.length,
      carryUplinks: carriers,
      liveMacs: liveMacs,
      conflictReason: ""
    };
  }

  // Saring bindings/clients agar sesuai domain yang diminta (karena collectAllDomainsForFocus mengumpulkan breakdown semua domain)
  var scopedClients = scopeSet ? existingScoped.clients.filter(function(c) { return !c.domainKey || scopeSet.indexOf(c.domainKey) !== -1; }) : existingScoped.clients;
  var scopedEdges = scopeSet ? existingScoped.edgeBindings.filter(function(e) { return !e.domainKey || scopeSet.indexOf(e.domainKey) !== -1; }) : existingScoped.edgeBindings;
  var scopedInfras = scopeSet ? existingScoped.infraBindings.filter(function(i) { return !i.domainKey || scopeSet.indexOf(i.domainKey) !== -1; }) : existingScoped.infraBindings;
  var scopedPols = scopeSet ? existingScoped.switchPolicies.filter(function(p) { return !p.domainKey || scopeSet.indexOf(p.domainKey) !== -1; }) : existingScoped.switchPolicies;

  return Object.assign({}, existingScoped, {
    domainKey: idxScoped.activeDomainKey,
    domainLabel: idxScoped.activeDomainLabel,
    isGloballyFree: false,
    isFreeInDomain: false,
    clients: scopedClients,
    edgeBindings: scopedEdges,
    infraBindings: scopedInfras,
    switchPolicies: scopedPols,
    perDomainSummary: rawBreakdown,
    carryUplinkCount: carriers.length,
    carryUplinks: carriers,
    liveMacs: liveMacs
  });
}

function apiFindAvailableVlans(sessionToken, opts) {
  requireAuth_(sessionToken, "interconnection:view");
  opts = opts || {};
  var rStart = Math.max(VLAN_POOL_MIN_ID, parseInt(opts.rangeStart, 10) || VLAN_POOL_MIN_ID);
  var rEnd = Math.min(VLAN_POOL_MAX_ID, parseInt(opts.rangeEnd, 10) || VLAN_POOL_MAX_ID);
  if (rStart > rEnd) throw new Error("Range VLAN awal harus <= akhir.");
  var count = Math.max(1, Math.min(30, parseInt(opts.count, 10) || 1));
  var contiguous = isTrue_(opts.contiguous);
  var includeIdleSwitch = isTrue_(opts.includeIdleSwitch);

  var idx = buildVlanInventoryIndex_(opts);
  var isVlanFree = function(v) {
    var ev = idx.evaluatedByVlan[v];
    if (!ev) return true;
    if (includeIdleSwitch && ev.status === "IDLE_SWITCH") return true;
    return false;
  };

  var candidates = [];
  var blocks = [];

  if (contiguous && count > 1) {
    var streak = [];
    for (var v = rStart; v <= rEnd; v++) {
      if (isVlanFree(v)) {
        streak.push(v);
        if (streak.length === count) {
          blocks.push({
            start: streak[0],
            end: streak[streak.length - 1],
            spec: streak[0] + "-" + streak[streak.length - 1],
            vlans: streak.slice()
          });
          streak.shift();
          if (blocks.length >= 12) break;
        }
      } else {
        streak = [];
      }
    }
    candidates = blocks.length ? blocks[0].vlans : [];
  } else {
    for (var vv = rStart; vv <= rEnd; vv++) {
      if (isVlanFree(vv)) {
        candidates.push(vv);
        if (candidates.length >= Math.max(count * 3, 24) || candidates.length >= 60) break;
      }
    }
  }

  return {
    success: true,
    domainKey: idx.activeDomainKey,
    domainLabel: idx.activeDomainLabel,
    rangeStart: rStart,
    rangeEnd: rEnd,
    requestedCount: count,
    contiguous: contiguous,
    candidates: candidates.slice(0, Math.max(count, 20)),
    blocks: blocks,
    globalAvailableCount: idx.kpis.availableCount,
    availableCountInDomain: idx.kpis.availableCount
  };
}

function apiSaveVlanBooking(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload || {};

  return withLock_(function() {
    var bookingId = clean_(payload.bookingId);
    var customerId = clean_(payload.customerId);
    var customerName = clean_(payload.customerName);
    if (customerId && !customerName) {
      var cu = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (cu) customerName = clean_(cu.COMPANY_NAME) || clean_(cu.CUSTOMER_NAME);
    }
    if (!customerName && !clean_(payload.vlanName)) {
      throw new Error("Nama Client atau Nama VLAN rencana wajib diisi.");
    }

    var settingsMap = getSettingsMap_();
    var domainCfg = readVlanDomainMapRaw_(settingsMap);
    var targetDcId = clean_(payload.targetDcId);
    var targetSwitchId = clean_(payload.targetSwitchId);
    var targetPortId = clean_(payload.targetPortId);
    var swObj = targetSwitchId ? findById_(DB.SWITCH, "SWITCH_ID", targetSwitchId) : null;
    if (swObj && !targetDcId) {
      var rkObj = findById_(DB.RACK, "RACK_ID", swObj.RACK_ID);
      if (rkObj) targetDcId = clean_(rkObj.DC_ID);
    }
    var dcObj = targetDcId ? findById_(DB.DC, "DC_ID", targetDcId) : null;

    var rawDomKeys = [];
    if (Array.isArray(payload.domainKeys) && payload.domainKeys.length) {
      rawDomKeys = payload.domainKeys.map(normalizeVlanDomainKey_).filter(function(x) { return x && x !== "ALL"; });
    } else if (clean_(payload.domainKey) && clean_(payload.domainKey).toUpperCase() !== "ALL") {
      rawDomKeys = clean_(payload.domainKey).split(",").map(normalizeVlanDomainKey_).filter(function(x) { return x && x !== "ALL"; });
    } else if (dcObj || swObj) {
      rawDomKeys = [resolveVlanDomainForDc_(dcObj, domainCfg, swObj && swObj.HOSTNAME).key];
    }

    var resolvedDomKey = rawDomKeys.length === 0
      ? "GLOBAL"
      : (rawDomKeys.length === 1 ? rawDomKeys[0] : rawDomKeys.join(","));

    var bookings = readVlanBookingsRaw_();
    var idx = buildVlanInventoryIndex_({ domainKeys: rawDomKeys });
    var resolvedDomLabel = clean_(payload.domainLabel) || (rawDomKeys.length ? idx.activeDomainLabel : "Semua Daerah (Global)");
    var nowIso = new Date().toISOString();

    if (bookingId) {
      var existing = bookings.find(function(b) { return clean_(b.bookingId) === bookingId; });
      if (!existing) throw new Error("Data Booking VLAN tidak ditemukan.");
      existing.vlanName = clean_(payload.vlanName) || existing.vlanName;
      existing.customerId = customerId;
      existing.customerName = customerName || existing.customerName;
      existing.targetDcId = targetDcId;
      existing.targetSwitchId = targetSwitchId;
      existing.targetPortId = targetPortId;
      existing.domainKey = resolvedDomKey;
      existing.domainLabel = resolvedDomLabel;
      existing.targetDomainKeys = rawDomKeys;
      existing.vlanMode = clean_(payload.vlanMode) || existing.vlanMode || "Access";
      existing.ticketNo = clean_(payload.ticketNo);
      existing.expiresAt = clean_(payload.expiresAt);
      existing.notes = clean_(payload.notes);
      existing.updatedAt = nowIso;
      writeVlanBookingsRaw_(bookings, auth.actor);
      logAction_(auth.actor, "UPDATE", "VLAN_BOOKING", bookingId, "Memperbarui booking VLAN " + existing.vlanId + " [" + resolvedDomLabel + "] (" + existing.customerName + ").");
      return { success: true, bookingId: bookingId, message: "Booking VLAN " + existing.vlanId + " berhasil diperbarui." };
    }

    var rawSpec = clean_(payload.vlanSpec || payload.vlanId);
    var parsed = parseVlanSpec_(rawSpec);
    if (!parsed.valid || !parsed.vlans.length) {
      throw new Error(parsed.errors[0] || "VLAN ID (2–4094) wajib diisi.");
    }
    if (parsed.vlans.length > 20) {
      throw new Error("Maksimal 20 VLAN per aksi booking.");
    }

    // Validasi ketat keunikan di dalam Region / L2 Domain yang dipilih!
    for (var i = 0; i < parsed.vlans.length; i++) {
      var vid = parsed.vlans[i];
      if (vid < VLAN_POOL_MIN_ID || vid > VLAN_POOL_MAX_ID) {
        throw new Error("VLAN " + vid + " harus berada dalam rentang 2–4094.");
      }
      var ev = idx.evaluatedByVlan[vid];
      if (ev && !(isTrue_(payload.allowIdleOverride) && ev.status === "IDLE_SWITCH")) {
        throw new Error("VLAN " + vid + " tidak tersedia di " + resolvedDomLabel + " (" + ev.statusLabel + ": " + (ev.primaryLabel || "-") + ").");
      }
    }

    var existingIdList = bookings.map(function(b) { return { VLAN_BOOKING_ID: b.bookingId }; });
    var createdIds = [];
    parsed.vlans.forEach(function(vid) {
      var newId = generateSequentialId_("VLB", existingIdList, "VLAN_BOOKING_ID", 4);
      existingIdList.push({ VLAN_BOOKING_ID: newId });
      var rec = {
        bookingId: newId,
        vlanId: vid,
        vlanName: clean_(payload.vlanName) || ((customerName || "VLAN") + " " + vid),
        customerId: customerId,
        customerName: customerName || clean_(payload.vlanName),
        targetDcId: targetDcId,
        targetSwitchId: targetSwitchId,
        targetPortId: targetPortId,
        domainKey: resolvedDomKey,
        domainLabel: resolvedDomLabel,
        targetDomainKeys: rawDomKeys,
        vlanMode: clean_(payload.vlanMode) || "Access",
        ticketNo: clean_(payload.ticketNo),
        expiresAt: clean_(payload.expiresAt),
        notes: clean_(payload.notes),
        status: "Booked",
        bookedAt: nowIso,
        bookedBy: auth.actor,
        activatedAt: "",
        activatedSwitchId: "",
        activatedSwitchName: "",
        activatedPortName: "",
        releasedAt: "",
        releasedBy: "",
        updatedAt: nowIso
      };
      bookings.unshift(rec);
      createdIds.push(newId);
    });

    writeVlanBookingsRaw_(bookings, auth.actor);
    logAction_(auth.actor, "CREATE", "VLAN_BOOKING", createdIds.join(","), "Booking " + parsed.vlans.length + " VLAN (" + parsed.vlans.join(",") + ") di [" + resolvedDomLabel + "] untuk " + (customerName || "-") + ".");
    return {
      success: true,
      bookingIds: createdIds,
      vlanIds: parsed.vlans,
      domainKey: resolvedDomKey,
      domainLabel: resolvedDomLabel,
      message: parsed.vlans.length + " VLAN (" + parsed.vlans.join(", ") + ") berhasil dibooking di " + resolvedDomLabel + "."
    };
  });
}

function apiSaveVlanDomainMapping(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload || {};
  var entries = Array.isArray(payload.mappings) ? payload.mappings : (payload.dcId ? [payload] : []);
  if (!entries.length) throw new Error("Minimal satu mapping Data Center wajib dikirim.");

  return withLock_(function() {
    var settingsMap = getSettingsMap_();
    var curCfg = readVlanDomainMapRaw_(settingsMap);
    entries.forEach(function(item) {
      var dcId = clean_(item && item.dcId);
      if (!dcId) return;
      var dk = normalizeVlanDomainKey_(item.domainKey);
      var dl = clean_(item.domainLabel);
      if (!dk || dk === "AUTO") {
        delete curCfg.dcOverrides[dcId];
      } else {
        curCfg.dcOverrides[dcId] = {
          domainKey: dk,
          domainLabel: dl || dk
        };
      }
    });
    upsertSetting_(VLAN_DOMAIN_MAP_SETTING_KEY, JSON.stringify(curCfg), auth.actor);
    logAction_(auth.actor, "UPDATE", "VLAN_DOMAIN", "MAPPING", "Memperbarui mapping Region / L2 Domain untuk " + entries.length + " Data Center.");
    return {
      success: true,
      message: "Mapping Region / L2 Domain Data Center berhasil disimpan."
    };
  });
}

function apiReleaseVlanBooking(sessionToken, bookingId, mode) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  var bid = clean_(bookingId);
  var act = clean_(mode).toLowerCase() || "release";
  if (!bid) throw new Error("Booking ID wajib diisi.");

  return withLock_(function() {
    var bookings = readVlanBookingsRaw_();
    var idxPos = -1;
    for (var i = 0; i < bookings.length; i++) {
      if (clean_(bookings[i].bookingId) === bid) {
        idxPos = i;
        break;
      }
    }
    if (idxPos === -1) throw new Error("Booking VLAN tidak ditemukan.");
    var item = bookings[idxPos];

    if (act === "delete") {
      bookings.splice(idxPos, 1);
      writeVlanBookingsRaw_(bookings, auth.actor);
      logAction_(auth.actor, "DELETE", "VLAN_BOOKING", bid, "Menghapus permanen booking VLAN " + item.vlanId + ".");
      return { success: true, message: "Booking VLAN " + item.vlanId + " dihapus permanen." };
    }

    item.status = "Released";
    item.releasedAt = new Date().toISOString();
    item.releasedBy = auth.actor;
    item.updatedAt = item.releasedAt;
    writeVlanBookingsRaw_(bookings, auth.actor);
    logAction_(auth.actor, "RELEASE", "VLAN_BOOKING", bid, "Melepaskan booking VLAN " + item.vlanId + " kembali ke pool Available.");
    return { success: true, message: "Booking VLAN " + item.vlanId + " berhasil dilepaskan (Available)." };
  });
}

function apiLinkVlanUsageToCustomer(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload || {};
  var swId = clean_(payload.switchId);
  var portId = clean_(payload.portId);
  var vid = parseInt(clean_(payload.vlanId), 10);
  if (!swId || !portId || isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) {
    throw new Error("Switch, Port, dan VLAN ID valid wajib diisi.");
  }
  var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
  var port = findById_(DB.PORT, "PORT_ID", portId);
  if (!sw || !port) throw new Error("Switch atau Port tidak ditemukan.");
  var rk = findById_(DB.RACK, "RACK_ID", sw.RACK_ID);
  var dcId = rk ? clean_(rk.DC_ID) : "";
  var dc = dcId ? findById_(DB.DC, "DC_ID", dcId) : null;
  var domInfo = resolveVlanDomainForDc_(dc, readVlanDomainMapRaw_(), sw.HOSTNAME);

  if (isTrue_(payload.markAsInfra)) {
    return withLock_(function() {
      port.PORT_ROLE = "Uplink";
      var curNotes = clean_(port.NOTES);
      if (curNotes.indexOf("[INFRA:") === -1) {
        port.NOTES = (curNotes ? curNotes + " · " : "") + "[INFRA: UPLINK_DOWNLINK_BACKBONE]";
      }
      writeObject_(DB.PORT, port._row, port);
      invalidateSheetCache_(DB.PORT);
      logAction_(auth.actor, "UPDATE", "MASTER_PORT", portId, "Menandai port " + port.PORT_NAME + " pada VLAN " + vid + " sebagai Infrastruktur/Uplink.");
      return { success: true, message: "Port " + port.PORT_NAME + " ditandai sebagai Infrastruktur / Backbone." };
    });
  }

  var custId = clean_(payload.customerId);
  if (!custId) throw new Error("Pelanggan CIS wajib dipilih.");
  var vMode = clean_(payload.vlanMode) || "Access";
  var connRes = apiAddInterconnection(sessionToken, {
    customerId: custId,
    dataCenterId: dcId,
    rackId: clean_(sw.RACK_ID),
    switchId: swId,
    portId: portId,
    vlanMode: vMode,
    vlanId: (vMode === "Access" || vMode === "Hybrid" || vMode === "QinQ") ? String(vid) : "",
    allowedVlans: (vMode === "Trunk" || vMode === "Hybrid") ? String(vid) : "",
    connectionStatus: "Active",
    notes: clean_(payload.notes) || "Ditautkan dari Database VLAN"
  });

  var bookings = readVlanBookingsRaw_();
  var touchedBooking = false;
  var nowIso = new Date().toISOString();
  bookings.forEach(function(b) {
    if (clean_(b.status) === "Booked" && parseInt(b.vlanId, 10) === vid && isBookingActiveInDomain_(b, domInfo.key)) {
      b.status = "Activated";
      b.activatedAt = nowIso;
      b.activatedSwitchId = swId;
      b.activatedSwitchName = clean_(sw.HOSTNAME);
      b.activatedPortName = clean_(port.PORT_NAME);
      b.updatedAt = nowIso;
      touchedBooking = true;
    }
  });
  if (touchedBooking) writeVlanBookingsRaw_(bookings, auth.actor);

  return {
    success: true,
    interconnectionId: connRes && connRes.interconnectionId,
    message: "VLAN " + vid + " berhasil ditautkan ke pelanggan CIS."
  };
}

function getBookingConflictForVlanList_(vlanIds, customer, targetDcId, targetSwitchId, maps) {
  if (!Array.isArray(vlanIds) || !vlanIds.length) return [];
  var bookings = readVlanBookingsRaw_();
  var active = bookings.filter(function(b) { return clean_(b.status) === "Booked"; });
  if (!active.length) return [];

  var settingsMap = getSettingsMap_();
  var domainCfg = readVlanDomainMapRaw_(settingsMap);
  var swObj = (maps && maps.switchMap && targetSwitchId) ? maps.switchMap[clean_(targetSwitchId)]
    : (targetSwitchId ? findById_(DB.SWITCH, "SWITCH_ID", clean_(targetSwitchId)) : null);
  var dcObj = (maps && maps.dcMap && targetDcId) ? maps.dcMap[clean_(targetDcId)]
    : (targetDcId ? findById_(DB.DC, "DC_ID", clean_(targetDcId)) : null);
  var targetDomainKey = (dcObj || swObj)
    ? resolveVlanDomainForDc_(dcObj, domainCfg, swObj && swObj.HOSTNAME).key
    : "";

  var custId = clean_(customer && customer.CUSTOMER_ID);
  var custNm = clean_(customer && (customer.COMPANY_NAME || customer.CUSTOMER_NAME));
  var conflicts = [];

  active.forEach(function(b) {
    if (targetDomainKey && !isBookingActiveInDomain_(b, targetDomainKey)) return;
    var vid = parseInt(b.vlanId, 10);
    if (vlanIds.indexOf(vid) === -1) return;
    var bCid = clean_(b.customerId);
    var bNm = clean_(b.customerName);
    var sameCust = (bCid && custId && bCid === custId) ||
      (!bCid && bNm && custNm && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(bNm, custNm) >= 78);
    if (!sameCust && (bCid || bNm)) {
      conflicts.push({ vlanId: vid, bookingId: b.bookingId, customerName: bNm || bCid });
    }
  });
  return conflicts;
}

function activateVlanBookingsForConnection_(conn, customer, maps, actor) {
  var vlanIds = typeof getAllVlansFromConnection_ === "function" ? getAllVlansFromConnection_(conn) : [];
  if (!vlanIds.length) return;
  var bookings = readVlanBookingsRaw_();
  var changed = false;
  var nowIso = new Date().toISOString();
  var swObj = maps && maps.switchMap ? maps.switchMap[clean_(conn.SWITCH_ID)] : null;
  var dcObj = maps && maps.dcMap ? maps.dcMap[clean_(conn.DATA_CENTER_ID)] : null;
  var domKey = (dcObj || swObj)
    ? resolveVlanDomainForDc_(dcObj, readVlanDomainMapRaw_(), swObj && swObj.HOSTNAME).key
    : "";
  var portObj = maps && maps.portMap ? maps.portMap[clean_(conn.PORT_ID)] : null;
  var custId = clean_(customer && customer.CUSTOMER_ID);
  var custNm = clean_(customer && (customer.COMPANY_NAME || customer.CUSTOMER_NAME));

  bookings.forEach(function(b) {
    if (clean_(b.status) !== "Booked") return;
    if (domKey && !isBookingActiveInDomain_(b, domKey)) return;
    var vid = parseInt(b.vlanId, 10);
    if (vlanIds.indexOf(vid) === -1) return;
    var bCid = clean_(b.customerId);
    var bNm = clean_(b.customerName);
    var sameOrGeneric = !bCid || (custId && bCid === custId) ||
      (bNm && custNm && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(bNm, custNm) >= 78);
    if (!sameOrGeneric) return;
    b.status = "Activated";
    b.activatedAt = nowIso;
    b.activatedSwitchId = clean_(conn.SWITCH_ID);
    b.activatedSwitchName = swObj ? clean_(swObj.HOSTNAME) : "";
    b.activatedPortName = portObj ? clean_(portObj.PORT_NAME) : "";
    b.updatedAt = nowIso;
    changed = true;
  });
  if (changed) writeVlanBookingsRaw_(bookings, actor || "SYSTEM");
}

function apiSyncVlansFromAllSwitches(sessionToken) {
  requireAuth_(sessionToken, "interconnection:manage");
  var switches = readObjects_(DB.SWITCH) || [];
  var rawBk = clean_(getSettingsMap_()[VLAN_BOOKINGS_SETTING_KEY]);
  if (!rawBk || rawBk.indexOf('"Booked"') === -1) {
    return {
      success: true,
      mode: "local_reconcile",
      polledSwitches: 0,
      activatedBookings: 0,
      message: "Sinkronisasi VLAN selesai (0 booking aktif perlu diaktivasi)."
    };
  }
  var portsBySw = {};
  (readObjects_(DB.PORT) || []).forEach(function(p) {
    var k = clean_(p.SWITCH_ID);
    if (!portsBySw[k]) portsBySw[k] = [];
    portsBySw[k].push(p);
  });
  var vlansBySw = {};
  (readObjects_(DB.VLAN) || []).forEach(function(v) {
    var k = clean_(v.SWITCH_ID);
    if (!vlansBySw[k]) vlansBySw[k] = [];
    vlansBySw[k].push(v);
  });
  var reconciled = 0;
  switches.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    var r = reconcileVlanBookingsFromSnmp_(sw, vlansBySw[swId] || [], portsBySw[swId] || [], "MANUAL_VLAN_SYNC");
    reconciled += (r && r.activatedCount) || 0;
  });
  return {
    success: true,
    mode: "local_reconcile",
    polledSwitches: 0,
    activatedBookings: reconciled,
    message: "Sinkronisasi VLAN selesai (" + reconciled + " booking teraktivasi)."
  };
}

function apiGetExternalVlanOverview_(sessionToken, filters) {
  requireAuth_(sessionToken, "interconnection:view");
  var idx = buildVlanInventoryIndex_(filters || {});
  return {
    activeDomainKey: idx.activeDomainKey,
    activeDomainLabel: idx.activeDomainLabel,
    domains: idx.domains,
    summary: idx.kpis,
    totalItems: idx.items.length,
    items: idx.items.slice(0, 500),
    bookings: idx.bookings
  };
}

function apiCheckExternalVlanAvailability_(sessionToken, opts) {
  requireAuth_(sessionToken, "interconnection:view");
  opts = opts || {};
  if (clean_(opts.checkVlan)) {
    var detail = apiGetVlanDetail(sessionToken, opts.checkVlan, opts);
    return {
      checkVlan: detail.vlanId,
      domainKey: detail.domainKey,
      domainLabel: detail.domainLabel,
      available: !!detail.isFreeInDomain,
      status: detail.status,
      statusLabel: detail.statusLabel,
      primaryLabel: detail.primaryLabel,
      perDomainSummary: detail.perDomainSummary,
      clients: detail.clients,
      edgeBindings: detail.edgeBindings,
      bookings: detail.bookings
    };
  }
  return apiFindAvailableVlans(sessionToken, opts);
}

function apiExportVlanDatabaseCsv(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  var idx = buildVlanInventoryIndex_(filters || {});
  var csvEsc = function(v) {
    var s = String(v === undefined || v === null ? "" : v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  };
  var headers = [
    "VLAN_ID", "STATUS", "REGION_SCOPE", "CLIENT_OR_LABEL", "SWITCH_VLAN_NAMES",
    "SWITCH_PORTS", "CARRY_UPLINKS", "MAC_COUNT", "BOOKINGS", "CONFLICT_REASON", "LAST_SEEN_AT"
  ];
  var lines = [headers.join(",")];
  idx.items.forEach(function(it) {
    var clientStr = (it.clients || []).map(function(c) {
      return c.customerName + (c.customerId ? (" (" + c.customerId + ")") : "");
    }).join(" | ") || it.primaryLabel || "";
    var portStr = (it.edgeBindings || []).map(function(e) {
      return e.switchHostname + ":" + e.portName + " [" + (e.vlanMode || "-") + "/" + (e.operStatus || "-") + "]";
    }).concat((it.infraBindings || []).map(function(ib) {
      return ib.switchHostname + ":" + ib.portName + " [INFRA]";
    })).join(" | ");
    var bkStr = (it.bookings || []).map(function(b) {
      return b.bookingId + ":" + b.customerName + (b.expiresAt ? (" exp " + b.expiresAt) : "");
    }).join(" | ");
    lines.push([
      it.vlanId,
      it.statusLabel,
      (it.domainBreakdown || []).map(function(d) { return d.domainLabel; }).join(" / ") || idx.activeDomainLabel,
      clientStr,
      (it.switchVlanNames || []).join(" | "),
      portStr,
      (it.carryUplinkPreview || []).join(" | "),
      it.totalMacCount || 0,
      bkStr,
      it.conflictReason || "",
      it.lastSeenAt || ""
    ].map(csvEsc).join(","));
  });
  var safeDom = clean_(idx.activeDomainKey || "ALL").replace(/[^A-Z0-9_-]+/gi, "_");
  var fileName = "VLAN_Database_" + safeDom + "_" + new Date().toISOString().slice(0, 10) + ".csv";
  logAction_(auth.actor, "EXPORT", "VLAN_DATABASE", safeDom, "Export CSV Database VLAN (" + idx.items.length + " baris, scope " + idx.activeDomainLabel + ").");
  return {
    success: true,
    fileName: fileName,
    rowCount: idx.items.length,
    csvContent: "\uFEFF" + lines.join("\r\n")
  };
}

function checkExpiringVlanBookingsInternal_() {
  var todayIso = new Date().toISOString().slice(0, 10);
  var settings = getSettingsMap_();
  if (clean_(settings.LAST_VLAN_EXPIRY_CHECK_DATE) === todayIso) {
    return { skipped: true, reason: "Sudah dicek hari ini." };
  }
  var bookings = readVlanBookingsRaw_();
  var soonLimitIso = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  var expiringSoon = [];
  var newlyExpired = [];
  var changed = false;

  bookings.forEach(function(b) {
    var st = clean_(b.status);
    var exp = clean_(b.expiresAt).slice(0, 10);
    if (!exp) return;
    if (st === "Expired" && !b.expiryNotifiedAt) {
      b.expiryNotifiedAt = new Date().toISOString();
      newlyExpired.push(b);
      changed = true;
    } else if (st === "Booked" && exp <= soonLimitIso && !b.expiringWarnedOnDate || (st === "Booked" && exp <= soonLimitIso && b.expiringWarnedOnDate !== todayIso)) {
      b.expiringWarnedOnDate = todayIso;
      expiringSoon.push(b);
      changed = true;
    }
  });

  if (changed) writeVlanBookingsRaw_(bookings, "SCHEDULER");
  upsertSetting_("LAST_VLAN_EXPIRY_CHECK_DATE", todayIso, "SCHEDULER");

  if (newlyExpired.length > 0 && typeof createNotification_ === "function") {
    createNotification_(
      "admin",
      "VLAN_BOOKING_EXPIRED",
      "Booking VLAN Kedaluwarsa (" + newlyExpired.length + ")",
      "Booking VLAN " + newlyExpired.slice(0, 5).map(function(b) { return b.vlanId + " (" + (b.customerName || "-") + ")"; }).join(", ") + " telah melewati batas kadaluarsa dan dilepas otomatis.",
      "VLAN_BOOKING",
      newlyExpired[0].bookingId
    );
  }
  if (expiringSoon.length > 0 && typeof createNotification_ === "function") {
    createNotification_(
      "admin",
      "VLAN_BOOKING_EXPIRING",
      "Booking VLAN Segera Berakhir (" + expiringSoon.length + ")",
      "Booking VLAN " + expiringSoon.slice(0, 5).map(function(b) { return b.vlanId + " (" + (b.customerName || "-") + ", exp " + b.expiresAt + ")"; }).join(", ") + " akan segera kedaluwarsa dalam 48 jam.",
      "VLAN_BOOKING",
      expiringSoon[0].bookingId
    );
  }
  return { success: true, expiredCount: newlyExpired.length, expiringSoonCount: expiringSoon.length };
}
