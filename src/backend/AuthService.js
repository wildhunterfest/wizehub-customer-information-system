/******************************************************
 * AUTHSERVICE.JS
 * Akses Langsung Tanpa Password (Auto Default / Google SSO)
 * serta Penggantian Operator Aktif & RBAC.
 ******************************************************/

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
        // Viewer cannot be escalated to permanent delete, Super Admin stays super.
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

function createSessionForUser_(user) {
  var token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").substring(0, 12);
  var cache = CacheService.getScriptCache();
  cache.put("SESSION_" + token, JSON.stringify({
    userId: clean_(user.USER_ID),
    email: clean_(user.EMAIL).toLowerCase(),
    role: clean_(user.ROLE),
    issuedAt: new Date().toISOString()
  }), CONFIG.SESSION_TTL_SECONDS);
  return token;
}

function getUserBySessionToken_(sessionToken) {
  var token = clean_(sessionToken);
  if (!token) return null;
  try {
    var raw = CacheService.getScriptCache().get("SESSION_" + token);
    if (!raw) return null;
    var sessionData = JSON.parse(raw);
    var user = findById_(DB.USERS, "USER_ID", sessionData.userId);
    if (!user || clean_(user.STATUS).toLowerCase() !== "active") return null;
    // Extend rolling session TTL.
    CacheService.getScriptCache().put("SESSION_" + token, raw, CONFIG.SESSION_TTL_SECONDS);
    return user;
  } catch (e) {
    return null;
  }
}

function findActiveUserByEmail_(email) {
  var target = clean_(email).toLowerCase();
  if (!target) return null;
  var users = readObjects_(DB.USERS);
  for (var i = 0; i < users.length; i++) {
    if (clean_(users[i].EMAIL).toLowerCase() === target &&
        clean_(users[i].STATUS).toLowerCase() === "active") {
      return users[i];
    }
  }
  return null;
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

function getDefaultActiveUser_() {
  var users = readObjects_(DB.USERS);
  var activeUsers = users.filter(function(u) {
    return clean_(u.STATUS).toLowerCase() === "active";
  });

  if (activeUsers.length > 0) {
    var superAdmin = activeUsers.find(function(u) {
      return clean_(u.ROLE) === ROLES.SUPER_ADMIN;
    });
    return superAdmin || activeUsers[0];
  }

  // Fallback jika seluruh row di USERS kosong atau inactive: buat Super Admin default otomatis.
  var ownerEmail = getEffectiveDeployerEmailSafe_() || getGoogleActiveEmailSafe_() || "superadmin@company.local";
  var now = new Date();
  var fallbackUser = {
    USER_ID: generateSequentialId_("USR", users, "USER_ID", 3),
    EMAIL: ownerEmail,
    NAME: "Super Admin",
    ROLE: ROLES.SUPER_ADMIN,
    STATUS: "Active",
    PASSWORD_HASH: "",
    PASSWORD_SALT: "",
    PERMISSIONS_JSON: "",
    LAST_LOGIN_AT: now,
    CREATED_AT: now,
    UPDATED_AT: now
  };
  appendObject_(DB.USERS, fallbackUser);
  return findActiveUserByEmail_(ownerEmail) || fallbackUser;
}

function resolveCurrentUser_(sessionToken) {
  var token = clean_(sessionToken);
  var user = getUserBySessionToken_(token);
  if (user) {
    return { user: user, authMethod: "SESSION", sessionToken: token };
  }

  var googleEmail = getGoogleActiveEmailSafe_();
  if (googleEmail) {
    var ssoUser = findActiveUserByEmail_(googleEmail);
    if (ssoUser) {
      return {
        user: ssoUser,
        authMethod: "GOOGLE_SSO",
        sessionToken: createSessionForUser_(ssoUser)
      };
    }
  }

  var defaultUser = getDefaultActiveUser_();
  return {
    user: defaultUser,
    authMethod: "AUTO_DEFAULT",
    sessionToken: createSessionForUser_(defaultUser)
  };
}

function apiGetAuthState(sessionToken) {
  ensureDatabaseInitialized_();
  var settingsMap = getSettingsMap_();
  var resolved = resolveCurrentUser_(sessionToken);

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

  return {
    authenticated: true,
    authMethod: resolved.authMethod,
    sessionToken: resolved.sessionToken,
    googleEmail: getGoogleActiveEmailSafe_(),
    needsBootstrap: false,
    user: sanitizeUserProfile_(resolved.user, settingsMap),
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

function apiSwitchOperator(sessionToken, targetUserIdOrEmail) {
  ensureDatabaseInitialized_();
  var previous = getUserBySessionToken_(sessionToken);
  var targetKey = clean_(targetUserIdOrEmail).toLowerCase();
  var settingsMap = getSettingsMap_();

  return withLock_(function() {
    var target = null;
    if (!targetKey) {
      target = getDefaultActiveUser_();
    } else {
      var users = readObjects_(DB.USERS);
      target = users.find(function(u) {
        return clean_(u.STATUS).toLowerCase() === "active" &&
          (clean_(u.USER_ID).toLowerCase() === targetKey || clean_(u.EMAIL).toLowerCase() === targetKey);
      }) || null;
    }

    if (!target) {
      throw new Error("Operator tidak ditemukan atau berstatus Inactive.");
    }

    target.LAST_LOGIN_AT = new Date();
    if (target._row) writeObject_(DB.USERS, target._row, target);

    var token = createSessionForUser_(target);
    var prevActor = previous ? clean_(previous.EMAIL || previous.NAME) : "SYSTEM";
    logAction_(
      clean_(target.EMAIL) || clean_(target.NAME) || "OPERATOR",
      "SWITCH_OPERATOR",
      "AUTH",
      clean_(target.USER_ID),
      "Operator aktif diganti dari " + prevActor + " ke " + clean_(target.EMAIL || target.NAME) + " (" + clean_(target.ROLE) + ")."
    );

    return {
      success: true,
      sessionToken: token,
      user: sanitizeUserProfile_(target, settingsMap),
      operators: listActiveOperatorSummaries_(),
      message: "Operator aktif diganti ke " + clean_(target.NAME || target.EMAIL) + " (" + clean_(target.ROLE) + ")."
    };
  });
}

function apiLogout(sessionToken) {
  var token = clean_(sessionToken);
  if (token) {
    try {
      CacheService.getScriptCache().remove("SESSION_" + token);
    } catch (e) {}
  }
  var defaultUser = getDefaultActiveUser_();
  var newToken = createSessionForUser_(defaultUser);
  return {
    success: true,
    sessionToken: newToken,
    user: sanitizeUserProfile_(defaultUser, getSettingsMap_())
  };
}

function requireAuth_(sessionToken, permissionKey) {
  var settingsMap = getSettingsMap_();
  var resolved = resolveCurrentUser_(sessionToken);
  var user = resolved.user;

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
  if (!auth || !auth.permissions["sensitive:view_mgmt_ip"]) {
    copy.MANAGEMENT_IP = copy.MANAGEMENT_IP ? "Restricted" : "";
  }
  return copy;
}
