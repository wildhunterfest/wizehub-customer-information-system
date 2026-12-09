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
  var h = clean_(header).replace(/\*+/g, "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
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
    NO_HP: "PHONE",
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
    SALES: "ASSIGNED_STAFF",
    SERVICE_TYPE: "SERVICE_TYPE",
    LAYANAN: "SERVICE_TYPE",
    BANDWIDTH: "BANDWIDTH",
    BRAND: "BRAND",
    BRANCH: "BRANCH",
    CABANG: "BRANCH",
    SITE_NAME: "SITE_NAME",
    NAMA_SITE: "SITE_NAME",
    SITE: "SITE_NAME",
    IP_ADDRESS: "IP_ADDRESS",
    IP: "IP_ADDRESS",
    CATATAN: "NOTES",
    NOTES: "NOTES"
  };
  return aliases[h] || h;
}

function decodeXmlEntitiesForXlsx_(s) {
  if (!s) return "";
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, function(_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function(_, d) { return String.fromCharCode(parseInt(d, 10)); })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xlsxColLettersToIdx_(letters) {
  var idx = 0;
  for (var i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseXlsxBase64ToGrid_(base64Content) {
  var rawB64 = String(base64Content || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!rawB64) throw new Error("File Excel (.xlsx) kosong.");

  var zipBytes = Utilities.base64Decode(rawB64);
  var zipBlob = Utilities.newBlob(zipBytes, "application/zip", "import.xlsx");
  var entries = Utilities.unzip(zipBlob);
  var fileMap = {};
  entries.forEach(function(blob) {
    var name = String(blob.getName() || "").replace(/\\/g, "/").replace(/^\/+/, "");
    fileMap[name] = blob.getDataAsString("UTF-8");
  });

  var wbXml = fileMap["xl/workbook.xml"] || "";
  var relsXml = fileMap["xl/_rels/workbook.xml.rels"] || "";
  if (!wbXml) throw new Error("Format file .xlsx tidak valid (workbook.xml tidak ditemukan).");

  var sst = [];
  var sstXml = fileMap["xl/sharedStrings.xml"] || "";
  if (sstXml) {
    var siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    var sm;
    while ((sm = siRe.exec(sstXml)) !== null) {
      var tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      var parts = [];
      var tm;
      while ((tm = tRe.exec(sm[1])) !== null) {
        parts.push(decodeXmlEntitiesForXlsx_(tm[1]));
      }
      sst.push(parts.join(""));
    }
  }

  var rels = {};
  var relRe = /<Relationship\b([^>]*?)\/?>/g;
  var rm;
  while ((rm = relRe.exec(relsXml)) !== null) {
    var idM = /Id="([^"]+)"/.exec(rm[1]);
    var tgtM = /Target="([^"]+)"/.exec(rm[1]);
    if (idM && tgtM) {
      var tgt = tgtM[1].replace(/^\/+/, "");
      if (tgt.indexOf("xl/") !== 0) tgt = "xl/" + tgt;
      rels[idM[1]] = tgt;
    }
  }

  var sheets = [];
  var shRe = /<sheet\b([^>]*?)\/?>/g;
  var shm;
  while ((shm = shRe.exec(wbXml)) !== null) {
    var nM = /name="([^"]+)"/.exec(shm[1]);
    var rM = /r:id="([^"]+)"/.exec(shm[1]);
    if (nM && rM && rels[rM[1]]) {
      sheets.push({ name: decodeXmlEntitiesForXlsx_(nM[1]), target: rels[rM[1]] });
    }
  }
  if (!sheets.length) throw new Error("Tidak ada worksheet ditemukan di dalam file .xlsx.");

  var chosen = sheets.find(function(s) { return /form\s*import|pelanggan|customer/i.test(s.name); }) ||
    sheets.find(function(s) { return !/panduan|guide|referensi|reference|petunjuk/i.test(s.name); }) ||
    sheets[0];

  var sheetXml = fileMap[chosen.target] || "";
  if (!sheetXml) throw new Error("Worksheet '" + chosen.name + "' tidak dapat dibaca.");

  var grid = [];
  var rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  var rowM;
  while ((rowM = rowRe.exec(sheetXml)) !== null) {
    var rowArr = [];
    var cellRe = /<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g;
    var cm;
    while ((cm = cellRe.exec(rowM[1])) !== null) {
      var attrs = cm[1] !== undefined ? cm[1] : cm[2];
      var inner = cm[3] || "";
      var refM = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!refM) continue;
      var colIdx = xlsxColLettersToIdx_(refM[1]);
      var tM = /\bt="([^"]*)"/.exec(attrs);
      var type = tM ? tM[1] : "";
      var val = "";
      if (type === "s") {
        var vM = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (vM) {
          var sIdx = parseInt(vM[1], 10);
          val = (sIdx >= 0 && sIdx < sst.length) ? sst[sIdx] : "";
        }
      } else if (type === "inlineStr") {
        var itRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        var iParts = [];
        var itm;
        while ((itm = itRe.exec(inner)) !== null) iParts.push(decodeXmlEntitiesForXlsx_(itm[1]));
        val = iParts.join("");
      } else {
        var nvM = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (nvM) {
          val = decodeXmlEntitiesForXlsx_(nvM[1]);
          if ((type === "" || type === "n") && /^-?\d+\.0+$/.test(val)) {
            val = val.replace(/\.0+$/, "");
          }
        }
      }
      while (rowArr.length <= colIdx) rowArr.push("");
      rowArr[colIdx] = val;
    }
    if (rowArr.some(function(c) { return clean_(c) !== ""; })) {
      grid.push(rowArr);
    }
  }

  return { grid: grid, sheetName: chosen.name };
}

function isTemplateLegendOrSampleRow_(rowVals, mappedHeaders) {
  var nonEmpty = (rowVals || []).map(clean_).filter(Boolean);
  if (!nonEmpty.length) return true;
  var legendTokens = nonEmpty.filter(function(v) {
    return /^(WAJIB|OPSIONAL|WAJIB\s*\([^)]*\))$/i.test(v);
  });
  if (legendTokens.length >= 2 && legendTokens.length >= Math.floor(nonEmpty.length * 0.6)) {
    return true;
  }
  var nameIdx = mappedHeaders.indexOf("CUSTOMER_NAME");
  var firstName = nameIdx >= 0 ? clean_(rowVals[nameIdx]) : clean_(rowVals[0]);
  if (/^\[CONTOH\]/i.test(firstName)) {
    return true;
  }
  return false;
}

function parseCustomerImportRows_(input) {
  var isObj = input && typeof input === "object";
  var sourceFormat = "CSV";
  var sourceSheetName = "";
  var grid = [];

  if (isObj && clean_(input.xlsxBase64)) {
    sourceFormat = "XLSX";
    var parsedXlsx = parseXlsxBase64ToGrid_(input.xlsxBase64);
    grid = parsedXlsx.grid;
    sourceSheetName = parsedXlsx.sheetName;
  } else {
    var csvText = isObj ? String(input.csvText || "") : String(input || "");
    grid = parseCsvText_(csvText);
  }

  if (grid.length < 2) {
    throw new Error("File import harus memiliki baris header dan minimal 1 baris data.");
  }

  var mappedHeaders = grid[0].map(normalizeCsvImportHeader_);
  var rules = getActiveValidationRules_();
  var preview = [];
  var skippedTemplateRows = 0;

  for (var i = 1; i < grid.length; i++) {
    var rowVals = grid[i];
    if (isTemplateLegendOrSampleRow_(rowVals, mappedHeaders)) {
      skippedTemplateRows++;
      continue;
    }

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
      CUSTOMER_SOURCE: sourceFormat === "XLSX" ? "Import Excel" : "Import CSV",
      ASSIGNED_STAFF: "",
      SERVICE_TYPE: "",
      BANDWIDTH: "",
      BRAND: "",
      BRANCH: "",
      SITE_NAME: "",
      IP_ADDRESS: "",
      NOTES: ""
    };

    mappedHeaders.forEach(function(key, idx) {
      if (obj.hasOwnProperty(key) && rowVals[idx] !== undefined && clean_(rowVals[idx]) !== "") {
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

  if (!preview.length && skippedTemplateRows > 0) {
    throw new Error("Belum ada baris data pelanggan yang diisi (hanya baris panduan/contoh '[CONTOH]' yang ditemukan).");
  }

  preview._meta = {
    sourceFormat: sourceFormat,
    sourceSheetName: sourceSheetName,
    skippedTemplateRows: skippedTemplateRows
  };
  return preview;
}

function apiPreviewCustomerImport(sessionToken, payloadOrCsv) {
  requireAuth_(sessionToken, "report:import");
  var rows = parseCustomerImportRows_(payloadOrCsv);
  var meta = rows._meta || {};
  return {
    totalRows: rows.length,
    sourceFormat: meta.sourceFormat || "CSV",
    sourceSheetName: meta.sourceSheetName || "",
    skippedTemplateRows: meta.skippedTemplateRows || 0,
    readyCount: rows.filter(function(r) { return r.status === "READY"; }).length,
    warningCount: rows.filter(function(r) { return r.status === "INCOMPLETE_WARNING" || r.status === "DUPLICATE_WARNING"; }).length,
    invalidCount: rows.filter(function(r) { return r.status === "INVALID"; }).length,
    rows: rows.slice(0, 200)
  };
}

function apiCommitCustomerImport(sessionToken, payloadOrCsv, skipDuplicates) {
  var auth = requireAuth_(sessionToken, "report:import");
  return withLock_(function() {
    var rows = parseCustomerImportRows_(payloadOrCsv);
    var meta = rows._meta || {};
    var srcLabel = meta.sourceFormat || "CSV";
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
      runPeriodicValidationInternal_(auth.actor);
      logAction_(auth.actor, "IMPORT", "CUSTOMER", srcLabel,
        "Mengimpor " + toInsert.length + " pelanggan via " + srcLabel + " (" + skipped.length + " baris dilewati).");
    }

    return {
      success: true,
      sourceFormat: srcLabel,
      importedCount: toInsert.length,
      skippedCount: skipped.length,
      skipped: skipped,
      message: toInsert.length + " pelanggan berhasil diimpor via " + srcLabel + ", " + skipped.length + " baris dilewati."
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
