/******************************************************
 * CODE.JS
 * Entrypoint Web App (doGet, include), setupDatabase(),
 * menu Spreadsheet (onOpen), dan scheduled triggers.
 ******************************************************/

function doGet(e) {
  var template = HtmlService.createTemplateFromFile("frontend/Index");
  var output = template.evaluate()
    .setTitle(CONFIG.APP_NAME)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
  if (typeof output.setFaviconUrl === "function") {
    var favUrl = "";
    try {
      var st = getSettingsMap_();
      favUrl = clean_(st.FAVICON_URL || CONFIG.FAVICON_URL);
    } catch (err) {
      favUrl = clean_(CONFIG.FAVICON_URL);
    }
    if (/^https?:\/\/.+/i.test(favUrl)) {
      try { output.setFaviconUrl(favUrl); } catch (favErr) {}
    }
  }
  return output;
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function setupDatabase() {
  return withLock_(function() {
    var ss = getDatabase_();
    var result = [];

    Object.keys(HEADERS).forEach(function(name) {
      var sheet = ss.getSheetByName(name);
      if (!sheet) {
        sheet = ss.insertSheet(name);
      }
      var status = ensureSheetHeaders_(sheet, HEADERS[name]);
      result.push(name + ": " + status);
    });

    seedInitialData_();
    invalidateAllCaches_();

    return {
      success: true,
      spreadsheetUrl: ss.getUrl(),
      message: "Database berhasil disiapkan / dimigrasi (" + Object.keys(HEADERS).length + " sheets).",
      sheets: result
    };
  });
}

function ensureDatabaseInitialized_() {
  var ss = getDatabase_();
  var requiredSheets = Object.keys(HEADERS);
  var needsSetup = false;

  if (typeof ss.getSheets === "function") {
    var existing = {};
    ss.getSheets().forEach(function(s) {
      existing[s.getName()] = true;
    });
    needsSetup = requiredSheets.some(function(name) {
      return !existing[name];
    });
  } else {
    needsSetup = requiredSheets.some(function(name) {
      return !ss.getSheetByName(name);
    });
  }

  if (!needsSetup) {
    var custSheet = ss.getSheetByName(DB.CUSTOMERS);
    if (custSheet && custSheet.getLastRow() >= 1) {
      var headers = custSheet.getRange(1, 1, 1, Math.max(custSheet.getLastColumn(), 1)).getValues()[0].map(clean_);
      if (headers.indexOf("EXTENDED_FIELDS_JSON") === -1 || headers.indexOf("SOURCE_SHEET") === -1) {
        needsSetup = true;
      }
    }
    var portSheet = ss.getSheetByName(DB.PORT);
    if (!needsSetup && portSheet && portSheet.getLastRow() >= 1) {
      var portHeaders = portSheet.getRange(1, 1, 1, Math.max(portSheet.getLastColumn(), 1)).getValues()[0].map(clean_);
      if (portHeaders.indexOf("PORT_ROLE") === -1 || portHeaders.indexOf("UPLINK_TARGET") === -1 || portHeaders.indexOf("NOTES") === -1 || portHeaders.indexOf("BONDING_GROUP") === -1) {
        needsSetup = true;
      }
    }
    var rackSheet = ss.getSheetByName(DB.RACK);
    if (!needsSetup && rackSheet && rackSheet.getLastRow() >= 1) {
      var rackHeaders = rackSheet.getRange(1, 1, 1, Math.max(rackSheet.getLastColumn(), 1)).getValues()[0].map(clean_);
      if (rackHeaders.indexOf("RACK_TYPE") === -1 || rackHeaders.indexOf("POWER_CAPACITY") === -1 || rackHeaders.indexOf("TYPE_MMR") === -1 || rackHeaders.indexOf("TENANT") === -1 || rackHeaders.indexOf("NOTES") === -1) {
        needsSetup = true;
      }
    }
    var swSheet = ss.getSheetByName(DB.SWITCH);
    if (!needsSetup && swSheet && swSheet.getLastRow() >= 1) {
      var swHeaders = swSheet.getRange(1, 1, 1, Math.max(swSheet.getLastColumn(), 1)).getValues()[0].map(clean_);
      if (swHeaders.indexOf("SNMP_ENABLED") === -1 || swHeaders.indexOf("SNMP_IFINDEX_MAP_JSON") === -1 || swHeaders.indexOf("SNMP_V3_CONFIG_JSON") === -1) {
        needsSetup = true;
      }
    }
    var settingsSheet = ss.getSheetByName(DB.SETTINGS);
    var refSheet = ss.getSheetByName(DB.REFERENCES);
    var valSheet = ss.getSheetByName(DB.VALIDATION_RULES);
    if (!needsSetup && settingsSheet && refSheet && valSheet &&
        settingsSheet.getLastRow() <= 1 && refSheet.getLastRow() <= 1 && valSheet.getLastRow() <= 1) {
      needsSetup = true;
    }
  }

  if (needsSetup) {
    setupDatabase();
  }

  // Auto-sync awal jika MASTER_PELANGGAN masih kosong dan sheet CIFO/SIMAYA/FORTIVA sudah berisi data.
  var masterSheet = ss.getSheetByName(DB.CUSTOMERS);
  if (masterSheet && masterSheet.getLastRow() <= 1) {
    var settings = getSettingsMap_();
    if (!clean_(settings.LAST_SOURCE_SYNC_AT)) {
      var hasSourceData = (CONFIG.SOURCE_SHEETS || []).some(function(name) {
        var s = ss.getSheetByName(name);
        return s && s.getLastRow() >= 2;
      });
      if (hasSourceData) {
        syncSourceSheetsToMaster_({ actor: "AUTO_INIT" });
      }
    }
  }

  return needsSetup;
}

function seedInitialData_() {
  // 1. Seed sample Data Centers (Alpha, Beta, Gamma) if empty.
  var dcSheet = getSheet_(DB.DC);
  if (dcSheet.getLastRow() <= 1) {
    var dcs = [
      ["DC-ALPHA", "DC-ALPHA", "Data Center Alpha", "Jakarta", "Active", "Sample awal — sesuaikan dengan inventaris aktual"],
      ["DC-BETA", "DC-BETA", "Data Center Beta", "Bandung", "Active", "Sample awal — sesuaikan dengan inventaris aktual"],
      ["DC-GAMMA", "DC-GAMMA", "Data Center Gamma", "Surabaya", "Active", "Sample awal — sesuaikan dengan inventaris aktual"]
    ];
    dcSheet.getRange(2, 1, dcs.length, dcs[0].length).setValues(dcs);
  }

  // 2. Seed Validation Rules if empty.
  var ruleSheet = getSheet_(DB.VALIDATION_RULES);
  if (ruleSheet.getLastRow() <= 1) {
    ruleSheet.getRange(2, 1, DEFAULT_VALIDATION_RULES.length, DEFAULT_VALIDATION_RULES[0].length)
      .setValues(DEFAULT_VALIDATION_RULES);
  }

  // 3. Seed Master Referensi if empty.
  var refSheet = getSheet_(DB.REFERENCES);
  if (refSheet.getLastRow() <= 1) {
    refSheet.getRange(2, 1, DEFAULT_REFERENCES.length, DEFAULT_REFERENCES[0].length)
      .setValues(DEFAULT_REFERENCES);
  }

  // 4. Seed Pengaturan if empty, dan pastikan key default baru tetap ditambahkan pada migrasi.
  var setSheet = getSheet_(DB.SETTINGS);
  if (setSheet.getLastRow() <= 1) {
    setSheet.getRange(2, 1, DEFAULT_SETTINGS.length, DEFAULT_SETTINGS[0].length)
      .setValues(DEFAULT_SETTINGS);
  } else {
    var existingKeys = {};
    readObjects_(DB.SETTINGS, true).forEach(function(s) {
      existingKeys[clean_(s.SETTING_KEY)] = true;
    });
    var missingDefaults = DEFAULT_SETTINGS.filter(function(row) {
      return !existingKeys[clean_(row[0])];
    });
    if (missingDefaults.length > 0) {
      setSheet.getRange(setSheet.getLastRow() + 1, 1, missingDefaults.length, missingDefaults[0].length)
        .setValues(missingDefaults);
      invalidateSheetCache_(DB.SETTINGS);
    }
  }

  // 5. Seed initial Super Admin placeholder (tanpa password plaintext!) if USERS empty.
  var userSheet = getSheet_(DB.USERS);
  if (userSheet.getLastRow() <= 1) {
    var ownerEmail = getEffectiveDeployerEmailSafe_() || getGoogleActiveEmailSafe_() || "superadmin@company.local";
    var now = new Date();
    userSheet.getRange(2, 1, 1, HEADERS.USERS.length).setValues([[
      "USR-001", ownerEmail, "Super Admin", ROLES.SUPER_ADMIN, "Active",
      "", "", "", "", now, now
    ]]);
  }
}

function apiSetupDatabase(sessionToken) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  var res = setupDatabase();
  logAction_(auth.actor, "SETUP_DB", "SYSTEM", "DATABASE", "Menjalankan setupDatabase / migrasi schema.");
  return res;
}

function apiSeedSampleInventory(sessionToken) {
  var auth = requireAuth_(sessionToken, "master:manage");
  return withLock_(function() {
    var existingRacks = readObjects_(DB.RACK);
    if (existingRacks.length > 0) {
      throw new Error("Inventaris Rack/Switch/Port sudah memiliki data. Tambahkan secara manual atau gunakan sheet baru.");
    }

    var racks = [
      { RACK_ID: "RCK-0001", DC_ID: "DC-ALPHA", RACK_NAME: "RACK-A-01", LOCATION: "Lt. 1 Row A", STATUS: "Active", RACK_TYPE: "Closed Rack 42U", RACK_SIZE: "42 U / 73.5 inch (Height), 19 inch (width)", POWER_CAPACITY: "10 A", WEIGHT_RACK: "200 Kg", WEIGHT_MAX: "500 Kg", TYPE_MMR: "Yes", TENANT: "PT Demo Tenant Alpha", NOTES: "" },
      { RACK_ID: "RCK-0002", DC_ID: "DC-BETA", RACK_NAME: "RACK-B-01", LOCATION: "Hall 1", STATUS: "Active", RACK_TYPE: "Closed Rack 45U", RACK_SIZE: "45 U / 73.5 inch (Height), 19 inch (width)", POWER_CAPACITY: "10 A", WEIGHT_RACK: "200 Kg", WEIGHT_MAX: "500 Kg", TYPE_MMR: "Yes", TENANT: "PT Demo Tenant Beta", NOTES: "" },
      { RACK_ID: "RCK-0003", DC_ID: "DC-GAMMA", RACK_NAME: "RACK-C-01", LOCATION: "Suite B", STATUS: "Active", RACK_TYPE: "Sub Rack 15U", RACK_SIZE: "15 U / 73.5 inch (Height), 19 inch (width)", POWER_CAPACITY: "4 A", WEIGHT_RACK: "200 Kg", WEIGHT_MAX: "500 Kg", TYPE_MMR: "No", TENANT: "PT Demo Tenant Gamma", NOTES: "" }
    ];
    appendObjectsBatch_(DB.RACK, racks);

    var switches = [
      { SWITCH_ID: "SW-0001", RACK_ID: "RCK-0001", HOSTNAME: "SW-ALPHA-CORE-01", VENDOR: "Cisco", MODEL: "Nexus 93180YC", MANAGEMENT_IP: "10.10.1.10", STATUS: "Active", SUPPORTS_HYBRID: true },
      { SWITCH_ID: "SW-0002", RACK_ID: "RCK-0002", HOSTNAME: "SW-BETA-DIST-01", VENDOR: "MikroTik", MODEL: "CCR2216", MANAGEMENT_IP: "10.10.2.10", STATUS: "Active", SUPPORTS_HYBRID: true },
      { SWITCH_ID: "SW-0003", RACK_ID: "RCK-0003", HOSTNAME: "SW-GAMMA-AGG-01", VENDOR: "Huawei", MODEL: "CE6865", MANAGEMENT_IP: "10.10.3.10", STATUS: "Active", SUPPORTS_HYBRID: false }
    ];
    appendObjectsBatch_(DB.SWITCH, switches);

    var ports = [
      { PORT_ID: "PRT-0001", SWITCH_ID: "SW-0001", PORT_NAME: "Ethernet1/24", PORT_TYPE: "10G SFP+", OPERATIONAL_STATUS: "Up", ASSIGNMENT_POLICY: "Shared", ASSIGNMENT_STATUS: "Available", PORT_ROLE: "Client", UPLINK_TARGET: "", NOTES: "" },
      { PORT_ID: "PRT-0002", SWITCH_ID: "SW-0001", PORT_NAME: "Ethernet1/25", PORT_TYPE: "10G SFP+", OPERATIONAL_STATUS: "Up", ASSIGNMENT_POLICY: "Dedicated", ASSIGNMENT_STATUS: "Available", PORT_ROLE: "Client", UPLINK_TARGET: "", NOTES: "" },
      { PORT_ID: "PRT-0003", SWITCH_ID: "SW-0002", PORT_NAME: "sfp28-1", PORT_TYPE: "25G SFP28", OPERATIONAL_STATUS: "Up", ASSIGNMENT_POLICY: "Shared", ASSIGNMENT_STATUS: "Available", PORT_ROLE: "Client", UPLINK_TARGET: "", NOTES: "" },
      { PORT_ID: "PRT-0004", SWITCH_ID: "SW-0003", PORT_NAME: "10GE1/0/1", PORT_TYPE: "10G SFP+", OPERATIONAL_STATUS: "Up", ASSIGNMENT_POLICY: "Dedicated", ASSIGNMENT_STATUS: "Available", PORT_ROLE: "Client", UPLINK_TARGET: "", NOTES: "" },
      { PORT_ID: "PRT-0005", SWITCH_ID: "SW-0001", PORT_NAME: "Ethernet1/48", PORT_TYPE: "100G QSFP28", OPERATIONAL_STATUS: "Up", ASSIGNMENT_POLICY: "Trunk", ASSIGNMENT_STATUS: "Uplink Connected", PORT_ROLE: "Uplink", UPLINK_TARGET: "Core Upstream 01", NOTES: "Uplink utama ke core upstream" }
    ];
    appendObjectsBatch_(DB.PORT, ports);

    var vlans = [
      { VLAN_POLICY_ID: "VLP-0001", SWITCH_ID: "SW-0001", VLAN_ID: 210, VLAN_NAME: "LOCAL-LOOP-210", MODE_ALLOWED: "All", STATUS: "Active" },
      { VLAN_POLICY_ID: "VLP-0002", SWITCH_ID: "SW-0001", VLAN_ID: 211, VLAN_NAME: "LOCAL-LOOP-211", MODE_ALLOWED: "Access,Trunk", STATUS: "Active" },
      { VLAN_POLICY_ID: "VLP-0003", SWITCH_ID: "SW-0002", VLAN_ID: 310, VLAN_NAME: "BETA-ACCESS-310", MODE_ALLOWED: "All", STATUS: "Active" },
      { VLAN_POLICY_ID: "VLP-0004", SWITCH_ID: "SW-0003", VLAN_ID: 410, VLAN_NAME: "GAMMA-TRUNK-410", MODE_ALLOWED: "Access,Trunk", STATUS: "Active" }
    ];
    appendObjectsBatch_(DB.VLAN, vlans);

    logAction_(auth.actor, "SEED_INVENTORY", "MASTER", "SAMPLE", "Menambahkan sample Rack, Switch, Port, dan VLAN Policy awal.");
    return { success: true, message: "Sample inventaris Rack, Switch, Port, dan VLAN berhasil dibuat." };
  });
}

function runPeriodicValidation() {
  return runPeriodicValidationInternal_("SCHEDULER");
}

function runPeriodicSheetSync() {
  return syncSourceSheetsToMaster_({ actor: "SCHEDULER" });
}

function onSpreadsheetEdit(e) {
  return handleSpreadsheetEditEvent_(e);
}

function sendDailyEmailDigest() {
  return sendDailyEmailDigestInternal_(false);
}

function runScheduledDailyMaintenance_() {
  var out = { ranAt: new Date().toISOString() };
  try {
    out.validation = runPeriodicValidationInternal_("SCHEDULER");
  } catch (e1) {
    out.validationError = String(e1 && e1.message ? e1.message : e1);
  }
  try {
    if (typeof checkExpiringVlanBookingsInternal_ === "function") {
      out.vlanBookings = checkExpiringVlanBookingsInternal_();
    }
  } catch (e2) {
    out.vlanBookingsError = String(e2 && e2.message ? e2.message : e2);
  }
  try {
    out.digest = sendDailyEmailDigestInternal_(false);
  } catch (e3) {
    out.digestError = String(e3 && e3.message ? e3.message : e3);
  }
  try {
    if (typeof trimAuditLogsRetention_ === "function") out.trimmedLogs = trimAuditLogsRetention_(true);
    if (typeof trimNotificationsRetention_ === "function") out.trimmedNotifs = trimNotificationsRetention_(true);
  } catch (_e4) {}
  return out;
}

function installScheduledTriggers() {
  var existing = ScriptApp.getProjectTriggers();
  var hasValidation = existing.some(function(t) { return t.getHandlerFunction() === "runPeriodicValidation"; });
  var hasDigest = existing.some(function(t) { return t.getHandlerFunction() === "sendDailyEmailDigest"; });
  var hasSheetSync = existing.some(function(t) { return t.getHandlerFunction() === "runPeriodicSheetSync"; });
  var hasOnEdit = existing.some(function(t) { return t.getHandlerFunction() === "onSpreadsheetEdit"; });

  if (!hasValidation) {
    ScriptApp.newTrigger("runPeriodicValidation").timeBased().everyDays(1).atHour(7).create();
  }
  if (!hasDigest) {
    ScriptApp.newTrigger("sendDailyEmailDigest").timeBased().everyDays(1).atHour(8).create();
  }
  if (!hasSheetSync) {
    ScriptApp.newTrigger("runPeriodicSheetSync").timeBased().everyMinutes(10).create();
  }
  if (!hasOnEdit && CONFIG.SPREADSHEET_ID) {
    ScriptApp.newTrigger("onSpreadsheetEdit").forSpreadsheet(CONFIG.SPREADSHEET_ID).onEdit().create();
  }

  return {
    success: true,
    message: "Trigger aktif: Real-time onEdit, Sync Sheet (10 menit), Validasi Harian (07:00), dan Email Digest (08:00)."
  };
}

function apiInstallScheduledTriggers(sessionToken) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  var res = installScheduledTriggers();
  logAction_(auth.actor, "INSTALL_TRIGGERS", "SYSTEM", "TRIGGERS", res.message);
  return res;
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("WizeHub")
      .addItem("1. Setup / Migrasi Database", "menuSetupDatabase")
      .addItem("2. Sync Sheet CIFO / SIMAYA / FORTIVA", "menuSyncSourceSheets")
      .addItem("3. Jalankan Validasi Data Berkala", "menuRunValidation")
      .addItem("4. Pasang Trigger Sync & Harian", "menuInstallTriggers")
      .addItem("5. Kirim Email Digest Sekarang", "menuSendDigest")
      .addToUi();
  } catch (e) {}
}

function menuSyncSourceSheets() {
  var res = syncSourceSheetsToMaster_({ actor: "MENU", forceValidate: true });
  SpreadsheetApp.getUi().alert("Sync selesai:\n" + res.summaryText);
}

function menuSetupDatabase() {
  var res = setupDatabase();
  SpreadsheetApp.getUi().alert(res.message + "\n\n" + res.sheets.join("\n"));
}

function menuRunValidation() {
  var res = runPeriodicValidation();
  SpreadsheetApp.getUi().alert(
    "Validasi selesai (" + res.checked + " pelanggan):\n" +
    "Complete: " + res.complete + "\n" +
    "Incomplete: " + res.incomplete + "\n" +
    "Invalid: " + res.invalid + "\n" +
    "Needs Review: " + res.needsReview + "\n" +
    "New Issues: " + res.newIssues + " | Resolved: " + res.resolvedIssues
  );
}

function menuInstallTriggers() {
  var res = installScheduledTriggers();
  SpreadsheetApp.getUi().alert(res.message);
}

function doPost(e) {
  var jsonResponse = function(obj) {
    return ContentService
      .createTextOutput(JSON.stringify(obj))
      .setMimeType(ContentService.MimeType.JSON);
  };
  try {
    ensureDatabaseInitialized_();
    var rawBody = e && e.postData && e.postData.contents ? String(e.postData.contents) : "{}";
    var body = parseJsonSafe_(rawBody, null);
    if (!body || typeof body !== "object") {
      return jsonResponse({ ok: false, error: "Payload JSON tidak valid." });
    }
    var action = clean_(body.action || (e && e.parameter && e.parameter.action) || "snmp_trap").toLowerCase();
    var hdrSecret = clean_(body.secret || (e && e.parameter && e.parameter.secret) || "");
    if (action === "snmp_poll") {
      var pollRes = apiIngestSnmpPollSnapshot_(body, hdrSecret);
      return jsonResponse({ ok: true, result: pollRes });
    }
    if (action !== "snmp_trap") {
      return jsonResponse({ ok: false, error: "Aksi webhook tidak didukung: " + action });
    }
    var result = apiReceiveSnmpTrapWebhook_(body, hdrSecret);
    return jsonResponse({ ok: true, result: result });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: String((err && err.message) || err || "Webhook error").replace(/^Error:\s*/i, "")
    });
  }
}

function menuSendDigest() {
  var res = sendDailyEmailDigestInternal_(true);
  SpreadsheetApp.getUi().alert(res.skipped ? res.reason : ("Digest terkirim ke " + res.sentTo.join(", ")));
}
