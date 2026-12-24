/******************************************************
 * USERSERVICE.JS
 * Manajemen pengguna dan hak akses (Super Admin only).
 ******************************************************/

function apiGetUsers(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var canManage = !!auth.permissions["user:manage"];
  var users = readObjects_(DB.USERS);

  if (!canManage) {
    // Non-Super Admin only receives active assignee directory (no hashes/permissions).
    return users
      .filter(function(u) { return clean_(u.STATUS).toLowerCase() === "active"; })
      .map(function(u) {
        return {
          USER_ID: clean_(u.USER_ID),
          NAME: clean_(u.NAME),
          EMAIL: clean_(u.EMAIL),
          ROLE: clean_(u.ROLE),
          STATUS: clean_(u.STATUS)
        };
      });
  }

  return users.map(function(u) {
    return {
      USER_ID: clean_(u.USER_ID),
      EMAIL: clean_(u.EMAIL),
      NAME: clean_(u.NAME),
      ROLE: clean_(u.ROLE),
      STATUS: clean_(u.STATUS),
      PERMISSIONS_JSON: clean_(u.PERMISSIONS_JSON),
      HAS_PASSWORD: clean_(u.PASSWORD_HASH) !== "",
      LAST_LOGIN_AT: u.LAST_LOGIN_AT instanceof Date ? u.LAST_LOGIN_AT.toISOString() : clean_(u.LAST_LOGIN_AT),
      CREATED_AT: u.CREATED_AT instanceof Date ? u.CREATED_AT.toISOString() : clean_(u.CREATED_AT)
    };
  });
}

function apiSaveUser(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "user:manage");
  payload = payload || {};

  return withLock_(function() {
    var userId = clean_(payload.userId);
    var email = clean_(payload.email).toLowerCase();
    var name = clean_(payload.name);
    var role = clean_(payload.role);
    var status = clean_(payload.status) || "Active";
    var password = String(payload.password || "");
    var permissionsObj = payload.permissionsObj && typeof payload.permissionsObj === "object"
      ? payload.permissionsObj
      : parseJsonSafe_(payload.permissionsJson, null);

    if (!isValidLoginIdentifier_(email)) throw new Error("Username atau email pengguna tidak valid.");
    if (!name) throw new Error("Nama pengguna wajib diisi.");
    if ([ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.STAFF, ROLES.VIEWER].indexOf(role) === -1) {
      throw new Error("Role tidak valid.");
    }

    var users = readObjects_(DB.USERS);
    var duplicate = users.find(function(u) {
      return clean_(u.EMAIL).toLowerCase() === email && clean_(u.USER_ID) !== userId;
    });
    if (duplicate) {
      throw new Error("Email sudah digunakan oleh pengguna lain (" + duplicate.USER_ID + ").");
    }

    var now = new Date();
    var permJson = permissionsObj ? JSON.stringify(permissionsObj) : "";

    if (userId) {
      var existing = findById_(DB.USERS, "USER_ID", userId);
      if (!existing) throw new Error("Pengguna tidak ditemukan.");

      if (clean_(existing.USER_ID) === clean_(auth.user.USER_ID) && status.toLowerCase() !== "active") {
        throw new Error("Anda tidak dapat menonaktifkan akun Anda sendiri.");
      }

      var prevRole = clean_(existing.ROLE);
      var prevStatus = clean_(existing.STATUS).toLowerCase();
      existing.EMAIL = email;
      existing.NAME = name;
      existing.ROLE = role;
      existing.STATUS = status;
      existing.PERMISSIONS_JSON = permJson;
      existing.UPDATED_AT = now;

      var minPwLen = (typeof MIN_PASSWORD_LENGTH !== "undefined") ? MIN_PASSWORD_LENGTH : 4;
      var passwordChanged = false;
      if (password) {
        if (password.length < minPwLen) throw new Error("Password minimal " + minPwLen + " karakter.");
        var newSalt = generateSalt_();
        existing.PASSWORD_SALT = newSalt;
        existing.PASSWORD_HASH = hashPassword_(password, newSalt);
        if (typeof clearLoginFailures_ === "function") clearLoginFailures_(email);
        passwordChanged = true;
      }

      writeObject_(DB.USERS, existing._row, existing);

      // Auto-revoke sesi lama bila password di-reset, role berubah, atau akun dinonaktifkan
      var revokedCount = 0;
      var roleChanged = prevRole !== role;
      var becameInactive = status.toLowerCase() !== "active" && prevStatus === "active";
      if ((passwordChanged || roleChanged || becameInactive) && typeof revokeUserSessions_ === "function") {
        var isSelfEdit = clean_(existing.USER_ID) === clean_(auth.user.USER_ID);
        var curCtx = (isSelfEdit && typeof getSessionContextByToken_ === "function") ? getSessionContextByToken_(sessionToken) : null;
        var keepSid = (isSelfEdit && !becameInactive && curCtx && curCtx.session) ? clean_(curCtx.session.sessionId) : "";
        var revRes = revokeUserSessions_(userId, keepSid);
        revokedCount = revRes.revokedCount || 0;
      }

      logAction_(auth.actor, "UPDATE", "USER", userId, "Memperbarui pengguna " + email + " (" + role + ", " + status + ")" + (revokedCount > 0 ? (" · " + revokedCount + " sesi lama dicabut.") : ""));
      return {
        success: true,
        userId: userId,
        revokedSessions: revokedCount,
        message: "Data pengguna berhasil diperbarui" + (revokedCount > 0 ? (" (" + revokedCount + " sesi aktif lama otomatis dicabut).") : ".")
      };
    } else {
      var minPwNew = (typeof MIN_PASSWORD_LENGTH !== "undefined") ? MIN_PASSWORD_LENGTH : 4;
      if (password.length < minPwNew) {
        throw new Error("Password minimal " + minPwNew + " karakter wajib diisi untuk pengguna baru.");
      }
      var newId = generateSequentialId_("USR", users, "USER_ID", 3);
      var salt = generateSalt_();
      var hash = hashPassword_(password, salt);

      appendObject_(DB.USERS, {
        USER_ID: newId,
        EMAIL: email,
        NAME: name,
        ROLE: role,
        STATUS: status,
        PASSWORD_HASH: hash,
        PASSWORD_SALT: salt,
        PERMISSIONS_JSON: permJson,
        LAST_LOGIN_AT: "",
        CREATED_AT: now,
        UPDATED_AT: now
      });

      logAction_(auth.actor, "CREATE", "USER", newId, "Menambahkan pengguna " + email + " (" + role + ")");
      return { success: true, userId: newId, message: "Pengguna baru berhasil ditambahkan." };
    }
  });
}
