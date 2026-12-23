/******************************************************
 * NOTIFICATIONSERVICE.JS
 * In-app Notification Center, Retention Pruning & Email Digest terjadwal.
 ******************************************************/

var NOTIFICATION_RETENTION_LIMIT = 1500;

function trimNotificationsRetention_(force) {
  try {
    var all = readObjects_(DB.NOTIFICATIONS, true);
    var threshold = force ? NOTIFICATION_RETENTION_LIMIT : (NOTIFICATION_RETENTION_LIMIT + 50);
    if (all.length <= threshold) return 0;
    var overflow = all.length - NOTIFICATION_RETENTION_LIMIT;
    // Prioritaskan hapus notifikasi yang sudah dibaca (terlama dulu), baru unread terlama
    var ranked = all.slice().sort(function(a, b) {
      var ra = isTrue_(a.IS_READ) ? 0 : 1;
      var rb = isTrue_(b.IS_READ) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return new Date(a.CREATED_AT || 0).getTime() - new Date(b.CREATED_AT || 0).getTime();
    });
    var toDelete = ranked.slice(0, overflow).sort(function(a, b) { return b._row - a._row; });
    var sheet = getSheet_(DB.NOTIFICATIONS);
    toDelete.forEach(function(r) {
      if (r._row) sheet.deleteRow(r._row);
    });
    invalidateSheetCache_(DB.NOTIFICATIONS);
    return toDelete.length;
  } catch (_e) {
    return 0;
  }
}

function createNotification_(targetUserOrRole, issueOrEventId, title, message, entityType, targetRecordId) {
  try {
    var existing = readObjects_(DB.NOTIFICATIONS);
    var nextSeq = 0;
    existing.forEach(function(n) {
      var m = clean_(n.NOTIFICATION_ID).match(/^NTF-(\d+)$/i);
      if (m) nextSeq = Math.max(nextSeq, parseInt(m[1], 10));
    });
    nextSeq++;
    var numStr = String(nextSeq);
    while (numStr.length < 4) numStr = "0" + numStr;
    appendObject_(DB.NOTIFICATIONS, {
      NOTIFICATION_ID: "NTF-" + numStr,
      USER_ID: clean_(targetUserOrRole) || "admin",
      RELATED_ISSUE_ID: clean_(issueOrEventId) || clean_(entityType),
      TITLE: clean_(title),
      MESSAGE: clean_(message),
      TARGET_RECORD_ID: clean_(targetRecordId),
      IS_READ: false,
      CREATED_AT: new Date()
    });
    if (existing.length + 1 > NOTIFICATION_RETENTION_LIMIT + 50) {
      trimNotificationsRetention_(false);
    }
    return true;
  } catch (_e) {
    return false;
  }
}

function apiGetNotifications(sessionToken, unreadOnly) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var targetEmail = clean_(auth.user.EMAIL).toLowerCase();
  var targetId = clean_(auth.user.USER_ID);
  var isAdminRole = auth.role === ROLES.SUPER_ADMIN || auth.role === ROLES.ADMIN;

  var items = readObjects_(DB.NOTIFICATIONS).filter(function(n) {
    var uid = clean_(n.USER_ID).toLowerCase();
    if (uid === targetEmail || uid === targetId.toLowerCase()) return true;
    if (isAdminRole && uid === "admin") return true;
    return false;
  });

  if (isTrue_(unreadOnly)) {
    items = items.filter(function(n) { return !isTrue_(n.IS_READ); });
  }

  items.sort(function(a, b) {
    return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
  });

  return items.slice(0, 60).map(toClientObject_);
}

function apiMarkNotificationRead(sessionToken, notificationId) {
  requireAuth_(sessionToken, "customer:view");
  return withLock_(function() {
    var item = findById_(DB.NOTIFICATIONS, "NOTIFICATION_ID", notificationId);
    if (!item) throw new Error("Notifikasi tidak ditemukan.");
    if (!isTrue_(item.IS_READ)) {
      item.IS_READ = true;
      writeObject_(DB.NOTIFICATIONS, item._row, item);
    }
    return { success: true };
  });
}

function apiMarkAllNotificationsRead(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:view");
  return withLock_(function() {
    var targetEmail = clean_(auth.user.EMAIL).toLowerCase();
    var targetId = clean_(auth.user.USER_ID).toLowerCase();
    var isAdminRole = auth.role === ROLES.SUPER_ADMIN || auth.role === ROLES.ADMIN;

    var updates = [];
    readObjects_(DB.NOTIFICATIONS).forEach(function(n) {
      if (isTrue_(n.IS_READ)) return;
      var uid = clean_(n.USER_ID).toLowerCase();
      if (uid === targetEmail || uid === targetId || (isAdminRole && uid === "admin")) {
        n.IS_READ = true;
        updates.push(n);
      }
    });

    if (updates.length > 0) {
      writeObjectsBatch_(DB.NOTIFICATIONS, updates);
    }
    return { success: true, count: updates.length };
  });
}

function sendDailyEmailDigestInternal_(forceSend) {
  var settings = getSettingsMap_();
  if (!forceSend && !isTrue_(settings.EMAIL_DIGEST_ENABLED)) {
    return { skipped: true, reason: "EMAIL_DIGEST_ENABLED nonaktif." };
  }

  var lastSent = clean_(settings.LAST_DIGEST_SENT_AT);
  if (!forceSend && lastSent) {
    var lastDate = new Date(lastSent);
    var today = new Date();
    if (lastDate.toDateString() === today.toDateString()) {
      return { skipped: true, reason: "Digest hari ini sudah dikirim." };
    }
  }

  var openIssues = readObjects_(DB.ISSUES).filter(function(i) {
    return clean_(i.ISSUE_STATUS) !== "Resolved";
  });
  if (openIssues.length === 0) {
    return { skipped: true, reason: "Tidak ada open issues." };
  }

  var recipients = {};
  readObjects_(DB.USERS).forEach(function(u) {
    if (clean_(u.STATUS).toLowerCase() === "active" &&
        (clean_(u.ROLE) === ROLES.SUPER_ADMIN || clean_(u.ROLE) === ROLES.ADMIN) &&
        isValidEmail_(u.EMAIL)) {
      recipients[clean_(u.EMAIL).toLowerCase()] = true;
    }
  });
  clean_(settings.EMAIL_DIGEST_RECIPIENTS).split(/[,\s;]+/).forEach(function(e) {
    if (isValidEmail_(e)) recipients[e.toLowerCase()] = true;
  });

  var toList = Object.keys(recipients);
  if (toList.length === 0) {
    return { skipped: true, reason: "Tidak ada email penerima yang valid." };
  }

  var custMap = {};
  readObjects_(DB.CUSTOMERS).forEach(function(c) { custMap[clean_(c.CUSTOMER_ID)] = c; });

  var missingCount = openIssues.filter(function(i) { return clean_(i.ISSUE_TYPE) === "MISSING_DATA"; }).length;
  var invalidCount = openIssues.filter(function(i) {
    return clean_(i.ISSUE_TYPE) === "INVALID_DATA" || clean_(i.ISSUE_TYPE) === "INVALID_REFERENCE";
  }).length;
  var reviewCount = openIssues.filter(function(i) { return clean_(i.ISSUE_TYPE) === "NEEDS_REVIEW"; }).length;

  var rowsHtml = openIssues.slice(0, 25).map(function(i) {
    var c = custMap[clean_(i.CUSTOMER_ID)];
    var cname = c ? clean_(c.CUSTOMER_NAME) : clean_(i.CUSTOMER_ID);
    return "<tr>" +
      "<td style='padding:6px 10px;border-bottom:1px solid #e5e7eb'>" + escapeHtmlServer_(cname) + "</td>" +
      "<td style='padding:6px 10px;border-bottom:1px solid #e5e7eb'>" + escapeHtmlServer_(i.ISSUE_TYPE) + "</td>" +
      "<td style='padding:6px 10px;border-bottom:1px solid #e5e7eb'>" + escapeHtmlServer_(i.ISSUE_DESCRIPTION) + "</td>" +
      "</tr>";
  }).join("");

  var htmlBody = "<div style='font-family:sans-serif;color:#17243A'>" +
    "<h2>Ringkasan Harian Data Quality — " + CONFIG.APP_NAME + "</h2>" +
    "<p>Total Open Issues: <b>" + openIssues.length + "</b> (Incomplete: " + missingCount +
    ", Invalid: " + invalidCount + ", Needs Review: " + reviewCount + ")</p>" +
    "<table style='border-collapse:collapse;width:100%;font-size:13px'>" +
    "<thead><tr style='background:#f3f4f6;text-align:left'>" +
    "<th style='padding:8px 10px'>Pelanggan</th><th style='padding:8px 10px'>Jenis</th><th style='padding:8px 10px'>Deskripsi</th>" +
    "</tr></thead><tbody>" + rowsHtml + "</tbody></table>" +
    "<p style='color:#6b7280;font-size:12px;margin-top:16px'>Dikirim otomatis oleh " + CONFIG.APP_NAME + ".</p></div>";

  MailApp.sendEmail({
    to: toList.join(","),
    subject: "[" + CONFIG.APP_NAME + "] Data Quality Digest — " + openIssues.length + " Open Issues",
    htmlBody: htmlBody
  });

  upsertSetting_("LAST_DIGEST_SENT_AT", new Date().toISOString(), "SYSTEM");
  logAction_("SYSTEM", "EMAIL_DIGEST", "NOTIFICATION", "DIGEST", "Mengirim email digest ke " + toList.length + " penerima (" + openIssues.length + " open issues).");

  return { success: true, sentTo: toList, issueCount: openIssues.length };
}

function escapeHtmlServer_(val) {
  return String(val === undefined || val === null ? "" : val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function apiSendEmailDigestNow(sessionToken) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  var res = sendDailyEmailDigestInternal_(true);
  if (res.skipped) throw new Error(res.reason);
  logAction_(auth.actor, "TRIGGER_DIGEST", "NOTIFICATION", "DIGEST", "Memicu pengiriman email digest manual.");
  return res;
}
