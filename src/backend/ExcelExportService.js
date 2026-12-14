/******************************************************
 * EXCELEXPORTSERVICE.JS
 * Generator workbook Excel (.xlsx) OOXML native lengkap
 * berisi seluruh dataset WizeHub, rumus dinamis, format Rp/IDR,
 * dan 8 Chart Excel interaktif asli (ECMA-376 ChartML).
 ******************************************************/

var EXCEL_STYLES = {
  DEFAULT: 0,
  TITLE: 1,
  SUBTITLE: 2,
  SECTION: 3,
  TH: 4,
  TD: 5,
  TD_ALT: 6,
  CURR: 7,
  CURR_ALT: 8,
  INT: 9,
  INT_ALT: 10,
  PCT: 11,
  BADGE_GREEN: 12,
  BADGE_AMBER: 13,
  BADGE_RED: 14,
  BADGE_BLUE: 15,
  TOTAL_LABEL: 16,
  TOTAL_CURR: 17,
  TOTAL_INT: 18,
  KPI_INT: 19,
  KPI_CURR: 20,
  KPI_PCT: 21,
  TH_REQUIRED: 22,
  TH_OPTIONAL: 23
};

var CRC32_TABLE_ = (function() {
  var table = new Uint32Array(256);
  for (var i = 0; i < 256; i++) {
    var c = i;
    for (var k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Uint8_(u8) {
  var crc = 0xffffffff;
  for (var i = 0; i < u8.length; i++) {
    crc = CRC32_TABLE_[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function utf8EncodeUint8_(str) {
  var s = String(str === undefined || str === null ? "" : str);
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var cp = s.charCodeAt(i);
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
      var cp2 = s.charCodeAt(++i);
      var full = 0x10000 + (((cp & 0x3ff) << 10) | (cp2 & 0x3ff));
      out.push(
        0xf0 | (full >> 18),
        0x80 | ((full >> 12) & 0x3f),
        0x80 | ((full >> 6) & 0x3f),
        0x80 | (full & 0x3f)
      );
    } else {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function uint8ToBase64_(u8) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var out = [];
  for (var i = 0; i < u8.length; i += 3) {
    var b0 = u8[i];
    var hasB1 = i + 1 < u8.length;
    var hasB2 = i + 2 < u8.length;
    var b1 = hasB1 ? u8[i + 1] : 0;
    var b2 = hasB2 ? u8[i + 2] : 0;
    var n = (b0 << 16) | (b1 << 8) | b2;
    out.push(
      alphabet.charAt((n >>> 18) & 63),
      alphabet.charAt((n >>> 12) & 63),
      hasB1 ? alphabet.charAt((n >>> 6) & 63) : "=",
      hasB2 ? alphabet.charAt(n & 63) : "="
    );
  }
  return out.join("");
}

function compressEntryForZip_(rawU8) {
  if (rawU8.length > 64 && typeof Utilities !== "undefined" && typeof Utilities.gzip === "function" && typeof Utilities.newBlob === "function") {
    try {
      var signed = new Array(rawU8.length);
      for (var i = 0; i < rawU8.length; i++) {
        signed[i] = rawU8[i] > 127 ? rawU8[i] - 256 : rawU8[i];
      }
      var gzBlob = Utilities.gzip(Utilities.newBlob(signed, "application/octet-stream"));
      var gzSigned = gzBlob.getBytes();
      var gz = new Uint8Array(gzSigned.length);
      for (var j = 0; j < gzSigned.length; j++) {
        gz[j] = gzSigned[j] & 0xff;
      }
      if (gz.length >= 18 && gz[0] === 0x1f && gz[1] === 0x8b && gz[2] === 8) {
        var flg = gz[3];
        var pos = 10;
        if (flg & 4) {
          var xlen = gz[pos] | (gz[pos + 1] << 8);
          pos += 2 + xlen;
        }
        if (flg & 8) {
          while (pos < gz.length - 8 && gz[pos++] !== 0) {}
        }
        if (flg & 16) {
          while (pos < gz.length - 8 && gz[pos++] !== 0) {}
        }
        if (flg & 2) {
          pos += 2;
        }
        var deflate = gz.subarray(pos, gz.length - 8);
        if (deflate.length > 0 && deflate.length < rawU8.length) {
          var p = gz.length - 8;
          var crc = (gz[p] | (gz[p + 1] << 8) | (gz[p + 2] << 16) | (gz[p + 3] << 24)) >>> 0;
          return { method: 8, data: deflate, crc: crc, uncompLen: rawU8.length };
        }
      }
    } catch (e) {}
  }
  return { method: 0, data: rawU8, crc: crc32Uint8_(rawU8), uncompLen: rawU8.length };
}

function writeU16LE_(buf, offset, val) {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32LE_(buf, offset, val) {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

/**
 * Membangun arsip PKZIP standar dalam Uint8Array dari array { name, text }.
 */
function buildZipUint8_(entries) {
  var localChunks = [];
  var centralChunks = [];
  var localOffset = 0;

  var now = new Date();
  var dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  var dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  entries.forEach(function(ent) {
    var nameBytes = utf8EncodeUint8_(ent.name);
    var rawU8 = utf8EncodeUint8_(ent.text);
    var z = compressEntryForZip_(rawU8);

    var lfh = new Uint8Array(30 + nameBytes.length);
    writeU32LE_(lfh, 0, 0x04034b50);
    writeU16LE_(lfh, 4, 20);
    writeU16LE_(lfh, 6, 0x0800);
    writeU16LE_(lfh, 8, z.method);
    writeU16LE_(lfh, 10, dosTime);
    writeU16LE_(lfh, 12, dosDate);
    writeU32LE_(lfh, 14, z.crc);
    writeU32LE_(lfh, 18, z.data.length);
    writeU32LE_(lfh, 22, z.uncompLen);
    writeU16LE_(lfh, 26, nameBytes.length);
    writeU16LE_(lfh, 28, 0);
    lfh.set(nameBytes, 30);

    localChunks.push(lfh, z.data);

    var cdh = new Uint8Array(46 + nameBytes.length);
    writeU32LE_(cdh, 0, 0x02014b50);
    writeU16LE_(cdh, 4, 20);
    writeU16LE_(cdh, 6, 20);
    writeU16LE_(cdh, 8, 0x0800);
    writeU16LE_(cdh, 10, z.method);
    writeU16LE_(cdh, 12, dosTime);
    writeU16LE_(cdh, 14, dosDate);
    writeU32LE_(cdh, 16, z.crc);
    writeU32LE_(cdh, 20, z.data.length);
    writeU32LE_(cdh, 24, z.uncompLen);
    writeU16LE_(cdh, 28, nameBytes.length);
    writeU16LE_(cdh, 30, 0);
    writeU16LE_(cdh, 32, 0);
    writeU16LE_(cdh, 34, 0);
    writeU16LE_(cdh, 36, 0);
    writeU32LE_(cdh, 38, 0);
    writeU32LE_(cdh, 42, localOffset);
    cdh.set(nameBytes, 46);

    centralChunks.push(cdh);
    localOffset += lfh.length + z.data.length;
  });

  var cdSize = 0;
  centralChunks.forEach(function(c) { cdSize += c.length; });

  var eocd = new Uint8Array(22);
  writeU32LE_(eocd, 0, 0x06054b50);
  writeU16LE_(eocd, 4, 0);
  writeU16LE_(eocd, 6, 0);
  writeU16LE_(eocd, 8, entries.length);
  writeU16LE_(eocd, 10, entries.length);
  writeU32LE_(eocd, 12, cdSize);
  writeU32LE_(eocd, 16, localOffset);
  writeU16LE_(eocd, 20, 0);

  var totalLen = localOffset + cdSize + eocd.length;
  var out = new Uint8Array(totalLen);
  var pos = 0;
  localChunks.forEach(function(ch) { out.set(ch, pos); pos += ch.length; });
  centralChunks.forEach(function(ch) { out.set(ch, pos); pos += ch.length; });
  out.set(eocd, pos);
  return out;
}

function xmlTextEscape_(val) {
  var s = String(val === undefined || val === null ? "" : val);
  // Strip invalid XML 1.0 control characters before escaping entities.
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function xmlEscape_(val) {
  return xmlTextEscape_(val)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetter_(colNum1Based) {
  var n = colNum1Based;
  var s = "";
  while (n > 0) {
    var rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function sanitizeSheetName_(rawName, usedNames) {
  var base = clean_(rawName).replace(/[\\\/\?\*\[\]:]/g, "-").trim() || "Sheet";
  if (base.length > 31) base = base.slice(0, 31).trim();
  var candidate = base;
  var idx = 2;
  while (usedNames[candidate.toLowerCase()]) {
    var suffix = " " + idx;
    candidate = base.slice(0, Math.max(1, 31 - suffix.length)) + suffix;
    idx++;
  }
  usedNames[candidate.toLowerCase()] = true;
  return candidate;
}

function quoteSheetFormulaName_(sheetName) {
  return "'" + String(sheetName).replace(/'/g, "''") + "'";
}

function createSharedStringsRegistry_() {
  var list = [];
  var map = {};
  return {
    add: function(raw) {
      var str = String(raw === undefined || raw === null ? "" : raw).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
      if (str.length > 32000) str = str.slice(0, 32000);
      if (Object.prototype.hasOwnProperty.call(map, str)) return map[str];
      var idx = list.length;
      map[str] = idx;
      list.push(str);
      return idx;
    },
    toXml: function() {
      var parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'];
      parts.push('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + list.length + '" uniqueCount="' + list.length + '">');
      for (var i = 0; i < list.length; i++) {
        var s = list[i];
        var preserve = (/^\s|\s$|\n/.test(s)) ? ' xml:space="preserve"' : "";
        parts.push("<si><t" + preserve + ">" + xmlTextEscape_(s) + "</t></si>");
      }
      parts.push("</sst>");
      return parts.join("");
    }
  };
}

function buildStylesXml_() {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="2">',
    '<numFmt numFmtId="164" formatCode="&quot;Rp&quot; #,##0"/>',
    '<numFmt numFmtId="165" formatCode="0.0%"/>',
    '</numFmts>',
    '<fonts count="10">',
    '<font><sz val="10"/><color rgb="FF17243A"/><name val="Calibri"/></font>',
    '<font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '<font><sz val="9.5"/><color rgb="FF475467"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10.5"/><color rgb="FF1D4ED8"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF067647"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FFB54708"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FFB42318"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF17243A"/><name val="Calibri"/></font>',
    '<font><b/><sz val="12"/><color rgb="FF3157D5"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="12">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF17243A"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEEF2FF"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF3157D5"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFECFDF3"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFAEB"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3F2"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFC8321A"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF334155"/></patternFill></fill>',
    '</fills>',
    '<borders count="4">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left style="thin"><color rgb="FFE2E8F0"/></left><right style="thin"><color rgb="FFE2E8F0"/></right><top style="thin"><color rgb="FFE2E8F0"/></top><bottom style="thin"><color rgb="FFE2E8F0"/></bottom><diagonal/></border>',
    '<border><left/><right/><top/><bottom style="medium"><color rgb="FF3157D5"/></bottom><diagonal/></border>',
    '<border><left style="thin"><color rgb="FFE2E8F0"/></left><right style="thin"><color rgb="FFE2E8F0"/></right><top style="medium"><color rgb="FF3157D5"/></top><bottom style="double"><color rgb="FF3157D5"/></bottom><diagonal/></border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="24">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>',
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="164" fontId="5" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    '<xf numFmtId="164" fontId="5" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    '<xf numFmtId="3" fontId="8" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    '<xf numFmtId="3" fontId="8" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    '<xf numFmtId="165" fontId="8" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>',
    '<xf numFmtId="0" fontId="5" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="6" fillId="8" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="7" fillId="9" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="8" fillId="3" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="164" fontId="5" fillId="7" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="3" fontId="8" fillId="3" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="3" fontId="9" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="164" fontId="5" fillId="7" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="165" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="10" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="11" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>'
  ].join("");
}

function statusBadgeStyle_(val) {
  var s = clean_(val).toLowerCase();
  if (!s) return null;
  if (s === "active" || s === "complete" || s === "resolved" || s === "available" || s === "up" || s === "matched & active" || s === "matched" || s === "matched db") {
    return EXCEL_STYLES.BADGE_GREEN;
  }
  if (s === "incomplete" || s === "pending" || s === "churn" || s === "partial churn / terminate" || s === "perlu cek selisih mrr" || s === "standby" || s === "allocated" || s === "partial" || s === "medium") {
    return EXCEL_STYLES.BADGE_AMBER;
  }
  if (s === "invalid" || s === "terminate" || s === "all terminate" || s === "inactive" || s === "down" || s === "high" || s === "open") {
    return EXCEL_STYLES.BADGE_RED;
  }
  if (s === "needs review" || s === "bundling induk" || s === "qinq" || s === "hybrid" || s === "trunk" || s === "access" || s === "auto-created" || s === "auto-created & active") {
    return EXCEL_STYLES.BADGE_BLUE;
  }
  return null;
}

function buildWorksheetXml_(sheetModel, sharedStrings, hasDrawing) {
  var rows = sheetModel.rows || [];
  var colCount = sheetModel.colCount || (rows[0] ? rows[0].length : 1);
  var widths = (sheetModel.colWidths || []).slice();

  for (var c = 0; c < colCount; c++) {
    if (!widths[c]) widths[c] = 15;
  }

  // Compute dynamic column widths across sampled rows for clean Excel presentation.
  var sampleLimit = Math.min(rows.length, 250);
  for (var r = 0; r < sampleLimit; r++) {
    var row = rows[r] || [];
    for (var ci = 0; ci < row.length; ci++) {
      if (sheetModel.fixedColWidths && sheetModel.fixedColWidths[ci]) continue;
      var cell = row[ci];
      var textLen = 0;
      if (cell && typeof cell === "object" && !Array.isArray(cell)) {
        if (cell.v !== undefined && cell.v !== null) textLen = String(cell.v).length;
      } else if (cell !== undefined && cell !== null) {
        textLen = String(cell).length;
      }
      var targetW = Math.min(44, Math.max(widths[ci] || 12, textLen + 4));
      widths[ci] = targetW;
    }
  }

  var parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'];
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">');

  var freezeRows = sheetModel.freezeRows || (sheetModel.freezeHeader ? 1 : 0);
  if (freezeRows > 0) {
    var topCell = "A" + (freezeRows + 1);
    parts.push('<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + freezeRows + '" topLeftCell="' + topCell + '" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="' + topCell + '" sqref="' + topCell + '"/></sheetView></sheetViews>');
  } else {
    parts.push('<sheetViews><sheetView workbookViewId="0"><selection activeCell="A1" sqref="A1"/></sheetView></sheetViews>');
  }
  parts.push('<sheetFormatPr defaultRowHeight="19"/>');

  parts.push("<cols>");
  for (var k = 0; k < widths.length; k++) {
    parts.push('<col min="' + (k + 1) + '" max="' + (k + 1) + '" width="' + widths[k].toFixed(1) + '" customWidth="1"/>');
  }
  parts.push("</cols>");

  parts.push("<sheetData>");
  for (var ri = 0; ri < rows.length; ri++) {
    var rowCells = rows[ri] || [];
    var rowNum = ri + 1;
    var rowHeightAttr = (sheetModel.rowHeights && sheetModel.rowHeights[rowNum]) ? (' ht="' + sheetModel.rowHeights[rowNum] + '" customHeight="1"') : "";
    parts.push('<row r="' + rowNum + '"' + rowHeightAttr + ">");
    for (var cj = 0; cj < rowCells.length; cj++) {
      var rawCell = rowCells[cj];
      if (rawCell === undefined || rawCell === null || rawCell === "") continue;
      var ref = colLetter_(cj + 1) + rowNum;
      var obj = (typeof rawCell === "object" && !Array.isArray(rawCell)) ? rawCell : { v: rawCell };
      var style = obj.s !== undefined ? obj.s : EXCEL_STYLES.TD;

      if (obj.formula !== undefined && obj.formula !== null && obj.formula !== "") {
        var cachedNum = (typeof obj.v === "number" && isFinite(obj.v)) ? obj.v : 0;
        parts.push('<c r="' + ref + '" s="' + style + '"><f>' + xmlTextEscape_(obj.formula) + "</f><v>" + cachedNum + "</v></c>");
      } else if (obj.type === "n" || (typeof obj.v === "number" && isFinite(obj.v))) {
        parts.push('<c r="' + ref + '" s="' + style + '"><v>' + obj.v + "</v></c>");
      } else {
        var strVal = String(obj.v === undefined || obj.v === null ? "" : obj.v);
        if (strVal === "" && obj.s === undefined) continue;
        var sIdx = sharedStrings.add(strVal);
        parts.push('<c r="' + ref + '" t="s" s="' + style + '"><v>' + sIdx + "</v></c>");
      }
    }
    parts.push("</row>");
  }
  parts.push("</sheetData>");

  if (sheetModel.autoFilterRef) {
    parts.push('<autoFilter ref="' + xmlEscape_(sheetModel.autoFilterRef) + '"/>');
  }

  if (sheetModel.merges && sheetModel.merges.length > 0) {
    parts.push('<mergeCells count="' + sheetModel.merges.length + '">');
    sheetModel.merges.forEach(function(m) {
      parts.push('<mergeCell ref="' + xmlEscape_(m) + '"/>');
    });
    parts.push("</mergeCells>");
  }

  parts.push('<pageMargins left="0.6" right="0.6" top="0.7" bottom="0.7" header="0.3" footer="0.3"/>');
  if (hasDrawing) {
    parts.push('<drawing r:id="rId1"/>');
  }
  parts.push("</worksheet>");
  return parts.join("");
}

function buildChartXml_(spec) {
  var title = xmlTextEscape_(spec.title || "Chart");
  var cats = spec.categories && spec.categories.length ? spec.categories : ["Belum ada data"];
  var seriesList = (spec.series && spec.series.length ? spec.series : [{ name: "Jumlah", values: [0], fValues: spec.fCategories, color: "3157D5" }]).map(function(s) {
    return Object.assign({}, s, {
      values: (s.values && s.values.length) ? s.values : [0]
    });
  });

  var palette = spec.palette || ["3157D5", "067647", "F59E0B", "EF4444", "7C3AED", "0EA5E9", "14B8A6", "64748B", "EC4899", "6366F1"];
  var isDoughnut = spec.type === "doughnut" || spec.type === "pie";
  var isLine = spec.type === "line";
  var isHorizBar = spec.type === "bar";
  var axCatId = 1001;
  var axValId = 1002;

  var buildStrCache = function(items) {
    var out = ['<c:strCache><c:ptCount val="' + items.length + '"/>'];
    for (var i = 0; i < items.length; i++) {
      out.push('<c:pt idx="' + i + '"><c:v>' + xmlTextEscape_(items[i]) + "</c:v></c:pt>");
    }
    out.push("</c:strCache>");
    return out.join("");
  };

  var buildNumCache = function(nums, fmt) {
    var out = ['<c:numCache><c:formatCode>' + xmlEscape_(fmt || "General") + '</c:formatCode><c:ptCount val="' + nums.length + '"/>'];
    for (var i = 0; i < nums.length; i++) {
      var n = Number(nums[i]);
      out.push('<c:pt idx="' + i + '"><c:v>' + (isFinite(n) ? n : 0) + "</c:v></c:pt>");
    }
    out.push("</c:numCache>");
    return out.join("");
  };

  var parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<c:date1904 val="0"/><c:lang val="id-ID"/><c:roundedCorners val="1"/>',
    '<c:chart>',
    '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1100" b="1"><a:solidFill><a:srgbClr val="17243A"/></a:solidFill></a:defRPr></a:pPr><a:r><a:rPr lang="id-ID" sz="1100" b="1"><a:solidFill><a:srgbClr val="17243A"/></a:solidFill></a:rPr><a:t>' + title + '</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>',
    '<c:autoTitleDeleted val="0"/>',
    '<c:plotArea><c:layout/>'
  ];

  if (isDoughnut) {
    parts.push('<c:doughnutChart><c:varyColors val="1"/>');
    var ser0 = seriesList[0];
    parts.push('<c:ser><c:idx val="0"/><c:order val="0"/>');
    if (ser0.fName) {
      parts.push('<c:tx><c:strRef><c:f>' + xmlTextEscape_(ser0.fName) + "</c:f>" + buildStrCache([ser0.name || "Data"]) + "</c:strRef></c:tx>");
    } else {
      parts.push('<c:tx><c:v>' + xmlTextEscape_(ser0.name || "Data") + "</c:v></c:tx>");
    }
    for (var pi = 0; pi < cats.length; pi++) {
      var sliceColor = palette[pi % palette.length];
      parts.push('<c:dPt><c:idx val="' + pi + '"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="' + sliceColor + '"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>');
    }
    parts.push('<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>');
    parts.push('<c:cat><c:strRef><c:f>' + xmlTextEscape_(spec.fCategories) + "</c:f>" + buildStrCache(cats) + "</c:strRef></c:cat>");
    parts.push('<c:val><c:numRef><c:f>' + xmlTextEscape_(ser0.fValues) + "</c:f>" + buildNumCache(ser0.values, spec.numFmt || "#,##0") + "</c:numRef></c:val>");
    parts.push("</c:ser>");
    parts.push('<c:firstSliceAng val="0"/><c:holeSize val="52"/></c:doughnutChart>');
  } else if (isLine) {
    parts.push('<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>');
    seriesList.forEach(function(ser, si) {
      var clr = ser.color || palette[si % palette.length];
      parts.push('<c:ser><c:idx val="' + si + '"/><c:order val="' + si + '"/>');
      parts.push('<c:tx><c:v>' + xmlTextEscape_(ser.name || ("Seri " + (si + 1))) + "</c:v></c:tx>");
      parts.push('<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="' + clr + '"/></a:solidFill></a:ln></c:spPr>');
      parts.push('<c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr><a:solidFill><a:srgbClr val="' + clr + '"/></a:solidFill></c:spPr></c:marker>');
      parts.push('<c:cat><c:strRef><c:f>' + xmlTextEscape_(spec.fCategories) + "</c:f>" + buildStrCache(cats) + "</c:strRef></c:cat>");
      parts.push('<c:val><c:numRef><c:f>' + xmlTextEscape_(ser.fValues) + "</c:f>" + buildNumCache(ser.values, spec.numFmt || "#,##0") + "</c:numRef></c:val>");
      parts.push('<c:smooth val="0"/></c:ser>');
    });
    parts.push('<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/></c:dLbls>');
    parts.push('<c:marker val="1"/>');
    parts.push('<c:axId val="' + axCatId + '"/><c:axId val="' + axValId + '"/></c:lineChart>');
  } else {
    var dir = isHorizBar ? "bar" : "col";
    parts.push('<c:barChart><c:barDir val="' + dir + '"/><c:grouping val="clustered"/><c:varyColors val="' + (seriesList.length === 1 && spec.varyColors ? "1" : "0") + '"/>');
    seriesList.forEach(function(ser, si) {
      var clr = ser.color || palette[si % palette.length];
      parts.push('<c:ser><c:idx val="' + si + '"/><c:order val="' + si + '"/>');
      if (ser.fName) {
        parts.push('<c:tx><c:strRef><c:f>' + xmlTextEscape_(ser.fName) + "</c:f>" + buildStrCache([ser.name || "Data"]) + "</c:strRef></c:tx>");
      } else {
        parts.push('<c:tx><c:v>' + xmlTextEscape_(ser.name || "Data") + "</c:v></c:tx>");
      }
      parts.push('<c:spPr><a:solidFill><a:srgbClr val="' + clr + '"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>');
      parts.push('<c:invertIfNegative val="0"/>');
      if (seriesList.length === 1 && spec.varyColors) {
        for (var bi = 0; bi < cats.length; bi++) {
          var ptClr = palette[bi % palette.length];
          parts.push('<c:dPt><c:idx val="' + bi + '"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="' + ptClr + '"/></a:solidFill></c:spPr></c:dPt>');
        }
      }
      parts.push('<c:cat><c:strRef><c:f>' + xmlTextEscape_(spec.fCategories) + "</c:f>" + buildStrCache(cats) + "</c:strRef></c:cat>");
      parts.push('<c:val><c:numRef><c:f>' + xmlTextEscape_(ser.fValues) + "</c:f>" + buildNumCache(ser.values, spec.numFmt || "#,##0") + "</c:numRef></c:val>");
      parts.push("</c:ser>");
    });
    parts.push('<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/></c:dLbls>');
    parts.push('<c:gapWidth val="85"/><c:axId val="' + axCatId + '"/><c:axId val="' + axValId + '"/></c:barChart>');
  }

  if (!isDoughnut) {
    var catPos = isHorizBar ? "l" : "b";
    var valPos = isHorizBar ? "b" : "l";
    var valFmt = xmlEscape_(spec.numFmt || "#,##0");
    parts.push(
      '<c:catAx><c:axId val="' + axCatId + '"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="' + catPos + '"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></c:spPr><c:crossAx val="' + axValId + '"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>',
      '<c:valAx><c:axId val="' + axValId + '"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="' + valPos + '"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="' + valFmt + '" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="' + axCatId + '"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>'
    );
  }

  parts.push("</c:plotArea>");
  parts.push('<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>');
  parts.push('<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/></c:chart>');
  parts.push('<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="DCE4F2"/></a:solidFill></a:ln></c:spPr>');
  parts.push("</c:chartSpace>");
  return parts.join("");
}

function buildDrawingXml_(charts) {
  var parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
  ];
  charts.forEach(function(ch, idx) {
    var rid = "rId" + (idx + 1);
    parts.push(
      '<xdr:twoCellAnchor editAs="oneCell">',
      '<xdr:from><xdr:col>' + ch.anchor.fromCol + '</xdr:col><xdr:colOff>60000</xdr:colOff><xdr:row>' + ch.anchor.fromRow + '</xdr:row><xdr:rowOff>40000</xdr:rowOff></xdr:from>',
      '<xdr:to><xdr:col>' + ch.anchor.toCol + '</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>' + ch.anchor.toRow + '</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>',
      '<xdr:graphicFrame macro="">',
      '<xdr:nvGraphicFramePr><xdr:cNvPr id="' + (idx + 2) + '" name="' + xmlEscape_(ch.title || ("Chart " + (idx + 1))) + '"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>',
      '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>',
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">',
      '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="' + rid + '"/>',
      '</a:graphicData></a:graphic>',
      '</xdr:graphicFrame>',
      '<xdr:clientData/>',
      '</xdr:twoCellAnchor>'
    );
  });
  parts.push("</xdr:wsDr>");
  return parts.join("");
}

function buildXlsxBase64_(sheetsSpec, chartsSpec) {
  var sharedStrings = createSharedStringsRegistry_();
  var usedNames = {};
  var sheets = sheetsSpec.map(function(sh) {
    return Object.assign({}, sh, {
      name: sanitizeSheetName_(sh.name, usedNames)
    });
  });

  var files = [];

  var ctParts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
  ];

  var wbParts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000"/></bookViews>',
    "<sheets>"
  ];
  var wbRelParts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  ];

  var hasCharts = !!(chartsSpec && chartsSpec.length > 0);
  sheets.forEach(function(sh, idx) {
    var num = idx + 1;
    var rId = "rId" + num;
    wbParts.push('<sheet name="' + xmlEscape_(sh.name) + '" sheetId="' + num + '" r:id="' + rId + '"/>');
    wbRelParts.push('<Relationship Id="' + rId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + num + '.xml"/>');
    ctParts.push('<Override PartName="/xl/worksheets/sheet' + num + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
    files.push({
      name: "xl/worksheets/sheet" + num + ".xml",
      text: buildWorksheetXml_(sh, sharedStrings, num === 1 && hasCharts)
    });
  });

  var stylesRid = "rId" + (sheets.length + 1);
  var ssRid = "rId" + (sheets.length + 2);
  wbParts.push('</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
  wbRelParts.push('<Relationship Id="' + stylesRid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
  wbRelParts.push('<Relationship Id="' + ssRid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>');
  wbRelParts.push("</Relationships>");

  if (hasCharts) {
    ctParts.push('<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>');
    files.push({
      name: "xl/worksheets/_rels/sheet1.xml.rels",
      text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'
    });
    files.push({
      name: "xl/drawings/drawing1.xml",
      text: buildDrawingXml_(chartsSpec)
    });

    var drwRelParts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    ];
    chartsSpec.forEach(function(ch, cIdx) {
      var cNum = cIdx + 1;
      ctParts.push('<Override PartName="/xl/charts/chart' + cNum + '.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>');
      drwRelParts.push('<Relationship Id="rId' + cNum + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart' + cNum + '.xml"/>');
      files.push({
        name: "xl/charts/chart" + cNum + ".xml",
        text: buildChartXml_(ch)
      });
    });
    drwRelParts.push("</Relationships>");
    files.push({ name: "xl/drawings/_rels/drawing1.xml.rels", text: drwRelParts.join("") });
  }

  ctParts.push("</Types>");

  files.push({ name: "[Content_Types].xml", text: ctParts.join("") });
  files.push({
    name: "_rels/.rels",
    text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  });
  files.push({ name: "xl/workbook.xml", text: wbParts.join("") });
  files.push({ name: "xl/_rels/workbook.xml.rels", text: wbRelParts.join("") });
  files.push({ name: "xl/styles.xml", text: buildStylesXml_() });
  files.push({ name: "xl/sharedStrings.xml", text: sharedStrings.toXml() });

  return uint8ToBase64_(buildZipUint8_(files));
}

function makeHeaderRow_(headers) {
  return headers.map(function(h) {
    return { v: h, s: EXCEL_STYLES.TH };
  });
}

function formatExcelCurrencyOrTextCell_(rawVal, isAltRow) {
  var text = clean_(rawVal);
  if (!text) return { v: "", s: isAltRow ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD };
  if (text.indexOf("%") !== -1) {
    return { v: text, s: isAltRow ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD };
  }
  var num = parseCurrencyNumber_(rawVal);
  if (num !== null && isFinite(num)) {
    return { v: num, type: "n", s: isAltRow ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR };
  }
  return { v: text, s: isAltRow ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD };
}

function formatExcelTextCell_(rawVal, isAltRow, checkBadge) {
  var val = rawVal instanceof Date ? formatDateIsoLocal_(rawVal) : (rawVal === undefined || rawVal === null ? "" : rawVal);
  if (val === true) val = "Ya";
  else if (val === false) val = "Tidak";
  var str = String(val);
  if (checkBadge) {
    var badgeStyle = statusBadgeStyle_(str);
    if (badgeStyle !== null) {
      return { v: str, s: badgeStyle };
    }
  }
  return { v: str, s: isAltRow ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD };
}

function formatExcelIntCell_(numVal, isAltRow) {
  var n = Number(numVal);
  return {
    v: isFinite(n) ? n : 0,
    type: "n",
    s: isAltRow ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
  };
}

function buildMasterCustomersSheet_(customers, connsByCust, siteStatsByCust, canViewInternalNotes) {
  var baseHeaders = HEADERS.MASTER_PELANGGAN.filter(function(h) { return h !== "EXTENDED_FIELDS_JSON"; });
  var extSchemaCols = (SHEET_COLUMNS_SCHEMA || []).slice();
  if (!canViewInternalNotes) {
    baseHeaders = baseHeaders.filter(function(h) { return h !== "NOTES"; });
    extSchemaCols = extSchemaCols.filter(function(sc) {
      return sc.key !== "KETERANGAN" && sc.key !== "KETERANGAN_KONTRAK";
    });
  }

  var extraHeaders = ["SITE_TOTAL", "SITE_ACTIVE", "SITE_CHURN", "SITE_TERMINATE", "SITE_INDUK", "SITE_ACTIVE_MRR", "INTERCONNECTION_SUMMARY"];
  var allHeaders = baseHeaders.concat(extraHeaders).concat(extSchemaCols.map(function(sc) { return sc.label || sc.header; }));
  var badgeCols = { CUSTOMER_STATUS: true, COMPLETENESS_STATUS: true, CONTRACT_STATUS: true };
  var intCols = { SITE_TOTAL: true, SITE_ACTIVE: true, SITE_CHURN: true, SITE_TERMINATE: true, SITE_INDUK: true };

  var rows = [makeHeaderRow_(allHeaders)];
  var mrrSum = 0;

  customers.forEach(function(raw, idx) {
    var isAlt = idx % 2 === 1;
    var r = toClientObject_(raw);
    var ext = normalizeExtendedCurrencyFields_(parseJsonSafe_(r.EXTENDED_FIELDS_JSON, {}));
    var custConns = connsByCust[clean_(r.CUSTOMER_ID)] || [];
    var connText = custConns.map(function(cn) { return cn.KETERANGAN_DATA_CENTER; }).filter(Boolean).join(" | ");
    var sStats = siteStatsByCust[clean_(r.CUSTOMER_ID)] || emptySiteStats_();
    var mrrNum = parseCurrencyNumber_(r.MRR_AFTER_TAX);
    if (mrrNum !== null) mrrSum += mrrNum;

    var rowCells = [];
    baseHeaders.forEach(function(h) {
      if (h === "MRR_AFTER_TAX") {
        rowCells.push(formatExcelCurrencyOrTextCell_(r[h], isAlt));
      } else if (h === "CREATED_AT" || h === "UPDATED_AT" || h === "DELETED_AT" || h === "LAST_SYNCED_AT") {
        rowCells.push(formatExcelTextCell_(formatDateIsoLocal_(raw[h]), isAlt, false));
      } else {
        rowCells.push(formatExcelTextCell_(r[h], isAlt, !!badgeCols[h]));
      }
    });

    rowCells.push(formatExcelIntCell_(sStats.total, isAlt));
    rowCells.push(formatExcelIntCell_(sStats.active, isAlt));
    rowCells.push(formatExcelIntCell_(sStats.churn, isAlt));
    rowCells.push(formatExcelIntCell_(sStats.terminate, isAlt));
    rowCells.push(formatExcelIntCell_(sStats.induk, isAlt));
    rowCells.push(sStats.total > 0 || sStats.active > 0
      ? { v: sStats.activeMrrNum, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR }
      : formatExcelTextCell_("", isAlt, false));
    rowCells.push(formatExcelTextCell_(connText, isAlt, false));

    extSchemaCols.forEach(function(sc) {
      var val = ext[sc.key] !== undefined ? ext[sc.key] : "";
      if (sc.type === "currency") {
        rowCells.push(formatExcelCurrencyOrTextCell_(val, isAlt));
      } else if (sc.type === "date") {
        rowCells.push(formatExcelTextCell_(formatDateIsoLocal_(val), isAlt, false));
      } else {
        rowCells.push(formatExcelTextCell_(val, isAlt, false));
      }
    });

    rows.push(rowCells);
  });

  var endDataRow = Math.max(2, customers.length + 1);
  if (customers.length > 0) {
    var totalRow = [];
    var mrrIdx = allHeaders.indexOf("MRR_AFTER_TAX");
    var siteTotIdx = allHeaders.indexOf("SITE_TOTAL");
    var siteActIdx = allHeaders.indexOf("SITE_ACTIVE");
    var siteChIdx = allHeaders.indexOf("SITE_CHURN");
    var siteTermIdx = allHeaders.indexOf("SITE_TERMINATE");
    var siteMrrIdx = allHeaders.indexOf("SITE_ACTIVE_MRR");

    for (var ti = 0; ti < allHeaders.length; ti++) {
      var colLet = colLetter_(ti + 1);
      if (ti === 0) {
        totalRow.push({ v: "TOTAL (" + customers.length + " Pelanggan)", s: EXCEL_STYLES.TOTAL_LABEL });
      } else if (ti === mrrIdx) {
        totalRow.push({ formula: "SUM(" + colLet + "2:" + colLet + endDataRow + ")", v: mrrSum, type: "n", s: EXCEL_STYLES.TOTAL_CURR });
      } else if (ti === siteTotIdx || ti === siteActIdx || ti === siteChIdx || ti === siteTermIdx) {
        var sumVal = 0;
        var keyMap = {};
        keyMap[siteTotIdx] = "total";
        keyMap[siteActIdx] = "active";
        keyMap[siteChIdx] = "churn";
        keyMap[siteTermIdx] = "terminate";
        customers.forEach(function(c) {
          var st = siteStatsByCust[clean_(c.CUSTOMER_ID)] || emptySiteStats_();
          sumVal += st[keyMap[ti]] || 0;
        });
        totalRow.push({ formula: "SUM(" + colLet + "2:" + colLet + endDataRow + ")", v: sumVal, type: "n", s: EXCEL_STYLES.TOTAL_INT });
      } else if (ti === siteMrrIdx) {
        var sumSiteMrr = 0;
        customers.forEach(function(c) {
          var st = siteStatsByCust[clean_(c.CUSTOMER_ID)] || emptySiteStats_();
          sumSiteMrr += st.activeMrrNum || 0;
        });
        totalRow.push({ formula: "SUM(" + colLet + "2:" + colLet + endDataRow + ")", v: sumSiteMrr, type: "n", s: EXCEL_STYLES.TOTAL_CURR });
      } else {
        totalRow.push({ v: "", s: EXCEL_STYLES.TOTAL_LABEL });
      }
    }
    rows.push(totalRow);
  }

  return {
    sheetModel: {
      name: "Master Pelanggan",
      rows: rows,
      colCount: allHeaders.length,
      freezeHeader: true,
      autoFilterRef: "A1:" + colLetter_(allHeaders.length) + endDataRow
    },
    meta: {
      headers: allHeaders,
      rowCount: customers.length,
      endDataRow: endDataRow,
      mrrSum: mrrSum,
      intCols: intCols
    }
  };
}

function buildReconciliationSheet_(reconClients) {
  var headers = [
    "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME", "SOURCE_SHEET", "ID_PELANGGAN",
    "CUSTOMER_TYPE", "CUSTOMER_STATUS", "SITE_TOTAL", "SITE_ACTIVE", "SITE_CHURN",
    "SITE_TERMINATE", "SITE_INDUK", "DB_BEFORE_TAX", "DB_MRR_AFTER_TAX",
    "SITE_ACTIVE_MRR", "SELISIH_DB_VS_SITE", "MATCH_SOURCE", "RECON_STATUS"
  ];
  var rows = [makeHeaderRow_(headers)];
  var totSites = 0, totAct = 0, totCh = 0, totTerm = 0, totInduk = 0;
  var totBefore = 0, totDbMrr = 0, totSiteMrr = 0;

  reconClients.forEach(function(c, idx) {
    var isAlt = idx % 2 === 1;
    var rowNum = idx + 2;
    var dbBeforeNum = parseCurrencyNumber_(c.DB_BEFORE_TAX) || 0;
    var dbAfterNum = parseCurrencyNumber_(c.DB_MRR_AFTER_TAX) || 0;
    var siteMrrNum = parseCurrencyNumber_(c.SITE_ACTIVE_MRR) || 0;
    var diffNum = dbAfterNum - siteMrrNum;

    totSites += c.SITE_TOTAL || 0;
    totAct += c.SITE_ACTIVE || 0;
    totCh += c.SITE_CHURN || 0;
    totTerm += c.SITE_TERMINATE || 0;
    totInduk += c.SITE_INDUK || 0;
    totBefore += dbBeforeNum;
    totDbMrr += dbAfterNum;
    totSiteMrr += siteMrrNum;

    rows.push([
      formatExcelTextCell_(c.CUSTOMER_ID, isAlt, false),
      formatExcelTextCell_(c.CUSTOMER_NAME, isAlt, false),
      formatExcelTextCell_(c.COMPANY_NAME, isAlt, false),
      formatExcelTextCell_(c.SOURCE_SHEET, isAlt, false),
      formatExcelTextCell_(c.ID_PELANGGAN, isAlt, false),
      formatExcelTextCell_(c.CUSTOMER_TYPE, isAlt, false),
      formatExcelTextCell_(c.CUSTOMER_STATUS, isAlt, true),
      formatExcelIntCell_(c.SITE_TOTAL || 0, isAlt),
      formatExcelIntCell_(c.SITE_ACTIVE || 0, isAlt),
      formatExcelIntCell_(c.SITE_CHURN || 0, isAlt),
      formatExcelIntCell_(c.SITE_TERMINATE || 0, isAlt),
      formatExcelIntCell_(c.SITE_INDUK || 0, isAlt),
      { v: dbBeforeNum, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR },
      { v: dbAfterNum, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR },
      { v: siteMrrNum, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR },
      { formula: "N" + rowNum + "-O" + rowNum, v: diffNum, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR },
      formatExcelTextCell_(c.MATCH_SOURCE, isAlt, true),
      formatExcelTextCell_(c.RECON_STATUS, isAlt, true)
    ]);
  });

  var endDataRow = Math.max(2, reconClients.length + 1);
  if (reconClients.length > 0) {
    rows.push([
      { v: "TOTAL (" + reconClients.length + " Klien)", s: EXCEL_STYLES.TOTAL_LABEL },
      { v: "", s: EXCEL_STYLES.TOTAL_LABEL }, { v: "", s: EXCEL_STYLES.TOTAL_LABEL },
      { v: "", s: EXCEL_STYLES.TOTAL_LABEL }, { v: "", s: EXCEL_STYLES.TOTAL_LABEL },
      { v: "", s: EXCEL_STYLES.TOTAL_LABEL }, { v: "", s: EXCEL_STYLES.TOTAL_LABEL },
      { formula: "SUM(H2:H" + endDataRow + ")", v: totSites, type: "n", s: EXCEL_STYLES.TOTAL_INT },
      { formula: "SUM(I2:I" + endDataRow + ")", v: totAct, type: "n", s: EXCEL_STYLES.TOTAL_INT },
      { formula: "SUM(J2:J" + endDataRow + ")", v: totCh, type: "n", s: EXCEL_STYLES.TOTAL_INT },
      { formula: "SUM(K2:K" + endDataRow + ")", v: totTerm, type: "n", s: EXCEL_STYLES.TOTAL_INT },
      { formula: "SUM(L2:L" + endDataRow + ")", v: totInduk, type: "n", s: EXCEL_STYLES.TOTAL_INT },
      { formula: "SUM(M2:M" + endDataRow + ")", v: totBefore, type: "n", s: EXCEL_STYLES.TOTAL_CURR },
      { formula: "SUM(N2:N" + endDataRow + ")", v: totDbMrr, type: "n", s: EXCEL_STYLES.TOTAL_CURR },
      { formula: "SUM(O2:O" + endDataRow + ")", v: totSiteMrr, type: "n", s: EXCEL_STYLES.TOTAL_CURR },
      { formula: "SUM(P2:P" + endDataRow + ")", v: totDbMrr - totSiteMrr, type: "n", s: EXCEL_STYLES.TOTAL_CURR },
      { v: "", s: EXCEL_STYLES.TOTAL_LABEL }, { v: "", s: EXCEL_STYLES.TOTAL_LABEL }
    ]);
  }

  return {
    sheetModel: {
      name: "Rekonsiliasi Bundling",
      rows: rows,
      colCount: headers.length,
      freezeHeader: true,
      autoFilterRef: "A1:" + colLetter_(headers.length) + endDataRow
    },
    meta: {
      rowCount: reconClients.length,
      endDataRow: endDataRow,
      totSites: totSites,
      totAct: totAct,
      totCh: totCh,
      totTerm: totTerm,
      totSiteMrr: totSiteMrr
    }
  };
}

function buildSitesDetailSheet_(sites) {
  var headers = [
    "SITE_RECORD_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME", "SOURCE_SHEET", "SOURCE_TAB",
    "NO_FB", "EXTERNAL_CUSTOMER_ID", "SITE_NAME", "BANDWIDTH", "SERVICE_NAME",
    "TECH_CLIENT_NAME", "SITE_BY_OLT", "SN_ONU", "TECH_SERVICE", "IP_ADDRESS", "ADDITIONAL_IP",
    "START_DATE", "END_DATE", "INSTALL_ADDRESS", "PRICE_EXC_PPN", "SITE_STATUS",
    "MATCH_STATUS", "STATUS_REASON", "NOTES"
  ];
  var rows = [makeHeaderRow_(headers)];
  var priceSum = 0;

  sites.forEach(function(s, idx) {
    var isAlt = idx % 2 === 1;
    var pNum = parseCurrencyNumber_(s.PRICE_EXC_PPN);
    if (pNum !== null && normalizeSiteStatus_(s.SITE_STATUS) !== "Bundling Induk") priceSum += pNum;
    rows.push([
      formatExcelTextCell_(s.SITE_RECORD_ID, isAlt, false),
      formatExcelTextCell_(s.CUSTOMER_ID, isAlt, false),
      formatExcelTextCell_(s.CUSTOMER_NAME, isAlt, false),
      formatExcelTextCell_(s.COMPANY_NAME, isAlt, false),
      formatExcelTextCell_(s.SOURCE_SHEET, isAlt, false),
      formatExcelTextCell_(s.SOURCE_TAB, isAlt, false),
      formatExcelTextCell_(s.NO_FB, isAlt, false),
      formatExcelTextCell_(s.EXTERNAL_CUSTOMER_ID, isAlt, false),
      formatExcelTextCell_(s.SITE_NAME, isAlt, false),
      formatExcelTextCell_(s.BANDWIDTH, isAlt, false),
      formatExcelTextCell_(s.SERVICE_NAME, isAlt, false),
      formatExcelTextCell_(s.TECH_CLIENT_NAME, isAlt, false),
      formatExcelTextCell_(s.SITE_BY_OLT, isAlt, false),
      formatExcelTextCell_(s.SN_ONU, isAlt, false),
      formatExcelTextCell_(s.TECH_SERVICE, isAlt, false),
      formatExcelTextCell_(s.IP_ADDRESS, isAlt, false),
      formatExcelTextCell_(s.ADDITIONAL_IP, isAlt, false),
      formatExcelTextCell_(formatDateIsoLocal_(s.START_DATE), isAlt, false),
      formatExcelTextCell_(formatDateIsoLocal_(s.END_DATE), isAlt, false),
      formatExcelTextCell_(s.INSTALL_ADDRESS, isAlt, false),
      formatExcelCurrencyOrTextCell_(s.PRICE_EXC_PPN, isAlt),
      formatExcelTextCell_(s.SITE_STATUS, isAlt, true),
      formatExcelTextCell_(s.MATCH_STATUS, isAlt, true),
      formatExcelTextCell_(s.STATUS_REASON, isAlt, false),
      formatExcelTextCell_(s.NOTES, isAlt, false)
    ]);
  });

  var endDataRow = Math.max(2, sites.length + 1);
  if (sites.length > 0) {
    var totRow = new Array(headers.length);
    for (var i = 0; i < headers.length; i++) totRow[i] = { v: "", s: EXCEL_STYLES.TOTAL_LABEL };
    totRow[0] = { v: "TOTAL (" + sites.length + " Baris Site, Active Exc Induk)", s: EXCEL_STYLES.TOTAL_LABEL };
    var activeOnlySum = 0;
    sites.forEach(function(s) {
      if (normalizeSiteStatus_(s.SITE_STATUS) === "Active") {
        activeOnlySum += parseCurrencyNumber_(s.PRICE_EXC_PPN) || 0;
      }
    });
    totRow[20] = {
      formula: 'SUMIF(V2:V' + endDataRow + ',"Active",U2:U' + endDataRow + ")",
      v: activeOnlySum,
      type: "n",
      s: EXCEL_STYLES.TOTAL_CURR
    };
    rows.push(totRow);
  }

  return {
    sheetModel: {
      name: "Site Bundling (Detail)",
      rows: rows,
      colCount: headers.length,
      freezeHeader: true,
      autoFilterRef: "A1:" + colLetter_(headers.length) + endDataRow
    },
    meta: { rowCount: sites.length, endDataRow: endDataRow }
  };
}

function buildGenericDataSheet_(sheetName, headers, rawObjects, badgeCols, dateCols, canViewInternalNotes) {
  var cols = headers.slice();
  if (!canViewInternalNotes) {
    cols = cols.filter(function(h) { return h !== "NOTES" && h !== "INTERNAL_NOTE"; });
  }
  var rows = [makeHeaderRow_(cols)];
  rawObjects.forEach(function(obj, idx) {
    var isAlt = idx % 2 === 1;
    var rowCells = cols.map(function(h) {
      var v = obj[h];
      if (dateCols && dateCols[h]) {
        return formatExcelTextCell_(formatDateIsoLocal_(v), isAlt, false);
      }
      return formatExcelTextCell_(v, isAlt, !!(badgeCols && badgeCols[h]));
    });
    rows.push(rowCells);
  });
  var endDataRow = Math.max(2, rawObjects.length + 1);
  return {
    sheetModel: {
      name: sheetName,
      rows: rows,
      colCount: cols.length,
      freezeHeader: true,
      autoFilterRef: "A1:" + colLetter_(cols.length) + endDataRow
    },
    meta: { rowCount: rawObjects.length, endDataRow: endDataRow }
  };
}

function buildDcInventorySheet_(inventory) {
  var headers = [
    "LEVEL", "DC_CODE", "DC_NAME", "DC_LOCATION", "DC_STATUS",
    "RACK_NAME", "RACK_LOCATION", "RACK_TYPE", "RACK_SIZE", "POWER_CAPACITY",
    "WEIGHT_RACK", "WEIGHT_MAX", "TYPE_MMR", "TENANT",
    "SWITCH_HOSTNAME", "VENDOR", "MODEL",
    "MANAGEMENT_IP", "SUPPORTS_HYBRID", "PORT_OR_VLAN_NAME", "PORT_ROLE",
    "TYPE_OR_MODE", "OPERATIONAL_STATUS", "POLICY_OR_STATUS",
    "ASSIGNMENT_STATUS", "CONNECTED_TO"
  ];
  var rows = [makeHeaderRow_(headers)];
  var dcs = inventory.dataCenters || [];
  var racks = inventory.racks || [];
  var switches = inventory.switches || [];
  var ports = inventory.ports || [];
  var vlans = inventory.vlans || [];

  var rackByDc = {};
  racks.forEach(function(r) {
    if (!rackByDc[r.DC_ID]) rackByDc[r.DC_ID] = [];
    rackByDc[r.DC_ID].push(r);
  });
  var swByRack = {};
  switches.forEach(function(sw) {
    if (!swByRack[sw.RACK_ID]) swByRack[sw.RACK_ID] = [];
    swByRack[sw.RACK_ID].push(sw);
  });
  var portBySw = {};
  ports.forEach(function(p) {
    if (!portBySw[p.SWITCH_ID]) portBySw[p.SWITCH_ID] = [];
    portBySw[p.SWITCH_ID].push(p);
  });
  var vlanBySw = {};
  vlans.forEach(function(v) {
    if (!vlanBySw[v.SWITCH_ID]) vlanBySw[v.SWITCH_ID] = [];
    vlanBySw[v.SWITCH_ID].push(v);
  });

  var pushLine = function(arr) {
    var isAlt = rows.length % 2 === 0;
    var badgeIdx = { 4: true, 20: true, 22: true, 24: true };
    rows.push(arr.map(function(v, i) {
      return formatExcelTextCell_(v, isAlt, !!badgeIdx[i]);
    }));
  };

  dcs.forEach(function(dc) {
    var dcRacks = rackByDc[dc.DC_ID] || [];
    if (!dcRacks.length) {
      pushLine(["DATA CENTER", dc.DC_CODE, dc.DC_NAME, dc.LOCATION, dc.STATUS, "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""]);
      return;
    }
    dcRacks.forEach(function(rk) {
      var rkBase = [
        dc.DC_CODE, dc.DC_NAME, dc.LOCATION, dc.STATUS,
        rk.RACK_NAME, rk.LOCATION, rk.RACK_TYPE, rk.RACK_SIZE,
        rk.POWER_CAPACITY, rk.WEIGHT_RACK, rk.WEIGHT_MAX, rk.TYPE_MMR, rk.TENANT
      ];
      var rkSwitches = swByRack[rk.RACK_ID] || [];
      if (!rkSwitches.length) {
        pushLine(["RACK"].concat(rkBase, ["", "", "", "", "", "", "", "", "", rk.STATUS, "", ""]));
        return;
      }
      rkSwitches.forEach(function(sw) {
        var swBase = rkBase.concat([sw.HOSTNAME, sw.VENDOR, sw.MODEL, sw.MANAGEMENT_IP, isTrue_(sw.SUPPORTS_HYBRID) ? "Ya" : "Tidak"]);
        var swPorts = portBySw[sw.SWITCH_ID] || [];
        var swVlans = vlanBySw[sw.SWITCH_ID] || [];
        if (!swPorts.length && !swVlans.length) {
          pushLine(["SWITCH"].concat(swBase, ["", "", "", sw.STATUS, "", "", ""]));
        }
        swPorts.forEach(function(pt) {
          pushLine(["PORT"].concat(swBase, [pt.PORT_NAME, pt.PORT_ROLE_LABEL || "Port Arah Client", pt.PORT_TYPE, pt.OPERATIONAL_STATUS, pt.ASSIGNMENT_POLICY, pt.ASSIGNMENT_STATUS, pt.CONNECTED_SUMMARY || (pt.UPLINK_TARGET ? "Uplink -> " + pt.UPLINK_TARGET : "Kosong")]));
        });
        swVlans.forEach(function(vl) {
          pushLine(["VLAN POLICY"].concat(swBase, ["VLAN " + vl.VLAN_ID + " (" + vl.VLAN_NAME + ")", "VLAN Policy", vl.MODE_ALLOWED, vl.STATUS, "VLAN Policy", "", ""]));
        });
      });
    });
  });

  var endDataRow = Math.max(2, rows.length);
  return {
    sheetModel: {
      name: "Inventaris DC & Port",
      rows: rows,
      colCount: headers.length,
      freezeHeader: true,
      autoFilterRef: "A1:" + colLetter_(headers.length) + endDataRow
    },
    meta: { rowCount: rows.length - 1 }
  };
}

function buildDashboardAndCharts_(data) {
  var custMeta = data.custSheet.meta;
  var reconMeta = data.reconSheet.meta;
  var siteMeta = data.siteSheet.meta;
  var connMeta = data.connSheet.meta;
  var issMeta = data.issueSheet.meta;

  var custEnd = custMeta.endDataRow;
  var custTypeCol = colLetter_(custMeta.headers.indexOf("CUSTOMER_TYPE") + 1);
  var custCompCol = colLetter_(custMeta.headers.indexOf("COMPLETENESS_STATUS") + 1);
  var custSrcCol = colLetter_(custMeta.headers.indexOf("SOURCE_SHEET") + 1);
  var custMrrCol = colLetter_(custMeta.headers.indexOf("MRR_AFTER_TAX") + 1);
  var siteEnd = siteMeta.endDataRow;
  var connEnd = connMeta.endDataRow;
  var issEnd = issMeta.endDataRow;

  var rows = [];
  var setCell = function(rIdx, cIdx, val) {
    while (rows.length <= rIdx) rows.push([]);
    while (rows[rIdx].length <= cIdx) rows[rIdx].push("");
    rows[rIdx][cIdx] = val;
  };
  var putRow = function(rIdx, startCol, arr) {
    arr.forEach(function(v, i) { setCell(rIdx, startCol + i, v); });
  };

  // Rows 1-2: Executive Title & Metadata Banner (0-indexed: rows 0, 1)
  putRow(0, 0, [
    { v: "WIZEHUB CIS — EXPORT DATA LENGKAP & ANALITIK DASHBOARD", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }
  ]);
  var exportedAtStr = formatDateIsoLocal_(new Date()) + " | Operator: " + data.actor + " (" + data.role + ") | Sumber: 1 Spreadsheet Master Terpadu WizeHub";
  putRow(1, 0, [
    { v: exportedAtStr, s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }
  ]);

  // Section 1: KPI Ringkasan Utama (Rows 4-12 -> idx 3..11)
  putRow(3, 0, [
    { v: "RINGKASAN EKSEKUTIF (KPI UTAMA)", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }
  ]);
  putRow(4, 0, [
    { v: "Metrik Utama", s: EXCEL_STYLES.TH },
    { v: "Nilai (Rumus Live)", s: EXCEL_STYLES.TH },
    { v: "Satuan / Keterangan", s: EXCEL_STYLES.TH }
  ]);

  var totalCusts = data.customers.length;
  var completeCnt = data.dash.summary.complete || 0;
  var pctComplete = totalCusts > 0 ? completeCnt / totalCusts : 0;
  var activeSiteMrr = reconMeta.totSiteMrr || 0;

  var kpiRows = [
    ["Total Pelanggan Aktif Non-Arsip", { formula: "COUNTA('Master Pelanggan'!A2:A" + custEnd + ")", v: totalCusts, type: "n", s: EXCEL_STYLES.KPI_INT }, "Pelanggan"],
    ["Pelanggan Tipe Local Loop", { formula: "COUNTIF('Master Pelanggan'!" + custTypeCol + "2:" + custTypeCol + custEnd + ',"Local Loop")', v: data.dash.summary.localLoop || 0, type: "n", s: EXCEL_STYLES.KPI_INT }, "Local Loop"],
    ["Data Pelanggan Complete", { formula: "COUNTIF('Master Pelanggan'!" + custCompCol + "2:" + custCompCol + custEnd + ',"Complete")', v: completeCnt, type: "n", s: EXCEL_STYLES.KPI_INT }, "Complete"],
    ["Persentase Kualitas Data Complete", { formula: "IF(B6>0,B8/B6,0)", v: pctComplete, type: "n", s: EXCEL_STYLES.KPI_PCT }, "% Complete"],
    ["Total MRR Pelanggan (Setelah PPN)", { formula: "SUM('Master Pelanggan'!" + custMrrCol + "2:" + custMrrCol + custEnd + ")", v: custMeta.mrrSum || 0, type: "n", s: EXCEL_STYLES.KPI_CURR }, "IDR / Bulan"],
    ["Total Klien Bundling Multi-Site", { formula: "COUNTA('Rekonsiliasi Bundling'!A2:A" + reconMeta.endDataRow + ")", v: reconMeta.rowCount || 0, type: "n", s: EXCEL_STYLES.KPI_INT }, "Klien Bundling"],
    ["Total Site Bundling Aktif", { formula: "COUNTIF('Site Bundling (Detail)'!V2:V" + siteEnd + ',"Active")', v: reconMeta.totAct || 0, type: "n", s: EXCEL_STYLES.KPI_INT }, "Site Active"],
    ["Total Tagihan Site Aktif (Exc PPN)", { formula: "SUMIF('Site Bundling (Detail)'!V2:V" + siteEnd + ',"Active",\'Site Bundling (Detail)\'!U2:U' + siteEnd + ")", v: activeSiteMrr, type: "n", s: EXCEL_STYLES.KPI_CURR }, "IDR / Bulan"],
    ["Total Interkoneksi Local Loop", { formula: "COUNTA('Interkoneksi Local Loop'!A2:A" + connEnd + ")", v: connMeta.rowCount || 0, type: "n", s: EXCEL_STYLES.KPI_INT }, "Jalur Koneksi"],
    ["Total Open Data Quality Issues", { formula: "COUNTIF('Data Quality Issues'!K2:K" + issEnd + ',"<>Resolved")', v: data.dash.summary.openIssues || 0, type: "n", s: EXCEL_STYLES.KPI_INT }, "Open Issues"]
  ];
  if (totalCusts === 0) {
    delete kpiRows[0][1].formula;
    delete kpiRows[4][1].formula;
  }
  if ((reconMeta.rowCount || 0) === 0) delete kpiRows[5][1].formula;
  if ((siteMeta.rowCount || 0) === 0) {
    delete kpiRows[6][1].formula;
    delete kpiRows[7][1].formula;
  }
  if ((connMeta.rowCount || 0) === 0) delete kpiRows[8][1].formula;
  if ((issMeta.rowCount || 0) === 0) delete kpiRows[9][1].formula;

  kpiRows.forEach(function(kr, idx) {
    var r = 5 + idx;
    var isAlt = idx % 2 === 1;
    putRow(r, 0, [
      { v: kr[0], s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      kr[1],
      { v: kr[2], s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD }
    ]);
  });

  // Helper to place structured chart source tables neatly down Cols A..D starting at rowIdx 17 (Excel Row 18)
  var cursorRow = 17;

  // Table 1: Data Health
  var healthStart = cursorRow + 3; // Excel 1-based first data row (Section = +1, Header = +2, Data = +3)
  putRow(cursorRow++, 0, [{ v: "1. KESEHATAN DATA PELANGGAN (DATA HEALTH)", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Status Kualitas", "Jumlah Pelanggan", "Persentase"]));
  var healthLabels = ["Complete", "Incomplete", "Invalid", "Needs Review"];
  var healthVals = data.dash.charts.byCompleteness.values || [0, 0, 0, 0];
  var healthEnd = cursorRow + healthLabels.length;
  healthLabels.forEach(function(lbl, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    var val = healthVals[i] || 0;
    putRow(cursorRow++, 0, [
      { v: lbl, s: statusBadgeStyle_(lbl) || EXCEL_STYLES.TD },
      {
        formula: totalCusts > 0 ? ("COUNTIF('Master Pelanggan'!" + custCompCol + "2:" + custCompCol + custEnd + ',A' + rExcel + ")") : null,
        v: val,
        type: "n",
        s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
      },
      {
        formula: "IF(SUM($B$" + healthStart + ":$B$" + healthEnd + ")>0,B" + rExcel + "/SUM($B$" + healthStart + ":$B$" + healthEnd + "),0)",
        v: totalCusts > 0 ? val / totalCusts : 0,
        type: "n",
        s: EXCEL_STYLES.PCT
      }
    ]);
  });
  cursorRow++;

  // Table 2: Customers by Brand (CIFO / SIMAYA / FORTIVA / Lainnya)
  var brandStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "2. PELANGGAN & MRR PER BRAND SHEET", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Brand / Sheet", "Jumlah Pelanggan", "Total MRR (Rp)"]));
  var brandKeys = ["CIFO", "SIMAYA", "FORTIVA", "Lainnya"];
  var brandCounts = {
    CIFO: data.dash.syncStatus.counts.CIFO || 0,
    SIMAYA: data.dash.syncStatus.counts.SIMAYA || 0,
    FORTIVA: data.dash.syncStatus.counts.FORTIVA || 0,
    Lainnya: data.dash.syncStatus.counts.OTHER || 0
  };
  var brandMrr = { CIFO: 0, SIMAYA: 0, FORTIVA: 0, Lainnya: 0 };
  data.customers.forEach(function(c) {
    var sh = clean_(c.SOURCE_SHEET).toUpperCase();
    var k = (sh === "CIFO" || sh === "SIMAYA" || sh === "FORTIVA") ? sh : "Lainnya";
    brandMrr[k] += parseCurrencyNumber_(c.MRR_AFTER_TAX) || 0;
  });
  var brandEnd = cursorRow + brandKeys.length;
  brandKeys.forEach(function(bk, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    var cntF = bk === "Lainnya"
      ? (totalCusts > 0 ? ("COUNTIF('Master Pelanggan'!" + custSrcCol + "2:" + custSrcCol + custEnd + ',"")') : null)
      : (totalCusts > 0 ? ("COUNTIF('Master Pelanggan'!" + custSrcCol + "2:" + custSrcCol + custEnd + ',A' + rExcel + ")") : null);
    var mrrF = bk === "Lainnya"
      ? (totalCusts > 0 ? ("SUMIF('Master Pelanggan'!" + custSrcCol + "2:" + custSrcCol + custEnd + ',"",\'Master Pelanggan\'!' + custMrrCol + "2:" + custMrrCol + custEnd + ")") : null)
      : (totalCusts > 0 ? ("SUMIF('Master Pelanggan'!" + custSrcCol + "2:" + custSrcCol + custEnd + ',A' + rExcel + ",'Master Pelanggan'!" + custMrrCol + "2:" + custMrrCol + custEnd + ")") : null);
    putRow(cursorRow++, 0, [
      { v: bk, s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      { formula: cntF, v: brandCounts[bk], type: "n", s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT },
      { formula: mrrF, v: brandMrr[bk], type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR }
    ]);
  });
  cursorRow++;

  // Table 3: Customers by Type
  var typeStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "3. DISTRIBUSI PELANGGAN BERDASARKAN TIPE", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Tipe Pelanggan", "Jumlah Pelanggan", "Total MRR (Rp)"]));
  var typeList = data.dash.charts.byType.labels && data.dash.charts.byType.labels.length
    ? data.dash.charts.byType.labels
    : ["Local Loop", "Corporate", "Enterprise", "Dedicated", "Retail", "Other"];
  var typeCounts = {};
  var typeMrr = {};
  data.customers.forEach(function(c) {
    var t = clean_(c.CUSTOMER_TYPE) || "Other";
    typeCounts[t] = (typeCounts[t] || 0) + 1;
    typeMrr[t] = (typeMrr[t] || 0) + (parseCurrencyNumber_(c.MRR_AFTER_TAX) || 0);
  });
  var typeEnd = cursorRow + typeList.length;
  typeList.forEach(function(tl, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    putRow(cursorRow++, 0, [
      { v: tl, s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      {
        formula: totalCusts > 0 ? ("COUNTIF('Master Pelanggan'!" + custTypeCol + "2:" + custTypeCol + custEnd + ',A' + rExcel + ")") : null,
        v: typeCounts[tl] || 0,
        type: "n",
        s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
      },
      {
        formula: totalCusts > 0 ? ("SUMIF('Master Pelanggan'!" + custTypeCol + "2:" + custTypeCol + custEnd + ',A' + rExcel + ",'Master Pelanggan'!" + custMrrCol + "2:" + custMrrCol + custEnd + ")") : null,
        v: typeMrr[tl] || 0,
        type: "n",
        s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR
      }
    ]);
  });
  cursorRow++;

  // Table 4: Bundling Site Status & Rp MRR
  var siteStatStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "4. STATUS SITE BUNDLING & NILAI TAGIHAN (EXC PPN)", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Status Site", "Jumlah Site", "Total Exc PPN (Rp)"]));
  var sStatusList = ["Active", "Churn", "Terminate"];
  var siteStatusCnt = { Active: 0, Churn: 0, Terminate: 0 };
  var siteStatusMrr = { Active: 0, Churn: 0, Terminate: 0 };
  data.sites.forEach(function(s) {
    var st = normalizeSiteStatus_(s.SITE_STATUS);
    if (siteStatusCnt[st] !== undefined) {
      siteStatusCnt[st]++;
      siteStatusMrr[st] += parseCurrencyNumber_(s.PRICE_EXC_PPN) || 0;
    }
  });
  var siteStatEnd = cursorRow + sStatusList.length;
  sStatusList.forEach(function(st, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    putRow(cursorRow++, 0, [
      { v: st, s: statusBadgeStyle_(st) || EXCEL_STYLES.TD },
      {
        formula: siteMeta.rowCount > 0 ? ("COUNTIF('Site Bundling (Detail)'!V2:V" + siteEnd + ',A' + rExcel + ")") : null,
        v: siteStatusCnt[st],
        type: "n",
        s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
      },
      {
        formula: siteMeta.rowCount > 0 ? ("SUMIF('Site Bundling (Detail)'!V2:V" + siteEnd + ',A' + rExcel + ",'Site Bundling (Detail)'!U2:U" + siteEnd + ")") : null,
        v: siteStatusMrr[st],
        type: "n",
        s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR
      }
    ]);
  });
  cursorRow++;

  // Table 5: Interconnections by Data Center
  var dcStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "5. INTERKONEKSI LOCAL LOOP PER DATA CENTER", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Data Center", "Jumlah Koneksi"]));
  var dcLabels = (data.dash.charts.byDataCenter.labels && data.dash.charts.byDataCenter.labels.length)
    ? data.dash.charts.byDataCenter.labels
    : ((data.inventory.dataCenters || []).map(function(d) { return d.DC_CODE; }));
  if (!dcLabels.length) dcLabels = ["DC-ALPHA", "DC-BETA", "DC-GAMMA"];
  var dcMapCnt = {};
  data.connections.forEach(function(cn) {
    var lbl = clean_(cn.DC_CODE || cn.DATA_CENTER_ID) || "Unknown";
    dcMapCnt[lbl] = (dcMapCnt[lbl] || 0) + 1;
  });
  var dcEnd = cursorRow + dcLabels.length;
  dcLabels.forEach(function(dl, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    putRow(cursorRow++, 0, [
      { v: dl, s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      {
        formula: connMeta.rowCount > 0 ? ("COUNTIF('Interkoneksi Local Loop'!E2:E" + connEnd + ',A' + rExcel + ")") : null,
        v: dcMapCnt[dl] || 0,
        type: "n",
        s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
      }
    ]);
  });
  cursorRow++;

  // Table 6: VLAN Modes
  var vlanStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "6. DISTRIBUSI MODE VLAN INTERKONEKSI", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Mode VLAN", "Jumlah Koneksi"]));
  var vlanModes = ["Access", "Trunk", "Hybrid", "QinQ"];
  var vlanCnt = { Access: 0, Trunk: 0, Hybrid: 0, QinQ: 0 };
  data.connections.forEach(function(cn) {
    var m = clean_(cn.VLAN_MODE);
    if (vlanCnt[m] !== undefined) vlanCnt[m]++;
  });
  var vlanEnd = cursorRow + vlanModes.length;
  vlanModes.forEach(function(vm, i) {
    var rExcel = cursorRow + 1;
    var isAlt = i % 2 === 1;
    putRow(cursorRow++, 0, [
      { v: vm, s: statusBadgeStyle_(vm) || EXCEL_STYLES.TD },
      {
        formula: connMeta.rowCount > 0 ? ("COUNTIF('Interkoneksi Local Loop'!J2:J" + connEnd + ',A' + rExcel + ")") : null,
        v: vlanCnt[vm],
        type: "n",
        s: isAlt ? EXCEL_STYLES.INT_ALT : EXCEL_STYLES.INT
      }
    ]);
  });
  cursorRow++;

  // Table 7: Top 10 Klien Bundling (Nominal Aktif Rp Exc PPN)
  var topStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "7. TOP 10 KLIEN BUNDLING (NOMINAL AKTIF EXC PPN)", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Perusahaan Klien", "Site Aktif", "Total Nominal Aktif (Rp)"]));
  var topClients = data.reconClients.slice().sort(function(a, b) {
    return (parseCurrencyNumber_(b.SITE_ACTIVE_MRR) || 0) - (parseCurrencyNumber_(a.SITE_ACTIVE_MRR) || 0);
  }).slice(0, 10);
  if (!topClients.length) {
    topClients = [{ COMPANY_NAME: "Belum ada klien bundling", SITE_ACTIVE: 0, SITE_ACTIVE_MRR: 0 }];
  }
  var topEnd = cursorRow + topClients.length;
  var topCats = [];
  var topVals = [];
  topClients.forEach(function(tc, i) {
    var isAlt = i % 2 === 1;
    var label = clean_(tc.COMPANY_NAME || tc.CUSTOMER_NAME) || clean_(tc.CUSTOMER_ID);
    var mrrVal = parseCurrencyNumber_(tc.SITE_ACTIVE_MRR) || 0;
    topCats.push(label);
    topVals.push(mrrVal);
    putRow(cursorRow++, 0, [
      { v: label, s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      formatExcelIntCell_(tc.SITE_ACTIVE || 0, isAlt),
      { v: mrrVal, type: "n", s: isAlt ? EXCEL_STYLES.CURR_ALT : EXCEL_STYLES.CURR }
    ]);
  });
  cursorRow++;

  // Table 8: Monthly Trend
  var monthStart = cursorRow + 3;
  putRow(cursorRow++, 0, [{ v: "8. TREN PENAMBAHAN PELANGGAN PER BULAN", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }]);
  putRow(cursorRow++, 0, makeHeaderRow_(["Bulan (YYYY-MM)", "Pelanggan Baru"]));
  var mLabels = (data.dash.charts.byMonth.labels && data.dash.charts.byMonth.labels.length) ? data.dash.charts.byMonth.labels : [formatDateIsoLocal_(new Date()).slice(0, 7)];
  var mVals = (data.dash.charts.byMonth.values && data.dash.charts.byMonth.values.length) ? data.dash.charts.byMonth.values : [0];
  var monthEnd = cursorRow + mLabels.length;
  mLabels.forEach(function(ml, i) {
    var isAlt = i % 2 === 1;
    putRow(cursorRow++, 0, [
      { v: ml, s: isAlt ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD },
      formatExcelIntCell_(mVals[i] || 0, isAlt)
    ]);
  });

  var sheetRef = quoteSheetFormulaName_("Dashboard & Charts");
  var chartsSpec = [
    {
      title: "Kesehatan Data Pelanggan (Data Health)",
      type: "doughnut",
      fCategories: sheetRef + "!$A$" + healthStart + ":$A$" + healthEnd,
      categories: healthLabels,
      palette: ["067647", "F59E0B", "EF4444", "7C3AED"],
      numFmt: "#,##0",
      series: [{
        name: "Pelanggan",
        fName: sheetRef + "!$B$" + (healthStart - 1),
        fValues: sheetRef + "!$B$" + healthStart + ":$B$" + healthEnd,
        values: healthVals
      }],
      anchor: { fromCol: 5, fromRow: 3, toCol: 11, toRow: 18 }
    },
    {
      title: "Pelanggan per Brand Sheet (CIFO / SIMAYA / FORTIVA)",
      type: "col",
      varyColors: true,
      fCategories: sheetRef + "!$A$" + brandStart + ":$A$" + brandEnd,
      categories: brandKeys,
      palette: ["3157D5", "7C3AED", "067647", "64748B"],
      numFmt: "#,##0",
      series: [{
        name: "Jumlah Pelanggan",
        fName: sheetRef + "!$B$" + (brandStart - 1),
        fValues: sheetRef + "!$B$" + brandStart + ":$B$" + brandEnd,
        values: brandKeys.map(function(k) { return brandCounts[k]; })
      }],
      anchor: { fromCol: 11, fromRow: 3, toCol: 17, toRow: 18 }
    },
    {
      title: "Distribusi Pelanggan Berdasarkan Tipe Layanan",
      type: "bar",
      varyColors: true,
      fCategories: sheetRef + "!$A$" + typeStart + ":$A$" + typeEnd,
      categories: typeList,
      numFmt: "#,##0",
      series: [{
        name: "Jumlah Pelanggan",
        fName: sheetRef + "!$B$" + (typeStart - 1),
        fValues: sheetRef + "!$B$" + typeStart + ":$B$" + typeEnd,
        values: typeList.map(function(tl) { return typeCounts[tl] || 0; })
      }],
      anchor: { fromCol: 5, fromRow: 19, toCol: 11, toRow: 34 }
    },
    {
      title: "Status Site Bundling & Tagihan Exc PPN (Rp)",
      type: "col",
      varyColors: true,
      fCategories: sheetRef + "!$A$" + siteStatStart + ":$A$" + siteStatEnd,
      categories: sStatusList,
      palette: ["067647", "F59E0B", "EF4444"],
      numFmt: '"Rp" #,##0',
      series: [{
        name: "Total Harga Exc PPN (Rp)",
        fName: sheetRef + "!$C$" + (siteStatStart - 1),
        fValues: sheetRef + "!$C$" + siteStatStart + ":$C$" + siteStatEnd,
        values: sStatusList.map(function(st) { return siteStatusMrr[st] || 0; })
      }],
      anchor: { fromCol: 11, fromRow: 19, toCol: 17, toRow: 34 }
    },
    {
      title: "Top 10 Klien Bundling (Nominal Aktif Exc PPN Rp)",
      type: "bar",
      fCategories: sheetRef + "!$A$" + topStart + ":$A$" + topEnd,
      categories: topCats,
      numFmt: '"Rp" #,##0',
      series: [{
        name: "Total Aktif (Rp)",
        color: "067647",
        fName: sheetRef + "!$C$" + (topStart - 1),
        fValues: sheetRef + "!$C$" + topStart + ":$C$" + topEnd,
        values: topVals
      }],
      anchor: { fromCol: 5, fromRow: 35, toCol: 11, toRow: 52 }
    },
    {
      title: "Sebaran Interkoneksi per Data Center",
      type: "col",
      varyColors: true,
      fCategories: sheetRef + "!$A$" + dcStart + ":$A$" + dcEnd,
      categories: dcLabels,
      palette: ["1D4ED8", "0EA5E9", "7C3AED", "067647", "F59E0B"],
      numFmt: "#,##0",
      series: [{
        name: "Jumlah Koneksi",
        fName: sheetRef + "!$B$" + (dcStart - 1),
        fValues: sheetRef + "!$B$" + dcStart + ":$B$" + dcEnd,
        values: dcLabels.map(function(dl) { return dcMapCnt[dl] || 0; })
      }],
      anchor: { fromCol: 11, fromRow: 35, toCol: 17, toRow: 52 }
    },
    {
      title: "Distribusi Mode VLAN (Access, Trunk, Hybrid, QinQ)",
      type: "doughnut",
      fCategories: sheetRef + "!$A$" + vlanStart + ":$A$" + vlanEnd,
      categories: vlanModes,
      palette: ["3157D5", "0EA5E9", "F59E0B", "7C3AED"],
      numFmt: "#,##0",
      series: [{
        name: "Jumlah Koneksi",
        fName: sheetRef + "!$B$" + (vlanStart - 1),
        fValues: sheetRef + "!$B$" + vlanStart + ":$B$" + vlanEnd,
        values: vlanModes.map(function(vm) { return vlanCnt[vm] || 0; })
      }],
      anchor: { fromCol: 5, fromRow: 53, toCol: 11, toRow: 69 }
    },
    {
      title: "Tren Penambahan Pelanggan Baru per Bulan",
      type: "line",
      fCategories: sheetRef + "!$A$" + monthStart + ":$A$" + monthEnd,
      categories: mLabels,
      numFmt: "#,##0",
      series: [{
        name: "Pelanggan Baru",
        color: "3157D5",
        fValues: sheetRef + "!$B$" + monthStart + ":$B$" + monthEnd,
        values: mVals
      }],
      anchor: { fromCol: 11, fromRow: 53, toCol: 17, toRow: 69 }
    }
  ];

  var rowHeights = { 1: 28, 2: 20 };
  var fixedColWidths = { 0: 38, 1: 22, 2: 22, 3: 18, 4: 4 };
  for (var cw = 5; cw <= 17; cw++) fixedColWidths[cw] = 13;

  return {
    sheetModel: {
      name: "Dashboard & Charts",
      rows: rows,
      colCount: 17,
      colWidths: [38, 22, 22, 18, 4, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13],
      fixedColWidths: fixedColWidths,
      rowHeights: rowHeights,
      freezeHeader: false,
      merges: ["A1:Q1", "A2:Q2"]
    },
    chartsSpec: chartsSpec
  };
}

/**
 * Mengekspor seluruh dataset WizeHub dalam 1 file Excel (.xlsx) lengkap dengan
 * Dashboard KPI, rumus dinamis, format nominal Rp/IDR, dan 8 Chart native Excel.
 */
function apiExportCompleteExcel(sessionToken) {
  var auth = requireAuth_(sessionToken, "report:export");
  var canViewInternalNotes = !!auth.permissions["internal_note:view"];

  var dash = apiGetDashboardData(sessionToken);
  var allCustomerRaw = readObjects_(DB.CUSTOMERS).filter(function(c) {
    return canUserAccessCustomer_(auth, c);
  });
  var activeCustomers = [];
  var archivedCustomers = [];
  var custNameById = {};

  allCustomerRaw.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    custNameById[cid] = clean_(c.CUSTOMER_NAME);
    if (isTrue_(c.IS_DELETED)) archivedCustomers.push(c);
    else activeCustomers.push(c);
  });

  var connsByCust = buildCustomerConnSummaryMap_();
  var siteStatsByCust = buildSiteStatsMap_();
  var recon = apiGetReconciliationOverview(sessionToken, { clientMode: "bundling" });
  var connections = apiGetInterconnections(sessionToken, {});
  var inventory = apiGetInventoryOverview(sessionToken);
  var issues = apiGetDataIssues(sessionToken, { status: "ALL" });

  var interactions = readObjects_(DB.INTERACTIONS).filter(function(it) {
    if (isTrue_(it.IS_DELETED)) return false;
    var cid = clean_(it.CUSTOMER_ID);
    return auth.role !== ROLES.STAFF || auth.scope !== "assigned" || !!custNameById[cid];
  }).map(function(it) {
    var copy = toClientObject_(it);
    copy.CUSTOMER_NAME = custNameById[clean_(it.CUSTOMER_ID)] || "";
    return copy;
  });

  var archivedObjects = archivedCustomers.map(function(c) {
    return toClientObject_(c);
  });

  var custSheet = buildMasterCustomersSheet_(activeCustomers, connsByCust, siteStatsByCust, canViewInternalNotes);
  var reconSheet = buildReconciliationSheet_(recon.clients || []);
  var siteSheet = buildSitesDetailSheet_(recon.sites || []);

  var connHeaders = [
    "INTERCONNECTION_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME",
    "DC_CODE", "DATA_CENTER_ID", "RACK_NAME", "SWITCH_HOSTNAME", "PORT_NAME",
    "VLAN_MODE", "VLAN_ID", "NATIVE_VLAN", "ALLOWED_VLANS",
    "KETERANGAN_DATA_CENTER", "CONNECTION_STATUS", "INTERCONNECTION_NOTES", "CREATED_AT"
  ];
  var connSheet = buildGenericDataSheet_(
    "Interkoneksi Local Loop",
    connHeaders,
    connections,
    { VLAN_MODE: true, CONNECTION_STATUS: true },
    { CREATED_AT: true },
    true
  );

  var invSheet = buildDcInventorySheet_(inventory);

  var issueHeaders = [
    "ISSUE_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "CUSTOMER_TYPE", "DC_CODE",
    "INTERCONNECTION_ID", "ISSUE_TYPE", "FIELD_NAME", "ISSUE_DESCRIPTION",
    "SEVERITY", "ISSUE_STATUS", "ASSIGNED_TO", "DETECTED_AT", "RESOLVED_AT"
  ];
  var issueSheet = buildGenericDataSheet_(
    "Data Quality Issues",
    issueHeaders,
    issues,
    { SEVERITY: true, ISSUE_STATUS: true },
    { DETECTED_AT: true, RESOLVED_AT: true },
    true
  );

  var intHeaders = [
    "INTERACTION_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "INTERACTION_TYPE",
    "CHANNEL", "SUMMARY", "FOLLOW_UP_DATE", "FOLLOW_UP_STATUS",
    "PIC", "INTERNAL_NOTE", "CREATED_AT", "CREATED_BY"
  ];
  var intSheet = buildGenericDataSheet_(
    "Interaksi Pelanggan",
    intHeaders,
    interactions,
    { FOLLOW_UP_STATUS: true },
    { FOLLOW_UP_DATE: true, CREATED_AT: true },
    canViewInternalNotes
  );

  var archHeaders = [
    "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME", "CUSTOMER_TYPE",
    "SOURCE_SHEET", "PHONE", "EMAIL", "CITY", "CUSTOMER_STATUS",
    "COMPLETENESS_STATUS", "DELETED_AT", "DELETED_BY"
  ];
  var archSheet = buildGenericDataSheet_(
    "Pelanggan Arsip",
    archHeaders,
    archivedObjects,
    { CUSTOMER_STATUS: true, COMPLETENESS_STATUS: true },
    { DELETED_AT: true },
    true
  );

  var dashResult = buildDashboardAndCharts_({
    dash: dash,
    actor: auth.actor,
    role: auth.role,
    customers: activeCustomers,
    reconClients: recon.clients || [],
    sites: recon.sites || [],
    connections: connections,
    inventory: inventory,
    custSheet: custSheet,
    reconSheet: reconSheet,
    siteSheet: siteSheet,
    connSheet: connSheet,
    issueSheet: issueSheet
  });

  var sheetsSpec = [
    dashResult.sheetModel,
    custSheet.sheetModel,
    reconSheet.sheetModel,
    siteSheet.sheetModel,
    connSheet.sheetModel,
    invSheet.sheetModel,
    issueSheet.sheetModel,
    intSheet.sheetModel,
    archSheet.sheetModel
  ];

  var auditCount = 0;
  if (auth.permissions["audit:view"]) {
    var logs = readObjects_(DB.LOGS).slice().sort(function(a, b) {
      return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
    }).slice(0, 2000).map(toClientObject_);
    auditCount = logs.length;
    var auditSheet = buildGenericDataSheet_(
      "Audit Logs",
      ["LOG_ID", "ACTOR", "ACTION", "ENTITY_TYPE", "ENTITY_ID", "DESCRIPTION", "CREATED_AT"],
      logs,
      {},
      { CREATED_AT: true },
      true
    );
    sheetsSpec.push(auditSheet.sheetModel);
  }

  var base64Content = buildXlsxBase64_(sheetsSpec, dashResult.chartsSpec);
  var today = formatDateIsoLocal_(new Date()) || "export";
  var filename = "WizeHub-Complete-Export-" + today + ".xlsx";

  logAction_(
    auth.actor,
    "EXPORT",
    "REPORT",
    "EXCEL_COMPLETE",
    "Mengekspor workbook Excel lengkap (" + sheetsSpec.length + " sheet, " + dashResult.chartsSpec.length + " chart, " + activeCustomers.length + " pelanggan, " + (recon.sites || []).length + " site)."
  );

  return {
    success: true,
    filename: filename,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    base64Content: base64Content,
    sheetCount: sheetsSpec.length,
    chartCount: dashResult.chartsSpec.length,
    counts: {
      customers: activeCustomers.length,
      reconciliationClients: (recon.clients || []).length,
      sites: (recon.sites || []).length,
      connections: connections.length,
      inventoryItems: invSheet.meta.rowCount,
      issues: issues.length,
      interactions: interactions.length,
      archived: archivedObjects.length,
      auditLogs: auditCount
    }
  };
}

var CUSTOMER_IMPORT_TEMPLATE_COLUMNS_ = [
  { key: "CUSTOMER_NAME", group: "WAJIB", badge: "WAJIB", label: "Nama Pelanggan", format: "Teks bebas (nama akun/layanan utama)", example: "PT Contoh Nusantara", desc: "Wajib diisi. Baris tanpa Nama Pelanggan akan ditolak (INVALID)." },
  { key: "CUSTOMER_TYPE", group: "WAJIB", badge: "WAJIB", label: "Tipe Pelanggan", format: "Local Loop / Corporate / Enterprise / Dedicated / Retail / Other", example: "Corporate", desc: "Wajib diisi sesuai daftar tipe pada sheet Referensi Nilai Valid." },
  { key: "CUSTOMER_STATUS", group: "WAJIB", badge: "WAJIB", label: "Status Layanan", format: "Active / Prospect / Draft / Suspended / Inactive", example: "Active", desc: "Wajib diisi (jika dikosongkan sistem mengisi default Active). Gunakan Draft jika data masih sementara." },
  { key: "PHONE", group: "WAJIB", badge: "WAJIB (Min. 1 Kontak)", label: "No. Telepon Utama", format: "Angka 7–15 digit (misal 081234567890)", example: "081200000001", desc: "Minimal salah satu dari PHONE atau EMAIL wajib diisi agar status kelengkapan menjadi Complete." },
  { key: "EMAIL", group: "WAJIB", badge: "WAJIB (Min. 1 Kontak)", label: "Email Pelanggan", format: "Format email valid (nama@domain.tld)", example: "ops@contoh-nusantara.example", desc: "Minimal salah satu dari PHONE atau EMAIL wajib diisi. Email tidak valid akan ditandai INVALID." },
  { key: "COMPANY_NAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama Perusahaan", format: "Nama badan usaha resmi", example: "PT Contoh Nusantara Tbk", desc: "Bisa menyusul diisi, namun sangat disarankan diisi untuk membantu deteksi duplikat otomatis." },
  { key: "CUSTOMER_CATEGORY", group: "OPSIONAL", badge: "OPSIONAL", label: "Kategori / Segmen", format: "ISP / Operator, Enterprise, Government, Education, SMB", example: "Enterprise", desc: "Opsional untuk klasifikasi laporan segmen pelanggan." },
  { key: "CONTACT_PERSON", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama PIC Utama", format: "Nama kontak PIC pelanggan", example: "Budi Santoso", desc: "Opsional (sangat disarankan untuk pelanggan tipe Local Loop)." },
  { key: "ALTERNATIVE_PHONE", group: "OPSIONAL", badge: "OPSIONAL", label: "Telepon Alternatif", format: "Angka 7–15 digit", example: "0215550101", desc: "Opsional untuk kontak darurat / NOC / WhatsApp cadangan." },
  { key: "ADDRESS", group: "OPSIONAL", badge: "OPSIONAL", label: "Alamat Pemasangan", format: "Alamat lengkap lokasi pelanggan", example: "Jl. Contoh Merdeka No. 10", desc: "Opsional, bisa dilengkapi kemudian pada halaman Profil Pelanggan." },
  { key: "CITY", group: "OPSIONAL", badge: "OPSIONAL", label: "Kota", format: "Nama kota/kabupaten", example: "Jakarta", desc: "Opsional untuk filter wilayah/cabang." },
  { key: "PROVINCE", group: "OPSIONAL", badge: "OPSIONAL", label: "Provinsi", format: "Nama provinsi", example: "DKI Jakarta", desc: "Opsional untuk pemetaan regional." },
  { key: "CUSTOMER_SOURCE", group: "OPSIONAL", badge: "OPSIONAL", label: "Sumber Pelanggan", format: "Direct Sales / Referral / Website / Partner", example: "Direct Sales", desc: "Opsional; jika kosong sistem menandai sumber sebagai Import Batch." },
  { key: "ASSIGNED_STAFF", group: "OPSIONAL", badge: "OPSIONAL", label: "Sales / Staff PIC", format: "Email atau nama Sales/Staff internal", example: "sales@perusahaan.example", desc: "Opsional untuk pembagian scope akses Staff." },
  { key: "SERVICE_TYPE", group: "OPSIONAL", badge: "OPSIONAL", label: "Detail Layanan", format: "Deskripsi paket / layanan", example: "Dedicated Internet 100 Mbps", desc: "Opsional; bisa ditambahkan menyusul setelah aktivasi." },
  { key: "BANDWIDTH", group: "OPSIONAL", badge: "OPSIONAL", label: "Bandwidth", format: "Angka + satuan (misal 100 Mbps, 1 Gbps)", example: "100 Mbps", desc: "Opsional untuk ringkasan kapasitas layanan." },
  { key: "BRAND", group: "OPSIONAL", badge: "OPSIONAL", label: "Brand", format: "CIFO / SIMAYA / FORTIVA", example: "CIFO", desc: "Opsional untuk pengelompokan unit brand." },
  { key: "BRANCH", group: "OPSIONAL", badge: "OPSIONAL", label: "Cabang", format: "Nama cabang operasional", example: "Jakarta", desc: "Opsional untuk laporan per cabang." },
  { key: "SITE_NAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama Site", format: "Nama lokasi/titik instalasi", example: "Kantor Pusat", desc: "Opsional khusus pelanggan multi-site / Local Loop." },
  { key: "IP_ADDRESS", group: "OPSIONAL", badge: "OPSIONAL", label: "IP Address", format: "IPv4 / subnet pelanggan", example: "198.51.100.10/29", desc: "Opsional, dapat menyusul setelah provisioning teknis." },
  { key: "NOTES", group: "OPSIONAL", badge: "OPSIONAL", label: "Catatan Tambahan", format: "Teks bebas", example: "Jadwal instalasi menyusul", desc: "Opsional untuk catatan tim Sales/NOC." }
];

var LOCALLOOP_IMPORT_TEMPLATE_COLUMNS_ = [
  { key: "CUSTOMER_NAME", group: "WAJIB", badge: "WAJIB", label: "Nama Pelanggan / Perusahaan", format: "Nama perusahaan atau pelanggan (cocok otomatis dengan DB)", example: "PT Contoh Metro Loop", desc: "Wajib diisi. Jika sudah ada di Master Pelanggan, sistem otomatis menautkan ke pelanggan tersebut." },
  { key: "DATA_CENTER", group: "WAJIB", badge: "WAJIB", label: "Kode Data Center / POP", format: "Kode DC (misal DC-ALPHA, lihat sheet Referensi DC & Switch)", example: "DC-ALPHA", desc: "Wajib diisi. Jika kode DC belum terdaftar, sistem otomatis membuatkan entri DC baru." },
  { key: "SWITCH_HOSTNAME", group: "WAJIB", badge: "WAJIB", label: "Hostname Switch", format: "Hostname switch tujuan (lihat sheet Referensi DC & Switch)", example: "SW-CORE-DEMO-01", desc: "Wajib diisi agar port dan VLAN terpetakan ke perangkat fisik yang tepat." },
  { key: "PORT_NAME", group: "WAJIB", badge: "WAJIB", label: "Nama Port Switch", format: "Nama port (misal Ethernet1/12, Te0/12, et-0/0/5, Po1)", example: "Ethernet1/12", desc: "Wajib diisi. Jika port belum ada di switch tersebut, sistem otomatis membuatkan port." },
  { key: "VLAN_MODE", group: "WAJIB", badge: "WAJIB", label: "Mode VLAN", format: "Access / Trunk / Hybrid / QinQ", example: "Trunk", desc: "Wajib diisi sesuai mode port switch (Access, Trunk, Hybrid, atau QinQ)." },
  { key: "VLAN_ID", group: "WAJIB", badge: "WAJIB", label: "VLAN ID / S-VLAN", format: "Angka 2–4094 (untuk Trunk boleh multi pisah koma, misal 3010,3011)", example: "3010", desc: "Wajib diisi (atau isi ALLOWED_VLANS untuk mode Trunk/Hybrid). Untuk QinQ isi S-VLAN utama." },
  { key: "SITE_NAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama Site / Cabang", format: "Nama lokasi ujung layanan", example: "POP Jakarta Selatan", desc: "Opsional; membantu membedakan layanan jika satu pelanggan memiliki banyak site Local Loop." },
  { key: "SERVICE_NAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama Layanan", format: "Local Loop / Metro-E / Cross Connect / P2P", example: "Metro-E Local Loop 1 Gbps", desc: "Opsional untuk dokumentasi jenis sirkuit & kapasitas." },
  { key: "RACK_NAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Nama Rack", format: "Nama rack lokasi switch (jika switch baru)", example: "RACK-A01", desc: "Opsional; jika kosong sistem memakai rack yang sudah tertaut dengan switch." },
  { key: "ALLOWED_VLANS", group: "OPSIONAL", badge: "OPSIONAL", label: "Allowed VLANs (Trunk/Hybrid)", format: "Daftar VLAN pisah koma/rentang (misal 3010,3011,3012)", example: "3010,3011", desc: "Opsional khusus mode Trunk / Hybrid bila membawa lebih dari satu VLAN." },
  { key: "PAIR_DATA_CENTER", group: "OPSIONAL", badge: "OPSIONAL", label: "Data Center Pasangan (Ujung B)", format: "Kode DC ujung pasangan (jika P2P antar DC)", example: "DC-BETA", desc: "Opsional untuk sirkuit Local Loop antar 2 Data Center (Endpoint B otomatis dibuat)." },
  { key: "PAIR_SWITCH", group: "OPSIONAL", badge: "OPSIONAL", label: "Switch Pasangan (Ujung B)", format: "Hostname switch di DC pasangan", example: "SW-CORE-DEMO-02", desc: "Opsional; diisi jika PAIR_DATA_CENTER digunakan." },
  { key: "PAIR_PORT", group: "OPSIONAL", badge: "OPSIONAL", label: "Port Pasangan (Ujung B)", format: "Nama port di switch pasangan", example: "Ethernet1/18", desc: "Opsional; diisi jika PAIR_SWITCH digunakan." },
  { key: "BANDWIDTH", group: "OPSIONAL", badge: "OPSIONAL", label: "Bandwidth", format: "Angka + satuan (misal 500 Mbps, 1 Gbps, 10 Gbps)", example: "1 Gbps", desc: "Opsional untuk kapasitas link (otomatis disematkan ke info layanan)." },
  { key: "BRAND", group: "OPSIONAL", badge: "OPSIONAL", label: "Brand", format: "CIFO / SIMAYA / FORTIVA", example: "CIFO", desc: "Opsional untuk klasifikasi brand layanan." },
  { key: "IP_ADDRESS", group: "OPSIONAL", badge: "OPSIONAL", label: "IP Address / P2P", format: "IPv4 / subnet (misal 198.51.100.4/30)", example: "198.51.100.4/30", desc: "Opsional; bisa menyusul dilengkapi setelah provisioning." },
  { key: "SERVICE_STATUS", group: "OPSIONAL", badge: "OPSIONAL", label: "Status Sirkuit", format: "Active / Terminate / Suspended (default Active)", example: "Active", desc: "Opsional; default Active. Isi Terminate jika sirkuit historis sudah putus." },
  { key: "NOTES", group: "OPSIONAL", badge: "OPSIONAL", label: "Catatan Teknis / Keterangan", format: "Teks bebas (nomor ODF, core, keterangan)", example: "ODF-01 Port 3-4", desc: "Opsional untuk catatan patching / crossconnect tim NOC." }
];

var DATACENTER_IMPORT_TEMPLATE_COLUMNS_ = [
  { key: "DC_CODE", group: "WAJIB", badge: "WAJIB", label: "Kode Data Center", format: "Kode unik huruf kapital tanpa spasi (misal DC-ALPHA)", example: "DC-DEMO-BARU", desc: "Wajib diisi. Jika kode sudah ada di database, data DC akan dipakai/diperbarui tanpa duplikat." },
  { key: "DC_NAME", group: "WAJIB", badge: "WAJIB", label: "Nama Data Center / POP", format: "Nama lengkap gedung / fasilitas Data Center", example: "Demo Facility Jakarta Pusat", desc: "Wajib diisi sebagai nama resmi fasilitas Data Center atau POP." },
  { key: "RACK_NAME", group: "WAJIB", badge: "WAJIB", label: "Nama Rack", format: "Nama/kode rack unik dalam DC (misal RACK-01, RACK-MMR-A)", example: "RACK-01", desc: "Wajib diisi. Setiap baris mewakili 1 Rack (dan opsional 1 Switch di dalam rack tersebut)." },
  { key: "DC_LOCATION", group: "OPSIONAL", badge: "OPSIONAL", label: "Lokasi / Kota DC", format: "Alamat singkat atau kota fasilitas DC", example: "Jakarta Selatan", desc: "Opsional; bisa dilengkapi menyusul pada menu Data Center Inventory." },
  { key: "RACK_LOCATION", group: "OPSIONAL", badge: "OPSIONAL", label: "Lokasi Detail Rack", format: "Lantai / ruang / suite rack (misal Lt. 2 Suite B)", example: "Lt. 2 Ruang Colocation A", desc: "Opsional untuk memudahkan tim lapangan menemukan posisi fisik rack." },
  { key: "RACK_TYPE", group: "OPSIONAL", badge: "OPSIONAL", label: "Tipe Rack", format: "Closed Rack 42U / Closed Rack 45U / Open Rack / Wallmount", example: "Closed Rack 42U", desc: "Opsional; spesifikasi fisik kabinet rack." },
  { key: "RACK_SIZE", group: "OPSIONAL", badge: "OPSIONAL", label: "Ukuran / Tinggi Rack", format: "Misal 42 U / 600x1000mm", example: "42 U / 600x1000mm", desc: "Opsional; dimensi fisik rack." },
  { key: "POWER_CAPACITY", group: "OPSIONAL", badge: "OPSIONAL", label: "Kapasitas Daya", format: "Misal 10 A, 16 A, 2x16 A, 3 kVA", example: "16 A", desc: "Opsional; kapasitas listrik yang dialokasikan pada rack." },
  { key: "WEIGHT_RACK", group: "OPSIONAL", badge: "OPSIONAL", label: "Berat Kosong Rack", format: "Misal 120 Kg", example: "120 Kg", desc: "Opsional; bobot kabinet." },
  { key: "WEIGHT_MAX", group: "OPSIONAL", badge: "OPSIONAL", label: "Beban Maksimum", format: "Misal 800 Kg", example: "800 Kg", desc: "Opsional; batas beban maksimum rack." },
  { key: "TYPE_MMR", group: "OPSIONAL", badge: "OPSIONAL", label: "Tipe MMR / NER", format: "MMR / NER / No", example: "MMR", desc: "Opsional; apakah rack termasuk Meet-Me Room (MMR), NER, atau reguler (No)." },
  { key: "TENANT", group: "OPSIONAL", badge: "OPSIONAL", label: "Tenant / Pemilik Sewa", format: "Nama pengelola / penyewa rack", example: "Internal Backbone", desc: "Opsional; nama pihak penyewa/pengelola rack." },
  { key: "SWITCH_HOSTNAME", group: "OPSIONAL", badge: "OPSIONAL", label: "Hostname Switch", format: "Kosongkan jika hanya ingin input DC & Rack saja", example: "SW-ARISTA-DEMO-01", desc: "Opsional. Isi jika ingin sekaligus mendaftarkan perangkat Switch di dalam rack ini." },
  { key: "SWITCH_VENDOR", group: "OPSIONAL", badge: "OPSIONAL", label: "Vendor Switch", format: "Arista / Ruijie / Juniper / Cisco / Huawei / MikroTik", example: "Arista", desc: "Opsional; diisi jika SWITCH_HOSTNAME diisi." },
  { key: "SWITCH_MODEL", group: "OPSIONAL", badge: "OPSIONAL", label: "Model Switch", format: "Seri/tipe perangkat (misal DCS-7050S-52-R, RG-S6220-48XS6QXS)", example: "DCS-7050S-52-R", desc: "Opsional; membantu deteksi otomatis layout port fisik." },
  { key: "MANAGEMENT_IP", group: "OPSIONAL", badge: "OPSIONAL", label: "IP Management Switch", format: "IPv4 management (hanya terlihat oleh Admin/Super Admin)", example: "198.51.100.250", desc: "Opsional; bisa diisi menyusul setelah perangkat terpasang." },
  { key: "INITIAL_PORT_COUNT", group: "OPSIONAL", badge: "OPSIONAL", label: "Jumlah Port Awal", format: "Angka 0–128 (misal 24, 48, 52) — otomatis generate port", example: "24", desc: "Opsional; jika > 0 pada switch baru, sistem otomatis membuatkan daftar port awal." },
  { key: "PORT_PREFIX", group: "OPSIONAL", badge: "OPSIONAL", label: "Prefix Nama Port", format: "Misal Ethernet1/, Te0/, et-0/0/, Gi0/", example: "Ethernet1/", desc: "Opsional; default otomatis mengikuti vendor switch." },
  { key: "PORT_TYPE", group: "OPSIONAL", badge: "OPSIONAL", label: "Kecepatan / Tipe Port", format: "1G SFP / 10G SFP+ / 25G SFP28 / 40G QSFP+ / 100G QSFP28", example: "10G SFP+", desc: "Opsional; tipe transceiver default saat generate port awal." },
  { key: "UPLINK_PORT_COUNT", group: "OPSIONAL", badge: "OPSIONAL", label: "Jumlah Port Uplink", format: "Angka 0–16 (port terakhir ditandai sebagai Uplink)", example: "2", desc: "Opsional; jumlah port terakhir dari INITIAL_PORT_COUNT yang ditandai role Uplink." },
  { key: "STATUS", group: "OPSIONAL", badge: "OPSIONAL", label: "Status Operasional", format: "Active / Maintenance / Inactive (default Active)", example: "Active", desc: "Opsional; default Active." },
  { key: "NOTES", group: "OPSIONAL", badge: "OPSIONAL", label: "Catatan Tambahan", format: "Teks bebas", example: "Rack utama ekspansi Q4", desc: "Opsional untuk catatan tim infrastruktur/NOC." }
];

function buildGenericImportGuideSheet_(opts) {
  var cols = opts.columns || [];
  var rows = [];
  var merges = ["A1:F1", "A2:F2", "A4:F4"];
  var rowHeights = { 1: 30, 2: 24, 4: 22 };

  rows.push([
    { v: opts.title, s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE },
    { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }, { v: "", s: EXCEL_STYLES.TITLE }
  ]);
  rows.push([
    { v: opts.subtitle, s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE },
    { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }, { v: "", s: EXCEL_STYLES.SUBTITLE }
  ]);
  rows.push([]);
  rows.push([
    { v: "A. HAL PENTING — KOLOM WAJIB HARUS DIISI (HEADER WARNA MERAH)", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }
  ]);
  rows.push([
    { v: "NAMA KOLOM", s: EXCEL_STYLES.TH_REQUIRED },
    { v: "STATUS", s: EXCEL_STYLES.TH_REQUIRED },
    { v: "LABEL", s: EXCEL_STYLES.TH_REQUIRED },
    { v: "FORMAT / NILAI VALID", s: EXCEL_STYLES.TH_REQUIRED },
    { v: "CONTOH PENGISIAN", s: EXCEL_STYLES.TH_REQUIRED },
    { v: "KETERANGAN & ATURAN VALIDASI", s: EXCEL_STYLES.TH_REQUIRED }
  ]);

  var requiredCols = cols.filter(function(c) { return c.group === "WAJIB"; });
  requiredCols.forEach(function(col, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: col.key, s: EXCEL_STYLES.TOTAL_LABEL },
      { v: col.badge, s: EXCEL_STYLES.BADGE_RED },
      { v: col.label, s: td },
      { v: col.format, s: td },
      { v: col.example, s: td },
      { v: col.desc, s: td }
    ]);
  });

  rows.push([]);
  var optSectionRow = rows.length + 1;
  merges.push("A" + optSectionRow + ":F" + optSectionRow);
  rowHeights[optSectionRow] = 22;
  rows.push([
    { v: "B. KOLOM OPSIONAL — BISA MENYUSUL DIISI KEMUDIAN (HEADER WARNA ABU GELAP)", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }
  ]);
  rows.push([
    { v: "NAMA KOLOM", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "STATUS", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "LABEL", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "FORMAT / NILAI VALID", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "CONTOH PENGISIAN", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "KETERANGAN", s: EXCEL_STYLES.TH_OPTIONAL }
  ]);

  var optionalCols = cols.filter(function(c) { return c.group !== "WAJIB"; });
  optionalCols.forEach(function(col, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: col.key, s: EXCEL_STYLES.TOTAL_LABEL },
      { v: col.badge, s: EXCEL_STYLES.BADGE_BLUE },
      { v: col.label, s: td },
      { v: col.format, s: td },
      { v: col.example, s: td },
      { v: col.desc, s: td }
    ]);
  });

  rows.push([]);
  var tipsSectionRow = rows.length + 1;
  merges.push("A" + tipsSectionRow + ":F" + tipsSectionRow);
  rowHeights[tipsSectionRow] = 22;
  rows.push([
    { v: "C. ATURAN PENTING SAAT UPLOAD BATCH", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION },
    { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }, { v: "", s: EXCEL_STYLES.SECTION }
  ]);

  (opts.tips || []).forEach(function(t, idx) {
    var rNum = rows.length + 1;
    merges.push("B" + rNum + ":F" + rNum);
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: t[0], s: EXCEL_STYLES.BADGE_AMBER },
      { v: t[1], s: td }, { v: "", s: td }, { v: "", s: td }, { v: "", s: td }, { v: "", s: td }
    ]);
  });

  return {
    name: "Panduan Pengisian",
    rows: rows,
    colCount: 6,
    colWidths: [26, 22, 24, 36, 28, 50],
    fixedColWidths: [true, true, true, true, true, true],
    merges: merges,
    rowHeights: rowHeights,
    freezeRows: 0
  };
}

function buildGenericImportFormSheet_(sheetName, cols, sampleRows, colWidths) {
  var headersRow = cols.map(function(c) {
    return { v: c.key, s: c.group === "WAJIB" ? EXCEL_STYLES.TH_REQUIRED : EXCEL_STYLES.TH_OPTIONAL };
  });
  var legendRow = cols.map(function(c) {
    return { v: c.badge, s: c.group === "WAJIB" ? EXCEL_STYLES.BADGE_RED : EXCEL_STYLES.BADGE_BLUE };
  });
  var formattedSamples = sampleRows.map(function(arr, idx) {
    var st = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    return arr.map(function(v) { return { v: v, s: st }; });
  });
  var blankRows = [];
  for (var i = 0; i < 20; i++) {
    var st = i % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    blankRows.push(cols.map(function() { return { v: "", s: st }; }));
  }
  return {
    name: sheetName,
    rows: [headersRow, legendRow].concat(formattedSamples, blankRows),
    colCount: cols.length,
    colWidths: colWidths,
    fixedColWidths: cols.map(function() { return true; }),
    rowHeights: { 1: 24, 2: 20 },
    freezeRows: 2,
    autoFilterRef: "A1:" + colLetter_(cols.length) + String(2 + sampleRows.length)
  };
}

function buildImportTemplateGuideSheet_() {
  return buildGenericImportGuideSheet_({
    title: "PANDUAN PENGISIAN FORM IMPORT BATCH PELANGGAN — WIZEHUB CIS",
    subtitle: "Isi data pelanggan pada sheet 'Form Import Pelanggan', lalu unggah langsung file .xlsx ini di menu Reports -> Import & Export Center.",
    columns: CUSTOMER_IMPORT_TEMPLATE_COLUMNS_,
    tips: [
      ["1. Jangan ubah nama kolom Baris 1", "Pastikan nama kolom pada Baris 1 sheet 'Form Import Pelanggan' tetap utuh agar sistem memetakan data secara otomatis."],
      ["2. Baris Legend & [CONTOH]", "Baris 2 (penanda WAJIB/OPSIONAL) dan baris yang diawali '[CONTOH]' otomatis dilewati saat upload, namun tetap disarankan menghapus contoh sebelum mengisi."],
      ["3. Format File Upload", "Anda dapat langsung mengunggah file .xlsx ini tanpa perlu mengubah ke CSV terlebih dahulu. Format .csv juga tetap didukung."],
      ["4. Pelanggan Tipe Local Loop", "Untuk impor pelanggan Local Loop sekaligus detail DC/Switch/Port/VLAN, gunakan Form Import Local Loop pada menu Import & Export Center."],
      ["5. Deteksi Duplikat & Validasi", "Sebelum disimpan ke database, tahap 'Validasi & Preview' menampilkan baris READY, WARNING/DUPLICATE, dan INVALID sehingga data aman dari duplikasi."]
    ]
  });
}

function buildImportTemplateFormSheet_() {
  return buildGenericImportFormSheet_(
    "Form Import Pelanggan",
    CUSTOMER_IMPORT_TEMPLATE_COLUMNS_,
    [
      [
        "[CONTOH] PT Contoh Nusantara", "Corporate", "Active", "081200000001", "ops@contoh-nusantara.example",
        "PT Contoh Nusantara Tbk", "Enterprise", "Budi Santoso", "0215550101", "Jl. Contoh Merdeka No. 10",
        "Jakarta", "DKI Jakarta", "Direct Sales", "", "Dedicated Internet 100 Mbps", "100 Mbps",
        "CIFO", "Jakarta", "Kantor Pusat", "198.51.100.10/29", "Hapus atau timpa baris contoh ini"
      ],
      [
        "[CONTOH] PT Contoh Metro Loop", "Local Loop", "Active", "081200000002", "noc@contoh-loop.example",
        "PT Contoh Metro Loop", "ISP / Operator", "Siti Rahma", "", "Jl. Contoh Industri No. 25",
        "Bandung", "Jawa Barat", "Partner", "", "Local Loop Metro E 1 Gbps", "1 Gbps",
        "SIMAYA", "Bandung", "Site Cabang Bandung", "", "Detail DC/Switch/Port/VLAN dilengkapi setelah import"
      ]
    ],
    [28, 16, 16, 18, 28, 26, 18, 20, 18, 30, 15, 16, 16, 22, 26, 14, 12, 14, 22, 18, 30]
  );
}

function buildImportTemplateReferencesSheet_() {
  var rows = [];
  rows.push([
    { v: "KATEGORI REFERENSI", s: EXCEL_STYLES.TH },
    { v: "NILAI VALID (GUNAKAN PERSIS)", s: EXCEL_STYLES.TH },
    { v: "KETERANGAN", s: EXCEL_STYLES.TH }
  ]);

  var refs = readObjects_(DB.REFERENCES).filter(function(r) { return isTrue_(r.ACTIVE); });
  var targetCats = ["CUSTOMER_TYPE", "CUSTOMER_STATUS", "CUSTOMER_CATEGORY", "CUSTOMER_SOURCE"];
  refs
    .filter(function(r) { return targetCats.indexOf(clean_(r.CATEGORY)) !== -1; })
    .sort(function(a, b) {
      if (clean_(a.CATEGORY) !== clean_(b.CATEGORY)) return clean_(a.CATEGORY).localeCompare(clean_(b.CATEGORY));
      return (Number(a.SORT_ORDER) || 0) - (Number(b.SORT_ORDER) || 0);
    })
    .forEach(function(r, idx) {
      var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
      rows.push([
        { v: clean_(r.CATEGORY), s: EXCEL_STYLES.BADGE_BLUE },
        { v: clean_(r.CODE || r.LABEL), s: td },
        { v: clean_(r.LABEL), s: td }
      ]);
    });

  rows.push([]);
  rows.push([
    { v: "ATURAN VALIDASI AKTIF", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "TARGET FIELD", s: EXCEL_STYLES.TH_OPTIONAL },
    { v: "PESAN / KEBIJAKAN", s: EXCEL_STYLES.TH_OPTIONAL }
  ]);
  getActiveValidationRules_().forEach(function(rule, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: clean_(rule.CUSTOMER_TYPE) + (isTrue_(rule.REQUIRED) ? " (Wajib)" : " (Opsional)"), s: isTrue_(rule.REQUIRED) ? EXCEL_STYLES.BADGE_RED : EXCEL_STYLES.BADGE_GREEN },
      { v: clean_(rule.FIELD_NAME), s: td },
      { v: clean_(rule.ERROR_MESSAGE), s: td }
    ]);
  });

  return {
    name: "Referensi Nilai Valid",
    rows: rows,
    colCount: 3,
    colWidths: [28, 28, 52],
    fixedColWidths: [true, true, true],
    freezeRows: 1
  };
}

function buildLocalLoopTemplateGuideSheet_() {
  return buildGenericImportGuideSheet_({
    title: "PANDUAN PENGISIAN FORM IMPORT LOCAL LOOP & INTERKONEKSI — WIZEHUB CIS",
    subtitle: "Isi data layanan Local Loop / Metro-E pada sheet 'Form Import Local Loop', lalu unggah langsung di menu Reports -> Import & Export Center.",
    columns: LOCALLOOP_IMPORT_TEMPLATE_COLUMNS_,
    tips: [
      ["1. Pilih Jenis Form Local Loop", "Saat mengunggah file .xlsx ini di Import & Export Center, pastikan kartu 'Local Loop & Interkoneksi' sedang dipilih."],
      ["2. Penautan Otomatis ke DB", "Jika CUSTOMER_NAME sudah ada di Master Pelanggan, interkoneksi akan otomatis tertaut tanpa menggandakan pelanggan."],
      ["3. Mode VLAN & Multi-VLAN", "Gunakan Access (1 VLAN), Trunk / Hybrid (isi daftar VLAN dipisah koma pada VLAN_ID atau ALLOWED_VLANS), atau QinQ (isi S-VLAN pada VLAN_ID)."],
      ["4. Sirkuit P2P Antar Data Center", "Isi PAIR_DATA_CENTER, PAIR_SWITCH, dan PAIR_PORT bila ingin sekaligus mencatat ujung pasangan (Endpoint B) secara otomatis."],
      ["5. Baris Legend & [CONTOH]", "Baris 2 penanda WAJIB/OPSIONAL dan baris yang diawali '[CONTOH]' otomatis dilewati saat validasi & import."]
    ]
  });
}

function buildLocalLoopTemplateFormSheet_() {
  return buildGenericImportFormSheet_(
    "Form Import Local Loop",
    LOCALLOOP_IMPORT_TEMPLATE_COLUMNS_,
    [
      [
        "[CONTOH] PT Contoh Metro Loop", "DC-ALPHA", "SW-CORE-DEMO-01", "Ethernet1/12", "Trunk", "3010",
        "Site Jakarta Selatan", "Local Loop Metro-E 1 Gbps", "RACK-A01", "3010,3011",
        "DC-BETA", "SW-CORE-DEMO-02", "Ethernet1/18", "1 Gbps", "CIFO", "198.51.100.4/30", "Active", "Contoh P2P Trunk 2 ujung"
      ],
      [
        "[CONTOH] PT Contoh Access Fiber", "DC-ALPHA", "SW-CORE-DEMO-01", "Ethernet1/14", "QinQ", "3917",
        "POP Bandung", "Local Loop QinQ 500 Mbps", "RACK-A01", "",
        "", "", "", "500 Mbps", "SIMAYA", "", "Active", "Contoh QinQ 1 ujung (pasangan kosong)"
      ]
    ],
    [28, 16, 22, 16, 13, 14, 22, 26, 16, 18, 18, 22, 16, 13, 12, 18, 14, 28]
  );
}

function buildLocalLoopTemplateReferencesSheet_() {
  var rows = [];
  rows.push([
    { v: "KATEGORI", s: EXCEL_STYLES.TH },
    { v: "KODE / NILAI VALID", s: EXCEL_STYLES.TH },
    { v: "DETAIL / NAMA", s: EXCEL_STYLES.TH },
    { v: "STATUS / INFO", s: EXCEL_STYLES.TH }
  ]);

  var vlanModes = [
    ["Access", "1 VLAN tunggal (untagged ke sisi pelanggan)", "Aktif"],
    ["Trunk", "Multi-VLAN tagged (isi daftar di VLAN_ID / ALLOWED_VLANS)", "Aktif"],
    ["Hybrid", "Kombinasi untagged + tagged (tergantung dukungan switch)", "Aktif"],
    ["QinQ", "802.1ad Double-Tagging (isi S-VLAN di kolom VLAN_ID)", "Aktif"]
  ];
  vlanModes.forEach(function(vm, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: "VLAN_MODE", s: EXCEL_STYLES.BADGE_RED },
      { v: vm[0], s: EXCEL_STYLES.TOTAL_LABEL },
      { v: vm[1], s: td },
      { v: vm[2], s: EXCEL_STYLES.BADGE_GREEN }
    ]);
  });

  var dcs = readObjects_(DB.DC);
  var dcMap = {};
  dcs.forEach(function(d, idx) {
    dcMap[clean_(d.DC_ID)] = d;
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: "DATA_CENTER", s: EXCEL_STYLES.BADGE_BLUE },
      { v: clean_(d.DC_CODE), s: EXCEL_STYLES.TOTAL_LABEL },
      { v: clean_(d.DC_NAME) + (clean_(d.LOCATION) ? " — " + clean_(d.LOCATION) : ""), s: td },
      { v: clean_(d.STATUS) || "Active", s: td }
    ]);
  });

  var rackMap = {};
  readObjects_(DB.RACK).forEach(function(r) { rackMap[clean_(r.RACK_ID)] = r; });
  readObjects_(DB.SWITCH).forEach(function(sw, idx) {
    var rk = rackMap[clean_(sw.RACK_ID)] || {};
    var dc = dcMap[clean_(rk.DC_ID)] || {};
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: "SWITCH_HOSTNAME", s: EXCEL_STYLES.BADGE_AMBER },
      { v: clean_(sw.HOSTNAME), s: EXCEL_STYLES.TOTAL_LABEL },
      { v: [clean_(sw.VENDOR), clean_(sw.MODEL)].filter(Boolean).join(" ") || "Switch", s: td },
      { v: [clean_(dc.DC_CODE), clean_(rk.RACK_NAME)].filter(Boolean).join(" / ") || clean_(sw.STATUS), s: td }
    ]);
  });

  return {
    name: "Referensi DC & Switch",
    rows: rows,
    colCount: 4,
    colWidths: [22, 28, 42, 26],
    fixedColWidths: [true, true, true, true],
    freezeRows: 1
  };
}

function buildDataCenterTemplateGuideSheet_() {
  return buildGenericImportGuideSheet_({
    title: "PANDUAN PENGISIAN FORM IMPORT INVENTARIS DATA CENTER — WIZEHUB CIS",
    subtitle: "Isi data Data Center, Rack, dan Switch pada sheet 'Form Import Data Center', lalu unggah langsung di menu Reports -> Import & Export Center.",
    columns: DATACENTER_IMPORT_TEMPLATE_COLUMNS_,
    tips: [
      ["1. Pilih Jenis Form Data Center", "Saat mengunggah file .xlsx ini di Import & Export Center, pastikan kartu 'Inventaris Data Center' sedang dipilih."],
      ["2. Tambah DC & Rack Tanpa Switch", "Jika hanya ingin mendaftarkan DC atau Rack baru tanpa perangkat Switch, cukup kosongkan kolom SWITCH_HOSTNAME hingga UPLINK_PORT_COUNT."],
      ["3. Generate Port Switch Otomatis", "Jika mengisi SWITCH_HOSTNAME dan INITIAL_PORT_COUNT (misal 24 atau 48), sistem otomatis membuatkan seluruh port beserta port Uplink-nya."],
      ["4. Aman Terhadap Data Eksisting", "Jika DC_CODE, RACK_NAME, atau SWITCH_HOSTNAME sudah ada, sistem memperbarui spesifikasi tanpa menghapus interkoneksi aktif."],
      ["5. Baris Legend & [CONTOH]", "Baris 2 penanda WAJIB/OPSIONAL dan baris yang diawali '[CONTOH]' otomatis dilewati saat validasi & import."]
    ]
  });
}

function buildDataCenterTemplateFormSheet_() {
  return buildGenericImportFormSheet_(
    "Form Import Data Center",
    DATACENTER_IMPORT_TEMPLATE_COLUMNS_,
    [
      [
        "[CONTOH] DC-DEMO-BARU", "Demo Data Center Jakarta", "RACK-01", "Jakarta Selatan", "Lt. 2 Ruang Colocation A",
        "Closed Rack 42U", "42 U / 600x1000mm", "16 A", "120 Kg", "800 Kg", "MMR", "Internal Backbone",
        "SW-ARISTA-DEMO-01", "Arista", "DCS-7050S-52-R", "198.51.100.250", "24", "Ethernet1/", "10G SFP+", "2", "Active",
        "Contoh lengkapi DC + Rack + Switch + 24 Port"
      ],
      [
        "[CONTOH] DC-DEMO-BARU", "Demo Data Center Jakarta", "RACK-02", "Jakarta Selatan", "Lt. 2 Ruang Colocation B",
        "Closed Rack 45U", "45 U / 600x1200mm", "10 A", "140 Kg", "1000 Kg", "No", "Colocation Expansion",
        "", "", "", "", "", "", "", "", "Active",
        "Contoh tambah Rack baru saja tanpa Switch"
      ]
    ],
    [22, 26, 16, 18, 24, 18, 18, 14, 12, 12, 12, 20, 22, 14, 20, 18, 16, 14, 14, 16, 12, 30]
  );
}

function buildDataCenterTemplateReferencesSheet_() {
  var rows = [];
  rows.push([
    { v: "KATEGORI", s: EXCEL_STYLES.TH },
    { v: "NILAI VALID", s: EXCEL_STYLES.TH },
    { v: "KETERANGAN", s: EXCEL_STYLES.TH }
  ]);

  var statics = [
    ["STATUS", "Active", "Operasional aktif"],
    ["STATUS", "Maintenance", "Sedang perawatan / migrasi"],
    ["STATUS", "Inactive", "Tidak aktif / decommissioned"],
    ["TYPE_MMR", "MMR", "Meet-Me Room"],
    ["TYPE_MMR", "NER", "Network Equipment Room"],
    ["TYPE_MMR", "No", "Rack reguler non-MMR"],
    ["PORT_TYPE", "1G SFP", "Transceiver 1 Gbps SFP / RJ45"],
    ["PORT_TYPE", "10G SFP+", "Transceiver 10 Gbps SFP+"],
    ["PORT_TYPE", "25G SFP28", "Transceiver 25 Gbps SFP28"],
    ["PORT_TYPE", "40G QSFP+", "Transceiver 40 Gbps QSFP+"],
    ["PORT_TYPE", "100G QSFP28", "Transceiver 100 Gbps QSFP28"],
    ["SWITCH_VENDOR", "Arista", "Prefix default: Ethernet1/"],
    ["SWITCH_VENDOR", "Ruijie", "Prefix default: Te0/"],
    ["SWITCH_VENDOR", "Juniper", "Prefix default: et-0/0/"],
    ["SWITCH_VENDOR", "Cisco", "Prefix default: Gi0/ atau Te1/0/"],
    ["SWITCH_VENDOR", "Huawei", "Prefix default: 10GE1/0/"],
    ["SWITCH_VENDOR", "MikroTik", "Prefix default: sfp-sfpplus"]
  ];
  statics.forEach(function(item, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: item[0], s: EXCEL_STYLES.BADGE_BLUE },
      { v: item[1], s: EXCEL_STYLES.TOTAL_LABEL },
      { v: item[2], s: td }
    ]);
  });

  readObjects_(DB.DC).forEach(function(d, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: "EXISTING_DC_CODE", s: EXCEL_STYLES.BADGE_GREEN },
      { v: clean_(d.DC_CODE), s: EXCEL_STYLES.TOTAL_LABEL },
      { v: clean_(d.DC_NAME) + (clean_(d.LOCATION) ? " (" + clean_(d.LOCATION) + ")" : ""), s: td }
    ]);
  });

  return {
    name: "Referensi DC & Vendor",
    rows: rows,
    colCount: 3,
    colWidths: [24, 28, 46],
    fixedColWidths: [true, true, true],
    freezeRows: 1
  };
}

var IPAM_IMPORT_TEMPLATE_COLUMNS_ = [
  { key: "IP_OR_CIDR", group: "WAJIB", label: "IP / CIDR / Subnet *", desc: "Prefix CIDR (contoh: 203.0.113.0/29) atau IP host tunggal (203.0.113.10) atau range (203.0.113.10-14).", sample: "203.0.113.8/29", width: 22 },
  { key: "RAW_CLIENT_NAME", group: "WAJIB", label: "Nama Client / Pemilik *", desc: "Nama pelanggan sesuai database IP (akan dicocokkan otomatis ke Master Pelanggan CIS) atau label infrastruktur (Gateway/PTP/Free).", sample: "[CONTOH] PT Demo Nusantara", width: 32 },
  { key: "VRF", group: "OPSIONAL", label: "VRF / Scope", desc: "Global Public, Customer DIA, Backbone PTP, Management / OOB, CGNAT / PPPoE Pool, atau Private / Internal.", sample: "Global Public", width: 22 },
  { key: "ROLE", group: "OPSIONAL", label: "Role / Fungsi", desc: "Aggregate, POP Pool, Customer Static, PTP Link, Loopback, Management, Dynamic Pool, atau Reserved.", sample: "Customer Static", width: 18 },
  { key: "STATUS", group: "OPSIONAL", label: "Status", desc: "Active, Reserved, Available, DHCP/Dynamic, atau Deprecated (default Active).", sample: "Active", width: 14 },
  { key: "DC_NAME", group: "OPSIONAL", label: "Data Center / POP", desc: "Kode atau nama Data Center / POP (contoh: DC-ALPHA).", sample: "DC-ALPHA", width: 18 },
  { key: "VLAN_ID", group: "OPSIONAL", label: "VLAN ID", desc: "Nomor VLAN terkait (contoh: 210).", sample: "210", width: 12 },
  { key: "GATEWAY", group: "OPSIONAL", label: "Gateway", desc: "IP Gateway subnet (khusus baris subnet CIDR).", sample: "203.0.113.9", width: 18 },
  { key: "HOSTNAME", group: "OPSIONAL", label: "Hostname / Perangkat", desc: "Hostname router/switch/perangkat ujung.", sample: "RT-EDGE-01", width: 22 },
  { key: "MAC_ADDRESS", group: "OPSIONAL", label: "MAC Address", desc: "MAC address perangkat (opsional).", sample: "", width: 20 },
  { key: "NOTES", group: "OPSIONAL", label: "Catatan / Keterangan", desc: "Nomor FB, tiket, keterangan layanan, atau site cabang.", sample: "Alokasi IP Public DIA", width: 32 }
];

function buildIpamTemplateGuideSheet_() {
  var rows = [
    [{ v: "PANDUAN IMPORT DATABASE IPAM — WIZEHUB CIS", s: EXCEL_STYLES.TITLE }],
    [{ v: "Header Merah = WAJIB diisi | Header Abu = OPSIONAL | Kolom Nama Client otomatis dicocokkan dengan Master Pelanggan CIS.", s: EXCEL_STYLES.SUBTITLE }],
    [],
    [
      { v: "Kolom", s: EXCEL_STYLES.TH },
      { v: "Prioritas", s: EXCEL_STYLES.TH },
      { v: "Keterangan & Aturan", s: EXCEL_STYLES.TH },
      { v: "Contoh Pengisian", s: EXCEL_STYLES.TH }
    ]
  ];
  IPAM_IMPORT_TEMPLATE_COLUMNS_.forEach(function(col, idx) {
    var td = idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD;
    rows.push([
      { v: col.key, s: EXCEL_STYLES.TOTAL_LABEL },
      { v: col.group, s: col.group === "WAJIB" ? EXCEL_STYLES.BADGE_RED : EXCEL_STYLES.BADGE_BLUE },
      { v: col.desc, s: td },
      { v: col.sample, s: td }
    ]);
  });
  return {
    name: "Panduan Pengisian",
    rows: rows,
    colCount: 4,
    colWidths: [22, 14, 58, 28],
    fixedColWidths: [true, true, true, true],
    freezeRows: 4
  };
}

function buildIpamTemplateFormSheet_() {
  var headerRow = IPAM_IMPORT_TEMPLATE_COLUMNS_.map(function(col) {
    return { v: col.key, s: col.group === "WAJIB" ? EXCEL_STYLES.TH_REQUIRED : EXCEL_STYLES.TH_OPTIONAL };
  });
  var legendRow = IPAM_IMPORT_TEMPLATE_COLUMNS_.map(function(col) {
    return { v: col.group, s: col.group === "WAJIB" ? EXCEL_STYLES.BADGE_RED : EXCEL_STYLES.BADGE_BLUE };
  });
  var sampleRow = IPAM_IMPORT_TEMPLATE_COLUMNS_.map(function(col) {
    return { v: col.sample, s: EXCEL_STYLES.TD_ALT };
  });
  return {
    name: "Form Import IPAM",
    rows: [headerRow, legendRow, sampleRow],
    colCount: IPAM_IMPORT_TEMPLATE_COLUMNS_.length,
    colWidths: IPAM_IMPORT_TEMPLATE_COLUMNS_.map(function(c) { return c.width; }),
    fixedColWidths: IPAM_IMPORT_TEMPLATE_COLUMNS_.map(function() { return true; }),
    freezeRows: 2
  };
}

function buildIpamTemplateReferencesSheet_() {
  var rows = [[
    { v: "KATEGORI", s: EXCEL_STYLES.TH },
    { v: "NILAI VALID", s: EXCEL_STYLES.TH },
    { v: "KETERANGAN", s: EXCEL_STYLES.TH }
  ]];
  IPAM_DEFAULT_VRFS.forEach(function(v, idx) {
    rows.push([
      { v: "VRF", s: EXCEL_STYLES.BADGE_BLUE },
      { v: v, s: EXCEL_STYLES.TOTAL_LABEL },
      { v: "Scope / Routing domain IPAM", s: idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD }
    ]);
  });
  IPAM_DEFAULT_ROLES.forEach(function(r, idx) {
    rows.push([
      { v: "ROLE", s: EXCEL_STYLES.BADGE_GREEN },
      { v: r, s: EXCEL_STYLES.TOTAL_LABEL },
      { v: "Fungsi blok subnet / alokasi", s: idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD }
    ]);
  });
  readObjects_(DB.DC).forEach(function(d, idx) {
    rows.push([
      { v: "DC_CODE", s: EXCEL_STYLES.BADGE_BLUE },
      { v: clean_(d.DC_CODE), s: EXCEL_STYLES.TOTAL_LABEL },
      { v: clean_(d.DC_NAME), s: idx % 2 === 1 ? EXCEL_STYLES.TD_ALT : EXCEL_STYLES.TD }
    ]);
  });
  return {
    name: "Referensi IPAM",
    rows: rows,
    colCount: 3,
    colWidths: [18, 28, 42],
    fixedColWidths: [true, true, true],
    freezeRows: 1
  };
}

function apiDownloadImportTemplate(sessionToken, templateType) {
  var auth = requireAuth_(sessionToken, "");
  var kind = clean_(templateType).toLowerCase() || "customers";
  if (kind !== "customers" && kind !== "localloop" && kind !== "datacenter" && kind !== "ipam") {
    throw new Error("Jenis form import tidak dikenali: " + kind + " (gunakan customers, localloop, datacenter, atau ipam).");
  }

  if (kind === "customers" && !auth.permissions["report:import"] && !auth.permissions["customer:create"]) {
    throw new Error("Akses ditolak: role Anda (" + auth.role + ") tidak memiliki izin mengunduh form import pelanggan.");
  }
  if (kind === "localloop" && !auth.permissions["report:import"] && !auth.permissions["interconnection:manage"]) {
    throw new Error("Akses ditolak: role Anda (" + auth.role + ") tidak memiliki izin mengunduh form import Local Loop.");
  }
  if (kind === "datacenter" && !auth.permissions["report:import"] && !auth.permissions["master:manage"]) {
    throw new Error("Akses ditolak: role Anda (" + auth.role + ") tidak memiliki izin mengunduh form import Data Center.");
  }
  if (kind === "ipam" && !auth.permissions["report:import"] && !auth.permissions["ipam:manage"]) {
    throw new Error("Akses ditolak: role Anda (" + auth.role + ") tidak memiliki izin mengunduh form import IPAM.");
  }

  var today = formatDateIsoLocal_(new Date()) || "template";
  var sheetsSpec;
  var cols;
  var filename;
  var label;

  if (kind === "localloop") {
    cols = LOCALLOOP_IMPORT_TEMPLATE_COLUMNS_;
    sheetsSpec = [
      buildLocalLoopTemplateGuideSheet_(),
      buildLocalLoopTemplateFormSheet_(),
      buildLocalLoopTemplateReferencesSheet_()
    ];
    filename = "WizeHub-Form-Import-LocalLoop-" + today + ".xlsx";
    label = "Local Loop & Interkoneksi";
  } else if (kind === "datacenter") {
    cols = DATACENTER_IMPORT_TEMPLATE_COLUMNS_;
    sheetsSpec = [
      buildDataCenterTemplateGuideSheet_(),
      buildDataCenterTemplateFormSheet_(),
      buildDataCenterTemplateReferencesSheet_()
    ];
    filename = "WizeHub-Form-Import-DataCenter-" + today + ".xlsx";
    label = "Inventaris Data Center";
  } else if (kind === "ipam") {
    cols = IPAM_IMPORT_TEMPLATE_COLUMNS_;
    sheetsSpec = [
      buildIpamTemplateGuideSheet_(),
      buildIpamTemplateFormSheet_(),
      buildIpamTemplateReferencesSheet_()
    ];
    filename = "WizeHub-Form-Import-IPAM-" + today + ".xlsx";
    label = "IP Address Management (IPAM)";
  } else {
    cols = CUSTOMER_IMPORT_TEMPLATE_COLUMNS_;
    sheetsSpec = [
      buildImportTemplateGuideSheet_(),
      buildImportTemplateFormSheet_(),
      buildImportTemplateReferencesSheet_()
    ];
    filename = "WizeHub-Form-Import-Pelanggan-" + today + ".xlsx";
    label = "Pelanggan";
  }

  var base64Content = buildXlsxBase64_(sheetsSpec, []);
  logAction_(auth.actor, "EXPORT", "IMPORT_TEMPLATE", kind.toUpperCase(), "Mengunduh form template import batch " + label + " (.xlsx).");

  return {
    success: true,
    templateType: kind,
    templateLabel: label,
    filename: filename,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    base64Content: base64Content,
    sheetCount: sheetsSpec.length,
    columnCount: cols.length,
    requiredCount: cols.filter(function(c) { return c.group === "WAJIB"; }).length,
    optionalCount: cols.filter(function(c) { return c.group !== "WAJIB"; }).length
  };
}

function apiDownloadCustomerImportTemplate(sessionToken) {
  return apiDownloadImportTemplate(sessionToken, "customers");
}

function apiExportFocusedExcel(sessionToken, exportType) {
  var auth = requireAuth_(sessionToken, "report:export");
  var kind = clean_(exportType).toLowerCase() || "datacenter";
  if (kind !== "datacenter" && kind !== "localloop" && kind !== "customers" && kind !== "ipam") {
    throw new Error("Jenis export Excel tidak dikenali: " + kind);
  }

  var today = formatDateIsoLocal_(new Date()) || "export";
  var sheetsSpec = [];
  var filename = "";
  var rowCount = 0;

  if (kind === "ipam") {
    var ipamOv = apiGetIpamOverview(sessionToken, {});
    var subRows = (ipamOv.subnets || []).map(function(s) {
      return {
        SUBNET_ID: s.SUBNET_ID,
        CIDR: s.CIDR,
        SUBNET_NAME: s.SUBNET_NAME,
        VRF: s.VRF,
        ROLE: s.ROLE,
        STATUS: s.STATUS,
        UTIL_PCT: (s.UTIL ? s.UTIL.utilizationPct : 0) + "%",
        DC_LABEL: s.DC_LABEL,
        VLAN_ID: s.VLAN_ID,
        GATEWAY: s.GATEWAY,
        CUSTOMER_ID: s.CUSTOMER_ID,
        CUSTOMER_NAME: s.CUSTOMER_NAME,
        CUSTOMER_STATUS: s.CUSTOMER_STATUS,
        RAW_CLIENT_NAME: s.RAW_CLIENT_NAME,
        MATCH_STATUS: s.MATCH_STATUS,
        NOTES: s.NOTES
      };
    });
    var addrRows = (ipamOv.addresses || []).map(function(a) {
      return {
        IP_RECORD_ID: a.IP_RECORD_ID,
        IP_ADDRESS: a.IP_ADDRESS,
        SUBNET_CIDR: a.SUBNET_CIDR,
        VRF: a.VRF,
        STATUS: a.STATUS,
        ASSIGNMENT_TYPE: a.ASSIGNMENT_TYPE,
        HOSTNAME: a.HOSTNAME,
        CUSTOMER_ID: a.CUSTOMER_ID,
        CUSTOMER_NAME: a.CUSTOMER_NAME,
        CUSTOMER_STATUS: a.CUSTOMER_STATUS,
        RAW_CLIENT_NAME: a.RAW_CLIENT_NAME,
        MATCH_STATUS: a.MATCH_STATUS,
        DC_LABEL: a.DC_LABEL,
        VLAN_ID: a.VLAN_ID,
        MAC_ADDRESS: a.MAC_ADDRESS,
        LIVE_STATUS: a.LIVE_STATUS,
        NOTES: a.NOTES
      };
    });
    var auditRows = []
      .concat((ipamOv.audit.zombies || []).map(function(z) {
        return { KATEGORI: "ZOMBIE IP", IP_OR_CIDR: z.ipOrCidr, VRF: z.vrf, PELANGGAN_CIS: z.customerName, NAMA_DB_IP: z.rawClientName, KETERANGAN: z.reason };
      }))
      .concat((ipamOv.reconciliationQueue || []).map(function(r) {
        return { KATEGORI: "REKONSILIASI (" + r.matchStatus + ")", IP_OR_CIDR: r.ipOrCidr, VRF: r.vrf, PELANGGAN_CIS: r.candidates && r.candidates[0] ? r.candidates[0].customerName : "", NAMA_DB_IP: r.rawClientName, KETERANGAN: r.matchNote };
      }));
    var subSheet = buildGenericDataSheet_("IPAM Subnets", ["SUBNET_ID", "CIDR", "SUBNET_NAME", "VRF", "ROLE", "STATUS", "UTIL_PCT", "DC_LABEL", "VLAN_ID", "GATEWAY", "CUSTOMER_ID", "CUSTOMER_NAME", "CUSTOMER_STATUS", "RAW_CLIENT_NAME", "MATCH_STATUS", "NOTES"], subRows, { STATUS: true, MATCH_STATUS: true, CUSTOMER_STATUS: true }, {}, true);
    var addrSheet = buildGenericDataSheet_("IPAM Addresses", ["IP_RECORD_ID", "IP_ADDRESS", "SUBNET_CIDR", "VRF", "STATUS", "ASSIGNMENT_TYPE", "HOSTNAME", "CUSTOMER_ID", "CUSTOMER_NAME", "CUSTOMER_STATUS", "RAW_CLIENT_NAME", "MATCH_STATUS", "DC_LABEL", "VLAN_ID", "MAC_ADDRESS", "LIVE_STATUS", "NOTES"], addrRows, { STATUS: true, MATCH_STATUS: true, LIVE_STATUS: true }, {}, true);
    var audSheet = buildGenericDataSheet_("Audit & Rekonsiliasi", ["KATEGORI", "IP_OR_CIDR", "VRF", "PELANGGAN_CIS", "NAMA_DB_IP", "KETERANGAN"], auditRows, { KATEGORI: true }, {}, true);
    sheetsSpec = [subSheet.sheetModel, addrSheet.sheetModel, audSheet.sheetModel];
    filename = "WizeHub-IPAM-Export-" + today + ".xlsx";
    rowCount = subRows.length + addrRows.length;
  } else if (kind === "datacenter" || kind === "localloop") {
    var inventory = apiGetInventoryOverview(sessionToken);
    var connections = apiGetInterconnections(sessionToken, {});
    var invSheet = buildDcInventorySheet_(inventory);
    var connHeaders = [
      "INTERCONNECTION_ID", "CUSTOMER_ID", "CUSTOMER_NAME", "COMPANY_NAME",
      "DC_CODE", "DATA_CENTER_ID", "RACK_NAME", "SWITCH_HOSTNAME", "PORT_NAME",
      "VLAN_MODE", "VLAN_ID", "NATIVE_VLAN", "ALLOWED_VLANS",
      "KETERANGAN_DATA_CENTER", "CONNECTION_STATUS", "INTERCONNECTION_NOTES", "CREATED_AT"
    ];
    var connSheet = buildGenericDataSheet_(
      "Interkoneksi Local Loop",
      connHeaders,
      connections,
      { VLAN_MODE: true, CONNECTION_STATUS: true },
      { CREATED_AT: true },
      true
    );
    sheetsSpec = kind === "datacenter"
      ? [invSheet.sheetModel, connSheet.sheetModel]
      : [connSheet.sheetModel, invSheet.sheetModel];
    filename = kind === "datacenter"
      ? "WizeHub-DataCenter-Inventory-" + today + ".xlsx"
      : "WizeHub-LocalLoop-Interconnections-" + today + ".xlsx";
    rowCount = (invSheet.meta.rowCount || 0) + connections.length;
  } else {
    var canViewInternalNotes = !!auth.permissions["internal_note:view"];
    var activeCustomers = readObjects_(DB.CUSTOMERS).filter(function(c) {
      return !isTrue_(c.IS_DELETED) && canUserAccessCustomer_(auth, c);
    });
    var recon = apiGetReconciliationOverview(sessionToken, { clientMode: "bundling" });
    var connsByCust = buildCustomerConnSummaryMap_();
    var siteStatsByCust = buildSiteStatsMap_();
    var custSheet = buildMasterCustomersSheet_(activeCustomers, connsByCust, siteStatsByCust, canViewInternalNotes);
    var reconSheet = buildReconciliationSheet_(recon.clients || []);
    var siteSheet = buildSitesDetailSheet_(recon.sites || []);
    sheetsSpec = [custSheet.sheetModel, reconSheet.sheetModel, siteSheet.sheetModel];
    filename = "WizeHub-Customers-Bundling-" + today + ".xlsx";
    rowCount = activeCustomers.length;
  }

  var base64Content = buildXlsxBase64_(sheetsSpec, []);
  logAction_(auth.actor, "EXPORT", "REPORT", "EXCEL_" + kind.toUpperCase(),
    "Mengekspor workbook Excel " + kind + " (" + sheetsSpec.length + " sheet, " + rowCount + " baris).");

  return {
    success: true,
    exportType: kind,
    filename: filename,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    base64Content: base64Content,
    sheetCount: sheetsSpec.length,
    rowCount: rowCount
  };
}
