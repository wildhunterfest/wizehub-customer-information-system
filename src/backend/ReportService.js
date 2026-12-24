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
  } else if (kind === "datacenter") {
    var invDc = apiGetInventoryOverview(sessionToken);
    var dcById = {};
    (invDc.dataCenters || []).forEach(function(d) { dcById[clean_(d.DC_ID)] = d; });
    var rackByDc = {};
    (invDc.racks || []).forEach(function(r) {
      var k = clean_(r.DC_ID);
      if (!rackByDc[k]) rackByDc[k] = [];
      rackByDc[k].push(r);
    });
    var swByRack = {};
    (invDc.switches || []).forEach(function(s) {
      var k = clean_(s.RACK_ID);
      if (!swByRack[k]) swByRack[k] = [];
      swByRack[k].push(s);
    });
    var portCountBySw = {};
    (invDc.ports || []).forEach(function(p) {
      var k = clean_(p.SWITCH_ID);
      portCountBySw[k] = (portCountBySw[k] || 0) + 1;
    });
    headers = [
      "DC_CODE", "DC_NAME", "DC_LOCATION", "DC_STATUS",
      "RACK_NAME", "RACK_LOCATION", "RACK_TYPE", "RACK_SIZE", "POWER_CAPACITY",
      "WEIGHT_RACK", "WEIGHT_MAX", "TYPE_MMR", "TENANT", "RACK_STATUS",
      "SWITCH_HOSTNAME", "SWITCH_VENDOR", "SWITCH_MODEL", "MANAGEMENT_IP",
      "PORT_COUNT", "SWITCH_STATUS", "NOTES"
    ];
    rows = [];
    (invDc.dataCenters || []).forEach(function(dc) {
      var rks = rackByDc[clean_(dc.DC_ID)] || [];
      if (!rks.length) {
        rows.push([
          dc.DC_CODE, dc.DC_NAME, dc.LOCATION, dc.STATUS,
          "", "", "", "", "", "", "", "", "", "",
          "", "", "", "", 0, "", dc.NOTES || ""
        ]);
        return;
      }
      rks.forEach(function(rk) {
        var sws = swByRack[clean_(rk.RACK_ID)] || [];
        if (!sws.length) {
          rows.push([
            dc.DC_CODE, dc.DC_NAME, dc.LOCATION, dc.STATUS,
            rk.RACK_NAME, rk.LOCATION, rk.RACK_TYPE, rk.RACK_SIZE, rk.POWER_CAPACITY,
            rk.WEIGHT_RACK, rk.WEIGHT_MAX, rk.TYPE_MMR, rk.TENANT, rk.STATUS,
            "", "", "", "", 0, "", rk.NOTES || ""
          ]);
          return;
        }
        sws.forEach(function(sw) {
          rows.push([
            dc.DC_CODE, dc.DC_NAME, dc.LOCATION, dc.STATUS,
            rk.RACK_NAME, rk.LOCATION, rk.RACK_TYPE, rk.RACK_SIZE, rk.POWER_CAPACITY,
            rk.WEIGHT_RACK, rk.WEIGHT_MAX, rk.TYPE_MMR, rk.TENANT, rk.STATUS,
            sw.HOSTNAME, sw.VENDOR, sw.MODEL, sw.MANAGEMENT_IP || "",
            portCountBySw[clean_(sw.SWITCH_ID)] || 0, sw.STATUS, rk.NOTES || ""
          ]);
        });
      });
    });
    filename = "inventaris-data-center-export.csv";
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
    ID_PELANGGAN: "ID_PELANGGAN",
    EXTERNAL_CUSTOMER_ID: "ID_PELANGGAN",
    CUSTOMER_CODE: "ID_PELANGGAN",
    CID_ERP: "ID_PELANGGAN",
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

function parseXlsxSheetXmlToGrid_(sheetXml, sst) {
  var grid = [];
  if (!sheetXml) return grid;
  var rowMap = {};
  var rowNums = [];
  var fallbackRow = 0;
  var rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  var rowM;
  while ((rowM = rowRe.exec(sheetXml)) !== null) {
    var rAttrM = /\br="(\d+)"/.exec(rowM[1] || "");
    var rowNum = rAttrM ? parseInt(rAttrM[1], 10) : (fallbackRow + 1);
    fallbackRow = rowNum;
    var rowArr = rowMap[rowNum] || [];
    var cellRe = /<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g;
    var cm;
    while ((cm = cellRe.exec(rowM[2])) !== null) {
      var attrs = cm[1] !== undefined ? cm[1] : cm[2];
      var inner = cm[3] || "";
      var refM = /\br="([A-Z]+)(\d+)"/.exec(attrs);
      if (!refM) continue;
      var colIdx = xlsxColLettersToIdx_(refM[1]);
      rowNum = parseInt(refM[2], 10);
      if (!rowMap[rowNum]) rowArr = [];
      else rowArr = rowMap[rowNum];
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
      rowMap[rowNum] = rowArr;
    }
  }

  // Propagate vertically merged cells (e.g. A3:A32 client block owner) into existing non-empty rows
  var mergeRe = /<mergeCell\b[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g;
  var mm;
  while ((mm = mergeRe.exec(sheetXml)) !== null) {
    var c1 = xlsxColLettersToIdx_(mm[1]);
    var r1 = parseInt(mm[2], 10);
    var r2 = parseInt(mm[4], 10);
    if (r2 <= r1) continue;
    var topRow = rowMap[r1];
    var topVal = (topRow && topRow[c1] !== undefined) ? topRow[c1] : "";
    if (clean_(topVal) === "") continue;
    for (var mr = r1 + 1; mr <= r2; mr++) {
      var targetRow = rowMap[mr];
      if (!targetRow) continue;
      while (targetRow.length <= c1) targetRow.push("");
      if (clean_(targetRow[c1]) === "") {
        targetRow[c1] = topVal;
      }
    }
  }

  rowNums = Object.keys(rowMap).map(function(k) { return parseInt(k, 10); }).sort(function(a, b) { return a - b; });
  for (var ri = 0; ri < rowNums.length; ri++) {
    var arr = rowMap[rowNums[ri]];
    if (arr && arr.some(function(c) { return clean_(c) !== ""; })) {
      grid.push(arr);
    }
  }
  return grid;
}

function parseXlsxBase64AllSheets_(base64Content) {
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
      var target = rels[rM[1]];
      sheets.push({
        name: decodeXmlEntitiesForXlsx_(nM[1]),
        grid: parseXlsxSheetXmlToGrid_(fileMap[target] || "", sst)
      });
    }
  }
  if (!sheets.length) throw new Error("Tidak ada worksheet ditemukan di dalam file .xlsx.");
  return sheets;
}

function parseXlsxBase64ToGrid_(base64Content) {
  var sheets = parseXlsxBase64AllSheets_(base64Content);
  var chosen = sheets.find(function(s) { return /form\s*import|pelanggan|customer|local\s*loop|data\s*center|inventaris|ipam|subnet|prefix/i.test(s.name); }) ||
    sheets.find(function(s) { return !/panduan|guide|referensi|reference|petunjuk/i.test(s.name); }) ||
    sheets[0];

  if (!chosen || !chosen.grid) throw new Error("Worksheet tidak dapat dibaca.");
  return { grid: chosen.grid, sheetName: chosen.name };
}

function isTemplateLegendOrSampleRow_(rowVals, mappedHeaders) {
  var nonEmpty = (rowVals || []).map(clean_).filter(Boolean);
  if (!nonEmpty.length) return true;
  var legendTokens = nonEmpty.filter(function(v) {
    return /^(WAJIB|OPSIONAL|WAJIB\s*\([^)]*\)|WAJIB\s*\/\s*.*)$/i.test(v);
  });
  if (legendTokens.length >= 2 && legendTokens.length >= Math.floor(nonEmpty.length * 0.6)) {
    return true;
  }
  var keyCols = ["CUSTOMER_NAME", "DC_CODE", "DC_NAME", "RACK_NAME"];
  for (var k = 0; k < keyCols.length; k++) {
    var kIdx = mappedHeaders ? mappedHeaders.indexOf(keyCols[k]) : -1;
    if (kIdx >= 0 && /^\[CONTOH\]/i.test(clean_(rowVals[kIdx]))) return true;
  }
  for (var c = 0; c < Math.min(3, (rowVals || []).length); c++) {
    if (/^\[CONTOH\]/i.test(clean_(rowVals[c]))) return true;
  }
  return false;
}

function readImportInputToGrid_(input) {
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
  return {
    grid: grid,
    sourceFormat: sourceFormat,
    sourceSheetName: sourceSheetName
  };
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
  var seenBatchExtIds = {};
  var seenBatchNames = {};

  for (var i = 1; i < grid.length; i++) {
    var rowVals = grid[i];
    if (isTemplateLegendOrSampleRow_(rowVals, mappedHeaders)) {
      skippedTemplateRows++;
      continue;
    }

    var obj = {
      ID_PELANGGAN: "",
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

    // Also flag intra-batch duplicates (same ID_PELANGGAN or normalized company name within this import file)
    var bExtId = typeof normalizeExternalCustomerId_ === "function" ? normalizeExternalCustomerId_(obj.ID_PELANGGAN) : clean_(obj.ID_PELANGGAN).toUpperCase();
    var bNormName = typeof normalizeDedupCompanyName_ === "function" ? normalizeDedupCompanyName_(obj.COMPANY_NAME || obj.CUSTOMER_NAME) : "";
    if (bExtId && seenBatchExtIds[bExtId]) {
      duplicates.push({
        customerId: "BATCH-ROW-" + seenBatchExtIds[bExtId],
        externalId: bExtId,
        customerName: obj.CUSTOMER_NAME,
        exactExternalIdMatch: true,
        reasons: ["ID Pelanggan identik dengan baris #" + seenBatchExtIds[bExtId] + " pada file yang sama"]
      });
    } else if (bExtId) {
      seenBatchExtIds[bExtId] = i + 1;
    }
    if (bNormName && seenBatchNames[bNormName] && !bExtId) {
      duplicates.push({
        customerId: "BATCH-ROW-" + seenBatchNames[bNormName],
        customerName: obj.CUSTOMER_NAME,
        reasons: ["Nama perusahaan identik dengan baris #" + seenBatchNames[bNormName] + " pada file yang sama"]
      });
    } else if (bNormName && !seenBatchNames[bNormName]) {
      seenBatchNames[bNormName] = i + 1;
    }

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

    var existingExtIdSet = {};
    existingCustomers.forEach(function(c) {
      if (isTrue_(c.IS_DELETED)) return;
      var ne = typeof normalizeExternalCustomerId_ === "function"
        ? normalizeExternalCustomerId_(c.ID_PELANGGAN, parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {}))
        : clean_(c.ID_PELANGGAN).toUpperCase();
      if (ne) existingExtIdSet[ne] = clean_(c.CUSTOMER_ID);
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
      var itemExtId = typeof normalizeExternalCustomerId_ === "function"
        ? normalizeExternalCustomerId_(item.data && item.data.ID_PELANGGAN)
        : clean_(item.data && item.data.ID_PELANGGAN).toUpperCase();
      if (itemExtId && existingExtIdSet[itemExtId]) {
        skipped.push({ rowNumber: item.rowNumber, reason: "Duplikat ID_PELANGGAN '" + itemExtId + "' (sudah terdaftar di " + existingExtIdSet[itemExtId] + ") — dilewati untuk mencegah CUSTOMER_ID ganda" });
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
      if (itemExtId) existingExtIdSet[itemExtId] = id;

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
      importType: "customers",
      sourceFormat: srcLabel,
      importedCount: toInsert.length,
      skippedCount: skipped.length,
      skipped: skipped,
      message: toInsert.length + " pelanggan berhasil diimpor via " + srcLabel + ", " + skipped.length + " baris dilewati."
    };
  });
}

function normalizeLocalLoopImportHeader_(header) {
  var h = clean_(header).replace(/\*+/g, "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  var aliases = {
    CUSTOMER_NAME: "CUSTOMER_NAME",
    PERUSAHAAN: "CUSTOMER_NAME",
    COMPANY: "CUSTOMER_NAME",
    COMPANY_NAME: "CUSTOMER_NAME",
    PELANGGAN: "CUSTOMER_NAME",
    NAMA_PELANGGAN: "CUSTOMER_NAME",
    DATA_CENTER: "DATA_CENTER",
    DATA_CENTER_POP: "DATA_CENTER",
    DC: "DATA_CENTER",
    DC_CODE: "DATA_CENTER",
    POP: "DATA_CENTER",
    SWITCH_HOSTNAME: "SWITCH_HOSTNAME",
    SWITCH: "SWITCH_HOSTNAME",
    SWITCH_A: "SWITCH_HOSTNAME",
    HOSTNAME: "SWITCH_HOSTNAME",
    PORT_NAME: "PORT_NAME",
    PORT: "PORT_NAME",
    PORT_A: "PORT_NAME",
    VLAN_MODE: "VLAN_MODE",
    MODE_VLAN: "VLAN_MODE",
    MODE: "VLAN_MODE",
    VLAN_ID: "VLAN_ID",
    VLAN: "VLAN_ID",
    S_VLAN: "VLAN_ID",
    SITE_NAME: "SITE_NAME",
    SITE: "SITE_NAME",
    NAMA_SITE: "SITE_NAME",
    SERVICE_NAME: "SERVICE_NAME",
    LAYANAN: "SERVICE_NAME",
    NAMA_LAYANAN: "SERVICE_NAME",
    SERVICE_TYPE: "SERVICE_NAME",
    RACK_NAME: "RACK_NAME",
    RACK: "RACK_NAME",
    ALLOWED_VLANS: "ALLOWED_VLANS",
    ALLOWED_VLAN: "ALLOWED_VLANS",
    PAIR_DATA_CENTER: "PAIR_DATA_CENTER",
    DATA_CENTER_PASANGAN: "PAIR_DATA_CENTER",
    DC_PASANGAN: "PAIR_DATA_CENTER",
    DATA_CENTER_B: "PAIR_DATA_CENTER",
    PAIR_SWITCH: "PAIR_SWITCH",
    SWITCH_PASANGAN: "PAIR_SWITCH",
    SWITCH_B: "PAIR_SWITCH",
    PAIR_PORT: "PAIR_PORT",
    PORT_SWITCH_PASANGAN: "PAIR_PORT",
    PORT_PASANGAN: "PAIR_PORT",
    PORT_B: "PAIR_PORT",
    BANDWIDTH: "BANDWIDTH",
    BW: "BANDWIDTH",
    BRAND: "BRAND",
    IP_ADDRESS: "IP_ADDRESS",
    IP: "IP_ADDRESS",
    SERVICE_STATUS: "SERVICE_STATUS",
    STATUS: "SERVICE_STATUS",
    NOTES: "NOTES",
    KETERANGAN: "NOTES",
    CATATAN: "NOTES"
  };
  return aliases[h] || h;
}

function parseLocalLoopImportRows_(input) {
  var read = readImportInputToGrid_(input);
  var grid = read.grid;
  var mappedHeaders = grid[0].map(normalizeLocalLoopImportHeader_);
  var validModes = { access: "Access", trunk: "Trunk", hybrid: "Hybrid", qinq: "QinQ" };
  var preview = [];
  var skippedTemplateRows = 0;

  for (var i = 1; i < grid.length; i++) {
    var rowVals = grid[i];
    if (isTemplateLegendOrSampleRow_(rowVals, mappedHeaders)) {
      skippedTemplateRows++;
      continue;
    }

    var obj = {
      CUSTOMER_NAME: "",
      DATA_CENTER: "",
      SWITCH_HOSTNAME: "",
      PORT_NAME: "",
      VLAN_MODE: "",
      VLAN_ID: "",
      SITE_NAME: "",
      SERVICE_NAME: "",
      RACK_NAME: "",
      ALLOWED_VLANS: "",
      PAIR_DATA_CENTER: "",
      PAIR_SWITCH: "",
      PAIR_PORT: "",
      BANDWIDTH: "",
      BRAND: "",
      IP_ADDRESS: "",
      SERVICE_STATUS: "Active",
      NOTES: ""
    };

    mappedHeaders.forEach(function(key, idx) {
      if (obj.hasOwnProperty(key) && rowVals[idx] !== undefined && clean_(rowVals[idx]) !== "") {
        obj[key] = clean_(rowVals[idx]);
      }
    });
    if (!obj.SERVICE_STATUS) obj.SERVICE_STATUS = "Active";
    if (obj.DATA_CENTER) obj.DATA_CENTER = obj.DATA_CENTER.toUpperCase();
    if (obj.PAIR_DATA_CENTER) obj.PAIR_DATA_CENTER = obj.PAIR_DATA_CENTER.toUpperCase();

    var errors = [];
    var warnings = [];
    if (!obj.CUSTOMER_NAME) errors.push("CUSTOMER_NAME wajib diisi");
    if (!obj.DATA_CENTER) errors.push("DATA_CENTER wajib diisi");
    if (!obj.SWITCH_HOSTNAME) errors.push("SWITCH_HOSTNAME wajib diisi");
    if (!obj.PORT_NAME) errors.push("PORT_NAME wajib diisi");

    var modeKey = obj.VLAN_MODE.toLowerCase();
    if (!obj.VLAN_MODE) {
      errors.push("VLAN_MODE wajib diisi (Access/Trunk/Hybrid/QinQ)");
    } else if (!validModes[modeKey]) {
      errors.push("VLAN_MODE tidak valid: '" + obj.VLAN_MODE + "' (gunakan Access/Trunk/Hybrid/QinQ)");
    } else {
      obj.VLAN_MODE = validModes[modeKey];
    }

    var combinedVlanRaw = obj.ALLOWED_VLANS || obj.VLAN_ID;
    if ((obj.VLAN_MODE === "Trunk" || obj.VLAN_MODE === "Hybrid") && obj.VLAN_ID && obj.ALLOWED_VLANS) {
      combinedVlanRaw = dedupeVlanString_(obj.VLAN_ID + "," + obj.ALLOWED_VLANS);
    } else if (!combinedVlanRaw) {
      errors.push("VLAN_ID wajib diisi (angka 2–4094)");
    }

    if (combinedVlanRaw) {
      var tokens = combinedVlanRaw.split(/[,\s;]+/).map(clean_).filter(Boolean);
      var badTok = tokens.filter(function(tok) {
        if (/^\d+-\d+$/.test(tok)) {
          var parts = tok.split("-").map(Number);
          return parts[0] < 1 || parts[1] > 4094 || parts[0] > parts[1];
        }
        var n = Number(tok);
        return !/^\d+$/.test(tok) || n < 1 || n > 4094;
      });
      if (badTok.length) errors.push("VLAN tidak valid: " + badTok.join(", "));
    }

    if (obj.PAIR_DATA_CENTER && (!obj.PAIR_SWITCH || !obj.PAIR_PORT)) {
      warnings.push("Pasangan Ujung B belum lengkap (Switch/Port pasangan opsional)");
    }

    var status = errors.length > 0 ? "INVALID" : (warnings.length > 0 ? "WARNING" : "READY");
    preview.push({
      rowNumber: i + 1,
      data: obj,
      status: status,
      errors: errors.concat(warnings),
      duplicates: []
    });
  }

  if (!preview.length && skippedTemplateRows > 0) {
    throw new Error("Belum ada baris data Local Loop yang diisi (hanya baris panduan/contoh '[CONTOH]' yang ditemukan).");
  }

  preview._meta = {
    sourceFormat: read.sourceFormat,
    sourceSheetName: read.sourceSheetName,
    skippedTemplateRows: skippedTemplateRows
  };
  return preview;
}

function commitLocalLoopBatchImport_(auth, payloadOrCsv) {
  return withLock_(function() {
    var rows = parseLocalLoopImportRows_(payloadOrCsv);
    var meta = rows._meta || {};
    var srcLabel = meta.sourceFormat || "CSV";
    var validRows = [];
    var skipped = [];

    rows.forEach(function(item) {
      if (item.status === "INVALID") {
        skipped.push({ rowNumber: item.rowNumber, reason: item.errors.join("; ") });
      } else {
        validRows.push(item.data);
      }
    });

    if (!validRows.length) {
      throw new Error("Tidak ada baris Local Loop yang valid untuk diimpor (" + skipped.length + " baris INVALID).");
    }

    var csvHeaders = [
      "No", "PERUSAHAAN", "Site", "Layanan",
      "Data Center/POP", "Switch", "Port",
      "Data Center Pasangan", "Switch Pasangan", "Port Switch Pasangan",
      "Vlan", "Mode Vlan", "Keterangan"
    ];
    var csvLines = [csvHeaders.map(escapeCsvCell_).join(",")];

    validRows.forEach(function(d, idx) {
      var svcText = d.SERVICE_NAME || "Local Loop";
      if (d.BANDWIDTH && svcText.toLowerCase().indexOf(d.BANDWIDTH.toLowerCase()) === -1) {
        svcText = svcText + " " + d.BANDWIDTH;
      }
      var vlanOut = d.VLAN_ID;
      if ((d.VLAN_MODE === "Trunk" || d.VLAN_MODE === "Hybrid") && d.ALLOWED_VLANS) {
        vlanOut = d.VLAN_ID ? dedupeVlanString_(d.VLAN_ID + "," + d.ALLOWED_VLANS) : d.ALLOWED_VLANS;
      }
      var noteParts = [];
      if (d.SERVICE_STATUS && d.SERVICE_STATUS.toLowerCase() !== "active") noteParts.push(d.SERVICE_STATUS);
      if (d.BRAND) noteParts.push("Brand: " + d.BRAND);
      if (d.IP_ADDRESS) noteParts.push("IP: " + d.IP_ADDRESS);
      if (d.RACK_NAME) noteParts.push("Rack: " + d.RACK_NAME);
      if (d.NOTES) noteParts.push(d.NOTES);

      var lineVals = [
        String(idx + 1),
        d.CUSTOMER_NAME,
        d.SITE_NAME,
        svcText,
        d.DATA_CENTER,
        d.SWITCH_HOSTNAME,
        d.PORT_NAME,
        d.PAIR_DATA_CENTER,
        d.PAIR_SWITCH,
        d.PAIR_PORT,
        vlanOut,
        d.VLAN_MODE,
        noteParts.join(" | ")
      ];
      csvLines.push(lineVals.map(escapeCsvCell_).join(","));
    });

    var llRes = importLocalLoopRecordsInternal_(auth.actor, {
      mode: "csv",
      csvText: csvLines.join("\r\n")
    });

    return Object.assign({}, llRes, {
      importType: "localloop",
      sourceFormat: srcLabel,
      importedCount: validRows.length,
      skippedCount: skipped.length,
      skipped: skipped,
      message: "Import Local Loop (" + srcLabel + ") selesai: " + validRows.length + " baris diproses (" +
        llRes.connectionsCreated + " interkoneksi baru, " + llRes.customersCreated + " pelanggan baru, " +
        llRes.dcsCreated + " DC baru, " + llRes.switchesCreated + " switch baru, " + skipped.length + " dilewati)."
    });
  });
}

function normalizeDataCenterImportHeader_(header) {
  var h = clean_(header).replace(/\*+/g, "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  var aliases = {
    DC_CODE: "DC_CODE",
    KODE_DC: "DC_CODE",
    DATA_CENTER: "DC_CODE",
    DC: "DC_CODE",
    DC_NAME: "DC_NAME",
    NAMA_DC: "DC_NAME",
    NAMA_DATA_CENTER: "DC_NAME",
    DC_LOCATION: "DC_LOCATION",
    LOKASI_DC: "DC_LOCATION",
    RACK_NAME: "RACK_NAME",
    NAMA_RACK: "RACK_NAME",
    RACK: "RACK_NAME",
    RACK_LOCATION: "RACK_LOCATION",
    LOKASI_RACK: "RACK_LOCATION",
    LOCATION: "RACK_LOCATION",
    RACK_TYPE: "RACK_TYPE",
    TIPE_RACK: "RACK_TYPE",
    RACK_SIZE: "RACK_SIZE",
    UKURAN_RACK: "RACK_SIZE",
    POWER_CAPACITY: "POWER_CAPACITY",
    POWER: "POWER_CAPACITY",
    DAYA: "POWER_CAPACITY",
    WEIGHT_RACK: "WEIGHT_RACK",
    BERAT_RACK: "WEIGHT_RACK",
    WEIGHT_MAX: "WEIGHT_MAX",
    BEBAN_MAKSIMUM: "WEIGHT_MAX",
    TYPE_MMR: "TYPE_MMR",
    MMR: "TYPE_MMR",
    TENANT: "TENANT",
    SWITCH_HOSTNAME: "SWITCH_HOSTNAME",
    HOSTNAME: "SWITCH_HOSTNAME",
    SWITCH: "SWITCH_HOSTNAME",
    SWITCH_VENDOR: "SWITCH_VENDOR",
    VENDOR: "SWITCH_VENDOR",
    SWITCH_MODEL: "SWITCH_MODEL",
    MODEL: "SWITCH_MODEL",
    MANAGEMENT_IP: "MANAGEMENT_IP",
    IP_MGMT: "MANAGEMENT_IP",
    MGMT_IP: "MANAGEMENT_IP",
    INITIAL_PORT_COUNT: "INITIAL_PORT_COUNT",
    PORT_COUNT: "INITIAL_PORT_COUNT",
    JUMLAH_PORT: "INITIAL_PORT_COUNT",
    PORT_PREFIX: "PORT_PREFIX",
    PREFIX_PORT: "PORT_PREFIX",
    PORT_TYPE: "PORT_TYPE",
    TIPE_PORT: "PORT_TYPE",
    UPLINK_PORT_COUNT: "UPLINK_PORT_COUNT",
    JUMLAH_UPLINK: "UPLINK_PORT_COUNT",
    STATUS: "STATUS",
    NOTES: "NOTES",
    CATATAN: "NOTES",
    KETERANGAN: "NOTES"
  };
  return aliases[h] || h;
}

function parseDataCenterImportRows_(input) {
  var read = readImportInputToGrid_(input);
  var grid = read.grid;
  var mappedHeaders = grid[0].map(normalizeDataCenterImportHeader_);
  var existingDcs = readObjects_(DB.DC);
  var existingRacks = readObjects_(DB.RACK);
  var existingSwitches = readObjects_(DB.SWITCH);

  var dcByCode = {};
  existingDcs.forEach(function(d) { dcByCode[clean_(d.DC_CODE).toUpperCase()] = d; });
  var rackKeyMap = {};
  existingRacks.forEach(function(r) {
    rackKeyMap[clean_(r.DC_ID) + "|" + clean_(r.RACK_NAME).toLowerCase()] = r;
  });
  var swByHost = {};
  existingSwitches.forEach(function(s) { swByHost[clean_(s.HOSTNAME).toLowerCase()] = s; });

  var preview = [];
  var skippedTemplateRows = 0;

  for (var i = 1; i < grid.length; i++) {
    var rowVals = grid[i];
    if (isTemplateLegendOrSampleRow_(rowVals, mappedHeaders)) {
      skippedTemplateRows++;
      continue;
    }

    var obj = {
      DC_CODE: "",
      DC_NAME: "",
      DC_LOCATION: "",
      RACK_NAME: "",
      RACK_LOCATION: "",
      RACK_TYPE: "",
      RACK_SIZE: "",
      POWER_CAPACITY: "",
      WEIGHT_RACK: "",
      WEIGHT_MAX: "",
      TYPE_MMR: "",
      TENANT: "",
      SWITCH_HOSTNAME: "",
      SWITCH_VENDOR: "",
      SWITCH_MODEL: "",
      MANAGEMENT_IP: "",
      INITIAL_PORT_COUNT: "",
      PORT_PREFIX: "",
      PORT_TYPE: "",
      UPLINK_PORT_COUNT: "",
      STATUS: "Active",
      NOTES: ""
    };

    mappedHeaders.forEach(function(key, idx) {
      if (obj.hasOwnProperty(key) && rowVals[idx] !== undefined && clean_(rowVals[idx]) !== "") {
        obj[key] = clean_(rowVals[idx]);
      }
    });
    if (obj.DC_CODE) obj.DC_CODE = obj.DC_CODE.toUpperCase();
    if (!obj.STATUS) obj.STATUS = "Active";

    var errors = [];
    var warnings = [];
    if (!obj.DC_CODE) errors.push("DC_CODE wajib diisi");
    if (!obj.DC_NAME) errors.push("DC_NAME wajib diisi");
    if (!obj.RACK_NAME) errors.push("RACK_NAME wajib diisi");

    var pCount = obj.INITIAL_PORT_COUNT ? parseInt(obj.INITIAL_PORT_COUNT, 10) : 0;
    var uCount = obj.UPLINK_PORT_COUNT ? parseInt(obj.UPLINK_PORT_COUNT, 10) : 0;
    if (obj.INITIAL_PORT_COUNT && (isNaN(pCount) || pCount < 0 || pCount > 128)) {
      errors.push("INITIAL_PORT_COUNT harus angka 0–128");
    }
    if (obj.UPLINK_PORT_COUNT && (isNaN(uCount) || uCount < 0 || uCount > Math.max(pCount, 0))) {
      errors.push("UPLINK_PORT_COUNT tidak boleh melebihi INITIAL_PORT_COUNT");
    }

    var exDc = obj.DC_CODE ? dcByCode[obj.DC_CODE] : null;
    var exRack = exDc ? rackKeyMap[clean_(exDc.DC_ID) + "|" + obj.RACK_NAME.toLowerCase()] : null;
    var exSw = obj.SWITCH_HOSTNAME ? swByHost[obj.SWITCH_HOSTNAME.toLowerCase()] : null;
    if (exRack) warnings.push("Rack sudah ada (spesifikasi akan diperbarui)");
    if (exSw) warnings.push("Switch sudah ada (metadata akan diperbarui)");

    var status = errors.length > 0 ? "INVALID" : (warnings.length > 0 ? "UPDATE_WARNING" : "READY");
    preview.push({
      rowNumber: i + 1,
      data: obj,
      status: status,
      errors: errors.concat(warnings),
      duplicates: []
    });
  }

  if (!preview.length && skippedTemplateRows > 0) {
    throw new Error("Belum ada baris data Inventaris Data Center yang diisi (hanya baris panduan/contoh '[CONTOH]' yang ditemukan).");
  }

  preview._meta = {
    sourceFormat: read.sourceFormat,
    sourceSheetName: read.sourceSheetName,
    skippedTemplateRows: skippedTemplateRows
  };
  return preview;
}

function commitDataCenterBatchImport_(auth, payloadOrCsv) {
  return withLock_(function() {
    var rows = parseDataCenterImportRows_(payloadOrCsv);
    var meta = rows._meta || {};
    var srcLabel = meta.sourceFormat || "CSV";

    var allDcs = readObjects_(DB.DC);
    var allRacks = readObjects_(DB.RACK);
    var allSwitches = readObjects_(DB.SWITCH);
    var allPorts = readObjects_(DB.PORT);

    var dcByCode = {};
    allDcs.forEach(function(d) { dcByCode[clean_(d.DC_CODE).toUpperCase()] = d; });
    var rackByKey = {};
    allRacks.forEach(function(r) { rackByKey[clean_(r.DC_ID) + "|" + clean_(r.RACK_NAME).toLowerCase()] = r; });
    var swByHost = {};
    allSwitches.forEach(function(s) { swByHost[clean_(s.HOSTNAME).toLowerCase()] = s; });
    var portCountBySw = {};
    allPorts.forEach(function(p) {
      var sid = clean_(p.SWITCH_ID);
      portCountBySw[sid] = (portCountBySw[sid] || 0) + 1;
    });

    var maxSeq = function(list, field, prefix) {
      var mx = 0;
      var re = new RegExp("^" + prefix + "-(\\d+)$", "i");
      list.forEach(function(item) {
        var m = clean_(item[field]).match(re);
        if (m) mx = Math.max(mx, parseInt(m[1], 10));
      });
      return mx;
    };
    var pad4 = function(n) { var s = String(n); while (s.length < 4) s = "0" + s; return s; };

    var nextDcNum = maxSeq(allDcs, "DC_ID", "DC");
    var nextRackNum = maxSeq(allRacks, "RACK_ID", "RCK");
    var nextSwNum = maxSeq(allSwitches, "SWITCH_ID", "SW");
    var nextPortNum = maxSeq(allPorts, "PORT_ID", "PRT");

    var newDcs = [], dirtyDcs = {};
    var newRacks = [], dirtyRacks = {};
    var newSwitches = [], dirtySwitches = {};
    var newPorts = [];
    var skipped = [];
    var processedRows = 0;

    rows.forEach(function(item) {
      if (item.status === "INVALID") {
        skipped.push({ rowNumber: item.rowNumber, reason: item.errors.join("; ") });
        return;
      }
      var d = item.data;
      processedRows++;

      // 1. Upsert DC
      var dc = dcByCode[d.DC_CODE];
      if (!dc) {
        nextDcNum++;
        dc = {
          DC_ID: "DC-" + pad4(nextDcNum),
          DC_CODE: d.DC_CODE,
          DC_NAME: d.DC_NAME,
          LOCATION: d.DC_LOCATION || "",
          STATUS: d.STATUS || "Active",
          NOTES: ""
        };
        newDcs.push(dc);
        dcByCode[d.DC_CODE] = dc;
      } else {
        var dcChanged = false;
        if (d.DC_NAME && dc.DC_NAME !== d.DC_NAME) { dc.DC_NAME = d.DC_NAME; dcChanged = true; }
        if (d.DC_LOCATION && dc.LOCATION !== d.DC_LOCATION) { dc.LOCATION = d.DC_LOCATION; dcChanged = true; }
        if (dcChanged && dc._row) dirtyDcs[dc.DC_ID] = dc;
      }

      // 2. Upsert Rack
      var rKey = clean_(dc.DC_ID) + "|" + d.RACK_NAME.toLowerCase();
      var rack = rackByKey[rKey];
      if (!rack) {
        nextRackNum++;
        rack = {
          RACK_ID: "RCK-" + pad4(nextRackNum),
          DC_ID: dc.DC_ID,
          RACK_NAME: d.RACK_NAME,
          LOCATION: d.RACK_LOCATION || d.DC_LOCATION || "",
          STATUS: d.STATUS || "Active",
          RACK_TYPE: d.RACK_TYPE || "",
          RACK_SIZE: d.RACK_SIZE || "",
          POWER_CAPACITY: d.POWER_CAPACITY || "",
          WEIGHT_RACK: d.WEIGHT_RACK || "",
          WEIGHT_MAX: d.WEIGHT_MAX || "",
          TYPE_MMR: d.TYPE_MMR || "",
          TENANT: d.TENANT || "",
          NOTES: d.NOTES || ""
        };
        newRacks.push(rack);
        rackByKey[rKey] = rack;
      } else {
        var rFields = [
          ["LOCATION", d.RACK_LOCATION],
          ["RACK_TYPE", d.RACK_TYPE],
          ["RACK_SIZE", d.RACK_SIZE],
          ["POWER_CAPACITY", d.POWER_CAPACITY],
          ["WEIGHT_RACK", d.WEIGHT_RACK],
          ["WEIGHT_MAX", d.WEIGHT_MAX],
          ["TYPE_MMR", d.TYPE_MMR],
          ["TENANT", d.TENANT],
          ["NOTES", d.NOTES]
        ];
        var rkChanged = false;
        rFields.forEach(function(pair) {
          if (pair[1] && clean_(rack[pair[0]]) !== pair[1]) {
            rack[pair[0]] = pair[1];
            rkChanged = true;
          }
        });
        if (rkChanged && rack._row) dirtyRacks[rack.RACK_ID] = rack;
      }

      // 3. Optional Switch & Auto Port Generation
      if (d.SWITCH_HOSTNAME) {
        var swKey = d.SWITCH_HOSTNAME.toLowerCase();
        var sw = swByHost[swKey];
        if (!sw) {
          nextSwNum++;
          sw = {
            SWITCH_ID: "SW-" + pad4(nextSwNum),
            RACK_ID: rack.RACK_ID,
            HOSTNAME: d.SWITCH_HOSTNAME,
            VENDOR: d.SWITCH_VENDOR || "",
            MODEL: d.SWITCH_MODEL || "",
            MANAGEMENT_IP: d.MANAGEMENT_IP || "",
            STATUS: d.STATUS || "Active",
            SUPPORTS_HYBRID: true
          };
          newSwitches.push(sw);
          swByHost[swKey] = sw;
        } else {
          var swChanged = false;
          if (d.SWITCH_VENDOR && clean_(sw.VENDOR) !== d.SWITCH_VENDOR) { sw.VENDOR = d.SWITCH_VENDOR; swChanged = true; }
          if (d.SWITCH_MODEL && clean_(sw.MODEL) !== d.SWITCH_MODEL) { sw.MODEL = d.SWITCH_MODEL; swChanged = true; }
          if (d.MANAGEMENT_IP && clean_(sw.MANAGEMENT_IP) !== d.MANAGEMENT_IP) { sw.MANAGEMENT_IP = d.MANAGEMENT_IP; swChanged = true; }
          if (swChanged && sw._row) dirtySwitches[sw.SWITCH_ID] = sw;
        }

        var portCount = d.INITIAL_PORT_COUNT ? parseInt(d.INITIAL_PORT_COUNT, 10) : 0;
        var existingPCount = portCountBySw[sw.SWITCH_ID] || 0;
        if (portCount > 0 && existingPCount === 0) {
          var uplinkCount = Math.min(portCount, Math.max(0, parseInt(d.UPLINK_PORT_COUNT, 10) || 0));
          var prefix = d.PORT_PREFIX || (/ruijie/i.test(sw.VENDOR) ? "Te0/" : /juniper/i.test(sw.VENDOR) ? "et-0/0/" : /huawei/i.test(sw.VENDOR) ? "10GE1/0/" : "Ethernet1/");
          var pType = d.PORT_TYPE || "10G SFP+";
          var clientCap = portCount - uplinkCount;
          for (var pi = 1; pi <= portCount; pi++) {
            nextPortNum++;
            var isUplink = pi > clientCap;
            newPorts.push({
              PORT_ID: "PRT-" + pad4(nextPortNum),
              SWITCH_ID: sw.SWITCH_ID,
              PORT_NAME: prefix + pi,
              PORT_TYPE: pType,
              OPERATIONAL_STATUS: "Up",
              ASSIGNMENT_POLICY: isUplink ? "Trunk" : "Dedicated",
              PORT_ROLE: isUplink ? "Uplink" : "Client",
              UPLINK_TARGET: "",
              NOTES: "",
              BONDING_GROUP: ""
            });
          }
          portCountBySw[sw.SWITCH_ID] = portCount;
        }
      }
    });

    if (newDcs.length) appendObjectsBatch_(DB.DC, newDcs);
    var updDcs = Object.keys(dirtyDcs).map(function(k) { return dirtyDcs[k]; });
    if (updDcs.length) writeObjectsBatch_(DB.DC, updDcs);

    if (newRacks.length) appendObjectsBatch_(DB.RACK, newRacks);
    var updRacks = Object.keys(dirtyRacks).map(function(k) { return dirtyRacks[k]; });
    if (updRacks.length) writeObjectsBatch_(DB.RACK, updRacks);

    if (newSwitches.length) appendObjectsBatch_(DB.SWITCH, newSwitches);
    var updSwitches = Object.keys(dirtySwitches).map(function(k) { return dirtySwitches[k]; });
    if (updSwitches.length) writeObjectsBatch_(DB.SWITCH, updSwitches);

    if (newPorts.length) appendObjectsBatch_(DB.PORT, newPorts);

    if (processedRows > 0) {
      invalidateAllCaches_();
      logAction_(auth.actor, "IMPORT", "DATA_CENTER", srcLabel,
        "Mengimpor inventaris DC via " + srcLabel + ": +" + newDcs.length + " DC, +" + newRacks.length + " Rack (" + updRacks.length + " diperbarui), +" + newSwitches.length + " Switch, +" + newPorts.length + " Port.");
    }

    return {
      success: true,
      importType: "datacenter",
      sourceFormat: srcLabel,
      importedCount: processedRows,
      skippedCount: skipped.length,
      dcsCreated: newDcs.length,
      racksCreated: newRacks.length,
      racksUpdated: updRacks.length,
      switchesCreated: newSwitches.length,
      portsCreated: newPorts.length,
      skipped: skipped,
      message: "Import Data Center (" + srcLabel + ") selesai: +" + newDcs.length + " DC, +" + newRacks.length + " Rack (" + updRacks.length + " diperbarui), +" + newSwitches.length + " Switch, +" + newPorts.length + " Port (" + skipped.length + " baris dilewati)."
    };
  });
}

function apiPreviewBatchImport(sessionToken, importType, payloadOrCsv) {
  var kind = clean_(importType).toLowerCase() || "customers";
  if (kind === "customers") {
    var custPrev = apiPreviewCustomerImport(sessionToken, payloadOrCsv);
    custPrev.importType = "customers";
    return custPrev;
  }
  if (kind === "localloop") {
    var llAuth = requireAuth_(sessionToken, "");
    if (!llAuth.permissions["report:import"] && !llAuth.permissions["interconnection:manage"]) {
      throw new Error("Akses ditolak: role Anda (" + llAuth.role + ") tidak memiliki izin impor Local Loop.");
    }
    var llRows = parseLocalLoopImportRows_(payloadOrCsv);
    var llMeta = llRows._meta || {};
    return {
      importType: "localloop",
      totalRows: llRows.length,
      sourceFormat: llMeta.sourceFormat || "CSV",
      sourceSheetName: llMeta.sourceSheetName || "",
      skippedTemplateRows: llMeta.skippedTemplateRows || 0,
      readyCount: llRows.filter(function(r) { return r.status === "READY"; }).length,
      warningCount: llRows.filter(function(r) { return r.status === "WARNING"; }).length,
      invalidCount: llRows.filter(function(r) { return r.status === "INVALID"; }).length,
      rows: llRows.slice(0, 200)
    };
  }
  if (kind === "datacenter") {
    var dcAuth = requireAuth_(sessionToken, "master:manage");
    var dcRows = parseDataCenterImportRows_(payloadOrCsv);
    var dcMeta = dcRows._meta || {};
    return {
      importType: "datacenter",
      totalRows: dcRows.length,
      sourceFormat: dcMeta.sourceFormat || "CSV",
      sourceSheetName: dcMeta.sourceSheetName || "",
      skippedTemplateRows: dcMeta.skippedTemplateRows || 0,
      readyCount: dcRows.filter(function(r) { return r.status === "READY"; }).length,
      warningCount: dcRows.filter(function(r) { return r.status === "UPDATE_WARNING"; }).length,
      invalidCount: dcRows.filter(function(r) { return r.status === "INVALID"; }).length,
      rows: dcRows.slice(0, 200)
    };
  }
  throw new Error("Jenis batch import tidak dikenali: " + kind);
}

function apiCommitBatchImport(sessionToken, importType, payloadOrCsv, skipDuplicates) {
  var kind = clean_(importType).toLowerCase() || "customers";
  if (kind === "customers") {
    return apiCommitCustomerImport(sessionToken, payloadOrCsv, skipDuplicates);
  }
  if (kind === "localloop") {
    var llAuth = requireAuth_(sessionToken, "");
    if (!llAuth.permissions["report:import"] && !llAuth.permissions["interconnection:manage"]) {
      throw new Error("Akses ditolak: role Anda (" + llAuth.role + ") tidak memiliki izin impor Local Loop.");
    }
    return commitLocalLoopBatchImport_(llAuth, payloadOrCsv);
  }
  if (kind === "datacenter") {
    var dcAuth = requireAuth_(sessionToken, "master:manage");
    return commitDataCenterBatchImport_(dcAuth, payloadOrCsv);
  }
  throw new Error("Jenis batch import tidak dikenali: " + kind);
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
  var swPortMetricsMap = {};
  var settingsMapForInv = getSettingsMap_();
  var switches = readObjects_(DB.SWITCH).map(function(sw) {
    var masked = maskSwitchForAuth_(auth, sw);
    masked.DETECTED_PORT_SPEC = detectSwitchPortSpec_(masked.VENDOR, masked.MODEL, masked.HOSTNAME);
    masked.BONDING_SPEC = detectSwitchBondingSpec_(masked.VENDOR, masked.MODEL, masked.HOSTNAME, portsBySw[clean_(masked.SWITCH_ID)] || []);
    masked.SNMP_HEALTH = typeof computeSwitchSnmpHealth_ === "function" ? computeSwitchSnmpHealth_(sw) : null;
    masked.MAINTENANCE = typeof isSwitchInMaintenance_ === "function" ? isSwitchInMaintenance_(sw.SWITCH_ID, settingsMapForInv) : null;
    var rawTel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, null);
    if (rawTel && typeof rawTel === "object") {
      if (rawTel.ports && typeof rawTel.ports === "object") {
        swPortMetricsMap[clean_(sw.SWITCH_ID)] = rawTel.ports;
      }
      var mstpSum = null;
      if (rawTel.mstp && typeof rawTel.mstp === "object") {
        var mInstKeys = rawTel.mstp.instances ? Object.keys(rawTel.mstp.instances) : [];
        var cist = rawTel.mstp.instances ? (rawTel.mstp.instances["0"] || null) : null;
        mstpSum = {
          protocol: clean_(rawTel.mstp.protocol),
          regionName: clean_(rawTel.mstp.regionName),
          revision: Number(rawTel.mstp.revision || 0),
          bridgePriority: rawTel.mstp.bridgePriority !== undefined ? Number(rawTel.mstp.bridgePriority) : null,
          isCistRoot: !!(cist && cist.isRoot),
          instanceCount: mInstKeys.length
        };
      }
      masked.SNMP_TELEMETRY = {
        uptimeSeconds: rawTel.uptimeSeconds || 0,
        cpuPct: rawTel.cpuPct !== undefined && rawTel.cpuPct !== null ? rawTel.cpuPct : null,
        memPct: rawTel.memPct !== undefined && rawTel.memPct !== null ? rawTel.memPct : null,
        tempC: rawTel.tempC !== undefined && rawTel.tempC !== null ? rawTel.tempC : null,
        psuAlert: clean_(rawTel.psuAlert),
        fanAlert: clean_(rawTel.fanAlert),
        lldpCount: rawTel.lldpCount || 0,
        opticAlertCount: rawTel.opticAlertCount || 0,
        errorPortCount: rawTel.errorPortCount || 0,
        polledTier: clean_(rawTel.polledTier),
        updatedAt: clean_(rawTel.updatedAt),
        mstpSummary: mstpSum
      };
    } else {
      masked.SNMP_TELEMETRY = null;
    }
    delete masked.SNMP_TELEMETRY_JSON;
    return masked;
  });
  ports.forEach(function(p) {
    var mMap = swPortMetricsMap[clean_(p.SWITCH_ID)];
    p.SNMP_METRICS = (mMap && mMap[clean_(p.PORT_ID)]) ? mMap[clean_(p.PORT_ID)] : null;
  });
  var vlans = readObjects_(DB.VLAN).map(toClientObject_);
  var allTraps = readObjects_(DB.SNMP_TRAPS);
  var settings = getSettingsMap_();
  var trapCountBySw = {};
  var linkDownCount = 0;
  var snmpDownCount = 0;
  allTraps.forEach(function(t) {
    var sid = clean_(t.SWITCH_ID);
    if (sid) trapCountBySw[sid] = (trapCountBySw[sid] || 0) + 1;
    var tt = clean_(t.TRAP_TYPE);
    if (tt === "linkDown") linkDownCount++;
    else if (tt === "snmpDown") snmpDownCount++;
  });
  var swById = {};
  switches.forEach(function(sw) {
    sw.TRAP_COUNT = trapCountBySw[clean_(sw.SWITCH_ID)] || 0;
    swById[clean_(sw.SWITCH_ID)] = sw;
  });
  var auditSummary = {
    offlineSwitches: 0,
    unbilledPorts: 0,
    downActiveClients: 0,
    opticWarnings: 0,
    errorPorts: 0
  };
  switches.forEach(function(sw) {
    var st = sw.SNMP_HEALTH && sw.SNMP_HEALTH.state;
    if (st === "disconnected" || st === "auth_error" || st === "stale" || st === "error") {
      auditSummary.offlineSwitches++;
    }
  });
  ports.forEach(function(p) {
    if (p.IS_BONDING) return;
    var swObj = swById[clean_(p.SWITCH_ID)];
    var isConnected = swObj && swObj.SNMP_HEALTH && swObj.SNMP_HEALTH.state === "connected";
    var isDown = ["down", "inactive", "faulty"].indexOf(clean_(p.OPERATIONAL_STATUS).toLowerCase()) !== -1;
    var m = p.SNMP_METRICS || null;
    if (isConnected && !isDown && !p.IS_OCCUPIED && p.PORT_ROLE !== "Uplink") {
      auditSummary.unbilledPorts++;
    }
    if (isConnected && isDown && p.ACTIVE_COUNT > 0) {
      auditSummary.downActiveClients++;
    }
    if (m && (m.opticStatus === "warn" || m.opticStatus === "crit")) {
      auditSummary.opticWarnings++;
    }
    if (m && ((Number(m.errDelta) || 0) > 0 || ((Number(m.inErr) || 0) + (Number(m.outErr) || 0)) >= 100)) {
      auditSummary.errorPorts++;
    }
  });

  return {
    dataCenters: dcs,
    racks: racks,
    switches: switches,
    ports: ports,
    vlans: vlans,
    snmpAuditSummary: auditSummary,
    snmpStatus: {
      trapEnabled: settings.SNMP_TRAP_ENABLED === undefined ? true : isTrue_(settings.SNMP_TRAP_ENABLED),
      autoUpdatePort: settings.SNMP_AUTO_UPDATE_PORT === undefined ? true : isTrue_(settings.SNMP_AUTO_UPDATE_PORT),
      udpPort: clean_(settings.SNMP_TRAP_PORT) || "1162",
      totalTraps: allTraps.length,
      linkDownCount: linkDownCount,
      snmpDownCount: snmpDownCount
    }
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

var INTERNAL_HIDDEN_SETTING_KEYS = {
  VLAN_BOOKINGS_JSON: true,
  VLAN_DOMAINS_JSON: true,
  IPAM_GATEWAY_ROUTERS_JSON: true,
  SNMP_MAINTENANCE_JSON: true,
  TOPOLOGY_MANUAL_LINKS_JSON: true,
  SNMP_ALERT_ROUTES_JSON: true,
  DISCOVERY_IGNORED_JSON: true,
  LAST_VLAN_EXPIRY_CHECK_DATE: true
};

var SECRET_SETTING_KEYS = {
  SNMP_TRAP_WEBHOOK_SECRET: true,
  SNMP_ALERT_TELEGRAM_TOKEN: true,
  SNMP_ALERT_WEBHOOK_URL: true
};

function apiGetSystemSettings(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var canManageSettings = !!(auth.permissions && auth.permissions["settings:manage"]);
  var rows = readObjects_(DB.SETTINGS);
  var byKey = {};
  var out = [];

  rows.forEach(function(r) {
    var k = clean_(r.SETTING_KEY);
    if (!k || INTERNAL_HIDDEN_SETTING_KEYS[k]) return;
    byKey[k] = true;
    var obj = toClientObject_(r);
    if (SECRET_SETTING_KEYS[k]) {
      var hasVal = clean_(obj.SETTING_VALUE) !== "";
      obj.IS_SECRET = true;
      obj.HAS_VALUE = hasVal;
      obj.SETTING_VALUE = canManageSettings ? "" : (hasVal ? "Restricted" : "");
    }
    out.push(obj);
  });

  // Pastikan kunci baru di DEFAULT_SETTINGS otomatis tampil di UI Settings meski database produksi sudah lama berjalan
  (typeof DEFAULT_SETTINGS !== "undefined" && Array.isArray(DEFAULT_SETTINGS) ? DEFAULT_SETTINGS : []).forEach(function(defRow) {
    var dk = clean_(defRow[0]);
    if (!dk || byKey[dk] || INTERNAL_HIDDEN_SETTING_KEYS[dk]) return;
    var isSec = !!SECRET_SETTING_KEYS[dk];
    out.push({
      SETTING_KEY: dk,
      SETTING_VALUE: isSec ? "" : clean_(defRow[1]),
      DESCRIPTION: clean_(defRow[2]),
      UPDATED_AT: "",
      UPDATED_BY: "SYSTEM",
      IS_SECRET: isSec,
      HAS_VALUE: false
    });
  });

  return out;
}

function apiSaveSystemSettings(sessionToken, items) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  if (!Array.isArray(items)) throw new Error("Format pengaturan tidak valid.");

  return withLock_(function() {
    items.forEach(function(item) {
      var key = clean_(item.key);
      if (!key || INTERNAL_HIDDEN_SETTING_KEYS[key]) return;
      var val = clean_(item.value);
      if (SECRET_SETTING_KEYS[key]) {
        if (isTrue_(item.clear)) {
          upsertSetting_(key, "", auth.actor);
          return;
        }
        // Bila input secret dikosongkan dari form UI (preserveIfEmpty=true) atau placeholder mask, pertahankan secret lama
        if ((isTrue_(item.preserveIfEmpty) && !val) || /^•+$/.test(val)) {
          return;
        }
      }
      upsertSetting_(key, val, auth.actor);
    });
    logAction_(auth.actor, "UPDATE", "PENGATURAN", "SETTINGS", "Memperbarui konfigurasi aplikasi.");
    return { success: true, message: "Pengaturan aplikasi berhasil disimpan." };
  });
}

/******************************************************
 * LAPORAN SLA BULANAN & TREN DEGRADASI OPTIK SFP
 ******************************************************/

function buildSlaMonthlyReportInternal_(auth, filters, sqlSummary) {
  filters = filters && typeof filters === "object" ? filters : {};
  var days = parseInt(filters.days || filters.periodDays || "30", 10);
  if (isNaN(days) || days < 1) days = 30;
  if (days > 90) days = 90;
  var fDc = clean_(filters.dcId);
  var fCorridor = clean_(filters.corridor).toUpperCase();
  var nowMs = Date.now();
  var sinceMs = nowMs - days * 86400 * 1000;

  var maps = buildMasterMaps_();
  var allSwitches = readObjects_(DB.SWITCH) || [];
  var allPorts = readObjects_(DB.PORT) || [];
  var allTraps = readObjects_(DB.SNMP_TRAPS) || [];

  var portsBySw = {};
  allPorts.forEach(function(p) {
    var sid = clean_(p.SWITCH_ID);
    if (!portsBySw[sid]) portsBySw[sid] = [];
    portsBySw[sid].push(p);
  });

  var trapsBySw = {};
  var recentIncidents = [];
  allTraps.forEach(function(t) {
    var ts = Date.parse(t.RECEIVED_AT || "");
    if (!isNaN(ts) && ts < sinceMs) return;
    var sid = clean_(t.SWITCH_ID);
    var tType = clean_(t.TRAP_TYPE);
    if (!trapsBySw[sid]) trapsBySw[sid] = [];
    trapsBySw[sid].push(t);
    if (["linkDown", "snmpDown", "opticWarn", "switchReboot", "portErrors"].indexOf(tType) !== -1) {
      var swObj = maps.switchMap[sid];
      var rkObj = swObj ? maps.rackMap[clean_(swObj.RACK_ID)] : null;
      var dcObj = rkObj ? maps.dcMap[clean_(rkObj.DC_ID)] : null;
      var geo = typeof classifyTopologyGeoCorridor_ === "function" ? classifyTopologyGeoCorridor_(dcObj, swObj) : { zoneKey: "OTHER", zoneLabel: "" };
      if (fDc && (!dcObj || clean_(dcObj.DC_ID) !== fDc)) return;
      if (fCorridor && fCorridor !== "ALL" && geo.zoneKey !== fCorridor) return;
      recentIncidents.push({
        receivedAt: clean_(t.RECEIVED_AT),
        switchId: sid,
        hostname: clean_(t.SWITCH_HOSTNAME) || (swObj ? clean_(swObj.HOSTNAME) : sid),
        dcCode: dcObj ? clean_(dcObj.DC_CODE || dcObj.DC_NAME) : "",
        portName: clean_(t.PORT_NAME),
        trapType: tType,
        severity: clean_(t.SEVERITY) || "Warning",
        summary: clean_(t.SUMMARY)
      });
    }
  });
  recentIncidents.sort(function(a, b) { return String(b.receivedAt).localeCompare(String(a.receivedAt)); });

  var sqlSwMap = (sqlSummary && sqlSummary.switchStats) ? sqlSummary.switchStats : null;
  var sqlOpticMap = (sqlSummary && sqlSummary.portOpticTrends) ? sqlSummary.portOpticTrends : null;
  var dataSource = sqlSwMap ? "mysql_history" : "telemetry_ring";

  var switchRows = [];
  var opticWatchlist = [];
  var sumSla = 0;
  var below999 = 0;
  var totalOutages = 0;
  var totalDowntimeMins = 0;
  var mttrSamples = [];

  allSwitches.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    var rk = maps.rackMap[clean_(sw.RACK_ID)];
    var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
    var dcId = dc ? clean_(dc.DC_ID) : "";
    var dcCode = dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "Unassigned";
    var geo = typeof classifyTopologyGeoCorridor_ === "function" ? classifyTopologyGeoCorridor_(dc, sw) : { zoneKey: "OTHER", zoneLabel: "Lainnya", zoneOrder: 50 };
    if (fDc && dcId !== fDc) return;
    if (fCorridor && fCorridor !== "ALL" && geo.zoneKey !== fCorridor) return;

    var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
    var portMetrics = (tel && tel.ports && typeof tel.ports === "object") ? tel.ports : {};
    var health = typeof computeSwitchSnmpHealth_ === "function" ? computeSwitchSnmpHealth_(sw) : { state: "never" };
    var swTraps = trapsBySw[swId] || [];

    var sampleCount = 0;
    var slaPct = 100;
    var outageCount = 0;
    var downtimeMinutes = 0;
    var peakInBps = 0;
    var peakOutBps = 0;
    var peakCpuPct = tel.cpuPct !== undefined && tel.cpuPct !== null ? Number(tel.cpuPct) : null;
    var peakTempC = tel.tempC !== undefined && tel.tempC !== null ? Number(tel.tempC) : null;

    if (sqlSwMap && sqlSwMap[swId] && sqlSwMap[swId].sampleCount > 0) {
      var st = sqlSwMap[swId];
      sampleCount = Number(st.sampleCount || 0);
      slaPct = Number(st.uptimePct !== undefined ? st.uptimePct : 100);
      outageCount = Number(st.outageCount || 0);
      downtimeMinutes = Math.round(Number(st.downtimeSeconds || 0) / 60 * 10) / 10;
      peakInBps = Number(st.peakInBps || 0);
      peakOutBps = Number(st.peakOutBps || 0);
      if (st.peakCpuPct !== null && st.peakCpuPct !== undefined) peakCpuPct = Number(st.peakCpuPct);
      if (st.peakTempC !== null && st.peakTempC !== undefined) peakTempC = Number(st.peakTempC);
    } else {
      var ring = Array.isArray(tel.history) ? tel.history.filter(function(pt) { return Number(pt.ts || 0) >= sinceMs; }) : [];
      sampleCount = ring.length;
      if (ring.length > 0) {
        var upS = 0;
        var prevUp = 1;
        ring.forEach(function(pt) {
          var isU = Number(pt.operUp) !== 0 ? 1 : 0;
          if (isU) upS++;
          else if (prevUp === 1) outageCount++;
          prevUp = isU;
          if (Number(pt.inBps || 0) > peakInBps) peakInBps = Number(pt.inBps || 0);
          if (Number(pt.outBps || 0) > peakOutBps) peakOutBps = Number(pt.outBps || 0);
          if (pt.cpu !== null && pt.cpu !== undefined && (peakCpuPct === null || Number(pt.cpu) > peakCpuPct)) peakCpuPct = Number(pt.cpu);
          if (pt.temp !== null && pt.temp !== undefined && (peakTempC === null || Number(pt.temp) > peakTempC)) peakTempC = Number(pt.temp);
        });
        slaPct = Math.round((upS / ring.length) * 10000) / 100;
        downtimeMinutes = Math.round(((ring.length - upS) * 15) * 10) / 10;
      } else if (health.state === "disconnected") {
        slaPct = 0;
        outageCount = Math.max(1, swTraps.filter(function(t) { return clean_(t.TRAP_TYPE) === "snmpDown"; }).length);
      }
    }

    var linkDownEvents = swTraps.filter(function(t) { return clean_(t.TRAP_TYPE) === "linkDown" || clean_(t.TRAP_TYPE) === "snmpDown"; }).length;
    if (outageCount === 0 && linkDownEvents > 0 && slaPct < 100) outageCount = linkDownEvents;
    var mttrMinutes = outageCount > 0 ? Math.round((downtimeMinutes / outageCount) * 10) / 10 : 0;
    if (outageCount > 0 && mttrMinutes > 0) mttrSamples.push(mttrMinutes);

    // Analisis degradasi optik SFP per port
    var swOpticAlerts = 0;
    (portsBySw[swId] || []).forEach(function(pt) {
      var pid = clean_(pt.PORT_ID);
      var pm = portMetrics[pid] || {};
      var liveRx = (pm.rxDbm !== undefined && pm.rxDbm !== null && !isNaN(Number(pm.rxDbm))) ? Number(pm.rxDbm) : null;
      var liveTx = (pm.txDbm !== undefined && pm.txDbm !== null && !isNaN(Number(pm.txDbm))) ? Number(pm.txDbm) : null;
      var tr = sqlOpticMap ? sqlOpticMap[swId + "::" + pid] : null;
      var baseRx = (tr && tr.baselineRxDbm !== null && tr.baselineRxDbm !== undefined) ? Number(tr.baselineRxDbm) : liveRx;
      var latestRx = (tr && tr.latestRxDbm !== null && tr.latestRxDbm !== undefined) ? Number(tr.latestRxDbm) : liveRx;
      if (latestRx === null || latestRx <= -60 || latestRx >= 15) return;
      var deltaDb = (baseRx !== null && latestRx !== null) ? Math.round((latestRx - baseRx) * 100) / 100 : 0;

      var sev = "";
      var reason = "";
      if (latestRx <= -26) {
        sev = "CRITICAL";
        reason = "Daya terima kritis (" + latestRx + " dBm <= -26 dBm)";
      } else if (deltaDb <= -2.0) {
        sev = "DEGRADING";
        reason = "Redaman memburuk " + Math.abs(deltaDb) + " dB (" + baseRx + " -> " + latestRx + " dBm)";
      } else if (latestRx <= -22) {
        sev = "WARN";
        reason = "Mendekati ambang batas (" + latestRx + " dBm)";
      }
      if (sev) {
        swOpticAlerts++;
        opticWatchlist.push({
          switchId: swId,
          hostname: clean_(sw.HOSTNAME) || swId,
          dcCode: dcCode,
          geoZoneLabel: geo.zoneLabel,
          portId: pid,
          portName: clean_(pt.PORT_NAME),
          description: clean_(pm.ifAlias || pt.UPLINK_TARGET || pt.NOTES) || "—",
          operStatus: clean_(pt.OPERATIONAL_STATUS) || "Up",
          baselineRxDbm: baseRx,
          latestRxDbm: latestRx,
          deltaDb: deltaDb,
          txDbm: liveTx,
          severity: sev,
          reason: reason
        });
      }
    });

    sumSla += slaPct;
    if (slaPct < 99.9) below999++;
    totalOutages += outageCount;
    totalDowntimeMins += downtimeMinutes;

    switchRows.push({
      switchId: swId,
      hostname: clean_(sw.HOSTNAME) || swId,
      dcId: dcId,
      dcCode: dcCode,
      geoZoneKey: geo.zoneKey,
      geoZoneLabel: geo.zoneLabel,
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      snmpState: health.state || "never",
      slaPct: slaPct,
      sampleCount: sampleCount,
      outageCount: outageCount,
      linkDownEvents: linkDownEvents,
      downtimeMinutes: downtimeMinutes,
      mttrMinutes: mttrMinutes,
      peakInBps: peakInBps,
      peakOutBps: peakOutBps,
      peakCpuPct: peakCpuPct,
      peakTempC: peakTempC,
      opticAlerts: swOpticAlerts
    });
  });

  switchRows.sort(function(a, b) {
    return a.slaPct - b.slaPct || b.downtimeMinutes - a.downtimeMinutes || b.opticAlerts - a.opticAlerts || a.hostname.localeCompare(b.hostname);
  });
  var sevRank = { CRITICAL: 0, DEGRADING: 1, WARN: 2 };
  opticWatchlist.sort(function(a, b) {
    return (sevRank[a.severity] - sevRank[b.severity]) || (a.deltaDb - b.deltaDb) || (a.latestRxDbm - b.latestRxDbm);
  });

  var avgSlaPct = switchRows.length ? Math.round((sumSla / switchRows.length) * 100) / 100 : 100;
  var avgMttr = mttrSamples.length ? Math.round((mttrSamples.reduce(function(a, b) { return a + b; }, 0) / mttrSamples.length) * 10) / 10 : 0;

  return {
    success: true,
    generatedAt: new Date(nowMs).toISOString(),
    source: dataSource,
    periodDays: days,
    summary: {
      totalSwitches: switchRows.length,
      avgSlaPct: avgSlaPct,
      switchesBelow999: below999,
      totalOutages: totalOutages,
      totalDowntimeMinutes: Math.round(totalDowntimeMins * 10) / 10,
      avgMttrMinutes: avgMttr,
      degradingOpticsCount: opticWatchlist.filter(function(o) { return o.severity === "DEGRADING"; }).length,
      criticalOpticsCount: opticWatchlist.filter(function(o) { return o.severity === "CRITICAL"; }).length,
      totalOpticWatchlist: opticWatchlist.length,
      incidentsCount: recentIncidents.length
    },
    switches: switchRows,
    opticalDegradation: opticWatchlist,
    recentIncidents: recentIncidents.slice(0, 60)
  };
}

function apiGetSlaMonthlyReport(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  return buildSlaMonthlyReportInternal_(auth, filters || {}, null);
}

function buildSlaMonthlyExcelPayload_(auth, report) {
  var fmtBps = function(b) {
    var n = Number(b || 0);
    if (n >= 1e9) return (Math.round((n / 1e9) * 100) / 100) + " Gbps";
    if (n >= 1e6) return (Math.round((n / 1e6) * 10) / 10) + " Mbps";
    if (n >= 1e3) return (Math.round((n / 1e3) * 10) / 10) + " Kbps";
    return Math.round(n) + " bps";
  };

  var swHeaders = ["Switch", "DC / POP", "Koridor Wilayah", "Vendor / Model", "Status SNMP", "SLA Uptime (%)", "Insiden Down", "Downtime (Menit)", "MTTR (Menit)", "Peak Rx", "Peak Tx", "Peak CPU (%)", "Peak Suhu (C)", "Alert Optik"];
  var swRows = [swHeaders].concat((report.switches || []).map(function(s) {
    return [
      s.hostname, s.dcCode, s.geoZoneLabel, [s.vendor, s.model].filter(Boolean).join(" "),
      s.snmpState, s.slaPct, s.outageCount, s.downtimeMinutes, s.mttrMinutes,
      fmtBps(s.peakInBps), fmtBps(s.peakOutBps),
      s.peakCpuPct !== null ? s.peakCpuPct : "-", s.peakTempC !== null ? s.peakTempC : "-", s.opticAlerts
    ];
  }));

  var optHeaders = ["Switch", "DC / POP", "Port", "Deskripsi", "Status Port", "Baseline Rx (dBm)", "Rx Terbaru (dBm)", "Delta (dB)", "Tx (dBm)", "Severity", "Analisis"];
  var optRows = [optHeaders].concat((report.opticalDegradation || []).map(function(o) {
    return [
      o.hostname, o.dcCode, o.portName, o.description, o.operStatus,
      o.baselineRxDbm !== null ? o.baselineRxDbm : "-", o.latestRxDbm, o.deltaDb,
      o.txDbm !== null ? o.txDbm : "-", o.severity, o.reason
    ];
  }));

  var incHeaders = ["Waktu (ISO)", "Switch", "DC / POP", "Port", "Tipe Event", "Severity", "Ringkasan"];
  var incRows = [incHeaders].concat((report.recentIncidents || []).map(function(i) {
    return [i.receivedAt, i.hostname, i.dcCode, i.portName || "-", i.trapType, i.severity, i.summary];
  }));

  var sheets = [
    { name: "Ringkasan SLA Switch", rows: swRows, colCount: swHeaders.length },
    { name: "Degradasi Optik SFP", rows: optRows, colCount: optHeaders.length },
    { name: "Riwayat Insiden NOC", rows: incRows, colCount: incHeaders.length }
  ];
  var base64Content = buildXlsxBase64_(sheets, []);
  var dateTag = new Date().toISOString().slice(0, 10);
  var filename = "WizeHub-SLA-Optik-" + report.periodDays + "d-" + dateTag + ".xlsx";
  logAction_(auth.actor, "EXPORT", "REPORT", "SLA_MONTHLY", "Mengekspor Laporan SLA & Degradasi Optik (" + report.periodDays + " hari, " + (report.switches || []).length + " switch).");
  return {
    success: true,
    filename: filename,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sheetCount: sheets.length,
    base64Content: base64Content
  };
}

function apiExportSlaMonthlyExcel(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "report:export");
  var report = buildSlaMonthlyReportInternal_(auth, filters || {}, null);
  return buildSlaMonthlyExcelPayload_(auth, report);
}
