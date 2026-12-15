/******************************************************
 * APIKEYSERVICE.JS
 * Manajemen API Key (Hash-Only), Scope RBAC, IP/CIDR Allowlist,
 * dan helper otentikasi serta sanitasi payload untuk REST API v1.
 ******************************************************/

var API_KEY_SCOPES = [
  { code: "customers:read", label: "Customers (Read)", group: "Read", description: "Membaca daftar & detail Master Pelanggan CIS" },
  { code: "bundling:read", label: "Bundling & Sites (Read)", group: "Read", description: "Membaca data Multi-Site Bundling & daftar site cabang" },
  { code: "inventory:read", label: "DC & Network Inventory (Read)", group: "Read", description: "Membaca Data Center, Rack, Switch, Port, VLAN & Telemetri SNMP (tanpa community/password)" },
  { code: "interconnections:read", label: "Interconnections & Local Loop (Read)", group: "Read", description: "Membaca data interkoneksi Local Loop & VLAN pelanggan" },
  { code: "ipam:read", label: "IPAM (Read)", group: "Read", description: "Membaca Hierarki Prefix, Alamat IP, Reverse Lookup, Distribusi Prefix & Available Pool Matrix" },
  { code: "reports:read", label: "Summary & Data Quality (Read)", group: "Read", description: "Membaca KPI Executive Summary, Data Quality Issues & Audit Trail" },
  { code: "ipam:write", label: "IPAM Provisioning (Write)", group: "Write", description: "Menjalankan Provisioning, Split, Merge, Assign & Reclaim pada modul IPAM" },
  { code: "inventory:mgmt_ip", label: "Management IP Access (Sensitive)", group: "Sensitive", description: "Menampilkan alamat Management IP perangkat switch tanpa masking" }
];

var API_KEY_DEFAULT_SCOPES = [
  "customers:read",
  "bundling:read",
  "inventory:read",
  "interconnections:read",
  "ipam:read",
  "reports:read"
];

var API_KEY_VALID_SCOPE_SET_ = (function() {
  var m = { "*": true };
  API_KEY_SCOPES.forEach(function(s) { m[s.code] = true; });
  return m;
})();

function ensureApiKeysTableReady_() {
  var ss = getDatabase_();
  if (!ss.getSheetByName(DB.API_KEYS)) {
    setupDatabase();
  }
}

function hashApiKey_(rawKey, salt) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(salt || "") + ":" + String(rawKey || ""),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(digest);
}

function generatePlainApiKey_() {
  var rawA = Utilities.getUuid().replace(/-/g, "");
  var rawB = Utilities.getUuid().replace(/-/g, "");
  var tokenHex = bytesToHex_(
    Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      rawA + ":" + rawB + ":" + new Date().getTime(),
      Utilities.Charset.UTF_8
    )
  ).substring(0, 44);
  return "whk_live_" + tokenHex;
}

function safeEqualHex_(a, b) {
  var sa = String(a || "");
  var sb = String(b || "");
  if (!sa || sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function parseApiKeyScopes_(raw) {
  if (Array.isArray(raw)) {
    return raw.map(function(x) { return clean_(x); }).filter(function(x) { return !!API_KEY_VALID_SCOPE_SET_[x]; });
  }
  var s = clean_(raw);
  if (!s) return [];
  try {
    var parsed = JSON.parse(s);
    if (Array.isArray(parsed)) {
      return parsed.map(function(x) { return clean_(x); }).filter(function(x) { return !!API_KEY_VALID_SCOPE_SET_[x]; });
    }
  } catch (e) {}
  return s.split(/[\s,;]+/).map(clean_).filter(function(x) { return !!API_KEY_VALID_SCOPE_SET_[x]; });
}

function normalizeClientIpForAllowlist_(rawIp) {
  var s = clean_(rawIp);
  if (!s) return "";
  if (s.indexOf(",") !== -1) s = clean_(s.split(",")[0]);
  s = s.replace(/^::ffff:/i, "");
  if (s === "::1") return "127.0.0.1";
  return s;
}

function isClientIpAllowedByList_(clientIp, allowedIpsRaw) {
  var raw = clean_(allowedIpsRaw);
  if (!raw) return true; // Empty allowlist = unrestricted
  var ip = normalizeClientIpForAllowlist_(clientIp);
  if (!ip) return false;
  var parsedClient = typeof parseIpOrCidr_ === "function" ? parseIpOrCidr_(ip) : null;
  var entries = raw.split(/[\n,;]+/).map(clean_).filter(Boolean);
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (entry === "*" || entry === ip) return true;
    if (parsedClient && typeof parseIpOrCidr_ === "function" && typeof subnetContainsRange_ === "function") {
      var parsedRule = parseIpOrCidr_(entry);
      if (parsedRule && parsedRule.version === parsedClient.version) {
        if (subnetContainsRange_(parsedRule.version, parsedRule.networkInt, parsedRule.broadcastInt, parsedClient.version, parsedClient.ipInt, parsedClient.ipInt)) {
          return true;
        }
      }
    }
  }
  return false;
}

function getNextApiKeyId_() {
  var rows = readObjects_(DB.API_KEYS);
  var maxN = 0;
  rows.forEach(function(r) {
    var m = clean_(r.API_KEY_ID).match(/^KEY-(\d+)$/i);
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  });
  var next = String(maxN + 1);
  while (next.length < 4) next = "0" + next;
  return "KEY-" + next;
}

function formatApiKeyForClient_(rec) {
  var o = toClientObject_(rec);
  delete o.KEY_HASH;
  delete o.KEY_SALT;
  o.SCOPES = parseApiKeyScopes_(rec.SCOPES_JSON);
  o.RATE_LIMIT_PER_MIN = Math.max(10, parseInt(rec.RATE_LIMIT_PER_MIN, 10) || 120);
  o.REQUEST_COUNT = parseInt(rec.REQUEST_COUNT, 10) || 0;
  return o;
}

function apiGetApiKeys(sessionToken) {
  requireAuth_(sessionToken, "settings:manage");
  ensureApiKeysTableReady_();
  var rows = readObjects_(DB.API_KEYS).filter(function(r) { return !isTrue_(r.IS_DELETED); });
  rows.sort(function(a, b) {
    return String(b.CREATED_AT || "").localeCompare(String(a.CREATED_AT || ""));
  });
  return {
    success: true,
    scopesCatalog: API_KEY_SCOPES,
    defaultScopes: API_KEY_DEFAULT_SCOPES,
    keys: rows.map(formatApiKeyForClient_)
  };
}

function apiCreateApiKey(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  ensureApiKeysTableReady_();
  payload = payload || {};
  var name = clean_(payload.name);
  if (!name) throw new Error("Nama API Key wajib diisi (mis. NMS Monitoring Pull).");

  var scopes = parseApiKeyScopes_(payload.scopes);
  if (!scopes.length) scopes = API_KEY_DEFAULT_SCOPES.slice();

  var allowedIps = clean_(payload.allowedIps);
  if (allowedIps) {
    var parts = allowedIps.split(/[\n,;]+/).map(clean_).filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] !== "*" && typeof parseIpOrCidr_ === "function" && !parseIpOrCidr_(parts[i])) {
        throw new Error("Format IP/CIDR allowlist tidak valid: " + parts[i]);
      }
    }
    allowedIps = parts.join(", ");
  }

  var rateLimit = Math.max(10, Math.min(3000, parseInt(payload.rateLimitPerMin, 10) || 120));
  var expiresAt = clean_(payload.expiresAt);
  if (expiresAt) {
    var expD = new Date(expiresAt);
    if (isNaN(expD.getTime())) throw new Error("Format tanggal kedaluwarsa API Key tidak valid.");
    expiresAt = expD.toISOString().slice(0, 10);
  }

  return withLock_(function() {
    var keyId = getNextApiKeyId_();
    var plainKey = generatePlainApiKey_();
    var keyPrefix = plainKey.substring(0, 16);
    var salt = generateSalt_();
    var keyHash = hashApiKey_(plainKey, salt);
    var now = new Date();

    var rec = {
      API_KEY_ID: keyId,
      NAME: name,
      KEY_PREFIX: keyPrefix,
      KEY_HASH: keyHash,
      KEY_SALT: salt,
      SCOPES_JSON: JSON.stringify(scopes),
      ALLOWED_IPS: allowedIps,
      RATE_LIMIT_PER_MIN: rateLimit,
      STATUS: "Active",
      EXPIRES_AT: expiresAt,
      LAST_USED_AT: "",
      LAST_USED_IP: "",
      REQUEST_COUNT: 0,
      NOTES: clean_(payload.notes),
      CREATED_AT: now,
      CREATED_BY: auth.actor,
      UPDATED_AT: now,
      UPDATED_BY: auth.actor,
      IS_DELETED: false
    };
    appendObject_(DB.API_KEYS, rec);
    logAction_(auth.actor, "CREATE", "API_KEY", keyId,
      "Membuat API Key '" + name + "' (" + keyPrefix + "...) dengan scope: " + scopes.join(", ") +
      (allowedIps ? " | Allowlist: " + allowedIps : ""));

    return {
      success: true,
      apiKeyId: keyId,
      name: name,
      keyPrefix: keyPrefix,
      plainKey: plainKey,
      scopes: scopes,
      allowedIps: allowedIps,
      rateLimitPerMin: rateLimit,
      expiresAt: expiresAt,
      message: "API Key '" + name + "' berhasil dibuat. Simpan key sekarang karena hanya ditampilkan sekali."
    };
  });
}

function apiUpdateApiKey(sessionToken, apiKeyId, payload) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  ensureApiKeysTableReady_();
  payload = payload || {};
  return withLock_(function() {
    var rec = findById_(DB.API_KEYS, "API_KEY_ID", apiKeyId);
    if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("API Key tidak ditemukan.");

    var patch = { UPDATED_AT: new Date(), UPDATED_BY: auth.actor };
    if (payload.name !== undefined) {
      var nm = clean_(payload.name);
      if (!nm) throw new Error("Nama API Key tidak boleh kosong.");
      patch.NAME = nm;
    }
    if (payload.scopes !== undefined) {
      var sc = parseApiKeyScopes_(payload.scopes);
      if (!sc.length) throw new Error("Pilih minimal satu scope akses untuk API Key.");
      patch.SCOPES_JSON = JSON.stringify(sc);
    }
    if (payload.allowedIps !== undefined) {
      var aRaw = clean_(payload.allowedIps);
      if (aRaw) {
        var parts = aRaw.split(/[\n,;]+/).map(clean_).filter(Boolean);
        for (var i = 0; i < parts.length; i++) {
          if (parts[i] !== "*" && typeof parseIpOrCidr_ === "function" && !parseIpOrCidr_(parts[i])) {
            throw new Error("Format IP/CIDR allowlist tidak valid: " + parts[i]);
          }
        }
        patch.ALLOWED_IPS = parts.join(", ");
      } else {
        patch.ALLOWED_IPS = "";
      }
    }
    if (payload.rateLimitPerMin !== undefined) {
      patch.RATE_LIMIT_PER_MIN = Math.max(10, Math.min(3000, parseInt(payload.rateLimitPerMin, 10) || 120));
    }
    if (payload.status !== undefined) {
      var st = clean_(payload.status) === "Revoked" ? "Revoked" : "Active";
      patch.STATUS = st;
    }
    if (payload.expiresAt !== undefined) {
      var ex = clean_(payload.expiresAt);
      if (ex) {
        var expD = new Date(ex);
        if (isNaN(expD.getTime())) throw new Error("Format tanggal kedaluwarsa tidak valid.");
        patch.EXPIRES_AT = expD.toISOString().slice(0, 10);
      } else {
        patch.EXPIRES_AT = "";
      }
    }
    if (payload.notes !== undefined) patch.NOTES = clean_(payload.notes);

    updateRowById_(DB.API_KEYS, "API_KEY_ID", apiKeyId, patch);
    logAction_(auth.actor, patch.STATUS === "Revoked" ? "REVOKE" : "UPDATE", "API_KEY", apiKeyId,
      "Memperbarui API Key '" + (patch.NAME || clean_(rec.NAME)) + "'" + (patch.STATUS ? " -> Status: " + patch.STATUS : ""));

    return {
      success: true,
      apiKeyId: apiKeyId,
      message: "Konfigurasi API Key berhasil diperbarui."
    };
  });
}

function apiDeleteApiKey(sessionToken, apiKeyId) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  ensureApiKeysTableReady_();
  return withLock_(function() {
    var rec = findById_(DB.API_KEYS, "API_KEY_ID", apiKeyId);
    if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("API Key tidak ditemukan.");
    updateRowById_(DB.API_KEYS, "API_KEY_ID", apiKeyId, {
      STATUS: "Revoked",
      IS_DELETED: true,
      UPDATED_AT: new Date(),
      UPDATED_BY: auth.actor
    });
    logAction_(auth.actor, "DELETE", "API_KEY", apiKeyId,
      "Menghapus API Key '" + clean_(rec.NAME) + "' (" + clean_(rec.KEY_PREFIX) + "...).");
    return {
      success: true,
      message: "API Key '" + clean_(rec.NAME) + "' berhasil dicabut dan dihapus."
    };
  });
}

/**
 * Internal verifier invoked by Express REST API v1 middleware (and tested in sandbox).
 * Returns authenticated key descriptor or throws an Error with .statusCode (401/403).
 */
function apiAuthenticateApiKey_(rawKey, requiredScope, clientIp) {
  var keyStr = clean_(rawKey);
  if (!keyStr) {
    var eMissing = new Error("API Key tidak ditemukan. Sertakan header X-API-Key.");
    eMissing.statusCode = 401;
    throw eMissing;
  }
  ensureApiKeysTableReady_();
  var prefix = keyStr.substring(0, 16);
  var rows = readObjects_(DB.API_KEYS);
  var matched = null;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (isTrue_(r.IS_DELETED)) continue;
    if (clean_(r.KEY_PREFIX) !== prefix) continue;
    var expectedHash = hashApiKey_(keyStr, clean_(r.KEY_SALT));
    if (safeEqualHex_(expectedHash, clean_(r.KEY_HASH))) {
      matched = r;
      break;
    }
  }
  if (!matched) {
    var eInvalid = new Error("API Key tidak valid.");
    eInvalid.statusCode = 401;
    throw eInvalid;
  }
  if (clean_(matched.STATUS) !== "Active") {
    var eRev = new Error("API Key telah dicabut (Revoked).");
    eRev.statusCode = 401;
    throw eRev;
  }
  var expStr = clean_(matched.EXPIRES_AT);
  if (expStr) {
    var expEnd = new Date(expStr + "T23:59:59Z");
    if (!isNaN(expEnd.getTime()) && new Date().getTime() > expEnd.getTime()) {
      var eExp = new Error("API Key telah kedaluwarsa sejak " + expStr + ".");
      eExp.statusCode = 401;
      throw eExp;
    }
  }
  if (!isClientIpAllowedByList_(clientIp, matched.ALLOWED_IPS)) {
    var eIp = new Error("Akses ditolak: IP sumber '" + normalizeClientIpForAllowlist_(clientIp) + "' tidak terdaftar pada allowlist API Key.");
    eIp.statusCode = 403;
    throw eIp;
  }
  var scopes = parseApiKeyScopes_(matched.SCOPES_JSON);
  if (requiredScope && scopes.indexOf("*") === -1 && scopes.indexOf(requiredScope) === -1) {
    var eScope = new Error("Akses ditolak: API Key tidak memiliki scope '" + requiredScope + "'.");
    eScope.statusCode = 403;
    throw eScope;
  }

  return {
    valid: true,
    apiKeyId: clean_(matched.API_KEY_ID),
    name: clean_(matched.NAME),
    keyPrefix: clean_(matched.KEY_PREFIX),
    scopes: scopes,
    rateLimitPerMin: Math.max(10, parseInt(matched.RATE_LIMIT_PER_MIN, 10) || 120),
    allowMgmtIp: scopes.indexOf("*") !== -1 || scopes.indexOf("inventory:mgmt_ip") !== -1
  };
}

function apiTouchApiKeyUsage_(apiKeyId, clientIp, increment) {
  var id = clean_(apiKeyId);
  if (!id) return;
  var inc = Math.max(1, parseInt(increment, 10) || 1);
  var rec = findById_(DB.API_KEYS, "API_KEY_ID", id);
  if (!rec || isTrue_(rec.IS_DELETED)) return;
  updateRowById_(DB.API_KEYS, "API_KEY_ID", id, {
    LAST_USED_AT: new Date(),
    LAST_USED_IP: normalizeClientIpForAllowlist_(clientIp),
    REQUEST_COUNT: (parseInt(rec.REQUEST_COUNT, 10) || 0) + inc
  });
}

/**
 * Strips sensitive switch credentials (SNMP community, passwords) and masks Management IP
 * unless the caller explicitly holds `inventory:mgmt_ip`.
 */
function apiSanitizeExternalSwitch_(sw, allowMgmtIp) {
  var out = Object.assign({}, sw || {});
  delete out.SNMP_COMMUNITY;
  delete out.COMMUNITY;
  delete out.SNMP_PRIV_KEY;
  delete out.SNMP_AUTH_PASS;
  if (!allowMgmtIp && out.MANAGEMENT_IP) {
    out.MANAGEMENT_IP = "Restricted";
    out.MANAGEMENT_IP_MASKED = true;
  }
  return out;
}

function apiGetExternalInventory_(sessionToken, allowMgmtIp) {
  var inv = apiGetInventoryOverview(sessionToken);
  return {
    dataCenters: inv.dataCenters || [],
    racks: inv.racks || [],
    switches: (inv.switches || []).map(function(sw) { return apiSanitizeExternalSwitch_(sw, allowMgmtIp); }),
    ports: inv.ports || [],
    vlans: inv.vlans || []
  };
}

function apiGetExternalSummary_(sessionToken) {
  var dash = apiGetDashboardData(sessionToken);
  var ipamOv = apiGetIpamOverview(sessionToken, {});
  return {
    generatedAt: new Date().toISOString(),
    customers: dash.summary || {},
    byEntitySource: (dash.syncStatus && dash.syncStatus.counts) || {},
    charts: dash.charts || {},
    ipam: ipamOv.summary || {}
  };
}
