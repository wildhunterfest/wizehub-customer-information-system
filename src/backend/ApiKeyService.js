/******************************************************
 * APIKEYSERVICE.JS
 * Manajemen API Key (Hash-Only), Scope RBAC, IP/CIDR Allowlist,
 * dan helper otentikasi serta sanitasi payload untuk REST API v1.
 ******************************************************/

var API_KEY_SCOPES = [
  { code: "customers:read", label: "Customers & Interactions (Read)", group: "Read", description: "Membaca Master Pelanggan CIS, detail profil, riwayat tipe & log interaksi" },
  { code: "bundling:read", label: "Bundling & Sites (Read)", group: "Read", description: "Membaca data Multi-Site Bundling & daftar site cabang" },
  { code: "inventory:read", label: "DC Inventory & SNMP (Read)", group: "Read", description: "Membaca Data Center, Rack, Switch, Port, VLAN, status SNMP & trap (tanpa community/password)" },
  { code: "interconnections:read", label: "Interconnections & Local Loop (Read)", group: "Read", description: "Membaca data interkoneksi Local Loop & VLAN pelanggan" },
  { code: "ipam:read", label: "IPAM (Read)", group: "Read", description: "Membaca Hierarki Prefix, Alamat IP, Reverse Lookup, Distribusi Prefix, Rekonsiliasi & Audit IPAM" },
  { code: "reports:read", label: "Summary, Quality, Notif & Reports (Read)", group: "Read", description: "Membaca Executive KPI, Data Quality Issues, Notification Center, Reports & Audit Trail" },
  { code: "settings:read", label: "Administration & Settings (Read)", group: "Read", description: "Membaca daftar Operator tersanitasi, Validation Rules, Master References & integritas tabel sistem" },
  { code: "ipam:write", label: "IPAM Provisioning (Write)", group: "Write", description: "Menjalankan Provisioning, Split, Merge, Assign & Reclaim pada modul IPAM" },
  { code: "inventory:mgmt_ip", label: "Management IP Access (Sensitive)", group: "Sensitive", description: "Menampilkan alamat Management IP perangkat switch tanpa masking" }
];

var API_KEY_DEFAULT_SCOPES = [
  "customers:read",
  "bundling:read",
  "inventory:read",
  "interconnections:read",
  "ipam:read",
  "reports:read",
  "settings:read"
];

var API_CHECK_SECTION_CATALOG = [
  { key: "dashboard", label: "Dashboard & Executive KPI", scope: "reports:read", endpoint: "/api/v1/summary" },
  { key: "customers", label: "Customers & Interactions", scope: "customers:read", endpoint: "/api/v1/customers" },
  { key: "bundling", label: "Multi-Site Bundling & Sites", scope: "bundling:read", endpoint: "/api/v1/bundling" },
  { key: "interconnections", label: "Interconnections & Local Loop", scope: "interconnections:read", endpoint: "/api/v1/interconnections" },
  { key: "inventory", label: "Data Center & Switch Inventory", scope: "inventory:read", endpoint: "/api/v1/inventory/overview" },
  { key: "snmp", label: "SNMP Telemetry & Health Audit", scope: "inventory:read", endpoint: "/api/v1/inventory/snmp/status" },
  { key: "ipam", label: "IP Address Management (IPAM)", scope: "ipam:read", endpoint: "/api/v1/ipam/dashboard" },
  { key: "quality", label: "Data Quality Center", scope: "reports:read", endpoint: "/api/v1/data-quality/issues" },
  { key: "notifications", label: "Notification Center", scope: "reports:read", endpoint: "/api/v1/notifications" },
  { key: "reports", label: "Reports & Analytics", scope: "reports:read", endpoint: "/api/v1/reports/customers" },
  { key: "settings", label: "Administration, Schema & Rules", scope: "settings:read", endpoint: "/api/v1/settings/overview" }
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
  delete out.SNMP_V3_CONFIG_JSON;
  if (out.SNMP_V3_SUMMARY && typeof out.SNMP_V3_SUMMARY === "object") {
    out.SNMP_V3_SUMMARY = {
      securityLevel: clean_(out.SNMP_V3_SUMMARY.securityLevel) || "authPriv",
      authProtocol: clean_(out.SNMP_V3_SUMMARY.authProtocol) || "",
      privProtocol: clean_(out.SNMP_V3_SUMMARY.privProtocol) || ""
    };
  }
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

function apiSanitizeExternalSystemSettings_(rows) {
  var secretRe = /SECRET|PASS|TOKEN|KEY|AUTH_KEY|COMMUNITY|CREDENTIAL/i;
  return (rows || []).map(function(r) {
    var o = Object.assign({}, r || {});
    var k = clean_(o.SETTING_KEY);
    if (secretRe.test(k) && k !== "AUTH_ENABLED") {
      o.SETTING_VALUE = "***REDACTED***";
      o.REDACTED = true;
    }
    return o;
  });
}

function apiSanitizeExternalUser_(u) {
  return {
    USER_ID: clean_(u.USER_ID),
    NAME: clean_(u.NAME),
    EMAIL: clean_(u.EMAIL),
    ROLE: clean_(u.ROLE),
    STATUS: clean_(u.STATUS),
    HAS_PASSWORD: !!u.HAS_PASSWORD || clean_(u.PASSWORD_HASH) !== "",
    LAST_LOGIN_AT: u.LAST_LOGIN_AT instanceof Date ? u.LAST_LOGIN_AT.toISOString() : clean_(u.LAST_LOGIN_AT),
    CREATED_AT: u.CREATED_AT instanceof Date ? u.CREATED_AT.toISOString() : clean_(u.CREATED_AT)
  };
}

function apiGetExternalInteractions_(sessionToken, filters) {
  requireAuth_(sessionToken, "customer:view");
  filters = filters || {};
  var cid = clean_(filters.customerId);
  var status = clean_(filters.followUpStatus || filters.status).toLowerCase();
  var q = clean_(filters.search || filters.q).toLowerCase();
  var limit = Math.min(500, Math.max(1, parseInt(filters.limit, 10) || 200));

  var rows = readObjects_(DB.INTERACTIONS)
    .filter(function(r) { return !isTrue_(r.IS_DELETED); })
    .filter(function(r) {
      if (cid && clean_(r.CUSTOMER_ID) !== cid) return false;
      if (status && clean_(r.FOLLOW_UP_STATUS).toLowerCase() !== status) return false;
      if (q) {
        var hay = [r.INTERACTION_ID, r.CUSTOMER_ID, r.INTERACTION_TYPE, r.CHANNEL, r.SUMMARY, r.PIC].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  rows.sort(function(a, b) {
    return String(b.CREATED_AT || "").localeCompare(String(a.CREATED_AT || ""));
  });
  return {
    total: rows.length,
    items: rows.slice(0, limit).map(toClientObject_)
  };
}

function apiGetExternalSnmpStatus_(sessionToken, allowMgmtIp, filters) {
  filters = filters || {};
  var inv = apiGetExternalInventory_(sessionToken, allowMgmtIp);
  var audit = apiGetSnmpInventoryAudit(sessionToken, filters);
  var listener = typeof apiGetSnmpListenerStatus === "function" ? apiGetSnmpListenerStatus(sessionToken) : {};
  var safeListener = Object.assign({}, listener || {});
  delete safeListener.webhookSecret;
  delete safeListener.secret;

  if (!allowMgmtIp && Array.isArray(audit.offlineSwitches)) {
    audit.offlineSwitches = audit.offlineSwitches.map(function(s) {
      var cp = Object.assign({}, s);
      if (cp.managementIp) cp.managementIp = "Restricted";
      return cp;
    });
  }

  var stateCounts = { connected: 0, disconnected: 0, auth_error: 0, stale: 0, unconfigured: 0, total: (inv.switches || []).length };
  (inv.switches || []).forEach(function(sw) {
    var st = clean_(sw.SNMP_HEALTH && sw.SNMP_HEALTH.state).toLowerCase();
    if (st === "connected") stateCounts.connected++;
    else if (st === "disconnected" || st === "error") stateCounts.disconnected++;
    else if (st === "auth_error") stateCounts.auth_error++;
    else if (st === "stale") stateCounts.stale++;
    else stateCounts.unconfigured++;
  });

  return {
    generatedAt: new Date().toISOString(),
    switchConnectivity: stateCounts,
    listener: safeListener,
    summary: audit.summary || {},
    offlineSwitches: audit.offlineSwitches || [],
    downActiveClients: audit.downActiveClients || [],
    opticWarnings: audit.opticWarnings || [],
    errorPorts: audit.errorPorts || [],
    unbilledPorts: audit.unbilledPorts || [],
    recentEvents: audit.recentEvents || []
  };
}

function apiGetExternalNotifications_(sessionToken, filters) {
  filters = filters || {};
  var unreadOnly = isTrue_(filters.unreadOnly);
  var category = clean_(filters.category).toLowerCase() || "all";
  var limit = Math.min(300, Math.max(1, parseInt(filters.limit, 10) || 100));
  var list = apiGetNotifications(sessionToken, unreadOnly) || [];

  var isSnmpNotif = function(n) {
    var hay = (clean_(n.TITLE) + " " + clean_(n.MESSAGE) + " " + clean_(n.RELATED_ISSUE_ID)).toLowerCase();
    return hay.indexOf("snmp") !== -1 || hay.indexOf("port ") !== -1 || hay.indexOf("switch") !== -1 || hay.indexOf("optic") !== -1 || hay.indexOf("crc") !== -1;
  };

  var unreadAll = 0;
  var unreadSnmp = 0;
  var unreadIssue = 0;
  list.forEach(function(n) {
    if (!isTrue_(n.IS_READ)) {
      unreadAll++;
      if (isSnmpNotif(n)) unreadSnmp++;
      else unreadIssue++;
    }
  });

  var filtered = list.filter(function(n) {
    if (category === "snmp") return isSnmpNotif(n);
    if (category === "issue") return !isSnmpNotif(n);
    return true;
  });

  return {
    total: filtered.length,
    unreadSummary: { total: unreadAll, snmp: unreadSnmp, issue: unreadIssue },
    items: filtered.slice(0, limit)
  };
}

function apiGetExternalIpamReconciliation_(sessionToken, filters) {
  filters = filters || {};
  var ov = apiGetIpamOverview(sessionToken, {
    ownerEntity: clean_(filters.ownerEntity || filters.entity),
    includeCrossEntity: isTrue_(filters.includeCrossEntity),
    regionCode: clean_(filters.regionCode || filters.region),
    search: clean_(filters.search || filters.q)
  });
  var addrs = ov.addresses || [];
  var linked = [];
  var review = [];
  var unmatched = [];
  addrs.forEach(function(a) {
    var st = clean_(a.CIS_MATCH_STATUS).toLowerCase();
    if (clean_(a.CUSTOMER_ID) && st !== "needs review") linked.push(a);
    else if (st === "needs review" || clean_(a.MATCH_CANDIDATES_JSON)) review.push(a);
    else if (clean_(a.RAW_CLIENT_NAME) || clean_(a.CUSTOMER_NAME)) unmatched.push(a);
  });
  var limit = Math.min(300, Math.max(1, parseInt(filters.limit, 10) || 100));
  return {
    summary: {
      totalAddresses: addrs.length,
      linked: linked.length,
      needsReview: review.length,
      unmatched: unmatched.length
    },
    needsReviewItems: review.slice(0, limit),
    unmatchedItems: unmatched.slice(0, limit)
  };
}

function apiGetExternalIpamAudit_(sessionToken, filters) {
  filters = filters || {};
  var ov = apiGetIpamOverview(sessionToken, {
    ownerEntity: clean_(filters.ownerEntity || filters.entity),
    includeCrossEntity: isTrue_(filters.includeCrossEntity),
    regionCode: clean_(filters.regionCode || filters.region)
  });
  var subnets = ov.subnets || [];
  var addrs = ov.addresses || [];
  var nowMs = new Date().getTime();

  var zombies = addrs.filter(function(a) { return !!a.IS_ZOMBIE || clean_(a.STATUS).toLowerCase() === "zombie"; });
  var quarantine = addrs.filter(function(a) { return clean_(a.STATUS).toLowerCase() === "quarantine"; });
  var readyReclaim = quarantine.filter(function(a) {
    var qEnd = clean_(a.QUARANTINE_UNTIL);
    return !qEnd || new Date(qEnd).getTime() <= nowMs;
  });
  var conflicts = addrs.filter(function(a) { return !!a.HAS_CONFLICT || clean_(a.STATUS).toLowerCase() === "conflict"; });
  var highUtilSubnets = subnets.filter(function(s) { return Number(s.UTILIZATION_PCT || 0) >= 80; });
  var limit = Math.min(200, Math.max(1, parseInt(filters.limit, 10) || 100));

  return {
    summary: {
      totalSubnets: subnets.length,
      totalAddresses: addrs.length,
      zombieCount: zombies.length,
      quarantineCount: quarantine.length,
      readyToReclaimCount: readyReclaim.length,
      conflictCount: conflicts.length,
      highUtilizationSubnets: highUtilSubnets.length
    },
    zombies: zombies.slice(0, limit),
    quarantine: quarantine.slice(0, limit),
    conflicts: conflicts.slice(0, limit),
    highUtilizationSubnets: highUtilSubnets.slice(0, limit)
  };
}

function apiGetExternalReport_(sessionToken, reportType, filters) {
  filters = filters || {};
  var kind = clean_(reportType).toLowerCase();
  if (kind === "customers") {
    var custPage = apiGetCustomers(sessionToken, {
      search: clean_(filters.search || filters.q),
      customerType: clean_(filters.customerType),
      status: clean_(filters.status),
      sourceSheet: clean_(filters.sourceSheet),
      page: parseInt(filters.page, 10) || 1,
      pageSize: Math.min(500, Math.max(1, parseInt(filters.pageSize, 10) || 100))
    });
    var dash = apiGetDashboardData(sessionToken);
    return {
      reportType: "customers",
      generatedAt: new Date().toISOString(),
      summary: dash.summary || {},
      byType: (dash.charts && dash.charts.byType) || {},
      page: custPage.page,
      pageSize: custPage.pageSize,
      total: custPage.total,
      items: custPage.items || []
    };
  }
  if (kind === "interconnections") {
    var conns = apiGetInterconnectionReport(sessionToken, filters) || [];
    return {
      reportType: "interconnections",
      generatedAt: new Date().toISOString(),
      total: conns.length,
      items: conns
    };
  }
  if (kind === "quality") {
    var issues = apiGetDataIssues(sessionToken, filters) || [];
    var bySeverity = { High: 0, Medium: 0, Low: 0 };
    issues.forEach(function(it) {
      var sv = clean_(it.SEVERITY) || "Medium";
      bySeverity[sv] = (bySeverity[sv] || 0) + 1;
    });
    return {
      reportType: "quality",
      generatedAt: new Date().toISOString(),
      total: issues.length,
      bySeverity: bySeverity,
      items: issues
    };
  }
  if (kind === "bundling") {
    var bnd = apiGetReconciliationOverview(sessionToken, filters) || {};
    return {
      reportType: "bundling",
      generatedAt: new Date().toISOString(),
      totals: bnd.totals || {},
      clients: bnd.clients || [],
      sites: bnd.sites || []
    };
  }
  if (kind === "datacenter" || kind === "inventory") {
    var inv = apiGetExternalInventory_(sessionToken, !!filters.allowMgmtIp);
    return {
      reportType: "datacenter",
      generatedAt: new Date().toISOString(),
      summary: {
        dataCenters: inv.dataCenters.length,
        racks: inv.racks.length,
        switches: inv.switches.length,
        ports: inv.ports.length,
        vlans: inv.vlans.length
      },
      dataCenters: inv.dataCenters,
      racks: inv.racks,
      switches: inv.switches
    };
  }
  var err = new Error("Tipe report tidak dikenali: '" + kind + "'. Pilihan valid: customers, interconnections, quality, bundling, datacenter.");
  err.statusCode = 404;
  throw err;
}

function getDatabaseSchemaIntegrity_() {
  var ss = getDatabase_();
  var expected = Object.keys(HEADERS);
  var tables = {};
  var healthy = 0;
  var missing = [];
  expected.forEach(function(name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      missing.push(name);
      tables[name] = { present: false, rows: 0 };
    } else {
      healthy++;
      tables[name] = { present: true, rows: Math.max(0, sh.getLastRow() - 1) };
    }
  });
  return {
    expectedTables: expected.length,
    healthyTables: healthy,
    missingTables: missing,
    tables: tables
  };
}

function apiGetExternalAdminOverview_(sessionToken) {
  requireAuth_(sessionToken, "customer:view");
  ensureApiKeysTableReady_();
  var users = (apiGetUsers(sessionToken) || []).map(apiSanitizeExternalUser_);
  var rules = apiGetValidationRules(sessionToken) || [];
  var refs = apiGetReferences(sessionToken, "") || [];
  var settings = apiSanitizeExternalSystemSettings_(apiGetSystemSettings(sessionToken) || []);
  var syncStatus = typeof apiGetSyncStatus === "function" ? apiGetSyncStatus(sessionToken) : {};
  var apiKeys = readObjects_(DB.API_KEYS).filter(function(r) { return !isTrue_(r.IS_DELETED); }).map(formatApiKeyForClient_);
  var schema = getDatabaseSchemaIntegrity_();

  return {
    generatedAt: new Date().toISOString(),
    schema: schema,
    syncStatus: syncStatus,
    counts: {
      usersTotal: users.length,
      usersActive: users.filter(function(u) { return clean_(u.STATUS).toLowerCase() === "active"; }).length,
      validationRulesTotal: rules.length,
      validationRulesActive: rules.filter(function(r) { return isTrue_(r.ACTIVE); }).length,
      referencesTotal: refs.length,
      apiKeysTotal: apiKeys.length,
      apiKeysActive: apiKeys.filter(function(k) { return clean_(k.STATUS) === "Active"; }).length
    },
    users: users,
    validationRules: rules,
    references: refs,
    systemSettings: settings,
    apiKeys: apiKeys
  };
}

function runSectionCheckItem_(sessionToken, sectionDef, opts) {
  var t0 = new Date().getTime();
  var key = sectionDef.key;
  var allowedScopes = Array.isArray(opts.allowedScopes) ? opts.allowedScopes : ["*"];
  var hasScope = allowedScopes.indexOf("*") !== -1 || allowedScopes.indexOf(sectionDef.scope) !== -1;

  if (!hasScope) {
    return {
      section: key,
      label: sectionDef.label,
      status: "SKIPPED_NO_SCOPE",
      requiredScope: sectionDef.scope,
      endpoint: sectionDef.endpoint,
      durationMs: new Date().getTime() - t0,
      metrics: {},
      alerts: ["API Key tidak memiliki scope '" + sectionDef.scope + "' untuk memeriksa section ini."]
    };
  }

  var includeData = !!opts.includeData;
  var limit = Math.min(100, Math.max(1, parseInt(opts.limit, 10) || 15));
  var allowMgmtIp = !!opts.allowMgmtIp;
  var status = "OK";
  var metrics = {};
  var alerts = [];
  var data = undefined;

  try {
    if (key === "dashboard") {
      var dash = apiGetDashboardData(sessionToken);
      var s = dash.summary || {};
      metrics = {
        totalCustomers: s.totalCustomers || 0,
        activeCustomers: s.activeCustomers || 0,
        localLoopCustomers: s.localLoopCustomers || 0,
        openIssues: s.openIssues || 0,
        completenessAvg: s.completenessAvg || 0,
        entityCounts: (dash.syncStatus && dash.syncStatus.counts) || {}
      };
      if ((s.openIssues || 0) > 0) {
        status = "WARN";
        alerts.push(s.openIssues + " data quality issue terbuka perlu ditindaklanjuti.");
      }
      if (includeData) data = { charts: dash.charts || {}, recentCustomers: (dash.recentCustomers || []).slice(0, limit) };

    } else if (key === "customers") {
      var custRes = apiGetCustomers(sessionToken, { page: 1, pageSize: limit });
      var allActive = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
      var archived = readObjects_(DB.CUSTOMERS).filter(function(c) { return isTrue_(c.IS_DELETED); });
      var localLoopCount = allActive.filter(function(c) { return clean_(c.CUSTOMER_TYPE).toLowerCase().indexOf("local") !== -1; }).length;
      var needsRevCount = allActive.filter(function(c) { return isTrue_(c.NEEDS_REVIEW); }).length;
      var interactions = readObjects_(DB.INTERACTIONS).filter(function(r) { return !isTrue_(r.IS_DELETED); });
      var openFollowUps = interactions.filter(function(r) { return clean_(r.FOLLOW_UP_STATUS).toLowerCase() === "open"; }).length;
      var dupAudit = typeof auditCustomerDuplicatesInternal_ === "function" ? auditCustomerDuplicatesInternal_({}) : { summary: { duplicateClusters: 0, excessDuplicateRecords: 0 }, clusters: [] };
      var splitPaymentCustomers = typeof buildCustomerPaymentSummary_ === "function"
        ? allActive.filter(function(c) { return buildCustomerPaymentSummary_(c).isSplitPayment; }).length
        : 0;
      metrics = {
        totalActive: allActive.length,
        archived: archived.length,
        localLoop: localLoopCount,
        splitPaymentCustomers: splitPaymentCustomers,
        needsReview: needsRevCount,
        duplicateClusters: (dupAudit.summary && dupAudit.summary.duplicateClusters) || 0,
        excessDuplicateRecords: (dupAudit.summary && dupAudit.summary.excessDuplicateRecords) || 0,
        interactionsTotal: interactions.length,
        openFollowUps: openFollowUps
      };
      if (metrics.duplicateClusters > 0) {
        status = "WARN";
        alerts.push(metrics.duplicateClusters + " klaster pelanggan duplikat (" + metrics.excessDuplicateRecords + " CUSTOMER_ID ganda) ditemukan — jalankan konsolidasi di Data Quality.");
      }
      if (needsRevCount > 0) {
        status = "WARN";
        alerts.push(needsRevCount + " pelanggan ditandai Needs Review.");
      }
      if (includeData) data = { sampleCustomers: (custRes.items || []).slice(0, limit), duplicateClusters: (dupAudit.clusters || []).slice(0, limit) };

    } else if (key === "bundling") {
      var bnd = apiGetReconciliationOverview(sessionToken, {}) || {};
      var tot = bnd.totals || {};
      var unmatchedSites = (bnd.sites || []).filter(function(x) { return clean_(x.MATCH_STATUS).toLowerCase() !== "matched"; }).length;
      var splitAuditBnd = typeof auditSplitPaymentSitesInternal_ === "function" ? auditSplitPaymentSitesInternal_() : { summary: { affectedCustomers: 0, misclassifiedSiteRows: 0 } };
      metrics = {
        bundledClients: (bnd.clients || []).length,
        totalSites: (bnd.sites || []).length,
        activeSites: tot.activeSites || 0,
        churnSites: tot.churnSites || 0,
        terminateSites: tot.terminateSites || 0,
        unmatchedSites: unmatchedSites,
        misclassifiedSplitPaymentSites: splitAuditBnd.summary.misclassifiedSiteRows || 0
      };
      if (unmatchedSites > 0) {
        status = "WARN";
        alerts.push(unmatchedSites + " site cabang bundling belum cocok otomatis ke Master Pelanggan.");
      }
      if ((splitAuditBnd.summary.misclassifiedSiteRows || 0) > 0) {
        status = "WARN";
        alerts.push(splitAuditBnd.summary.misclassifiedSiteRows + " baris Split Payment pada 1 site fisik masih berada di Multi-Site Bundling — pindahkan ke Skema Pembayaran.");
      }
      if (includeData) data = { clients: (bnd.clients || []).slice(0, limit), sites: (bnd.sites || []).slice(0, limit) };

    } else if (key === "interconnections") {
      var conns = apiGetInterconnections(sessionToken, {}) || [];
      var activeConns = conns.filter(function(c) { return clean_(c.CONNECTION_STATUS || "Active").toLowerCase() === "active"; }).length;
      var missingPort = conns.filter(function(c) { return !clean_(c.PORT_ID) && !clean_(c.PORT_NAME); }).length;
      metrics = {
        totalInterconnections: conns.length,
        active: activeConns,
        inactive: conns.length - activeConns,
        missingPortMapping: missingPort
      };
      if (missingPort > 0) {
        status = "WARN";
        alerts.push(missingPort + " interkoneksi belum terpetakan ke port switch.");
      }
      if (includeData) data = { items: conns.slice(0, limit) };

    } else if (key === "inventory") {
      var inv = apiGetExternalInventory_(sessionToken, allowMgmtIp);
      var physPorts = (inv.ports || []).filter(function(p) { return !p.IS_BONDING; });
      var lagPorts = (inv.ports || []).filter(function(p) { return !!p.IS_BONDING; });
      var upPorts = physPorts.filter(function(p) { return clean_(p.OPERATIONAL_STATUS).toLowerCase() === "up"; }).length;
      var downPorts = physPorts.filter(function(p) { return ["down", "inactive", "faulty"].indexOf(clean_(p.OPERATIONAL_STATUS).toLowerCase()) !== -1; }).length;
      metrics = {
        dataCenters: (inv.dataCenters || []).length,
        racks: (inv.racks || []).length,
        switches: (inv.switches || []).length,
        physicalPorts: physPorts.length,
        portsUp: upPorts,
        portsDown: downPorts,
        lagBondingCount: lagPorts.length,
        vlanPolicies: (inv.vlans || []).length
      };
      if (downPorts > 0) {
        status = "WARN";
        alerts.push(downPorts + " port fisik dalam status Down/Faulty.");
      }
      if (includeData) {
        data = {
          dataCenters: (inv.dataCenters || []).slice(0, limit),
          switches: (inv.switches || []).slice(0, limit)
        };
      }

    } else if (key === "snmp") {
      var snmp = apiGetExternalSnmpStatus_(sessionToken, allowMgmtIp, {});
      var sc = snmp.switchConnectivity || {};
      var sm = snmp.summary || {};
      metrics = {
        switchesTotal: sc.total || 0,
        snmpConnected: sc.connected || 0,
        snmpDisconnected: (sc.disconnected || 0) + (sc.auth_error || 0) + (sc.stale || 0),
        snmpUnconfigured: sc.unconfigured || 0,
        downActiveClients: sm.downActiveClients || 0,
        opticWarnings: sm.opticWarnings || 0,
        errorPorts: sm.errorPorts || 0,
        unbilledActivePorts: sm.unbilledPorts || 0,
        recentEvents: sm.recentEvents || 0
      };
      if ((sm.downActiveClients || 0) > 0 || (sm.offlineSwitches || 0) > 0) {
        status = (sm.downActiveClients || 0) > 0 ? "CRITICAL" : "WARN";
        if ((sm.offlineSwitches || 0) > 0) alerts.push(sm.offlineSwitches + " switch tidak merespons polling SNMP.");
        if ((sm.downActiveClients || 0) > 0) alerts.push(sm.downActiveClients + " port pelanggan aktif berstatus Down.");
      } else if ((sm.opticWarnings || 0) > 0 || (sm.errorPorts || 0) > 0) {
        status = "WARN";
        if ((sm.opticWarnings || 0) > 0) alerts.push(sm.opticWarnings + " port menunjukkan peringatan daya optik DDM.");
        if ((sm.errorPorts || 0) > 0) alerts.push(sm.errorPorts + " port menunjukkan kenaikan CRC/Error.");
      }
      if (includeData) {
        data = {
          offlineSwitches: (snmp.offlineSwitches || []).slice(0, limit),
          downActiveClients: (snmp.downActiveClients || []).slice(0, limit),
          opticWarnings: (snmp.opticWarnings || []).slice(0, limit),
          errorPorts: (snmp.errorPorts || []).slice(0, limit)
        };
      }

    } else if (key === "ipam") {
      var ipamAudit = apiGetExternalIpamAudit_(sessionToken, { limit: limit });
      var ipamRecon = apiGetExternalIpamReconciliation_(sessionToken, { limit: limit });
      var slashStat = typeof apiGetIpamSlashAnalytics === "function" ? apiGetIpamSlashAnalytics(sessionToken, {}) : {};
      var as = ipamAudit.summary || {};
      var rs = ipamRecon.summary || {};
      metrics = {
        totalSubnets: as.totalSubnets || 0,
        totalAddresses: as.totalAddresses || 0,
        linkedToCis: rs.linked || 0,
        pendingReconciliation: (rs.needsReview || 0) + (rs.unmatched || 0),
        zombieCount: as.zombieCount || 0,
        quarantineCount: as.quarantineCount || 0,
        readyToReclaim: as.readyToReclaimCount || 0,
        conflictCount: as.conflictCount || 0,
        highUtilizationSubnets: as.highUtilizationSubnets || 0,
        prefixLengthBuckets: Array.isArray(slashStat.buckets) ? slashStat.buckets.filter(function(b) { return (b.blockCount || 0) > 0; }).length : 0
      };
      if ((as.conflictCount || 0) > 0) {
        status = "CRITICAL";
        alerts.push(as.conflictCount + " konflik alokasi IP terdeteksi.");
      } else if ((as.zombieCount || 0) > 0 || (as.highUtilizationSubnets || 0) > 0 || (rs.needsReview || 0) > 0) {
        status = "WARN";
        if ((as.zombieCount || 0) > 0) alerts.push(as.zombieCount + " Zombie IP (churn) siap dikarantina/reclaim.");
        if ((as.highUtilizationSubnets || 0) > 0) alerts.push(as.highUtilizationSubnets + " prefix mencapai utilisasi >= 80%.");
        if ((rs.needsReview || 0) > 0) alerts.push(rs.needsReview + " entri IPAM perlu konfirmasi rekonsiliasi CIS.");
      }
      if (includeData) {
        data = {
          conflicts: ipamAudit.conflicts,
          zombies: ipamAudit.zombies,
          highUtilizationSubnets: ipamAudit.highUtilizationSubnets,
          needsReviewItems: ipamRecon.needsReviewItems
        };
      }

    } else if (key === "quality") {
      var openIssues = apiGetDataIssues(sessionToken, { status: "Open" }) || [];
      var highCnt = openIssues.filter(function(i) { return clean_(i.SEVERITY).toLowerCase() === "high"; }).length;
      var medCnt = openIssues.filter(function(i) { return clean_(i.SEVERITY).toLowerCase() === "medium"; }).length;
      var lowCnt = openIssues.length - highCnt - medCnt;
      var techAuditQ = typeof auditTechnicalIdentityMismatchesInternal_ === "function"
        ? auditTechnicalIdentityMismatchesInternal_({})
        : { summary: { highConfidence: 0, mediumConfidence: 0, totalMismatched: 0, mismatchedSiteRows: 0 }, items: [] };
      var techSum = techAuditQ.summary || {};
      var hygieneQ = typeof auditDataHygieneInternal_ === "function"
        ? auditDataHygieneInternal_({})
        : { summary: { totalAutoFixable: 0, totalOperationalAlerts: 0, expiredActiveContracts: 0, bandwidthDiscrepancies: 0, zeroPriceActiveRecords: 0 } };
      var hSum = hygieneQ.summary || {};
      var infraNonCustQ = typeof auditNonCustomerInfraRecordsInternal_ === "function"
        ? auditNonCustomerInfraRecordsInternal_({})
        : { summary: { highConfidence: 0, totalNonCustomerInfra: 0 }, items: [] };
      var incSum = infraNonCustQ.summary || {};
      metrics = {
        openTotal: openIssues.length,
        highSeverity: highCnt,
        mediumSeverity: medCnt,
        lowSeverity: lowCnt,
        technicalMismatchHigh: techSum.highConfidence || 0,
        technicalMismatchMedium: techSum.mediumConfidence || 0,
        technicalMismatchTotal: techSum.totalMismatched || 0,
        technicalMismatchSites: techSum.mismatchedSiteRows || 0,
        nonCustomerInfraHigh: incSum.highConfidence || 0,
        nonCustomerInfraTotal: incSum.totalNonCustomerInfra || 0,
        hygieneAutoFixable: hSum.totalAutoFixable || 0,
        expiredActiveContracts: hSum.expiredActiveContracts || 0,
        bandwidthDiscrepancies: hSum.bandwidthDiscrepancies || 0,
        zeroPriceActiveRecords: hSum.zeroPriceActiveRecords || 0
      };
      if ((incSum.highConfidence || 0) > 0) {
        status = "WARN";
        alerts.push(incSum.highConfidence + " entitas infrastruktur non-pelanggan (IXP/Upstream/Content/Mgmt/Uplink/Artefak CLI) masih tercatat di MASTER_PELANGGAN — reklasifikasi via Data Quality.");
      }
      if ((techSum.highConfidence || 0) > 0) {
        status = "WARN";
        alerts.push(techSum.highConfidence + " pelanggan memiliki field Layanan & Teknis tidak sesuai Identitas ERP (High Confidence) — audit & kosongkan via Data Quality.");
      }
      if ((hSum.totalAutoFixable || 0) > 0) {
        status = "WARN";
        alerts.push(hSum.totalAutoFixable + " anomali format/hygiene dapat dinormalisasi otomatis di Data Quality -> Hygiene & Normalisasi.");
      }
      if ((hSum.expiredActiveContracts || 0) > 0) {
        status = "WARN";
        alerts.push(hSum.expiredActiveContracts + " kontrak aktif telah melewati Tanggal Keluar — verifikasi perpanjangan atau churn.");
      }
      if (highCnt > 0) {
        status = "WARN";
        alerts.push(highCnt + " isu kualitas data berprioritas High masih terbuka.");
      } else if (openIssues.length > 0) {
        status = "WARN";
        alerts.push(openIssues.length + " isu kualitas data terbuka.");
      }
      if (includeData) {
        data = {
          openIssues: openIssues.slice(0, limit),
          technicalMismatches: (techAuditQ.items || []).slice(0, limit),
          hygieneSummary: hSum
        };
      }

    } else if (key === "notifications") {
      var notifRes = apiGetExternalNotifications_(sessionToken, { limit: limit });
      var uSum = notifRes.unreadSummary || {};
      metrics = {
        total: notifRes.total || 0,
        unreadTotal: uSum.total || 0,
        unreadSnmp: uSum.snmp || 0,
        unreadIssue: uSum.issue || 0
      };
      if ((uSum.snmp || 0) > 0) {
        status = "WARN";
        alerts.push(uSum.snmp + " notifikasi alert SNMP belum dibaca.");
      }
      if (includeData) data = { latest: (notifRes.items || []).slice(0, limit) };

    } else if (key === "reports") {
      var dashR = apiGetDashboardData(sessionToken);
      var connsR = apiGetInterconnections(sessionToken, {}) || [];
      var issuesR = apiGetDataIssues(sessionToken, {}) || [];
      metrics = {
        customersDatasetRows: (dashR.summary && dashR.summary.totalCustomers) || 0,
        interconnectionsDatasetRows: connsR.length,
        dataQualityDatasetRows: issuesR.length,
        availableReportEndpoints: [
          "/api/v1/reports/customers",
          "/api/v1/reports/interconnections",
          "/api/v1/reports/quality",
          "/api/v1/reports/bundling",
          "/api/v1/reports/datacenter"
        ]
      };
      if (includeData) data = { availableReportTypes: ["customers", "interconnections", "quality", "bundling", "datacenter"] };

    } else if (key === "settings") {
      var adm = apiGetExternalAdminOverview_(sessionToken);
      var sch = adm.schema || {};
      var cnt = adm.counts || {};
      metrics = {
        databaseTablesHealthy: sch.healthyTables || 0,
        databaseTablesExpected: sch.expectedTables || 0,
        usersActive: cnt.usersActive || 0,
        validationRulesActive: cnt.validationRulesActive || 0,
        referencesTotal: cnt.referencesTotal || 0,
        apiKeysActive: cnt.apiKeysActive || 0
      };
      if (Array.isArray(sch.missingTables) && sch.missingTables.length > 0) {
        status = "CRITICAL";
        alerts.push("Tabel database belum tersedia: " + sch.missingTables.join(", "));
      }
      if (includeData) {
        data = {
          tables: sch.tables || {},
          users: (adm.users || []).slice(0, limit),
          validationRulesCount: (adm.validationRules || []).length
        };
      }
    }
  } catch (err) {
    status = "ERROR";
    alerts.push(String((err && err.message) || err));
  }

  var out = {
    section: key,
    label: sectionDef.label,
    status: status,
    scope: sectionDef.scope,
    endpoint: sectionDef.endpoint,
    durationMs: new Date().getTime() - t0,
    metrics: metrics,
    alerts: alerts
  };
  if (includeData && data !== undefined) out.data = data;
  return out;
}

function apiRunFullSectionCheck_(sessionToken, options) {
  var startAll = new Date().getTime();
  options = options || {};
  var requestedRaw = options.sections;
  var filterSet = null;
  if (Array.isArray(requestedRaw) && requestedRaw.length) {
    filterSet = {};
    requestedRaw.forEach(function(s) { filterSet[clean_(s).toLowerCase()] = true; });
  } else if (typeof requestedRaw === "string" && clean_(requestedRaw)) {
    filterSet = {};
    clean_(requestedRaw).split(/[\s,;]+/).filter(Boolean).forEach(function(s) { filterSet[s.toLowerCase()] = true; });
  }

  var defs = API_CHECK_SECTION_CATALOG.filter(function(d) { return !filterSet || !!filterSet[d.key]; });
  var sectionsMap = {};
  var counts = { totalSections: defs.length, checked: 0, ok: 0, warn: 0, critical: 0, skipped: 0, error: 0 };

  defs.forEach(function(def) {
    var item = runSectionCheckItem_(sessionToken, def, options);
    sectionsMap[def.key] = item;
    if (item.status === "SKIPPED_NO_SCOPE") counts.skipped++;
    else {
      counts.checked++;
      if (item.status === "OK") counts.ok++;
      else if (item.status === "WARN") counts.warn++;
      else if (item.status === "CRITICAL") counts.critical++;
      else counts.error++;
    }
  });

  var schemaInfo = getDatabaseSchemaIntegrity_();
  counts.databaseTablesHealthy = schemaInfo.healthyTables;
  counts.databaseTablesExpected = schemaInfo.expectedTables;

  var overallStatus = "OK";
  if (counts.critical > 0 || counts.error > 0 || schemaInfo.missingTables.length > 0) overallStatus = "CRITICAL";
  else if (counts.warn > 0) overallStatus = "WARN";

  return {
    checkedAt: new Date().toISOString(),
    durationMs: new Date().getTime() - startAll,
    overallStatus: overallStatus,
    summary: counts,
    availableSections: API_CHECK_SECTION_CATALOG.map(function(d) {
      return { key: d.key, label: d.label, scope: d.scope, endpoint: d.endpoint };
    }),
    sections: sectionsMap
  };
}

function apiCheckSingleSection_(sessionToken, sectionKey, options) {
  options = options || {};
  var key = clean_(sectionKey).toLowerCase();
  var def = null;
  for (var i = 0; i < API_CHECK_SECTION_CATALOG.length; i++) {
    if (API_CHECK_SECTION_CATALOG[i].key === key) {
      def = API_CHECK_SECTION_CATALOG[i];
      break;
    }
  }
  if (!def) {
    var eNotFound = new Error("Section '" + key + "' tidak dikenali. Pilihan valid: " + API_CHECK_SECTION_CATALOG.map(function(d) { return d.key; }).join(", "));
    eNotFound.statusCode = 404;
    throw eNotFound;
  }
  var allowedScopes = Array.isArray(options.allowedScopes) ? options.allowedScopes : ["*"];
  if (allowedScopes.indexOf("*") === -1 && allowedScopes.indexOf(def.scope) === -1) {
    var eForb = new Error("Akses ditolak: API Key tidak memiliki scope '" + def.scope + "' untuk mengecek section '" + key + "'.");
    eForb.statusCode = 403;
    throw eForb;
  }
  var item = runSectionCheckItem_(sessionToken, def, Object.assign({ includeData: true }, options));
  item.checkedAt = new Date().toISOString();
  return item;
}

/**
 * Portal-accessible RPC endpoint for live testing inside Settings -> REST API & Keys
 */
function apiRunFullSectionCheck(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  options = options || {};
  var allowMgmtIp = !!auth.permissions["sensitive:view_mgmt_ip"];
  var single = clean_(options.section);
  if (single && single !== "all") {
    return apiCheckSingleSection_(sessionToken, single, {
      includeData: options.includeData !== false,
      limit: options.limit || 15,
      allowedScopes: ["*"],
      allowMgmtIp: allowMgmtIp
    });
  }
  return apiRunFullSectionCheck_(sessionToken, {
    sections: options.sections || "",
    includeData: !!options.includeData,
    limit: options.limit || 15,
    allowedScopes: ["*"],
    allowMgmtIp: allowMgmtIp
  });
}
