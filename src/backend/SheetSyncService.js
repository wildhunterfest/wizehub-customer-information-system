/******************************************************
 * SHEETSYNCSERVICE.JS
 * Sinkronisasi dua arah antara sheet CIFO, SIMAYA, FORTIVA
 * dan MASTER_PELANGGAN (dukungan penuh seluruh ~80 kolom).
 ******************************************************/

function getSchemaLookup_() {
  var byNorm = {};
  (SHEET_COLUMNS_SCHEMA || []).forEach(function(item) {
    var norm = normalizeHeaderKey_(item.header);
    if (!byNorm[norm]) byNorm[norm] = [];
    byNorm[norm].push(item);
  });

  // Alias tambahan yang umum dipakai pada variasi penulisan header.
  var aliases = {
    "EMAIL PELANGGAN": "E-MAIL PELANGGAN",
    "NO. HP": "NO HP",
    "NO. TELEPON": "NO TELEPON",
    "NO. HP PIC KEUANGAN": "NO HP PIC KEUANGAN",
    "NO. HP PIC TEKNIS": "NO HP PIC TEKNIS",
    "NO. KTP PELANGGAN": "NO KTP PELANGGAN",
    "NO KTP": "NO KTP PELANGGAN",
    "NPWP": "NPWP PELANGGAN",
    "HARGA SEBELUM PPN": "HARGA SEBELUM PPN",
    "HARGA SETELAH PPN": "HARGA SETELAH PPN",
    "LOCAL LOOP": "LOCALLOOP",
    "CO-LOCATION": "CO LOCATION",
    "COLOCATION": "CO LOCATION"
  };

  Object.keys(aliases).forEach(function(aliasNorm) {
    var targetNorm = aliases[aliasNorm];
    if (byNorm[targetNorm] && !byNorm[aliasNorm]) {
      byNorm[aliasNorm] = byNorm[targetNorm];
    }
  });

  return byNorm;
}

function getSchemaByKeyMap_() {
  var map = {};
  (SHEET_COLUMNS_SCHEMA || []).forEach(function(item) {
    map[item.key] = item;
  });
  return map;
}

function detectHeaderRowAndMap_(grid) {
  if (!grid || grid.length === 0) {
    return { headerRowIdx: 0, headerRowNum: 1, columns: [], byKey: {} };
  }

  var lookup = getSchemaLookup_();
  var maxScan = Math.min(8, grid.length);
  var bestIdx = 0;
  var bestScore = -1;

  for (var r = 0; r < maxScan; r++) {
    var row = grid[r] || [];
    var score = 0;
    for (var c = 0; c < row.length; c++) {
      var norm = normalizeHeaderKey_(row[c]);
      if (norm && lookup[norm]) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }

  // Jika skor terbaik sangat rendah (< 2), gunakan baris 1 sebagai header standar.
  if (bestScore < 2) bestIdx = 0;

  var headerRow = grid[bestIdx] || [];
  var seenNormCounts = {};
  var usedKeys = {};
  var columns = [];
  var byKey = {};

  for (var col = 0; col < headerRow.length; col++) {
    var rawHeader = clean_(headerRow[col]).replace(/[\r\n\s]+/g, " ").trim();
    if (!rawHeader) continue;

    var normHeader = normalizeHeaderKey_(rawHeader);
    seenNormCounts[normHeader] = (seenNormCounts[normHeader] || 0) + 1;
    var occ = seenNormCounts[normHeader];

    var matched = null;
    var candidates = lookup[normHeader];
    if (candidates && candidates.length > 0) {
      matched = candidates.find(function(item) {
        return (item.occurrence || 1) === occ && !usedKeys[item.key];
      }) || candidates.find(function(item) {
        return !usedKeys[item.key];
      });
    }

    var key;
    var type = "text";
    if (matched) {
      key = matched.key;
      type = matched.type || "text";
    } else {
      var safeBase = "EXTRA_" + normHeader.replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
      key = occ > 1 ? (safeBase + "_" + occ) : safeBase;
      if (usedKeys[key]) key = key + "_C" + (col + 1);
    }

    usedKeys[key] = true;
    var colMeta = {
      colIdx: col,
      colNum: col + 1,
      rawHeader: rawHeader,
      normHeader: normHeader,
      key: key,
      type: type,
      schema: matched || null
    };
    columns.push(colMeta);
    byKey[key] = colMeta;
  }

  return {
    headerRowIdx: bestIdx,
    headerRowNum: bestIdx + 1,
    columns: columns,
    byKey: byKey
  };
}

function serializeExtendedFieldsCompact_(extObj) {
  var compact = {};
  Object.keys(extObj || {}).forEach(function(k) {
    var v = extObj[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      compact[k] = v;
    }
  });
  return JSON.stringify(compact);
}

function parseExtendedFieldsSafe_(customer) {
  return parseJsonSafe_(customer && customer.EXTENDED_FIELDS_JSON, {});
}

function buildSourceKeyFromExt_(extMap, rowNum) {
  var candidates = [
    extMap.ID_PELANGGAN,
    extMap.EXTERNAL_CUSTOMER_ID,
    extMap.CID_ERP,
    extMap.SID_ERP,
    extMap.SITE_ID,
    extMap.NO_FB
  ];
  for (var i = 0; i < candidates.length; i++) {
    var v = clean_(candidates[i]);
    if (v) return v;
  }
  return "ROW_" + rowNum;
}

function formatCellValueForSync_(val, type) {
  if (val === undefined || val === null || val === "") return "";
  if (type === "checkbox") {
    if (val === true || val === false) return val;
    var s = clean_(val).toLowerCase();
    if (s === "true" || s === "ya" || s === "yes" || s === "1" || s === "✓" || s === "✔") return true;
    if (s === "false" || s === "tidak" || s === "no" || s === "0") return false;
    return clean_(val);
  }
  if (type === "currency") {
    return formatRupiah_(val);
  }
  if (val instanceof Date) {
    return formatDateIsoLocal_(val);
  }
  if (typeof val === "number") {
    return String(val);
  }
  return clean_(val);
}

function isMeaningfulSourceRow_(extMap, mapInfo) {
  var keyFields = [
    extMap.PERUSAHAAN, extMap.ID_PELANGGAN, extMap.EXTERNAL_CUSTOMER_ID,
    extMap.CID_ERP, extMap.SID_ERP, extMap.NAMA_PIC, extMap.SITE,
    extMap.NAMA_BY_TEKNIS, extMap.NO_FB, extMap.NO_HP, extMap.EMAIL_PELANGGAN
  ];
  var hasKeyData = keyFields.some(function(v) { return clean_(v) !== ""; });
  if (!hasKeyData) return false;

  // Hindari mengimpor baris header duplikat jika tabel dipecah di tengah sheet.
  if (clean_(extMap.ID_PELANGGAN).toUpperCase() === "ID PELANGGAN" &&
      clean_(extMap.PERUSAHAAN).toUpperCase() === "PERUSAHAAN") {
    return false;
  }
  return true;
}

function synchronizeCoreAndExtended_(coreRecord, extMap, preferExtended, sourceSheet) {
  var rec = Object.assign({}, coreRecord);
  var ext = normalizeExtendedCurrencyFields_(Object.assign({}, extMap));

  var linkedPairs = [
    ["COMPANY_NAME", "PERUSAHAAN"],
    ["CONTACT_PERSON", "NAMA_PIC"],
    ["PHONE", "NO_HP"],
    ["ALTERNATIVE_PHONE", "NO_TELEPON"],
    ["EMAIL", "EMAIL_PELANGGAN"],
    ["ADDRESS", "ALAMAT_PEMASANGAN"],
    ["CITY", "CABANG"],
    ["SERVICE_TYPE", "LAYANAN"],
    ["ASSIGNED_STAFF", "NAMA_SALES"],
    ["CUSTOMER_CATEGORY", "SEGMEN"],
    ["NOTES", "KETERANGAN"]
  ];

  linkedPairs.forEach(function(pair) {
    var coreKey = pair[0];
    var extKey = pair[1];
    if (preferExtended) {
      if (ext[extKey] !== undefined) rec[coreKey] = clean_(ext[extKey]);
    } else {
      if (rec[coreKey] !== undefined) ext[extKey] = clean_(rec[coreKey]);
    }
  });

  if (preferExtended) {
    var resolvedName = clean_(ext.PERUSAHAAN) || clean_(ext.NAMA_PIC) ||
      clean_(ext.SITE) || clean_(ext.NAMA_BY_TEKNIS) || clean_(ext.ID_PELANGGAN);
    if (resolvedName) rec.CUSTOMER_NAME = resolvedName;

    var isLL = isLocalLoopValue_(ext.LOCALLOOP);
    rec.CUSTOMER_TYPE = normalizeCustomerSegmentType_(isLL, clean_(ext.SEGMEN) || clean_(ext.SEGMEN_TES), clean_(ext.LAYANAN));
    rec.CUSTOMER_STATUS = normalizeSubscriptionStatus_(
      ext.STATUS_BERLANGGANAN,
      ext.TANGGAL_BERHENTI_BERLANGGANAN,
      ext.ALASAN_BERHENTI_BERLANGGANAN
    );
    rec.CUSTOMER_SOURCE = sourceSheet || clean_(ext.BRAND_RAW) || clean_(rec.CUSTOMER_SOURCE);
  } else {
    if (!clean_(ext.PERUSAHAAN) && clean_(rec.CUSTOMER_NAME)) {
      ext.PERUSAHAAN = clean_(rec.CUSTOMER_NAME);
    }
    if (clean_(rec.CUSTOMER_TYPE).toLowerCase() === "local loop" && ext.LOCALLOOP === undefined) {
      ext.LOCALLOOP = true;
    }
    if (clean_(rec.CUSTOMER_STATUS) && !clean_(ext.STATUS_BERLANGGANAN)) {
      ext.STATUS_BERLANGGANAN = clean_(rec.CUSTOMER_STATUS);
    }
    if (sourceSheet && !clean_(ext.BRAND_RAW)) {
      ext.BRAND_RAW = sourceSheet;
    }
  }

  if (preferExtended) {
    rec.ID_PELANGGAN = clean_(ext.ID_PELANGGAN);
    rec.BRAND = clean_(ext.BRAND_RAW) || sourceSheet || clean_(rec.BRAND);
    rec.BRANCH = clean_(ext.CABANG) || clean_(rec.CITY);
    rec.SEGMENT = clean_(ext.SEGMEN) || clean_(rec.CUSTOMER_CATEGORY);
    rec.BANDWIDTH = clean_(ext.BANDWIDTH);
    rec.SITE_NAME = clean_(ext.SITE) || clean_(ext.SITE_BY_OLT);
    rec.IP_ADDRESS = clean_(ext.IP_ADDRESS);
    rec.SN_ONU = clean_(ext.SN_ONU);
    rec.CONTRACT_STATUS = clean_(ext.STATUS_KONTRAK);
    rec.MRR_AFTER_TAX = formatRupiah_(clean_(ext.HARGA_SETELAH_PPN));
  } else {
    var summaryPairs = [
      ["ID_PELANGGAN", "ID_PELANGGAN"],
      ["BANDWIDTH", "BANDWIDTH"],
      ["IP_ADDRESS", "IP_ADDRESS"],
      ["SN_ONU", "SN_ONU"],
      ["CONTRACT_STATUS", "STATUS_KONTRAK"],
      ["MRR_AFTER_TAX", "HARGA_SETELAH_PPN"]
    ];
    summaryPairs.forEach(function(sp) {
      if (ext[sp[1]] !== undefined) rec[sp[0]] = clean_(ext[sp[1]]);
      else if (rec[sp[0]] !== undefined && clean_(rec[sp[0]]) !== "") ext[sp[1]] = clean_(rec[sp[0]]);
    });
    if (rec.MRR_AFTER_TAX) rec.MRR_AFTER_TAX = formatRupiah_(rec.MRR_AFTER_TAX);
    if (ext.HARGA_SETELAH_PPN) ext.HARGA_SETELAH_PPN = formatRupiah_(ext.HARGA_SETELAH_PPN);
    rec.BRAND = clean_(ext.BRAND_RAW) || sourceSheet || clean_(rec.BRAND);
    rec.BRANCH = clean_(ext.CABANG) || clean_(rec.CITY) || clean_(rec.BRANCH);
    rec.SEGMENT = clean_(ext.SEGMEN) || clean_(rec.CUSTOMER_CATEGORY) || clean_(rec.SEGMENT);
    rec.SITE_NAME = clean_(ext.SITE) || clean_(ext.SITE_BY_OLT) || clean_(rec.SITE_NAME);
  }
  rec.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);

  return { record: rec, ext: ext };
}

function buildSourceComparisonHash_(rec) {
  return JSON.stringify([
    clean_(rec.CUSTOMER_TYPE), clean_(rec.CUSTOMER_NAME), clean_(rec.COMPANY_NAME),
    clean_(rec.CUSTOMER_CATEGORY), clean_(rec.CUSTOMER_STATUS), clean_(rec.CONTACT_PERSON),
    clean_(rec.PHONE), clean_(rec.ALTERNATIVE_PHONE), clean_(rec.EMAIL),
    clean_(rec.ADDRESS), clean_(rec.CITY), clean_(rec.CUSTOMER_SOURCE),
    clean_(rec.ASSIGNED_STAFF), clean_(rec.SERVICE_TYPE), clean_(rec.NOTES),
    clean_(rec.SOURCE_SHEET), String(rec.SOURCE_ROW || ""), clean_(rec.SOURCE_KEY),
    clean_(rec.ID_PELANGGAN), clean_(rec.BRAND), clean_(rec.BRANCH),
    clean_(rec.SEGMENT), clean_(rec.BANDWIDTH), clean_(rec.SITE_NAME),
    clean_(rec.IP_ADDRESS), clean_(rec.SN_ONU), clean_(rec.CONTRACT_STATUS),
    clean_(rec.MRR_AFTER_TAX), clean_(rec.EXTENDED_FIELDS_JSON)
  ]);
}

function parseSourceRowToMasterData_(sheetName, mapInfo, rowVals, rowNum) {
  var extMap = {};
  mapInfo.columns.forEach(function(col) {
    var formatted = formatCellValueForSync_(rowVals[col.colIdx], col.type);
    if (formatted !== "" && formatted !== undefined && formatted !== null) {
      extMap[col.key] = formatted;
    }
  });

  if (!isMeaningfulSourceRow_(extMap, mapInfo)) return null;

  var sourceKey = buildSourceKeyFromExt_(extMap, rowNum);
  var base = {
    SOURCE_SHEET: sheetName,
    SOURCE_ROW: rowNum,
    SOURCE_KEY: sourceKey,
    PROVINCE: ""
  };
  return synchronizeCoreAndExtended_(base, extMap, true, sheetName).record;
}

function syncSourceSheetsToMaster_(options) {
  return withLock_(function() {
    return syncSourceSheetsToMasterNoLock_(options);
  });
}

function syncSourceSheetsToMasterNoLock_(options) {
  options = options || {};
  var actor = clean_(options.actor) || "SYNC";
  var targetSheets = options.sheets || CONFIG.SOURCE_SHEETS || ["CIFO", "SIMAYA", "FORTIVA"];
  var ss = getDatabase_();
  var now = new Date();
  var nowIso = now.toISOString();

  var existingCustomers = readObjects_(DB.CUSTOMERS);
  var maxCusNum = 0;
  existingCustomers.forEach(function(c) {
    var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxCusNum) maxCusNum = n;
    }
  });

  function allocateNextCustomerId() {
    maxCusNum++;
    var s = String(maxCusNum);
    while (s.length < 4) s = "0" + s;
    return "CUS-" + s;
  }

  var bySheetAndKey = {};
  var bySheetAndRow = {};
  existingCustomers.forEach(function(c) {
    var sName = clean_(c.SOURCE_SHEET).toUpperCase();
    if (!sName) return;
    var sKey = clean_(c.SOURCE_KEY);
    var sRow = clean_(c.SOURCE_ROW);
    if (sKey && !sKey.match(/^ROW_\d+$/)) {
      bySheetAndKey[sName + "|" + sKey] = c;
    }
    if (sRow) {
      bySheetAndRow[sName + "|" + sRow] = c;
    }
  });

  var toInsert = [];
  var toUpdate = [];
  var claimedIds = {};
  var perSheetStats = {};

  targetSheets.forEach(function(sheetName) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      perSheetStats[sheetName] = { found: false, rows: 0, inserted: 0, updated: 0, unchanged: 0 };
      return;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) {
      perSheetStats[sheetName] = { found: true, rows: 0, inserted: 0, updated: 0, unchanged: 0 };
      return;
    }

    var grid = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    var mapInfo = detectHeaderRowAndMap_(grid);
    var stat = { found: true, headerRow: mapInfo.headerRowNum, mappedColumns: mapInfo.columns.length, rows: 0, inserted: 0, updated: 0, unchanged: 0 };
    var upperSheet = sheetName.toUpperCase();

    for (var r = mapInfo.headerRowIdx + 1; r < grid.length; r++) {
      var rowNum = r + 1;
      var parsed = parseSourceRowToMasterData_(sheetName, mapInfo, grid[r], rowNum);
      if (!parsed) continue;
      stat.rows++;

      var match = null;
      if (parsed.SOURCE_KEY && !parsed.SOURCE_KEY.match(/^ROW_\d+$/)) {
        match = bySheetAndKey[upperSheet + "|" + parsed.SOURCE_KEY];
      }
      if (!match || claimedIds[match.CUSTOMER_ID]) {
        var rowMatch = bySheetAndRow[upperSheet + "|" + rowNum];
        if (rowMatch && !claimedIds[rowMatch.CUSTOMER_ID]) {
          // Pastikan tidak menimpa baris lain yang ID eksternalnya jelas berbeda.
          var oldKey = clean_(rowMatch.SOURCE_KEY);
          if (!oldKey || oldKey.match(/^ROW_\d+$/) || oldKey === parsed.SOURCE_KEY) {
            match = rowMatch;
          }
        }
      }

      if (match && !claimedIds[match.CUSTOMER_ID]) {
        claimedIds[match.CUSTOMER_ID] = true;
        var beforeHash = buildSourceComparisonHash_(match);
        var updatedObj = Object.assign({}, match, parsed);
        // Pertahankan provinsi/catatan internal jika tidak ada di sheet sumber.
        if (!clean_(updatedObj.PROVINCE) && clean_(match.PROVINCE)) updatedObj.PROVINCE = match.PROVINCE;
        var afterHash = buildSourceComparisonHash_(updatedObj);

        if (beforeHash !== afterHash) {
          updatedObj.UPDATED_AT = now;
          updatedObj.UPDATED_BY = actor;
          updatedObj.LAST_SYNCED_AT = nowIso;
          toUpdate.push(updatedObj);
          stat.updated++;
        } else {
          stat.unchanged++;
        }
      } else {
        var newId = allocateNextCustomerId();
        var insertedObj = Object.assign({
          CUSTOMER_ID: newId,
          CREATED_AT: now,
          CREATED_BY: actor,
          UPDATED_AT: "",
          UPDATED_BY: "",
          DELETED_AT: "",
          DELETED_BY: "",
          IS_DELETED: false,
          COMPLETENESS_STATUS: "Incomplete",
          LAST_SYNCED_AT: nowIso
        }, parsed);
        toInsert.push(insertedObj);
        stat.inserted++;
      }
    }

    perSheetStats[sheetName] = stat;
  });

  if (toInsert.length > 0) appendObjectsBatch_(DB.CUSTOMERS, toInsert);
  if (toUpdate.length > 0) writeObjectsBatch_(DB.CUSTOMERS, toUpdate);

  var validationSummary = null;
  if (toInsert.length > 0 || toUpdate.length > 0 || options.forceValidate) {
    validationSummary = runBatchValidationNoLock_(actor, { skipNotifications: true });
  }

  var summaryText = targetSheets.map(function(name) {
    var st = perSheetStats[name] || {};
    if (!st.found) return name + ": tidak ditemukan";
    return name + ": " + st.rows + " baris (+" + st.inserted + " baru, " + st.updated + " update)";
  }).join(" | ");

  upsertSetting_("LAST_SOURCE_SYNC_AT", nowIso, actor);
  upsertSetting_("LAST_SOURCE_SYNC_SUMMARY", summaryText, actor);

  if (toInsert.length > 0 || toUpdate.length > 0) {
    logAction_(actor, "SYNC", "SHEET_SYNC", "ALL", "Sync sheet (" + summaryText + ")");
  }

  return {
    success: true,
    syncedAt: nowIso,
    summaryText: summaryText,
    perSheet: perSheetStats,
    totalInserted: toInsert.length,
    totalUpdated: toUpdate.length,
    validation: validationSummary
  };
}

function apiSyncSourceSheets(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return syncSourceSheetsToMaster_({ actor: auth.actor, forceValidate: true });
}

function apiGetSyncStatus(sessionToken) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var counts = { CIFO: 0, SIMAYA: 0, FORTIVA: 0, OTHER: 0, TOTAL: customers.length };

  customers.forEach(function(c) {
    var s = clean_(c.SOURCE_SHEET).toUpperCase();
    if (s === "CIFO" || s === "SIMAYA" || s === "FORTIVA") counts[s]++;
    else counts.OTHER++;
  });

  var settingsMap = getSettingsMap_();
  var triggersActive = false;
  try {
    triggersActive = ScriptApp.getProjectTriggers().some(function(t) {
      return t.getHandlerFunction() === "onSpreadsheetEdit";
    });
  } catch (e) {}

  return {
    counts: counts,
    lastSyncAt: clean_(settingsMap.LAST_SOURCE_SYNC_AT),
    lastSyncSummary: clean_(settingsMap.LAST_SOURCE_SYNC_SUMMARY),
    triggersActive: triggersActive,
    sheetGroups: SHEET_COLUMN_GROUPS,
    sheetSchema: SHEET_COLUMNS_SCHEMA
  };
}

function buildSourceRowWriteValues_(mapInfo, extMap, existingRowVals, existingFormulas, totalCols) {
  var row = [];
  for (var c = 0; c < totalCols; c++) {
    var formula = existingFormulas && existingFormulas[c] ? String(existingFormulas[c]) : "";
    if (formula && formula.charAt(0) === "=") {
      // Lindungi sel rumus pada sheet asli agar tidak tertimpa nilai statis.
      row.push(formula);
    } else {
      row.push(existingRowVals && existingRowVals[c] !== undefined ? existingRowVals[c] : "");
    }
  }

  mapInfo.columns.forEach(function(colMeta) {
    var cIdx = colMeta.colIdx;
    var formula = existingFormulas && existingFormulas[cIdx] ? String(existingFormulas[cIdx]) : "";
    if (formula && formula.charAt(0) === "=") return;

    if (extMap.hasOwnProperty(colMeta.key)) {
      var val = extMap[colMeta.key];
      if (colMeta.type === "checkbox") {
        if (typeof (existingRowVals && existingRowVals[cIdx]) === "boolean") {
          row[cIdx] = isTrue_(val);
        } else {
          row[cIdx] = val === true ? "Ya" : (val === false ? "" : val);
        }
      } else if (colMeta.type === "currency") {
        // Simpan angka murni di spreadsheet agar rumus (=AO2*0.11, dll.) tetap valid, diformat "Rp #,##0".
        var numVal = parseCurrencyNumber_(val);
        row[cIdx] = numVal !== null ? numVal : (val === undefined || val === null ? "" : val);
      } else {
        row[cIdx] = val === undefined || val === null ? "" : val;
      }
    }
  });

  return row;
}

function applySourceCurrencyNumberFormat_(sheet, rowNum, mapInfo) {
  if (!sheet || !rowNum || !mapInfo || !Array.isArray(mapInfo.columns)) return;
  try {
    mapInfo.columns.forEach(function(colMeta) {
      if (colMeta.type === "currency") {
        var cell = sheet.getRange(rowNum, colMeta.colNum, 1, 1);
        if (cell && typeof cell.setNumberFormat === "function") {
          cell.setNumberFormat('"Rp" #,##0');
        }
      }
    });
  } catch (e) {}
}

function findTargetSourceRow_(grid, mapInfo, expectedRowNum, sourceKey) {
  var upperKey = clean_(sourceKey);
  if (expectedRowNum && expectedRowNum > mapInfo.headerRowNum && expectedRowNum <= grid.length) {
    if (!upperKey || upperKey.match(/^ROW_\d+$/)) return expectedRowNum;
    var extAtRow = {};
    mapInfo.columns.forEach(function(col) {
      extAtRow[col.key] = formatCellValueForSync_(grid[expectedRowNum - 1][col.colIdx], col.type);
    });
    if (buildSourceKeyFromExt_(extAtRow, expectedRowNum) === upperKey) {
      return expectedRowNum;
    }
  }

  if (upperKey && !upperKey.match(/^ROW_\d+$/)) {
    for (var r = mapInfo.headerRowIdx + 1; r < grid.length; r++) {
      var ext = {};
      mapInfo.columns.forEach(function(col) {
        ext[col.key] = formatCellValueForSync_(grid[r][col.colIdx], col.type);
      });
      if (buildSourceKeyFromExt_(ext, r + 1) === upperKey) {
        return r + 1;
      }
    }
  }
  return expectedRowNum && expectedRowNum > mapInfo.headerRowNum ? expectedRowNum : 0;
}

function writeCustomerToSourceSheet_(customerRecord, isCreate) {
  var sourceSheet = clean_(customerRecord.SOURCE_SHEET);
  if (!sourceSheet || CONFIG.SOURCE_SHEETS.indexOf(sourceSheet) === -1) {
    return { synced: false, reason: "Non-source customer" };
  }

  var ss = getDatabase_();
  var sheet = ss.getSheetByName(sourceSheet);
  if (!sheet) {
    return { synced: false, reason: "Sheet " + sourceSheet + " tidak ditemukan di Spreadsheet." };
  }

  var lastRow = Math.max(sheet.getLastRow(), 1);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var grid = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var mapInfo = detectHeaderRowAndMap_(grid);
  if (mapInfo.columns.length === 0) {
    return { synced: false, reason: "Header sheet " + sourceSheet + " kosong." };
  }

  var extMap = parseExtendedFieldsSafe_(customerRecord);
  var totalCols = Math.max(lastCol, mapInfo.columns[mapInfo.columns.length - 1].colNum);

  if (isCreate || !customerRecord.SOURCE_ROW) {
    var appendRow = buildSourceRowWriteValues_(mapInfo, extMap, null, null, totalCols);
    var newRowNum = lastRow + 1;
    sheet.getRange(newRowNum, 1, 1, totalCols).setValues([appendRow]);
    applySourceCurrencyNumberFormat_(sheet, newRowNum, mapInfo);
    customerRecord.SOURCE_ROW = newRowNum;
    customerRecord.SOURCE_KEY = buildSourceKeyFromExt_(extMap, newRowNum);
    customerRecord.LAST_SYNCED_AT = new Date().toISOString();
    return { synced: true, action: "APPEND", rowNum: newRowNum, sheetName: sourceSheet };
  }

  var targetRow = findTargetSourceRow_(grid, mapInfo, parseInt(customerRecord.SOURCE_ROW, 10), customerRecord.SOURCE_KEY);
  if (!targetRow || targetRow > lastRow) {
    var appendRowFallback = buildSourceRowWriteValues_(mapInfo, extMap, null, null, totalCols);
    var createdRowNum = lastRow + 1;
    sheet.getRange(createdRowNum, 1, 1, totalCols).setValues([appendRowFallback]);
    applySourceCurrencyNumberFormat_(sheet, createdRowNum, mapInfo);
    customerRecord.SOURCE_ROW = createdRowNum;
    customerRecord.SOURCE_KEY = buildSourceKeyFromExt_(extMap, createdRowNum);
    customerRecord.LAST_SYNCED_AT = new Date().toISOString();
    return { synced: true, action: "APPEND", rowNum: createdRowNum, sheetName: sourceSheet };
  }

  var rowRange = sheet.getRange(targetRow, 1, 1, totalCols);
  var currentVals = rowRange.getValues()[0];
  var currentFormulas = typeof rowRange.getFormulas === "function" ? rowRange.getFormulas()[0] : [];
  var nextRow = buildSourceRowWriteValues_(mapInfo, extMap, currentVals, currentFormulas, totalCols);
  rowRange.setValues([nextRow]);
  applySourceCurrencyNumberFormat_(sheet, targetRow, mapInfo);

  customerRecord.SOURCE_ROW = targetRow;
  customerRecord.SOURCE_KEY = buildSourceKeyFromExt_(extMap, targetRow);
  customerRecord.LAST_SYNCED_AT = new Date().toISOString();
  return { synced: true, action: "UPDATE", rowNum: targetRow, sheetName: sourceSheet };
}

function syncEditedSourceRows_(sheetName, startRow, endRow, actor) {
  var ss = getDatabase_();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return { synced: 0 };

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return { synced: 0 };

  var headerScanRows = Math.min(8, lastRow);
  var headerGrid = sheet.getRange(1, 1, headerScanRows, lastCol).getValues();
  var mapInfo = detectHeaderRowAndMap_(headerGrid);

  var safeStart = Math.max(startRow, mapInfo.headerRowNum + 1);
  var safeEnd = Math.min(endRow, lastRow);
  if (safeStart > safeEnd) return { synced: 0 };

  var existingCustomers = readObjects_(DB.CUSTOMERS);
  var bySheetAndKey = {};
  var bySheetAndRow = {};
  var maxCusNum = 0;

  existingCustomers.forEach(function(c) {
    var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxCusNum) maxCusNum = n;
    }
    var sName = clean_(c.SOURCE_SHEET).toUpperCase();
    if (!sName) return;
    if (clean_(c.SOURCE_KEY) && !clean_(c.SOURCE_KEY).match(/^ROW_\d+$/)) {
      bySheetAndKey[sName + "|" + clean_(c.SOURCE_KEY)] = c;
    }
    if (clean_(c.SOURCE_ROW)) {
      bySheetAndRow[sName + "|" + clean_(c.SOURCE_ROW)] = c;
    }
  });

  var editedValues = sheet.getRange(safeStart, 1, safeEnd - safeStart + 1, lastCol).getValues();
  var upperSheet = sheetName.toUpperCase();
  var now = new Date();
  var nowIso = now.toISOString();
  var affectedIds = [];
  var toUpdate = [];
  var toInsert = [];

  for (var idx = 0; idx < editedValues.length; idx++) {
    var rowNum = safeStart + idx;
    var parsed = parseSourceRowToMasterData_(sheetName, mapInfo, editedValues[idx], rowNum);
    if (!parsed) continue;

    var match = null;
    if (parsed.SOURCE_KEY && !parsed.SOURCE_KEY.match(/^ROW_\d+$/)) {
      match = bySheetAndKey[upperSheet + "|" + parsed.SOURCE_KEY];
    }
    if (!match) {
      match = bySheetAndRow[upperSheet + "|" + rowNum];
    }

    if (match) {
      var updated = Object.assign({}, match, parsed, {
        UPDATED_AT: now,
        UPDATED_BY: actor || "SHEET_EDIT",
        LAST_SYNCED_AT: nowIso
      });
      toUpdate.push(updated);
      affectedIds.push(updated.CUSTOMER_ID);
    } else {
      maxCusNum++;
      var seq = String(maxCusNum);
      while (seq.length < 4) seq = "0" + seq;
      var newId = "CUS-" + seq;
      var created = Object.assign({
        CUSTOMER_ID: newId,
        CREATED_AT: now,
        CREATED_BY: actor || "SHEET_EDIT",
        UPDATED_AT: "",
        UPDATED_BY: "",
        DELETED_AT: "",
        DELETED_BY: "",
        IS_DELETED: false,
        COMPLETENESS_STATUS: "Incomplete",
        LAST_SYNCED_AT: nowIso
      }, parsed);
      toInsert.push(created);
      affectedIds.push(newId);
    }
  }

  if (toUpdate.length > 0) writeObjectsBatch_(DB.CUSTOMERS, toUpdate);
  if (toInsert.length > 0) appendObjectsBatch_(DB.CUSTOMERS, toInsert);

  affectedIds.forEach(function(cid) {
    validateCustomer_(cid);
  });

  if (affectedIds.length > 0) {
    upsertSetting_("LAST_SOURCE_SYNC_AT", nowIso, actor || "SHEET_EDIT");
  }
  return { synced: affectedIds.length };
}

function handleSpreadsheetEditEvent_(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  var sheetName = sheet.getName();
  var startRow = e.range.getRow();
  var endRow = e.range.getLastRow();
  var actor = (e.user && typeof e.user.getEmail === "function" && clean_(e.user.getEmail())) || "SHEET_EDIT";

  return withLock_(function() {
    invalidateAllCaches_();
    if (CONFIG.SOURCE_SHEETS.indexOf(sheetName) !== -1) {
      return syncEditedSourceRows_(sheetName, startRow, endRow, actor);
    }
    if (sheetName === DB.CUSTOMERS && endRow >= 2) {
      var customers = readObjects_(DB.CUSTOMERS, true);
      var rowCustomers = customers.filter(function(c) {
        return c._row >= startRow && c._row <= endRow && !isTrue_(c.IS_DELETED);
      });
      var editedColStart = typeof e.range.getColumn === "function" ? e.range.getColumn() : 1;
      var editedColEnd = typeof e.range.getLastColumn === "function" ? e.range.getLastColumn() : editedColStart;
      var headerRow = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(clean_);
      var editedHeaders = {};
      for (var cIdx = editedColStart - 1; cIdx <= editedColEnd - 1; cIdx++) {
        if (headerRow[cIdx]) editedHeaders[headerRow[cIdx]] = true;
      }

      var masterToExt = {
        ID_PELANGGAN: "ID_PELANGGAN",
        BRAND: "BRAND_RAW",
        BRANCH: "CABANG",
        SEGMENT: "SEGMEN",
        BANDWIDTH: "BANDWIDTH",
        SITE_NAME: "SITE",
        IP_ADDRESS: "IP_ADDRESS",
        SN_ONU: "SN_ONU",
        CONTRACT_STATUS: "STATUS_KONTRAK",
        MRR_AFTER_TAX: "HARGA_SETELAH_PPN"
      };

      rowCustomers.forEach(function(cust) {
        var ext = parseExtendedFieldsSafe_(cust);
        Object.keys(masterToExt).forEach(function(mKey) {
          if (editedHeaders[mKey]) {
            ext[masterToExt[mKey]] = clean_(cust[mKey]);
          }
        });
        var synced = synchronizeCoreAndExtended_(cust, ext, false, cust.SOURCE_SHEET);
        Object.assign(cust, synced.record);
        if (clean_(cust.SOURCE_SHEET) && CONFIG.SOURCE_SHEETS.indexOf(cust.SOURCE_SHEET) !== -1) {
          writeCustomerToSourceSheet_(cust, false);
        }
        writeObject_(DB.CUSTOMERS, cust._row, cust);
        validateCustomer_(cust.CUSTOMER_ID);
      });
      return { synced: rowCustomers.length };
    }
    return { synced: 0 };
  });
}
