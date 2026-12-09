/******************************************************
 * UTILITYSERVICE.JS
 * Helper umum, hashing, parsing VLAN, sanitasi, CSV.
 ******************************************************/

function clean_(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function isTrue_(value) {
  if (value === true) return true;
  var s = String(value === undefined || value === null ? "" : value).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes" || s === "ya";
}

function generateId_(prefix) {
  return prefix + "-" + Utilities.getUuid().substring(0, 8).toUpperCase();
}

function generateSequentialId_(prefix, existingRows, idField, padLength) {
  var pad = padLength || 4;
  var maxNum = 0;
  var regex = new RegExp("^" + prefix + "-(\\d+)$", "i");
  (existingRows || []).forEach(function(row) {
    var val = clean_(row[idField]);
    var m = val.match(regex);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  });
  var next = String(maxNum + 1);
  while (next.length < pad) next = "0" + next;
  return prefix + "-" + next;
}

function toClientObject_(obj) {
  if (!obj) return null;
  var result = {};
  Object.keys(obj).forEach(function(key) {
    if (key === "_row") return;
    var value = obj[key];
    result[key] = value instanceof Date ? value.toISOString() : value;
  });
  return result;
}

function generateSalt_() {
  return Utilities.getUuid().replace(/-/g, "").substring(0, 16);
}

function bytesToHex_(bytes) {
  return bytes.map(function(b) {
    var v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? "0" + v : v;
  }).join("");
}

function hashPassword_(password, salt) {
  var current = salt + ":" + String(password);
  for (var i = 0; i < 250; i++) {
    var digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      current,
      Utilities.Charset.UTF_8
    );
    current = bytesToHex_(digest) + ":" + salt;
  }
  return bytesToHex_(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, current, Utilities.Charset.UTF_8)
  );
}

function constantTimeEquals_(a, b) {
  var sa = String(a || "");
  var sb = String(b || "");
  if (sa.length !== sb.length || sa.length === 0) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function verifyPassword_(password, salt, expectedHash) {
  if (!password || !salt || !expectedHash) return false;
  var actualHash = hashPassword_(password, salt);
  return constantTimeEquals_(actualHash, expectedHash);
}

function isValidEmail_(email) {
  var val = clean_(email);
  if (!val) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val);
}

function isValidLoginIdentifier_(identifier) {
  var val = clean_(identifier);
  if (!val) return false;
  if (isValidEmail_(val)) return true;
  return /^[a-zA-Z0-9._-]{3,64}$/.test(val);
}

function normalizePhone_(phone) {
  return clean_(phone).replace(/[\s\-\(\)\.]/g, "");
}

function isValidPhone_(phone) {
  var digits = normalizePhone_(phone).replace(/^\+/, "");
  return /^\d{7,15}$/.test(digits);
}

function isValidIpOrCidr_(ip) {
  var val = clean_(ip);
  if (!val) return true;
  return /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(val);
}

function parseVlanSpec_(spec) {
  var text = clean_(spec);
  if (!text) {
    return { valid: true, vlans: [], errors: [] };
  }

  var parts = text.split(/[,\s;]+/).filter(Boolean);
  var set = {};
  var vlans = [];
  var errors = [];

  parts.forEach(function(part) {
    if (/^\d+$/.test(part)) {
      var num = parseInt(part, 10);
      if (num < 1 || num > 4094) {
        errors.push("VLAN " + part + " di luar rentang valid (1–4094).");
      } else if (!set[num]) {
        set[num] = true;
        vlans.push(num);
      }
      return;
    }

    var rangeMatch = part.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      var start = parseInt(rangeMatch[1], 10);
      var end = parseInt(rangeMatch[2], 10);
      if (start < 1 || end > 4094 || start > end) {
        errors.push("Range VLAN tidak valid: " + part + " (harus 1–4094 dan awal <= akhir).");
      } else if (end - start > 1024) {
        errors.push("Range VLAN terlalu lebar pada " + part + " (maksimal 1024 VLAN per range).");
      } else {
        for (var v = start; v <= end; v++) {
          if (!set[v]) {
            set[v] = true;
            vlans.push(v);
          }
        }
      }
      return;
    }

    errors.push("Format VLAN tidak dikenali: " + part);
  });

  vlans.sort(function(a, b) { return a - b; });
  return {
    valid: errors.length === 0,
    vlans: vlans,
    errors: errors
  };
}

function parseJsonSafe_(text, fallback) {
  try {
    if (!text) return fallback;
    return JSON.parse(text);
  } catch (e) {
    return fallback;
  }
}

function parseCsvText_(csvText) {
  var text = String(csvText || "").replace(/^\uFEFF/, "");
  var rows = [];
  var row = [];
  var cell = "";
  var inQuotes = false;

  for (var i = 0; i < text.length; i++) {
    var ch = text.charAt(i);
    var next = text.charAt(i + 1);

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter(function(r) {
    return r.some(function(c) { return clean_(c) !== ""; });
  });
}

function escapeCsvCell_(value) {
  var text = String(value === undefined || value === null ? "" : value);
  return '"' + text.replace(/"/g, '""') + '"';
}

function normalizeHeaderKey_(header) {
  return clean_(header).replace(/[\r\n\s]+/g, " ").trim().toUpperCase();
}

function formatDateIsoLocal_(val) {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val === "string") {
    var trimmed = clean_(val);
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) {
      var parsedIso = new Date(trimmed);
      if (!isNaN(parsedIso.getTime())) val = parsedIso;
    }
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    // Adjust to Asia/Jakarta (UTC+7) so serial midnight dates don't shift back 1 day.
    var shifted = new Date(val.getTime() + 7 * 3600 * 1000);
    var y = shifted.getUTCFullYear();
    var m = ("0" + (shifted.getUTCMonth() + 1)).slice(-2);
    var d = ("0" + shifted.getUTCDate()).slice(-2);
    return y + "-" + m + "-" + d;
  }
  return clean_(val);
}

function isLocalLoopValue_(val) {
  if (val === true) return true;
  var s = clean_(val).toLowerCase();
  if (!s || s === "false" || s === "0" || s === "no" || s === "tidak" || s === "-") return false;
  return s === "true" || s === "1" || s === "yes" || s === "ya" || s === "v" ||
    s === "✓" || s === "✔" || s === "check" || s === "checked" ||
    s.indexOf("local") !== -1;
}

function normalizeSubscriptionStatus_(rawStatus, stopDate, stopReason) {
  var s = clean_(rawStatus).toLowerCase();
  if (s) {
    if (s.indexOf("draft") !== -1) return "Draft";
    if (s.indexOf("suspend") !== -1 || s.indexOf("isolir") !== -1 || s.indexOf("hold") !== -1) return "Suspended";
    if (s.indexOf("berhenti") !== -1 || s.indexOf("nonaktif") !== -1 || s.indexOf("non aktif") !== -1 ||
        s.indexOf("inactive") !== -1 || s.indexOf("dismantle") !== -1 || s.indexOf("terminat") !== -1 ||
        s.indexOf("putus") !== -1 || s.indexOf("stop") !== -1) {
      return "Inactive";
    }
    if (s.indexOf("prospect") !== -1 || s.indexOf("calon") !== -1 || s.indexOf("trial") !== -1) return "Prospect";
    if (s.indexOf("aktif") !== -1 || s.indexOf("active") !== -1 || s === "on" || s.indexOf("running") !== -1) return "Active";
  }
  if (clean_(stopDate) || clean_(stopReason)) return "Inactive";
  return "Active";
}

function normalizeCustomerSegmentType_(isLocalLoop, rawSegmen, rawLayanan) {
  if (isLocalLoop) return "Local Loop";
  var combined = (clean_(rawSegmen) + " " + clean_(rawLayanan)).toLowerCase();
  if (combined.indexOf("local loop") !== -1 || combined.indexOf("localloop") !== -1) return "Local Loop";
  if (combined.indexOf("enterprise") !== -1) return "Enterprise";
  if (combined.indexOf("dedicated") !== -1) return "Dedicated";
  if (combined.indexOf("corporate") !== -1 || combined.indexOf("korporat") !== -1 || combined.indexOf("b2b") !== -1) return "Corporate";
  if (combined.indexOf("retail") !== -1 || combined.indexOf("home") !== -1 || combined.indexOf("broadband") !== -1 || combined.indexOf("ftth") !== -1) return "Retail";
  return "Other";
}

function parseCurrencyNumber_(val) {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "number") return isFinite(val) ? val : null;

  var raw = clean_(val);
  if (!raw) return null;

  var s = raw
    .replace(/^(?:idr|rp\.?)\s*/i, "")
    .replace(/,\s*-$/, "")
    .replace(/\/-\s*$/, "")
    .trim();
  if (!s || /[a-zA-Z%]/.test(s)) return null;

  s = s.replace(/\s+/g, "");
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) return parseFloat(s.replace(/\./g, "").replace(",", "."));
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) return parseFloat(s.replace(/,/g, ""));
  if (/^-?\d+,\d{1,2}$/.test(s)) return parseFloat(s.replace(",", "."));
  if (/^-?\d+\.\d{1,2}$/.test(s)) return parseFloat(s);
  return null;
}

function formatRupiah_(val) {
  if (val === undefined || val === null || val === "") return "";
  var num = parseCurrencyNumber_(val);
  if (num === null || !isFinite(num)) return clean_(val);

  var negative = num < 0;
  var fixed = (Math.round(Math.abs(num) * 100) / 100).toFixed(2);
  var parts = fixed.split(".");
  var intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  var decPart = parts[1] === "00" ? "" : "," + parts[1];
  return (negative ? "-" : "") + "Rp " + intPart + decPart;
}

function normalizeExtendedCurrencyFields_(extObj) {
  if (!extObj || typeof extObj !== "object") return extObj;
  (SHEET_COLUMNS_SCHEMA || []).forEach(function(col) {
    if (col.type === "currency" && extObj[col.key] !== undefined && extObj[col.key] !== "") {
      extObj[col.key] = formatRupiah_(extObj[col.key]);
    }
  });
  return extObj;
}
