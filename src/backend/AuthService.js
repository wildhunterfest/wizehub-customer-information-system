/******************************************************
 * AUTHSERVICE.JS
 * Portal Autentikasi Session-Based (Login Email & Password),
 * Bootstrap Super Admin Awal, Change Password & RBAC.
 ******************************************************/

var LOGIN_MAX_FAILED_ATTEMPTS = 5;
var LOGIN_LOCKOUT_SECONDS = 300;
var MIN_PASSWORD_LENGTH = 8;
var SESSION_TOUCH_INTERVAL_MS = 10 * 60 * 1000; // Perpanjang TTL sesi maks 1x per 10 menit agar request baca tidak menulis MySQL terus-menerus
var SESSION_TTL_REMEMBER_SECONDS = 7 * 24 * 3600; // 7 hari untuk opsi "Ingat Saya"
var SESSION_REGISTRY_CACHE_KEY = "SESSION_REGISTRY_V1"; // Prefix SESSION_ otomatis persisten ke KV_STORE MySQL

function getGoogleActiveEmailSafe_() {
  try {
    return clean_(Session.getActiveUser().getEmail()).toLowerCase();
  } catch (e) {
    return "";
  }
}

function getEffectiveDeployerEmailSafe_() {
  try {
    return clean_(Session.getEffectiveUser().getEmail()).toLowerCase();
  } catch (e) {
    return "";
  }
}

function computeUserPermissions_(user, settingsMap) {
  var role = clean_(user && user.ROLE) || ROLES.VIEWER;
  var base = Object.assign({}, ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS[ROLES.VIEWER]);

  if (role === ROLES.ADMIN && settingsMap && settingsMap.ADMIN_CAN_MANAGE_MASTER !== undefined) {
    base["master:manage"] = isTrue_(settingsMap.ADMIN_CAN_MANAGE_MASTER);
  }

  var overrides = parseJsonSafe_(user && user.PERMISSIONS_JSON, {});
  if (overrides && typeof overrides === "object") {
    Object.keys(overrides).forEach(function(k) {
      if (typeof overrides[k] === "boolean") {
        if (k === "customer:permanent_delete" && role !== ROLES.SUPER_ADMIN) return;
        base[k] = overrides[k];
      }
    });
  }

  return base;
}

function getUserScope_(user) {
  var overrides = parseJsonSafe_(user && user.PERMISSIONS_JSON, {});
  return clean_(overrides && overrides.scope).toLowerCase() === "assigned" ? "assigned" : "all";
}

function parseSessionDeviceLabel_(userAgent) {
  var ua = clean_(userAgent);
  if (!ua) return "Browser Web";
  var browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";
  else if (/curl|Postman|Insomnia|python|node/i.test(ua)) browser = "API Client";

  var os = "";
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iOS/i.test(ua)) os = "iOS";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";
  return os ? (browser + " · " + os) : browser;
}

function readSessionRegistry_() {
  try {
    var raw = CacheService.getScriptCache().get(SESSION_REGISTRY_CACHE_KEY);
    if (!raw) return {};
    var reg = JSON.parse(raw);
    if (!reg || typeof reg !== "object") return {};
    var nowMs = Date.now();
    var cleaned = {};
    Object.keys(reg).forEach(function(sid) {
      var item = reg[sid];
      if (!item || !item.token || !item.userId) return;
      var expMs = Date.parse(item.expiresAt || "");
      if (!isNaN(expMs) && expMs <= nowMs) return;
      cleaned[sid] = item;
    });
    return cleaned;
  } catch (e) {
    return {};
  }
}

function writeSessionRegistry_(reg) {
  try {
    var obj = reg && typeof reg === "object" ? reg : {};
    var keys = Object.keys(obj);
    if (keys.length > 400) {
      keys.sort(function(a, b) {
        return Number(obj[b].touchedAt || 0) - Number(obj[a].touchedAt || 0);
      });
      var trimmed = {};
      keys.slice(0, 400).forEach(function(k) { trimmed[k] = obj[k]; });
      obj = trimmed;
    }
    CacheService.getScriptCache().put(SESSION_REGISTRY_CACHE_KEY, JSON.stringify(obj), SESSION_TTL_REMEMBER_SECONDS);
  } catch (e) {}
}

function createSessionForUser_(user, opts) {
  opts = opts && typeof opts === "object" ? opts : {};
  var token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").substring(0, 12);
  var sessionId = "SES-" + token.substring(0, 10).toUpperCase();
  var rememberMe = isTrue_(opts.rememberMe);
  var ttlSec = rememberMe ? SESSION_TTL_REMEMBER_SECONDS : (Number(CONFIG.SESSION_TTL_SECONDS) || 21600);
  var nowMs = Date.now();
  var issuedAt = new Date(nowMs).toISOString();
  var expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
  var clientIp = clean_(opts.clientIp || opts.ip).replace(/^::ffff:/, "");
  var userAgent = clean_(opts.userAgent).slice(0, 220);
  var deviceLabel = parseSessionDeviceLabel_(userAgent);

  var sessionObj = {
    sessionId: sessionId,
    userId: clean_(user.USER_ID),
    email: clean_(user.EMAIL).toLowerCase(),
    name: clean_(user.NAME),
    role: clean_(user.ROLE),
    ip: clientIp,
    userAgent: userAgent,
    deviceLabel: deviceLabel,
    rememberMe: rememberMe,
    ttlSeconds: ttlSec,
    issuedAt: issuedAt,
    touchedAt: nowMs,
    expiresAt: expiresAt
  };

  var cache = CacheService.getScriptCache();
  cache.put("SESSION_" + token, JSON.stringify(sessionObj), ttlSec);

  var reg = readSessionRegistry_();
  reg[sessionId] = Object.assign({ token: token }, sessionObj);
  writeSessionRegistry_(reg);

  return token;
}

function revokeUserSessions_(userId, keepSessionId) {
  var uid = clean_(userId);
  var keepSid = clean_(keepSessionId);
  if (!uid) return { revokedCount: 0, revokedSessionIds: [] };
  var cache = CacheService.getScriptCache();
  var reg = readSessionRegistry_();
  var revokedIds = [];
  Object.keys(reg).forEach(function(sid) {
    var rec = reg[sid];
    if (!rec || clean_(rec.userId) !== uid) return;
    if (keepSid && sid === keepSid) return;
    try { cache.remove("SESSION_" + rec.token); } catch (_e) {}
    delete reg[sid];
    revokedIds.push(sid);
  });
  if (revokedIds.length > 0) writeSessionRegistry_(reg);
  return { revokedCount: revokedIds.length, revokedSessionIds: revokedIds };
}

function getSessionContextByToken_(sessionToken) {
  var token = clean_(sessionToken);
  if (!token) return null;
  try {
    var raw = CacheService.getScriptCache().get("SESSION_" + token);
    if (!raw) return null;
    var sessionData = JSON.parse(raw);
    var nowMs = Date.now();
    var expMs = Date.parse(sessionData.expiresAt || "");
    if (!isNaN(expMs) && expMs <= nowMs) {
      CacheService.getScriptCache().remove("SESSION_" + token);
      if (sessionData.sessionId) {
        var regExp = readSessionRegistry_();
        if (regExp[sessionData.sessionId]) {
          delete regExp[sessionData.sessionId];
          writeSessionRegistry_(regExp);
        }
      }
      return null;
    }
    var user = findById_(DB.USERS, "USER_ID", sessionData.userId);
    if (!user || clean_(user.STATUS).toLowerCase() !== "active" ||
        !clean_(user.PASSWORD_HASH) || !clean_(user.PASSWORD_SALT)) {
      CacheService.getScriptCache().remove("SESSION_" + token);
      if (sessionData.sessionId) {
        var regDead = readSessionRegistry_();
        if (regDead[sessionData.sessionId]) {
          delete regDead[sessionData.sessionId];
          writeSessionRegistry_(regDead);
        }
      }
      return null;
    }
    var ttlSec = Number(sessionData.ttlSeconds) || (sessionData.rememberMe ? SESSION_TTL_REMEMBER_SECONDS : (Number(CONFIG.SESSION_TTL_SECONDS) || 21600));
    var lastTouch = Number(sessionData.touchedAt || 0);
    if (!lastTouch || (nowMs - lastTouch) >= SESSION_TOUCH_INTERVAL_MS) {
      sessionData.touchedAt = nowMs;
      sessionData.expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
      CacheService.getScriptCache().put("SESSION_" + token, JSON.stringify(sessionData), ttlSec);
      if (sessionData.sessionId) {
        var regTouch = readSessionRegistry_();
        if (regTouch[sessionData.sessionId]) {
          regTouch[sessionData.sessionId].touchedAt = nowMs;
          regTouch[sessionData.sessionId].expiresAt = sessionData.expiresAt;
          writeSessionRegistry_(regTouch);
        }
      }
    }
    return { user: user, session: sessionData };
  } catch (e) {
    return null;
  }
}

function getUserBySessionToken_(sessionToken) {
  var ctx = getSessionContextByToken_(sessionToken);
  return ctx ? ctx.user : null;
}

function findUserByEmailAnyStatus_(email) {
  var target = clean_(email).toLowerCase();
  if (!target) return null;
  var users = readObjects_(DB.USERS);
  for (var i = 0; i < users.length; i++) {
    if (clean_(users[i].EMAIL).toLowerCase() === target) {
      return users[i];
    }
  }
  return null;
}

function findActiveUserByEmail_(email) {
  var user = findUserByEmailAnyStatus_(email);
  return (user && clean_(user.STATUS).toLowerCase() === "active") ? user : null;
}

function sanitizeUserProfile_(user, settingsMap) {
  return {
    userId: clean_(user.USER_ID),
    email: clean_(user.EMAIL),
    name: clean_(user.NAME),
    role: clean_(user.ROLE),
    status: clean_(user.STATUS),
    scope: getUserScope_(user),
    hasPassword: clean_(user.PASSWORD_HASH) !== "",
    permissions: computeUserPermissions_(user, settingsMap)
  };
}

function listActiveOperatorSummaries_() {
  return readObjects_(DB.USERS)
    .filter(function(u) { return clean_(u.STATUS).toLowerCase() === "active"; })
    .map(function(u) {
      return {
        userId: clean_(u.USER_ID),
        name: clean_(u.NAME),
        email: clean_(u.EMAIL),
        role: clean_(u.ROLE),
        scope: getUserScope_(u)
      };
    });
}

function hasAnyActivePasswordUser_(users) {
  return (users || []).some(function(u) {
    return clean_(u.STATUS).toLowerCase() === "active" &&
      clean_(u.PASSWORD_HASH) !== "" &&
      clean_(u.PASSWORD_SALT) !== "";
  });
}

function getLoginFailCacheKey_(email) {
  return "LOGIN_FAIL_" + clean_(email).toLowerCase();
}

function getLoginFailCount_(email) {
  try {
    var raw = CacheService.getScriptCache().get(getLoginFailCacheKey_(email));
    return parseInt(raw, 10) || 0;
  } catch (e) {
    return 0;
  }
}

function recordLoginFailure_(email) {
  try {
    var count = getLoginFailCount_(email) + 1;
    CacheService.getScriptCache().put(getLoginFailCacheKey_(email), String(count), LOGIN_LOCKOUT_SECONDS);
    return count;
  } catch (e) {
    return 0;
  }
}

function clearLoginFailures_(email) {
  try {
    CacheService.getScriptCache().remove(getLoginFailCacheKey_(email));
  } catch (e) {}
}

function buildAuthenticatedAuthState_(user, sessionToken, settingsMap, authMethod, sessionMeta) {
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  var primaryKey = clean_(infra.PRIMARY_CLI_SETTING_KEY) || "CLI_SEED_PRIMARY_IMPORTED";
  var secondaryKey = clean_(infra.SECONDARY_CLI_SETTING_KEY) || "CLI_SEED_SECONDARY_IMPORTED";
  var hasLocalLoopSeed = (typeof getLocalLoopSeedCsvText_ === "function" && clean_(getLocalLoopSeedCsvText_()) !== "");
  var seedSchemaVer = (typeof LOCAL_LOOP_SEED_SCHEMA_VERSION !== "undefined") ? LOCAL_LOOP_SEED_SCHEMA_VERSION : "";
  var needsLocalLoopSeed = !isTrue_(settingsMap.LOCAL_LOOP_CSV_SEED_IMPORTED) ||
    (hasLocalLoopSeed && seedSchemaVer && clean_(settingsMap.LOCAL_LOOP_CSV_SEED_VERSION) !== seedSchemaVer);
  var hasRackMasterSeed = (typeof getRackMasterCatalogSeed_ === "function");
  var rackSeedVer = (typeof RACK_MASTER_SEED_VERSION !== "undefined") ? RACK_MASTER_SEED_VERSION : "";
  var needsRackMasterSync = hasRackMasterSeed &&
    (!isTrue_(settingsMap.RACK_MASTER_SEED_IMPORTED) ||
      (rackSeedVer && clean_(settingsMap.RACK_MASTER_SEED_VERSION) !== rackSeedVer));

  var sMeta = sessionMeta && typeof sessionMeta === "object" ? {
    sessionId: clean_(sessionMeta.sessionId),
    issuedAt: clean_(sessionMeta.issuedAt),
    expiresAt: clean_(sessionMeta.expiresAt),
    rememberMe: !!sessionMeta.rememberMe,
    ttlSeconds: Number(sessionMeta.ttlSeconds || CONFIG.SESSION_TTL_SECONDS),
    ip: clean_(sessionMeta.ip),
    deviceLabel: clean_(sessionMeta.deviceLabel)
  } : null;

  return {
    success: true,
    authenticated: true,
    authMethod: authMethod || "SESSION",
    sessionToken: clean_(sessionToken),
    sessionMeta: sMeta,
    needsBootstrap: false,
    user: sanitizeUserProfile_(user, settingsMap),
    operators: listActiveOperatorSummaries_(),
    bundlingNeedsSeed: !isTrue_(settingsMap.BUNDLING_SEED_IMPORTED) && readObjects_(DB.SITES).length === 0,
    localLoopNeedsSeed: needsLocalLoopSeed,
    rackMasterNeedsSync: needsRackMasterSync,
    cliSeedPrimaryNeedsSync: !isTrue_(settingsMap[primaryKey]),
    cliSeedSecondaryNeedsSync: !isTrue_(settingsMap[secondaryKey]),
    cliSeedPrimaryRegex: clean_(infra.PRIMARY_CLI_HOST_REGEX),
    cliSeedSecondaryRegex: clean_(infra.SECONDARY_CLI_HOST_REGEX),
    appVersion: CONFIG.APP_VERSION,
    sheetGroups: SHEET_COLUMN_GROUPS,
    sheetSchema: SHEET_COLUMNS_SCHEMA
  };
}

function apiGetAuthState(sessionToken) {
  ensureDatabaseInitialized_();
  var token = clean_(sessionToken);
  var ctx = getSessionContextByToken_(token);
  if (ctx && ctx.user) {
    return buildAuthenticatedAuthState_(ctx.user, token, getSettingsMap_(), "SESSION", ctx.session);
  }

  var users = readObjects_(DB.USERS);
  var hasPasswordUser = hasAnyActivePasswordUser_(users);
  var bootstrapEmail = "";
  var bootstrapName = "";

  if (!hasPasswordUser) {
    var existingSuper = users.find(function(u) {
      return clean_(u.STATUS).toLowerCase() === "active" && clean_(u.ROLE) === ROLES.SUPER_ADMIN;
    }) || null;
    bootstrapEmail = existingSuper
      ? clean_(existingSuper.EMAIL)
      : (getEffectiveDeployerEmailSafe_() || getGoogleActiveEmailSafe_() || "superadmin@company.local");
    bootstrapName = existingSuper ? (clean_(existingSuper.NAME) || "Super Admin") : "Super Admin";
  }

  return {
    authenticated: false,
    authMethod: "",
    sessionToken: "",
    needsBootstrap: !hasPasswordUser,
    bootstrapEmail: bootstrapEmail,
    bootstrapName: bootstrapName,
    user: null,
    appVersion: CONFIG.APP_VERSION
  };
}

function apiBootstrapSuperAdmin(payload) {
  payload = payload || {};
  ensureDatabaseInitialized_();

  return withLock_(function() {
    var users = readObjects_(DB.USERS);
    if (hasAnyActivePasswordUser_(users)) {
      throw new Error("Portal login sudah aktif. Silakan login menggunakan akun Super Admin yang terdaftar.");
    }

    var email = clean_(payload.email).toLowerCase();
    var name = clean_(payload.name) || "Super Admin";
    var password = String(payload.password || "");

    if (!isValidLoginIdentifier_(email)) throw new Error("Username atau email Super Admin tidak valid.");
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error("Password minimal " + MIN_PASSWORD_LENGTH + " karakter.");
    if (payload.confirmPassword !== undefined && password !== String(payload.confirmPassword)) {
      throw new Error("Konfirmasi password tidak cocok.");
    }

    var salt = generateSalt_();
    var hash = hashPassword_(password, salt);
    var now = new Date();

    var target = users.find(function(u) {
      return clean_(u.EMAIL).toLowerCase() === email;
    }) || users.find(function(u) {
      return clean_(u.STATUS).toLowerCase() === "active" &&
        clean_(u.ROLE) === ROLES.SUPER_ADMIN &&
        !clean_(u.PASSWORD_HASH) &&
        clean_(u.EMAIL).toLowerCase() === "superadmin@company.local";
    }) || null;

    var userId = "";
    if (target) {
      target.EMAIL = email;
      target.NAME = name;
      target.ROLE = ROLES.SUPER_ADMIN;
      target.STATUS = "Active";
      target.PASSWORD_SALT = salt;
      target.PASSWORD_HASH = hash;
      target.LAST_LOGIN_AT = now;
      target.UPDATED_AT = now;
      writeObject_(DB.USERS, target._row, target);
      userId = clean_(target.USER_ID);
    } else {
      userId = generateSequentialId_("USR", users, "USER_ID", 3);
      target = {
        USER_ID: userId,
        EMAIL: email,
        NAME: name,
        ROLE: ROLES.SUPER_ADMIN,
        STATUS: "Active",
        PASSWORD_HASH: hash,
        PASSWORD_SALT: salt,
        PERMISSIONS_JSON: "",
        LAST_LOGIN_AT: now,
        CREATED_AT: now,
        UPDATED_AT: now
      };
      appendObject_(DB.USERS, target);
    }

    clearLoginFailures_(email);
    var activeUser = findActiveUserByEmail_(email) || target;
    var token = createSessionForUser_(activeUser, {
      clientIp: payload.clientIp || "",
      userAgent: payload.userAgent || ""
    });
    var bootCtx = getSessionContextByToken_(token);
    logAction_(email, "BOOTSTRAP", "AUTH", userId, "Aktivasi awal portal login Super Admin (" + email + ").");

    var res = buildAuthenticatedAuthState_(activeUser, token, getSettingsMap_(), "BOOTSTRAP", bootCtx ? bootCtx.session : null);
    res.message = "Portal login berhasil diaktifkan. Selamat datang, " + name + ".";
    return res;
  });
}

function apiLogin(email, password, loginOpts) {
  ensureDatabaseInitialized_();
  loginOpts = loginOpts && typeof loginOpts === "object" ? loginOpts : {};
  var cleanEmail = clean_(email).toLowerCase();
  var rawPassword = String(password || "");

  if (!isValidLoginIdentifier_(cleanEmail)) {
    throw new Error("Format username atau email tidak valid.");
  }
  if (!rawPassword) {
    throw new Error("Password wajib diisi.");
  }

  return withLock_(function() {
    if (getLoginFailCount_(cleanEmail) >= LOGIN_MAX_FAILED_ATTEMPTS) {
      throw new Error("Terlalu banyak percobaan login gagal. Coba lagi dalam beberapa menit.");
    }

    var user = findUserByEmailAnyStatus_(cleanEmail);
    if (!user) {
      recordLoginFailure_(cleanEmail);
      throw new Error("Username/email atau password salah.");
    }

    if (clean_(user.STATUS).toLowerCase() !== "active") {
      throw new Error("Akun Anda berstatus Inactive. Hubungi Super Admin.");
    }

    if (!clean_(user.PASSWORD_HASH) || !clean_(user.PASSWORD_SALT)) {
      throw new Error("Akun ini belum memiliki password. Hubungi Super Admin untuk mengatur password di menu Users.");
    }

    if (!verifyPassword_(rawPassword, user.PASSWORD_SALT, user.PASSWORD_HASH)) {
      var attempts = recordLoginFailure_(cleanEmail);
      var remaining = LOGIN_MAX_FAILED_ATTEMPTS - attempts;
      if (remaining > 0) {
        throw new Error("Username/email atau password salah.");
      }
      throw new Error("Terlalu banyak percobaan login gagal. Coba lagi dalam beberapa menit.");
    }

    clearLoginFailures_(cleanEmail);
    user.LAST_LOGIN_AT = new Date();
    user.UPDATED_AT = new Date();
    if (user._row) writeObject_(DB.USERS, user._row, user);

    var token = createSessionForUser_(user, loginOpts);
    var loginCtx = getSessionContextByToken_(token);
    var sMeta = loginCtx ? loginCtx.session : null;
    var envNote = sMeta ? (" · " + sMeta.deviceLabel + (sMeta.ip ? (" · IP " + sMeta.ip) : "") + (sMeta.rememberMe ? " · Ingat Saya 7h" : "")) : "";
    logAction_(cleanEmail, "LOGIN", "AUTH", clean_(user.USER_ID), "Login berhasil sebagai " + clean_(user.ROLE) + envNote + ".");

    var res = buildAuthenticatedAuthState_(user, token, getSettingsMap_(), "SESSION", sMeta);
    res.message = "Login berhasil. Selamat datang, " + (clean_(user.NAME) || cleanEmail) + ".";
    return res;
  });
}

function apiChangePassword(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "");
  var curCtx = getSessionContextByToken_(sessionToken);
  var curSid = curCtx && curCtx.session ? clean_(curCtx.session.sessionId) : "";
  payload = payload || {};

  var currentPassword = String(payload.currentPassword || "");
  var newPassword = String(payload.newPassword || "");
  var confirmPassword = payload.confirmPassword !== undefined ? String(payload.confirmPassword) : newPassword;

  if (!currentPassword) throw new Error("Password saat ini wajib diisi.");
  if (newPassword.length < MIN_PASSWORD_LENGTH) throw new Error("Password baru minimal " + MIN_PASSWORD_LENGTH + " karakter.");
  if (newPassword !== confirmPassword) throw new Error("Konfirmasi password baru tidak cocok.");

  return withLock_(function() {
    var existing = findById_(DB.USERS, "USER_ID", clean_(auth.user.USER_ID));
    if (!existing) throw new Error("Akun pengguna tidak ditemukan.");

    if (!verifyPassword_(currentPassword, existing.PASSWORD_SALT, existing.PASSWORD_HASH)) {
      throw new Error("Password saat ini salah.");
    }
    if (currentPassword === newPassword) {
      throw new Error("Password baru tidak boleh sama dengan password saat ini.");
    }

    var newSalt = generateSalt_();
    existing.PASSWORD_SALT = newSalt;
    existing.PASSWORD_HASH = hashPassword_(newPassword, newSalt);
    existing.UPDATED_AT = new Date();
    writeObject_(DB.USERS, existing._row, existing);

    // Otomatis cabut seluruh sesi perangkat lain milik pengguna ini demi keamanan
    var rev = revokeUserSessions_(existing.USER_ID, curSid);
    logAction_(auth.actor, "CHANGE_PASSWORD", "USER", clean_(existing.USER_ID),
      "Pengguna mengubah password akun sendiri" + (rev.revokedCount > 0 ? (" (" + rev.revokedCount + " sesi perangkat lain dicabut otomatis).") : "."));
    return {
      success: true,
      revokedOtherSessions: rev.revokedCount,
      revokedSessionIds: rev.revokedSessionIds,
      message: "Password akun berhasil diperbarui" + (rev.revokedCount > 0 ? (" (" + rev.revokedCount + " sesi perangkat lain otomatis keluar).") : ".")
    };
  });
}

function apiSwitchOperator() {
  throw new Error("Ganti operator tanpa password dinonaktifkan. Silakan Logout dan login dengan akun tujuan.");
}

function apiLogout(sessionToken) {
  var token = clean_(sessionToken);
  if (token) {
    try {
      var ctx = getSessionContextByToken_(token);
      if (ctx && ctx.user) {
        logAction_(clean_(ctx.user.EMAIL) || clean_(ctx.user.NAME), "LOGOUT", "AUTH", clean_(ctx.user.USER_ID), "Logout dari portal WizeHub.");
      }
      if (ctx && ctx.session && ctx.session.sessionId) {
        var reg = readSessionRegistry_();
        if (reg[ctx.session.sessionId]) {
          delete reg[ctx.session.sessionId];
          writeSessionRegistry_(reg);
        }
      }
      CacheService.getScriptCache().remove("SESSION_" + token);
    } catch (e) {}
  }
  var needsBoot = !hasAnyActivePasswordUser_(readObjects_(DB.USERS));
  return {
    success: true,
    authenticated: false,
    needsBootstrap: needsBoot,
    sessionToken: "",
    user: null,
    message: "Anda telah keluar dari sistem."
  };
}

function apiExtendSession(sessionToken) {
  var ctx = getSessionContextByToken_(sessionToken);
  if (!ctx || !ctx.user || !ctx.session) {
    throw new Error("Sesi tidak valid atau telah berakhir. Silakan login kembali.");
  }
  var token = clean_(sessionToken);
  var nowMs = Date.now();
  var ttlSec = Number(ctx.session.ttlSeconds) || (ctx.session.rememberMe ? SESSION_TTL_REMEMBER_SECONDS : (Number(CONFIG.SESSION_TTL_SECONDS) || 21600));
  ctx.session.touchedAt = nowMs;
  ctx.session.expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
  CacheService.getScriptCache().put("SESSION_" + token, JSON.stringify(ctx.session), ttlSec);
  if (ctx.session.sessionId) {
    var reg = readSessionRegistry_();
    if (reg[ctx.session.sessionId]) {
      reg[ctx.session.sessionId].touchedAt = nowMs;
      reg[ctx.session.sessionId].expiresAt = ctx.session.expiresAt;
      writeSessionRegistry_(reg);
    }
  }
  return {
    success: true,
    sessionMeta: {
      sessionId: clean_(ctx.session.sessionId),
      issuedAt: clean_(ctx.session.issuedAt),
      expiresAt: clean_(ctx.session.expiresAt),
      rememberMe: !!ctx.session.rememberMe,
      ttlSeconds: ttlSec,
      ip: clean_(ctx.session.ip),
      deviceLabel: clean_(ctx.session.deviceLabel)
    },
    message: "Sesi login berhasil diperpanjang."
  };
}

function apiGetActiveSessions(sessionToken, opts) {
  var auth = requireAuth_(sessionToken, "");
  opts = opts && typeof opts === "object" ? opts : {};
  var curCtx = getSessionContextByToken_(sessionToken);
  var curSid = curCtx && curCtx.session ? clean_(curCtx.session.sessionId) : "";
  var canManageAll = !!auth.permissions["user:manage"];
  var ownOnly = isTrue_(opts.ownOnly) || !canManageAll;
  var filterUserId = clean_(opts.userId);
  var reg = readSessionRegistry_();
  var nowMs = Date.now();

  var list = [];
  Object.keys(reg).forEach(function(sid) {
    var rec = reg[sid];
    if (!rec || !rec.userId) return;
    if (ownOnly && clean_(rec.userId) !== clean_(auth.user.USER_ID)) return;
    if (!ownOnly && filterUserId && clean_(rec.userId) !== filterUserId) return;
    var expMs = Date.parse(rec.expiresAt || "");
    if (!isNaN(expMs) && expMs <= nowMs) return;
    // Pastikan raw token TIDAK PERNAH dikirim ke frontend/API
    list.push({
      sessionId: sid,
      userId: clean_(rec.userId),
      email: clean_(rec.email),
      name: clean_(rec.name) || clean_(rec.email),
      role: clean_(rec.role),
      ip: clean_(rec.ip) || "—",
      deviceLabel: clean_(rec.deviceLabel) || "Browser Web",
      rememberMe: !!rec.rememberMe,
      issuedAt: clean_(rec.issuedAt),
      lastActiveAt: rec.touchedAt ? new Date(Number(rec.touchedAt)).toISOString() : clean_(rec.issuedAt),
      expiresAt: clean_(rec.expiresAt),
      isCurrent: sid === curSid
    });
  });

  list.sort(function(a, b) {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return String(b.lastActiveAt).localeCompare(String(a.lastActiveAt));
  });

  return {
    success: true,
    isAdminView: !ownOnly,
    currentSessionId: curSid,
    totalActive: list.length,
    sessions: list
  };
}

function apiRevokeSession(sessionToken, targetSessionId) {
  var auth = requireAuth_(sessionToken, "");
  var sid = clean_(targetSessionId);
  if (!sid) throw new Error("Session ID wajib diisi.");
  var curCtx = getSessionContextByToken_(sessionToken);
  var curSid = curCtx && curCtx.session ? clean_(curCtx.session.sessionId) : "";
  var canManageAll = !!auth.permissions["user:manage"];

  return withLock_(function() {
    var reg = readSessionRegistry_();
    var rec = reg[sid];
    if (!rec) throw new Error("Sesi tidak ditemukan atau sudah berakhir.");
    var isOwn = clean_(rec.userId) === clean_(auth.user.USER_ID);
    if (!isOwn && !canManageAll) {
      throw new Error("Akses ditolak: Anda hanya dapat memutus sesi milik Anda sendiri.");
    }
    if (sid === curSid) {
      throw new Error("Gunakan tombol Keluar untuk mengakhiri sesi yang sedang Anda gunakan.");
    }
    try { CacheService.getScriptCache().remove("SESSION_" + rec.token); } catch (_e) {}
    delete reg[sid];
    writeSessionRegistry_(reg);
    logAction_(auth.actor, "REVOKE", "AUTH", clean_(rec.userId),
      "Memutus paksa sesi " + sid + " milik " + clean_(rec.email) + " (" + (clean_(rec.deviceLabel) || "Browser") + (rec.ip ? (" · IP " + rec.ip) : "") + ").");
    return {
      success: true,
      revokedSessionId: sid,
      targetUserId: clean_(rec.userId),
      message: "Sesi " + sid + " (" + clean_(rec.email) + ") berhasil diputus."
    };
  });
}

function apiRevokeAllUserSessions(sessionToken, targetUserId, keepCurrent) {
  var auth = requireAuth_(sessionToken, "");
  var curCtx = getSessionContextByToken_(sessionToken);
  var curSid = curCtx && curCtx.session ? clean_(curCtx.session.sessionId) : "";
  var canManageAll = !!auth.permissions["user:manage"];
  var uid = clean_(targetUserId) || clean_(auth.user.USER_ID);
  var isSelf = uid === clean_(auth.user.USER_ID);
  if (!isSelf && !canManageAll) {
    throw new Error("Akses ditolak: hanya Super Admin yang dapat memutus sesi pengguna lain.");
  }
  var keepSid = (isSelf && keepCurrent !== false) ? curSid : "";
  return withLock_(function() {
    var rev = revokeUserSessions_(uid, keepSid);
    logAction_(auth.actor, "REVOKE", "AUTH", uid,
      "Memutus " + rev.revokedCount + " sesi aktif untuk user " + uid + (keepSid ? " (mempertahankan sesi saat ini)." : " (semua perangkat)."));
    return {
      success: true,
      targetUserId: uid,
      revokedCount: rev.revokedCount,
      revokedSessionIds: rev.revokedSessionIds,
      message: rev.revokedCount > 0
        ? (rev.revokedCount + " sesi aktif berhasil diputus.")
        : "Tidak ada sesi aktif lain untuk diputus."
    };
  });
}

function requireAuth_(sessionToken, permissionKey) {
  var user = getUserBySessionToken_(sessionToken);
  if (!user) {
    throw new Error("Sesi tidak valid atau telah berakhir. Silakan login kembali.");
  }

  var settingsMap = getSettingsMap_();
  var permissions = computeUserPermissions_(user, settingsMap);
  if (permissionKey && !permissions[permissionKey]) {
    throw new Error("Akses ditolak: role Anda (" + user.ROLE + ") tidak memiliki izin untuk operasi ini (" + permissionKey + ").");
  }

  return {
    user: user,
    actor: clean_(user.EMAIL) || clean_(user.NAME) || "USER",
    role: clean_(user.ROLE),
    scope: getUserScope_(user),
    permissions: permissions,
    settings: settingsMap
  };
}

function canUserAccessCustomer_(auth, customer) {
  if (!auth || !customer) return false;
  if (auth.role !== ROLES.STAFF || auth.scope !== "assigned") return true;
  var assigned = clean_(customer.ASSIGNED_STAFF).toLowerCase();
  var email = clean_(auth.user.EMAIL).toLowerCase();
  var name = clean_(auth.user.NAME).toLowerCase();
  return assigned === email || assigned === name;
}

function maskSwitchForAuth_(auth, sw) {
  var copy = toClientObject_(sw);
  var canViewMgmt = !!(auth && auth.permissions && auth.permissions["sensitive:view_mgmt_ip"]);
  var rawV3 = parseJsonSafe_(copy.SNMP_V3_CONFIG_JSON, null);
  if (rawV3 && typeof rawV3 === "object" && clean_(rawV3.username)) {
    copy.SNMP_V3_SUMMARY = {
      username: canViewMgmt ? clean_(rawV3.username) : "Restricted",
      securityLevel: clean_(rawV3.securityLevel) || "authPriv",
      authProtocol: clean_(rawV3.authProtocol) || "SHA",
      privProtocol: clean_(rawV3.privProtocol) || "AES",
      contextName: canViewMgmt ? clean_(rawV3.contextName) : "",
      hasAuthPassword: !!clean_(rawV3.authPassword),
      hasPrivPassword: !!clean_(rawV3.privPassword)
    };
  } else {
    copy.SNMP_V3_SUMMARY = null;
  }
  // Never expose plaintext SNMPv3 passwords to any frontend/client payload
  delete copy.SNMP_V3_CONFIG_JSON;
  if (!canViewMgmt) {
    copy.MANAGEMENT_IP = copy.MANAGEMENT_IP ? "Restricted" : "";
    copy.SNMP_COMMUNITY = copy.SNMP_COMMUNITY ? "Restricted" : "";
  }
  return copy;
}
