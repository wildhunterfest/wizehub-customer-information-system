/******************************************************
 * DATAREPOSITORY.JS
 * Akses Google Sheets terpusat, batch read/write,
 * LockService, dan CacheService untuk master data.
 ******************************************************/

var _EXEC_CACHE = {};

function clearExecutionCache_() {
  _EXEC_CACHE = {};
}

function getDatabase_() {
  var propId = "";
  try {
    propId = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID") || "";
  } catch (e) {}

  var localId = (typeof LOCAL_SECRET_OVERRIDES !== "undefined" && LOCAL_SECRET_OVERRIDES) ? clean_(LOCAL_SECRET_OVERRIDES.SPREADSHEET_ID) : "";
  var targetId = clean_(propId) || clean_(CONFIG.SPREADSHEET_ID) || localId;
  if (targetId) {
    return SpreadsheetApp.openById(targetId);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error("Spreadsheet tidak ditemukan. Periksa CONFIG.SPREADSHEET_ID.");
  }
  return ss;
}

function getSheet_(name) {
  var sheet = getDatabase_().getSheetByName(name);
  if (!sheet) {
    throw new Error("Sheet tidak ditemukan: " + name + ". Jalankan setupDatabase() terlebih dahulu.");
  }
  return sheet;
}

function ensureSheetHeaders_(sheet, expectedHeaders) {
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    sheet.getRange(1, 1, 1, expectedHeaders.length)
      .setFontWeight("bold")
      .setBackground("#17243A")
      .setFontColor("#FFFFFF");
    sheet.setFrozenRows(1);
    return "CREATED";
  }

  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var currentHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(clean_);
  var missing = expectedHeaders.filter(function(h) {
    return currentHeaders.indexOf(h) === -1;
  });

  if (missing.length > 0) {
    var startCol = currentHeaders.filter(Boolean).length + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    sheet.getRange(1, startCol, 1, missing.length)
      .setFontWeight("bold")
      .setBackground("#17243A")
      .setFontColor("#FFFFFF");
    return "MIGRATED (+" + missing.length + " cols)";
  }

  return "EXISTS";
}

function isCacheableSheet_(sheetName) {
  return MASTER_CACHEABLE_SHEETS.indexOf(sheetName) !== -1;
}

function invalidateSheetCache_(sheetName) {
  delete _EXEC_CACHE[sheetName];
  if (isCacheableSheet_(sheetName)) {
    try {
      CacheService.getScriptCache().remove("MASTER_SHEET_" + sheetName);
    } catch (e) {}
  }
}

function invalidateAllCaches_() {
  _EXEC_CACHE = {};
  try {
    var keys = MASTER_CACHEABLE_SHEETS.map(function(s) { return "MASTER_SHEET_" + s; });
    CacheService.getScriptCache().removeAll(keys);
  } catch (e) {}
}

function readObjects_(sheetName, forceFresh) {
  if (!forceFresh && _EXEC_CACHE[sheetName]) {
    return _EXEC_CACHE[sheetName].map(function(item) {
      return Object.assign({}, item);
    });
  }

  if (!forceFresh && isCacheableSheet_(sheetName)) {
    try {
      var cached = CacheService.getScriptCache().get("MASTER_SHEET_" + sheetName);
      if (cached) {
        var parsed = JSON.parse(cached);
        _EXEC_CACHE[sheetName] = parsed;
        return parsed.map(function(item) {
          return Object.assign({}, item);
        });
      }
    } catch (e) {}
  }

  var sheet = getSheet_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) {
    _EXEC_CACHE[sheetName] = [];
    return [];
  }

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(clean_);
  var primaryKeyHeader = headers[0];
  var list = [];

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (clean_(row[0]) === "" && row.every(function(c) { return clean_(c) === ""; })) {
      continue;
    }
    var obj = { _row: i + 1 };
    for (var col = 0; col < headers.length; col++) {
      var header = headers[col];
      if (!header) continue;
      obj[header] = row[col];
    }
    if (primaryKeyHeader && clean_(obj[primaryKeyHeader]) !== "") {
      list.push(obj);
    }
  }

  _EXEC_CACHE[sheetName] = list;
  if (isCacheableSheet_(sheetName)) {
    try {
      var serialized = JSON.stringify(list);
      if (serialized.length < 95000) {
        CacheService.getScriptCache().put("MASTER_SHEET_" + sheetName, serialized, CONFIG.CACHE_TTL_SECONDS);
      }
    } catch (e) {}
  }

  return list.map(function(item) {
    return Object.assign({}, item);
  });
}

function findById_(sheetName, idField, id) {
  var target = clean_(id);
  if (!target) return null;
  var rows = readObjects_(sheetName);
  for (var i = 0; i < rows.length; i++) {
    if (clean_(rows[i][idField]) === target) {
      return rows[i];
    }
  }
  return null;
}

function getSheetHeaderOrder_(sheetName, sheet) {
  var expected = HEADERS[sheetName] || [];
  var lastCol = Math.max(sheet.getLastColumn(), expected.length);
  if (sheet.getLastRow() >= 1 && lastCol > 0) {
    var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(clean_).filter(Boolean);
    if (existing.length > 0) return existing;
  }
  return expected;
}

function buildRowFromObject_(headers, object) {
  return headers.map(function(header) {
    return object[header] !== undefined ? object[header] : "";
  });
}

function appendObject_(sheetName, object) {
  var sheet = getSheet_(sheetName);
  var headers = getSheetHeaderOrder_(sheetName, sheet);
  var row = buildRowFromObject_(headers, object);
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, headers.length).setValues([row]);
  invalidateSheetCache_(sheetName);
}

function appendObjectsBatch_(sheetName, objects) {
  if (!objects || objects.length === 0) return;
  var sheet = getSheet_(sheetName);
  var headers = getSheetHeaderOrder_(sheetName, sheet);
  var rows = objects.map(function(obj) {
    return buildRowFromObject_(headers, obj);
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows);
  invalidateSheetCache_(sheetName);
}

function writeObject_(sheetName, rowNumber, object) {
  var sheet = getSheet_(sheetName);
  var headers = getSheetHeaderOrder_(sheetName, sheet);
  var row = buildRowFromObject_(headers, object);
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([row]);
  invalidateSheetCache_(sheetName);
}

function writeObjectsBatch_(sheetName, objectsWithRow) {
  if (!objectsWithRow || objectsWithRow.length === 0) return;
  var sheet = getSheet_(sheetName);
  var headers = getSheetHeaderOrder_(sheetName, sheet);
  var sorted = objectsWithRow.slice().sort(function(a, b) {
    return a._row - b._row;
  });

  // Group contiguous row updates into batch setValues calls.
  var batchStart = sorted[0]._row;
  var batchRows = [buildRowFromObject_(headers, sorted[0])];

  for (var i = 1; i < sorted.length; i++) {
    var current = sorted[i];
    if (current._row === batchStart + batchRows.length) {
      batchRows.push(buildRowFromObject_(headers, current));
    } else {
      sheet.getRange(batchStart, 1, batchRows.length, headers.length).setValues(batchRows);
      batchStart = current._row;
      batchRows = [buildRowFromObject_(headers, current)];
    }
  }
  sheet.getRange(batchStart, 1, batchRows.length, headers.length).setValues(batchRows);
  invalidateSheetCache_(sheetName);
}

function deleteRowPermanent_(sheetName, rowNumber) {
  var sheet = getSheet_(sheetName);
  sheet.deleteRow(rowNumber);
  invalidateSheetCache_(sheetName);
}

function deleteRowsPermanentByPredicate_(sheetName, matchFn) {
  var rows = readObjects_(sheetName, true)
    .filter(matchFn)
    .sort(function(a, b) { return b._row - a._row; });
  if (!rows.length) return 0;
  var sheet = getSheet_(sheetName);
  rows.forEach(function(r) {
    if (r._row) sheet.deleteRow(r._row);
  });
  invalidateSheetCache_(sheetName);
  return rows.length;
}

function getSettingsMap_() {
  var rows = readObjects_(DB.SETTINGS);
  var map = {};
  rows.forEach(function(r) {
    map[clean_(r.SETTING_KEY)] = clean_(r.SETTING_VALUE);
  });
  return map;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    throw new Error("Sistem sedang sibuk memproses permintaan lain. Silakan coba beberapa detik lagi.");
  }
  clearExecutionCache_();
  try {
    return fn();
  } finally {
    clearExecutionCache_();
    try {
      lock.releaseLock();
    } catch (e) {}
  }
}
