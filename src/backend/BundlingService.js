/******************************************************
 * BUNDLINGSERVICE.JS
 * Pengelolaan Multi-Site / Klien Bundling, Perubahan Status
 * (Active / Churn / Terminate), Pencocokan Database,
 * dan Gabungan Data Rekonsiliasi.
 ******************************************************/

var VALID_SITE_STATUSES = ["Active", "Churn", "Terminate", "Bundling Induk"];

function normalizeSiteStatus_(rawStatus) {
  var s = clean_(rawStatus).toLowerCase();
  if (!s || s === "active" || s === "aktif" || s === "running") return "Active";
  if (s.indexOf("induk") !== -1 || s.indexOf("summary") !== -1 || s.indexOf("master") !== -1) return "Bundling Induk";
  if (s.indexOf("churn") !== -1 || s.indexOf("curn") !== -1) return "Churn";
  if (s.indexOf("terminat") !== -1 || s.indexOf("berhenti") !== -1 || s.indexOf("putus") !== -1 ||
      s.indexOf("dismantle") !== -1 || s.indexOf("nonaktif") !== -1 || s === "inactive") {
    return "Terminate";
  }
  return "Active";
}

function normalizeCompanyKey_(name) {
  var s = clean_(name).toLowerCase();
  if (!s) return "";
  s = s.replace(/\([^)]*\)/g, " ");
  s = s.replace(/\b(pt|cv|ud|tbk|yayasan|koperasi|persero)\b\.?/gi, " ");
  return s.replace(/[^a-z0-9]/g, "");
}

function tokenizeCompanyWords_(name) {
  var s = clean_(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!s) return [];
  var stop = { pt: true, cv: true, ud: true, tbk: true, indonesia: true, solusi: true, net: true, network: true };
  return s.split(/\s+/).filter(function(w) { return w.length >= 2 && !stop[w]; });
}

function computeCompanyMatchScore_(companyA, companyB) {
  var a = normalizeCompanyKey_(companyA);
  var b = normalizeCompanyKey_(companyB);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (Math.min(a.length, b.length) >= 6 && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1)) {
    return 78;
  }

  var tokA = tokenizeCompanyWords_(companyA);
  var tokB = tokenizeCompanyWords_(companyB);
  if (tokA.length > 0 && tokB.length > 0) {
    var setB = {};
    tokB.forEach(function(w) { setB[w] = true; });
    var shared = tokA.filter(function(w) { return !!setB[w]; }).length;
    var ratio = shared / Math.max(tokA.length, tokB.length);
    if (shared >= 2 && ratio >= 0.65) return 68;
    if (shared >= 1 && tokA.length === 1 && tokB.length === 1) return 70;
  }
  return 0;
}

function inferCustomerTypeFromBundlingGroup_(rows) {
  var combined = (rows || []).map(function(r) {
    return [r.serviceName, r.siteName, r.techService].join(" ");
  }).join(" ").toLowerCase();
  if (combined.indexOf("localloop") !== -1 || combined.indexOf("local loop") !== -1 || combined.indexOf("locallop") !== -1 || combined.indexOf("lastmile") !== -1) {
    return "Local Loop";
  }
  if (combined.indexOf("dedicated") !== -1) return "Dedicated";
  if (combined.indexOf("corporate") !== -1) return "Corporate";
  if (combined.indexOf("soho") !== -1 || combined.indexOf("enterprise") !== -1) return "Enterprise";
  return "Enterprise";
}

function buildSiteIdentityKey_(rec, occurrence) {
  var norm = function(v) { return clean_(v).toLowerCase().replace(/\s+/g, " "); };
  return [
    norm(rec.sourceTab || rec.SOURCE_TAB),
    norm(rec.noFb || rec.NO_FB),
    norm(rec.externalCustomerId || rec.EXTERNAL_CUSTOMER_ID),
    norm(rec.siteName || rec.SITE_NAME),
    norm(rec.startDate || rec.START_DATE),
    norm(rec.installAddress || rec.INSTALL_ADDRESS).slice(0, 40)
  ].join("|") + "#" + (occurrence || 1);
}

function buildSiteStatsMap_(optionalSites) {
  var sites = optionalSites || readObjects_(DB.SITES);
  var map = {};

  sites.forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid) return;
    if (!map[cid]) {
      map[cid] = {
        total: 0,
        rawTotal: 0,
        active: 0,
        churn: 0,
        terminate: 0,
        induk: 0,
        activeMrrNum: 0,
        churnMrrNum: 0,
        terminateMrrNum: 0,
        indukMrrNum: 0,
        matchedCount: 0,
        createdCount: 0
      };
    }
    var st = map[cid];
    var status = normalizeSiteStatus_(s.SITE_STATUS);
    var priceNum = parseCurrencyNumber_(s.PRICE_EXC_PPN);
    var num = priceNum !== null ? priceNum : 0;

    st.rawTotal++;
    var mStat = clean_(s.MATCH_STATUS);
    if (mStat === "Matched") st.matchedCount++;
    else if (mStat === "Auto-Created") st.createdCount++;

    if (status === "Bundling Induk") {
      st.induk++;
      st.indukMrrNum += num;
    } else {
      st.total++;
      if (status === "Active") {
        st.active++;
        st.activeMrrNum += num;
      } else if (status === "Churn") {
        st.churn++;
        st.churnMrrNum += num;
      } else if (status === "Terminate") {
        st.terminate++;
        st.terminateMrrNum += num;
      }
    }
  });

  Object.keys(map).forEach(function(cid) {
    var st = map[cid];
    st.activeMrrFormatted = (st.activeMrrNum > 0 || st.active > 0) ? formatRupiah_(st.activeMrrNum) : "";
    st.totalMrrFormatted = formatRupiah_(st.activeMrrNum + st.churnMrrNum + st.terminateMrrNum);
    st.indukMrrFormatted = st.indukMrrNum > 0 ? formatRupiah_(st.indukMrrNum) : "";
  });

  return map;
}

function emptySiteStats_() {
  return {
    total: 0,
    rawTotal: 0,
    active: 0,
    churn: 0,
    terminate: 0,
    induk: 0,
    activeMrrNum: 0,
    churnMrrNum: 0,
    terminateMrrNum: 0,
    indukMrrNum: 0,
    matchedCount: 0,
    createdCount: 0,
    activeMrrFormatted: "",
    totalMrrFormatted: "",
    indukMrrFormatted: ""
  };
}

function matchBundlingGroupToCustomer_(group, candidates) {
  var best = null;
  var bestScore = 0;
  var bestReasons = [];

  var aliases = (group.aliases && group.aliases.length) ? group.aliases : [group.companyName];
  var fbSet = {};
  var cidSet = {};
  group.rows.forEach(function(r) {
    if (clean_(r.noFb)) fbSet[clean_(r.noFb).toUpperCase()] = true;
    if (clean_(r.externalCustomerId)) cidSet[clean_(r.externalCustomerId).toUpperCase()] = true;
  });

  candidates.forEach(function(cand) {
    var cObj = cand.customer;
    var cExt = cand.ext;
    var scoreCompany = 0;
    aliases.forEach(function(aliasName) {
      scoreCompany = Math.max(
        scoreCompany,
        computeCompanyMatchScore_(aliasName, cObj.COMPANY_NAME),
        computeCompanyMatchScore_(aliasName, cObj.CUSTOMER_NAME),
        computeCompanyMatchScore_(aliasName, cExt.PERUSAHAAN)
      );
    });

    var fbMatch = clean_(cExt.NO_FB) && !!fbSet[clean_(cExt.NO_FB).toUpperCase()];
    var cidMatch = [cObj.ID_PELANGGAN, cExt.ID_PELANGGAN, cExt.EXTERNAL_CUSTOMER_ID, cExt.CID_ERP].some(function(val) {
      var u = clean_(val).toUpperCase();
      return u && !!cidSet[u];
    });
    var sameSheet = clean_(cObj.SOURCE_SHEET).toUpperCase() === clean_(group.sourceSheet).toUpperCase();

    // Cegah false-match akibat CID vendor dipakai bersama lintas perusahaan yang jelas berbeda.
    if (scoreCompany === 0 && !fbMatch) {
      return;
    }

    var totalScore = scoreCompany;
    var reasons = [];
    if (scoreCompany > 0) reasons.push("Perusahaan");
    if (fbMatch) {
      totalScore += 50;
      reasons.push("No FB");
    }
    if (cidMatch) {
      totalScore += 35;
      reasons.push("Customer ID");
    }
    if (sameSheet && totalScore >= 70) {
      totalScore += 15;
      reasons.push("Sheet " + group.sourceSheet);
    }

    if (totalScore > bestScore) {
      bestScore = totalScore;
      best = cand;
      bestReasons = reasons;
    }
  });

  if (best && bestScore >= 70) {
    return {
      matched: true,
      customer: best.customer,
      note: "Cocok (" + bestReasons.join(" + ") + ")"
    };
  }
  return { matched: false, customer: null, note: "Belum ditemukan di database sebelum impor" };
}

function parseBundlingRowsFromCsvText_(csvText, sourceTab, sourceSheet) {
  var rows = parseCsvText_(csvText);
  if (rows.length < 2) {
    throw new Error("CSV minimal harus memiliki header dan 1 baris data site.");
  }

  var headerNorms = rows[0].map(normalizeHeaderKey_);
  var findIdx = function(candidates) {
    for (var i = 0; i < candidates.length; i++) {
      var idx = headerNorms.indexOf(candidates[i]);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  var idxFb = findIdx(["NO FB", "NO_FB", "FB"]);
  var idxComp = findIdx(["PERUSAHAAN", "COMPANY", "COMPANY_NAME", "CUSTOMER_NAME"]);
  var idxCid = findIdx(["CUSTOMER ID", "CUSTOMER_ID", "EXTERNAL_CUSTOMER_ID", "ID PELANGGAN"]);
  var idxSite = findIdx(["SITE", "SITE NAME", "SITE_NAME", "NAMA SITE"]);
  var idxBw = findIdx(["BANDWITH", "BANDWIDTH"]);
  var idxSvc = findIdx(["NAMA LAYANAN", "LAYANAN", "SERVICE_NAME"]);
  var idxTechClient = findIdx(["NAMA KLIEN BY TEKNIS", "NAMA BY TEKNIS", "TECH_CLIENT_NAME"]);
  var idxOlt = findIdx(["SITE BY OLT", "SITE_BY_OLT"]);
  var idxOnu = findIdx(["SN ONU", "SN_ONU"]);
  var idxTechSvc = findIdx(["LAYANAN BY TEKNIS", "TECH_SERVICE"]);
  var idxIp = findIdx(["IP ADDRESS", "IP_ADDRESS"]);
  var idxIpAdd = findIdx(["IP ADDRESS TAMBAHAN", "ADDITIONAL_IP"]);
  var idxStart = findIdx(["TANGGAL MASUK", "START_DATE"]);
  var idxEnd = findIdx(["TANGGAL KELUAR", "END_DATE"]);
  var idxAddr = findIdx(["ALAMAT PEMASANGAN", "ALAMAT", "INSTALL_ADDRESS"]);
  var idxPrice = findIdx(["HARGA EXC PPN", "HARGA SEBELUM PPN", "HARGA", "PRICE_EXC_PPN", "PRICE"]);
  var idxStatus = findIdx(["STATUS", "SITE_STATUS", "STATUS SITE"]);

  if (idxComp === -1 && idxSite === -1) {
    throw new Error("Header CSV tidak dikenali. Pastikan minimal memuat kolom PERUSAHAAN dan Site.");
  }

  var cleanTab = clean_(sourceTab) || "CSV-Bundling";
  var cleanSheet = clean_(sourceSheet).toUpperCase() || (/SMY|SIMAYA/i.test(cleanTab) ? "SIMAYA" : (/FTV|FORTIVA/i.test(cleanTab) ? "FORTIVA" : "CIFO"));
  var getCell = function(r, idx) {
    return (idx >= 0 && idx < r.length) ? clean_(r[idx]).replace(/[\r\n\s]+/g, " ").trim() : "";
  };

  var parsed = [];
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (!r || !r.some(function(c) { return clean_(c) !== ""; })) continue;
    var company = getCell(r, idxComp);
    var siteVal = getCell(r, idxSite);
    var svcVal = getCell(r, idxSvc);
    var cleanTechField = function(v) {
      return (typeof isHygienePlaceholder_ === "function" && isHygienePlaceholder_(v)) ? "" : v;
    };
    var oltVal = cleanTechField(getCell(r, idxOlt));
    var techClientVal = cleanTechField(getCell(r, idxTechClient));
    var snOnuVal = cleanTechField(getCell(r, idxOnu));
    var techSvcVal = cleanTechField(getCell(r, idxTechSvc));
    var rawIpVal = cleanTechField(getCell(r, idxIp));
    var addIpVal = cleanTechField(getCell(r, idxIpAdd));
    if (rawIpVal && typeof parseMixedIpVlanValue_ === "function") {
      var parsedBIp = parseMixedIpVlanValue_(rawIpVal);
      if (parsedBIp.needsFix) {
        rawIpVal = parsedBIp.primaryIp;
        if (parsedBIp.extraIps.length > 0 && typeof mergeCsvTokenStrings_ === "function") {
          addIpVal = mergeCsvTokenStrings_(addIpVal, parsedBIp.extraIps);
        }
      }
    }
    var fbVal = getCell(r, idxFb);
    var addrVal = getCell(r, idxAddr);
    var derivedSite = siteVal || oltVal || techClientVal || (addrVal.length <= 65 ? addrVal : "") || svcVal.slice(0, 70) || ("Site #" + i);
    var rawStatus = getCell(r, idxStatus);
    if (!rawStatus && cleanSheet === "SIMAYA" && /era\s*blu/i.test(company) && /^60\s*site$/i.test(siteVal)) {
      rawStatus = "Bundling Induk";
    }
    parsed.push({
      rowIndex: parsed.length + 1,
      sourceSheet: cleanSheet,
      sourceTab: cleanTab,
      noFb: fbVal,
      companyName: company,
      externalCustomerId: getCell(r, idxCid),
      siteName: derivedSite,
      bandwidth: getCell(r, idxBw),
      serviceName: svcVal,
      techClientName: techClientVal,
      siteByOlt: oltVal,
      snOnu: snOnuVal,
      techService: techSvcVal,
      ipAddress: rawIpVal,
      additionalIp: addIpVal,
      startDate: formatDateIsoLocal_(r[idxStart]),
      endDate: formatDateIsoLocal_(r[idxEnd]),
      installAddress: addrVal,
      priceExcPpn: formatRupiah_(getCell(r, idxPrice)),
      siteStatus: normalizeSiteStatus_(rawStatus || "Active")
    });
  }
  return parsed;
}

function readExternalBundlingSpreadsheet_(spreadsheetId) {
  var id = clean_(spreadsheetId);
  if (!id) throw new Error("ID Spreadsheet bundling belum diisi.");
  var ss;
  try {
    ss = SpreadsheetApp.openById(id);
  } catch (err) {
    throw new Error("Tidak dapat membuka Spreadsheet bundling (" + id + "). Pastikan akun Google deployer memiliki akses Editor/Viewer. Detail: " + err.message);
  }

  var sheets = ss.getSheets();
  var collected = [];
  sheets.forEach(function(sheet) {
    var name = clean_(sheet.getName());
    if (HEADERS[name] || CONFIG.SOURCE_SHEETS.indexOf(name) !== -1) return;
    if (sheet.getLastRow() < 2 || sheet.getLastColumn() < 3) return;
    var grid = sheet.getDataRange().getValues();
    var csvLines = grid.map(function(row) {
      return row.map(function(cell) {
        if (cell instanceof Date) return formatDateIsoLocal_(cell);
        return escapeCsvCell_(cell);
      }).join(",");
    }).join("\n");
    try {
      var rows = parseBundlingRowsFromCsvText_(csvLines, name, "");
      rows.forEach(function(item) { collected.push(item); });
    } catch (e) {}
  });
  return collected;
}

function syncAndReconcileBundlingInternal_(actor, options) {
  options = options || {};
  var mode = clean_(options.mode).toLowerCase() || "seed";
  var createMissingParents = options.createMissingParents === undefined ? true : isTrue_(options.createMissingParents);
  var now = new Date();
  var nowIso = now.toISOString();

  var incomingRecords = [];
  if (mode === "csv") {
    incomingRecords = parseBundlingRowsFromCsvText_(options.csvText, options.sourceTab, options.sourceSheet);
  } else if (mode === "spreadsheet") {
    var settings = getSettingsMap_();
    var localBndId = (typeof LOCAL_SECRET_OVERRIDES !== "undefined" && LOCAL_SECRET_OVERRIDES) ? clean_(LOCAL_SECRET_OVERRIDES.BUNDLING_SPREADSHEET_ID) : "";
    var ssId = clean_(options.spreadsheetId) || clean_(settings.BUNDLING_SPREADSHEET_ID) || localBndId;
    incomingRecords = readExternalBundlingSpreadsheet_(ssId);
  } else {
    incomingRecords = (typeof getBundlingSeedRecords_ === "function") ? getBundlingSeedRecords_() : [];
  }

  if (!incomingRecords.length) {
    return {
      success: true,
      totalProcessed: 0,
      inserted: 0,
      updated: 0,
      matchedCustomers: 0,
      createdCustomers: 0,
      message: "Tidak ada baris data bundling untuk diproses."
    };
  }

  var existingCustomers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var candidates = existingCustomers.map(function(c) {
    return { customer: c, ext: parseExtendedFieldsSafe_(c) };
  });

  var maxCusNum = 0;
  readObjects_(DB.CUSTOMERS).forEach(function(c) {
    var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxCusNum) maxCusNum = n;
    }
  });
  var nextCustomerId = function() {
    maxCusNum++;
    var s = String(maxCusNum);
    while (s.length < 4) s = "0" + s;
    return "CUS-" + s;
  };

  // Kelompokkan per Tab Bundling (atau Perusahaan + Brand) agar 1 tab klien tetap 1 bundling utuh (termasuk variasi penulisan nama entitas pada satu tab).
  var groups = [];
  var groupIndex = {};
  var getGroupKey = function(r) {
    var comp = clean_(r.companyName) || clean_(r.sourceTab) || "Unknown Client";
    var sheet = clean_(r.sourceSheet) || "CIFO";
    var tab = clean_(r.sourceTab);
    if (tab && tab !== "CSV-Bundling" && tab !== "MANUAL") {
      return "TAB::" + tab.toUpperCase();
    }
    return normalizeCompanyKey_(comp) + "::" + sheet.toUpperCase();
  };

  incomingRecords.forEach(function(r) {
    var comp = clean_(r.companyName) || clean_(r.sourceTab) || "Unknown Client";
    var sheet = clean_(r.sourceSheet) || "CIFO";
    var key = getGroupKey(r);
    if (!groupIndex[key]) {
      groupIndex[key] = {
        key: key,
        companyName: comp,
        aliases: [comp],
        sourceSheet: sheet,
        rows: []
      };
      groups.push(groupIndex[key]);
    } else if (groupIndex[key].aliases.indexOf(comp) === -1) {
      groupIndex[key].aliases.push(comp);
    }
    groupIndex[key].rows.push(r);
  });

  var newCustomers = [];
  var matchedCompanyCount = 0;
  var createdCompanyCount = 0;
  var resolvedByGroupKey = {};

  groups.forEach(function(grp) {
    var matchRes = matchBundlingGroupToCustomer_(grp, candidates);
    if (matchRes.matched) {
      matchedCompanyCount++;
      resolvedByGroupKey[grp.key] = {
        customerId: clean_(matchRes.customer.CUSTOMER_ID),
        matchStatus: "Matched",
        matchNote: matchRes.note
      };
      return;
    }

    if (!createMissingParents) {
      resolvedByGroupKey[grp.key] = {
        customerId: "",
        matchStatus: "Unmatched",
        matchNote: matchRes.note
      };
      return;
    }

    var newCid = nextCustomerId();
    createdCompanyCount++;
    var firstRow = grp.rows[0] || {};
    var activeRows = grp.rows.filter(function(r) { return normalizeSiteStatus_(r.siteStatus) !== "Bundling Induk"; });
    var totalMrr = 0;
    activeRows.forEach(function(r) {
      var n = parseCurrencyNumber_(r.priceExcPpn);
      if (n !== null) totalMrr += n;
    });

    var extObj = normalizeExtendedCurrencyFields_({
      ID_PELANGGAN: firstRow.externalCustomerId || "",
      PERUSAHAAN: grp.companyName,
      EXTERNAL_CUSTOMER_ID: firstRow.externalCustomerId || "",
      NO_FB: firstRow.noFb || "",
      BRAND_RAW: grp.sourceSheet,
      LAYANAN: firstRow.serviceName || "",
      BANDWIDTH: firstRow.bandwidth || "",
      SITE: grp.rows.length > 1 ? (activeRows.length + " Site Bundling") : (firstRow.siteName || ""),
      ALAMAT_PEMASANGAN: firstRow.installAddress || "",
      HARGA_SEBELUM_PPN: totalMrr > 0 ? formatRupiah_(totalMrr) : clean_(firstRow.priceExcPpn),
      HARGA_SETELAH_PPN: totalMrr > 0 ? formatRupiah_(totalMrr) : clean_(firstRow.priceExcPpn)
    });

    var custType = inferCustomerTypeFromBundlingGroup_(grp.rows);
    var newCustRec = {
      CUSTOMER_ID: newCid,
      CUSTOMER_TYPE: custType,
      CUSTOMER_NAME: grp.companyName,
      COMPANY_NAME: grp.companyName,
      CUSTOMER_CATEGORY: "Bundling (" + activeRows.length + " Site)",
      CUSTOMER_STATUS: "Active",
      CONTACT_PERSON: "",
      PHONE: "",
      ALTERNATIVE_PHONE: "",
      EMAIL: "",
      ADDRESS: firstRow.installAddress || "",
      CITY: "",
      PROVINCE: "",
      CUSTOMER_SOURCE: grp.sourceSheet,
      ASSIGNED_STAFF: "",
      SERVICE_TYPE: firstRow.serviceName || "",
      NOTES: "Pelanggan bundling (" + activeRows.length + " site) dari " + clean_(firstRow.sourceTab),
      CREATED_AT: now,
      CREATED_BY: actor,
      UPDATED_AT: now,
      UPDATED_BY: actor,
      DELETED_AT: "",
      DELETED_BY: "",
      IS_DELETED: false,
      COMPLETENESS_STATUS: "Incomplete",
      SOURCE_SHEET: "",
      SOURCE_ROW: "",
      SOURCE_KEY: "",
      ID_PELANGGAN: firstRow.externalCustomerId || "",
      BRAND: grp.sourceSheet,
      BRANCH: "",
      SEGMENT: "Bundling",
      BANDWIDTH: firstRow.bandwidth || "",
      SITE_NAME: firstRow.siteName || "",
      IP_ADDRESS: firstRow.ipAddress || "",
      SN_ONU: firstRow.snOnu || "",
      CONTRACT_STATUS: "Active",
      MRR_AFTER_TAX: totalMrr > 0 ? formatRupiah_(totalMrr) : formatRupiah_(firstRow.priceExcPpn),
      EXTENDED_FIELDS_JSON: serializeExtendedFieldsCompact_(extObj),
      LAST_SYNCED_AT: nowIso
    };
    newCustomers.push(newCustRec);
    candidates.push({ customer: newCustRec, ext: extObj });

    resolvedByGroupKey[grp.key] = {
      customerId: newCid,
      matchStatus: "Auto-Created",
      matchNote: "Induk pelanggan bundling dibuat otomatis di MASTER_PELANGGAN"
    };
  });

  if (newCustomers.length > 0) {
    appendObjectsBatch_(DB.CUSTOMERS, newCustomers);
  }

  var existingSites = readObjects_(DB.SITES);
  var maxSiteNum = 0;
  var occCounterExisting = {};
  var existingByIdentity = {};

  existingSites.forEach(function(s) {
    var m = clean_(s.SITE_RECORD_ID).match(/^SIT-(\d+)$/i);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxSiteNum) maxSiteNum = n;
    }
    var baseKey = [
      clean_(s.SOURCE_TAB).toLowerCase().replace(/\s+/g, " "),
      clean_(s.NO_FB).toLowerCase().replace(/\s+/g, " "),
      clean_(s.EXTERNAL_CUSTOMER_ID).toLowerCase().replace(/\s+/g, " "),
      clean_(s.SITE_NAME).toLowerCase().replace(/\s+/g, " "),
      clean_(s.START_DATE).toLowerCase().replace(/\s+/g, " "),
      clean_(s.INSTALL_ADDRESS).toLowerCase().replace(/\s+/g, " ").slice(0, 40)
    ].join("|");
    occCounterExisting[baseKey] = (occCounterExisting[baseKey] || 0) + 1;
    var fullKey = baseKey + "#" + occCounterExisting[baseKey];
    existingByIdentity[fullKey] = s;
  });

  var nextSiteId = function() {
    maxSiteNum++;
    var s = String(maxSiteNum);
    while (s.length < 4) s = "0" + s;
    return "SIT-" + s;
  };

  var occCounterIncoming = {};
  var toInsertSites = [];
  var toUpdateSites = [];

  incomingRecords.forEach(function(r) {
    var grpKey = getGroupKey(r);
    var comp = clean_(r.companyName) || clean_(r.sourceTab) || "Unknown Client";
    var sheet = clean_(r.sourceSheet) || "CIFO";
    var resInfo = resolvedByGroupKey[grpKey] || { customerId: "", matchStatus: "Unmatched", matchNote: "" };

    var baseKey = [
      clean_(r.sourceTab).toLowerCase().replace(/\s+/g, " "),
      clean_(r.noFb).toLowerCase().replace(/\s+/g, " "),
      clean_(r.externalCustomerId).toLowerCase().replace(/\s+/g, " "),
      clean_(r.siteName).toLowerCase().replace(/\s+/g, " "),
      clean_(r.startDate).toLowerCase().replace(/\s+/g, " "),
      clean_(r.installAddress).toLowerCase().replace(/\s+/g, " ").slice(0, 40)
    ].join("|");
    occCounterIncoming[baseKey] = (occCounterIncoming[baseKey] || 0) + 1;
    var identityKey = baseKey + "#" + occCounterIncoming[baseKey];

    var existing = existingByIdentity[identityKey];
    var formattedPrice = formatRupiah_(r.priceExcPpn);
    if (!existing) {
      toInsertSites.push({
        SITE_RECORD_ID: nextSiteId(),
        CUSTOMER_ID: resInfo.customerId,
        COMPANY_NAME: comp,
        SOURCE_SHEET: sheet,
        SOURCE_TAB: clean_(r.sourceTab),
        NO_FB: clean_(r.noFb),
        EXTERNAL_CUSTOMER_ID: clean_(r.externalCustomerId),
        SITE_NAME: clean_(r.siteName),
        BANDWIDTH: clean_(r.bandwidth),
        SERVICE_NAME: clean_(r.serviceName),
        TECH_CLIENT_NAME: clean_(r.techClientName),
        SITE_BY_OLT: clean_(r.siteByOlt),
        SN_ONU: clean_(r.snOnu),
        TECH_SERVICE: clean_(r.techService),
        IP_ADDRESS: clean_(r.ipAddress),
        ADDITIONAL_IP: clean_(r.additionalIp),
        START_DATE: clean_(r.startDate),
        END_DATE: clean_(r.endDate),
        INSTALL_ADDRESS: clean_(r.installAddress),
        PRICE_EXC_PPN: formattedPrice,
        SITE_STATUS: normalizeSiteStatus_(r.siteStatus),
        MATCH_STATUS: resInfo.matchStatus,
        MATCH_NOTE: resInfo.matchNote,
        STATUS_REASON: "",
        STATUS_CHANGED_AT: "",
        NOTES: "",
        CREATED_AT: now,
        CREATED_BY: actor,
        UPDATED_AT: "",
        UPDATED_BY: "",
        IS_DELETED: false
      });
    } else if (!isTrue_(existing.IS_DELETED)) {
      var changed = clean_(existing.CUSTOMER_ID) !== resInfo.customerId ||
        clean_(existing.MATCH_STATUS) !== resInfo.matchStatus ||
        clean_(existing.PRICE_EXC_PPN) !== formattedPrice;
      if (changed) {
        existing.CUSTOMER_ID = resInfo.customerId || existing.CUSTOMER_ID;
        existing.MATCH_STATUS = resInfo.matchStatus;
        existing.MATCH_NOTE = resInfo.matchNote;
        existing.PRICE_EXC_PPN = formattedPrice;
        existing.UPDATED_AT = now;
        existing.UPDATED_BY = actor;
        toUpdateSites.push(existing);
      }
    }
  });

  if (toInsertSites.length > 0) appendObjectsBatch_(DB.SITES, toInsertSites);
  if (toUpdateSites.length > 0) writeObjectsBatch_(DB.SITES, toUpdateSites);

  // Automatically separate same-physical-site Split Payment entries (Fresh Money + Barter/Walanja) out of Multi-Site Bundling
  var splitReclassified = { customersUpdated: 0, sitesMigrated: 0, splitsCreated: 0 };
  if (typeof migrateSplitPaymentSitesNoLock_ === "function") {
    splitReclassified = migrateSplitPaymentSitesNoLock_(actor, "");
  }

  upsertSetting_("BUNDLING_SEED_IMPORTED", "true", actor);
  upsertSetting_("LAST_BUNDLING_SYNC_AT", nowIso, actor);

  var msg = "Rekonsiliasi " + groups.length + " klien bundling (" + incomingRecords.length + " baris): " +
    matchedCompanyCount + " cocok database, " + createdCompanyCount + " dibuat baru, +" +
    toInsertSites.length + " site ditambahkan, " + toUpdateSites.length + " diperbarui" +
    (splitReclassified.sitesMigrated > 0 ? (", " + splitReclassified.sitesMigrated + " baris Split Payment dipisahkan ke Skema Pembayaran.") : ".");
  logAction_(actor, "SYNC", "BUNDLING", "ALL", msg);

  return {
    success: true,
    totalProcessed: incomingRecords.length,
    totalClients: groups.length,
    inserted: toInsertSites.length,
    updated: toUpdateSites.length,
    matchedCustomers: matchedCompanyCount,
    createdCustomers: createdCompanyCount,
    splitPaymentMigrated: splitReclassified.sitesMigrated || 0,
    message: msg
  };
}

function apiSyncAndReconcileBundling(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  options = options || {};
  return withLock_(function() {
    return syncAndReconcileBundlingInternal_(auth.actor, options);
  });
}

function formatSiteForClient_(s) {
  var obj = toClientObject_(s);
  obj.PRICE_EXC_PPN = formatRupiah_(obj.PRICE_EXC_PPN);
  obj.START_DATE = formatDateIsoLocal_(s.START_DATE);
  obj.END_DATE = formatDateIsoLocal_(s.END_DATE);
  return obj;
}

function insertCustomerSiteNoLock_(actor, customer, payload, matchNoteOverride) {
  var allSites = readObjects_(DB.SITES);
  var newId = generateSequentialId_("SIT", allSites, "SITE_RECORD_ID", 4);
  var siteName = clean_(payload.siteName);
  if (!siteName) throw new Error("Nama Site wajib diisi.");
  var status = normalizeSiteStatus_(payload.siteStatus || "Active");
  var price = formatRupiah_(payload.priceExcPpn);
  var now = new Date();
  var custId = clean_(customer.CUSTOMER_ID);

  appendObject_(DB.SITES, {
    SITE_RECORD_ID: newId,
    CUSTOMER_ID: custId,
    COMPANY_NAME: clean_(payload.companyName) || clean_(customer.COMPANY_NAME || customer.CUSTOMER_NAME),
    SOURCE_SHEET: clean_(payload.sourceSheet) || clean_(customer.SOURCE_SHEET || customer.BRAND || "MANUAL"),
    SOURCE_TAB: clean_(payload.sourceTab) || "MANUAL",
    NO_FB: clean_(payload.noFb),
    EXTERNAL_CUSTOMER_ID: clean_(payload.externalCustomerId),
    SITE_NAME: siteName,
    BANDWIDTH: clean_(payload.bandwidth),
    SERVICE_NAME: clean_(payload.serviceName),
    TECH_CLIENT_NAME: clean_(payload.techClientName),
    SITE_BY_OLT: clean_(payload.siteByOlt),
    SN_ONU: clean_(payload.snOnu),
    TECH_SERVICE: clean_(payload.techService),
    IP_ADDRESS: clean_(payload.ipAddress),
    ADDITIONAL_IP: clean_(payload.additionalIp),
    START_DATE: formatDateIsoLocal_(payload.startDate),
    END_DATE: formatDateIsoLocal_(payload.endDate),
    INSTALL_ADDRESS: clean_(payload.installAddress),
    PRICE_EXC_PPN: price,
    SITE_STATUS: status,
    MATCH_STATUS: "Matched",
    MATCH_NOTE: matchNoteOverride || ("Ditambahkan manual ke pelanggan " + custId),
    STATUS_REASON: clean_(payload.statusReason),
    STATUS_CHANGED_AT: now.toISOString(),
    NOTES: clean_(payload.notes),
    CREATED_AT: now,
    CREATED_BY: actor,
    UPDATED_AT: "",
    UPDATED_BY: "",
    IS_DELETED: false
  });

  logAction_(actor, "CREATE", "CUSTOMER_SITE", newId, "Menambahkan site '" + siteName + "' (" + status + ") ke " + custId);
  return {
    success: true,
    siteRecordId: newId,
    siteName: siteName,
    siteStatus: status,
    message: "Site baru berhasil ditambahkan."
  };
}

function apiGetCustomerSites(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
  if (!customer || isTrue_(customer.IS_DELETED)) {
    throw new Error("Pelanggan tidak ditemukan.");
  }
  if (!canUserAccessCustomer_(auth, customer)) {
    throw new Error("Akses ditolak untuk data site pelanggan ini.");
  }

  var sites = readObjects_(DB.SITES).filter(function(s) {
    return !isTrue_(s.IS_DELETED) && clean_(s.CUSTOMER_ID) === clean_(customerId);
  }).map(formatSiteForClient_);

  var statsMap = buildSiteStatsMap_(sites);
  return {
    sites: sites,
    siteStats: statsMap[clean_(customerId)] || emptySiteStats_()
  };
}

function determineReconciliationStatus_(cust, stats) {
  if (stats.total === 0 && stats.induk === 0) return "DB Only (Single Site)";
  if (stats.active === 0 && stats.terminate > 0 && stats.churn === 0) return "All Terminate";
  if (stats.churn > 0 || stats.terminate > 0) return "Partial Churn / Terminate";

  var dbMrrNum = parseCurrencyNumber_(cust.MRR_AFTER_TAX);
  if (dbMrrNum !== null && stats.activeMrrNum > 0) {
    var diffRatio = Math.abs(dbMrrNum - stats.activeMrrNum) / Math.max(stats.activeMrrNum, 1);
    if (diffRatio > 0.25) return "Perlu Cek Selisih MRR";
  }
  return stats.createdCount > 0 && stats.matchedCount === 0 ? "Auto-Created & Active" : "Matched & Active";
}

function apiGetReconciliationOverview(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "customer:view");
  filters = filters || {};

  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && canUserAccessCustomer_(auth, c);
  });
  var custById = {};
  customers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var allSites = readObjects_(DB.SITES).filter(function(s) {
    if (isTrue_(s.IS_DELETED)) return false;
    var cid = clean_(s.CUSTOMER_ID);
    return !cid || !!custById[cid] || auth.role !== ROLES.STAFF || auth.scope !== "assigned";
  });

  var statsMap = buildSiteStatsMap_(allSites);
  var search = clean_(filters.search).toLowerCase();
  var statusFilter = clean_(filters.siteStatus);
  var sourceFilter = clean_(filters.sourceSheet).toUpperCase();
  var clientMode = clean_(filters.clientMode) || "bundling"; // bundling | all

  var clients = [];
  var totals = {
    bundlingClients: 0,
    totalSites: 0,
    activeSites: 0,
    churnSites: 0,
    terminateSites: 0,
    indukSites: 0,
    matchedClients: 0,
    createdClients: 0,
    totalActiveSiteMrrNum: 0,
    unmatchedSites: 0
  };

  customers.forEach(function(cust) {
    var cid = clean_(cust.CUSTOMER_ID);
    var st = statsMap[cid] || emptySiteStats_();
    var hasSites = st.rawTotal > 0;
    if (hasSites) {
      totals.bundlingClients++;
      totals.totalSites += st.total;
      totals.activeSites += st.active;
      totals.churnSites += st.churn;
      totals.terminateSites += st.terminate;
      totals.indukSites += st.induk;
      totals.totalActiveSiteMrrNum += st.activeMrrNum;
      if (st.matchedCount > 0) totals.matchedClients++;
      else if (st.createdCount > 0) totals.createdClients++;
    }

    if (clientMode === "bundling" && !hasSites) return;
    if (sourceFilter && clean_(cust.SOURCE_SHEET || cust.BRAND).toUpperCase() !== sourceFilter) return;

    var ext = parseExtendedFieldsSafe_(cust);
    var reconStatus = determineReconciliationStatus_(cust, st);
    var rowObj = {
      CUSTOMER_ID: cid,
      CUSTOMER_NAME: clean_(cust.CUSTOMER_NAME),
      COMPANY_NAME: clean_(cust.COMPANY_NAME),
      CUSTOMER_TYPE: clean_(cust.CUSTOMER_TYPE),
      CUSTOMER_STATUS: clean_(cust.CUSTOMER_STATUS),
      SOURCE_SHEET: clean_(cust.SOURCE_SHEET || cust.BRAND),
      ID_PELANGGAN: clean_(cust.ID_PELANGGAN || ext.EXTERNAL_CUSTOMER_ID),
      DB_BEFORE_TAX: formatRupiah_(ext.HARGA_SEBELUM_PPN),
      DB_MRR_AFTER_TAX: formatRupiah_(cust.MRR_AFTER_TAX),
      SITE_TOTAL: st.total,
      SITE_ACTIVE: st.active,
      SITE_CHURN: st.churn,
      SITE_TERMINATE: st.terminate,
      SITE_INDUK: st.induk,
      SITE_ACTIVE_MRR: st.activeMrrFormatted,
      RECON_STATUS: reconStatus,
      MATCH_SOURCE: st.matchedCount > 0 ? "Matched DB" : (st.createdCount > 0 ? "Auto-Created" : (hasSites ? "Manual" : "Single DB"))
    };

    if (search) {
      var hay = [cid, rowObj.CUSTOMER_NAME, rowObj.COMPANY_NAME, rowObj.ID_PELANGGAN, rowObj.SOURCE_SHEET, rowObj.RECON_STATUS].join(" ").toLowerCase();
      if (hay.indexOf(search) === -1) return;
    }
    clients.push(rowObj);
  });

  clients.sort(function(a, b) {
    if (b.SITE_TOTAL !== a.SITE_TOTAL) return b.SITE_TOTAL - a.SITE_TOTAL;
    return a.CUSTOMER_NAME.localeCompare(b.CUSTOMER_NAME);
  });

  var filteredSites = allSites.map(function(s) {
    var obj = formatSiteForClient_(s);
    if (!clean_(obj.CUSTOMER_ID)) totals.unmatchedSites++;
    var cust = custById[clean_(s.CUSTOMER_ID)];
    obj.CUSTOMER_NAME = cust ? clean_(cust.CUSTOMER_NAME) : clean_(s.COMPANY_NAME);
    return obj;
  }).filter(function(s) {
    if (sourceFilter && clean_(s.SOURCE_SHEET).toUpperCase() !== sourceFilter) return false;
    if (statusFilter && normalizeSiteStatus_(s.SITE_STATUS) !== statusFilter) return false;
    if (search) {
      var hay = [s.SITE_RECORD_ID, s.CUSTOMER_ID, s.COMPANY_NAME, s.NO_FB, s.EXTERNAL_CUSTOMER_ID, s.SITE_NAME, s.SERVICE_NAME, s.IP_ADDRESS, s.SN_ONU, s.INSTALL_ADDRESS].join(" ").toLowerCase();
      if (hay.indexOf(search) === -1) return false;
    }
    return true;
  });

  totals.totalActiveSiteMrr = formatRupiah_(totals.totalActiveSiteMrrNum);
  totals.lastSyncAt = clean_(getSettingsMap_().LAST_BUNDLING_SYNC_AT);

  return {
    totals: totals,
    clients: clients,
    sites: filteredSites
  };
}

function apiSaveCustomerSite(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  payload = payload || {};

  return withLock_(function() {
    var siteRecordId = clean_(payload.siteRecordId);
    var customerId = clean_(payload.customerId);
    if (!customerId) throw new Error("Pelanggan induk wajib dipilih.");

    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer || isTrue_(customer.IS_DELETED)) {
      throw new Error("Pelanggan induk tidak ditemukan.");
    }
    if (!canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak untuk mengubah site pelanggan ini.");
    }

    var siteName = clean_(payload.siteName);
    if (!siteName) throw new Error("Nama Site wajib diisi.");

    var status = normalizeSiteStatus_(payload.siteStatus || "Active");
    var price = formatRupiah_(payload.priceExcPpn);
    var now = new Date();

    if (siteRecordId) {
      var existing = findById_(DB.SITES, "SITE_RECORD_ID", siteRecordId);
      if (!existing || isTrue_(existing.IS_DELETED)) {
        throw new Error("Data site tidak ditemukan.");
      }

      var statusChanged = normalizeSiteStatus_(existing.SITE_STATUS) !== status;
      existing.CUSTOMER_ID = customerId;
      existing.COMPANY_NAME = clean_(payload.companyName) || clean_(customer.COMPANY_NAME || customer.CUSTOMER_NAME);
      existing.SOURCE_SHEET = clean_(payload.sourceSheet) || clean_(existing.SOURCE_SHEET || customer.SOURCE_SHEET || customer.BRAND);
      existing.NO_FB = clean_(payload.noFb);
      existing.EXTERNAL_CUSTOMER_ID = clean_(payload.externalCustomerId);
      existing.SITE_NAME = siteName;
      existing.BANDWIDTH = clean_(payload.bandwidth);
      existing.SERVICE_NAME = clean_(payload.serviceName);
      existing.TECH_CLIENT_NAME = clean_(payload.techClientName);
      existing.SITE_BY_OLT = clean_(payload.siteByOlt);
      existing.SN_ONU = clean_(payload.snOnu);
      existing.TECH_SERVICE = clean_(payload.techService);
      existing.IP_ADDRESS = clean_(payload.ipAddress);
      existing.ADDITIONAL_IP = clean_(payload.additionalIp);
      existing.START_DATE = clean_(payload.startDate);
      existing.END_DATE = clean_(payload.endDate);
      existing.INSTALL_ADDRESS = clean_(payload.installAddress);
      existing.PRICE_EXC_PPN = price;
      existing.SITE_STATUS = status;
      if (payload.statusReason !== undefined) existing.STATUS_REASON = clean_(payload.statusReason);
      if (statusChanged) existing.STATUS_CHANGED_AT = now.toISOString();
      if (payload.notes !== undefined) existing.NOTES = clean_(payload.notes);
      existing.UPDATED_AT = now;
      existing.UPDATED_BY = auth.actor;

      writeObject_(DB.SITES, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "CUSTOMER_SITE", siteRecordId, "Memperbarui site '" + siteName + "' (" + status + ") pada " + customerId);
      return {
        success: true,
        siteRecordId: siteRecordId,
        message: "Data site berhasil diperbarui."
      };
    } else {
      return insertCustomerSiteNoLock_(auth.actor, customer, payload);
    }
  });
}

function apiUpdateSiteStatus(sessionToken, siteRecordId, nextStatus, reason) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    var site = findById_(DB.SITES, "SITE_RECORD_ID", siteRecordId);
    if (!site || isTrue_(site.IS_DELETED)) {
      throw new Error("Data site tidak ditemukan.");
    }
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", site.CUSTOMER_ID);
    if (customer && !canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak untuk mengubah status site ini.");
    }

    var normalized = normalizeSiteStatus_(nextStatus);
    if (VALID_SITE_STATUSES.indexOf(normalized) === -1) {
      throw new Error("Status site tidak valid (pilih Active, Churn, atau Terminate).");
    }

    var prev = clean_(site.SITE_STATUS);
    site.SITE_STATUS = normalized;
    if (reason !== undefined) site.STATUS_REASON = clean_(reason);
    site.STATUS_CHANGED_AT = new Date().toISOString();
    site.UPDATED_AT = new Date();
    site.UPDATED_BY = auth.actor;
    writeObject_(DB.SITES, site._row, site);

    logAction_(
      auth.actor,
      "STATUS_CHANGE",
      "CUSTOMER_SITE",
      clean_(site.SITE_RECORD_ID),
      "Mengubah status site '" + clean_(site.SITE_NAME) + "' dari " + prev + " -> " + normalized + (clean_(reason) ? " (" + clean_(reason) + ")" : "")
    );

    return {
      success: true,
      siteRecordId: clean_(site.SITE_RECORD_ID),
      siteStatus: normalized,
      message: "Status site '" + clean_(site.SITE_NAME) + "' diubah ke " + normalized + "."
    };
  });
}

function apiDeleteCustomerSite(sessionToken, siteRecordId) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    var site = findById_(DB.SITES, "SITE_RECORD_ID", siteRecordId);
    if (!site || isTrue_(site.IS_DELETED)) {
      throw new Error("Data site tidak ditemukan.");
    }
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", site.CUSTOMER_ID);
    if (customer && !canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak untuk menghapus site ini.");
    }

    site.IS_DELETED = true;
    site.UPDATED_AT = new Date();
    site.UPDATED_BY = auth.actor;
    writeObject_(DB.SITES, site._row, site);

    logAction_(auth.actor, "DELETE", "CUSTOMER_SITE", clean_(site.SITE_RECORD_ID), "Menghapus site '" + clean_(site.SITE_NAME) + "' dari " + clean_(site.CUSTOMER_ID));
    return {
      success: true,
      message: "Site '" + clean_(site.SITE_NAME) + "' berhasil dikurangi/dihapus."
    };
  });
}
