/******************************************************
 * REPORTSERVICE.JS
 * Dashboard analytics, laporan operasional, export/import CSV,
 * master referensi, inventaris DC, dan pengaturan aplikasi.
 ******************************************************/

function apiGetDashboardData(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:view");

  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && canUserAccessCustomer_(auth, c);
  });
  var custMap = {};
  customers.forEach(function(c) { custMap[clean_(c.CUSTOMER_ID)] = c; });

  var connections = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && !!custMap[clean_(c.CUSTOMER_ID)];
  });

  var openIssues = readObjects_(DB.ISSUES).filter(function(i) {
    return clean_(i.ISSUE_STATUS) !== "Resolved" && !!custMap[clean_(i.CUSTOMER_ID)];
  });

  var dcMap = {};
  readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var completeCount = 0;
  var incompleteCount = 0;
  var invalidCount = 0;
  var needsReviewCount = 0;
  var localLoopCount = 0;

  var byType = {};
  var byMonth = {};
  var bySource = { CIFO: 0, SIMAYA: 0, FORTIVA: 0, OTHER: 0 };

  var connsPerCust = {};
  connections.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    connsPerCust[cid] = (connsPerCust[cid] || 0) + 1;
  });

  var missingLocalLoopCount = 0;

  customers.forEach(function(c) {
    var srcSheet = clean_(c.SOURCE_SHEET).toUpperCase();
    if (srcSheet === "CIFO" || srcSheet === "SIMAYA" || srcSheet === "FORTIVA") bySource[srcSheet]++;
    else bySource.OTHER++;

    var comp = clean_(c.COMPLETENESS_STATUS);
    if (comp === "Complete") completeCount++;
    else if (comp === "Invalid") invalidCount++;
    else if (comp === "Needs Review") needsReviewCount++;
    else incompleteCount++;

    var cType = clean_(c.CUSTOMER_TYPE) || "Other";
    byType[cType] = (byType[cType] || 0) + 1;

    if (cType.toLowerCase() === "local loop") {
      localLoopCount++;
      if (!connsPerCust[clean_(c.CUSTOMER_ID)]) {
        missingLocalLoopCount++;
      }
    }

    if (c.CREATED_AT) {
      var dt = new Date(c.CREATED_AT);
      if (!isNaN(dt.getTime())) {
        var ym = dt.getFullYear() + "-" + ("0" + (dt.getMonth() + 1)).slice(-2);
        byMonth[ym] = (byMonth[ym] || 0) + 1;
      }
    }
  });

  var byDataCenter = {};
  connections.forEach(function(conn) {
    var dc = dcMap[clean_(conn.DATA_CENTER_ID)];
    var label = dc ? clean_(dc.DC_CODE || dc.DC_NAME) : (clean_(conn.DATA_CENTER_ID) || "Unknown");
    byDataCenter[label] = (byDataCenter[label] || 0) + 1;
  });

  var recentCustomers = customers.slice().sort(function(a, b) {
    return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
  }).slice(0, 6).map(function(row) {
    var obj = toClientObject_(row);
    obj.MRR_AFTER_TAX = formatRupiah_(obj.MRR_AFTER_TAX);
    return obj;
  });

  var monthKeys = Object.keys(byMonth).sort().slice(-6);
  var settingsMap = getSettingsMap_();

  return {
    summary: {
      totalCustomers: customers.length,
      localLoop: localLoopCount,
      complete: completeCount,
      incomplete: incompleteCount,
      invalid: invalidCount,
      needsReview: needsReviewCount,
      missingLocalLoop: missingLocalLoopCount,
      totalInterconnections: connections.length,
      openIssues: openIssues.length
    },
    syncStatus: {
      counts: bySource,
      lastSyncAt: clean_(settingsMap.LAST_SOURCE_SYNC_AT),
      lastSyncSummary: clean_(settingsMap.LAST_SOURCE_SYNC_SUMMARY)
    },
    charts: {
      byType: { labels: Object.keys(byType), values: Object.keys(byType).map(function(k) { return byType[k]; }) },
      byCompleteness: {
        labels: ["Complete", "Incomplete", "Invalid", "Needs Review"],
        values: [completeCount, incompleteCount, invalidCount, needsReviewCount]
      },
      byDataCenter: {
        labels: Object.keys(byDataCenter),
        values: Object.keys(byDataCenter).map(function(k) { return byDataCenter[k]; })
      },
      byMonth: {
        labels: monthKeys,
        values: monthKeys.map(function(k) { return byMonth[k]; })
      }
    },
    recentCustomers: recentCustomers
  };
}

function apiGetInterconnectionReport(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  filters = filters || {};
  return apiGetInterconnections(sessionToken, filters);
}

function apiExportReportCsv(sessionToken, reportType, filters) {
  var auth = requireAuth_(sessionToken, "report:export");
  filters = filters || {};
  var kind = clean_(reportType).toLowerCase();
  var headers = [];
  var rows = [];
  var filename = "report.csv";

  if (kind === "interconnections") {
    var conns = apiGetInterconnections(sessionToken, filters);
    headers = [
      "INTERCONNECTION_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME",
      "DC_CODE", "DATA_CENTER_ID", "RACK_NAME", "SWITCH_HOSTNAME", "PORT_NAME",
      "VLAN_MODE", "VLAN_ID", "NATIVE_VLAN", "ALLOWED_VLANS",
      "KETERANGAN_DATA_CENTER", "CONNECTION_STATUS", "INTERCONNECTION_NOTES"
    ];
    rows = conns.map(function(r) { return headers.map(function(h) { return r[h] !== undefined ? r[h] : ""; }); });
    filename = "interconnection-local-loop-report.csv";
  } else if (kind === "reconciliation") {
    var recon = apiGetReconciliationOverview(sessionToken, filters);
    headers = [
      "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME", "SOURCE_SHEET", "ID_PELANGGAN",
      "CUSTOMER_TYPE", "CUSTOMER_STATUS", "SITE_TOTAL", "SITE_ACTIVE", "SITE_CHURN",
      "SITE_TERMINATE", "SITE_INDUK", "DB_BEFORE_TAX", "DB_MRR_AFTER_TAX",
      "SITE_ACTIVE_MRR", "MATCH_SOURCE", "RECON_STATUS"
    ];
    rows = (recon.clients || []).map(function(r) { return headers.map(function(h) { return r[h] !== undefined ? r[h] : ""; }); });
    filename = "rekonsiliasi-bundling-klien.csv";
  } else if (kind === "sites") {
    var reconSites = apiGetReconciliationOverview(sessionToken, filters);
    headers = [
      "SITE_RECORD_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME", "SOURCE_SHEET", "SOURCE_TAB",
      "NO_FB", "EXTERNAL_CUSTOMER_ID", "SITE_NAME", "BANDWIDTH", "SERVICE_NAME",
      "SITE_BY_OLT", "SN_ONU", "IP_ADDRESS", "START_DATE", "END_DATE",
      "INSTALL_ADDRESS", "PRICE_EXC_PPN", "SITE_STATUS", "MATCH_STATUS", "STATUS_REASON"
    ];
    rows = (reconSites.sites || []).map(function(r) { return headers.map(function(h) { return r[h] !== undefined ? r[h] : ""; }); });
    filename = "daftar-site-bundling.csv";
  } else if (kind === "quality") {
    var issues = apiGetDataIssues(sessionToken, filters);
    headers = [
      "ISSUE_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "CUSTOMER_TYPE", "DC_CODE",
      "INTERCONNECTION_ID", "ISSUE_TYPE", "FIELD_NAME", "ISSUE_DESCRIPTION",
      "SEVERITY", "ISSUE_STATUS", "ASSIGNED_TO", "DETECTED_AT", "RESOLVED_AT"
    ];
    rows = issues.map(function(r) { return headers.map(function(h) { return r[h] !== undefined ? r[h] : ""; }); });
    filename = "data-quality-report.csv";
  } else {
    var allMatching = readObjects_(DB.CUSTOMERS).filter(function(x) {
      if (isTrue_(x.IS_DELETED) || !canUserAccessCustomer_(auth, x)) return false;
      if (kind === "incomplete" && clean_(x.COMPLETENESS_STATUS) === "Complete") return false;
      if (clean_(filters.sourceSheet)) {
        var ssF = clean_(filters.sourceSheet).toUpperCase();
        if (ssF === "MANUAL" || ssF === "OTHER") {
          if (clean_(x.SOURCE_SHEET)) return false;
        } else if (clean_(x.SOURCE_SHEET).toUpperCase() !== ssF) {
          return false;
        }
      }
      if (clean_(filters.customerType) && clean_(x.CUSTOMER_TYPE) !== clean_(filters.customerType)) return false;
      if (clean_(filters.completenessStatus) && clean_(x.COMPLETENESS_STATUS) !== clean_(filters.completenessStatus)) return false;
      return true;
    }).map(toClientObject_);

    var connsByCust = buildCustomerConnSummaryMap_();
    var siteStatsByCust = buildSiteStatsMap_();
    var baseHeaders = HEADERS.MASTER_PELANGGAN.filter(function(h) { return h !== "EXTENDED_FIELDS_JSON"; });
    var extSchemaCols = (SHEET_COLUMNS_SCHEMA || []).slice();
    if (!auth.permissions["internal_note:view"]) {
      baseHeaders = baseHeaders.filter(function(h) { return h !== "NOTES"; });
      extSchemaCols = extSchemaCols.filter(function(sc) {
        return sc.key !== "KETERANGAN" && sc.key !== "KETERANGAN_KONTRAK";
      });
    }
    headers = baseHeaders
      .concat(["SITE_TOTAL", "SITE_ACTIVE", "SITE_CHURN", "SITE_TERMINATE", "SITE_ACTIVE_MRR", "INTERCONNECTION_SUMMARY"])
      .concat(extSchemaCols.map(function(sc) { return sc.label || sc.header; }));
    rows = allMatching.map(function(r) {
      var ext = normalizeExtendedCurrencyFields_(parseJsonSafe_(r.EXTENDED_FIELDS_JSON, {}));
      var baseVals = baseHeaders.map(function(h) {
        if (h === "MRR_AFTER_TAX") return formatRupiah_(r[h]);
        return r[h] !== undefined ? r[h] : "";
      });
      var custConns = connsByCust[clean_(r.CUSTOMER_ID)] || [];
      var connText = custConns.map(function(cn) { return cn.KETERANGAN_DATA_CENTER; }).filter(Boolean).join(" | ");
      var sStats = siteStatsByCust[clean_(r.CUSTOMER_ID)] || emptySiteStats_();
      var extVals = extSchemaCols.map(function(sc) {
        var val = ext[sc.key] !== undefined ? ext[sc.key] : "";
        return sc.type === "currency" ? formatRupiah_(val) : val;
      });
      return baseVals
        .concat([sStats.total, sStats.active, sStats.churn, sStats.terminate, sStats.activeMrrFormatted, connText])
        .concat(extVals);
    });
    filename = kind === "incomplete" ? "customer-data-quality-incomplete.csv" : "customer-master-export.csv";
  }

  var csvLines = [headers.map(escapeCsvCell_).join(",")].concat(
    rows.map(function(row) { return row.map(escapeCsvCell_).join(","); })
  );

  logAction_(auth.actor, "EXPORT", "REPORT", kind.toUpperCase(), "Mengekspor laporan " + filename + " (" + rows.length + " baris)");

  return {
    success: true,
    filename: filename,
    rowCount: rows.length,
    csvContent: csvLines.join("\r\n")
  };
}

function normalizeCsvImportHeader_(header) {
  var h = clean_(header).toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  var aliases = {
    NAMA_PELANGGAN: "CUSTOMER_NAME",
    CUSTOMER_NAME: "CUSTOMER_NAME",
    NAME: "CUSTOMER_NAME",
    PERUSAHAAN: "COMPANY_NAME",
    COMPANY: "COMPANY_NAME",
    COMPANY_NAME: "COMPANY_NAME",
    TIPE_PELANGGAN: "CUSTOMER_TYPE",
    JENIS_PELANGGAN: "CUSTOMER_TYPE",
    CUSTOMER_TYPE: "CUSTOMER_TYPE",
    TYPE: "CUSTOMER_TYPE",
    KATEGORI: "CUSTOMER_CATEGORY",
    CUSTOMER_CATEGORY: "CUSTOMER_CATEGORY",
    CATEGORY: "CUSTOMER_CATEGORY",
    STATUS: "CUSTOMER_STATUS",
    CUSTOMER_STATUS: "CUSTOMER_STATUS",
    PIC: "CONTACT_PERSON",
    CONTACT_PERSON: "CONTACT_PERSON",
    TELEPON: "PHONE",
    NO_TELP: "PHONE",
    PHONE: "PHONE",
    TELEPON_ALTERNATIF: "ALTERNATIVE_PHONE",
    ALTERNATIVE_PHONE: "ALTERNATIVE_PHONE",
    EMAIL: "EMAIL",
    ALAMAT: "ADDRESS",
    ADDRESS: "ADDRESS",
    KOTA: "CITY",
    CITY: "CITY",
    PROVINSI: "PROVINCE",
    PROVINCE: "PROVINCE",
    SUMBER: "CUSTOMER_SOURCE",
    CUSTOMER_SOURCE: "CUSTOMER_SOURCE",
    ASSIGNED_STAFF: "ASSIGNED_STAFF",
    STAFF: "ASSIGNED_STAFF",
    SERVICE_TYPE: "SERVICE_TYPE",
    LAYANAN: "SERVICE_TYPE",
    CATATAN: "NOTES",
    NOTES: "NOTES"
  };
  return aliases[h] || h;
}

function parseCustomerImportRows_(csvText) {
  var grid = parseCsvText_(csvText);
  if (grid.length < 2) {
    throw new Error("CSV harus memiliki baris header dan minimal 1 baris data.");
  }

  var mappedHeaders = grid[0].map(normalizeCsvImportHeader_);
  var rules = getActiveValidationRules_();
  var preview = [];

  for (var i = 1; i < grid.length; i++) {
    var rowVals = grid[i];
    var obj = {
      CUSTOMER_TYPE: "",
      CUSTOMER_NAME: "",
      COMPANY_NAME: "",
      CUSTOMER_CATEGORY: "",
      CUSTOMER_STATUS: "Active",
      CONTACT_PERSON: "",
      PHONE: "",
      ALTERNATIVE_PHONE: "",
      EMAIL: "",
      ADDRESS: "",
      CITY: "",
      PROVINCE: "",
      CUSTOMER_SOURCE: "Import CSV",
      ASSIGNED_STAFF: "",
      SERVICE_TYPE: "",
      NOTES: ""
    };

    mappedHeaders.forEach(function(key, idx) {
      if (obj.hasOwnProperty(key) && rowVals[idx] !== undefined) {
        obj[key] = clean_(rowVals[idx]);
      }
    });
    if (!obj.CUSTOMER_STATUS) obj.CUSTOMER_STATUS = "Active";

    var evalRes = validateCustomerPayload_(obj, obj.CUSTOMER_STATUS.toLowerCase() === "draft", rules);
    var duplicates = findCustomerDuplicates_(obj, null);

    var status = "READY";
    if (!obj.CUSTOMER_NAME || !obj.CUSTOMER_TYPE || evalRes.hasInvalid) {
      status = "INVALID";
    } else if (duplicates.length > 0) {
      status = "DUPLICATE_WARNING";
    } else if (evalRes.hasMissing || obj.CUSTOMER_TYPE.toLowerCase() === "local loop") {
      status = "INCOMPLETE_WARNING";
    }

    preview.push({
      rowNumber: i + 1,
      data: obj,
      status: status,
      errors: evalRes.fieldErrors.map(function(e) { return e.message; }),
      duplicates: duplicates
    });
  }

  return preview;
}

function apiPreviewCustomerImport(sessionToken, csvText) {
  requireAuth_(sessionToken, "report:import");
  var rows = parseCustomerImportRows_(csvText);
  return {
    totalRows: rows.length,
    readyCount: rows.filter(function(r) { return r.status === "READY"; }).length,
    warningCount: rows.filter(function(r) { return r.status === "INCOMPLETE_WARNING" || r.status === "DUPLICATE_WARNING"; }).length,
    invalidCount: rows.filter(function(r) { return r.status === "INVALID"; }).length,
    rows: rows.slice(0, 200)
  };
}

function apiCommitCustomerImport(sessionToken, csvText, skipDuplicates) {
  var auth = requireAuth_(sessionToken, "report:import");
  return withLock_(function() {
    var rows = parseCustomerImportRows_(csvText);
    var existingCustomers = readObjects_(DB.CUSTOMERS);
    var maxNum = 0;
    existingCustomers.forEach(function(c) {
      var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    });

    var toInsert = [];
    var importedIds = [];
    var skipped = [];
    var now = new Date();

    rows.forEach(function(item) {
      if (item.status === "INVALID") {
        skipped.push({ rowNumber: item.rowNumber, reason: item.errors.join("; ") });
        return;
      }
      if (isTrue_(skipDuplicates) && item.status === "DUPLICATE_WARNING") {
        skipped.push({ rowNumber: item.rowNumber, reason: "Potensi duplikat dilewati" });
        return;
      }

      maxNum++;
      var seq = String(maxNum);
      while (seq.length < 4) seq = "0" + seq;
      var id = "CUS-" + seq;
      importedIds.push(id);

      toInsert.push(Object.assign({}, item.data, {
        CUSTOMER_ID: id,
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: "",
        UPDATED_BY: "",
        DELETED_AT: "",
        DELETED_BY: "",
        IS_DELETED: false,
        COMPLETENESS_STATUS: "Incomplete"
      }));
    });

    if (toInsert.length > 0) {
      appendObjectsBatch_(DB.CUSTOMERS, toInsert);
      // Run completeness evaluation across imported records so issues & notifications are recorded.
      runPeriodicValidationInternal_(auth.actor);
      logAction_(auth.actor, "IMPORT", "CUSTOMER", "CSV",
        "Mengimpor " + toInsert.length + " pelanggan via CSV (" + skipped.length + " baris dilewati).");
    }

    return {
      success: true,
      importedCount: toInsert.length,
      skippedCount: skipped.length,
      skipped: skipped,
      message: toInsert.length + " pelanggan berhasil diimpor, " + skipped.length + " baris dilewati."
    };
  });
}

function apiGetInventoryOverview(sessionToken) {
  var auth = requireAuth_(sessionToken, "master:view");
  var dcs = readObjects_(DB.DC).map(toClientObject_);
  var racks = readObjects_(DB.RACK).map(toClientObject_);
  var ports = apiGetPortsBySwitch(sessionToken, "", true);
  var portsBySw = {};
  ports.forEach(function(p) {
    var sid = clean_(p.SWITCH_ID);
    if (!portsBySw[sid]) portsBySw[sid] = [];
    portsBySw[sid].push(p);
  });
  var switches = readObjects_(DB.SWITCH).map(function(sw) {
    var masked = maskSwitchForAuth_(auth, sw);
    masked.DETECTED_PORT_SPEC = detectSwitchPortSpec_(masked.VENDOR, masked.MODEL, masked.HOSTNAME);
    masked.BONDING_SPEC = detectSwitchBondingSpec_(masked.VENDOR, masked.MODEL, masked.HOSTNAME, portsBySw[clean_(masked.SWITCH_ID)] || []);
    return masked;
  });
  var vlans = readObjects_(DB.VLAN).map(toClientObject_);

  return {
    dataCenters: dcs,
    racks: racks,
    switches: switches,
    ports: ports,
    vlans: vlans
  };
}

function apiGetReferences(sessionToken, category) {
  requireAuth_(sessionToken, "customer:view");
  var rows = readObjects_(DB.REFERENCES);
  if (clean_(category)) {
    rows = rows.filter(function(r) { return clean_(r.CATEGORY) === clean_(category); });
  }
  rows.sort(function(a, b) { return (Number(a.SORT_ORDER) || 0) - (Number(b.SORT_ORDER) || 0); });
  return rows.map(toClientObject_);
}

function apiSaveReference(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};
  return withLock_(function() {
    var refId = clean_(payload.refId);
    var category = clean_(payload.category).toUpperCase();
    var code = clean_(payload.code);
    var label = clean_(payload.label) || code;
    var sortOrder = parseInt(payload.sortOrder, 10) || 1;
    var active = payload.active === undefined ? true : isTrue_(payload.active);

    if (!category || !code) throw new Error("Kategori dan Kode referensi wajib diisi.");

    var all = readObjects_(DB.REFERENCES);
    if (refId) {
      var existing = findById_(DB.REFERENCES, "REF_ID", refId);
      if (!existing) throw new Error("Referensi tidak ditemukan.");
      existing.CATEGORY = category;
      existing.CODE = code;
      existing.LABEL = label;
      existing.SORT_ORDER = sortOrder;
      existing.ACTIVE = active;
      writeObject_(DB.REFERENCES, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "MASTER_REFERENSI", refId, "Memperbarui referensi " + category + ": " + label);
      return { success: true, refId: refId, message: "Referensi diperbarui." };
    } else {
      var newId = generateSequentialId_("REF", all, "REF_ID", 4);
      appendObject_(DB.REFERENCES, {
        REF_ID: newId,
        CATEGORY: category,
        CODE: code,
        LABEL: label,
        SORT_ORDER: sortOrder,
        ACTIVE: active
      });
      logAction_(auth.actor, "CREATE", "MASTER_REFERENSI", newId, "Menambahkan referensi " + category + ": " + label);
      return { success: true, refId: newId, message: "Referensi ditambahkan." };
    }
  });
}

function upsertSetting_(key, value, actor) {
  var existing = findById_(DB.SETTINGS, "SETTING_KEY", key);
  var now = new Date();
  if (existing) {
    existing.SETTING_VALUE = String(value);
    existing.UPDATED_AT = now;
    existing.UPDATED_BY = actor || "SYSTEM";
    writeObject_(DB.SETTINGS, existing._row, existing);
  } else {
    appendObject_(DB.SETTINGS, {
      SETTING_KEY: key,
      SETTING_VALUE: String(value),
      DESCRIPTION: "",
      UPDATED_AT: now,
      UPDATED_BY: actor || "SYSTEM"
    });
  }
}

function apiGetSystemSettings(sessionToken) {
  requireAuth_(sessionToken, "customer:view");
  return readObjects_(DB.SETTINGS).map(toClientObject_);
}

function apiSaveSystemSettings(sessionToken, items) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  if (!Array.isArray(items)) throw new Error("Format pengaturan tidak valid.");

  return withLock_(function() {
    items.forEach(function(item) {
      var key = clean_(item.key);
      if (!key) return;
      upsertSetting_(key, clean_(item.value), auth.actor);
    });
    logAction_(auth.actor, "UPDATE", "PENGATURAN", "SETTINGS", "Memperbarui konfigurasi aplikasi.");
    return { success: true, message: "Pengaturan aplikasi berhasil disimpan." };
  });
}
