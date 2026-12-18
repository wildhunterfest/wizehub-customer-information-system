/******************************************************
 * IPAMSERVICE.JS
 * IP Address Management (IPAM) Terintegrasi CIS:
 * - Hierarki Subnet CIDR (IPv4 & IPv6), VRF/Scope, Auto-Carve
 * - Visual IP Grid & Reverse Lookup 1 Detik (IP -> Client -> DC/Switch/Port/VLAN)
 * - Import Database IP Eksternal (Multi-Sheet .xlsx & .csv)
 * - Smart Customer Name Reconciler (Database IP <-> CIS MASTER_PELANGGAN / SITES)
 * - Auto-Sync IP dari Pelanggan CIS & Management IP Switch
 * - Audit Zombie IP (Pelanggan Churn/Inactive), Konflik, & Live Ping/SNMP ARP Discovery
 ******************************************************/

var IPAM_ENTITIES = [
  { code: "CIFO", name: "CIFO", color: "#EA580C" },
  { code: "SIMAYA", name: "SIMAYA", color: "#2563EB" },
  { code: "FORTIVA", name: "FORTIVA", color: "#7C3AED" },
  { code: "INFRA", name: "Private / Infra", color: "#475569" }
];

var IPAM_DEFAULT_VRFS = [
  "Global Public",
  "Customer DIA",
  "Backbone PTP",
  "Management / OOB",
  "CGNAT / PPPoE Pool",
  "Private / Internal"
];

var IPAM_DEFAULT_ROLES = [
  "Aggregate",
  "POP Pool",
  "Dedicated Client",
  "Broadband/PPPoE Pool",
  "NAT/CGNAT Pool",
  "PTP Customer",
  "PTP Backbone/BGP",
  "Loopback Device",
  "Server Farm",
  "Management (MGMT)",
  "Customer Static",
  "Reserved"
];

var IPAM_DEFAULT_STATUSES = [
  "Available",
  "Active",
  "Reserved",
  "Gateway",
  "Infrastructure",
  "Quarantine",
  "Deprecated",
  "Conflict"
];

var IPAM_CORE_RESTRICTED_ROLE_RE_ = /^(loopback(\s*device)?|ptp\s*backbone(\/bgp)?|ptp\s*link|management(\s*\(mgmt\))?|switch\s*mgmt|router\s*\/\s*loopback)$/i;
var IPAM_CORE_RESTRICTED_VRF_RE_ = /^(management\s*\/\s*oob|backbone\s*ptp|private\s*\/\s*internal)$/i;
var IPAM_INFRA_KEYWORDS_RE_ = /\b(gateway|gw|network|net\s*id|broadcast|bcast|loopback|lo\d+|ptp|p2p|point[\s-]*to[\s-]*point|uplink|backbone|core|dist|distribution|router|switch|sw-|rt-|ro-|olt|bng|bras|dns|ntp|nms|syslog|radius|tacacs|snmp|mgmt|management|oob|idrac|ilo|ipmi|server|vm|esxi|proxmox|firewall|fw|bgp|peering|ixp|openixp|iix|transit|pool|cgnat|pppoe|dhcp|nat|reserved|spare|infra|infrastructure|internal)\b/i;
var IPAM_FREE_KEYWORDS_RE_ = /^(free|available|kosong|unused|empty|unassigned|open|idle|-|none|n\/a)$/i;
var IPAM_INACTIVE_CUST_STATUS_RE_ = /^(inactive|churn|terminate|terminated|suspended|dismantle|dismantled|nonaktif|putus|berhenti|canceled|cancelled|archived)$/i;

function normalizeIpamEntityCode_(raw) {
  var s = clean_(raw).toUpperCase();
  if (!s) return "";
  if (s === "CIFO") return "CIFO";
  if (s === "SIMAYA" || s === "SMY") return "SIMAYA";
  if (s === "FORTIVA" || s === "JCM" || s === "FTV") return "FORTIVA";
  if (s === "INFRA" || s === "PRIVATE" || s === "PRIV" || s === "BACKBONE" || s === "INTERNAL") return "INFRA";
  return s;
}

function inferIpamEntityAndTags_(parsed, vrf, role, hintText, explicitOwner, explicitTenant, existingTags) {
  var text = clean_(hintText);
  var up = text.toUpperCase();
  var vrfUp = clean_(vrf).toUpperCase();
  var isPriv = parsed && parsed.version === 4 ? isPrivateOrRfc1918Ipv4_(parsed.networkNum !== undefined ? parsed.networkNum : parsed.ipInt) : false;
  var tags = clean_(existingTags);

  var owner = normalizeIpamEntityCode_(explicitOwner);
  if (!owner) {
    if (isPriv || IPAM_CORE_RESTRICTED_VRF_RE_.test(vrfUp) || /\b(PRIVATE|LOCAL|MGMT|MANAGEMENT|BACKUP\s*WLAN)\b/i.test(up)) {
      owner = "INFRA";
    } else if (/\bSIMAYA\b/i.test(up)) {
      owner = "SIMAYA";
    } else if (/\b(FORTIVA|JCM)\b/i.test(up)) {
      owner = "FORTIVA";
    } else {
      owner = "CIFO";
    }
  }

  if (/\bJCM\b/i.test(up) && tags.toLowerCase().indexOf("legacy: jcm") === -1) {
    tags = tags ? (tags + ", Legacy: JCM") : "Legacy: JCM";
  }

  var tenant = normalizeIpamEntityCode_(explicitTenant);
  if (!tenant) {
    // Auto-detect Cross-Entity usage (e.g. FORTIVA PTP/transit sitting inside a CIFO or SIMAYA block)
    if (owner !== "FORTIVA" && /\bFORTIVA\b/i.test(up)) tenant = "FORTIVA";
    else if (owner !== "SIMAYA" && owner !== "INFRA" && /\bSIMAYA\b/i.test(up)) tenant = "SIMAYA";
    else if (owner !== "CIFO" && owner !== "INFRA" && /\bCIFO\b/i.test(up)) tenant = "CIFO";
    else tenant = owner;
  }

  return { ownerEntity: owner, tenantEntity: tenant, tags: tags };
}

function extractIpamRegionCode_(hintText, dcLabel) {
  var combined = (clean_(dcLabel) + " " + clean_(hintText)).toUpperCase();
  if (!combined) return "";
  var m = combined.match(/\b(BDG|JKT|PWKT|GRT|TSK|PND|CMS|SBG|SBY|SMG|YOG|DPS|MDN|MKS)\b/);
  if (m) return m[1];
  if (/\bBANDUNG\b/.test(combined)) return "BDG";
  if (/\bJAKARTA\b/.test(combined)) return "JKT";
  if (/\bPURWAKARTA\b/.test(combined)) return "PWKT";
  if (/\bGARUT\b/.test(combined)) return "GRT";
  if (/\bTASIK/.test(combined)) return "TSK";
  if (/\bPANGANDARAN\b/.test(combined)) return "PND";
  if (/\bCIAMIS\b/.test(combined)) return "CMS";
  if (/\bSUBANG\b/.test(combined)) return "SBG";
  return clean_(dcLabel).slice(0, 12).toUpperCase();
}

function isIpamCoreRestricted_(rec, isSubnet) {
  if (!rec) return false;
  var roleOrType = isSubnet ? clean_(rec.ROLE) : clean_(rec.ASSIGNMENT_TYPE);
  var vrf = clean_(rec.VRF);
  var owner = normalizeIpamEntityCode_(rec.OWNER_ENTITY);
  if (owner === "INFRA") return true;
  if (IPAM_CORE_RESTRICTED_ROLE_RE_.test(roleOrType)) return true;
  if (IPAM_CORE_RESTRICTED_VRF_RE_.test(vrf)) return true;
  return false;
}

function makeConflictError_(msg) {
  var err = new Error(msg);
  err.statusCode = 409;
  return err;
}

function autoQuarantineCustomerIpam_(customerId, reasonStatus, actor, ticketNo) {
  var cid = clean_(customerId);
  if (!cid) return { subnetsQuarantined: 0, addressesQuarantined: 0, totalQuarantined: 0 };
  ensureIpamTablesReady_();
  var now = new Date();
  var coolDate = new Date(now.getTime() + 14 * 86400 * 1000);
  var coolIso = coolDate.toISOString().slice(0, 10);
  var reasonText = "Auto-Quarantine: Pelanggan " + (clean_(reasonStatus) || "Terminated") + " (Cooling-off s/d " + coolIso + ")";

  var dirtySubs = [];
  readObjects_(DB.IPAM_SUBNETS).forEach(function(s) {
    if (isTrue_(s.IS_DELETED) || clean_(s.CUSTOMER_ID) !== cid) return;
    var st = clean_(s.STATUS);
    if (st === "Free" || st === "Available" || st === "Deprecated" || st === "Quarantine") return;
    s.STATUS = "Quarantine";
    s.QUARANTINE_UNTIL = coolIso;
    s.MATCH_NOTE = reasonText;
    if (clean_(ticketNo)) s.TICKET_NO = clean_(ticketNo);
    s.UPDATED_AT = now;
    s.UPDATED_BY = actor || "CIS_LIFECYCLE";
    if (s._row) dirtySubs.push(s);
  });

  var dirtyAddrs = [];
  readObjects_(DB.IPAM_ADDRESSES).forEach(function(a) {
    if (isTrue_(a.IS_DELETED) || clean_(a.CUSTOMER_ID) !== cid) return;
    var st = clean_(a.STATUS);
    if (st === "Available" || st === "Deprecated" || st === "Quarantine") return;
    a.STATUS = "Quarantine";
    a.QUARANTINE_UNTIL = coolIso;
    a.MATCH_NOTE = reasonText;
    if (clean_(ticketNo)) a.TICKET_NO = clean_(ticketNo);
    a.UPDATED_AT = now;
    a.UPDATED_BY = actor || "CIS_LIFECYCLE";
    if (a._row) dirtyAddrs.push(a);
  });

  if (dirtySubs.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtySubs);
  if (dirtyAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyAddrs);

  var total = dirtySubs.length + dirtyAddrs.length;
  if (total > 0) {
    logAction_(actor || "CIS_LIFECYCLE", "QUARANTINE", "IPAM_LIFECYCLE", cid,
      "Auto-Quarantine " + dirtySubs.length + " subnet & " + dirtyAddrs.length + " IP pelanggan " + cid + " (status: " + clean_(reasonStatus) + ", cooling-off s/d " + coolIso + ")" + (clean_(ticketNo) ? " [Tiket: " + clean_(ticketNo) + "]" : "") + ".");
  }
  return {
    subnetsQuarantined: dirtySubs.length,
    addressesQuarantined: dirtyAddrs.length,
    totalQuarantined: total,
    quarantineUntil: coolIso
  };
}

/**************** PURE-JS IPV4 & IPV6 CIDR ENGINE ****************/

function parseIpv4ToUint32_(ipStr) {
  var s = clean_(ipStr);
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return null;
  var parts = s.split(".");
  var num = 0;
  for (var i = 0; i < 4; i++) {
    var oct = parseInt(parts[i], 10);
    if (isNaN(oct) || oct < 0 || oct > 255) return null;
    num = ((num << 8) | oct) >>> 0;
  }
  return num >>> 0;
}

function uint32ToIpv4_(num) {
  var n = Number(num) >>> 0;
  return [
    (n >>> 24) & 255,
    (n >>> 16) & 255,
    (n >>> 8) & 255,
    n & 255
  ].join(".");
}

function ipv4MaskToPrefixLen_(maskStr) {
  var s = clean_(maskStr).replace(/^\//, "");
  if (/^\d{1,2}$/.test(s)) {
    var p = parseInt(s, 10);
    return (p >= 0 && p <= 32) ? p : null;
  }
  var maskNum = parseIpv4ToUint32_(s);
  if (maskNum === null) return null;
  if (maskNum === 0) return 0;
  // Valid contiguous netmask check: (~mask + 1) must be power of 2
  var inv = (~maskNum) >>> 0;
  if (((inv + 1) & inv) !== 0) return null;
  var bits = 0;
  var tmp = maskNum;
  for (var i = 31; i >= 0; i--) {
    if ((tmp >>> i) & 1) bits++;
    else break;
  }
  return bits;
}

function ipv4PrefixMask_(prefixLen) {
  if (prefixLen <= 0) return 0;
  if (prefixLen >= 32) return 0xffffffff >>> 0;
  return ((0xffffffff << (32 - prefixLen)) >>> 0);
}

function parseIpv6ToHex_(ipStr) {
  var s = clean_(ipStr).toLowerCase();
  if (!s || s.indexOf(":") === -1) return null;
  if (s.indexOf("%") !== -1) s = s.split("%")[0];
  var doubleIdx = s.indexOf("::");
  if (doubleIdx !== -1 && s.indexOf("::", doubleIdx + 2) !== -1) return null;

  var left = [];
  var right = [];
  if (doubleIdx !== -1) {
    var halves = s.split("::");
    left = halves[0] ? halves[0].split(":") : [];
    right = halves[1] ? halves[1].split(":") : [];
    if (left.length + right.length > 8) return null;
  } else {
    left = s.split(":");
    if (left.length !== 8) return null;
  }

  var missing = 8 - (left.length + right.length);
  var groups = left.slice();
  for (var m = 0; m < missing; m++) groups.push("0");
  groups = groups.concat(right);
  if (groups.length !== 8) return null;

  var hex = "";
  for (var i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    hex += ("0000" + groups[i]).slice(-4);
  }
  return hex;
}

function hexToIpv6Compact_(hex) {
  if (!hex || hex.length !== 32) return "";
  var groups = [];
  for (var i = 0; i < 32; i += 4) {
    groups.push(hex.slice(i, i + 4).replace(/^0+/, "") || "0");
  }
  // Find longest run of "0" groups >= 2
  var bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
  for (var g = 0; g < 8; g++) {
    if (groups[g] === "0") {
      if (curStart === -1) { curStart = g; curLen = 1; }
      else curLen++;
      if (curLen > bestLen) { bestStart = curStart; bestLen = curLen; }
    } else {
      curStart = -1; curLen = 0;
    }
  }
  if (bestLen >= 2) {
    var head = groups.slice(0, bestStart).join(":");
    var tail = groups.slice(bestStart + bestLen).join(":");
    return head + "::" + tail;
  }
  return groups.join(":");
}

function ipv6MaskRangeHex_(hex, prefixLen) {
  var netHex = "";
  var endHex = "";
  for (var i = 0; i < 32; i++) {
    var nib = parseInt(hex.charAt(i), 16);
    var bitStart = i * 4;
    var rem = prefixLen - bitStart;
    if (rem >= 4) {
      netHex += nib.toString(16);
      endHex += nib.toString(16);
    } else if (rem <= 0) {
      netHex += "0";
      endHex += "f";
    } else {
      var mask = (0xf << (4 - rem)) & 0xf;
      var inv = (~mask) & 0xf;
      netHex += (nib & mask).toString(16);
      endHex += (nib | inv).toString(16);
    }
  }
  return { networkHex: netHex, broadcastHex: endHex };
}

function parseIpOrCidr_(rawInput, optionalMask) {
  var raw = clean_(rawInput).replace(/\s+/g, " ");
  if (!raw) return null;

  var ipPart = raw;
  var maskPart = clean_(optionalMask);

  // Support "203.0.113.0 255.255.255.248" or "203.0.113.0 / 29"
  var slashIdx = raw.indexOf("/");
  if (slashIdx !== -1) {
    ipPart = clean_(raw.slice(0, slashIdx));
    maskPart = clean_(raw.slice(slashIdx + 1)) || maskPart;
  } else if (raw.indexOf(" ") !== -1) {
    var sp = raw.split(" ");
    if (sp.length >= 2 && parseIpv4ToUint32_(sp[0]) !== null) {
      ipPart = sp[0];
      maskPart = sp[1];
    }
  }

  // Try IPv4
  var v4 = parseIpv4ToUint32_(ipPart);
  if (v4 !== null) {
    var pLen = 32;
    var explicitPrefix = false;
    if (maskPart) {
      var parsedMask = ipv4MaskToPrefixLen_(maskPart);
      if (parsedMask === null) return null;
      pLen = parsedMask;
      explicitPrefix = true;
    }
    var mask = ipv4PrefixMask_(pLen);
    var netInt = (v4 & mask) >>> 0;
    var hostBits = 32 - pLen;
    var size = Math.pow(2, hostBits);
    var bcastInt = (netInt + size - 1) >>> 0;
    var usableHosts = pLen === 32 ? 1 : (pLen === 31 ? 2 : Math.max(0, size - 2));
    var firstUsable = pLen >= 31 ? uint32ToIpv4_(netInt) : uint32ToIpv4_((netInt + 1) >>> 0);
    var lastUsable = pLen >= 31 ? uint32ToIpv4_(bcastInt) : uint32ToIpv4_((bcastInt - 1) >>> 0);

    return {
      version: 4,
      ip: uint32ToIpv4_(v4),
      ipInt: v4,
      prefixLen: pLen,
      explicitPrefix: explicitPrefix,
      networkIp: uint32ToIpv4_(netInt),
      broadcastIp: uint32ToIpv4_(bcastInt),
      networkInt: String(netInt),
      broadcastInt: String(bcastInt),
      networkNum: netInt,
      broadcastNum: bcastInt,
      cidr: uint32ToIpv4_(netInt) + "/" + pLen,
      totalAddresses: size,
      usableHosts: usableHosts,
      firstUsable: firstUsable,
      lastUsable: lastUsable,
      isNetworkAddress: v4 === netInt,
      isHost: !explicitPrefix || pLen === 32
    };
  }

  // Try IPv6
  var v6Hex = parseIpv6ToHex_(ipPart);
  if (v6Hex !== null) {
    var p6 = 128;
    var explicit6 = false;
    if (maskPart) {
      if (!/^\d{1,3}$/.test(maskPart)) return null;
      p6 = parseInt(maskPart, 10);
      if (p6 < 0 || p6 > 128) return null;
      explicit6 = true;
    }
    var r6 = ipv6MaskRangeHex_(v6Hex, p6);
    var net6 = hexToIpv6Compact_(r6.networkHex);
    var bcast6 = hexToIpv6Compact_(r6.broadcastHex);
    return {
      version: 6,
      ip: hexToIpv6Compact_(v6Hex),
      ipInt: v6Hex,
      prefixLen: p6,
      explicitPrefix: explicit6,
      networkIp: net6,
      broadcastIp: bcast6,
      networkInt: r6.networkHex,
      broadcastInt: r6.broadcastHex,
      cidr: net6 + "/" + p6,
      totalAddresses: p6 >= 96 ? Math.pow(2, 128 - p6) : null,
      usableHosts: p6 >= 96 ? Math.pow(2, 128 - p6) : null,
      firstUsable: net6,
      lastUsable: bcast6,
      isNetworkAddress: v6Hex === r6.networkHex,
      isHost: !explicit6 || p6 === 128
    };
  }

  return null;
}

/**
 * Parse IPv4 range notation such as "203.0.113.10-203.0.113.14" or "203.0.113.10-14" or "203.0.113.10 s/d 14".
 */
function parseIpv4Range_(rawInput) {
  var s = clean_(rawInput);
  if (!s) return null;
  var m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s*(?:-|–|—|\bs\/d\b|\bsd\b|\bto\b)\s*(\d{1,3}(?:\.\d{1,3}){3}|\d{1,3})$/i);
  if (!m) return null;
  var startNum = parseIpv4ToUint32_(m[1]);
  if (startNum === null) return null;
  var endStr = m[2];
  if (/^\d{1,3}$/.test(endStr)) {
    var octs = m[1].split(".");
    octs[3] = endStr;
    endStr = octs.join(".");
  }
  var endNum = parseIpv4ToUint32_(endStr);
  if (endNum === null || endNum < startNum || (endNum - startNum) > 255) return null;

  var count = (endNum - startNum) + 1;
  // Check if exact CIDR block (/30 or wider, i.e., >= 4 addresses)
  var exactCidr = null;
  if (count >= 4 && (count & (count - 1)) === 0 && (startNum % count) === 0) {
    var hostBits = Math.round(Math.log(count) / Math.LN2);
    exactCidr = parseIpOrCidr_(uint32ToIpv4_(startNum) + "/" + (32 - hostBits));
  }
  var hosts = [];
  for (var n = startNum; n <= endNum; n++) {
    hosts.push(uint32ToIpv4_(n >>> 0));
  }
  return {
    startIp: uint32ToIpv4_(startNum),
    endIp: uint32ToIpv4_(endNum),
    startNum: startNum,
    endNum: endNum,
    count: count,
    exactCidr: exactCidr,
    hosts: hosts
  };
}

function ipKeyCompare_(ver, aKey, bKey) {
  if (Number(ver) === 6) {
    var sa = String(aKey || "");
    var sb = String(bKey || "");
    return sa < sb ? -1 : (sa > sb ? 1 : 0);
  }
  var na = Number(aKey);
  var nb = Number(bKey);
  return na < nb ? -1 : (na > nb ? 1 : 0);
}

function subnetContainsRange_(parentVer, parentStart, parentEnd, childVer, childStart, childEnd) {
  if (Number(parentVer) !== Number(childVer)) return false;
  return ipKeyCompare_(parentVer, parentStart, childStart) <= 0 &&
    ipKeyCompare_(parentVer, parentEnd, childEnd) >= 0;
}

function subnetOverlapsRange_(aVer, aStart, aEnd, bVer, bStart, bEnd) {
  if (Number(aVer) !== Number(bVer)) return false;
  return ipKeyCompare_(aVer, aStart, bEnd) <= 0 &&
    ipKeyCompare_(aVer, bStart, aEnd) <= 0;
}

function inferDefaultVrfForParsedIp_(parsed, roleHint) {
  var r = clean_(roleHint).toLowerCase();
  if (r.indexOf("mgmt") !== -1 || r.indexOf("management") !== -1 || r.indexOf("oob") !== -1) return "Management / OOB";
  if (r.indexOf("ptp") !== -1 || r.indexOf("backbone") !== -1 || r.indexOf("loopback") !== -1) return "Backbone PTP";
  if (r.indexOf("cgnat") !== -1 || r.indexOf("pppoe") !== -1 || r.indexOf("dynamic") !== -1) return "CGNAT / PPPoE Pool";

  if (parsed && parsed.version === 4) {
    var ip = parsed.networkNum !== undefined ? parsed.networkNum : parsed.ipInt;
    var a = (ip >>> 24) & 255;
    var b = (ip >>> 16) & 255;
    if (a === 100 && b >= 64 && b <= 127) return "CGNAT / PPPoE Pool";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return "Private / Internal";
    }
  }
  return "Global Public";
}

function isPrivateOrRfc1918Ipv4_(num) {
  var n = Number(num) >>> 0;
  var a = (n >>> 24) & 255;
  var b = (n >>> 16) & 255;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Find next aligned free IPv4 subnets of length `targetPrefixLen` inside `parentSubnet`
 * avoiding all child subnets and allocated host IPs.
 */
function findNextFreeIpv4Subnets_(parentSubnet, targetPrefixLen, siblingSubnets, assignedAddresses, limit) {
  var maxResults = Math.min(Math.max(Number(limit || 12), 1), 64);
  if (!parentSubnet || Number(parentSubnet.IP_VERSION) !== 4) return [];
  var parentPrefix = Number(parentSubnet.PREFIX_LEN);
  var target = Number(targetPrefixLen);
  if (isNaN(target) || target <= parentPrefix || target > 32) return [];
  // Guard huge scans (e.g. /8 carved into /32)
  if ((target - parentPrefix) > 14) return [];

  var pStart = Number(parentSubnet.NETWORK_INT) >>> 0;
  var pEnd = Number(parentSubnet.BROADCAST_INT) >>> 0;
  var blockSize = Math.pow(2, 32 - target);

  var occupied = [];
  (siblingSubnets || []).forEach(function(s) {
    if (clean_(s.SUBNET_ID) === clean_(parentSubnet.SUBNET_ID)) return;
    if (Number(s.IP_VERSION) !== 4) return;
    if (clean_(s.VRF) !== clean_(parentSubnet.VRF)) return;
    var sStart = Number(s.NETWORK_INT) >>> 0;
    var sEnd = Number(s.BROADCAST_INT) >>> 0;
    if (sStart <= pEnd && sEnd >= pStart && Number(s.PREFIX_LEN) > parentPrefix) {
      occupied.push([sStart, sEnd]);
    }
  });
  (assignedAddresses || []).forEach(function(a) {
    if (Number(a.IP_VERSION) !== 4) return;
    if (clean_(a.VRF) !== clean_(parentSubnet.VRF)) return;
    if (clean_(a.STATUS) === "Available") return;
    var ipN = Number(a.IP_INT) >>> 0;
    if (ipN >= pStart && ipN <= pEnd) {
      occupied.push([ipN, ipN]);
    }
  });
  var gwStr = clean_(parentSubnet.GATEWAY);
  if (target === 32 && gwStr) {
    var gwP = parseIpOrCidr_(gwStr);
    if (gwP && gwP.version === 4 && gwP.ipInt >= pStart && gwP.ipInt <= pEnd) {
      occupied.push([gwP.ipInt >>> 0, gwP.ipInt >>> 0]);
    }
  }

  var free = [];
  for (var cur = pStart; cur <= pEnd; cur += blockSize) {
    var candStart = cur >>> 0;
    var candEnd = (cur + blockSize - 1) >>> 0;
    if (candEnd > pEnd) break;
    // Never hand out parent's Network ID or Broadcast as a standalone /32 host
    if (target === 32 && parentPrefix <= 30 && (candStart === pStart || candStart === pEnd)) {
      if (cur + blockSize > 0xffffffff) break;
      continue;
    }
    var collides = false;
    for (var i = 0; i < occupied.length; i++) {
      if (candStart <= occupied[i][1] && occupied[i][0] <= candEnd) {
        collides = true;
        break;
      }
    }
    if (!collides) {
      var parsed = parseIpOrCidr_(uint32ToIpv4_(candStart) + "/" + target);
      if (parsed) {
        free.push({
          cidr: parsed.cidr,
          networkIp: parsed.networkIp,
          broadcastIp: parsed.broadcastIp,
          firstUsable: parsed.firstUsable,
          lastUsable: parsed.lastUsable,
          usableHosts: parsed.usableHosts,
          totalAddresses: parsed.totalAddresses
        });
        if (free.length >= maxResults) break;
      }
    }
    if (cur + blockSize > 0xffffffff) break;
  }
  return free;
}

/**************** SMART CIS CUSTOMER MATCHER & RECONCILER ****************/

function cleanIpamClientNameForMatch_(rawName) {
  var s = clean_(rawName).toLowerCase();
  if (!s) return "";
  s = s.replace(/\([^)]*\)/g, " ");
  s = s.replace(/\b\d+\s*(?:mbps|gbps|kbps|m|g)\b/gi, " ");
  s = s.replace(/\b(pt|cv|ud|tbk|persero|yayasan|koperasi|perum|perusda|rs|rsud|rsu|hotel|klinik|universitas|univ|smk|sma|smp|sd|dinas|pemkab|pemkot|pemprov|kantor|bank|bpr)\b\.?/gi, " ");
  s = s.replace(/\b(dia|dedicated|broadband|localloop|local\s*loop|metro[\s-]*e|metro|internet|inet|bgp|ix|iix|ip\s*public|ip\s*publik|static|backup|main|primary|secondary|site|cabang|branch|ho|head\s*office|kantor\s*pusat)\b/gi, " ");
  return s.replace(/[^a-z0-9]+/g, " ").trim();
}

function levenshteinDistanceBounded_(a, b, maxDist) {
  if (a === b) return 0;
  var la = a.length, lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  var prev = [];
  for (var j = 0; j <= lb; j++) prev[j] = j;
  for (var i = 1; i <= la; i++) {
    var curr = [i];
    var rowMin = i;
    for (var k = 1; k <= lb; k++) {
      var cost = a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1;
      var val = Math.min(prev[k] + 1, curr[k - 1] + 1, prev[k - 1] + cost);
      curr[k] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = curr;
  }
  return prev[lb];
}

function prepareIpamNameForMatch_(rawName) {
  var r = clean_(rawName);
  if (!r) return { raw: "", normKey: "", clean: "", compact: "", tokens: [] };
  var normKey = typeof normalizeCompanyKey_ === "function"
    ? normalizeCompanyKey_(r)
    : r.toLowerCase().replace(/[^a-z0-9]/g, "");
  var cl = cleanIpamClientNameForMatch_(r);
  var compact = cl.replace(/\s+/g, "");
  var tokens = cl ? cl.split(/\s+/).filter(function(w) { return w.length >= 2; }) : [];
  return { raw: r, normKey: normKey, clean: cl, compact: compact, tokens: tokens };
}

function scorePreparedIpamNames_(prepA, prepB) {
  if (!prepA.raw || !prepB.raw) return 0;
  if (prepA.normKey && prepB.normKey && prepA.normKey === prepB.normKey) return 100;
  var compactA = prepA.compact;
  var compactB = prepB.compact;
  if (compactA && compactB && compactA === compactB) return 96;

  // Typo tolerance on compact core name
  if (compactA.length >= 6 && compactB.length >= 6) {
    var maxEdit = compactA.length >= 10 ? 2 : 1;
    var dist = levenshteinDistanceBounded_(compactA, compactB, maxEdit);
    if (dist <= maxEdit) return dist === 1 ? 90 : 84;
  }

  // Containment check
  if (compactA.length >= 5 && compactB.length >= 5) {
    if (compactA.indexOf(compactB) !== -1 || compactB.indexOf(compactA) !== -1) {
      var lenRatio = Math.min(compactA.length, compactB.length) / Math.max(compactA.length, compactB.length);
      return lenRatio >= 0.72 ? 86 : 76;
    }
  }

  // Token overlap (Jaccard + recall)
  var tokA = prepA.tokens;
  var tokB = prepB.tokens;
  if (tokA.length && tokB.length) {
    var setB = {};
    for (var bi = 0; bi < tokB.length; bi++) setB[tokB[bi]] = true;
    var shared = 0;
    for (var ai = 0; ai < tokA.length; ai++) {
      if (setB[tokA[ai]]) shared++;
    }
    if (shared > 0) {
      var minLen = Math.min(tokA.length, tokB.length);
      var maxLen = Math.max(tokA.length, tokB.length);
      if (shared === maxLen) return 92;
      if (shared === minLen && shared >= 2) return 85;
      var ratio = shared / maxLen;
      if (shared >= 2 && ratio >= 0.6) return 78;
      if (shared >= 2 && ratio >= 0.45) return 66;
      if (shared === 1 && minLen === 1 && tokA[0].length >= 5) return 68;
      if (ratio >= 0.5) return 60;
    }
  }

  if (typeof computeCompanyMatchScore_ === "function") {
    return computeCompanyMatchScore_(prepA.raw, prepB.raw);
  }
  return 0;
}

function computeIpamClientScore_(rawClientName, cisName) {
  return scorePreparedIpamNames_(prepareIpamNameForMatch_(rawClientName), prepareIpamNameForMatch_(cisName));
}

function extractIpsFromFreeText_(text) {
  var s = String(text || "");
  if (!s) return [];
  var found = [];
  var seen = {};
  var re = /\b((?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?)\b/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var parsed = parseIpOrCidr_(m[1]);
    if (parsed && !seen[parsed.cidr]) {
      seen[parsed.cidr] = true;
      found.push(parsed);
    }
  }
  return found;
}

function buildIpamCisCustomerIndex_() {
  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var sites = readObjects_(DB.SITES).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var conns = readObjects_(DB.CONNECTIONS).filter(function(x) { return !isTrue_(x.IS_DELETED); });
  var dcs = readObjects_(DB.DC);
  var dcMap = {};
  dcs.forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var sitesByCust = {};
  sites.forEach(function(s) {
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid) return;
    if (!sitesByCust[cid]) sitesByCust[cid] = [];
    sitesByCust[cid].push(s);
  });

  var connsByCust = {};
  conns.forEach(function(x) {
    var cid = clean_(x.CUSTOMER_ID);
    if (!cid) return;
    if (!connsByCust[cid]) connsByCust[cid] = [];
    connsByCust[cid].push(x);
  });

  var ipIndex = {}; // exact ip or cidr -> { customerId, siteRecordId, label }
  var entries = [];
  var byId = {};
  var byIdCode = {};
  var byNormKey = {};
  var byCompact = {};
  var tokenIndex = {};
  var edgeIndex = {};

  var addPosting_ = function(map, key, idx) {
    if (!key) return;
    var arr = map[key];
    if (!arr) { map[key] = [idx]; return; }
    if (arr[arr.length - 1] !== idx) arr.push(idx);
  };

  customers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var cSites = sitesByCust[cid] || [];
    var cConns = connsByCust[cid] || [];
    var ext = typeof parseExtendedFieldsSafe_ === "function" ? parseExtendedFieldsSafe_(c) : {};

    var names = [];
    [c.CUSTOMER_NAME, c.COMPANY_NAME, c.SITE_NAME, ext.PERUSAHAAN, ext.NAMA_PELANGGAN].forEach(function(n) {
      var cn = clean_(n);
      if (cn && names.indexOf(cn) === -1) names.push(cn);
    });
    cSites.forEach(function(st) {
      [st.COMPANY_NAME, st.SITE_NAME, st.TECH_CLIENT_NAME].forEach(function(n) {
        var cn = clean_(n);
        if (cn && names.indexOf(cn) === -1) names.push(cn);
      });
    });

    var idCodes = {};
    [c.CUSTOMER_ID, c.ID_PELANGGAN, ext.ID_PELANGGAN, ext.NO_FB].forEach(function(code) {
      var up = clean_(code).toUpperCase();
      if (up) idCodes[up] = true;
    });
    cSites.forEach(function(st) {
      [st.EXTERNAL_CUSTOMER_ID, st.NO_FB].forEach(function(code) {
        var up = clean_(code).toUpperCase();
        if (up) idCodes[up] = true;
      });
    });

    // Index existing IPs from customer & sites
    var custIps = extractIpsFromFreeText_([c.IP_ADDRESS, ext.IP_ADDRESS, ext.IP_PUBLIC, ext.IP_PUBLIK].join(" "));
    custIps.forEach(function(p) {
      if (!ipIndex[p.ip]) ipIndex[p.ip] = { customerId: cid, siteRecordId: "", customerName: clean_(c.CUSTOMER_NAME) };
      if (!ipIndex[p.cidr]) ipIndex[p.cidr] = { customerId: cid, siteRecordId: "", customerName: clean_(c.CUSTOMER_NAME) };
    });
    cSites.forEach(function(st) {
      var stIps = extractIpsFromFreeText_([st.IP_ADDRESS, st.ADDITIONAL_IP].join(" "));
      stIps.forEach(function(p) {
        ipIndex[p.ip] = { customerId: cid, siteRecordId: clean_(st.SITE_RECORD_ID), customerName: clean_(c.CUSTOMER_NAME), siteName: clean_(st.SITE_NAME) };
        ipIndex[p.cidr] = { customerId: cid, siteRecordId: clean_(st.SITE_RECORD_ID), customerName: clean_(c.CUSTOMER_NAME), siteName: clean_(st.SITE_NAME) };
      });
    });

    var preparedNames = names.map(prepareIpamNameForMatch_);
    var entryIdx = entries.length;
    var entry = {
      customerId: cid,
      customerName: clean_(c.CUSTOMER_NAME),
      companyName: clean_(c.COMPANY_NAME),
      customerStatus: clean_(c.CUSTOMER_STATUS) || "Active",
      customerType: clean_(c.CUSTOMER_TYPE),
      city: clean_(c.CITY),
      names: names,
      preparedNames: preparedNames,
      idCodes: idCodes,
      sites: cSites,
      connections: cConns,
      isInactive: IPAM_INACTIVE_CUST_STATUS_RE_.test(clean_(c.CUSTOMER_STATUS))
    };
    entries.push(entry);
    byId[cid] = entry;

    Object.keys(idCodes).forEach(function(up) { addPosting_(byIdCode, up, entryIdx); });
    preparedNames.forEach(function(pn) {
      if (pn.normKey) addPosting_(byNormKey, pn.normKey, entryIdx);
      if (pn.compact) {
        addPosting_(byCompact, pn.compact, entryIdx);
        if (pn.compact.length >= 6) {
          addPosting_(edgeIndex, "cp:" + pn.compact.slice(0, 4), entryIdx);
          addPosting_(edgeIndex, "cs:" + pn.compact.slice(-4), entryIdx);
        }
      }
      for (var ti = 0; ti < pn.tokens.length; ti++) {
        var tok = pn.tokens[ti];
        addPosting_(tokenIndex, tok, entryIdx);
        if (tok.length >= 5) {
          addPosting_(edgeIndex, "tp:" + tok.slice(0, 3), entryIdx);
          addPosting_(edgeIndex, "ts:" + tok.slice(-3), entryIdx);
        }
      }
    });
  });

  return {
    entries: entries,
    byId: byId,
    ipIndex: ipIndex,
    dcMap: dcMap,
    byIdCode: byIdCode,
    byNormKey: byNormKey,
    byCompact: byCompact,
    tokenIndex: tokenIndex,
    edgeIndex: edgeIndex
  };
}

function classifyNonCustomerLabel_(rawClientName, roleHint, statusHint) {
  var raw = clean_(rawClientName);
  var role = clean_(roleHint).toLowerCase();
  var st = clean_(statusHint).toLowerCase();
  if (st === "free" || st === "available" || st === "kosong") {
    return { kind: "Free", note: "Status kosong / tersedia" };
  }
  if (!raw) {
    if (role === "aggregate" || role === "pop pool" || role === "dynamic pool" || role === "management" || role === "ptp link" || role === "loopback" || role === "reserved") {
      return { kind: "Infrastructure", note: "Blok infrastruktur (" + clean_(roleHint) + ")" };
    }
    return { kind: "Free", note: "Belum dialokasikan" };
  }
  if (IPAM_FREE_KEYWORDS_RE_.test(raw)) {
    return { kind: "Free", note: "Label kosong / tersedia" };
  }
  if (IPAM_INFRA_KEYWORDS_RE_.test(raw) && !/\b(pt|cv|ud|tbk|bank|rs|hotel|yayasan|koperasi|universitas|dinas|pemkot|pemkab)\b/i.test(raw)) {
    return { kind: "Infrastructure", note: "Terdeteksi infrastruktur jaringan" };
  }
  return null;
}

function matchIpamClientToCis_(rawClientName, parsedIp, cisIndex, roleHint, statusHint) {
  var raw = clean_(rawClientName);
  var nonCust = classifyNonCustomerLabel_(raw, roleHint, statusHint);
  if (nonCust) {
    return {
      matchStatus: nonCust.kind,
      matchScore: 0,
      matchNote: nonCust.note,
      customerId: "",
      siteRecordId: "",
      candidates: []
    };
  }

  // 1. Check direct IP hit in existing CIS records
  if (parsedIp && cisIndex.ipIndex) {
    var ipHit = cisIndex.ipIndex[parsedIp.cidr] || cisIndex.ipIndex[parsedIp.ip];
    if (ipHit && (!raw || computeIpamClientScore_(raw, ipHit.customerName) >= 45)) {
      return {
        matchStatus: "Matched",
        matchScore: 100,
        matchNote: "Cocok langsung via IP existing CIS (" + ipHit.customerName + ")",
        customerId: ipHit.customerId,
        siteRecordId: ipHit.siteRecordId || "",
        candidates: [{
          customerId: ipHit.customerId,
          customerName: ipHit.customerName,
          customerStatus: (cisIndex.byId[ipHit.customerId] || {}).customerStatus || "Active",
          score: 100,
          reason: "IP cocok langsung di CIS"
        }]
      };
    }
  }

  var rawUp = raw.toUpperCase();
  var prepA = prepareIpamNameForMatch_(raw);
  var candidateIdxSet = {};
  var candidateIdxs = [];
  var collectFrom_ = function(arr, cap) {
    if (!arr || !arr.length) return;
    if (cap && arr.length > cap) return;
    for (var k = 0; k < arr.length; k++) {
      var idx = arr[k];
      if (!candidateIdxSet[idx]) {
        candidateIdxSet[idx] = true;
        candidateIdxs.push(idx);
      }
    }
  };

  // O(1) exact ID / normalized key / compact core hits first
  if (cisIndex.byIdCode && cisIndex.byIdCode[rawUp]) {
    collectFrom_(cisIndex.byIdCode[rawUp]);
  }
  if (!candidateIdxs.length && cisIndex.byNormKey && prepA.normKey && cisIndex.byNormKey[prepA.normKey]) {
    collectFrom_(cisIndex.byNormKey[prepA.normKey]);
  }
  if (!candidateIdxs.length && cisIndex.byCompact && prepA.compact && cisIndex.byCompact[prepA.compact]) {
    collectFrom_(cisIndex.byCompact[prepA.compact]);
  }

  // Gather fuzzy candidates via inverted token & prefix/suffix n-gram index (instead of O(N) full scan)
  if (!candidateIdxs.length) {
    for (var ti = 0; ti < prepA.tokens.length; ti++) {
      var tok = prepA.tokens[ti];
      if (cisIndex.tokenIndex) collectFrom_(cisIndex.tokenIndex[tok], 350);
      if (tok.length >= 5 && cisIndex.edgeIndex) {
        collectFrom_(cisIndex.edgeIndex["tp:" + tok.slice(0, 3)], 160);
        collectFrom_(cisIndex.edgeIndex["ts:" + tok.slice(-3)], 160);
      }
    }
    if (prepA.compact.length >= 6 && cisIndex.edgeIndex) {
      collectFrom_(cisIndex.edgeIndex["cp:" + prepA.compact.slice(0, 4)], 160);
      collectFrom_(cisIndex.edgeIndex["cs:" + prepA.compact.slice(-4)], 160);
    }
    // Small-table fallback: if index wasn't built or DB is tiny (< 80 customers), scan all
    if (!candidateIdxs.length && cisIndex.entries.length <= 80) {
      for (var fi = 0; fi < cisIndex.entries.length; fi++) candidateIdxs.push(fi);
    }
  }

  var scored = [];
  for (var ci = 0; ci < candidateIdxs.length; ci++) {
    var ent = cisIndex.entries[candidateIdxs[ci]];
    var best = 0;
    var bestField = "";
    if (ent.idCodes[rawUp]) {
      best = 100;
      bestField = "ID Pelanggan / No.FB";
    } else {
      var pNames = ent.preparedNames || ent.names.map(prepareIpamNameForMatch_);
      for (var n = 0; n < pNames.length; n++) {
        var sc = scorePreparedIpamNames_(prepA, pNames[n]);
        if (sc > best) {
          best = sc;
          bestField = pNames[n].raw;
          if (best === 100) break;
        }
      }
    }
    if (best >= 50) {
      // Bonus if IP also matches this exact customer
      if (parsedIp && cisIndex.ipIndex && (
        (cisIndex.ipIndex[parsedIp.ip] && cisIndex.ipIndex[parsedIp.ip].customerId === ent.customerId) ||
        (cisIndex.ipIndex[parsedIp.cidr] && cisIndex.ipIndex[parsedIp.cidr].customerId === ent.customerId)
      )) {
        best = Math.min(100, best + 15);
      }
      scored.push({
        customerId: ent.customerId,
        customerName: ent.customerName,
        companyName: ent.companyName,
        customerStatus: ent.customerStatus,
        score: best,
        reason: best === 100 ? "Exact match (" + bestField + ")" : "Mirip '" + bestField + "' (" + best + "%)"
      });
    }
  }

  scored.sort(function(a, b) {
    if (b.score !== a.score) return b.score - a.score;
    // Prefer Active customers over Inactive on tie
    var aAct = IPAM_INACTIVE_CUST_STATUS_RE_.test(a.customerStatus) ? 1 : 0;
    var bAct = IPAM_INACTIVE_CUST_STATUS_RE_.test(b.customerStatus) ? 1 : 0;
    return aAct - bAct;
  });

  var top = scored.slice(0, 3);
  if (top.length > 0 && top[0].score >= 85) {
    return {
      matchStatus: "Matched",
      matchScore: top[0].score,
      matchNote: top[0].reason,
      customerId: top[0].customerId,
      siteRecordId: "",
      candidates: top
    };
  }
  if (top.length > 0 && top[0].score >= 55) {
    return {
      matchStatus: "Review",
      matchScore: top[0].score,
      matchNote: "Kandidat CIS: " + top[0].customerName + " (" + top[0].score + "%) — perlu konfirmasi",
      customerId: "",
      siteRecordId: "",
      candidates: top
    };
  }

  return {
    matchStatus: "Unmatched",
    matchScore: 0,
    matchNote: "Belum ditemukan pelanggan cocok di CIS",
    customerId: "",
    siteRecordId: "",
    candidates: []
  };
}

/**************** SUBNET HIERARCHY & UTILIZATION HELPERS ****************/

function findTightestParentSubnet_(parsed, vrf, subnets, excludeSubnetId) {
  var best = null;
  var bestPrefix = -1;
  (subnets || []).forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    if (excludeSubnetId && clean_(s.SUBNET_ID) === clean_(excludeSubnetId)) return;
    if (clean_(s.VRF) !== clean_(vrf)) return;
    if (Number(s.IP_VERSION) !== parsed.version) return;
    var sPref = Number(s.PREFIX_LEN);
    if (sPref >= parsed.prefixLen) return;
    if (subnetContainsRange_(s.IP_VERSION, s.NETWORK_INT, s.BROADCAST_INT, parsed.version, parsed.networkInt, parsed.broadcastInt)) {
      if (sPref > bestPrefix) {
        bestPrefix = sPref;
        best = s;
      }
    }
  });
  return best;
}

function findTightestSubnetForIp_(parsedIp, vrf, subnets) {
  var best = null;
  var bestPrefix = -1;
  (subnets || []).forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    if (vrf && clean_(s.VRF) !== clean_(vrf)) return;
    if (Number(s.IP_VERSION) !== parsedIp.version) return;
    if (subnetContainsRange_(s.IP_VERSION, s.NETWORK_INT, s.BROADCAST_INT, parsedIp.version, parsedIp.ipInt, parsedIp.ipInt)) {
      var sPref = Number(s.PREFIX_LEN);
      if (sPref > bestPrefix) {
        bestPrefix = sPref;
        best = s;
      }
    }
  });
  return best;
}

function computeSubnetUtilization_(subnet, allSubnets, allAddresses) {
  var ver = Number(subnet.IP_VERSION);
  var pLen = Number(subnet.PREFIX_LEN);
  var sStart = subnet.NETWORK_INT;
  var sEnd = subnet.BROADCAST_INT;
  var vrf = clean_(subnet.VRF);

  var childSubnets = allSubnets.filter(function(c) {
    return !isTrue_(c.IS_DELETED) &&
      clean_(c.SUBNET_ID) !== clean_(subnet.SUBNET_ID) &&
      clean_(c.VRF) === vrf &&
      Number(c.IP_VERSION) === ver &&
      Number(c.PREFIX_LEN) > pLen &&
      subnetContainsRange_(ver, sStart, sEnd, c.IP_VERSION, c.NETWORK_INT, c.BROADCAST_INT);
  });

  // Direct children only for tree display
  var directChildren = childSubnets.filter(function(c) {
    return clean_(c.PARENT_SUBNET_ID) === clean_(subnet.SUBNET_ID);
  });

  var insideAddrs = allAddresses.filter(function(a) {
    return !isTrue_(a.IS_DELETED) &&
      clean_(a.VRF) === vrf &&
      Number(a.IP_VERSION) === ver &&
      clean_(a.STATUS) !== "Available" &&
      subnetContainsRange_(ver, sStart, sEnd, a.IP_VERSION, a.IP_INT, a.IP_INT);
  });

  if (ver === 4) {
    var total = Math.pow(2, 32 - pLen);
    var usable = pLen === 32 ? 1 : (pLen === 31 ? 2 : Math.max(1, total - 2));
    // Calculate non-overlapping covered IP count by merging child intervals + individual host intervals
    var intervals = [];
    childSubnets.forEach(function(c) {
      if (clean_(c.STATUS) === "Free") return;
      intervals.push([Number(c.NETWORK_INT), Number(c.BROADCAST_INT)]);
    });
    insideAddrs.forEach(function(a) {
      var n = Number(a.IP_INT);
      intervals.push([n, n]);
    });

    var usedCount = 0;
    if (intervals.length > 0) {
      intervals.sort(function(x, y) { return x[0] - y[0]; });
      var curS = intervals[0][0], curE = intervals[0][1];
      for (var i = 1; i < intervals.length; i++) {
        if (intervals[i][0] <= curE + 1) {
          if (intervals[i][1] > curE) curE = intervals[i][1];
        } else {
          usedCount += (curE - curS + 1);
          curS = intervals[i][0];
          curE = intervals[i][1];
        }
      }
      usedCount += (curE - curS + 1);
    }

    // If the subnet itself is directly assigned to a customer (e.g., /29 or /30 DIA block) with no child records
    var directAssigned = !!clean_(subnet.CUSTOMER_ID) || (clean_(subnet.RAW_CLIENT_NAME) && clean_(subnet.MATCH_STATUS) !== "Free" && clean_(subnet.ROLE) === "Customer Static");
    if (directAssigned && usedCount === 0 && clean_(subnet.STATUS) !== "Free") {
      usedCount = usable;
    }

    var denom = childSubnets.length > 0 ? total : usable;
    var pct = denom > 0 ? Math.min(100, Math.round((usedCount / denom) * 100)) : 0;
    return {
      totalAddresses: total,
      usableHosts: usable,
      usedCount: usedCount,
      freeCount: Math.max(0, denom - usedCount),
      utilizationPct: pct,
      childCount: directChildren.length,
      hostCount: insideAddrs.length
    };
  }

  return {
    totalAddresses: null,
    usableHosts: null,
    usedCount: insideAddrs.length + directChildren.length,
    freeCount: null,
    utilizationPct: clean_(subnet.CUSTOMER_ID) ? 100 : (directChildren.length > 0 || insideAddrs.length > 0 ? Math.min(100, (directChildren.length + insideAddrs.length) * 5) : 0),
    childCount: directChildren.length,
    hostCount: insideAddrs.length
  };
}

function getNextIpamId_(sheetName, idCol, prefix) {
  var rows = readObjects_(sheetName);
  var maxN = 0;
  var re = new RegExp("^" + prefix + "-(\\d+)$", "i");
  rows.forEach(function(r) {
    var m = clean_(r[idCol]).match(re);
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  });
  var seq = String(maxN + 1);
  while (seq.length < 4) seq = "0" + seq;
  return prefix + "-" + seq;
}

function ensureIpamTablesReady_() {
  var ss = getDatabase_();
  var need = false;
  if (!ss.getSheetByName(DB.IPAM_SUBNETS) || !ss.getSheetByName(DB.IPAM_ADDRESSES)) {
    need = true;
  }
  if (need) {
    setupDatabase();
  }
}

function updateRowById_(sheetName, idCol, idVal, patch) {
  var existing = findById_(sheetName, idCol, idVal);
  if (!existing || !existing._row) return false;
  var merged = Object.assign({}, existing, patch || {});
  delete merged._row;
  writeObject_(sheetName, existing._row, merged);
  return true;
}

/**************** OVERVIEW, AUDIT & CUSTOMER INTEGRATION ****************/

function getCustomerIpamAllocations_(customerId) {
  var cid = clean_(customerId);
  if (!cid) return { subnets: [], addresses: [], totalCount: 0 };
  ensureIpamTablesReady_();
  var dcs = readObjects_(DB.DC);
  var dcMap = {};
  dcs.forEach(function(d) { dcMap[clean_(d.DC_ID)] = clean_(d.DC_CODE || d.DC_NAME); });

  var subnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) {
    return !isTrue_(s.IS_DELETED) && clean_(s.CUSTOMER_ID) === cid;
  }).map(function(s) {
    var o = toClientObject_(s);
    o.DC_LABEL = dcMap[clean_(s.DC_ID)] || clean_(s.DC_ID);
    return o;
  });

  var subnetMap = {};
  readObjects_(DB.IPAM_SUBNETS).forEach(function(s) {
    if (!isTrue_(s.IS_DELETED)) subnetMap[clean_(s.SUBNET_ID)] = s;
  });

  var addresses = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) {
    return !isTrue_(a.IS_DELETED) && clean_(a.CUSTOMER_ID) === cid;
  }).map(function(a) {
    var o = toClientObject_(a);
    var par = subnetMap[clean_(a.SUBNET_ID)];
    o.SUBNET_CIDR = par ? clean_(par.CIDR) : "";
    o.DC_LABEL = dcMap[clean_(a.DC_ID)] || (par ? (dcMap[clean_(par.DC_ID)] || "") : "");
    return o;
  });

  return {
    subnets: subnets,
    addresses: addresses,
    totalCount: subnets.length + addresses.length
  };
}

function apiGetIpamOverview(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  filters = filters || {};

  var rawSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var rawAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var cisIndex = buildIpamCisCustomerIndex_();
  var switches = readObjects_(DB.SWITCH);
  var swMap = {};
  switches.forEach(function(sw) { swMap[clean_(sw.SWITCH_ID)] = sw; });

  var subnetById = {};
  rawSubnets.forEach(function(s) { subnetById[clean_(s.SUBNET_ID)] = s; });

  // Compute hierarchy depth
  function getDepth_(s) {
    var d = 0;
    var cur = clean_(s.PARENT_SUBNET_ID);
    var seen = {};
    while (cur && subnetById[cur] && !seen[cur] && d < 8) {
      seen[cur] = true;
      d++;
      cur = clean_(subnetById[cur].PARENT_SUBNET_ID);
    }
    return d;
  }

  var vrfSet = {};
  IPAM_DEFAULT_VRFS.forEach(function(v) { vrfSet[v] = true; });

  var zombieItems = [];
  var quarantineItems = [];
  var reconciliationQueue = [];
  var highUtilSubnets = [];
  var conflictItems = [];
  var liveAuditItems = [];
  var canManage = !!auth.permissions["ipam:manage"];
  var canViewMgmt = !!auth.permissions["sensitive:view_mgmt_ip"];
  var hideCoreSegments = !canManage && !canViewMgmt;
  var regionSet = {};

  // Fast VRF + IPv4 /24-bucketed lookup for utilization & cached fuzzy candidates (critical when CIS has 3,500+ customers & 3,000+ IPs)
  var subnetsByVrfVer = {};
  var subnetsByVrfSlash24 = {};
  rawSubnets.forEach(function(s) {
    var k = clean_(s.VRF) + "|" + Number(s.IP_VERSION);
    if (!subnetsByVrfVer[k]) subnetsByVrfVer[k] = [];
    subnetsByVrfVer[k].push(s);
    if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) >= 24) {
      var b24 = clean_(s.VRF) + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0);
      if (!subnetsByVrfSlash24[b24]) subnetsByVrfSlash24[b24] = [];
      subnetsByVrfSlash24[b24].push(s);
    }
  });
  var addrsByVrfVer = {};
  var addrsByVrfSlash24 = {};
  rawAddrs.forEach(function(a) {
    var k = clean_(a.VRF) + "|" + Number(a.IP_VERSION);
    if (!addrsByVrfVer[k]) addrsByVrfVer[k] = [];
    addrsByVrfVer[k].push(a);
    if (Number(a.IP_VERSION) === 4) {
      var b24 = clean_(a.VRF) + "|" + ((Number(a.IP_INT) >>> 8) >>> 0);
      if (!addrsByVrfSlash24[b24]) addrsByVrfSlash24[b24] = [];
      addrsByVrfSlash24[b24].push(a);
    }
  });
  var overviewMatchCache = {};
  var cachedCandidatesFor_ = function(rawName, roleHint, statusHint) {
    var key = clean_(rawName).toLowerCase() + "|" + clean_(roleHint).toLowerCase();
    if (!overviewMatchCache.hasOwnProperty(key)) {
      if (Object.keys(overviewMatchCache).length >= 120) {
        overviewMatchCache[key] = { matchScore: 0, matchNote: "", candidates: [] };
      } else {
        overviewMatchCache[key] = matchIpamClientToCis_(rawName, null, cisIndex, roleHint, statusHint);
      }
    }
    return overviewMatchCache[key];
  };

  var entityCounts = { ALL: { slash24: 0, subnets: 0, usable: 0, used: 0 } };
  IPAM_ENTITIES.forEach(function(e) { entityCounts[e.code] = { slash24: 0, subnets: 0, usable: 0, used: 0 }; });

  var enrichedSubnets = [];
  rawSubnets.forEach(function(s) {
    var obj = toClientObject_(s);
    var parsedSub = parseIpOrCidr_(s.CIDR);
    var entMeta = inferIpamEntityAndTags_(
      parsedSub, s.VRF, s.ROLE,
      [s.SUBNET_NAME, s.RAW_CLIENT_NAME, s.NOTES].join(" "),
      s.OWNER_ENTITY, s.TENANT_ENTITY, s.TAGS
    );
    obj.OWNER_ENTITY = entMeta.ownerEntity;
    obj.TENANT_ENTITY = entMeta.tenantEntity;
    obj.IS_CROSS_ENTITY = obj.OWNER_ENTITY !== obj.TENANT_ENTITY;
    obj.TAGS = entMeta.tags;
    if (hideCoreSegments && isIpamCoreRestricted_(obj, true)) return;

    if (clean_(obj.VRF)) vrfSet[clean_(obj.VRF)] = true;
    var bvKey = clean_(s.VRF) + "|" + Number(s.IP_VERSION);
    var sPool = (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) >= 24)
      ? (subnetsByVrfSlash24[clean_(s.VRF) + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0)] || [])
      : (subnetsByVrfVer[bvKey] || []);
    var aPool = (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) >= 24)
      ? (addrsByVrfSlash24[clean_(s.VRF) + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0)] || [])
      : (addrsByVrfVer[bvKey] || []);
    var util = computeSubnetUtilization_(s, sPool, aPool);
    obj.UTIL = util;
    obj.CAPACITY_LEVEL = util.utilizationPct >= 90 ? "critical" : (util.utilizationPct >= 80 ? "warning" : "ok");
    obj.DEPTH = getDepth_(s);
    obj.DC_LABEL = cisIndex.dcMap[clean_(s.DC_ID)] ? clean_(cisIndex.dcMap[clean_(s.DC_ID)].DC_CODE || cisIndex.dcMap[clean_(s.DC_ID)].DC_NAME) : clean_(s.DC_ID);
    obj.REGION_CODE = clean_(s.REGION_CODE) || extractIpamRegionCode_(s.SUBNET_NAME + " " + s.NOTES, obj.DC_LABEL);
    if (obj.REGION_CODE) regionSet[obj.REGION_CODE] = true;

    var cust = cisIndex.byId[clean_(s.CUSTOMER_ID)] || null;
    obj.CUSTOMER_NAME = cust ? cust.customerName : "";
    obj.CUSTOMER_STATUS = cust ? cust.customerStatus : "";
    obj.CUSTOMER_TYPE = cust ? cust.customerType : "";
    obj.IS_QUARANTINE = clean_(s.STATUS) === "Quarantine";
    obj.IS_ZOMBIE = !!(cust && cust.isInactive && clean_(s.STATUS) !== "Free" && clean_(s.STATUS) !== "Available" && clean_(s.STATUS) !== "Deprecated");

    // Aggregate entity counters (based on /24 blocks so parent/child don't double-count)
    var ec = entityCounts[obj.OWNER_ENTITY] || entityCounts.CIFO;
    ec.subnets++;
    entityCounts.ALL.subnets++;
    if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) === 24) {
      ec.slash24++;
      ec.usable += (util.usableHosts || 254);
      ec.used += Math.min(util.usableHosts || 254, util.usedCount || 0);
      entityCounts.ALL.slash24++;
      entityCounts.ALL.usable += (util.usableHosts || 254);
      entityCounts.ALL.used += Math.min(util.usableHosts || 254, util.usedCount || 0);
    }

    if (obj.IS_QUARANTINE) {
      quarantineItems.push({
        recordType: "SUBNET",
        recordId: obj.SUBNET_ID,
        ipOrCidr: obj.CIDR,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        tenantEntity: obj.TENANT_ENTITY,
        customerId: obj.CUSTOMER_ID,
        customerName: obj.CUSTOMER_NAME || obj.RAW_CLIENT_NAME,
        customerStatus: obj.CUSTOMER_STATUS || "Terminated",
        quarantineUntil: clean_(s.QUARANTINE_UNTIL),
        ticketNo: clean_(s.TICKET_NO),
        reason: clean_(s.MATCH_NOTE) || "Status Quarantine — menunggu verifikasi router & Reclaim"
      });
    }
    if (obj.IS_ZOMBIE) {
      zombieItems.push({
        recordType: "SUBNET",
        recordId: obj.SUBNET_ID,
        ipOrCidr: obj.CIDR,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        customerId: cust.customerId,
        customerName: cust.customerName,
        customerStatus: cust.customerStatus,
        rawClientName: obj.RAW_CLIENT_NAME,
        dcLabel: obj.DC_LABEL,
        status: obj.STATUS,
        quarantineUntil: clean_(s.QUARANTINE_UNTIL),
        reason: "Subnet masih terikat ke pelanggan berstatus " + cust.customerStatus
      });
    }
    if (util.utilizationPct >= 80 && Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) <= 28 && !clean_(s.CUSTOMER_ID)) {
      highUtilSubnets.push({
        subnetId: obj.SUBNET_ID,
        cidr: obj.CIDR,
        subnetName: obj.SUBNET_NAME,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        regionCode: obj.REGION_CODE,
        level: obj.CAPACITY_LEVEL,
        utilizationPct: util.utilizationPct,
        usedCount: util.usedCount,
        freeCount: util.freeCount
      });
    }
    if ((clean_(s.MATCH_STATUS) === "Review" || clean_(s.MATCH_STATUS) === "Unmatched") && clean_(s.RAW_CLIENT_NAME) && !clean_(s.CUSTOMER_ID)) {
      var candMatch = reconciliationQueue.length < 200 ? cachedCandidatesFor_(s.RAW_CLIENT_NAME, s.ROLE, s.STATUS) : { matchScore: 0, matchNote: "", candidates: [] };
      reconciliationQueue.push({
        recordType: "SUBNET",
        recordId: obj.SUBNET_ID,
        ipOrCidr: obj.CIDR,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        dcLabel: obj.DC_LABEL,
        vlanId: obj.VLAN_ID,
        rawClientName: obj.RAW_CLIENT_NAME,
        matchStatus: clean_(s.MATCH_STATUS),
        matchScore: Number(s.MATCH_SCORE || candMatch.matchScore || 0),
        matchNote: clean_(s.MATCH_NOTE) || candMatch.matchNote,
        candidates: candMatch.candidates || []
      });
    }
    enrichedSubnets.push(obj);
  });

  // Sort subnets hierarchically by Owner Entity, VRF, IP version, network start, prefix length
  enrichedSubnets.sort(function(a, b) {
    if (clean_(a.OWNER_ENTITY) !== clean_(b.OWNER_ENTITY)) return clean_(a.OWNER_ENTITY).localeCompare(clean_(b.OWNER_ENTITY));
    if (clean_(a.VRF) !== clean_(b.VRF)) return clean_(a.VRF).localeCompare(clean_(b.VRF));
    if (Number(a.IP_VERSION) !== Number(b.IP_VERSION)) return Number(a.IP_VERSION) - Number(b.IP_VERSION);
    var cmp = ipKeyCompare_(a.IP_VERSION, a.NETWORK_INT, b.NETWORK_INT);
    if (cmp !== 0) return cmp;
    return Number(a.PREFIX_LEN) - Number(b.PREFIX_LEN);
  });

  // Detect duplicate IP in same VRF
  var addrKeyCount = {};
  rawAddrs.forEach(function(a) {
    var k = clean_(a.VRF) + "|" + clean_(a.IP_ADDRESS);
    addrKeyCount[k] = (addrKeyCount[k] || 0) + 1;
  });

  var enrichedAddrs = [];
  rawAddrs.forEach(function(a) {
    var obj = toClientObject_(a);
    var par = subnetById[clean_(a.SUBNET_ID)] || null;
    var parsedA = parseIpOrCidr_(a.IP_ADDRESS);
    var entA = inferIpamEntityAndTags_(
      parsedA, a.VRF, a.ASSIGNMENT_TYPE,
      [par ? par.SUBNET_NAME : "", a.RAW_CLIENT_NAME, a.DESCRIPTION, a.NOTES].join(" "),
      clean_(a.OWNER_ENTITY) || (par ? clean_(par.OWNER_ENTITY) : ""),
      clean_(a.TENANT_ENTITY),
      a.TAGS
    );
    obj.OWNER_ENTITY = entA.ownerEntity;
    obj.TENANT_ENTITY = entA.tenantEntity;
    obj.IS_CROSS_ENTITY = obj.OWNER_ENTITY !== obj.TENANT_ENTITY;
    obj.TAGS = entA.tags;
    if (hideCoreSegments && isIpamCoreRestricted_(obj, false)) return;

    if (clean_(obj.VRF)) vrfSet[clean_(obj.VRF)] = true;
    obj.SUBNET_CIDR = par ? clean_(par.CIDR) : "";
    obj.SUBNET_NAME = par ? clean_(par.SUBNET_NAME) : "";
    var dcId = clean_(a.DC_ID) || (par ? clean_(par.DC_ID) : "");
    obj.DC_LABEL = cisIndex.dcMap[dcId] ? clean_(cisIndex.dcMap[dcId].DC_CODE || cisIndex.dcMap[dcId].DC_NAME) : dcId;
    obj.REGION_CODE = clean_(a.REGION_CODE) || (par ? clean_(par.REGION_CODE) : "") || extractIpamRegionCode_(obj.SUBNET_NAME, obj.DC_LABEL);
    if (obj.REGION_CODE) regionSet[obj.REGION_CODE] = true;

    var sw = swMap[clean_(a.SWITCH_ID)] || null;
    obj.SWITCH_HOSTNAME = sw ? clean_(sw.HOSTNAME) : "";
    if (!canViewMgmt && clean_(a.ASSIGNMENT_TYPE) === "Switch Mgmt") {
      obj.IP_ADDRESS_MASKED = true;
    }

    var cust = cisIndex.byId[clean_(a.CUSTOMER_ID)] || null;
    obj.CUSTOMER_NAME = cust ? cust.customerName : "";
    obj.CUSTOMER_STATUS = cust ? cust.customerStatus : "";
    obj.CUSTOMER_TYPE = cust ? cust.customerType : "";
    obj.IS_QUARANTINE = clean_(a.STATUS) === "Quarantine";
    obj.IS_ZOMBIE = !!(cust && cust.isInactive && clean_(a.STATUS) !== "Available" && clean_(a.STATUS) !== "Deprecated");
    if (obj.IS_QUARANTINE) {
      quarantineItems.push({
        recordType: "ADDRESS",
        recordId: obj.IP_RECORD_ID,
        ipOrCidr: obj.IP_ADDRESS,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        tenantEntity: obj.TENANT_ENTITY,
        customerId: obj.CUSTOMER_ID,
        customerName: obj.CUSTOMER_NAME || obj.RAW_CLIENT_NAME,
        customerStatus: obj.CUSTOMER_STATUS || "Terminated",
        quarantineUntil: clean_(a.QUARANTINE_UNTIL),
        ticketNo: clean_(a.TICKET_NO),
        reason: clean_(a.MATCH_NOTE) || "Status Quarantine — menunggu verifikasi router & Reclaim"
      });
    }
    if (obj.IS_ZOMBIE) {
      zombieItems.push({
        recordType: "ADDRESS",
        recordId: obj.IP_RECORD_ID,
        ipOrCidr: obj.IP_ADDRESS,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        customerId: cust.customerId,
        customerName: cust.customerName,
        customerStatus: cust.customerStatus,
        rawClientName: obj.RAW_CLIENT_NAME,
        dcLabel: obj.DC_LABEL,
        status: obj.STATUS,
        quarantineUntil: clean_(a.QUARANTINE_UNTIL),
        reason: "IP masih terikat ke pelanggan berstatus " + cust.customerStatus
      });
    }

    var dupKey = clean_(a.VRF) + "|" + clean_(a.IP_ADDRESS);
    if (addrKeyCount[dupKey] > 1 || clean_(a.STATUS) === "Conflict") {
      obj.IS_CONFLICT = true;
      conflictItems.push({
        recordType: "ADDRESS",
        recordId: obj.IP_RECORD_ID,
        ipOrCidr: obj.IP_ADDRESS,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        label: obj.CUSTOMER_NAME || obj.RAW_CLIENT_NAME || obj.HOSTNAME,
        reason: addrKeyCount[dupKey] > 1 ? "IP duplikat dalam VRF yang sama (" + addrKeyCount[dupKey] + " record)" : "Ditandai Conflict"
      });
    }

    if (clean_(a.LIVE_STATUS) === "Online" && !clean_(a.CUSTOMER_ID) && clean_(a.ASSIGNMENT_TYPE) !== "Switch Mgmt" && clean_(a.ASSIGNMENT_TYPE) !== "Gateway" && clean_(a.ASSIGNMENT_TYPE) !== "Infrastructure" && (clean_(a.STATUS) === "Available" || clean_(a.SOURCE_LABEL) === "SNMP ARP")) {
      liveAuditItems.push({
        recordId: obj.IP_RECORD_ID,
        ipAddress: obj.IP_ADDRESS,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        macAddress: obj.MAC_ADDRESS,
        liveStatus: obj.LIVE_STATUS,
        lastSeenAt: obj.LAST_SEEN_AT,
        reason: "IP aktif terdeteksi di jaringan (ARP/Ping) namun belum terhubung ke pelanggan/perangkat"
      });
    }

    if ((clean_(a.MATCH_STATUS) === "Review" || clean_(a.MATCH_STATUS) === "Unmatched") && clean_(a.RAW_CLIENT_NAME) && !clean_(a.CUSTOMER_ID)) {
      var candM = reconciliationQueue.length < 200 ? cachedCandidatesFor_(a.RAW_CLIENT_NAME, a.ASSIGNMENT_TYPE, a.STATUS) : { matchScore: 0, matchNote: "", candidates: [] };
      reconciliationQueue.push({
        recordType: "ADDRESS",
        recordId: obj.IP_RECORD_ID,
        ipOrCidr: obj.IP_ADDRESS,
        vrf: obj.VRF,
        ownerEntity: obj.OWNER_ENTITY,
        dcLabel: obj.DC_LABEL,
        vlanId: obj.VLAN_ID,
        rawClientName: obj.RAW_CLIENT_NAME,
        matchStatus: clean_(a.MATCH_STATUS),
        matchScore: Number(a.MATCH_SCORE || candM.matchScore || 0),
        matchNote: clean_(a.MATCH_NOTE) || candM.matchNote,
        candidates: candM.candidates || []
      });
    }
    enrichedAddrs.push(obj);
  });

  enrichedAddrs.sort(function(a, b) {
    if (clean_(a.VRF) !== clean_(b.VRF)) return clean_(a.VRF).localeCompare(clean_(b.VRF));
    if (Number(a.IP_VERSION) !== Number(b.IP_VERSION)) return Number(a.IP_VERSION) - Number(b.IP_VERSION);
    return ipKeyCompare_(a.IP_VERSION, a.IP_INT, b.IP_INT);
  });

  // Apply optional filters (including Multi-Entity + Cross-Entity + Region!)
  var q = clean_(filters.search).toLowerCase();
  var fEntity = normalizeIpamEntityCode_(filters.ownerEntity || filters.entity);
  if (fEntity === "ALL") fEntity = "";
  var includeCross = isTrue_(filters.includeCrossEntity);
  var fRegion = clean_(filters.regionCode).toUpperCase();
  var fVrf = clean_(filters.vrf);
  var fRole = clean_(filters.role);
  var fDc = clean_(filters.dcId);
  var fMatch = clean_(filters.matchStatus);

  var matchesEntityFilter_ = function(rec) {
    if (!fEntity) return true;
    if (clean_(rec.OWNER_ENTITY) === fEntity) return true;
    if (includeCross && clean_(rec.TENANT_ENTITY) === fEntity) return true;
    return false;
  };

  var filteredSubnets = enrichedSubnets.filter(function(s) {
    if (!matchesEntityFilter_(s)) return false;
    if (fRegion && clean_(s.REGION_CODE).toUpperCase() !== fRegion) return false;
    if (fVrf && clean_(s.VRF) !== fVrf) return false;
    if (fRole && clean_(s.ROLE) !== fRole) return false;
    if (fDc && clean_(s.DC_ID) !== fDc) return false;
    if (fMatch && clean_(s.MATCH_STATUS) !== fMatch) return false;
    if (q) {
      var hay = [s.CIDR, s.SUBNET_NAME, s.VRF, s.ROLE, s.DC_LABEL, s.REGION_CODE, s.VLAN_ID, s.GATEWAY_ROUTER, s.OWNER_ENTITY, s.TENANT_ENTITY, s.CUSTOMER_NAME, s.RAW_CLIENT_NAME, s.TAGS, s.NOTES].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });

  var filteredAddrs = enrichedAddrs.filter(function(a) {
    if (!matchesEntityFilter_(a)) return false;
    if (fRegion && clean_(a.REGION_CODE).toUpperCase() !== fRegion) return false;
    if (fVrf && clean_(a.VRF) !== fVrf) return false;
    if (fDc && clean_(a.DC_ID) !== fDc) return false;
    if (fMatch && clean_(a.MATCH_STATUS) !== fMatch) return false;
    if (q) {
      var hay = [a.IP_ADDRESS, a.SUBNET_CIDR, a.VRF, a.HOSTNAME, a.GATEWAY_ROUTER, a.OWNER_ENTITY, a.TENANT_ENTITY, a.REGION_CODE, a.CUSTOMER_NAME, a.RAW_CLIENT_NAME, a.DC_LABEL, a.VLAN_ID, a.MAC_ADDRESS, a.DESCRIPTION, a.NOTES].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });

  var activeScopeSubnets = fEntity ? filteredSubnets : enrichedSubnets;
  var activeScopeAddrs = fEntity ? filteredAddrs : enrichedAddrs;
  var matchedTotal = activeScopeSubnets.filter(function(s) { return !!clean_(s.CUSTOMER_ID); }).length +
    activeScopeAddrs.filter(function(a) { return !!clean_(a.CUSTOMER_ID); }).length;
  var scopeSlash24 = activeScopeSubnets.filter(function(s) { return Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) === 24; });
  var scopeUsable = 0;
  var scopeUsed = 0;
  scopeSlash24.forEach(function(s) {
    var u = s.UTIL || {};
    scopeUsable += (u.usableHosts || 254);
    scopeUsed += Math.min(u.usableHosts || 254, u.usedCount || 0);
  });
  var scopeUtilPct = scopeUsable > 0 ? Math.min(100, Math.round((scopeUsed / scopeUsable) * 1000) / 10) : 0;

  var summary = {
    activeEntity: fEntity || "ALL",
    totalSlash24: scopeSlash24.length,
    totalUsableIps: scopeUsable,
    usedIps: scopeUsed,
    availableUsableIps: Math.max(0, scopeUsable - scopeUsed),
    utilizationPct: scopeUtilPct,
    totalSubnets: activeScopeSubnets.length,
    totalAddresses: activeScopeAddrs.length,
    activeAddresses: activeScopeAddrs.filter(function(a) { return clean_(a.STATUS) === "Active"; }).length,
    reservedAddresses: activeScopeAddrs.filter(function(a) { return clean_(a.STATUS) === "Reserved" || clean_(a.STATUS) === "Gateway"; }).length,
    quarantineCount: quarantineItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity || (includeCross && x.tenantEntity === fEntity); }).length,
    matchedToCis: matchedTotal,
    needsReconciliation: reconciliationQueue.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).length,
    reviewCount: reconciliationQueue.filter(function(x) { return x.matchStatus === "Review" && (!fEntity || x.ownerEntity === fEntity); }).length,
    unmatchedCount: reconciliationQueue.filter(function(x) { return x.matchStatus === "Unmatched" && (!fEntity || x.ownerEntity === fEntity); }).length,
    zombieCount: zombieItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).length,
    conflictCount: conflictItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).length,
    highUtilCount: highUtilSubnets.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).length,
    criticalUtilCount: highUtilSubnets.filter(function(x) { return x.level === "critical" && (!fEntity || x.ownerEntity === fEntity); }).length,
    liveAuditCount: liveAuditItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).length,
    onlineCount: activeScopeAddrs.filter(function(a) { return clean_(a.LIVE_STATUS) === "Online"; }).length
  };

  var routerOptions = [];
  var seenRouterHost = {};
  (typeof readIpamRoutersRaw_ === "function" ? readIpamRoutersRaw_() : []).forEach(function(rt) {
    var rName = clean_(rt.name);
    if (rName && !seenRouterHost[rName.toUpperCase()]) {
      seenRouterHost[rName.toUpperCase()] = true;
      routerOptions.push({
        ROUTER_ID: clean_(rt.routerId),
        HOSTNAME: rName,
        VENDOR: clean_(rt.vendor) || "MikroTik",
        MODEL: clean_(rt.model) || clean_(rt.role) || "Router Gateway"
      });
    }
  });
  switches.forEach(function(sw) {
    var sName = clean_(sw.HOSTNAME);
    if (sName && !seenRouterHost[sName.toUpperCase()]) {
      seenRouterHost[sName.toUpperCase()] = true;
      routerOptions.push({
        SWITCH_ID: clean_(sw.SWITCH_ID),
        HOSTNAME: sName,
        VENDOR: clean_(sw.VENDOR),
        MODEL: clean_(sw.MODEL)
      });
    }
  });
  routerOptions.sort(function(a, b) { return a.HOSTNAME.localeCompare(b.HOSTNAME); });

  var slashAnalytics = computeIpamSlashAnalytics_(activeScopeSubnets, activeScopeAddrs);

  return {
    summary: summary,
    entities: IPAM_ENTITIES,
    entityCounts: entityCounts,
    regions: Object.keys(regionSet).sort(),
    vrfs: Object.keys(vrfSet),
    roles: IPAM_DEFAULT_ROLES,
    statuses: IPAM_DEFAULT_STATUSES,
    routerOptions: routerOptions,
    hideCoreSegments: hideCoreSegments,
    slashAnalytics: {
      bySlash: slashAnalytics.bySlash,
      totalBlocks: slashAnalytics.totalBlocks,
      totalConsumedIps: slashAnalytics.totalConsumedIps,
      consolidatableCount: slashAnalytics.consolidatableCount,
      items: filters._includeFullSlashItems ? slashAnalytics.items : slashAnalytics.items.slice(0, 300),
      totalItems: slashAnalytics.items.length
    },
    subnets: filteredSubnets,
    addresses: filteredAddrs.slice(0, 500),
    totalFilteredAddresses: filteredAddrs.length,
    reconciliationQueue: reconciliationQueue.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }).slice(0, 200),
    audit: {
      quarantine: quarantineItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity || (includeCross && x.tenantEntity === fEntity); }),
      zombies: zombieItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }),
      conflicts: conflictItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }),
      highUtilSubnets: highUtilSubnets.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; }),
      liveAudit: liveAuditItems.filter(function(x) { return !fEntity || x.ownerEntity === fEntity; })
    },
    customerOptions: cisIndex.entries.map(function(e) {
      return {
        CUSTOMER_ID: e.customerId,
        CUSTOMER_NAME: e.customerName,
        COMPANY_NAME: e.companyName,
        CUSTOMER_STATUS: e.customerStatus,
        CUSTOMER_TYPE: e.customerType
      };
    }).sort(function(a, b) { return a.CUSTOMER_NAME.localeCompare(b.CUSTOMER_NAME); })
  };
}

function apiGetIpamSubnetDetail(sessionToken, subnetId) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  var sub = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId);
  if (!sub || isTrue_(sub.IS_DELETED)) throw new Error("Subnet tidak ditemukan.");
  var hideCore = !auth.permissions["ipam:manage"] && !auth.permissions["sensitive:view_mgmt_ip"];
  var parsedPre = parseIpOrCidr_(sub.CIDR);
  var entPre = inferIpamEntityAndTags_(parsedPre, sub.VRF, sub.ROLE, [sub.SUBNET_NAME, sub.RAW_CLIENT_NAME, sub.NOTES].join(" "), sub.OWNER_ENTITY, sub.TENANT_ENTITY, sub.TAGS);
  if (hideCore && isIpamCoreRestricted_({ OWNER_ENTITY: entPre.ownerEntity, VRF: sub.VRF, ROLE: sub.ROLE }, true)) {
    throw new Error("Akses ditolak: segmen infrastruktur Core/MGMT hanya dapat diakses oleh role teknis.");
  }

  var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var cisIndex = buildIpamCisCustomerIndex_();

  var ver = Number(sub.IP_VERSION);
  var pLen = Number(sub.PREFIX_LEN);
  var vrf = clean_(sub.VRF);
  var parsed = parseIpOrCidr_(sub.CIDR);
  var util = computeSubnetUtilization_(sub, allSubnets, allAddrs);

  var children = allSubnets.filter(function(c) {
    return clean_(c.SUBNET_ID) !== clean_(sub.SUBNET_ID) &&
      clean_(c.VRF) === vrf &&
      Number(c.IP_VERSION) === ver &&
      Number(c.PREFIX_LEN) > pLen &&
      subnetContainsRange_(ver, sub.NETWORK_INT, sub.BROADCAST_INT, c.IP_VERSION, c.NETWORK_INT, c.BROADCAST_INT);
  }).map(function(c) {
    var o = toClientObject_(c);
    var cu = cisIndex.byId[clean_(c.CUSTOMER_ID)] || null;
    o.CUSTOMER_NAME = cu ? cu.customerName : "";
    o.CUSTOMER_STATUS = cu ? cu.customerStatus : "";
    o.UTIL = computeSubnetUtilization_(c, allSubnets, allAddrs);
    return o;
  }).sort(function(a, b) { return ipKeyCompare_(a.IP_VERSION, a.NETWORK_INT, b.NETWORK_INT); });

  var addrs = allAddrs.filter(function(a) {
    return clean_(a.VRF) === vrf &&
      Number(a.IP_VERSION) === ver &&
      subnetContainsRange_(ver, sub.NETWORK_INT, sub.BROADCAST_INT, a.IP_VERSION, a.IP_INT, a.IP_INT);
  }).map(function(a) {
    var o = toClientObject_(a);
    var cu = cisIndex.byId[clean_(a.CUSTOMER_ID)] || null;
    o.CUSTOMER_NAME = cu ? cu.customerName : "";
    o.CUSTOMER_STATUS = cu ? cu.customerStatus : "";
    o.IS_ZOMBIE = !!(cu && cu.isInactive && clean_(a.STATUS) !== "Available");
    return o;
  }).sort(function(a, b) { return ipKeyCompare_(a.IP_VERSION, a.IP_INT, b.IP_INT); });

  // Build Visual IP Grid (IPv4 /24../32 = individual host grid; /19../23 = /24 child block grid)
  var gridMode = "none";
  var gridCells = [];
  if (ver === 4 && pLen >= 24 && pLen <= 32) {
    gridMode = "hosts";
    var addrByNum = {};
    addrs.forEach(function(a) { addrByNum[Number(a.IP_INT)] = a; });
    var startN = Number(sub.NETWORK_INT) >>> 0;
    var endN = Number(sub.BROADCAST_INT) >>> 0;
    for (var n = startN; n <= endN; n++) {
      var ipStr = uint32ToIpv4_(n >>> 0);
      var lastOct = n & 255;
      var rec = addrByNum[n] || null;
      var childOwner = null;
      for (var c = 0; c < children.length; c++) {
        if (n >= Number(children[c].NETWORK_INT) && n <= Number(children[c].BROADCAST_INT)) {
          childOwner = children[c];
          break;
        }
      }
      var stateTag = "free";
      var label = "";
      var customerId = "";
      var recordId = "";
      if (pLen <= 30 && n === startN && !rec) {
        stateTag = "network";
        label = "Network ID";
      } else if (pLen <= 30 && n === endN && !rec) {
        stateTag = "broadcast";
        label = "Broadcast";
      } else if (rec) {
        recordId = rec.IP_RECORD_ID;
        customerId = rec.CUSTOMER_ID || "";
        label = rec.CUSTOMER_NAME || rec.RAW_CLIENT_NAME || rec.HOSTNAME || rec.DESCRIPTION || rec.ASSIGNMENT_TYPE;
        if (clean_(rec.STATUS) === "Quarantine") stateTag = "quarantine";
        else if (rec.IS_ZOMBIE) stateTag = "zombie";
        else if (clean_(rec.STATUS) === "Conflict") stateTag = "conflict";
        else if (clean_(rec.STATUS) === "Gateway" || clean_(rec.ASSIGNMENT_TYPE) === "Gateway") stateTag = "gateway";
        else if (clean_(rec.STATUS) === "Reserved") stateTag = "reserved";
        else if (clean_(rec.STATUS) === "Available") stateTag = "free";
        else stateTag = rec.CUSTOMER_ID ? "customer" : (clean_(rec.MATCH_STATUS) === "Review" || clean_(rec.MATCH_STATUS) === "Unmatched" ? "review" : "infra");
      } else if (childOwner) {
        customerId = childOwner.CUSTOMER_ID || "";
        label = childOwner.CIDR + " · " + (childOwner.CUSTOMER_NAME || childOwner.RAW_CLIENT_NAME || childOwner.SUBNET_NAME || "");
        stateTag = clean_(childOwner.STATUS) === "Quarantine"
          ? "quarantine"
          : (childOwner.CUSTOMER_ID ? (cisIndex.byId[childOwner.CUSTOMER_ID] && cisIndex.byId[childOwner.CUSTOMER_ID].isInactive ? "zombie" : "child-sub") : "child-sub");
      } else if (clean_(sub.GATEWAY) === ipStr) {
        stateTag = "gateway";
        label = "Gateway";
      }
      gridCells.push({
        ip: ipStr,
        shortLabel: "." + lastOct,
        state: stateTag,
        label: label,
        recordId: recordId,
        customerId: customerId,
        childSubnetId: childOwner ? childOwner.SUBNET_ID : "",
        liveStatus: rec ? clean_(rec.LIVE_STATUS) : "",
        macAddress: rec ? clean_(rec.MAC_ADDRESS) : ""
      });
    }
  } else if (ver === 4 && pLen >= 19 && pLen <= 23) {
    gridMode = "blocks24";
    var startB = Number(sub.NETWORK_INT) >>> 0;
    var endB = Number(sub.BROADCAST_INT) >>> 0;
    for (var b = startB; b <= endB; b += 256) {
      var bEnd = (b + 255) >>> 0;
      var bCidr = uint32ToIpv4_(b >>> 0) + "/24";
      var matchSub = children.find(function(cs) { return Number(cs.NETWORK_INT) <= b && Number(cs.BROADCAST_INT) >= bEnd; });
      var usedIn24 = addrs.filter(function(a) { return Number(a.IP_INT) >= b && Number(a.IP_INT) <= bEnd && clean_(a.STATUS) !== "Available"; }).length;
      var childIn24 = children.filter(function(cs) { return Number(cs.NETWORK_INT) >= b && Number(cs.BROADCAST_INT) <= bEnd; }).length;
      gridCells.push({
        ip: bCidr,
        shortLabel: bCidr,
        state: matchSub ? "child-sub" : (usedIn24 > 0 || childIn24 > 0 ? "customer" : "free"),
        label: matchSub ? (matchSub.SUBNET_NAME || matchSub.CUSTOMER_NAME || matchSub.CIDR) : (childIn24 ? (childIn24 + " sub-blok") : (usedIn24 ? (usedIn24 + " IP terpakai") : "Kosong")),
        childSubnetId: matchSub ? matchSub.SUBNET_ID : "",
        usedCount: usedIn24,
        childCount: childIn24
      });
    }
  }

  var freeBlocks = {};
  if (ver === 4) {
    [30, 29, 28, 27, 26, 25, 24].forEach(function(plenTarget) {
      if (plenTarget > pLen) {
        freeBlocks["/" + plenTarget] = findNextFreeIpv4Subnets_(sub, plenTarget, allSubnets, allAddrs, 8);
      }
    });
  }

  var subObj = toClientObject_(sub);
  subObj.OWNER_ENTITY = entPre.ownerEntity;
  subObj.TENANT_ENTITY = entPre.tenantEntity;
  subObj.IS_CROSS_ENTITY = subObj.OWNER_ENTITY !== subObj.TENANT_ENTITY;
  subObj.TAGS = entPre.tags;
  subObj.REGION_CODE = clean_(sub.REGION_CODE) || extractIpamRegionCode_(sub.SUBNET_NAME + " " + sub.NOTES, clean_(sub.DC_ID));
  var subCust = cisIndex.byId[clean_(sub.CUSTOMER_ID)] || null;
  subObj.CUSTOMER_NAME = subCust ? subCust.customerName : "";
  subObj.CUSTOMER_STATUS = subCust ? subCust.customerStatus : "";
  subObj.DC_LABEL = cisIndex.dcMap[clean_(sub.DC_ID)] ? clean_(cisIndex.dcMap[clean_(sub.DC_ID)].DC_CODE || cisIndex.dcMap[clean_(sub.DC_ID)].DC_NAME) : clean_(sub.DC_ID);
  subObj.PARSED = parsed;
  subObj.UTIL = util;

  // Detect aligned mergeable sibling (PRD US-203) when this IPv4 child subnet (> /24) is Available/Free & unused
  var mergeableSibling = null;
  if (ver === 4 && pLen > 24 && pLen <= 31 && !clean_(sub.CUSTOMER_ID) && !/^(active|reserved|quarantine)$/i.test(clean_(sub.STATUS))) {
    var bSize = Math.pow(2, 32 - pLen);
    var mSize = bSize * 2;
    var sNet = Number(sub.NETWORK_INT) >>> 0;
    var pairStart = (sNet % mSize === 0) ? sNet : ((sNet - bSize) >>> 0);
    var sibNet = (sNet === pairStart) ? ((sNet + bSize) >>> 0) : pairStart;
    var sib = allSubnets.find(function(x) {
      return clean_(x.SUBNET_ID) !== clean_(sub.SUBNET_ID) &&
        clean_(x.VRF) === vrf &&
        Number(x.IP_VERSION) === 4 &&
        Number(x.PREFIX_LEN) === pLen &&
        (Number(x.NETWORK_INT) >>> 0) === sibNet &&
        !clean_(x.CUSTOMER_ID) &&
        !/^(active|reserved|quarantine)$/i.test(clean_(x.STATUS));
    });
    if (sib) {
      var mEnd = (pairStart + mSize - 1) >>> 0;
      var hasBusy = allAddrs.some(function(a) {
        return clean_(a.VRF) === vrf && Number(a.IP_VERSION) === 4 &&
          Number(a.IP_INT) >= pairStart && Number(a.IP_INT) <= mEnd &&
          /^(active|reserved|quarantine|gateway)$/i.test(clean_(a.STATUS));
      });
      if (!hasBusy) {
        mergeableSibling = {
          subnetId: clean_(sib.SUBNET_ID),
          cidr: clean_(sib.CIDR),
          mergedCidr: uint32ToIpv4_(pairStart) + "/" + (pLen - 1)
        };
      }
    }
  }

  return {
    subnet: subObj,
    children: children,
    addresses: addrs,
    gridMode: gridMode,
    gridCells: gridCells,
    freeBlocks: freeBlocks,
    mergeableSibling: mergeableSibling
  };
}

function apiLookupIpam(sessionToken, query) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  var q = clean_(query);
  if (!q) return { query: "", exactAddresses: [], containingSubnets: [], matchedSubnets: [], matchedCustomers: [] };

  var hideCore = !auth.permissions["ipam:manage"] && !auth.permissions["sensitive:view_mgmt_ip"];
  var subnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) {
    return !isTrue_(s.IS_DELETED) && (!hideCore || !isIpamCoreRestricted_(s, true));
  });
  var addrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) {
    return !isTrue_(a.IS_DELETED) && (!hideCore || !isIpamCoreRestricted_(a, false));
  });
  var cisIndex = buildIpamCisCustomerIndex_();
  var maps = buildMasterMaps_();

  var parsedQ = parseIpOrCidr_(q);
  var exactAddresses = [];
  var containingSubnets = [];
  var matchedSubnets = [];
  var qLow = q.toLowerCase();

  var enrichCustContext_ = function(cid) {
    var ent = cisIndex.byId[clean_(cid)];
    if (!ent) return null;
    var connSummary = (ent.connections || []).slice(0, 5).map(function(cn) {
      var dc = maps.dcMap[clean_(cn.DATA_CENTER_ID)];
      var sw = maps.switchMap[clean_(cn.SWITCH_ID)];
      var prt = maps.portMap[clean_(cn.PORT_ID)];
      return {
        interconnectionId: clean_(cn.INTERCONNECTION_ID),
        dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : clean_(cn.DATA_CENTER_ID),
        switchHostname: sw ? clean_(sw.HOSTNAME) : clean_(cn.SWITCH_ID),
        portName: prt ? clean_(prt.PORT_NAME) : clean_(cn.PORT_ID),
        vlanMode: clean_(cn.VLAN_MODE),
        vlanId: clean_(cn.VLAN_ID || cn.ALLOWED_VLANS),
        status: clean_(cn.CONNECTION_STATUS)
      };
    });
    return {
      customerId: ent.customerId,
      customerName: ent.customerName,
      companyName: ent.companyName,
      customerStatus: ent.customerStatus,
      customerType: ent.customerType,
      city: ent.city,
      connections: connSummary
    };
  };

  if (parsedQ) {
    addrs.forEach(function(a) {
      if (Number(a.IP_VERSION) === parsedQ.version &&
        subnetContainsRange_(parsedQ.version, parsedQ.networkInt, parsedQ.broadcastInt, a.IP_VERSION, a.IP_INT, a.IP_INT)) {
        var o = toClientObject_(a);
        o.CUSTOMER_CONTEXT = enrichCustContext_(a.CUSTOMER_ID);
        exactAddresses.push(o);
      }
    });
    subnets.forEach(function(s) {
      if (Number(s.IP_VERSION) === parsedQ.version) {
        if (subnetContainsRange_(s.IP_VERSION, s.NETWORK_INT, s.BROADCAST_INT, parsedQ.version, parsedQ.networkInt, parsedQ.broadcastInt)) {
          var o = toClientObject_(s);
          o.CUSTOMER_CONTEXT = enrichCustContext_(s.CUSTOMER_ID);
          containingSubnets.push(o);
        } else if (subnetContainsRange_(parsedQ.version, parsedQ.networkInt, parsedQ.broadcastInt, s.IP_VERSION, s.NETWORK_INT, s.BROADCAST_INT)) {
          var o2 = toClientObject_(s);
          o2.CUSTOMER_CONTEXT = enrichCustContext_(s.CUSTOMER_ID);
          matchedSubnets.push(o2);
        }
      }
    });
    containingSubnets.sort(function(a, b) { return Number(b.PREFIX_LEN) - Number(a.PREFIX_LEN); });
  } else {
    addrs.forEach(function(a) {
      var cu = cisIndex.byId[clean_(a.CUSTOMER_ID)];
      var hay = [a.IP_ADDRESS, a.HOSTNAME, a.RAW_CLIENT_NAME, a.MAC_ADDRESS, a.DESCRIPTION, a.VLAN_ID, cu ? cu.customerName : ""].join(" ").toLowerCase();
      if (hay.indexOf(qLow) !== -1) {
        var o = toClientObject_(a);
        o.CUSTOMER_CONTEXT = enrichCustContext_(a.CUSTOMER_ID);
        exactAddresses.push(o);
      }
    });
    subnets.forEach(function(s) {
      var cu = cisIndex.byId[clean_(s.CUSTOMER_ID)];
      var hay = [s.CIDR, s.SUBNET_NAME, s.RAW_CLIENT_NAME, s.VRF, s.VLAN_ID, s.NOTES, cu ? cu.customerName : ""].join(" ").toLowerCase();
      if (hay.indexOf(qLow) !== -1) {
        var o = toClientObject_(s);
        o.CUSTOMER_CONTEXT = enrichCustContext_(s.CUSTOMER_ID);
        matchedSubnets.push(o);
      }
    });
  }

  return {
    query: q,
    parsedIp: parsedQ,
    exactAddresses: exactAddresses.slice(0, 50),
    containingSubnets: containingSubnets.slice(0, 20),
    matchedSubnets: matchedSubnets.slice(0, 50)
  };
}

/**************** CRUD: SUBNETS, ADDRESSES & AUTO-CARVE ****************/

function apiSaveIpamSubnet(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};

  return withLock_(function() {
    var parsed = parseIpOrCidr_(payload.cidr || payload.CIDR, payload.mask || payload.prefixLen);
    if (!parsed) throw new Error("Format CIDR/Subnet tidak valid (contoh: 203.0.113.0/24 atau 10.10.0.0/22).");
    if (parsed.version === 4 && parsed.prefixLen < 8) throw new Error("Prefix IPv4 minimal /8.");
    if (parsed.version === 6 && parsed.prefixLen < 16) throw new Error("Prefix IPv6 minimal /16.");

    var vrf = clean_(payload.vrf || payload.VRF) || inferDefaultVrfForParsedIp_(parsed, payload.role || payload.ROLE);
    var role = clean_(payload.role || payload.ROLE) || (parsed.version === 4 && parsed.prefixLen <= 22 ? "Aggregate" : (parsed.version === 4 && parsed.prefixLen >= 28 ? "Customer Static" : "POP Pool"));
    var status = clean_(payload.status || payload.STATUS) || "Active";
    var gateway = clean_(payload.gateway || payload.GATEWAY);
    if (gateway) {
      var gwParsed = parseIpOrCidr_(gateway);
      if (!gwParsed || gwParsed.version !== parsed.version || !subnetContainsRange_(parsed.version, parsed.networkInt, parsed.broadcastInt, gwParsed.version, gwParsed.ipInt, gwParsed.ipInt)) {
        throw new Error("Gateway '" + gateway + "' tidak berada di dalam subnet " + parsed.cidr + ".");
      }
      gateway = gwParsed.ip;
    }

    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var subnetId = clean_(payload.subnetId || payload.SUBNET_ID);
    var existing = subnetId ? findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId) : null;

    // Duplicate & strict anti-overlap check within same VRF (HTTP 409 Conflict)
    for (var i = 0; i < allSubnets.length; i++) {
      var other = allSubnets[i];
      if (subnetId && clean_(other.SUBNET_ID) === subnetId) continue;
      if (clean_(other.VRF) !== vrf || Number(other.IP_VERSION) !== parsed.version) continue;
      if (clean_(other.CIDR) === parsed.cidr) {
        throw makeConflictError_("Subnet " + parsed.cidr + " sudah terdaftar di VRF '" + vrf + "'.");
      }
      if (subnetOverlapsRange_(parsed.version, parsed.networkInt, parsed.broadcastInt, other.IP_VERSION, other.NETWORK_INT, other.BROADCAST_INT)) {
        var otherContainsNew = subnetContainsRange_(other.IP_VERSION, other.NETWORK_INT, other.BROADCAST_INT, parsed.version, parsed.networkInt, parsed.broadcastInt);
        var newContainsOther = subnetContainsRange_(parsed.version, parsed.networkInt, parsed.broadcastInt, other.IP_VERSION, other.NETWORK_INT, other.BROADCAST_INT);
        if (!otherContainsNew && !newContainsOther) {
          throw makeConflictError_("Konflik overlap: Subnet " + parsed.cidr + " tumpang tindih dengan " + other.CIDR + ".");
        }
        // Reject carving a child subnet inside an already leaf/assigned subnet (e.g., Dedicated Client / Customer Static / active client block)
        if (otherContainsNew && Number(other.PREFIX_LEN) >= 25 && (clean_(other.CUSTOMER_ID) !== "" || /^(dedicated client|customer static|ptp customer)$/i.test(clean_(other.ROLE)))) {
          throw makeConflictError_("Konflik overlap: Rentang " + parsed.cidr + " bertabrakan dengan blok teralokasi " + other.CIDR + " (" + (clean_(other.RAW_CLIENT_NAME) || clean_(other.SUBNET_NAME) || other.SUBNET_ID) + ").");
        }
      }
    }

    var parentSub = findTightestParentSubnet_(parsed, vrf, allSubnets, subnetId);
    var parentId = clean_(payload.parentSubnetId) || (parentSub ? clean_(parentSub.SUBNET_ID) : "");

    var customerId = clean_(payload.customerId || payload.CUSTOMER_ID);
    var rawClientName = clean_(payload.rawClientName || payload.RAW_CLIENT_NAME);
    var matchStatus = clean_(payload.matchStatus || payload.MATCH_STATUS);
    var matchScore = Number(payload.matchScore || 0);
    var matchNote = clean_(payload.matchNote || payload.MATCH_NOTE);

    if (customerId) {
      var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan CIS tidak ditemukan: " + customerId);
      if (!rawClientName) rawClientName = clean_(cust.CUSTOMER_NAME);
      if (!matchStatus || matchStatus === "Unmatched" || matchStatus === "Review") {
        matchStatus = "Manual";
        matchScore = 100;
        matchNote = "Ditautkan ke " + clean_(cust.CUSTOMER_NAME);
      }
    } else if (rawClientName) {
      var cisIdx = buildIpamCisCustomerIndex_();
      var mRes = matchIpamClientToCis_(rawClientName, parsed, cisIdx, role, status);
      customerId = mRes.customerId;
      matchStatus = mRes.matchStatus;
      matchScore = mRes.matchScore;
      matchNote = mRes.matchNote;
    } else {
      matchStatus = (role === "Aggregate" || role === "POP Pool" || role === "Management" || role === "Management (MGMT)" || role === "PTP Link" || role === "PTP Backbone/BGP" || role === "Loopback" || role === "Loopback Device" || role === "Dynamic Pool" || role === "Broadband/PPPoE Pool" || role === "NAT/CGNAT Pool") ? "Infrastructure" : (status === "Free" || status === "Available" ? "Free" : "Infrastructure");
      matchScore = 0;
      matchNote = "";
    }

    // Dual-Ownership: inherit OWNER_ENTITY from parent aggregate/prefix when present
    var inheritedOwner = parentSub ? clean_(parentSub.OWNER_ENTITY) : "";
    var entMeta = inferIpamEntityAndTags_(
      parsed, vrf, role,
      [clean_(payload.subnetName || payload.SUBNET_NAME), rawClientName, clean_(payload.notes || payload.NOTES)].join(" "),
      inheritedOwner || clean_(payload.ownerEntity || payload.OWNER_ENTITY) || (existing ? clean_(existing.OWNER_ENTITY) : ""),
      clean_(payload.tenantEntity || payload.TENANT_ENTITY) || (existing ? clean_(existing.TENANT_ENTITY) : ""),
      clean_(payload.tags || payload.TAGS) || (existing ? clean_(existing.TAGS) : "")
    );
    var dcIdFinal = clean_(payload.dcId || payload.DC_ID) || (parentSub ? clean_(parentSub.DC_ID) : "");
    var regionCode = clean_(payload.regionCode || payload.REGION_CODE).toUpperCase() || (parentSub ? clean_(parentSub.REGION_CODE) : "") || extractIpamRegionCode_(clean_(payload.subnetName || payload.SUBNET_NAME), dcIdFinal);
    var ticketNo = clean_(payload.ticketNo || payload.TICKET_NO) || (existing ? clean_(existing.TICKET_NO) : "");

    var now = new Date();
    var beforeSnap = existing ? { cidr: existing.CIDR, status: existing.STATUS, customerId: existing.CUSTOMER_ID, ownerEntity: existing.OWNER_ENTITY, tenantEntity: existing.TENANT_ENTITY } : null;
    var rec = {
      SUBNET_ID: existing ? clean_(existing.SUBNET_ID) : getNextIpamId_(DB.IPAM_SUBNETS, "SUBNET_ID", "SUB"),
      PARENT_SUBNET_ID: parentId,
      CIDR: parsed.cidr,
      IP_VERSION: parsed.version,
      NETWORK_INT: parsed.networkInt,
      BROADCAST_INT: parsed.broadcastInt,
      PREFIX_LEN: parsed.prefixLen,
      SUBNET_NAME: clean_(payload.subnetName || payload.SUBNET_NAME) || (rawClientName ? rawClientName + " (" + parsed.cidr + ")" : parsed.cidr),
      VRF: vrf,
      ROLE: role,
      STATUS: status,
      DC_ID: dcIdFinal,
      VLAN_ID: clean_(payload.vlanId || payload.VLAN_ID) || (parentSub ? clean_(parentSub.VLAN_ID) : ""),
      GATEWAY: gateway,
      CUSTOMER_ID: customerId,
      RAW_CLIENT_NAME: rawClientName,
      MATCH_STATUS: matchStatus,
      MATCH_SCORE: matchScore,
      MATCH_NOTE: matchNote,
      SOURCE_LABEL: clean_(payload.sourceLabel || payload.SOURCE_LABEL) || (existing ? clean_(existing.SOURCE_LABEL) : "Manual"),
      NOTES: clean_(payload.notes || payload.NOTES),
      CREATED_AT: existing ? existing.CREATED_AT : now,
      CREATED_BY: existing ? existing.CREATED_BY : auth.actor,
      UPDATED_AT: now,
      UPDATED_BY: auth.actor,
      IS_DELETED: false,
      OWNER_ENTITY: entMeta.ownerEntity,
      TENANT_ENTITY: entMeta.tenantEntity,
      REGION_CODE: regionCode,
      GATEWAY_ROUTER: clean_(payload.gatewayRouter || payload.GATEWAY_ROUTER) || (parentSub ? clean_(parentSub.GATEWAY_ROUTER) : ""),
      GATEWAY_INTERFACE: clean_(payload.gatewayInterface || payload.GATEWAY_INTERFACE),
      TICKET_NO: ticketNo,
      QUARANTINE_UNTIL: status === "Quarantine" ? (clean_(payload.quarantineUntil || payload.QUARANTINE_UNTIL) || new Date(now.getTime() + 14 * 86400 * 1000).toISOString().slice(0, 10)) : "",
      TAGS: entMeta.tags
    };

    if (existing) {
      updateRowById_(DB.IPAM_SUBNETS, "SUBNET_ID", rec.SUBNET_ID, rec);
    } else {
      appendObject_(DB.IPAM_SUBNETS, rec);
    }

    // Re-parent existing child subnets that now fit inside this subnet more tightly
    var refreshedSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var reparentDirty = [];
    refreshedSubnets.forEach(function(s) {
      if (clean_(s.SUBNET_ID) === rec.SUBNET_ID) return;
      if (clean_(s.VRF) !== rec.VRF || Number(s.IP_VERSION) !== rec.IP_VERSION) return;
      if (Number(s.PREFIX_LEN) > rec.PREFIX_LEN &&
          subnetContainsRange_(rec.IP_VERSION, rec.NETWORK_INT, rec.BROADCAST_INT, s.IP_VERSION, s.NETWORK_INT, s.BROADCAST_INT)) {
        var curParent = refreshedSubnets.find(function(x) { return clean_(x.SUBNET_ID) === clean_(s.PARENT_SUBNET_ID); });
        if (!curParent || Number(curParent.PREFIX_LEN) < rec.PREFIX_LEN) {
          s.PARENT_SUBNET_ID = rec.SUBNET_ID;
          if (s._row) reparentDirty.push(s);
        }
      }
    });
    if (reparentDirty.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, reparentDirty);

    var afterSnap = { cidr: rec.CIDR, status: rec.STATUS, customerId: rec.CUSTOMER_ID, ownerEntity: rec.OWNER_ENTITY, tenantEntity: rec.TENANT_ENTITY };
    logAction_(auth.actor, existing ? "UPDATE" : "CREATE", "IPAM_SUBNET", rec.SUBNET_ID,
      (existing ? "Memperbarui" : "Menambahkan") + " subnet " + rec.CIDR + " (" + rec.OWNER_ENTITY + "/" + rec.VRF + ")" +
      (ticketNo ? " [Tiket: " + ticketNo + "]" : "") + " | diff=" + JSON.stringify({ before: beforeSnap, after: afterSnap }));

    return {
      success: true,
      subnetId: rec.SUBNET_ID,
      cidr: rec.CIDR,
      ownerEntity: rec.OWNER_ENTITY,
      tenantEntity: rec.TENANT_ENTITY,
      customerId: rec.CUSTOMER_ID,
      matchStatus: rec.MATCH_STATUS,
      message: "Subnet " + rec.CIDR + " berhasil " + (existing ? "diperbarui" : "ditambahkan") + "."
    };
  });
}

function apiDeleteIpamSubnet(sessionToken, subnetId, force) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  return withLock_(function() {
    var sub = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId);
    if (!sub || isTrue_(sub.IS_DELETED)) throw new Error("Subnet tidak ditemukan.");

    // ON DELETE RESTRICT: block deletion if Active, Reserved, Gateway, or Quarantine hosts/children exist
    if (!isTrue_(force)) {
      var activeHosts = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) {
        return !isTrue_(a.IS_DELETED) &&
          clean_(a.VRF) === clean_(sub.VRF) &&
          Number(a.IP_VERSION) === Number(sub.IP_VERSION) &&
          subnetContainsRange_(sub.IP_VERSION, sub.NETWORK_INT, sub.BROADCAST_INT, a.IP_VERSION, a.IP_INT, a.IP_INT) &&
          /^(active|reserved|quarantine|gateway)$/i.test(clean_(a.STATUS));
      });
      var activeChildren = readObjects_(DB.IPAM_SUBNETS).filter(function(c) {
        return !isTrue_(c.IS_DELETED) &&
          clean_(c.SUBNET_ID) !== clean_(sub.SUBNET_ID) &&
          clean_(c.VRF) === clean_(sub.VRF) &&
          Number(c.IP_VERSION) === Number(sub.IP_VERSION) &&
          Number(c.PREFIX_LEN) > Number(sub.PREFIX_LEN) &&
          subnetContainsRange_(sub.IP_VERSION, sub.NETWORK_INT, sub.BROADCAST_INT, c.IP_VERSION, c.NETWORK_INT, c.BROADCAST_INT) &&
          /^(active|reserved|quarantine)$/i.test(clean_(c.STATUS));
      });
      if (activeHosts.length > 0 || activeChildren.length > 0) {
        throw makeConflictError_("Prefix " + clean_(sub.CIDR) + " tidak dapat dihapus: masih terdapat " + activeHosts.length + " host IP dan " + activeChildren.length + " child prefix berstatus Active/Reserved/Quarantine. Lakukan Reclaim terlebih dahulu.");
      }
    }

    var grandParentId = clean_(sub.PARENT_SUBNET_ID);
    updateRowById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId, {
      IS_DELETED: true,
      UPDATED_AT: new Date(),
      UPDATED_BY: auth.actor
    });

    // Re-attach any remaining free child subnets & addresses to grandparent
    var dirtyC = [];
    readObjects_(DB.IPAM_SUBNETS).forEach(function(c) {
      if (!isTrue_(c.IS_DELETED) && clean_(c.PARENT_SUBNET_ID) === clean_(subnetId)) {
        c.PARENT_SUBNET_ID = grandParentId;
        if (c._row) dirtyC.push(c);
      }
    });
    if (dirtyC.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtyC);

    var dirtyA = [];
    readObjects_(DB.IPAM_ADDRESSES).forEach(function(a) {
      if (!isTrue_(a.IS_DELETED) && clean_(a.SUBNET_ID) === clean_(subnetId)) {
        a.SUBNET_ID = grandParentId;
        if (a._row) dirtyA.push(a);
      }
    });
    if (dirtyA.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyA);

    logAction_(auth.actor, "DELETE", "IPAM_SUBNET", subnetId, "Menghapus subnet " + clean_(sub.CIDR) + ".");
    return { success: true, message: "Subnet " + clean_(sub.CIDR) + " berhasil dihapus." };
  });
}

function apiSaveIpamAddress(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};

  return withLock_(function() {
    var parsed = parseIpOrCidr_(payload.ipAddress || payload.IP_ADDRESS);
    if (!parsed) throw new Error("Alamat IP tidak valid (contoh: 203.0.113.10 atau 2001:db8::10).");

    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var subnetId = clean_(payload.subnetId || payload.SUBNET_ID);
    var vrf = clean_(payload.vrf || payload.VRF);

    var parentSub = subnetId ? allSubnets.find(function(s) { return clean_(s.SUBNET_ID) === subnetId; }) : null;
    if (parentSub && !vrf) vrf = clean_(parentSub.VRF);
    if (!vrf) vrf = inferDefaultVrfForParsedIp_(parsed, payload.assignmentType || payload.ASSIGNMENT_TYPE);
    if (!parentSub) {
      parentSub = findTightestSubnetForIp_(parsed, vrf, allSubnets);
      if (parentSub) subnetId = clean_(parentSub.SUBNET_ID);
    }

    var recordId = clean_(payload.ipRecordId || payload.IP_RECORD_ID);
    var existing = recordId ? findById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", recordId) : null;

    // Duplicate IP guard within same VRF
    var dup = readObjects_(DB.IPAM_ADDRESSES).find(function(a) {
      return !isTrue_(a.IS_DELETED) &&
        clean_(a.IP_RECORD_ID) !== recordId &&
        clean_(a.VRF) === vrf &&
        clean_(a.IP_ADDRESS) === parsed.ip;
    });
    if (dup && !isTrue_(payload.allowConflict)) {
      throw makeConflictError_("IP " + parsed.ip + " sudah terdaftar di VRF '" + vrf + "' (" + (clean_(dup.RAW_CLIENT_NAME) || clean_(dup.HOSTNAME) || dup.IP_RECORD_ID) + ").");
    }

    var status = clean_(payload.status || payload.STATUS) || (dup ? "Conflict" : "Active");
    var assignType = clean_(payload.assignmentType || payload.ASSIGNMENT_TYPE) || "Customer";
    var customerId = clean_(payload.customerId || payload.CUSTOMER_ID);
    var rawClientName = clean_(payload.rawClientName || payload.RAW_CLIENT_NAME);
    var matchStatus = clean_(payload.matchStatus || payload.MATCH_STATUS);
    var matchScore = Number(payload.matchScore || 0);
    var matchNote = clean_(payload.matchNote || payload.MATCH_NOTE);

    if (customerId) {
      var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan CIS tidak ditemukan: " + customerId);
      if (!rawClientName) rawClientName = clean_(cust.CUSTOMER_NAME);
      if (!matchStatus || matchStatus === "Unmatched" || matchStatus === "Review") {
        matchStatus = "Manual";
        matchScore = 100;
        matchNote = "Ditautkan ke " + clean_(cust.CUSTOMER_NAME);
      }
    } else if (rawClientName && assignType === "Customer") {
      var cisIdx = buildIpamCisCustomerIndex_();
      var mRes = matchIpamClientToCis_(rawClientName, parsed, cisIdx, assignType, status);
      customerId = mRes.customerId;
      matchStatus = mRes.matchStatus;
      matchScore = mRes.matchScore;
      matchNote = mRes.matchNote;
    } else if (assignType !== "Customer") {
      matchStatus = "Infrastructure";
      matchScore = 0;
      matchNote = assignType;
    } else {
      matchStatus = status === "Available" ? "Free" : "Unmatched";
      matchScore = 0;
    }

    var entAddr = inferIpamEntityAndTags_(
      parsed, vrf, assignType,
      [parentSub ? parentSub.SUBNET_NAME : "", rawClientName, clean_(payload.description || payload.DESCRIPTION), clean_(payload.notes || payload.NOTES)].join(" "),
      (parentSub ? clean_(parentSub.OWNER_ENTITY) : "") || clean_(payload.ownerEntity || payload.OWNER_ENTITY) || (existing ? clean_(existing.OWNER_ENTITY) : ""),
      clean_(payload.tenantEntity || payload.TENANT_ENTITY) || (existing ? clean_(existing.TENANT_ENTITY) : ""),
      clean_(payload.tags || payload.TAGS) || (existing ? clean_(existing.TAGS) : "")
    );
    var addrTicket = clean_(payload.ticketNo || payload.TICKET_NO) || (existing ? clean_(existing.TICKET_NO) : "");
    var beforeAddrSnap = existing ? { ip: existing.IP_ADDRESS, status: existing.STATUS, customerId: existing.CUSTOMER_ID, tenantEntity: existing.TENANT_ENTITY } : null;

    var now = new Date();
    var rec = {
      IP_RECORD_ID: existing ? clean_(existing.IP_RECORD_ID) : getNextIpamId_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", "IPA"),
      SUBNET_ID: subnetId,
      IP_ADDRESS: parsed.ip,
      IP_INT: String(parsed.ipInt),
      IP_VERSION: parsed.version,
      PREFIX_LEN: parsed.explicitPrefix ? parsed.prefixLen : (parentSub ? Number(parentSub.PREFIX_LEN) : (parsed.version === 4 ? 32 : 128)),
      VRF: vrf,
      STATUS: status,
      ASSIGNMENT_TYPE: assignType,
      HOSTNAME: clean_(payload.hostname || payload.HOSTNAME),
      CUSTOMER_ID: customerId,
      SITE_RECORD_ID: clean_(payload.siteRecordId || payload.SITE_RECORD_ID),
      INTERCONNECTION_ID: clean_(payload.interconnectionId || payload.INTERCONNECTION_ID),
      SWITCH_ID: clean_(payload.switchId || payload.SWITCH_ID),
      DC_ID: clean_(payload.dcId || payload.DC_ID) || (parentSub ? clean_(parentSub.DC_ID) : ""),
      VLAN_ID: clean_(payload.vlanId || payload.VLAN_ID) || (parentSub ? clean_(parentSub.VLAN_ID) : ""),
      RAW_CLIENT_NAME: rawClientName,
      MATCH_STATUS: matchStatus,
      MATCH_SCORE: matchScore,
      MATCH_NOTE: matchNote,
      MAC_ADDRESS: clean_(payload.macAddress || payload.MAC_ADDRESS).toUpperCase(),
      LIVE_STATUS: clean_(payload.liveStatus || payload.LIVE_STATUS) || (existing ? clean_(existing.LIVE_STATUS) : "Unknown"),
      LAST_SEEN_AT: existing ? existing.LAST_SEEN_AT : "",
      SOURCE_LABEL: clean_(payload.sourceLabel || payload.SOURCE_LABEL) || (existing ? clean_(existing.SOURCE_LABEL) : "Manual"),
      DESCRIPTION: clean_(payload.description || payload.DESCRIPTION),
      NOTES: clean_(payload.notes || payload.NOTES),
      CREATED_AT: existing ? existing.CREATED_AT : now,
      CREATED_BY: existing ? existing.CREATED_BY : auth.actor,
      UPDATED_AT: now,
      UPDATED_BY: auth.actor,
      IS_DELETED: false,
      OWNER_ENTITY: entAddr.ownerEntity,
      TENANT_ENTITY: entAddr.tenantEntity,
      REGION_CODE: clean_(payload.regionCode || payload.REGION_CODE).toUpperCase() || (parentSub ? clean_(parentSub.REGION_CODE) : ""),
      GATEWAY_ROUTER: clean_(payload.gatewayRouter || payload.GATEWAY_ROUTER) || (parentSub ? clean_(parentSub.GATEWAY_ROUTER) : ""),
      GATEWAY_INTERFACE: clean_(payload.gatewayInterface || payload.GATEWAY_INTERFACE),
      TICKET_NO: addrTicket,
      QUARANTINE_UNTIL: status === "Quarantine" ? (clean_(payload.quarantineUntil || payload.QUARANTINE_UNTIL) || new Date(now.getTime() + 14 * 86400 * 1000).toISOString().slice(0, 10)) : "",
      TAGS: entAddr.tags
    };

    if (existing) {
      updateRowById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", rec.IP_RECORD_ID, rec);
    } else {
      appendObject_(DB.IPAM_ADDRESSES, rec);
    }

    var afterAddrSnap = { ip: rec.IP_ADDRESS, status: rec.STATUS, customerId: rec.CUSTOMER_ID, tenantEntity: rec.TENANT_ENTITY };
    logAction_(auth.actor, existing ? "UPDATE" : "CREATE", "IPAM_ADDRESS", rec.IP_RECORD_ID,
      (existing ? "Memperbarui" : "Mengalokasikan") + " IP " + rec.IP_ADDRESS + " (" + rec.OWNER_ENTITY + "/" + rec.VRF + ")" +
      (addrTicket ? " [Tiket: " + addrTicket + "]" : "") + " | diff=" + JSON.stringify({ before: beforeAddrSnap, after: afterAddrSnap }));

    return {
      success: true,
      ipRecordId: rec.IP_RECORD_ID,
      ipAddress: rec.IP_ADDRESS,
      subnetId: rec.SUBNET_ID,
      ownerEntity: rec.OWNER_ENTITY,
      tenantEntity: rec.TENANT_ENTITY,
      customerId: rec.CUSTOMER_ID,
      matchStatus: rec.MATCH_STATUS,
      message: "IP " + rec.IP_ADDRESS + " berhasil " + (existing ? "diperbarui" : "dialokasikan") + "."
    };
  });
}

function apiDeleteIpamAddress(sessionToken, ipRecordId) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  return withLock_(function() {
    var rec = findById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", ipRecordId);
    if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("Record IP tidak ditemukan.");
    updateRowById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", ipRecordId, {
      IS_DELETED: true,
      UPDATED_AT: new Date(),
      UPDATED_BY: auth.actor
    });
    logAction_(auth.actor, "DELETE", "IPAM_ADDRESS", ipRecordId, "Menghapus alokasi IP " + clean_(rec.IP_ADDRESS) + ".");
    return { success: true, message: "Alokasi IP " + clean_(rec.IP_ADDRESS) + " berhasil dihapus." };
  });
}

function apiCarveFreeSubnet(sessionToken, parentSubnetId, targetPrefixLen, payload) {
  requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};
  var parent = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", parentSubnetId);
  if (!parent || isTrue_(parent.IS_DELETED)) throw new Error("Parent subnet tidak ditemukan.");

  var chosenCidr = clean_(payload.cidr);
  if (!chosenCidr) {
    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var freeList = findNextFreeIpv4Subnets_(parent, Number(targetPrefixLen), allSubnets, allAddrs, 1);
    if (!freeList.length) {
      throw new Error("Tidak ada blok /" + targetPrefixLen + " kosong yang tersisa di dalam " + parent.CIDR + ".");
    }
    chosenCidr = freeList[0].cidr;
  }

  return apiSaveIpamSubnet(sessionToken, {
    cidr: chosenCidr,
    parentSubnetId: parent.SUBNET_ID,
    vrf: clean_(parent.VRF),
    role: clean_(payload.role) || (Number(targetPrefixLen) >= 30 ? "PTP Link" : "Customer Static"),
    status: clean_(payload.status) || "Active",
    dcId: clean_(payload.dcId) || clean_(parent.DC_ID),
    vlanId: clean_(payload.vlanId) || clean_(parent.VLAN_ID),
    customerId: clean_(payload.customerId),
    rawClientName: clean_(payload.rawClientName),
    subnetName: clean_(payload.subnetName),
    notes: clean_(payload.notes)
  });
}

/**************** RECONCILIATION & CUSTOMER LINKING ****************/

function apiLinkIpamToCustomer(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};

  return withLock_(function() {
    var recType = clean_(payload.recordType).toUpperCase() || "ADDRESS";
    var recId = clean_(payload.recordId);
    var action = clean_(payload.action).toLowerCase() || "link"; // link | unlink | mark_infra | create_and_link
    if (!recId) throw new Error("recordId wajib diisi.");

    var sheetName = recType === "SUBNET" ? DB.IPAM_SUBNETS : DB.IPAM_ADDRESSES;
    var pkCol = recType === "SUBNET" ? "SUBNET_ID" : "IP_RECORD_ID";
    var rec = findById_(sheetName, pkCol, recId);
    if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("Record IPAM tidak ditemukan.");

    var ipLabel = recType === "SUBNET" ? clean_(rec.CIDR) : clean_(rec.IP_ADDRESS);
    var now = new Date();

    if (action === "mark_infra") {
      var patchInfra = {
        CUSTOMER_ID: "",
        MATCH_STATUS: "Infrastructure",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Ditandai sebagai infrastruktur jaringan oleh " + auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor
      };
      if (recType !== "SUBNET") patchInfra.ASSIGNMENT_TYPE = clean_(payload.assignmentType) || "Infrastructure";
      else patchInfra.ROLE = clean_(payload.role) || "Reserved";
      updateRowById_(sheetName, pkCol, recId, patchInfra);
      logAction_(auth.actor, "UPDATE", "IPAM_RECONCILE", recId, ipLabel + " ditandai sebagai Infrastruktur.");
      return { success: true, message: ipLabel + " ditandai sebagai Infrastruktur." };
    }

    if (action === "unlink") {
      updateRowById_(sheetName, pkCol, recId, {
        CUSTOMER_ID: "",
        MATCH_STATUS: clean_(rec.RAW_CLIENT_NAME) ? "Unmatched" : "Free",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Tautan pelanggan dilepas",
        UPDATED_AT: now,
        UPDATED_BY: auth.actor
      });
      logAction_(auth.actor, "UPDATE", "IPAM_RECONCILE", recId, "Melepas tautan pelanggan pada " + ipLabel + ".");
      return { success: true, message: "Tautan pelanggan pada " + ipLabel + " berhasil dilepas." };
    }

    var customerId = clean_(payload.customerId);
    var custName = "";

    if (action === "create_and_link") {
      var newName = clean_(payload.customerName || rec.RAW_CLIENT_NAME);
      if (!newName) throw new Error("Nama pelanggan baru tidak boleh kosong.");
      var created = apiAddCustomer(sessionToken, {
        customerName: newName,
        companyName: newName,
        customerType: clean_(payload.customerType) || "Dedicated",
        customerStatus: "Active",
        ipAddress: ipLabel,
        notes: "Dibuat otomatis dari rekonsiliasi IPAM (" + ipLabel + ")",
        saveAsDraft: true
      });
      customerId = created.customerId;
      custName = newName;
    } else {
      if (!customerId) throw new Error("Pilih pelanggan CIS terlebih dahulu.");
      var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan CIS tidak ditemukan: " + customerId);
      custName = clean_(cust.CUSTOMER_NAME);

      // Optional: write IP back to customer if customer's IP_ADDRESS is blank
      if (isTrue_(payload.syncToCustomer) && !clean_(cust.IP_ADDRESS)) {
        updateRowById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId, {
          IP_ADDRESS: ipLabel,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor
        });
      }
    }

    var patchLink = {
      CUSTOMER_ID: customerId,
      MATCH_STATUS: "Matched",
      MATCH_SCORE: 100,
      MATCH_NOTE: "Tertaut ke " + custName + " (" + customerId + ")",
      UPDATED_AT: now,
      UPDATED_BY: auth.actor
    };
    if (recType !== "SUBNET") {
      patchLink.ASSIGNMENT_TYPE = "Customer";
      if (clean_(payload.siteRecordId)) patchLink.SITE_RECORD_ID = clean_(payload.siteRecordId);
    }
    updateRowById_(sheetName, pkCol, recId, patchLink);

    // Optional batch-link: link other unmatched records having the exact same RAW_CLIENT_NAME!
    var alsoLinked = 0;
    if (isTrue_(payload.applyToSameRawName) && clean_(rec.RAW_CLIENT_NAME)) {
      var targetRawKey = clean_(rec.RAW_CLIENT_NAME).toLowerCase();
      readObjects_(DB.IPAM_SUBNETS).forEach(function(s) {
        if (!isTrue_(s.IS_DELETED) && clean_(s.SUBNET_ID) !== recId && !clean_(s.CUSTOMER_ID) && clean_(s.RAW_CLIENT_NAME).toLowerCase() === targetRawKey) {
          updateRowById_(DB.IPAM_SUBNETS, "SUBNET_ID", s.SUBNET_ID, {
            CUSTOMER_ID: customerId, MATCH_STATUS: "Matched", MATCH_SCORE: 100,
            MATCH_NOTE: "Batch-taut ke " + custName, UPDATED_AT: now, UPDATED_BY: auth.actor
          });
          alsoLinked++;
        }
      });
      readObjects_(DB.IPAM_ADDRESSES).forEach(function(a) {
        if (!isTrue_(a.IS_DELETED) && clean_(a.IP_RECORD_ID) !== recId && !clean_(a.CUSTOMER_ID) && clean_(a.RAW_CLIENT_NAME).toLowerCase() === targetRawKey) {
          updateRowById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", a.IP_RECORD_ID, {
            CUSTOMER_ID: customerId, ASSIGNMENT_TYPE: "Customer", MATCH_STATUS: "Matched", MATCH_SCORE: 100,
            MATCH_NOTE: "Batch-taut ke " + custName, UPDATED_AT: now, UPDATED_BY: auth.actor
          });
          alsoLinked++;
        }
      });
    }

    logAction_(auth.actor, "UPDATE", "IPAM_RECONCILE", recId,
      "Menautkan " + ipLabel + " ke pelanggan CIS " + custName + " (" + customerId + ")" + (alsoLinked ? " + " + alsoLinked + " record bernama sama." : "."));

    return {
      success: true,
      customerId: customerId,
      customerName: custName,
      alsoLinked: alsoLinked,
      message: ipLabel + " berhasil ditautkan ke " + custName + (alsoLinked ? " (+" + alsoLinked + " IP bernama sama ikut ditautkan)" : "") + "."
    };
  });
}

function apiReconcileIpamClients(sessionToken) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  return withLock_(function() {
    var cisIndex = buildIpamCisCustomerIndex_();
    var now = new Date();
    var autoMatched = 0;
    var updatedReview = 0;
    var stillUnmatched = 0;
    var matchCache = {};
    var dirtySubs = [];
    var dirtyAddrs = [];

    var cachedReconMatch_ = function(rawName, parsed, roleHint, statusHint) {
      var ipHit = (parsed && cisIndex.ipIndex) ? (cisIndex.ipIndex[parsed.cidr] || cisIndex.ipIndex[parsed.ip]) : null;
      if (ipHit) return matchIpamClientToCis_(rawName, parsed, cisIndex, roleHint, statusHint);
      var ck = clean_(rawName).toLowerCase() + "|" + clean_(roleHint).toLowerCase() + "|" + clean_(statusHint).toLowerCase();
      if (!matchCache.hasOwnProperty(ck)) {
        matchCache[ck] = matchIpamClientToCis_(rawName, null, cisIndex, roleHint, statusHint);
      }
      return matchCache[ck];
    };

    readObjects_(DB.IPAM_SUBNETS).forEach(function(s) {
      if (isTrue_(s.IS_DELETED) || clean_(s.CUSTOMER_ID) || !clean_(s.RAW_CLIENT_NAME)) return;
      if (clean_(s.MATCH_STATUS) === "Infrastructure" || clean_(s.MATCH_STATUS) === "Free") return;
      var m = cachedReconMatch_(s.RAW_CLIENT_NAME, parseIpOrCidr_(s.CIDR), s.ROLE, s.STATUS);
      if (clean_(s.CUSTOMER_ID) !== clean_(m.customerId) || clean_(s.MATCH_STATUS) !== clean_(m.matchStatus) || Number(s.MATCH_SCORE || 0) !== Number(m.matchScore || 0) || clean_(s.MATCH_NOTE) !== clean_(m.matchNote)) {
        s.CUSTOMER_ID = m.customerId;
        s.MATCH_STATUS = m.matchStatus;
        s.MATCH_SCORE = m.matchScore;
        s.MATCH_NOTE = m.matchNote;
        s.UPDATED_AT = now;
        s.UPDATED_BY = auth.actor;
        if (s._row) dirtySubs.push(s);
      }
      if (m.matchStatus === "Matched") autoMatched++;
      else if (m.matchStatus === "Review") updatedReview++;
      else stillUnmatched++;
    });

    readObjects_(DB.IPAM_ADDRESSES).forEach(function(a) {
      if (isTrue_(a.IS_DELETED) || clean_(a.CUSTOMER_ID) || !clean_(a.RAW_CLIENT_NAME)) return;
      if (clean_(a.MATCH_STATUS) === "Infrastructure" || clean_(a.MATCH_STATUS) === "Free") return;
      var m = cachedReconMatch_(a.RAW_CLIENT_NAME, parseIpOrCidr_(a.IP_ADDRESS), a.ASSIGNMENT_TYPE, a.STATUS);
      if (clean_(a.CUSTOMER_ID) !== clean_(m.customerId) || clean_(a.MATCH_STATUS) !== clean_(m.matchStatus) || Number(a.MATCH_SCORE || 0) !== Number(m.matchScore || 0) || clean_(a.MATCH_NOTE) !== clean_(m.matchNote)) {
        a.CUSTOMER_ID = m.customerId;
        a.SITE_RECORD_ID = m.siteRecordId || clean_(a.SITE_RECORD_ID);
        a.MATCH_STATUS = m.matchStatus;
        a.MATCH_SCORE = m.matchScore;
        a.MATCH_NOTE = m.matchNote;
        a.UPDATED_AT = now;
        a.UPDATED_BY = auth.actor;
        if (a._row) dirtyAddrs.push(a);
      }
      if (m.matchStatus === "Matched") autoMatched++;
      else if (m.matchStatus === "Review") updatedReview++;
      else stillUnmatched++;
    });

    if (dirtySubs.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtySubs);
    if (dirtyAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyAddrs);

    logAction_(auth.actor, "RECONCILE", "IPAM", "AUTO",
      "Rekonsiliasi IPAM <-> CIS: " + autoMatched + " auto-matched, " + updatedReview + " perlu konfirmasi, " + stillUnmatched + " belum terdaftar.");

    return {
      success: true,
      autoMatched: autoMatched,
      reviewCount: updatedReview,
      unmatchedCount: stillUnmatched,
      message: "Rekonsiliasi selesai: " + autoMatched + " otomatis tertaut ke CIS, " + updatedReview + " kandidat perlu konfirmasi, " + stillUnmatched + " belum ditemukan di CIS."
    };
  });
}

/**************** AUTO-SYNC FROM EXISTING CIS CUSTOMERS & SWITCHES ****************/

function apiSyncIpamFromCis(sessionToken) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  return withLock_(function() {
    var existingSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var existingAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });

    var subnetKeyMap = {};
    existingSubnets.forEach(function(s) { subnetKeyMap[clean_(s.VRF) + "|" + clean_(s.CIDR)] = s; });
    var addrKeyMap = {};
    existingAddrs.forEach(function(a) { addrKeyMap[clean_(a.VRF) + "|" + clean_(a.IP_ADDRESS)] = a; });

    var maxSubNum = 0;
    readObjects_(DB.IPAM_SUBNETS).forEach(function(r) {
      var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
      if (m) maxSubNum = Math.max(maxSubNum, parseInt(m[1], 10));
    });
    var maxAddrNum = 0;
    readObjects_(DB.IPAM_ADDRESSES).forEach(function(r) {
      var m = clean_(r.IP_RECORD_ID).match(/^IPA-(\d+)$/i);
      if (m) maxAddrNum = Math.max(maxAddrNum, parseInt(m[1], 10));
    });
    var nextSubId_ = function() {
      maxSubNum++;
      var s = String(maxSubNum);
      while (s.length < 4) s = "0" + s;
      return "SUB-" + s;
    };
    var nextAddrId_ = function() {
      maxAddrNum++;
      var s = String(maxAddrNum);
      while (s.length < 4) s = "0" + s;
      return "IPA-" + s;
    };

    var newSubnets = [];
    var newAddrs = [];
    var now = new Date();
    var allSubnetsWorking = existingSubnets.slice();

    var ensureParent24_ = function(parsed, vrf, role, dcId) {
      var tight = findTightestSubnetForIp_(parsed, vrf, allSubnetsWorking);
      if (tight) return tight;
      if (parsed.version !== 4) return null;
      var slash24 = parseIpOrCidr_(parsed.ip + "/24");
      if (!slash24) return null;
      var key = vrf + "|" + slash24.cidr;
      if (subnetKeyMap[key]) return subnetKeyMap[key];
      var sRec = {
        SUBNET_ID: nextSubId_(),
        PARENT_SUBNET_ID: "",
        CIDR: slash24.cidr,
        IP_VERSION: 4,
        NETWORK_INT: slash24.networkInt,
        BROADCAST_INT: slash24.broadcastInt,
        PREFIX_LEN: 24,
        SUBNET_NAME: (vrf === "Management / OOB" ? "Mgmt Pool " : "Pool ") + slash24.cidr,
        VRF: vrf,
        ROLE: role,
        STATUS: "Active",
        DC_ID: dcId || "",
        VLAN_ID: "",
        GATEWAY: "",
        CUSTOMER_ID: "",
        RAW_CLIENT_NAME: "",
        MATCH_STATUS: "Infrastructure",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Auto-dibuat dari sync CIS/Switch",
        SOURCE_LABEL: "Sync CIS",
        NOTES: "",
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor,
        IS_DELETED: false
      };
      subnetKeyMap[key] = sRec;
      allSubnetsWorking.push(sRec);
      newSubnets.push(sRec);
      return sRec;
    };

    // 1. Sync Switch Management IPs
    var racks = readObjects_(DB.RACK);
    var rackDcMap = {};
    racks.forEach(function(r) { rackDcMap[clean_(r.RACK_ID)] = clean_(r.DC_ID); });

    var swAdded = 0;
    readObjects_(DB.SWITCH).forEach(function(sw) {
      var parsed = parseIpOrCidr_(sw.MANAGEMENT_IP);
      if (!parsed) return;
      var vrf = "Management / OOB";
      var key = vrf + "|" + parsed.ip;
      if (addrKeyMap[key]) return;
      var dcId = rackDcMap[clean_(sw.RACK_ID)] || "";
      var parent = ensureParent24_(parsed, vrf, "Management", dcId);
      var aRec = {
        IP_RECORD_ID: nextAddrId_(),
        SUBNET_ID: parent ? parent.SUBNET_ID : "",
        IP_ADDRESS: parsed.ip,
        IP_INT: String(parsed.ipInt),
        IP_VERSION: parsed.version,
        PREFIX_LEN: parent ? Number(parent.PREFIX_LEN) : 32,
        VRF: vrf,
        STATUS: clean_(sw.STATUS) === "Inactive" ? "Deprecated" : "Active",
        ASSIGNMENT_TYPE: "Switch Mgmt",
        HOSTNAME: clean_(sw.HOSTNAME),
        CUSTOMER_ID: "",
        SITE_RECORD_ID: "",
        INTERCONNECTION_ID: "",
        SWITCH_ID: clean_(sw.SWITCH_ID),
        DC_ID: dcId,
        VLAN_ID: "",
        RAW_CLIENT_NAME: clean_(sw.HOSTNAME),
        MATCH_STATUS: "Infrastructure",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Management IP Switch (" + clean_(sw.VENDOR) + " " + clean_(sw.MODEL) + ")",
        MAC_ADDRESS: "",
        LIVE_STATUS: clean_(sw.LAST_TRAP_TYPE) === "pollOk" ? "Online" : "Unknown",
        LAST_SEEN_AT: sw.LAST_TRAP_AT || "",
        SOURCE_LABEL: "Sync Switch",
        DESCRIPTION: clean_(sw.VENDOR) + " " + clean_(sw.MODEL),
        NOTES: "",
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor,
        IS_DELETED: false
      };
      addrKeyMap[key] = aRec;
      newAddrs.push(aRec);
      swAdded++;
    });

    // 2. Sync Customer & Bundling Site IPs
    var custSubAdded = 0;
    var custAddrAdded = 0;
    var ingestCustomerIp_ = function(parsed, cust, siteRec) {
      var vrf = inferDefaultVrfForParsedIp_(parsed, "Customer Static");
      var custId = clean_(cust.CUSTOMER_ID);
      var custName = clean_(cust.CUSTOMER_NAME);
      var siteId = siteRec ? clean_(siteRec.SITE_RECORD_ID) : "";
      var siteName = siteRec ? clean_(siteRec.SITE_NAME) : "";

      if (parsed.explicitPrefix && ((parsed.version === 4 && parsed.prefixLen < 32) || (parsed.version === 6 && parsed.prefixLen < 128))) {
        var sKey = vrf + "|" + parsed.cidr;
        if (subnetKeyMap[sKey]) return;
        var par = findTightestParentSubnet_(parsed, vrf, allSubnetsWorking, "");
        var sRec = {
          SUBNET_ID: nextSubId_(),
          PARENT_SUBNET_ID: par ? clean_(par.SUBNET_ID) : "",
          CIDR: parsed.cidr,
          IP_VERSION: parsed.version,
          NETWORK_INT: parsed.networkInt,
          BROADCAST_INT: parsed.broadcastInt,
          PREFIX_LEN: parsed.prefixLen,
          SUBNET_NAME: custName + (siteName ? " - " + siteName : ""),
          VRF: vrf,
          ROLE: "Customer Static",
          STATUS: "Active",
          DC_ID: "",
          VLAN_ID: "",
          GATEWAY: "",
          CUSTOMER_ID: custId,
          RAW_CLIENT_NAME: custName,
          MATCH_STATUS: "Matched",
          MATCH_SCORE: 100,
          MATCH_NOTE: "Tarik otomatis dari data pelanggan CIS",
          SOURCE_LABEL: "Sync CIS",
          NOTES: siteName ? ("Site: " + siteName) : "",
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false
        };
        subnetKeyMap[sKey] = sRec;
        allSubnetsWorking.push(sRec);
        newSubnets.push(sRec);
        custSubAdded++;
      } else {
        var aKey = vrf + "|" + parsed.ip;
        if (addrKeyMap[aKey]) return;
        var parent24 = ensureParent24_(parsed, vrf, "POP Pool", "");
        var aRec = {
          IP_RECORD_ID: nextAddrId_(),
          SUBNET_ID: parent24 ? parent24.SUBNET_ID : "",
          IP_ADDRESS: parsed.ip,
          IP_INT: String(parsed.ipInt),
          IP_VERSION: parsed.version,
          PREFIX_LEN: parsed.version === 4 ? 32 : 128,
          VRF: vrf,
          STATUS: "Active",
          ASSIGNMENT_TYPE: "Customer",
          HOSTNAME: siteName || "",
          CUSTOMER_ID: custId,
          SITE_RECORD_ID: siteId,
          INTERCONNECTION_ID: "",
          SWITCH_ID: "",
          DC_ID: "",
          VLAN_ID: "",
          RAW_CLIENT_NAME: custName,
          MATCH_STATUS: "Matched",
          MATCH_SCORE: 100,
          MATCH_NOTE: "Tarik otomatis dari data pelanggan CIS",
          MAC_ADDRESS: "",
          LIVE_STATUS: "Unknown",
          LAST_SEEN_AT: "",
          SOURCE_LABEL: "Sync CIS",
          DESCRIPTION: siteName ? ("Site: " + siteName) : clean_(cust.SERVICE_TYPE),
          NOTES: "",
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false
        };
        addrKeyMap[aKey] = aRec;
        newAddrs.push(aRec);
        custAddrAdded++;
      }
    };

    var custMap = {};
    readObjects_(DB.CUSTOMERS).forEach(function(c) {
      if (isTrue_(c.IS_DELETED)) return;
      custMap[clean_(c.CUSTOMER_ID)] = c;
      var ext = typeof parseExtendedFieldsSafe_ === "function" ? parseExtendedFieldsSafe_(c) : {};
      var ips = extractIpsFromFreeText_([c.IP_ADDRESS, ext.IP_ADDRESS, ext.IP_PUBLIC, ext.IP_PUBLIK].join(" "));
      ips.forEach(function(p) { ingestCustomerIp_(p, c, null); });
    });

    readObjects_(DB.SITES).forEach(function(st) {
      if (isTrue_(st.IS_DELETED)) return;
      var c = custMap[clean_(st.CUSTOMER_ID)];
      if (!c) return;
      var ips = extractIpsFromFreeText_([st.IP_ADDRESS, st.ADDITIONAL_IP].join(" "));
      ips.forEach(function(p) { ingestCustomerIp_(p, c, st); });
    });

    if (newSubnets.length > 0) appendObjectsBatch_(DB.IPAM_SUBNETS, newSubnets);
    if (newAddrs.length > 0) appendObjectsBatch_(DB.IPAM_ADDRESSES, newAddrs);

    logAction_(auth.actor, "SYNC", "IPAM", "FROM_CIS",
      "Sync IP dari CIS & Switch: +" + newSubnets.length + " subnet, +" + newAddrs.length + " IP (" + swAdded + " Mgmt Switch, " + custAddrAdded + " IP Pelanggan, " + custSubAdded + " Prefix Pelanggan).");

    return {
      success: true,
      subnetsAdded: newSubnets.length,
      addressesAdded: newAddrs.length,
      switchMgmtAdded: swAdded,
      customerIpsAdded: custAddrAdded,
      customerSubnetsAdded: custSubAdded,
      message: "Sync selesai: +" + newSubnets.length + " subnet & +" + newAddrs.length + " IP ditarik dari CIS & Switch (" + swAdded + " Switch Mgmt, " + (custAddrAdded + custSubAdded) + " Pelanggan)."
    };
  });
}

/**************** EXTERNAL IP DATABASE IMPORTER (MULTI-SHEET XLSX + CSV) ****************/

function sanitizeIpamCredentialText_(text) {
  var raw = clean_(text);
  if (!raw) return { text: "", redacted: false };
  var out = raw;
  out = out.replace(/user(?:name)?\s*[:=]\s*[^\s\/|,;]+(?:\s+pass(?:word)?\s*[:=]?\s*[^\s\/|,;]+)?/gi, "[CREDENTIAL REDACTED]");
  out = out.replace(/\b(?:pass|password|passwd|pwd)\s*[:=]?\s*[^\s\/|,;]+/gi, "pass: [REDACTED]");
  out = out.replace(/\b(?:root|admin|administrator)\s*[:\/=-]\s*[^\s\/|,;]+/gi, "[CREDENTIAL REDACTED]");
  out = out.replace(/(\[CREDENTIAL REDACTED\]\s*[\/|,;-]*\s*){2,}/g, "[CREDENTIAL REDACTED] ");
  out = clean_(out);
  return { text: out, redacted: out !== raw };
}

function extractVlanHintFromText_(text) {
  var s = clean_(text);
  if (!s) return "";
  var m = s.match(/\b(?:vlan|vid|vl)\s*[-:#.]?\s*(\d{1,4})\b/i);
  if (m) {
    var v = parseInt(m[1], 10);
    if (v >= 2 && v <= 4094) return String(v);
  }
  if (/^\d{1,4}(?:\.0+)?$/.test(s)) {
    var n = parseInt(s, 10);
    if (n >= 2 && n <= 4094) return String(n);
  }
  return "";
}

function isIpamBoilerplateCell_(val) {
  var s = clean_(val);
  if (!s) return true;
  if (/^(available|never|free|kosong|unused|empty|subnet\s*address|broadcast|broadcast\s*address|network\s*address|nama|noted|notes|keterangan|ok|rto|tewas|-|n\/a|none)$/i.test(s)) return true;
  if (/^255\.255\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^\d{5}(?:\.0+)?$/.test(s)) {
    var num = parseInt(s, 10);
    if (num >= 35000 && num <= 60000) return true; // Excel serial date
  }
  return false;
}

function isLikelyNetmaskLikeToken_(val) {
  var s = clean_(val);
  if (!s) return false;
  if (/^255\.255\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^\/\d{1,2}$/.test(s)) return true;
  return false;
}

function inferIspSheetMeta_(sheetName, base24Cidr) {
  var name = clean_(sheetName);
  var up = name.toUpperCase();
  var vrf = "Global Public";
  var role = "POP Pool";
  var dcHint = "";

  var parsedBase = base24Cidr ? parseIpOrCidr_(base24Cidr) : null;
  var isPriv = parsedBase ? isPrivateOrRfc1918Ipv4_(parsedBase.networkNum) : false;

  if (/\b(PTP|BACKBONE|BGP|LINK)\b/i.test(up)) {
    vrf = "Backbone PTP";
    role = "PTP Link";
  } else if (/\b(MGMT|MANAGEMENT|OOB)\b/i.test(up)) {
    vrf = "Management / OOB";
    role = "Management";
  } else if (isPriv || /\b(PRIVATE|LOCAL|WLAN|INTERNAL)\b/i.test(up)) {
    vrf = "Private / Internal";
    role = "POP Pool";
  }

  // Extract POP/DC hint before IP digits (e.g. "POP-ALPHA - 203.0.113" -> "POP-ALPHA", "DC-BETA - 198.51.100" -> "DC-BETA")
  var beforeIp = name.replace(/[-–—]?\s*(?:\d{1,3}\.){2,3}\d{1,3}(?:\/\d{1,2})?.*$/, "").trim();
  beforeIp = beforeIp.replace(/[-–—\s]+$/, "").trim();
  if (beforeIp && !/^(PRIVATE|BACKUP|PTP|WLAN|LOCAL)/i.test(beforeIp)) {
    var parts = beforeIp.split(/\s*-\s*/).map(clean_).filter(Boolean);
    dcHint = parts.length > 1 ? parts[parts.length - 1] : parts[0];
  }
  return { vrf: vrf, role: role, dcHint: dcHint, subnetName: name || (base24Cidr ? ("Pool " + base24Cidr) : "") };
}

function normalizeIpamImportHeader_(header) {
  var h = clean_(header).replace(/\*+/g, "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  var aliases = {
    CIDR: "IP_OR_CIDR",
    SUBNET: "IP_OR_CIDR",
    PREFIX: "IP_OR_CIDR",
    NETWORK: "IP_OR_CIDR",
    SEGMENT: "IP_OR_CIDR",
    SEGMENT_24: "IP_OR_CIDR",
    IP: "IP_OR_CIDR",
    IP_ADDRESS: "IP_OR_CIDR",
    IP_PUBLIC: "IP_OR_CIDR",
    IP_PUBLIK: "IP_OR_CIDR",
    IP_PREFIX: "IP_OR_CIDR",
    IP_SUBNET: "IP_OR_CIDR",
    IP_BLOCK: "IP_OR_CIDR",
    BLOK_IP: "IP_OR_CIDR",
    BLOCK: "IP_OR_CIDR",
    ADDRESS: "IP_OR_CIDR",
    HOST_IP: "IP_OR_CIDR",
    IP_CLIENT: "IP_OR_CIDR",
    IP_PELANGGAN: "IP_OR_CIDR",
    IP_PTP: "IP_OR_CIDR",
    IP_WAN: "IP_OR_CIDR",
    RANGE: "IP_OR_CIDR",
    MASK: "MASK",
    NETMASK: "MASK",
    SUBNET_MASK: "MASK",
    PREFIX_LEN: "MASK",
    SLASH: "MASK",
    CIDR_LEN: "MASK",
    ALOKASI: "RAW_CLIENT_NAME",
    CLIENT: "RAW_CLIENT_NAME",
    CLIENT_NAME: "RAW_CLIENT_NAME",
    CUSTOMER: "RAW_CLIENT_NAME",
    CUSTOMER_NAME: "RAW_CLIENT_NAME",
    NAMA_CLIENT: "RAW_CLIENT_NAME",
    NAMA_KLIEN: "RAW_CLIENT_NAME",
    NAMA_PELANGGAN: "RAW_CLIENT_NAME",
    PELANGGAN: "RAW_CLIENT_NAME",
    PERUSAHAAN: "RAW_CLIENT_NAME",
    COMPANY: "RAW_CLIENT_NAME",
    COMPANY_NAME: "RAW_CLIENT_NAME",
    TENANT: "RAW_CLIENT_NAME",
    OWNER: "RAW_CLIENT_NAME",
    USER: "RAW_CLIENT_NAME",
    NAMA: "RAW_CLIENT_NAME",
    SUBNET_NAME: "SUBNET_NAME",
    NAMA_SUBNET: "SUBNET_NAME",
    LABEL: "SUBNET_NAME",
    VRF: "VRF",
    SCOPE: "VRF",
    SECTION: "VRF",
    POOL: "VRF",
    CATEGORY: "VRF",
    KATEGORI: "VRF",
    ROLE: "ROLE",
    TYPE: "ROLE",
    ASSIGNMENT_TYPE: "ROLE",
    FUNGSI: "ROLE",
    LAYANAN: "ROLE",
    SERVICE: "ROLE",
    STATUS: "STATUS",
    STATE: "STATUS",
    KONDISI: "STATUS",
    DC: "DC_NAME",
    DATA_CENTER: "DC_NAME",
    DC_CODE: "DC_NAME",
    POP: "DC_NAME",
    CABANG: "DC_NAME",
    BRANCH: "DC_NAME",
    LOCATION: "DC_NAME",
    LOKASI: "DC_NAME",
    AREA: "DC_NAME",
    ROUTER: "HOSTNAME",
    DEVICE: "HOSTNAME",
    HOSTNAME: "HOSTNAME",
    HOSTNAME_RO_GW: "HOSTNAME",
    RO_GW: "HOSTNAME",
    SWITCH: "HOSTNAME",
    PERANGKAT: "HOSTNAME",
    VLAN: "VLAN_ID",
    VLAN_ID: "VLAN_ID",
    GATEWAY: "GATEWAY",
    GW: "GATEWAY",
    GATEWAY_ROUTER: "GATEWAY_ROUTER",
    MAC: "MAC_ADDRESS",
    MAC_ADDRESS: "MAC_ADDRESS",
    DESCRIPTION: "DESCRIPTION",
    DESC: "DESCRIPTION",
    KETERANGAN: "NOTES",
    NOTES: "NOTES",
    NOTED: "NOTES",
    CATATAN: "NOTES",
    REMARK: "NOTES",
    REMARKS: "NOTES",
    SITE: "SITE_HINT",
    SITE_NAME: "SITE_HINT",
    OWNER_ENTITY: "OWNER_ENTITY",
    ENTITY: "OWNER_ENTITY",
    ENTITAS: "OWNER_ENTITY",
    TENANT_ENTITY: "TENANT_ENTITY",
    TENANT: "TENANT_ENTITY",
    REGION: "REGION_CODE",
    REGION_CODE: "REGION_CODE",
    GATEWAY_INTERFACE: "GATEWAY_INTERFACE",
    INTERFACE: "GATEWAY_INTERFACE",
    TICKET_NO: "TICKET_NO",
    TIKET: "TICKET_NO",
    WO: "TICKET_NO",
    TAGS: "TAGS",
    TAG: "TAGS"
  };
  return aliases[h] || h;
}

function normalizeIpamImportStatus_(raw) {
  var s = clean_(raw).toLowerCase();
  if (!s || s === "active" || s === "aktif" || s === "used" || s === "terpakai" || s === "allocated" || s === "assigned" || s === "up" || s === "online") return "Active";
  if (s === "free" || s === "available" || s === "kosong" || s === "unused" || s === "idle") return "Available";
  if (s === "reserved" || s === "booking" || s === "booked" || s === "cadangan") return "Reserved";
  if (s === "dhcp" || s === "dynamic" || s === "pppoe" || s === "cgnat") return "DHCP/Dynamic";
  if (s === "deprecated" || s === "inactive" || s === "churn" || s === "terminate" || s === "nonaktif" || s === "offline" || s === "down") return "Deprecated";
  if (s === "conflict" || s === "bentrok") return "Conflict";
  return "Active";
}

function extractSheetCidrHint_(sheetName) {
  var s = clean_(sheetName).replace(/_/g, "/");
  var m = s.match(/((?:\d{1,3}\.){3}\d{1,3}\/\d{1,2})/);
  if (m) return parseIpOrCidr_(m[1]);
  var m2 = s.match(/((?:\d{1,3}\.){3}\d{1,3})/);
  if (m2) return parseIpOrCidr_(m2[1] + "/24");
  var m3 = s.match(/(?:^|[^0-9.])(\d{1,3}\.\d{1,3}\.\d{1,3})(?:[^0-9.]|$)/);
  if (m3) return parseIpOrCidr_(m3[1] + ".0/24");
  return null;
}

function findIpamHeaderRowIndex_(grid) {
  var maxScan = Math.min(grid.length, 10);
  for (var r = 0; r < maxScan; r++) {
    var mapped = (grid[r] || []).map(normalizeIpamImportHeader_);
    if (mapped.indexOf("IP_OR_CIDR") !== -1) return r;
  }
  return 0;
}

function detectIspSlash24Sheet_(grid, headerRowIdx, ipColIdx, sheetCidrHint) {
  var prefixCounts = {};
  var ipRows = 0;
  for (var r = headerRowIdx + 1; r < grid.length; r++) {
    var cell = clean_((grid[r] || [])[ipColIdx]);
    if (!cell) continue;
    var m = cell.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})(?:\/\d{1,2})?$/);
    if (!m) continue;
    var p = parseIpOrCidr_(m[1] + "." + m[2]);
    if (!p || p.version !== 4) continue;
    var p24 = m[1] + ".0/24";
    prefixCounts[p24] = (prefixCounts[p24] || 0) + 1;
    ipRows++;
  }
  if (ipRows < 30) return null;
  var best24 = "";
  var bestCnt = 0;
  Object.keys(prefixCounts).forEach(function(k) {
    if (prefixCounts[k] > bestCnt) {
      bestCnt = prefixCounts[k];
      best24 = k;
    }
  });
  if (bestCnt >= 30 && (bestCnt / ipRows) >= 0.7) {
    return parseIpOrCidr_(best24);
  }
  if (sheetCidrHint && sheetCidrHint.version === 4 && sheetCidrHint.prefixLen === 24 && ipRows >= 30) {
    return sheetCidrHint;
  }
  return null;
}

function parseIpamImportRows_(input) {
  var isObj = input && typeof input === "object";
  var sourceFormat = "CSV";
  var sheetsToParse = [];

  if (isObj && clean_(input.xlsxBase64)) {
    sourceFormat = "XLSX";
    var allSheets = parseXlsxBase64AllSheets_(input.xlsxBase64);
    var requestedSheet = clean_(input.sheetName);
    allSheets.forEach(function(sh) {
      if (requestedSheet && sh.name !== requestedSheet) return;
      if (!requestedSheet && /^(panduan|guide|referensi|reference|petunjuk|hostname|vlan\s*database|ipv6|audit\s*ip|sheet\d+)$/i.test(clean_(sh.name))) return;
      if (sh.grid && sh.grid.length >= 2) {
        sheetsToParse.push({ name: sh.name, grid: sh.grid });
      }
    });
    if (!sheetsToParse.length && allSheets.length) {
      sheetsToParse.push({ name: allSheets[0].name, grid: allSheets[0].grid || [] });
    }
  } else {
    var csvText = isObj ? String(input.csvText || "") : String(input || "");
    sheetsToParse.push({ name: "CSV", grid: parseCsvText_(csvText) });
  }

  var cisIndex = buildIpamCisCustomerIndex_();
  var dcs = readObjects_(DB.DC);
  var resolveDcId_ = function(dcText) {
    var t = clean_(dcText).toLowerCase();
    if (!t) return "";
    for (var i = 0; i < dcs.length; i++) {
      if (clean_(dcs[i].DC_CODE).toLowerCase() === t || clean_(dcs[i].DC_NAME).toLowerCase() === t || clean_(dcs[i].DC_ID).toLowerCase() === t) {
        return clean_(dcs[i].DC_ID);
      }
    }
    for (var j = 0; j < dcs.length; j++) {
      var code = clean_(dcs[j].DC_CODE).toLowerCase();
      var name = clean_(dcs[j].DC_NAME).toLowerCase();
      if ((name && name.indexOf(t) !== -1) || (code && code.length >= 3 && t.indexOf(code) !== -1)) {
        return clean_(dcs[j].DC_ID);
      }
    }
    return "";
  };

  var matchCache = {};
  var cachedMatch_ = function(label, parsed, role, status) {
    var ipHit = (parsed && cisIndex.ipIndex) ? (cisIndex.ipIndex[parsed.cidr] || cisIndex.ipIndex[parsed.ip]) : null;
    if (ipHit) return matchIpamClientToCis_(label, parsed, cisIndex, role, status);
    var ck = clean_(label).toLowerCase() + "|" + clean_(role).toLowerCase() + "|" + clean_(status).toLowerCase();
    if (!matchCache.hasOwnProperty(ck)) {
      matchCache[ck] = matchIpamClientToCis_(label, parsed, cisIndex, role, status);
    }
    return matchCache[ck];
  };

  var preview = [];
  var skippedTemplateRows = 0;
  var redactedCredentials = 0;
  var sheetsRead = [];

  var cleanAndRedact_ = function(val) {
    var r = sanitizeIpamCredentialText_(val);
    if (r.redacted) redactedCredentials++;
    return r.text;
  };

  var pushItem_ = function(opts) {
    var parsed = opts.parsed;
    var isSubnet = opts.isSubnet;
    var label = cleanAndRedact_(opts.rawClientName || "");
    var subName = cleanAndRedact_(opts.subnetName || "");
    var hostname = cleanAndRedact_(opts.hostname || "");
    var desc = cleanAndRedact_(opts.description || "");
    var notes = cleanAndRedact_(opts.notes || "");
    var vrf = opts.vrf || inferDefaultVrfForParsedIp_(parsed, opts.role);
    var role = opts.role || (isSubnet ? (parsed.version === 4 && parsed.prefixLen <= 22 ? "Aggregate" : (label ? "Customer Static" : "POP Pool")) : "Customer");
    var normStatus = normalizeIpamImportStatus_(opts.status);
    var mRes = cachedMatch_(label, parsed, role, normStatus);
    var matchedCust = mRes.customerId ? cisIndex.byId[mRes.customerId] : null;

    var entImport = inferIpamEntityAndTags_(
      parsed, vrf, role,
      [opts.sheetName, subName, label, desc, notes, opts.dcName].join(" "),
      opts.ownerEntity, opts.tenantEntity, opts.tags
    );
    var regionCode = clean_(opts.regionCode).toUpperCase() || extractIpamRegionCode_([opts.sheetName, subName, notes].join(" "), opts.dcName);

    preview.push({
      rowNumber: opts.rowNumber || 1,
      sheetName: opts.sheetName || "",
      recordType: isSubnet ? "SUBNET" : "ADDRESS",
      ipOrCidr: isSubnet ? parsed.cidr : parsed.ip,
      parsed: parsed,
      rawClientName: label,
      subnetName: subName || (label ? label + " (" + parsed.cidr + ")" : parsed.cidr),
      vrf: vrf,
      role: role,
      status: isSubnet && normStatus === "Available" ? "Free" : normStatus,
      dcId: opts.dcId || resolveDcId_(opts.dcName),
      dcName: clean_(opts.dcName),
      regionCode: regionCode,
      ownerEntity: entImport.ownerEntity,
      tenantEntity: entImport.tenantEntity,
      tags: entImport.tags,
      vlanId: clean_(opts.vlanId),
      gateway: clean_(opts.gateway),
      gatewayRouter: cleanAndRedact_(opts.gatewayRouter || ""),
      gatewayInterface: clean_(opts.gatewayInterface),
      ticketNo: clean_(opts.ticketNo),
      hostname: hostname,
      macAddress: clean_(opts.macAddress),
      description: desc,
      notes: notes,
      matchStatus: mRes.matchStatus,
      matchScore: mRes.matchScore,
      matchNote: mRes.matchNote,
      customerId: mRes.customerId,
      siteRecordId: mRes.siteRecordId || "",
      customerName: matchedCust ? matchedCust.customerName : "",
      customerStatus: matchedCust ? matchedCust.customerStatus : "",
      candidates: mRes.candidates || []
    });
  };

  sheetsToParse.forEach(function(sh) {
    var grid = sh.grid || [];
    if (grid.length < 2) return;
    var headerRowIdx = findIpamHeaderRowIndex_(grid);
    var rawHeaders = grid[headerRowIdx] || [];
    var mappedHeaders = rawHeaders.map(normalizeIpamImportHeader_);

    // Prevent secondary IP columns (like "IP PUBLIC" in Private PTP sheets) from overriding main "IP Address"
    var seenIpCol = -1;
    for (var hi = 0; hi < mappedHeaders.length; hi++) {
      if (mappedHeaders[hi] === "IP_OR_CIDR") {
        if (seenIpCol === -1) seenIpCol = hi;
        else mappedHeaders[hi] = "NOTES";
      }
    }
    if (seenIpCol === -1) return;

    sheetsRead.push(sh.name);
    var sheetCidrHint = extractSheetCidrHint_(sh.name);
    var headerRowText = rawHeaders.join(" ");
    var isCompact24Sheet = /segment\s*\(\s*\/24\s*\)/i.test(headerRowText) || (/private\s*local/i.test(sh.name) && mappedHeaders.indexOf("GATEWAY_ROUTER") !== -1);
    var ispBase24 = !isCompact24Sheet ? detectIspSlash24Sheet_(grid, headerRowIdx, seenIpCol, sheetCidrHint) : null;

    // MODE 1: ISP Full /24 Host-Table Sheet (e.g. 256-row public/PTP /24 spreadsheets with merged block labels)
    if (ispBase24) {
      var meta24 = inferIspSheetMeta_(sh.name, ispBase24.cidr);
      var baseNet = ispBase24.networkNum;
      var baseBcast = ispBase24.broadcastNum;
      var baseDcId = resolveDcId_(meta24.dcHint);

      // Emit Parent /24 Pool once
      pushItem_({
        rowNumber: headerRowIdx + 1,
        sheetName: sh.name,
        parsed: ispBase24,
        isSubnet: true,
        rawClientName: "",
        subnetName: meta24.subnetName,
        vrf: meta24.vrf,
        role: meta24.role,
        status: "Active",
        dcId: baseDcId,
        dcName: meta24.dcHint,
        notes: "Parent /24 dari sheet " + clean_(sh.name)
      });

      var colIp = seenIpCol;
      var colBlock = colIp > 0 ? 0 : -1;
      var colMask = colIp + 1;
      var colDesc = colIp + 2;
      var colNote = colIp + 3;
      var hasExplicitVlanCol = (mappedHeaders[colDesc] === "VLAN_ID");

      // Pass 1: Detect explicit child sub-subnets (/25../31) inside this /24
      var childSubnets = [];
      var childCidrSeen = {};

      var extractCidrInBase24_ = function(txt) {
        var s = clean_(txt);
        if (!s) return null;
        var m = s.match(/((?:\d{1,3}\.){3}\d{1,3}\s*\/\s*\d{1,2})/);
        if (!m) return null;
        var p = parseIpOrCidr_(m[1].replace(/\s+/g, ""));
        if (!p || p.version !== 4 || p.prefixLen <= 24 || p.prefixLen > 31) return null;
        if (p.networkNum < baseNet || p.broadcastNum > baseBcast) return null;
        return p;
      };

      for (var r1 = headerRowIdx + 1; r1 < grid.length; r1++) {
        var row1 = grid[r1] || [];
        var cA = colBlock >= 0 ? clean_(row1[colBlock]) : "";
        var cB = clean_(row1[colIp]);
        var cC = clean_(row1[colMask]);
        var cD = clean_(row1[colDesc]);
        var cE = clean_(row1[colNote]);

        var candSub = extractCidrInBase24_(cB) || extractCidrInBase24_(cA);
        if (!candSub && (/subnet\s*address/i.test(cD) || /subnet\s*address/i.test(cC))) {
          var pIpOnly = parseIpOrCidr_(cB);
          var maskLen = ipv4MaskToPrefixLen_(cC);
          if (pIpOnly && pIpOnly.version === 4 && maskLen !== null && maskLen >= 25 && maskLen <= 30) {
            var pSub = parseIpOrCidr_(pIpOnly.ip + "/" + maskLen);
            if (pSub && pSub.isNetworkAddress && pSub.networkNum >= baseNet && pSub.broadcastNum <= baseBcast) {
              candSub = pSub;
            }
          }
        }
        if (!candSub || childCidrSeen[candSub.cidr]) continue;

        // Determine block owner: strip "Network x.x.x.x/yy" from Col A, else look ahead 1-2 rows (skipping pure "GATEWAY")
        var owner = clean_(cA.replace(/network\s*(?:\d{1,3}\.){3}\d{1,3}\s*\/\s*\d{1,2}/ig, "").replace(/(?:\d{1,3}\.){3}\d{1,3}\s*\/\s*\d{1,2}/g, ""));
        if (isIpamBoilerplateCell_(owner) || /^gateway$/i.test(owner)) owner = "";
        var nextRow = grid[r1 + 1] || [];
        var nextRow2 = grid[r1 + 2] || [];
        var nextA = colBlock >= 0 ? clean_(nextRow[colBlock]) : "";
        var nextA2 = colBlock >= 0 ? clean_(nextRow2[colBlock]) : "";
        var nextE = clean_(nextRow[colNote]);
        if (!owner && nextA && !isIpamBoilerplateCell_(nextA) && !/^network\b/i.test(nextA) && !/^gateway$/i.test(nextA)) {
          owner = nextA;
        }
        if (!owner && nextA2 && !isIpamBoilerplateCell_(nextA2) && !/^network\b/i.test(nextA2) && !/^gateway$/i.test(nextA2)) {
          owner = nextA2;
        }
        if (!owner && !isIpamBoilerplateCell_(cE) && !/^vlan/i.test(cE)) {
          owner = cE;
        }

        // Skip unallocated/FREE child block boundaries with no owner and no populated hosts inside
        var hasPopulatedHostInside = false;
        var blockGw = "";
        var blockVlan = extractVlanHintFromText_(owner + " " + cD + " " + cE + " " + nextE);
        for (var scan = r1; scan < Math.min(grid.length, r1 + candSub.totalAddresses + 1); scan++) {
          var sr = grid[scan] || [];
          var sp = parseIpOrCidr_(clean_(sr[colIp]).replace(/\/\d{1,2}$/, ""));
          if (!sp || sp.version !== 4 || sp.ipInt < candSub.networkNum || sp.ipInt > candSub.broadcastNum) continue;
          var sA = colBlock >= 0 ? clean_(sr[colBlock]) : "";
          var sC = clean_(sr[colMask]);
          var sD = clean_(sr[colDesc]);
          var sE = clean_(sr[colNote]);
          if (/\bgateway\b|\bgw\b/i.test(sD + " " + sC) && !blockGw && sp.ipInt > candSub.networkNum && sp.ipInt < candSub.broadcastNum) {
            blockGw = sp.ip;
          }
          if (!blockVlan) blockVlan = extractVlanHintFromText_(sD + " " + sE);
          if ((!isIpamBoilerplateCell_(sA) && !/^network\b/i.test(sA)) || (!isIpamBoilerplateCell_(sC) && !isLikelyNetmaskLikeToken_(sC)) || !isIpamBoilerplateCell_(sD) || !isIpamBoilerplateCell_(sE)) {
            if (sp.ipInt !== candSub.networkNum && sp.ipInt !== candSub.broadcastNum) {
              hasPopulatedHostInside = true;
            }
          }
        }
        if (!owner && !hasPopulatedHostInside) continue;

        childCidrSeen[candSub.cidr] = true;
        var subRole = meta24.vrf === "Backbone PTP" ? "PTP Link" :
          (/\b(loopback)\b/i.test(owner) ? "Loopback" :
          (/\b(ptp|p2p|core|uplink|backbone|transit|peering|server\s*farm)\b/i.test(owner) ? "PTP Link" :
          (/\b(pppoe|broadband|cgnat|dhcp|pool)\b/i.test(owner) ? "Dynamic Pool" :
          (owner ? "Customer Static" : "POP Pool"))));
        var subNoteParts = [];
        for (var exC = colNote; exC < row1.length; exC++) {
          var vEx = clean_(row1[exC]);
          if (vEx && !isIpamBoilerplateCell_(vEx) && vEx !== owner) subNoteParts.push(vEx);
        }
        var childObj = {
          parsed: candSub,
          owner: owner,
          ownerLow: owner.toLowerCase(),
          vlanId: blockVlan,
          gateway: blockGw,
          role: subRole
        };
        childSubnets.push(childObj);
        pushItem_({
          rowNumber: r1 + 1,
          sheetName: sh.name,
          parsed: candSub,
          isSubnet: true,
          rawClientName: owner,
          subnetName: owner ? (owner + " (" + candSub.cidr + ")") : candSub.cidr,
          vrf: meta24.vrf,
          role: subRole,
          status: owner || hasPopulatedHostInside ? "Active" : "Free",
          dcId: baseDcId,
          dcName: meta24.dcHint,
          vlanId: blockVlan,
          gateway: blockGw,
          notes: subNoteParts.join(" · ")
        });
      }

      // Pass 2: Emit populated host IPs (skipping empty / KOSONG / Subnet / Broadcast / redundant blank child rows)
      var seenHostIp = {};
      for (var r2 = headerRowIdx + 1; r2 < grid.length; r2++) {
        var row2 = grid[r2] || [];
        var ipCell = clean_(row2[colIp]);
        if (!ipCell) continue;
        // Strip accidental /prefix on a host row (subnet already captured in Pass 1)
        var ipOnlyStr = ipCell.replace(/\s*\/\s*\d{1,2}$/, "");
        var hp = parseIpOrCidr_(ipOnlyStr);
        if (!hp || hp.version !== 4) continue;
        if (hp.ipInt < baseNet || hp.ipInt > baseBcast) continue; // Ignore copy-paste typo octets outside sheet /24
        if (seenHostIp[hp.ip]) continue;

        var hA = colBlock >= 0 ? clean_(row2[colBlock]) : "";
        var hC = clean_(row2[colMask]);
        var hD = clean_(row2[colDesc]);
        var hE = clean_(row2[colNote]);

        // Skip pure Subnet Address / Broadcast / Network boundary markers
        if (/subnet\s*address|broadcast/i.test(hD) || /subnet\s*address|broadcast/i.test(hC) || /^network\s+\d/i.test(hA)) {
          continue;
        }
        if (hp.ipInt === baseNet || hp.ipInt === baseBcast) continue;

        var blockOwner = isIpamBoilerplateCell_(hA) || /^network\b/i.test(hA) || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/\d{1,2}$/.test(hA) ? "" : hA;
        var colCInfo = (!isLikelyNetmaskLikeToken_(hC) && !isIpamBoilerplateCell_(hC)) ? hC : "";
        var colDVlan = hasExplicitVlanCol ? extractVlanHintFromText_(hD) : "";
        var colDInfo = (!hasExplicitVlanCol && !isIpamBoilerplateCell_(hD)) ? hD : "";

        var extraParts = [];
        for (var ec = colNote; ec < row2.length; ec++) {
          var ev = clean_(row2[ec]);
          if (ev && !isIpamBoilerplateCell_(ev)) extraParts.push(ev);
        }
        var vlanHint = colDVlan || extractVlanHintFromText_([blockOwner, colCInfo, colDInfo].concat(extraParts).join(" "));

        // Find tightest emitted child subnet covering this IP
        var coveringChild = null;
        for (var ci = 0; ci < childSubnets.length; ci++) {
          var cs = childSubnets[ci];
          if (hp.ipInt >= cs.parsed.networkNum && hp.ipInt <= cs.parsed.broadcastNum) {
            if (!coveringChild || cs.parsed.prefixLen > coveringChild.parsed.prefixLen) coveringChild = cs;
          }
        }
        // Skip child subnet's own network/broadcast boundaries unless host has explicit detail
        var hasHostSpecificDetail = !!(colCInfo || colDInfo || extraParts.length || colDVlan);
        if (coveringChild && coveringChild.parsed.prefixLen <= 30 && (hp.ipInt === coveringChild.parsed.networkNum || hp.ipInt === coveringChild.parsed.broadcastNum) && !hasHostSpecificDetail) {
          continue;
        }
        // Skip completely empty rows
        if (!blockOwner && !hasHostSpecificDetail) continue;
        // If covered by a child subnet that ALREADY owns this exact blockOwner and this host row adds no unique info, skip redundant placeholder row
        if (coveringChild && !hasHostSpecificDetail && coveringChild.ownerLow && blockOwner.toLowerCase() === coveringChild.ownerLow) {
          continue;
        }

        // Compose clean RAW_CLIENT_NAME, HOSTNAME, DESCRIPTION, NOTES
        var isGwRow = /\bgateway\b|\bgw\b/i.test(colCInfo + " " + colDInfo + " " + blockOwner);
        var hostClient = "";
        var hostName = "";
        var hostDesc = "";
        var hostNotes = extraParts.slice();

        if (isGwRow) {
          hostClient = blockOwner || colCInfo || colDInfo || "Gateway";
          if (colDInfo && colDInfo !== hostClient) hostDesc = colDInfo;
          else if (colCInfo && colCInfo !== hostClient) hostDesc = colCInfo;
        } else {
          // Prefer specific host client/device name; keep blockOwner context
          if (colCInfo && colDInfo && colCInfo.toLowerCase() !== colDInfo.toLowerCase()) {
            hostClient = blockOwner || colCInfo;
            hostName = colCInfo;
            hostDesc = colDInfo;
          } else {
            var specific = colDInfo || colCInfo;
            if (blockOwner && specific && blockOwner.toLowerCase() !== specific.toLowerCase()) {
              // If blockOwner is generic pool/VLAN/PTP label, promote specific as primary client/device
              if (/\b(vlan|pool|alokasi|public|server\s*farm|loopback|ptp|core|via|soho|broadband|pppoe)\b/i.test(blockOwner)) {
                hostClient = specific;
                hostDesc = blockOwner;
              } else {
                hostClient = blockOwner;
                hostDesc = specific;
              }
            } else {
              hostClient = specific || blockOwner || (extraParts.length ? extraParts[0] : "");
              if (hostClient && extraParts.length && hostClient === extraParts[0]) hostNotes = extraParts.slice(1);
            }
          }
        }
        if (!hostClient && !hostDesc && !hostNotes.length) continue;

        var hostRole = isGwRow ? "Reserved" :
          (meta24.vrf === "Backbone PTP" ? "PTP Link" :
          (/\b(loopback|ro-|sw-|rt-|core|dist|agg|router|switch|bng|bras|olt|peering|gateway|server|vm|esxi|proxmox|nms|dns|ntp)\b/i.test(hostClient + " " + hostDesc) ? "Infrastructure" : "Customer"));
        var hostStatus = isGwRow ? "Reserved" : "Active";

        seenHostIp[hp.ip] = true;
        pushItem_({
          rowNumber: r2 + 1,
          sheetName: sh.name,
          parsed: hp,
          isSubnet: false,
          rawClientName: hostClient,
          vrf: meta24.vrf,
          role: hostRole,
          status: hostStatus,
          dcId: baseDcId,
          dcName: meta24.dcHint,
          vlanId: vlanHint || (coveringChild ? coveringChild.vlanId : ""),
          hostname: hostName,
          description: hostDesc,
          notes: hostNotes.join(" · ")
        });
      }
      return;
    }

    // MODE 2: Compact /24 Summary Sheet (e.g. "PRIVATE LOCAL" with "10.99.10" -> "10.99.10.0/24")
    if (isCompact24Sheet) {
      for (var rc = headerRowIdx + 1; rc < grid.length; rc++) {
        var rVals = grid[rc] || [];
        var cObj = { IP_OR_CIDR: "", DC_NAME: "", GATEWAY_ROUTER: "", HOSTNAME: "", RAW_CLIENT_NAME: "", NOTES: "" };
        mappedHeaders.forEach(function(key, idx) {
          var v = clean_(rVals[idx]);
          if (!v) return;
          if (cObj.hasOwnProperty(key)) {
            if (!cObj[key]) cObj[key] = v;
            else if (key === "NOTES") cObj[key] += " · " + v;
          } else if (idx >= 4) {
            cObj.NOTES = cObj.NOTES ? (cObj.NOTES + " · " + v) : v;
          }
        });
        if (!cObj.IP_OR_CIDR) continue;
        // Skip empty / KOSONG ranges like "10.99.1-9"
        if (/kosong|free|unused/i.test(cObj.DC_NAME) || /kosong|free|unused/i.test(cObj.RAW_CLIENT_NAME)) continue;
        if (/-/.test(cObj.IP_OR_CIDR)) continue;
        if (!cObj.DC_NAME && !cObj.RAW_CLIENT_NAME && !cObj.HOSTNAME && !cObj.GATEWAY_ROUTER) continue;

        var segRaw = cObj.IP_OR_CIDR;
        if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(segRaw)) segRaw = segRaw + ".0/24";
        else if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(segRaw)) segRaw = segRaw + "/24";
        var pSeg = parseIpOrCidr_(segRaw);
        if (!pSeg || pSeg.version !== 4) continue;

        var allocLabel = (cObj.RAW_CLIENT_NAME && !/^unknown$/i.test(cObj.RAW_CLIENT_NAME)) ? cObj.RAW_CLIENT_NAME : "";
        var isMgmt = /\b(mgmt|management|oob|onu)\b/i.test(allocLabel + " " + cObj.HOSTNAME);
        var cVrf = isMgmt ? "Management / OOB" : "Private / Internal";
        var cRole = isMgmt ? "Management" : "POP Pool";
        var cNotes = [];
        if (cObj.GATEWAY_ROUTER) cNotes.push("Router GW: " + cObj.GATEWAY_ROUTER);
        if (cObj.HOSTNAME) cNotes.push("GW Host: " + cObj.HOSTNAME);
        if (cObj.NOTES) cNotes.push(cObj.NOTES);

        pushItem_({
          rowNumber: rc + 1,
          sheetName: sh.name,
          parsed: pSeg,
          isSubnet: true,
          rawClientName: allocLabel || cObj.HOSTNAME || (cObj.DC_NAME ? ("Private Pool " + cObj.DC_NAME) : ""),
          subnetName: [allocLabel || ("Private " + cObj.DC_NAME), cObj.HOSTNAME].filter(Boolean).join(" — ") || pSeg.cidr,
          vrf: cVrf,
          role: cRole,
          status: "Active",
          dcName: cObj.DC_NAME,
          hostname: cObj.HOSTNAME,
          notes: cNotes.join(" · ")
        });
      }
      return;
    }

    // MODE 3: Standard WizeHub CSV / XLSX Import
    for (var i = headerRowIdx + 1; i < grid.length; i++) {
      var rowVals = grid[i];
      if (isTemplateLegendOrSampleRow_(rowVals, mappedHeaders)) {
        skippedTemplateRows++;
        continue;
      }

      var rawObj = {
        IP_OR_CIDR: "", MASK: "", RAW_CLIENT_NAME: "", SUBNET_NAME: "",
        VRF: "", ROLE: "", STATUS: "", DC_NAME: "", HOSTNAME: "",
        VLAN_ID: "", GATEWAY: "", GATEWAY_ROUTER: "", GATEWAY_INTERFACE: "",
        MAC_ADDRESS: "", DESCRIPTION: "", NOTES: "", SITE_HINT: "",
        OWNER_ENTITY: "", TENANT_ENTITY: "", REGION_CODE: "", TICKET_NO: "", TAGS: ""
      };
      mappedHeaders.forEach(function(key, idx) {
        if (rawObj.hasOwnProperty(key) && rowVals[idx] !== undefined && clean_(rowVals[idx]) !== "") {
          if (!rawObj[key]) rawObj[key] = clean_(rowVals[idx]);
          else if (key === "NOTES" || key === "DESCRIPTION") rawObj[key] += " | " + clean_(rowVals[idx]);
        }
      });

      if (!rawObj.IP_OR_CIDR) continue;
      if (/^\[CONTOH\]/i.test(rawObj.RAW_CLIENT_NAME) || /^\[CONTOH\]/i.test(rawObj.SUBNET_NAME)) {
        skippedTemplateRows++;
        continue;
      }

      // If IP_OR_CIDR is just a last-octet number (e.g. "10") and sheet name had a /24 hint!
      var ipRawText = rawObj.IP_OR_CIDR;
      if (/^\d{1,3}$/.test(ipRawText) && sheetCidrHint && sheetCidrHint.version === 4 && sheetCidrHint.prefixLen === 24) {
        var oct = parseInt(ipRawText, 10);
        if (oct >= 0 && oct <= 255) {
          ipRawText = uint32ToIpv4_((sheetCidrHint.networkNum + oct) >>> 0);
        }
      }

      var isInfraRoleHint = /^(aggregate|pop pool|dynamic pool|management|ptp link|loopback|reserved|infrastructure)$/i.test(rawObj.ROLE);
      var clientLabel = rawObj.RAW_CLIENT_NAME || (isInfraRoleHint ? "" : (rawObj.SUBNET_NAME || rawObj.DESCRIPTION));
      var normStatus = normalizeIpamImportStatus_(rawObj.STATUS);
      var dcId = resolveDcId_(rawObj.DC_NAME);
      var notesCombined = [
        rawObj.SITE_HINT ? ("Site: " + rawObj.SITE_HINT) : "",
        rawObj.GATEWAY_ROUTER ? ("Router GW: " + rawObj.GATEWAY_ROUTER) : "",
        rawObj.NOTES
      ].filter(Boolean).join(" · ");

      // Handle IPv4 Range (e.g. 203.0.113.10-14)
      var rangeParsed = parseIpv4Range_(ipRawText);
      var parsedList = [];
      if (rangeParsed) {
        if (rangeParsed.exactCidr) {
          parsedList.push(rangeParsed.exactCidr);
        } else {
          rangeParsed.hosts.forEach(function(hIp) {
            var hp = parseIpOrCidr_(hIp);
            if (hp) parsedList.push(hp);
          });
        }
      } else {
        // Only apply optional MASK column when IP itself is the network boundary; never collapse host IPs!
        var singleP = null;
        if (ipRawText.indexOf("/") !== -1) {
          singleP = parseIpOrCidr_(ipRawText);
        } else if (rawObj.MASK && ipv4MaskToPrefixLen_(rawObj.MASK) !== null) {
          var withMask = parseIpOrCidr_(ipRawText, rawObj.MASK);
          if (withMask && withMask.isNetworkAddress && withMask.prefixLen < 32) {
            singleP = withMask;
          } else {
            singleP = parseIpOrCidr_(ipRawText);
          }
        } else {
          singleP = parseIpOrCidr_(ipRawText);
        }
        if (singleP) parsedList.push(singleP);
      }

      if (!parsedList.length) {
        preview.push({
          rowNumber: i + 1,
          sheetName: sh.name,
          recordType: "INVALID",
          ipOrCidr: ipRawText,
          rawClientName: cleanAndRedact_(clientLabel),
          vrf: rawObj.VRF || "Global Public",
          status: "INVALID",
          matchStatus: "Invalid",
          matchScore: 0,
          matchNote: "Format IP / CIDR tidak valid: '" + ipRawText + "'",
          customerId: "",
          customerName: "",
          candidates: [],
          data: rawObj
        });
        continue;
      }

      parsedList.forEach(function(parsed) {
        var isSubnet = parsed.explicitPrefix && ((parsed.version === 4 && parsed.prefixLen < 32) || (parsed.version === 6 && parsed.prefixLen < 128));
        pushItem_({
          rowNumber: i + 1,
          sheetName: sh.name,
          parsed: parsed,
          isSubnet: isSubnet,
          rawClientName: clientLabel,
          subnetName: rawObj.SUBNET_NAME,
          vrf: rawObj.VRF,
          role: rawObj.ROLE,
          status: normStatus,
          dcId: dcId,
          dcName: rawObj.DC_NAME,
          regionCode: rawObj.REGION_CODE,
          ownerEntity: rawObj.OWNER_ENTITY,
          tenantEntity: rawObj.TENANT_ENTITY,
          tags: rawObj.TAGS,
          vlanId: rawObj.VLAN_ID || extractVlanHintFromText_(notesCombined),
          gateway: rawObj.GATEWAY,
          gatewayRouter: rawObj.GATEWAY_ROUTER,
          gatewayInterface: rawObj.GATEWAY_INTERFACE,
          ticketNo: rawObj.TICKET_NO,
          hostname: rawObj.HOSTNAME,
          macAddress: rawObj.MAC_ADDRESS,
          description: rawObj.DESCRIPTION,
          notes: notesCombined
        });
      });
    }
  });

  if (!preview.length) {
    throw new Error("Tidak ada baris IP / Subnet valid ditemukan. Pastikan terdapat kolom IP / CIDR / Subnet.");
  }

  preview._meta = {
    sourceFormat: sourceFormat,
    sheetsRead: sheetsRead,
    skippedTemplateRows: skippedTemplateRows,
    redactedCredentials: redactedCredentials
  };
  return preview;
}

function apiPreviewIpamImport(sessionToken, payloadOrCsv) {
  requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  var rows = parseIpamImportRows_(payloadOrCsv);
  var meta = rows._meta || {};

  return {
    success: true,
    sourceFormat: meta.sourceFormat || "CSV",
    sheetsRead: meta.sheetsRead || [],
    skippedTemplateRows: meta.skippedTemplateRows || 0,
    redactedCredentials: meta.redactedCredentials || 0,
    totalRows: rows.length,
    subnetRows: rows.filter(function(r) { return r.recordType === "SUBNET"; }).length,
    addressRows: rows.filter(function(r) { return r.recordType === "ADDRESS"; }).length,
    matchedCount: rows.filter(function(r) { return r.matchStatus === "Matched"; }).length,
    reviewCount: rows.filter(function(r) { return r.matchStatus === "Review"; }).length,
    unmatchedCount: rows.filter(function(r) { return r.matchStatus === "Unmatched"; }).length,
    infraCount: rows.filter(function(r) { return r.matchStatus === "Infrastructure" || r.matchStatus === "Free"; }).length,
    invalidCount: rows.filter(function(r) { return r.recordType === "INVALID"; }).length,
    rows: rows.slice(0, 300).map(function(r) {
      return {
        rowNumber: r.rowNumber,
        sheetName: r.sheetName,
        recordType: r.recordType,
        ipOrCidr: r.ipOrCidr,
        vrf: r.vrf,
        role: r.role,
        status: r.status,
        rawClientName: r.rawClientName,
        matchStatus: r.matchStatus,
        matchScore: r.matchScore,
        matchNote: r.matchNote,
        customerId: r.customerId,
        customerName: r.customerName,
        customerStatus: r.customerStatus,
        vlanId: r.vlanId,
        dcName: r.dcName
      };
    })
  };
}

function apiCommitIpamImport(sessionToken, payloadOrCsv, options) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  options = options || {};

  return withLock_(function() {
    var rows = parseIpamImportRows_(payloadOrCsv);
    var meta = rows._meta || {};
    var srcLabel = meta.sourceFormat === "XLSX" ? "Import XLSX" : "Import CSV";
    var autoCreateParent = options.autoCreateParentSubnet !== false;
    var now = new Date();

    var allSubnetsRaw = readObjects_(DB.IPAM_SUBNETS);
    var allAddrsRaw = readObjects_(DB.IPAM_ADDRESSES);
    var allSubnets = allSubnetsRaw.filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrs = allAddrsRaw.filter(function(a) { return !isTrue_(a.IS_DELETED); });

    var subKeyMap = {};
    allSubnets.forEach(function(s) { subKeyMap[clean_(s.VRF) + "|" + clean_(s.CIDR)] = s; });
    var addrKeyMap = {};
    allAddrs.forEach(function(a) { addrKeyMap[clean_(a.VRF) + "|" + clean_(a.IP_ADDRESS)] = a; });

    var maxSub = 0;
    allSubnetsRaw.forEach(function(r) {
      var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
      if (m) maxSub = Math.max(maxSub, parseInt(m[1], 10));
    });
    var maxAddr = 0;
    allAddrsRaw.forEach(function(r) {
      var m = clean_(r.IP_RECORD_ID).match(/^IPA-(\d+)$/i);
      if (m) maxAddr = Math.max(maxAddr, parseInt(m[1], 10));
    });
    var genSubId_ = function() { maxSub++; var s = String(maxSub); while (s.length < 4) s = "0" + s; return "SUB-" + s; };
    var genAddrId_ = function() { maxAddr++; var s = String(maxAddr); while (s.length < 4) s = "0" + s; return "IPA-" + s; };

    var subnetRows = rows.filter(function(r) { return r.recordType === "SUBNET"; })
      .sort(function(a, b) { return a.parsed.prefixLen - b.parsed.prefixLen; });
    var addrRows = rows.filter(function(r) { return r.recordType === "ADDRESS"; });
    var invalidCount = rows.filter(function(r) { return r.recordType === "INVALID"; }).length;

    var toInsertSubnets = [];
    var dirtySubnets = {};
    var toInsertAddrs = [];
    var dirtyAddrs = {};
    var matchedCount = 0;
    var reviewCount = 0;
    var unmatchedCount = 0;

    // 1. Upsert Subnets (broadest prefixes first so parent hierarchy links cleanly)
    subnetRows.forEach(function(r) {
      var key = r.vrf + "|" + r.parsed.cidr;
      var ex = subKeyMap[key];
      if (r.matchStatus === "Matched") matchedCount++;
      else if (r.matchStatus === "Review") reviewCount++;
      else if (r.matchStatus === "Unmatched") unmatchedCount++;

      if (ex) {
        ex.SUBNET_NAME = r.subnetName || ex.SUBNET_NAME;
        ex.ROLE = r.role || ex.ROLE;
        ex.STATUS = r.status || ex.STATUS;
        ex.DC_ID = r.dcId || ex.DC_ID;
        ex.VLAN_ID = r.vlanId || ex.VLAN_ID;
        ex.GATEWAY = r.gateway || ex.GATEWAY;
        ex.RAW_CLIENT_NAME = r.rawClientName || ex.RAW_CLIENT_NAME;
        ex.NOTES = r.notes || ex.NOTES;
        ex.OWNER_ENTITY = clean_(ex.OWNER_ENTITY) || r.ownerEntity || "";
        ex.TENANT_ENTITY = clean_(ex.TENANT_ENTITY) || r.tenantEntity || ex.OWNER_ENTITY;
        ex.REGION_CODE = clean_(ex.REGION_CODE) || r.regionCode || "";
        ex.GATEWAY_ROUTER = clean_(ex.GATEWAY_ROUTER) || r.gatewayRouter || "";
        ex.GATEWAY_INTERFACE = clean_(ex.GATEWAY_INTERFACE) || r.gatewayInterface || "";
        ex.TAGS = clean_(ex.TAGS) || r.tags || "";
        ex.UPDATED_AT = now;
        ex.UPDATED_BY = auth.actor;
        if (!clean_(ex.CUSTOMER_ID) && r.customerId) {
          ex.CUSTOMER_ID = r.customerId;
          ex.MATCH_STATUS = r.matchStatus;
          ex.MATCH_SCORE = r.matchScore;
          ex.MATCH_NOTE = r.matchNote;
        }
        if (ex._row) dirtySubnets[ex.SUBNET_ID] = ex;
      } else {
        var par = findTightestParentSubnet_(r.parsed, r.vrf, allSubnets, "");
        var ownE = (par ? clean_(par.OWNER_ENTITY) : "") || r.ownerEntity || "CIFO";
        var sRec = {
          SUBNET_ID: genSubId_(),
          PARENT_SUBNET_ID: par ? clean_(par.SUBNET_ID) : "",
          CIDR: r.parsed.cidr,
          IP_VERSION: r.parsed.version,
          NETWORK_INT: r.parsed.networkInt,
          BROADCAST_INT: r.parsed.broadcastInt,
          PREFIX_LEN: r.parsed.prefixLen,
          SUBNET_NAME: r.subnetName,
          VRF: r.vrf,
          ROLE: r.role,
          STATUS: r.status,
          DC_ID: r.dcId,
          VLAN_ID: r.vlanId,
          GATEWAY: r.gateway,
          CUSTOMER_ID: r.customerId,
          RAW_CLIENT_NAME: r.rawClientName,
          MATCH_STATUS: r.matchStatus,
          MATCH_SCORE: r.matchScore,
          MATCH_NOTE: r.matchNote,
          SOURCE_LABEL: srcLabel,
          NOTES: r.notes,
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false,
          OWNER_ENTITY: ownE,
          TENANT_ENTITY: r.tenantEntity || ownE,
          REGION_CODE: r.regionCode || (par ? clean_(par.REGION_CODE) : ""),
          GATEWAY_ROUTER: r.gatewayRouter || (par ? clean_(par.GATEWAY_ROUTER) : ""),
          GATEWAY_INTERFACE: r.gatewayInterface || "",
          TICKET_NO: r.ticketNo || "",
          QUARANTINE_UNTIL: "",
          TAGS: r.tags || ""
        };
        subKeyMap[key] = sRec;
        allSubnets.push(sRec);
        toInsertSubnets.push(sRec);
      }
    });

    // 2. Upsert Addresses (auto-creating /24 container subnet when enabled)
    addrRows.forEach(function(r) {
      var key = r.vrf + "|" + r.parsed.ip;
      var ex = addrKeyMap[key];
      if (r.matchStatus === "Matched") matchedCount++;
      else if (r.matchStatus === "Review") reviewCount++;
      else if (r.matchStatus === "Unmatched") unmatchedCount++;

      var parent = findTightestSubnetForIp_(r.parsed, r.vrf, allSubnets);
      if (!parent && autoCreateParent && r.parsed.version === 4) {
        var c24 = parseIpOrCidr_(r.parsed.ip + "/24");
        if (c24) {
          var k24 = r.vrf + "|" + c24.cidr;
          if (!subKeyMap[k24]) {
            var par24 = findTightestParentSubnet_(c24, r.vrf, allSubnets, "");
            var autoSub = {
              SUBNET_ID: genSubId_(),
              PARENT_SUBNET_ID: par24 ? clean_(par24.SUBNET_ID) : "",
              CIDR: c24.cidr,
              IP_VERSION: 4,
              NETWORK_INT: c24.networkInt,
              BROADCAST_INT: c24.broadcastInt,
              PREFIX_LEN: 24,
              SUBNET_NAME: "Pool " + c24.cidr,
              VRF: r.vrf,
              ROLE: "POP Pool",
              STATUS: "Active",
              DC_ID: r.dcId,
              VLAN_ID: r.vlanId,
              GATEWAY: "",
              CUSTOMER_ID: "",
              RAW_CLIENT_NAME: "",
              MATCH_STATUS: "Infrastructure",
              MATCH_SCORE: 0,
              MATCH_NOTE: "Auto-dibuat saat " + srcLabel,
              SOURCE_LABEL: srcLabel,
              NOTES: "",
              CREATED_AT: now,
              CREATED_BY: auth.actor,
              UPDATED_AT: now,
              UPDATED_BY: auth.actor,
              IS_DELETED: false
            };
            subKeyMap[k24] = autoSub;
            allSubnets.push(autoSub);
            toInsertSubnets.push(autoSub);
          }
          parent = subKeyMap[k24];
        }
      }

      var assignType = (r.role === "Reserved" || r.status === "Reserved") ? "Gateway" :
        ((r.matchStatus === "Infrastructure" || r.role === "Infrastructure" || r.role === "PTP Link") ? "Infrastructure" :
        (r.matchStatus === "Free" ? "Other" : "Customer"));
      if (ex) {
        ex.SUBNET_ID = (parent ? parent.SUBNET_ID : "") || ex.SUBNET_ID;
        ex.STATUS = r.status || ex.STATUS;
        ex.HOSTNAME = r.hostname || ex.HOSTNAME;
        ex.DC_ID = r.dcId || ex.DC_ID;
        ex.VLAN_ID = r.vlanId || ex.VLAN_ID;
        ex.RAW_CLIENT_NAME = r.rawClientName || ex.RAW_CLIENT_NAME;
        ex.MAC_ADDRESS = (r.macAddress || ex.MAC_ADDRESS || "").toUpperCase();
        ex.DESCRIPTION = r.description || ex.DESCRIPTION;
        ex.NOTES = r.notes || ex.NOTES;
        ex.OWNER_ENTITY = clean_(ex.OWNER_ENTITY) || (parent ? clean_(parent.OWNER_ENTITY) : "") || r.ownerEntity || "";
        ex.TENANT_ENTITY = clean_(ex.TENANT_ENTITY) || r.tenantEntity || ex.OWNER_ENTITY;
        ex.REGION_CODE = clean_(ex.REGION_CODE) || r.regionCode || (parent ? clean_(parent.REGION_CODE) : "");
        ex.GATEWAY_ROUTER = clean_(ex.GATEWAY_ROUTER) || r.gatewayRouter || "";
        ex.GATEWAY_INTERFACE = clean_(ex.GATEWAY_INTERFACE) || r.gatewayInterface || "";
        ex.TAGS = clean_(ex.TAGS) || r.tags || "";
        ex.UPDATED_AT = now;
        ex.UPDATED_BY = auth.actor;
        if (!clean_(ex.CUSTOMER_ID) && r.customerId) {
          ex.CUSTOMER_ID = r.customerId;
          ex.SITE_RECORD_ID = r.siteRecordId || ex.SITE_RECORD_ID;
          ex.MATCH_STATUS = r.matchStatus;
          ex.MATCH_SCORE = r.matchScore;
          ex.MATCH_NOTE = r.matchNote;
        }
        if (ex._row) dirtyAddrs[ex.IP_RECORD_ID] = ex;
      } else {
        var ownAddrE = (parent ? clean_(parent.OWNER_ENTITY) : "") || r.ownerEntity || "CIFO";
        var aRec = {
          IP_RECORD_ID: genAddrId_(),
          SUBNET_ID: parent ? clean_(parent.SUBNET_ID) : "",
          IP_ADDRESS: r.parsed.ip,
          IP_INT: String(r.parsed.ipInt),
          IP_VERSION: r.parsed.version,
          PREFIX_LEN: parent ? Number(parent.PREFIX_LEN) : (r.parsed.version === 4 ? 32 : 128),
          VRF: r.vrf,
          STATUS: r.status,
          ASSIGNMENT_TYPE: assignType,
          HOSTNAME: r.hostname,
          CUSTOMER_ID: r.customerId,
          SITE_RECORD_ID: r.siteRecordId || "",
          INTERCONNECTION_ID: "",
          SWITCH_ID: "",
          DC_ID: r.dcId || (parent ? clean_(parent.DC_ID) : ""),
          VLAN_ID: r.vlanId || (parent ? clean_(parent.VLAN_ID) : ""),
          RAW_CLIENT_NAME: r.rawClientName,
          MATCH_STATUS: r.matchStatus,
          MATCH_SCORE: r.matchScore,
          MATCH_NOTE: r.matchNote,
          MAC_ADDRESS: (r.macAddress || "").toUpperCase(),
          LIVE_STATUS: "Unknown",
          LAST_SEEN_AT: "",
          SOURCE_LABEL: srcLabel,
          DESCRIPTION: r.description,
          NOTES: r.notes,
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false,
          OWNER_ENTITY: ownAddrE,
          TENANT_ENTITY: r.tenantEntity || ownAddrE,
          REGION_CODE: r.regionCode || (parent ? clean_(parent.REGION_CODE) : ""),
          GATEWAY_ROUTER: r.gatewayRouter || (parent ? clean_(parent.GATEWAY_ROUTER) : ""),
          GATEWAY_INTERFACE: r.gatewayInterface || "",
          TICKET_NO: r.ticketNo || "",
          QUARANTINE_UNTIL: "",
          TAGS: r.tags || ""
        };
        addrKeyMap[key] = aRec;
        toInsertAddrs.push(aRec);
      }
    });

    var updSubList = Object.keys(dirtySubnets).map(function(k) { return dirtySubnets[k]; });
    var updAddrList = Object.keys(dirtyAddrs).map(function(k) { return dirtyAddrs[k]; });
    if (toInsertSubnets.length > 0) appendObjectsBatch_(DB.IPAM_SUBNETS, toInsertSubnets);
    if (updSubList.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, updSubList);
    if (toInsertAddrs.length > 0) appendObjectsBatch_(DB.IPAM_ADDRESSES, toInsertAddrs);
    if (updAddrList.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, updAddrList);

    logAction_(auth.actor, "IMPORT", "IPAM", srcLabel,
      "Impor IPAM (" + srcLabel + "): +" + toInsertSubnets.length + " subnet baru (" + updSubList.length + " update), +" + toInsertAddrs.length + " IP baru (" + updAddrList.length + " update). Matched CIS: " + matchedCount + ", Review: " + reviewCount + ", Unmatched: " + unmatchedCount + ".");

    return {
      success: true,
      sourceFormat: meta.sourceFormat || "CSV",
      sheetsRead: meta.sheetsRead || [],
      redactedCredentials: meta.redactedCredentials || 0,
      subnetsInserted: toInsertSubnets.length,
      subnetsUpdated: updSubList.length,
      addressesInserted: toInsertAddrs.length,
      addressesUpdated: updAddrList.length,
      matchedCount: matchedCount,
      reviewCount: reviewCount,
      unmatchedCount: unmatchedCount,
      invalidCount: invalidCount,
      message: "Import IPAM selesai: +" + toInsertSubnets.length + " subnet & +" + toInsertAddrs.length + " IP (" + matchedCount + " otomatis cocok ke CIS, " + (reviewCount + unmatchedCount) + " siap direkonsiliasi)."
    };
  });
}

/**************** ON-PREMISE LIVE DISCOVERY (PING & SNMP ARP) ****************/

function apiIngestIpamDiscoverySnapshot_(payload, providedSecret) {
  ensureIpamTablesReady_();
  payload = payload || {};
  var expectedSecret = "";
  try {
    expectedSecret = clean_(PropertiesService.getScriptProperties().getProperty("SNMP_TRAP_WEBHOOK_SECRET"));
  } catch (e) {}
  if (expectedSecret && clean_(providedSecret) !== expectedSecret) {
    throw new Error("Akses ditolak: secret discovery tidak valid.");
  }

  return withLock_(function() {
    var subnetId = clean_(payload.subnetId);
    var vrf = clean_(payload.vrf) || "Global Public";
    var discoveries = Array.isArray(payload.hosts) ? payload.hosts : [];
    var now = new Date();
    var nowIso = now.toISOString();

    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var targetSub = subnetId ? allSubnets.find(function(s) { return clean_(s.SUBNET_ID) === subnetId; }) : null;
    if (targetSub) vrf = clean_(targetSub.VRF);

    var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var addrByIp = {};
    allAddrs.forEach(function(a) {
      if (clean_(a.VRF) === vrf) addrByIp[clean_(a.IP_ADDRESS)] = a;
    });

    var updatedCount = 0;
    var rogueCount = 0;
    var toInsert = [];
    var maxAddr = 0;
    readObjects_(DB.IPAM_ADDRESSES).forEach(function(r) {
      var m = clean_(r.IP_RECORD_ID).match(/^IPA-(\d+)$/i);
      if (m) maxAddr = Math.max(maxAddr, parseInt(m[1], 10));
    });

    discoveries.forEach(function(h) {
      var parsed = parseIpOrCidr_(h.ip || h.ipAddress);
      if (!parsed) return;
      var liveStatus = clean_(h.liveStatus) || (h.alive ? "Online" : "Offline");
      var mac = clean_(h.mac || h.macAddress).toUpperCase();
      var ex = addrByIp[parsed.ip];
      if (ex) {
        var patch = {
          LIVE_STATUS: liveStatus,
          UPDATED_AT: now,
          UPDATED_BY: "IPAM_SCANNER"
        };
        if (liveStatus === "Online") patch.LAST_SEEN_AT = nowIso;
        if (mac) patch.MAC_ADDRESS = mac;
        updateRowById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", ex.IP_RECORD_ID, patch);
        updatedCount++;
      } else if (liveStatus === "Online" && isTrue_(payload.recordUnregistered)) {
        var par = targetSub || findTightestSubnetForIp_(parsed, vrf, allSubnets);
        maxAddr++;
        var seq = String(maxAddr);
        while (seq.length < 4) seq = "0" + seq;
        var aRec = {
          IP_RECORD_ID: "IPA-" + seq,
          SUBNET_ID: par ? clean_(par.SUBNET_ID) : "",
          IP_ADDRESS: parsed.ip,
          IP_INT: String(parsed.ipInt),
          IP_VERSION: parsed.version,
          PREFIX_LEN: par ? Number(par.PREFIX_LEN) : 32,
          VRF: vrf,
          STATUS: "Available",
          ASSIGNMENT_TYPE: "Other",
          HOSTNAME: clean_(h.hostname),
          CUSTOMER_ID: "",
          SITE_RECORD_ID: "",
          INTERCONNECTION_ID: "",
          SWITCH_ID: clean_(h.switchId),
          DC_ID: par ? clean_(par.DC_ID) : "",
          VLAN_ID: par ? clean_(par.VLAN_ID) : "",
          RAW_CLIENT_NAME: "",
          MATCH_STATUS: "Unmatched",
          MATCH_SCORE: 0,
          MATCH_NOTE: "Ditemukan aktif via " + (clean_(h.source) || "Ping/ARP") + " namun belum tercatat di IPAM",
          MAC_ADDRESS: mac,
          LIVE_STATUS: "Online",
          LAST_SEEN_AT: nowIso,
          SOURCE_LABEL: clean_(h.source) || "SNMP ARP",
          DESCRIPTION: "Unrecorded live host",
          NOTES: "",
          CREATED_AT: now,
          CREATED_BY: "IPAM_SCANNER",
          UPDATED_AT: now,
          UPDATED_BY: "IPAM_SCANNER",
          IS_DELETED: false
        };
        addrByIp[parsed.ip] = aRec;
        toInsert.push(aRec);
        rogueCount++;
      }
    });

    if (toInsert.length > 0) appendObjectsBatch_(DB.IPAM_ADDRESSES, toInsert);

    return {
      success: true,
      updatedCount: updatedCount,
      rogueDetected: rogueCount,
      message: "Live discovery selesai: " + updatedCount + " IP diperbarui, " + rogueCount + " IP aktif tak tercatat ditemukan."
    };
  });
}

function apiTriggerIpamSubnetScan(sessionToken, subnetId, mode) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  var sub = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId);
  if (!sub || isTrue_(sub.IS_DELETED)) throw new Error("Subnet tidak ditemukan.");
  if (Number(sub.IP_VERSION) !== 4 || Number(sub.PREFIX_LEN) < 24) {
    throw new Error("Live Ping/ARP Scan dibatasi untuk subnet IPv4 ukuran /24 sampai /30 agar cepat dan aman.");
  }

  if (typeof __wizehubTriggerIpamScan === "function") {
    return __wizehubTriggerIpamScan(clean_(sub.SUBNET_ID), clean_(mode) || "both", auth.actor);
  }
  return {
    success: false,
    unsupportedRuntime: true,
    message: "Live Ping & SNMP ARP Scan hanya aktif pada server on-premise Node.js (branch nodejs-sql)."
  };
}

/**************** PRD-CIS-IPAM-001: SPLIT, MERGE, SMART FIND, RECLAIM, CLI SNIPPET & ENTITY NORMALIZER ****************/

function apiSplitIpamSubnet(sessionToken, subnetId, targetPrefixLen, options) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  options = options || {};
  var targetLen = parseInt(targetPrefixLen, 10);
  if (isNaN(targetLen) || targetLen < 24 || targetLen > 32) {
    throw new Error("Ukuran prefix split harus antara /24 s/d /32.");
  }

  return withLock_(function() {
    var parent = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetId);
    if (!parent || isTrue_(parent.IS_DELETED)) throw new Error("Parent subnet tidak ditemukan.");
    if (Number(parent.IP_VERSION) !== 4) throw new Error("Split otomatis saat ini mendukung IPv4.");
    if (targetLen <= Number(parent.PREFIX_LEN)) {
      throw new Error("Prefix target (/" + targetLen + ") harus lebih spesifik dari parent (/" + parent.PREFIX_LEN + ").");
    }

    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var requestedCount = Math.max(1, Math.min(32, parseInt(options.count, 10) || 2));
    var freeBlocks = findNextFreeIpv4Subnets_(parent, targetLen, allSubnets, allAddrs, requestedCount);
    if (!freeBlocks.length) {
      throw makeConflictError_("Tidak tersedia rentang kosong berukuran /" + targetLen + " di dalam " + parent.CIDR + ".");
    }

    var now = new Date();
    var maxSub = 0;
    readObjects_(DB.IPAM_SUBNETS).forEach(function(r) {
      var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
      if (m) maxSub = Math.max(maxSub, parseInt(m[1], 10));
    });
    var genId_ = function() { maxSub++; var s = String(maxSub); while (s.length < 4) s = "0" + s; return "SUB-" + s; };

    var defaultRole = targetLen === 32 ? "Loopback Device" : (targetLen === 31 ? "PTP Backbone/BGP" : (clean_(options.role) || "Dedicated Client"));
    var defaultStatus = clean_(options.status) || "Available";
    var ownerEntity = clean_(parent.OWNER_ENTITY) || "CIFO";
    var tenantEntity = normalizeIpamEntityCode_(options.tenantEntity) || ownerEntity;
    var ticketNo = clean_(options.ticketNo);

    var created = [];
    freeBlocks.forEach(function(blk) {
      var parsed = parseIpOrCidr_(blk.cidr);
      var gwVal = "";
      if (isTrue_(options.autoGateway) && targetLen <= 30) {
        gwVal = parsed.firstUsable;
      }
      var rec = {
        SUBNET_ID: genId_(),
        PARENT_SUBNET_ID: clean_(parent.SUBNET_ID),
        CIDR: parsed.cidr,
        IP_VERSION: 4,
        NETWORK_INT: parsed.networkInt,
        BROADCAST_INT: parsed.broadcastInt,
        PREFIX_LEN: targetLen,
        SUBNET_NAME: clean_(options.subnetNamePrefix) ? (clean_(options.subnetNamePrefix) + " " + parsed.cidr) : (targetLen === 31 ? "PTP RFC3021 " + parsed.cidr : (targetLen === 32 ? "Loopback " + parsed.cidr : "Split " + parsed.cidr)),
        VRF: clean_(parent.VRF),
        ROLE: defaultRole,
        STATUS: defaultStatus,
        DC_ID: clean_(parent.DC_ID),
        VLAN_ID: clean_(options.vlanId) || clean_(parent.VLAN_ID),
        GATEWAY: gwVal,
        CUSTOMER_ID: "",
        RAW_CLIENT_NAME: "",
        MATCH_STATUS: defaultStatus === "Available" ? "Free" : "Infrastructure",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Hasil Split dari " + clean_(parent.CIDR) + (targetLen === 31 ? " (RFC 3021 PTP)" : ""),
        SOURCE_LABEL: "Split",
        NOTES: clean_(options.notes),
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor,
        IS_DELETED: false,
        OWNER_ENTITY: ownerEntity,
        TENANT_ENTITY: tenantEntity,
        REGION_CODE: clean_(parent.REGION_CODE),
        GATEWAY_ROUTER: clean_(options.gatewayRouter) || clean_(parent.GATEWAY_ROUTER),
        GATEWAY_INTERFACE: clean_(options.gatewayInterface),
        TICKET_NO: ticketNo,
        QUARANTINE_UNTIL: "",
        TAGS: clean_(parent.TAGS)
      };
      created.push(rec);
    });

    appendObjectsBatch_(DB.IPAM_SUBNETS, created);
    logAction_(auth.actor, "SPLIT", "IPAM_SUBNET", clean_(parent.SUBNET_ID),
      "Split " + clean_(parent.CIDR) + " menjadi " + created.length + " child prefix /" + targetLen + ": " +
      created.map(function(c) { return c.CIDR; }).join(", ") + (ticketNo ? " [Tiket: " + ticketNo + "]" : ""));

    return {
      success: true,
      parentCidr: clean_(parent.CIDR),
      createdCount: created.length,
      subnets: created.map(function(c) {
        return {
          subnetId: c.SUBNET_ID,
          cidr: c.CIDR,
          gateway: c.GATEWAY,
          role: c.ROLE,
          status: c.STATUS,
          usableHosts: parseIpOrCidr_(c.CIDR).usableHosts
        };
      }),
      message: "Split prefix " + clean_(parent.CIDR) + " berhasil: " + created.length + " child prefix /" + targetLen + " dibuat."
    };
  });
}

function apiMergeIpamSubnets(sessionToken, subnetIdA, subnetIdB, ticketNo) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  return withLock_(function() {
    var subA = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetIdA);
    var subB = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", subnetIdB);
    if (!subA || isTrue_(subA.IS_DELETED) || !subB || isTrue_(subB.IS_DELETED)) {
      throw new Error("Kedua subnet yang akan digabung harus ditemukan dan aktif.");
    }
    if (clean_(subA.SUBNET_ID) === clean_(subB.SUBNET_ID)) {
      throw new Error("Pilih dua subnet sibling yang berbeda untuk digabung.");
    }
    if (Number(subA.IP_VERSION) !== 4 || Number(subB.IP_VERSION) !== 4) {
      throw new Error("Merge otomatis hanya mendukung subnet IPv4.");
    }
    var pLen = Number(subA.PREFIX_LEN);
    if (pLen !== Number(subB.PREFIX_LEN) || pLen <= 24) {
      throw new Error("Kedua subnet harus memiliki ukuran prefix sama (mis. /30 + /30 atau /29 + /29).");
    }
    if (clean_(subA.VRF) !== clean_(subB.VRF)) {
      throw makeConflictError_("Kedua subnet berada di VRF yang berbeda dan tidak dapat digabung.");
    }

    var pair = [subA, subB].sort(function(x, y) { return Number(x.NETWORK_INT) - Number(y.NETWORK_INT); });
    var first = pair[0], second = pair[1];
    var blockSize = Math.pow(2, 32 - pLen);
    var mergedSize = blockSize * 2;
    var startNum = Number(first.NETWORK_INT) >>> 0;
    if ((Number(second.NETWORK_INT) >>> 0) !== ((startNum + blockSize) >>> 0) || (startNum % mergedSize) !== 0) {
      throw makeConflictError_("Subnet " + first.CIDR + " dan " + second.CIDR + " bukan pasangan sibling CIDR yang bersebelahan dan sejajar.");
    }

    // Strict PRD US-203 check: ZERO Active, Reserved, Gateway, or Quarantine IPs or customer bindings allowed
    var checkNotUsed_ = function(s) {
      if (clean_(s.CUSTOMER_ID) !== "" || /^(active|reserved|quarantine)$/i.test(clean_(s.STATUS))) {
        throw makeConflictError_("Merge ditolak: subnet " + s.CIDR + " masih berstatus " + s.STATUS + " atau terikat ke pelanggan.");
      }
    };
    checkNotUsed_(first);
    checkNotUsed_(second);

    var mergedEnd = (startNum + mergedSize - 1) >>> 0;
    var blockedAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) {
      return !isTrue_(a.IS_DELETED) &&
        clean_(a.VRF) === clean_(first.VRF) &&
        Number(a.IP_VERSION) === 4 &&
        Number(a.IP_INT) >= startNum && Number(a.IP_INT) <= mergedEnd &&
        /^(active|reserved|quarantine|gateway)$/i.test(clean_(a.STATUS));
    });
    if (blockedAddrs.length > 0) {
      throw makeConflictError_("Merge ditolak: masih ada " + blockedAddrs.length + " IP berstatus Active/Reserved/Quarantine di dalam rentang gabungan.");
    }

    var mergedCidr = uint32ToIpv4_(startNum) + "/" + (pLen - 1);
    var parsedMerged = parseIpOrCidr_(mergedCidr);
    var now = new Date();
    var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var existingMerged = allSubnets.find(function(s) { return clean_(s.VRF) === clean_(first.VRF) && clean_(s.CIDR) === mergedCidr; });

    // Soft-delete both sibling subnets
    first.IS_DELETED = true; first.UPDATED_AT = now; first.UPDATED_BY = auth.actor;
    second.IS_DELETED = true; second.UPDATED_AT = now; second.UPDATED_BY = auth.actor;
    writeObjectsBatch_(DB.IPAM_SUBNETS, [first, second]);

    var mergedId = existingMerged ? clean_(existingMerged.SUBNET_ID) : getNextIpamId_(DB.IPAM_SUBNETS, "SUBNET_ID", "SUB");
    if (!existingMerged) {
      var remaining = allSubnets.filter(function(s) { return clean_(s.SUBNET_ID) !== clean_(first.SUBNET_ID) && clean_(s.SUBNET_ID) !== clean_(second.SUBNET_ID); });
      var parentOfMerged = findTightestParentSubnet_(parsedMerged, clean_(first.VRF), remaining, "");
      appendObject_(DB.IPAM_SUBNETS, {
        SUBNET_ID: mergedId,
        PARENT_SUBNET_ID: parentOfMerged ? clean_(parentOfMerged.SUBNET_ID) : clean_(first.PARENT_SUBNET_ID),
        CIDR: parsedMerged.cidr,
        IP_VERSION: 4,
        NETWORK_INT: parsedMerged.networkInt,
        BROADCAST_INT: parsedMerged.broadcastInt,
        PREFIX_LEN: parsedMerged.prefixLen,
        SUBNET_NAME: "Merged " + parsedMerged.cidr,
        VRF: clean_(first.VRF),
        ROLE: "POP Pool",
        STATUS: "Available",
        DC_ID: clean_(first.DC_ID),
        VLAN_ID: clean_(first.VLAN_ID),
        GATEWAY: "",
        CUSTOMER_ID: "",
        RAW_CLIENT_NAME: "",
        MATCH_STATUS: "Free",
        MATCH_SCORE: 0,
        MATCH_NOTE: "Digabung dari " + first.CIDR + " + " + second.CIDR,
        SOURCE_LABEL: "Merge",
        NOTES: "",
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor,
        IS_DELETED: false,
        OWNER_ENTITY: clean_(first.OWNER_ENTITY) || "CIFO",
        TENANT_ENTITY: clean_(first.OWNER_ENTITY) || "CIFO",
        REGION_CODE: clean_(first.REGION_CODE),
        GATEWAY_ROUTER: clean_(first.GATEWAY_ROUTER),
        GATEWAY_INTERFACE: "",
        TICKET_NO: clean_(ticketNo),
        QUARANTINE_UNTIL: "",
        TAGS: clean_(first.TAGS)
      });
    }

    logAction_(auth.actor, "MERGE", "IPAM_SUBNET", mergedId,
      "Merge sibling " + first.CIDR + " + " + second.CIDR + " -> " + parsedMerged.cidr + (clean_(ticketNo) ? " [Tiket: " + clean_(ticketNo) + "]" : ""));

    return {
      success: true,
      mergedSubnetId: mergedId,
      mergedCidr: parsedMerged.cidr,
      message: "Berhasil menggabungkan " + first.CIDR + " + " + second.CIDR + " menjadi " + parsedMerged.cidr + "."
    };
  });
}

function apiSmartFindFreeBlocks(sessionToken, criteria) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  criteria = criteria || {};

  var targetPrefixLen = parseInt(criteria.prefixLen, 10) || 29;
  var limit = Math.max(1, Math.min(20, parseInt(criteria.limit, 10) || 5));
  if (targetPrefixLen < 24 || targetPrefixLen > 32) {
    throw new Error("Ukuran prefix Smart Find harus antara /24 sampai /32.");
  }

  var hideCore = !auth.permissions["ipam:manage"] && !auth.permissions["sensitive:view_mgmt_ip"];
  var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var dcMap = {};
  readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var avail = computeIpamFreeAvailability_(allSubnets, allAddrs, {
    ownerEntity: criteria.ownerEntity || criteria.entity || "ALL",
    regionCode: criteria.regionCode || criteria.region || "",
    dcId: criteria.dcId || "",
    vrf: criteria.vrf || "",
    prefixLen: targetPrefixLen,
    quantity: limit,
    candidateLimit: limit,
    strategy: criteria.strategy || "best-fit"
  }, dcMap, hideCore);

  var targetEntity = normalizeIpamEntityCode_(criteria.ownerEntity || criteria.entity);
  if (targetEntity === "ALL") targetEntity = "";
  var targetRegion = clean_(criteria.regionCode || criteria.region).toUpperCase();

  return {
    success: true,
    criteria: { ownerEntity: targetEntity || "ALL", regionCode: targetRegion || "ALL", prefixLen: targetPrefixLen, strategy: avail.strategy },
    scannedPools: avail.scannedSlash24Pools,
    matrix: avail.matrix,
    recommendations: avail.candidates,
    message: avail.candidates.length
      ? ("Ditemukan " + avail.candidates.length + " kandidat prefix /" + targetPrefixLen + " tersedia.")
      : ("Tidak ditemukan prefix /" + targetPrefixLen + " tersedia untuk filter tersebut.")
  };
}

function apiReclaimIpamRecord(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};
  var recType = clean_(payload.recordType).toUpperCase() || "ADDRESS";
  var recId = clean_(payload.recordId);
  var ticketNo = clean_(payload.ticketNo);
  var routerVerified = isTrue_(payload.routerVerified);
  if (!recId) throw new Error("recordId wajib diisi.");
  if (!routerVerified) {
    throw new Error("Harap centang konfirmasi bahwa konfigurasi IP pada router sudah dihapus sebelum Reclaim.");
  }

  return withLock_(function() {
    var sheetName = recType === "SUBNET" ? DB.IPAM_SUBNETS : DB.IPAM_ADDRESSES;
    var pkCol = recType === "SUBNET" ? "SUBNET_ID" : "IP_RECORD_ID";
    var rec = findById_(sheetName, pkCol, recId);
    if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("Record IPAM tidak ditemukan.");

    var ipLabel = recType === "SUBNET" ? clean_(rec.CIDR) : clean_(rec.IP_ADDRESS);
    var beforeSnap = {
      ipOrCidr: ipLabel,
      status: clean_(rec.STATUS),
      customerId: clean_(rec.CUSTOMER_ID),
      rawClientName: clean_(rec.RAW_CLIENT_NAME),
      quarantineUntil: clean_(rec.QUARANTINE_UNTIL)
    };
    var now = new Date();
    var newStatus = recType === "SUBNET" ? "Available" : "Available";
    var patch = {
      STATUS: newStatus,
      CUSTOMER_ID: "",
      RAW_CLIENT_NAME: "",
      MATCH_STATUS: "Free",
      MATCH_SCORE: 0,
      MATCH_NOTE: "Direclaim (Release to Available) oleh " + auth.actor + (ticketNo ? " [Tiket: " + ticketNo + "]" : ""),
      QUARANTINE_UNTIL: "",
      TICKET_NO: ticketNo,
      UPDATED_AT: now,
      UPDATED_BY: auth.actor
    };
    if (recType !== "SUBNET") {
      patch.SITE_RECORD_ID = "";
      patch.INTERCONNECTION_ID = "";
    }
    if (clean_(payload.notes)) patch.NOTES = clean_(payload.notes);
    updateRowById_(sheetName, pkCol, recId, patch);

    var afterSnap = { ipOrCidr: ipLabel, status: newStatus, customerId: "", rawClientName: "", ticketNo: ticketNo };
    logAction_(auth.actor, "RELEASE", "IPAM_RECLAIM", recId,
      "Reclaim " + ipLabel + " -> Available" + (ticketNo ? " [Tiket: " + ticketNo + "]" : "") +
      " | diff=" + JSON.stringify({ before: beforeSnap, after: afterSnap }));

    return {
      success: true,
      recordType: recType,
      recordId: recId,
      ipOrCidr: ipLabel,
      status: newStatus,
      message: ipLabel + " berhasil dilepas kembali ke status Available."
    };
  });
}

function apiGenerateIpamConfigSnippet(sessionToken, payload) {
  requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  payload = payload || {};
  var recType = clean_(payload.recordType).toUpperCase() || "ADDRESS";
  var recId = clean_(payload.recordId);
  var vendor = clean_(payload.vendor).toLowerCase() || "mikrotik";
  var sheetName = recType === "SUBNET" ? DB.IPAM_SUBNETS : DB.IPAM_ADDRESSES;
  var pkCol = recType === "SUBNET" ? "SUBNET_ID" : "IP_RECORD_ID";
  var rec = recId ? findById_(sheetName, pkCol, recId) : null;
  if (!rec || isTrue_(rec.IS_DELETED)) throw new Error("Record IPAM tidak ditemukan.");

  var parent = recType === "SUBNET" ? null : (clean_(rec.SUBNET_ID) ? findById_(DB.IPAM_SUBNETS, "SUBNET_ID", rec.SUBNET_ID) : null);
  var cust = clean_(rec.CUSTOMER_ID) ? findById_(DB.CUSTOMERS, "CUSTOMER_ID", rec.CUSTOMER_ID) : null;
  var cidLabel = cust ? (clean_(cust.ID_PELANGGAN) || clean_(cust.CUSTOMER_ID)) : (clean_(rec.CUSTOMER_ID) || "UNASSIGNED");
  var clientName = cust ? clean_(cust.CUSTOMER_NAME) : (clean_(rec.RAW_CLIENT_NAME) || clean_(rec.SUBNET_NAME) || "Client");
  var entity = normalizeIpamEntityCode_(rec.TENANT_ENTITY || rec.OWNER_ENTITY) || "CIFO";
  var vlanRaw = clean_(payload.vlanId || rec.VLAN_ID || (parent ? parent.VLAN_ID : ""));
  var vlanNum = (vlanRaw.match(/\d+/) || ["100"])[0];
  var iface = clean_(payload.interfaceName || rec.GATEWAY_INTERFACE) || (vendor === "juniper" ? "ae0" : (vendor === "huawei" ? "Eth-Trunk1" : (vendor === "mikrotik" ? "sfp-sfpplus1" : "Port-Channel1")));
  var routerName = clean_(rec.GATEWAY_ROUTER || (parent ? parent.GATEWAY_ROUTER : "")) || "CORE-ROUTER";
  var ticket = clean_(rec.TICKET_NO);

  var parsed = parseIpOrCidr_(recType === "SUBNET" ? rec.CIDR : (rec.IP_ADDRESS + "/" + (Number(rec.PREFIX_LEN) || 30)));
  var gwIp = recType === "SUBNET"
    ? (clean_(rec.GATEWAY) || (parsed ? parsed.firstUsable : rec.CIDR))
    : (parsed ? parsed.ip : rec.IP_ADDRESS);
  var maskBits = parsed ? parsed.prefixLen : 30;
  var gwWithPrefix = gwIp + "/" + maskBits;
  var netmaskDotted = (function(p) {
    var m = ipv4PrefixMask_(p);
    return uint32ToIpv4_(m);
  })(maskBits);
  var desc = cidLabel + " | " + clientName + " | " + entity + (ticket ? " | " + ticket : "");
  var safeVlanIface = "vlan" + vlanNum + "-" + clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 18);

  var snippet = "";
  if (vendor === "mikrotik") {
    snippet = [
      "# Router: " + routerName + " (MikroTik RouterOS v6/v7)",
      "/interface vlan add name=\"" + safeVlanIface + "\" vlan-id=" + vlanNum + " interface=" + iface + " comment=\"" + desc + "\"",
      "/ip address add address=" + gwWithPrefix + " interface=\"" + safeVlanIface + "\" comment=\"" + desc + "\"",
      recType === "SUBNET" && parsed && parsed.prefixLen <= 30 ? ("# Usable Host Range: " + parsed.firstUsable + " - " + parsed.lastUsable + " (" + parsed.usableHosts + " usable)") : ""
    ].filter(Boolean).join("\n");
  } else if (vendor === "juniper") {
    snippet = [
      "# Router: " + routerName + " (Juniper Junos)",
      "set interfaces " + iface + " unit " + vlanNum + " description \"" + desc + "\"",
      "set interfaces " + iface + " unit " + vlanNum + " vlan-id " + vlanNum,
      "set interfaces " + iface + " unit " + vlanNum + " family inet address " + gwWithPrefix
    ].join("\n");
  } else if (vendor === "huawei") {
    snippet = [
      "# Router: " + routerName + " (Huawei VRP)",
      "interface " + iface + "." + vlanNum,
      " description " + desc,
      " dot1q termination vid " + vlanNum,
      " ip address " + gwIp + " " + netmaskDotted,
      " arp broadcast enable",
      " undo shutdown",
      "quit"
    ].join("\n");
  } else {
    snippet = [
      "! Router/Switch: " + routerName + " (Cisco IOS / Arista EOS)",
      "interface " + iface + "." + vlanNum,
      " description " + desc,
      " encapsulation dot1Q " + vlanNum,
      " ip address " + gwIp + " " + netmaskDotted,
      " no shutdown",
      "exit"
    ].join("\n");
  }

  return {
    success: true,
    vendor: vendor,
    routerName: routerName,
    description: desc,
    ipOrCidr: recType === "SUBNET" ? clean_(rec.CIDR) : clean_(rec.IP_ADDRESS),
    snippet: snippet
  };
}

function apiGetIpamAuditLogs(sessionToken, filters) {
  requireAuth_(sessionToken, "ipam:view");
  filters = filters || {};
  var q = clean_(filters.search).toLowerCase();
  var limit = Math.max(10, Math.min(300, parseInt(filters.limit, 10) || 120));
  var logs = readObjects_(DB.LOGS).filter(function(l) {
    var et = clean_(l.ENTITY_TYPE).toUpperCase();
    if (et.indexOf("IPAM") !== 0) return false;
    if (q) {
      var hay = [l.ACTOR, l.ACTION, l.ENTITY_TYPE, l.ENTITY_ID, l.DESCRIPTION].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
  logs.sort(function(a, b) {
    return String(b.CREATED_AT || "").localeCompare(String(a.CREATED_AT || ""));
  });
  return {
    success: true,
    total: logs.length,
    logs: logs.slice(0, limit).map(toClientObject_)
  };
}

function apiNormalizeIpamEntities(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  options = options || {};
  var createAggregates = options.createAggregates !== false;

  return withLock_(function() {
    var allSubnetsRaw = readObjects_(DB.IPAM_SUBNETS);
    var allSubnets = allSubnetsRaw.filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var now = new Date();
    var dirtySubs = [];
    var dirtyAddrs = [];

    var subById = {};
    allSubnets.forEach(function(s) { subById[clean_(s.SUBNET_ID)] = s; });

    // 1. Classify /24 & aggregate subnets first, then child subnets inherit owner
    allSubnets.sort(function(a, b) { return Number(a.PREFIX_LEN) - Number(b.PREFIX_LEN); });
    allSubnets.forEach(function(s) {
      var par = subById[clean_(s.PARENT_SUBNET_ID)] || null;
      var parsed = parseIpOrCidr_(s.CIDR);
      var ent = inferIpamEntityAndTags_(
        parsed, s.VRF, s.ROLE,
        [s.SUBNET_NAME, s.RAW_CLIENT_NAME, s.NOTES].join(" "),
        (par ? clean_(par.OWNER_ENTITY) : "") || clean_(s.OWNER_ENTITY),
        clean_(s.TENANT_ENTITY),
        s.TAGS
      );
      var reg = clean_(s.REGION_CODE) || (par ? clean_(par.REGION_CODE) : "") || extractIpamRegionCode_(s.SUBNET_NAME + " " + s.NOTES, clean_(s.DC_ID));
      var changed = (clean_(s.OWNER_ENTITY) !== ent.ownerEntity) ||
        (clean_(s.TENANT_ENTITY) !== ent.tenantEntity) ||
        (clean_(s.REGION_CODE) !== reg) ||
        (clean_(s.TAGS) !== ent.tags);
      if (changed) {
        s.OWNER_ENTITY = ent.ownerEntity;
        s.TENANT_ENTITY = ent.tenantEntity;
        s.REGION_CODE = reg;
        s.TAGS = ent.tags;
        s.UPDATED_AT = now;
        s.UPDATED_BY = auth.actor;
        if (s._row) dirtySubs.push(s);
      }
    });

    // 2. Optionally auto-create contiguous parent Aggregates (/21, /22, /23) for grouped /24 blocks of the same Entity & VRF
    var aggregatesCreated = [];
    if (createAggregates) {
      var existingCidrKey = {};
      allSubnets.forEach(function(s) { existingCidrKey[clean_(s.VRF) + "|" + clean_(s.CIDR)] = s; });
      var maxSub = 0;
      allSubnetsRaw.forEach(function(r) {
        var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
        if (m) maxSub = Math.max(maxSub, parseInt(m[1], 10));
      });
      var genId_ = function() { maxSub++; var s = String(maxSub); while (s.length < 4) s = "0" + s; return "SUB-" + s; };

      var groups = {};
      allSubnets.forEach(function(s) {
        if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) === 24 && clean_(s.OWNER_ENTITY) !== "INFRA") {
          var gk = clean_(s.OWNER_ENTITY) + "|" + clean_(s.VRF);
          if (!groups[gk]) groups[gk] = [];
          groups[gk].push(s);
        }
      });

      Object.keys(groups).forEach(function(gk) {
        var list = groups[gk].sort(function(a, b) { return Number(a.NETWORK_INT) - Number(b.NETWORK_INT); });
        var byNet = {};
        list.forEach(function(s) { byNet[Number(s.NETWORK_INT) >>> 0] = s; });
        var covered = {};

        [21, 22, 23].forEach(function(aggLen) {
          var num24 = Math.pow(2, 24 - aggLen);
          var span = num24 * 256;
          list.forEach(function(s) {
            var n = Number(s.NETWORK_INT) >>> 0;
            if (covered[n] || (n % span) !== 0) return;
            var allPresent = true;
            var members = [];
            for (var k = 0; k < num24; k++) {
              var mNet = (n + k * 256) >>> 0;
              if (!byNet[mNet] || covered[mNet]) { allPresent = false; break; }
              members.push(byNet[mNet]);
            }
            if (!allPresent) return;
            var aggCidr = uint32ToIpv4_(n) + "/" + aggLen;
            var aggKey = clean_(s.VRF) + "|" + aggCidr;
            var aggSub = existingCidrKey[aggKey];
            if (!aggSub) {
              var pAgg = parseIpOrCidr_(aggCidr);
              aggSub = {
                SUBNET_ID: genId_(),
                PARENT_SUBNET_ID: "",
                CIDR: pAgg.cidr,
                IP_VERSION: 4,
                NETWORK_INT: pAgg.networkInt,
                BROADCAST_INT: pAgg.broadcastInt,
                PREFIX_LEN: aggLen,
                SUBNET_NAME: clean_(s.OWNER_ENTITY) + " Aggregate " + pAgg.cidr + " (" + num24 + "x/24)",
                VRF: clean_(s.VRF),
                ROLE: "Aggregate",
                STATUS: "Active",
                DC_ID: "",
                VLAN_ID: "",
                GATEWAY: "",
                CUSTOMER_ID: "",
                RAW_CLIENT_NAME: "",
                MATCH_STATUS: "Infrastructure",
                MATCH_SCORE: 0,
                MATCH_NOTE: "Auto-aggregate " + num24 + " blok /24 milik " + clean_(s.OWNER_ENTITY),
                SOURCE_LABEL: "Auto-Aggregate",
                NOTES: "",
                CREATED_AT: now,
                CREATED_BY: auth.actor,
                UPDATED_AT: now,
                UPDATED_BY: auth.actor,
                IS_DELETED: false,
                OWNER_ENTITY: clean_(s.OWNER_ENTITY),
                TENANT_ENTITY: clean_(s.OWNER_ENTITY),
                REGION_CODE: "",
                GATEWAY_ROUTER: "",
                GATEWAY_INTERFACE: "",
                TICKET_NO: "",
                QUARANTINE_UNTIL: "",
                TAGS: members.some(function(m) { return clean_(m.TAGS).indexOf("Legacy: JCM") !== -1; }) ? "Legacy: JCM" : ""
              };
              existingCidrKey[aggKey] = aggSub;
              aggregatesCreated.push(aggSub);
            }
            members.forEach(function(m) {
              covered[Number(m.NETWORK_INT) >>> 0] = true;
              if (clean_(m.PARENT_SUBNET_ID) !== clean_(aggSub.SUBNET_ID)) {
                m.PARENT_SUBNET_ID = aggSub.SUBNET_ID;
                m.UPDATED_AT = now;
                m.UPDATED_BY = auth.actor;
                if (m._row && dirtySubs.indexOf(m) === -1) dirtySubs.push(m);
              }
            });
          });
        });
      });
    }

    // 3. Classify host addresses inheriting owner from parent subnet + detecting cross-entity tenant
    allAddrs.forEach(function(a) {
      var par = subById[clean_(a.SUBNET_ID)] || null;
      var parsed = parseIpOrCidr_(a.IP_ADDRESS);
      var ent = inferIpamEntityAndTags_(
        parsed, a.VRF, a.ASSIGNMENT_TYPE,
        [par ? par.SUBNET_NAME : "", a.RAW_CLIENT_NAME, a.DESCRIPTION, a.NOTES].join(" "),
        (par ? clean_(par.OWNER_ENTITY) : "") || clean_(a.OWNER_ENTITY),
        clean_(a.TENANT_ENTITY),
        a.TAGS
      );
      var reg = clean_(a.REGION_CODE) || (par ? clean_(par.REGION_CODE) : "");
      if (clean_(a.OWNER_ENTITY) !== ent.ownerEntity || clean_(a.TENANT_ENTITY) !== ent.tenantEntity || clean_(a.REGION_CODE) !== reg || clean_(a.TAGS) !== ent.tags) {
        a.OWNER_ENTITY = ent.ownerEntity;
        a.TENANT_ENTITY = ent.tenantEntity;
        a.REGION_CODE = reg;
        a.TAGS = ent.tags;
        a.UPDATED_AT = now;
        a.UPDATED_BY = auth.actor;
        if (a._row) dirtyAddrs.push(a);
      }
    });

    if (aggregatesCreated.length > 0) appendObjectsBatch_(DB.IPAM_SUBNETS, aggregatesCreated);
    if (dirtySubs.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtySubs);
    if (dirtyAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyAddrs);

    logAction_(auth.actor, "NORMALIZE", "IPAM_ENTITIES", "MULTI_ENTITY",
      "Normalisasi Multi-Entity IPAM: +" + aggregatesCreated.length + " aggregate, " + dirtySubs.length + " subnet & " + dirtyAddrs.length + " IP diperbarui.");

    return {
      success: true,
      aggregatesCreated: aggregatesCreated.length,
      createdAggregateCidrs: aggregatesCreated.map(function(a) { return a.CIDR; }),
      subnetsUpdated: dirtySubs.length,
      addressesUpdated: dirtyAddrs.length,
      message: "Normalisasi Multi-Entity selesai: +" + aggregatesCreated.length + " parent aggregate, " + dirtySubs.length + " subnet & " + dirtyAddrs.length + " IP diklasifikasikan ke CIFO/SIMAYA/FORTIVA/INFRA."
    };
  });
}

/**************** SLASH USAGE CLASSIFIER & MULTI-SLASH FREE IP PROVISIONER ****************/

var IPAM_SLASH_SPECS = [
  { prefixLen: 24, label: "/24", blockSize: 256, usableHosts: 254, tierLabel: "POP / BGP Pool (254 usable)" },
  { prefixLen: 25, label: "/25", blockSize: 128, usableHosts: 126, tierLabel: "Large Pool (126 usable)" },
  { prefixLen: 26, label: "/26", blockSize: 64, usableHosts: 62, tierLabel: "Medium Pool (62 usable)" },
  { prefixLen: 27, label: "/27", blockSize: 32, usableHosts: 30, tierLabel: "Enterprise Block (30 usable)" },
  { prefixLen: 28, label: "/28", blockSize: 16, usableHosts: 14, tierLabel: "Enterprise DIA (14 usable)" },
  { prefixLen: 29, label: "/29", blockSize: 8, usableHosts: 6, tierLabel: "Corporate Static (6 usable)" },
  { prefixLen: 30, label: "/30", blockSize: 4, usableHosts: 2, tierLabel: "PTP / Small DIA (2 usable)" },
  { prefixLen: 31, label: "/31", blockSize: 2, usableHosts: 2, tierLabel: "PTP RFC 3021 (2 host)" },
  { prefixLen: 32, label: "/32", blockSize: 1, usableHosts: 1, tierLabel: "Single Host / Loopback (1 IP)" }
];

var IPAM_SLASH_SPEC_MAP_ = (function() {
  var m = {};
  IPAM_SLASH_SPECS.forEach(function(sp) { m[sp.prefixLen] = sp; });
  return m;
})();

function computeIpamSlashAnalytics_(enrichedSubnets, enrichedAddrs) {
  var subnets = enrichedSubnets || [];
  var addrs = enrichedAddrs || [];
  var items = [];
  var explicitByVrf24 = {};

  // Detect which /24 subnets act purely as parent containers (hold children or unwrapped hosts and no customer binding)
  var hasChildOrHost24 = {};
  subnets.forEach(function(s) {
    if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) >= 25 && clean_(s.STATUS) !== "Available" && clean_(s.STATUS) !== "Free" && clean_(s.STATUS) !== "Deprecated") {
      var k24 = clean_(s.VRF) + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0);
      hasChildOrHost24[k24] = true;
    }
  });
  addrs.forEach(function(a) {
    if (Number(a.IP_VERSION) === 4 && clean_(a.STATUS) !== "Available" && clean_(a.STATUS) !== "Deprecated") {
      var k24 = clean_(a.VRF) + "|" + ((Number(a.IP_INT) >>> 8) >>> 0);
      hasChildOrHost24[k24] = true;
    }
  });

  // Pass 1: Explicit allocated IPv4 subnets (/25../32, plus dedicated /24 allocations)
  subnets.forEach(function(s) {
    if (Number(s.IP_VERSION) !== 4) return;
    var pLen = Number(s.PREFIX_LEN);
    if (pLen < 24 || pLen > 32) return;
    var st = clean_(s.STATUS);
    if (st === "Available" || st === "Free" || st === "Deprecated") return;

    var k24 = clean_(s.VRF) + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0);
    if (pLen === 24) {
      var isDedicated24 = !!clean_(s.CUSTOMER_ID) ||
        /^(dedicated client|customer static|broadband\/pppoe pool|nat\/cgnat pool|server farm|dynamic pool)$/i.test(clean_(s.ROLE));
      if (!isDedicated24 || hasChildOrHost24[k24]) {
        // Container /24 pool — its used allocations are counted individually at their exact slash
        if (!clean_(s.CUSTOMER_ID)) return;
      }
    }

    var bSize = Math.pow(2, 32 - pLen);
    var usable = pLen === 32 ? 1 : (pLen === 31 ? 2 : Math.max(1, bSize - 2));
    var sStart = Number(s.NETWORK_INT) >>> 0;
    var sEnd = Number(s.BROADCAST_INT) >>> 0;
    if (!explicitByVrf24[k24]) explicitByVrf24[k24] = [];
    explicitByVrf24[k24].push({ start: sStart, end: sEnd, prefixLen: pLen, cidr: clean_(s.CIDR) });

    items.push({
      itemType: "SUBNET",
      source: "Explicit Subnet",
      canConsolidate: false,
      recordId: clean_(s.SUBNET_ID),
      subnetId: clean_(s.SUBNET_ID),
      parentSubnetId: clean_(s.PARENT_SUBNET_ID),
      cidr: clean_(s.CIDR),
      prefixLen: pLen,
      slashLabel: "/" + pLen,
      blockSize: bSize,
      usableHosts: usable,
      assignedHostCount: (s.UTIL && s.UTIL.usedCount) ? s.UTIL.usedCount : bSize,
      ownerEntity: clean_(s.OWNER_ENTITY) || "CIFO",
      tenantEntity: clean_(s.TENANT_ENTITY) || clean_(s.OWNER_ENTITY) || "CIFO",
      isCrossEntity: !!s.IS_CROSS_ENTITY,
      regionCode: clean_(s.REGION_CODE),
      dcId: clean_(s.DC_ID),
      dcLabel: clean_(s.DC_LABEL),
      vrf: clean_(s.VRF),
      role: clean_(s.ROLE),
      status: st,
      customerId: clean_(s.CUSTOMER_ID),
      customerName: clean_(s.CUSTOMER_NAME) || clean_(s.RAW_CLIENT_NAME) || clean_(s.SUBNET_NAME),
      rawClientName: clean_(s.RAW_CLIENT_NAME),
      gateway: clean_(s.GATEWAY),
      gatewayRouter: clean_(s.GATEWAY_ROUTER),
      vlanId: clean_(s.VLAN_ID),
      hostRecordIds: []
    });
  });

  // Pass 2: Unwrapped used IPv4 host addresses -> stamp exact slash & infer contiguous CIDR clusters
  var buckets = {};
  addrs.forEach(function(a) {
    if (Number(a.IP_VERSION) !== 4) return;
    var st = clean_(a.STATUS);
    if (st === "Available" || st === "Deprecated") {
      a.EFFECTIVE_SLASH = "/32";
      a.EFFECTIVE_CIDR = clean_(a.IP_ADDRESS) + "/32";
      return;
    }
    var ipN = Number(a.IP_INT) >>> 0;
    var base24 = (ipN >>> 8) >>> 0;
    var k24 = clean_(a.VRF) + "|" + base24;
    var expList = explicitByVrf24[k24] || [];
    var covering = null;
    for (var i = 0; i < expList.length; i++) {
      if (ipN >= expList[i].start && ipN <= expList[i].end) {
        if (!covering || expList[i].prefixLen > covering.prefixLen) covering = expList[i];
      }
    }
    if (covering) {
      a.EFFECTIVE_SLASH = "/" + covering.prefixLen;
      a.EFFECTIVE_CIDR = covering.cidr;
      return; // Already accounted for by explicit child subnet
    }
    if (!buckets[k24]) buckets[k24] = { vrf: clean_(a.VRF), base24: (base24 * 256) >>> 0, expList: expList, list: [] };
    buckets[k24].list.push(a);
  });

  Object.keys(buckets).forEach(function(k24) {
    var b = buckets[k24];
    var ownerByOffset = {};
    b.expList.forEach(function(ex) {
      var sOff = Math.max(0, ex.start - b.base24);
      var eOff = Math.min(255, ex.end - b.base24);
      for (var o = sOff; o <= eOff; o++) ownerByOffset[o] = "__SUBNET__";
    });

    var byOwner = {};
    b.list.forEach(function(a) {
      var off = (Number(a.IP_INT) >>> 0) - b.base24;
      if (off < 0 || off > 255) return;
      var cid = clean_(a.CUSTOMER_ID);
      var rawN = clean_(a.RAW_CLIENT_NAME).toLowerCase().replace(/\s+/g, " ");
      var hostN = clean_(a.HOSTNAME).toLowerCase();
      var oKey = cid ? ("CUST:" + cid)
        : (rawN ? ("RAW:" + rawN)
          : (hostN && clean_(a.ASSIGNMENT_TYPE) !== "Gateway" ? ("HOST:" + clean_(a.ASSIGNMENT_TYPE) + ":" + hostN)
            : ("SINGLE:" + clean_(a.IP_RECORD_ID))));
      ownerByOffset[off] = oKey;
      if (!byOwner[oKey]) byOwner[oKey] = [];
      byOwner[oKey].push({ off: off, addr: a });
    });

    Object.keys(byOwner).forEach(function(oKey) {
      var rows = byOwner[oKey].sort(function(x, y) { return x.off - y.off; });
      // Split into contiguous clusters (never bridge over another owner's IP or gap > 2)
      var clusters = [];
      var cur = [];
      for (var i = 0; i < rows.length; i++) {
        if (!cur.length) {
          cur.push(rows[i]);
          continue;
        }
        var prevOff = cur[cur.length - 1].off;
        var nextOff = rows[i].off;
        var foreignBetween = false;
        for (var mid = prevOff + 1; mid < nextOff; mid++) {
          if (ownerByOffset[mid] && ownerByOffset[mid] !== oKey) {
            foreignBetween = true;
            break;
          }
        }
        if (foreignBetween || (nextOff - prevOff) > 2) {
          clusters.push(cur);
          cur = [rows[i]];
        } else {
          cur.push(rows[i]);
        }
      }
      if (cur.length) clusters.push(cur);

      clusters.forEach(function(cl) {
        var k = cl.length;
        var minOff = cl[0].off;
        var maxOff = cl[k - 1].off;
        var firstA = cl[0].addr;
        var inferredLen = 0;
        var inferredNetOff = 0;

        if (k >= 2 && oKey.indexOf("SINGLE:") !== 0) {
          var isPtpHint = /ptp|point.?to.?point|\/31|bgp/i.test([firstA.ASSIGNMENT_TYPE, firstA.DESCRIPTION, firstA.NOTES].join(" "));
          var candidateLens = (k === 2 && minOff % 4 === 1 && maxOff === minOff + 1)
            ? [30, 29, 28, 27, 26, 25, 24]
            : [31, 30, 29, 28, 27, 26, 25, 24];

          for (var li = 0; li < candidateLens.length; li++) {
            var tryLen = candidateLens[li];
            if (tryLen === 31 && !(k === 2 && minOff % 2 === 0 && maxOff === minOff + 1 && (isPtpHint || minOff % 4 === 0))) continue;
            var trySize = 1 << (32 - tryLen);
            var netOff = minOff & ~(trySize - 1);
            var bcastOff = netOff + trySize - 1;
            if (maxOff > bcastOff) continue;

            var collision = false;
            for (var co = netOff; co <= bcastOff; co++) {
              if (ownerByOffset[co] && ownerByOffset[co] !== oKey) {
                collision = true;
                break;
              }
            }
            if (collision) continue;

            var tryUsable = tryLen === 31 ? 2 : Math.max(1, trySize - 2);
            var minNeeded = tryLen === 31 ? 2 : Math.max(2, Math.ceil(tryUsable * 0.5));
            if (k >= minNeeded) {
              inferredLen = tryLen;
              inferredNetOff = netOff;
              break;
            }
          }
        }

        if (inferredLen >= 24 && inferredLen <= 31) {
          var bSize = 1 << (32 - inferredLen);
          var usable = inferredLen === 31 ? 2 : Math.max(1, bSize - 2);
          var cidrStr = uint32ToIpv4_((b.base24 + inferredNetOff) >>> 0) + "/" + inferredLen;
          cl.forEach(function(x) {
            x.addr.EFFECTIVE_SLASH = "/" + inferredLen;
            x.addr.EFFECTIVE_CIDR = cidrStr;
          });
          items.push({
            itemType: "CLUSTER",
            source: "Auto-Deteksi Host",
            canConsolidate: true,
            recordId: clean_(firstA.IP_RECORD_ID),
            subnetId: clean_(firstA.SUBNET_ID),
            parentSubnetId: clean_(firstA.SUBNET_ID),
            cidr: cidrStr,
            prefixLen: inferredLen,
            slashLabel: "/" + inferredLen,
            blockSize: bSize,
            usableHosts: usable,
            assignedHostCount: k,
            ownerEntity: clean_(firstA.OWNER_ENTITY) || "CIFO",
            tenantEntity: clean_(firstA.TENANT_ENTITY) || clean_(firstA.OWNER_ENTITY) || "CIFO",
            isCrossEntity: !!firstA.IS_CROSS_ENTITY,
            regionCode: clean_(firstA.REGION_CODE),
            dcId: clean_(firstA.DC_ID),
            dcLabel: clean_(firstA.DC_LABEL),
            vrf: clean_(firstA.VRF),
            role: inferredLen === 31 ? "PTP Customer" : "Dedicated Client",
            status: clean_(firstA.STATUS) || "Active",
            customerId: clean_(firstA.CUSTOMER_ID),
            customerName: clean_(firstA.CUSTOMER_NAME) || clean_(firstA.RAW_CLIENT_NAME) || clean_(firstA.HOSTNAME) || cidrStr,
            rawClientName: clean_(firstA.RAW_CLIENT_NAME),
            gateway: inferredLen <= 30 ? uint32ToIpv4_((b.base24 + inferredNetOff + 1) >>> 0) : "",
            gatewayRouter: clean_(firstA.GATEWAY_ROUTER),
            vlanId: clean_(firstA.VLAN_ID),
            hostRecordIds: cl.map(function(x) { return clean_(x.addr.IP_RECORD_ID); })
          });
        } else {
          // Single host(s) -> /32
          cl.forEach(function(x) {
            var a = x.addr;
            var c32 = clean_(a.IP_ADDRESS) + "/32";
            a.EFFECTIVE_SLASH = "/32";
            a.EFFECTIVE_CIDR = c32;
            items.push({
              itemType: "HOST",
              source: "Single Host IP",
              canConsolidate: false,
              recordId: clean_(a.IP_RECORD_ID),
              subnetId: clean_(a.SUBNET_ID),
              parentSubnetId: clean_(a.SUBNET_ID),
              cidr: c32,
              prefixLen: 32,
              slashLabel: "/32",
              blockSize: 1,
              usableHosts: 1,
              assignedHostCount: 1,
              ownerEntity: clean_(a.OWNER_ENTITY) || "CIFO",
              tenantEntity: clean_(a.TENANT_ENTITY) || clean_(a.OWNER_ENTITY) || "CIFO",
              isCrossEntity: !!a.IS_CROSS_ENTITY,
              regionCode: clean_(a.REGION_CODE),
              dcId: clean_(a.DC_ID),
              dcLabel: clean_(a.DC_LABEL),
              vrf: clean_(a.VRF),
              role: clean_(a.ASSIGNMENT_TYPE) || "Customer",
              status: clean_(a.STATUS) || "Active",
              customerId: clean_(a.CUSTOMER_ID),
              customerName: clean_(a.CUSTOMER_NAME) || clean_(a.RAW_CLIENT_NAME) || clean_(a.HOSTNAME) || clean_(a.IP_ADDRESS),
              rawClientName: clean_(a.RAW_CLIENT_NAME),
              gateway: "",
              gatewayRouter: clean_(a.GATEWAY_ROUTER),
              vlanId: clean_(a.VLAN_ID),
              hostRecordIds: [clean_(a.IP_RECORD_ID)]
            });
          });
        }
      });
    });
  });

  // Aggregate summary by slash
  var statsMap = {};
  IPAM_SLASH_SPECS.forEach(function(sp) {
    statsMap[sp.prefixLen] = {
      prefixLen: sp.prefixLen,
      label: sp.label,
      tierLabel: sp.tierLabel,
      blockSize: sp.blockSize,
      usableHosts: sp.usableHosts,
      blockCount: 0,
      explicitCount: 0,
      inferredCount: 0,
      singleHostCount: 0,
      totalIpsConsumed: 0,
      assignedHostCount: 0,
      clientSet: {}
    };
  });

  var totalConsumed = 0;
  var consolidatableCount = 0;
  items.forEach(function(it) {
    var st = statsMap[it.prefixLen];
    if (!st) return;
    st.blockCount++;
    if (it.itemType === "SUBNET") st.explicitCount++;
    else if (it.itemType === "CLUSTER") { st.inferredCount++; consolidatableCount++; }
    else st.singleHostCount++;
    st.totalIpsConsumed += it.blockSize;
    st.assignedHostCount += it.assignedHostCount;
    if (it.customerId || it.customerName) st.clientSet[it.customerId || it.customerName.toLowerCase()] = true;
    totalConsumed += it.blockSize;
  });

  var bySlash = IPAM_SLASH_SPECS.map(function(sp) {
    var st = statsMap[sp.prefixLen];
    return {
      prefixLen: st.prefixLen,
      label: st.label,
      tierLabel: st.tierLabel,
      blockSize: st.blockSize,
      usableHosts: st.usableHosts,
      blockCount: st.blockCount,
      explicitCount: st.explicitCount,
      inferredCount: st.inferredCount,
      singleHostCount: st.singleHostCount,
      totalIpsConsumed: st.totalIpsConsumed,
      assignedHostCount: st.assignedHostCount,
      uniqueClients: Object.keys(st.clientSet).length,
      sharePct: totalConsumed > 0 ? Math.round((st.totalIpsConsumed / totalConsumed) * 1000) / 10 : 0
    };
  });

  items.sort(function(a, b) {
    if (a.prefixLen !== b.prefixLen) return a.prefixLen - b.prefixLen;
    return a.cidr.localeCompare(b.cidr);
  });

  return {
    bySlash: bySlash,
    items: items,
    totalBlocks: items.length,
    totalConsumedIps: totalConsumed,
    consolidatableCount: consolidatableCount
  };
}

function apiGetIpamSlashAnalytics(sessionToken, filters) {
  filters = filters || {};
  var ov = apiGetIpamOverview(sessionToken, {
    ownerEntity: filters.ownerEntity || filters.entity || "ALL",
    includeCrossEntity: isTrue_(filters.includeCrossEntity),
    regionCode: filters.regionCode || "",
    vrf: filters.vrf || "",
    dcId: filters.dcId || "",
    _includeFullSlashItems: true
  });
  var full = ov.slashAnalytics || { bySlash: [], items: [], totalBlocks: 0, totalConsumedIps: 0, consolidatableCount: 0 };
  var filterSlash = parseInt(filters.prefixLen, 10);
  var filterSource = clean_(filters.source).toLowerCase();
  var q = clean_(filters.search).toLowerCase();

  var filteredItems = (full.items || []).filter(function(it) {
    if (!isNaN(filterSlash) && filterSlash >= 24 && filterSlash <= 32 && it.prefixLen !== filterSlash) return false;
    if (filterSource === "explicit" && it.itemType !== "SUBNET") return false;
    if (filterSource === "inferred" && it.itemType !== "CLUSTER") return false;
    if (filterSource === "host" && it.itemType !== "HOST") return false;
    if (q) {
      var hay = [it.cidr, it.slashLabel, it.customerName, it.rawClientName, it.ownerEntity, it.regionCode, it.vrf, it.dcLabel, it.vlanId, it.gatewayRouter].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });

  return {
    success: true,
    bySlash: full.bySlash,
    totalBlocks: full.totalBlocks,
    totalConsumedIps: full.totalConsumedIps,
    consolidatableCount: full.consolidatableCount,
    totalFilteredItems: filteredItems.length,
    items: filteredItems.slice(0, 400)
  };
}

function apiConsolidateIpamHostClusters(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  options = options || {};
  var onlyCidrs = Array.isArray(options.cidrs) && options.cidrs.length ? options.cidrs.map(clean_) : null;
  var onlyPrefixLen = parseInt(options.prefixLen, 10);

  var ov = apiGetIpamOverview(sessionToken, {
    ownerEntity: options.ownerEntity || "ALL",
    regionCode: options.regionCode || "",
    vrf: options.vrf || "",
    _includeFullSlashItems: true
  });
  var full = ov.slashAnalytics || { items: [] };
  var targets = (full.items || []).filter(function(it) {
    if (!it.canConsolidate || it.itemType !== "CLUSTER") return false;
    if (onlyCidrs && onlyCidrs.indexOf(it.cidr) === -1) return false;
    if (!isNaN(onlyPrefixLen) && onlyPrefixLen >= 24 && onlyPrefixLen <= 31 && it.prefixLen !== onlyPrefixLen) return false;
    return true;
  });

  if (!targets.length) {
    return { success: true, createdCount: 0, cidrs: [], message: "Tidak ada cluster host baru yang perlu dikonsolidasi menjadi child prefix." };
  }

  return withLock_(function() {
    var allSubnetsRaw = readObjects_(DB.IPAM_SUBNETS);
    var activeSubnets = allSubnetsRaw.filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var addrById = {};
    allAddrs.forEach(function(a) { addrById[clean_(a.IP_RECORD_ID)] = a; });

    var existingKeys = {};
    activeSubnets.forEach(function(s) { existingKeys[clean_(s.VRF) + "|" + clean_(s.CIDR)] = true; });
    var maxSub = 0;
    allSubnetsRaw.forEach(function(r) {
      var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
      if (m) maxSub = Math.max(maxSub, parseInt(m[1], 10));
    });
    var genId_ = function() { maxSub++; var s = String(maxSub); while (s.length < 4) s = "0" + s; return "SUB-" + s; };

    var now = new Date();
    var newSubnets = [];
    var dirtyAddrs = [];

    targets.forEach(function(t) {
      var k = clean_(t.vrf) + "|" + clean_(t.cidr);
      if (existingKeys[k]) return;
      var parsed = parseIpOrCidr_(t.cidr);
      if (!parsed) return;
      // Double-check no partial overlap against existing subnets
      var overlaps = activeSubnets.some(function(other) {
        if (clean_(other.VRF) !== clean_(t.vrf) || Number(other.IP_VERSION) !== 4) return false;
        if (!subnetOverlapsRange_(4, parsed.networkInt, parsed.broadcastInt, 4, other.NETWORK_INT, other.BROADCAST_INT)) return false;
        var otherContains = subnetContainsRange_(4, other.NETWORK_INT, other.BROADCAST_INT, 4, parsed.networkInt, parsed.broadcastInt);
        if (otherContains && Number(other.PREFIX_LEN) < parsed.prefixLen) return false;
        return true;
      });
      if (overlaps) return;

      var parentSub = findTightestParentSubnet_(parsed, clean_(t.vrf), activeSubnets, "");
      var subId = genId_();
      var rec = {
        SUBNET_ID: subId,
        PARENT_SUBNET_ID: parentSub ? clean_(parentSub.SUBNET_ID) : clean_(t.parentSubnetId),
        CIDR: parsed.cidr,
        IP_VERSION: 4,
        NETWORK_INT: parsed.networkInt,
        BROADCAST_INT: parsed.broadcastInt,
        PREFIX_LEN: parsed.prefixLen,
        SUBNET_NAME: (clean_(t.customerName) || parsed.cidr) + " (" + parsed.cidr + ")",
        VRF: clean_(t.vrf),
        ROLE: clean_(t.role) || (parsed.prefixLen === 31 ? "PTP Customer" : "Dedicated Client"),
        STATUS: clean_(t.status) || "Active",
        DC_ID: clean_(t.dcId) || (parentSub ? clean_(parentSub.DC_ID) : ""),
        VLAN_ID: clean_(t.vlanId) || (parentSub ? clean_(parentSub.VLAN_ID) : ""),
        GATEWAY: clean_(t.gateway),
        CUSTOMER_ID: clean_(t.customerId),
        RAW_CLIENT_NAME: clean_(t.rawClientName) || clean_(t.customerName),
        MATCH_STATUS: clean_(t.customerId) ? "Matched" : (clean_(t.rawClientName) ? "Review" : "Infrastructure"),
        MATCH_SCORE: clean_(t.customerId) ? 100 : 0,
        MATCH_NOTE: "Dikonsolidasi otomatis dari " + t.assignedHostCount + " IP host berurutan (" + t.slashLabel + ")",
        SOURCE_LABEL: "Auto-Classify",
        NOTES: "",
        CREATED_AT: now,
        CREATED_BY: auth.actor,
        UPDATED_AT: now,
        UPDATED_BY: auth.actor,
        IS_DELETED: false,
        OWNER_ENTITY: clean_(t.ownerEntity) || (parentSub ? clean_(parentSub.OWNER_ENTITY) : "CIFO"),
        TENANT_ENTITY: clean_(t.tenantEntity) || clean_(t.ownerEntity) || "CIFO",
        REGION_CODE: clean_(t.regionCode) || (parentSub ? clean_(parentSub.REGION_CODE) : ""),
        GATEWAY_ROUTER: clean_(t.gatewayRouter) || (parentSub ? clean_(parentSub.GATEWAY_ROUTER) : ""),
        GATEWAY_INTERFACE: "",
        TICKET_NO: clean_(options.ticketNo),
        QUARANTINE_UNTIL: "",
        TAGS: ""
      };
      newSubnets.push(rec);
      activeSubnets.push(rec);
      existingKeys[k] = true;

      (t.hostRecordIds || []).forEach(function(aid) {
        var a = addrById[aid];
        if (a && clean_(a.SUBNET_ID) !== subId) {
          a.SUBNET_ID = subId;
          a.PREFIX_LEN = parsed.prefixLen;
          a.UPDATED_AT = now;
          a.UPDATED_BY = auth.actor;
          if (a._row) dirtyAddrs.push(a);
        }
      });
    });

    if (newSubnets.length > 0) appendObjectsBatch_(DB.IPAM_SUBNETS, newSubnets);
    if (dirtyAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyAddrs);

    if (newSubnets.length > 0) {
      logAction_(auth.actor, "CONSOLIDATE", "IPAM_SUBNET", "AUTO_CLASSIFY",
        "Konsolidasi otomatis " + newSubnets.length + " child prefix dari cluster host IP: " +
        newSubnets.slice(0, 10).map(function(s) { return s.CIDR; }).join(", ") +
        (newSubnets.length > 10 ? " (+" + (newSubnets.length - 10) + " lainnya)" : ""));
    }

    return {
      success: true,
      createdCount: newSubnets.length,
      cidrs: newSubnets.map(function(s) { return s.CIDR; }),
      message: newSubnets.length
        ? ("Konsolidasi selesai: " + newSubnets.length + " cluster host IP dipromosikan menjadi child prefix CIDR resmi.")
        : "Seluruh cluster host sudah memiliki child prefix CIDR resmi."
    };
  });
}

function computeIpamFreeAvailability_(allSubnets, allAddrs, criteria, dcMap, hideCore) {
  criteria = criteria || {};
  dcMap = dcMap || {};
  var targetEntity = normalizeIpamEntityCode_(criteria.ownerEntity || criteria.entity);
  if (targetEntity === "ALL") targetEntity = "";
  var targetRegion = clean_(criteria.regionCode || criteria.region).toUpperCase();
  var targetDcId = clean_(criteria.dcId);
  var targetVrf = clean_(criteria.vrf);
  var selectedPrefixLen = parseInt(criteria.prefixLen, 10) || 29;
  if (selectedPrefixLen < 24 || selectedPrefixLen > 32) selectedPrefixLen = 29;
  var quantity = Math.max(1, Math.min(10, parseInt(criteria.quantity || criteria.limit, 10) || 1));
  var candidateLimit = Math.max(quantity, Math.min(24, parseInt(criteria.candidateLimit, 10) || 12));
  var strategy = clean_(criteria.strategy).toLowerCase() === "spacious" ? "spacious" : "best-fit";

  // Build per-(VRF, /24) lookup of child subnets and non-available host addresses for O(1) bitmask filling
  var childrenByVrf24 = {};
  var addrsByVrf24 = {};
  var explicit24ByKey = {};

  allSubnets.forEach(function(s) {
    if (Number(s.IP_VERSION) !== 4) return;
    var pLen = Number(s.PREFIX_LEN);
    var vrf = clean_(s.VRF);
    if (pLen === 24) {
      explicit24ByKey[vrf + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0)] = s;
    } else if (pLen >= 25) {
      if (clean_(s.STATUS) === "Available" || clean_(s.STATUS) === "Free" || clean_(s.STATUS) === "Deprecated") return;
      var k24 = vrf + "|" + ((Number(s.NETWORK_INT) >>> 8) >>> 0);
      if (!childrenByVrf24[k24]) childrenByVrf24[k24] = [];
      childrenByVrf24[k24].push(s);
    }
  });
  allAddrs.forEach(function(a) {
    if (Number(a.IP_VERSION) !== 4) return;
    if (clean_(a.STATUS) === "Available" || clean_(a.STATUS) === "Deprecated") return;
    var k24 = clean_(a.VRF) + "|" + ((Number(a.IP_INT) >>> 8) >>> 0);
    if (!addrsByVrf24[k24]) addrsByVrf24[k24] = [];
    addrsByVrf24[k24].push(a);
  });

  // Collect all candidate /24 pool units (explicit /24 pools + uncarved /24 slices inside /21-/23 aggregates)
  var units = [];
  var seenUnit = {};

  var pushUnit_ = function(s, base24, isExisting24) {
    var vrf = clean_(s.VRF);
    var uKey = vrf + "|" + ((base24 >>> 8) >>> 0);
    if (seenUnit[uKey]) return;
    if (clean_(s.CUSTOMER_ID)) return;
    if (/^(dedicated client|customer static|ptp customer|loopback|loopback device|broadband\/pppoe pool|nat\/cgnat pool)$/i.test(clean_(s.ROLE))) return;
    if (clean_(s.STATUS) === "Quarantine" || clean_(s.STATUS) === "Deprecated") return;
    var parsedS = parseIpOrCidr_(s.CIDR);
    var entM = inferIpamEntityAndTags_(parsedS, vrf, s.ROLE, [s.SUBNET_NAME, s.NOTES].join(" "), s.OWNER_ENTITY, s.TENANT_ENTITY, s.TAGS);
    if (hideCore && isIpamCoreRestricted_({ OWNER_ENTITY: entM.ownerEntity, VRF: vrf, ROLE: s.ROLE }, true)) return;
    if (targetEntity && entM.ownerEntity !== targetEntity) return;
    if (targetVrf && vrf !== targetVrf) return;
    if (targetDcId && clean_(s.DC_ID) !== targetDcId) return;
    var dcId = clean_(s.DC_ID);
    var dcLabel = dcMap[dcId] ? clean_(dcMap[dcId].DC_CODE || dcMap[dcId].DC_NAME) : dcId;
    var regCode = clean_(s.REGION_CODE).toUpperCase() || extractIpamRegionCode_(s.SUBNET_NAME + " " + s.NOTES, dcLabel);
    if (targetRegion && regCode !== targetRegion) return;

    seenUnit[uKey] = true;
    var occ = new Uint8Array(256);
    var kids = childrenByVrf24[uKey] || [];
    kids.forEach(function(c) {
      var so = Math.max(0, (Number(c.NETWORK_INT) >>> 0) - base24);
      var eo = Math.min(255, (Number(c.BROADCAST_INT) >>> 0) - base24);
      for (var i = so; i <= eo; i++) occ[i] = 1;
    });
    var hs = addrsByVrf24[uKey] || [];
    hs.forEach(function(a) {
      var o = (Number(a.IP_INT) >>> 0) - base24;
      if (o >= 0 && o <= 255) occ[o] = 1;
    });
    var gwOffset = -1;
    if (isExisting24 && clean_(s.GATEWAY)) {
      var gwp = parseIpOrCidr_(s.GATEWAY);
      if (gwp && gwp.version === 4) {
        var go = (gwp.ipInt >>> 0) - base24;
        if (go >= 0 && go <= 255) gwOffset = go;
      }
    }

    var usedCount = 0;
    for (var idx = 0; idx < 256; idx++) if (occ[idx]) usedCount++;
    var utilPct = Math.round((usedCount / 256) * 1000) / 10;

    units.push({
      base24: base24 >>> 0,
      cidr24: uint32ToIpv4_(base24 >>> 0) + "/24",
      isExisting24: isExisting24,
      parentSubnetId: clean_(s.SUBNET_ID),
      parentCidr: clean_(s.CIDR),
      parentName: clean_(s.SUBNET_NAME),
      vrf: vrf,
      ownerEntity: entM.ownerEntity,
      regionCode: regCode,
      dcId: dcId,
      dcLabel: dcLabel,
      vlanId: clean_(s.VLAN_ID),
      gatewayRouter: clean_(s.GATEWAY_ROUTER),
      occ: occ,
      gwOffset: gwOffset,
      usedCount: usedCount,
      utilPct: utilPct
    });
  };

  // First process explicit /24 pools, then uncarved /24 slices inside /21-/23 aggregates
  allSubnets.forEach(function(s) {
    if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) === 24) {
      pushUnit_(s, Number(s.NETWORK_INT) >>> 0, true);
    }
  });
  allSubnets.forEach(function(s) {
    if (Number(s.IP_VERSION) === 4 && Number(s.PREFIX_LEN) >= 21 && Number(s.PREFIX_LEN) <= 23) {
      var startB = Number(s.NETWORK_INT) >>> 0;
      var endB = Number(s.BROADCAST_INT) >>> 0;
      for (var b = startB; b <= endB; b += 256) {
        var k24 = clean_(s.VRF) + "|" + ((b >>> 8) >>> 0);
        if (!explicit24ByKey[k24]) {
          pushUnit_(s, b >>> 0, false);
        }
      }
    }
  });

  // Sort units according to allocation strategy
  units.sort(function(a, b) {
    var aFull = a.usedCount >= 254 ? 1 : 0;
    var bFull = b.usedCount >= 254 ? 1 : 0;
    if (aFull !== bFull) return aFull - bFull;
    if (strategy === "spacious") {
      if (a.usedCount !== b.usedCount) return a.usedCount - b.usedCount;
      return a.base24 - b.base24;
    }
    // Best-Fit: prefer partially utilized pools (usedCount > 0, higher util first) to preserve pristine /24 pools
    var aPartial = a.usedCount > 0 ? 0 : 1;
    var bPartial = b.usedCount > 0 ? 0 : 1;
    if (aPartial !== bPartial) return aPartial - bPartial;
    if (a.usedCount !== b.usedCount) return b.usedCount - a.usedCount;
    return a.base24 - b.base24;
  });

  var availCounts = {};
  var sampleBySlash = {};
  IPAM_SLASH_SPECS.forEach(function(sp) { availCounts[sp.prefixLen] = 0; sampleBySlash[sp.prefixLen] = ""; });
  var candidates = [];

  units.forEach(function(u) {
    var occ = u.occ;
    IPAM_SLASH_SPECS.forEach(function(sp) {
      var pLen = sp.prefixLen;
      var bSize = sp.blockSize;
      if (pLen === 32) {
        for (var o = 1; o <= 254; o++) {
          if (occ[o] === 0 && o !== u.gwOffset) {
            availCounts[32]++;
            var ipStr = uint32ToIpv4_((u.base24 + o) >>> 0);
            if (!sampleBySlash[32]) sampleBySlash[32] = ipStr + "/32";
            if (selectedPrefixLen === 32 && candidates.length < candidateLimit) {
              candidates.push({
                cidr: ipStr + "/32",
                ipAddress: ipStr,
                prefixLen: 32,
                networkIp: ipStr,
                gateway: "",
                firstUsable: ipStr,
                lastUsable: ipStr,
                broadcastIp: ipStr,
                usableHosts: 1,
                blockSize: 1,
                parentSubnetId: u.parentSubnetId,
                parentCidr: u.parentCidr,
                parentName: u.parentName,
                parentUtilPct: u.utilPct,
                existingEmptySubnetId: "",
                ownerEntity: u.ownerEntity,
                vrf: u.vrf,
                dcId: u.dcId,
                dcLabel: u.dcLabel,
                regionCode: u.regionCode,
                vlanId: u.vlanId,
                gatewayRouter: u.gatewayRouter,
                strategy: strategy === "spacious" ? "Low-Utilization Pool" : (u.usedCount > 0 ? "Best-Fit (Optimasi Fragmentasi)" : "Available /24 Pool")
              });
            }
          }
        }
        return;
      }

      for (var off = 0; off < 256; off += bSize) {
        var isFree = true;
        for (var j = 0; j < bSize; j++) {
          if (occ[off + j] !== 0) { isFree = false; break; }
        }
        if (isFree) {
          availCounts[pLen]++;
          var netInt = (u.base24 + off) >>> 0;
          var bcastInt = (netInt + bSize - 1) >>> 0;
          var cidrStr = uint32ToIpv4_(netInt) + "/" + pLen;
          if (!sampleBySlash[pLen]) sampleBySlash[pLen] = cidrStr;
          if (selectedPrefixLen === pLen && candidates.length < candidateLimit) {
            var firstU = pLen === 31 ? uint32ToIpv4_(netInt) : uint32ToIpv4_((netInt + 1) >>> 0);
            var lastU = pLen === 31 ? uint32ToIpv4_(bcastInt) : uint32ToIpv4_((bcastInt - 1) >>> 0);
            candidates.push({
              cidr: cidrStr,
              ipAddress: "",
              prefixLen: pLen,
              networkIp: uint32ToIpv4_(netInt),
              gateway: pLen <= 30 ? firstU : "",
              firstUsable: firstU,
              lastUsable: lastU,
              broadcastIp: uint32ToIpv4_(bcastInt),
              usableHosts: sp.usableHosts,
              blockSize: bSize,
              parentSubnetId: u.parentSubnetId,
              parentCidr: u.parentCidr,
              parentName: u.parentName,
              parentUtilPct: u.utilPct,
              existingEmptySubnetId: (pLen === 24 && u.isExisting24) ? u.parentSubnetId : "",
              ownerEntity: u.ownerEntity,
              vrf: u.vrf,
              dcId: u.dcId,
              dcLabel: u.dcLabel,
              regionCode: u.regionCode,
              vlanId: u.vlanId,
              gatewayRouter: u.gatewayRouter,
              strategy: strategy === "spacious" ? "Clean Pool (Spacious)" : (u.usedCount > 0 ? "Best-Fit (minimalkan fragmentasi)" : "Blok /24 baru tersedia")
            });
          }
        }
      }
    });
  });

  var matrix = IPAM_SLASH_SPECS.map(function(sp) {
    return {
      prefixLen: sp.prefixLen,
      label: sp.label,
      tierLabel: sp.tierLabel,
      blockSize: sp.blockSize,
      usableHosts: sp.usableHosts,
      availableBlocks: availCounts[sp.prefixLen] || 0,
      availableIps: (availCounts[sp.prefixLen] || 0) * sp.usableHosts,
      sampleCidr: sampleBySlash[sp.prefixLen] || ""
    };
  });

  return {
    matrix: matrix,
    selectedPrefixLen: selectedPrefixLen,
    quantity: quantity,
    strategy: strategy,
    scannedSlash24Pools: units.length,
    candidates: candidates
  };
}

function apiGetIpamFreeAvailability(sessionToken, criteria) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  criteria = criteria || {};
  var hideCore = !auth.permissions["ipam:manage"] && !auth.permissions["sensitive:view_mgmt_ip"];
  var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var dcMap = {};
  readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var res = computeIpamFreeAvailability_(allSubnets, allAddrs, criteria, dcMap, hideCore);
  var availForSelected = (res.matrix.find(function(m) { return m.prefixLen === res.selectedPrefixLen; }) || {}).availableBlocks || 0;
  return {
    success: true,
    matrix: res.matrix,
    selectedPrefixLen: res.selectedPrefixLen,
    quantity: res.quantity,
    strategy: res.strategy,
    scannedSlash24Pools: res.scannedSlash24Pools,
    availableForSelected: availForSelected,
    candidates: res.candidates,
    message: res.candidates.length
      ? ("Tersedia " + availForSelected + " prefix /" + res.selectedPrefixLen + " (menampilkan " + res.candidates.length + " kandidat terbaik).")
      : ("Tidak tersedia prefix /" + res.selectedPrefixLen + " pada filter Entitas/Region/VRF tersebut.")
  };
}

function apiProvisionFreeIpBlocks(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};
  var prefixLen = parseInt(payload.prefixLen, 10) || 29;
  if (prefixLen < 24 || prefixLen > 32) {
    throw new Error("Prefix length provisioning harus berada dalam rentang /24 hingga /32.");
  }
  var quantity = Math.max(1, Math.min(10, parseInt(payload.quantity, 10) || 1));
  var requestedCidrs = Array.isArray(payload.cidrs) && payload.cidrs.length
    ? payload.cidrs.map(clean_).filter(Boolean).slice(0, 10)
    : null;
  var statusFinal = clean_(payload.status) === "Reserved" ? "Reserved" : "Active";
  var autoGateway = payload.autoGateway !== false;
  var createGatewayHost = isTrue_(payload.createGatewayHost);
  var snippetVendor = clean_(payload.snippetVendor).toLowerCase() || "mikrotik";
  var ticketNo = clean_(payload.ticketNo);

  return withLock_(function() {
    var allSubnetsRaw = readObjects_(DB.IPAM_SUBNETS);
    var activeSubnets = allSubnetsRaw.filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var allAddrsRaw = readObjects_(DB.IPAM_ADDRESSES);
    var activeAddrs = allAddrsRaw.filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var dcMap = {};
    readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

    var avail = computeIpamFreeAvailability_(activeSubnets, activeAddrs, {
      ownerEntity: payload.ownerEntity || payload.entity || "ALL",
      regionCode: payload.regionCode || "",
      dcId: payload.dcId || "",
      vrf: payload.vrf || "",
      prefixLen: prefixLen,
      quantity: quantity,
      candidateLimit: 256,
      strategy: payload.strategy || "best-fit"
    }, dcMap, false);

    var picked = [];
    if (requestedCidrs && requestedCidrs.length) {
      var candByCidr = {};
      avail.candidates.forEach(function(c) {
        candByCidr[c.cidr] = c;
        if (c.ipAddress) candByCidr[c.ipAddress] = c;
      });
      requestedCidrs.forEach(function(rc) {
        var found = candByCidr[rc];
        if (!found) {
          throw makeConflictError_("Konflik alokasi: " + rc + " sudah terutilisasi atau tidak sesuai filter pool.");
        }
        picked.push(found);
      });
    } else {
      picked = avail.candidates.slice(0, quantity);
      if (picked.length < quantity) {
        throw makeConflictError_("Kapasitas tidak mencukupi: hanya tersedia " + picked.length + " dari " + quantity + " blok /" + prefixLen + " yang diminta.");
      }
    }

    var customerId = clean_(payload.customerId);
    var rawClientName = clean_(payload.rawClientName);
    var matchStatus = "Free";
    var matchScore = 0;
    var matchNote = "";
    var cust = null;
    if (customerId) {
      cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan CIS tidak ditemukan: " + customerId);
      if (!rawClientName) rawClientName = clean_(cust.CUSTOMER_NAME);
      matchStatus = "Manual";
      matchScore = 100;
      matchNote = "Disediakan untuk " + clean_(cust.CUSTOMER_NAME);
    } else if (rawClientName) {
      var cisIdx = buildIpamCisCustomerIndex_();
      var mRes = matchIpamClientToCis_(rawClientName, null, cisIdx, clean_(payload.role) || "Dedicated Client", statusFinal);
      customerId = mRes.customerId;
      matchStatus = mRes.matchStatus;
      matchScore = mRes.matchScore;
      matchNote = mRes.matchNote;
      if (customerId) cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    } else {
      matchStatus = statusFinal === "Reserved" ? "Infrastructure" : "Infrastructure";
    }

    var maxSub = 0;
    allSubnetsRaw.forEach(function(r) {
      var m = clean_(r.SUBNET_ID).match(/^SUB-(\d+)$/i);
      if (m) maxSub = Math.max(maxSub, parseInt(m[1], 10));
    });
    var genSubId_ = function() { maxSub++; var s = String(maxSub); while (s.length < 4) s = "0" + s; return "SUB-" + s; };

    var maxAddr = 0;
    allAddrsRaw.forEach(function(r) {
      var m = clean_(r.IP_RECORD_ID).match(/^IPA-(\d+)$/i);
      if (m) maxAddr = Math.max(maxAddr, parseInt(m[1], 10));
    });
    var genAddrId_ = function() { maxAddr++; var s = String(maxAddr); while (s.length < 5) s = "0" + s; return "IPA-" + s; };

    var now = new Date();
    var newSubnets = [];
    var newAddrs = [];
    var provisioned = [];
    var tenantOverride = normalizeIpamEntityCode_(payload.tenantEntity);
    var defaultRole = clean_(payload.role) || (prefixLen === 32 ? "Loopback Device" : (prefixLen === 31 ? "PTP Customer" : "Dedicated Client"));

    picked.forEach(function(cand) {
      var ownerEnt = cand.ownerEntity || "CIFO";
      var tenantEnt = (tenantOverride && tenantOverride !== "ALL") ? tenantOverride : ownerEnt;
      var vlanFinal = clean_(payload.vlanId) || clean_(cand.vlanId);
      var routerFinal = clean_(payload.gatewayRouter) || clean_(cand.gatewayRouter);
      var ifaceFinal = clean_(payload.gatewayInterface);
      var dcFinal = clean_(payload.dcId) || clean_(cand.dcId);
      var regFinal = clean_(payload.regionCode).toUpperCase() || clean_(cand.regionCode);

      if (prefixLen === 32) {
        var parsed32 = parseIpOrCidr_(cand.ipAddress);
        var dup32 = activeAddrs.find(function(a) {
          return clean_(a.VRF) === clean_(cand.vrf) && clean_(a.IP_ADDRESS) === parsed32.ip;
        });
        if (dup32) throw makeConflictError_("Konflik: IP " + parsed32.ip + " sudah terpakai.");
        var aId = genAddrId_();
        var aRec = {
          IP_RECORD_ID: aId,
          SUBNET_ID: clean_(cand.parentSubnetId),
          IP_ADDRESS: parsed32.ip,
          IP_INT: String(parsed32.ipInt),
          IP_VERSION: 4,
          PREFIX_LEN: 32,
          VRF: clean_(cand.vrf),
          STATUS: statusFinal,
          ASSIGNMENT_TYPE: customerId || rawClientName ? "Customer" : (defaultRole === "Loopback Device" ? "Router / Loopback" : "Infrastructure"),
          HOSTNAME: clean_(payload.hostname),
          CUSTOMER_ID: customerId,
          SITE_RECORD_ID: "",
          INTERCONNECTION_ID: "",
          SWITCH_ID: "",
          DC_ID: dcFinal,
          VLAN_ID: vlanFinal,
          RAW_CLIENT_NAME: rawClientName,
          MATCH_STATUS: matchStatus,
          MATCH_SCORE: matchScore,
          MATCH_NOTE: matchNote || "Disediakan melalui IP Provisioner (/32)",
          MAC_ADDRESS: "",
          LIVE_STATUS: "Unknown",
          LAST_SEEN_AT: "",
          SOURCE_LABEL: "Provisioner",
          DESCRIPTION: clean_(payload.description) || (statusFinal === "Reserved" ? "Reservasi /32" : "Alokasi /32"),
          NOTES: clean_(payload.notes),
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false,
          OWNER_ENTITY: ownerEnt,
          TENANT_ENTITY: tenantEnt,
          REGION_CODE: regFinal,
          GATEWAY_ROUTER: routerFinal,
          GATEWAY_INTERFACE: ifaceFinal,
          TICKET_NO: ticketNo,
          QUARANTINE_UNTIL: "",
          TAGS: clean_(payload.tags)
        };
        newAddrs.push(aRec);
        activeAddrs.push(aRec);
        provisioned.push({
          recordType: "ADDRESS",
          recordId: aId,
          cidr: parsed32.ip + "/32",
          ipAddress: parsed32.ip,
          gateway: "",
          firstUsable: parsed32.ip,
          lastUsable: parsed32.ip,
          usableHosts: 1,
          ownerEntity: ownerEnt,
          tenantEntity: tenantEnt,
          status: statusFinal
        });
      } else if (prefixLen === 24 && cand.existingEmptySubnetId) {
        // Assign existing completely empty /24 pool directly
        var exSub = findById_(DB.IPAM_SUBNETS, "SUBNET_ID", cand.existingEmptySubnetId);
        if (!exSub || isTrue_(exSub.IS_DELETED)) throw makeConflictError_("Pool /24 tidak ditemukan.");
        var gw24 = autoGateway ? cand.firstUsable : "";
        updateRowById_(DB.IPAM_SUBNETS, "SUBNET_ID", cand.existingEmptySubnetId, {
          SUBNET_NAME: rawClientName ? (rawClientName + " (" + cand.cidr + ")") : clean_(exSub.SUBNET_NAME),
          ROLE: defaultRole,
          STATUS: statusFinal,
          DC_ID: dcFinal,
          VLAN_ID: vlanFinal,
          GATEWAY: gw24,
          CUSTOMER_ID: customerId,
          RAW_CLIENT_NAME: rawClientName,
          MATCH_STATUS: matchStatus,
          MATCH_SCORE: matchScore,
          MATCH_NOTE: matchNote || "Dialokasikan melalui IP Provisioner (/24)",
          TENANT_ENTITY: tenantEnt,
          REGION_CODE: regFinal,
          GATEWAY_ROUTER: routerFinal,
          GATEWAY_INTERFACE: ifaceFinal,
          TICKET_NO: ticketNo,
          NOTES: clean_(payload.notes) || clean_(exSub.NOTES),
          UPDATED_AT: now,
          UPDATED_BY: auth.actor
        });
        provisioned.push({
          recordType: "SUBNET",
          recordId: cand.existingEmptySubnetId,
          cidr: cand.cidr,
          gateway: gw24,
          firstUsable: cand.firstUsable,
          lastUsable: cand.lastUsable,
          usableHosts: cand.usableHosts,
          ownerEntity: ownerEnt,
          tenantEntity: tenantEnt,
          status: statusFinal
        });
      } else {
        var parsedSub = parseIpOrCidr_(cand.cidr);
        var conflictSub = activeSubnets.find(function(other) {
          if (clean_(other.VRF) !== clean_(cand.vrf) || Number(other.IP_VERSION) !== 4) return false;
          if (clean_(other.CIDR) === parsedSub.cidr) return true;
          if (!subnetOverlapsRange_(4, parsedSub.networkInt, parsedSub.broadcastInt, 4, other.NETWORK_INT, other.BROADCAST_INT)) return false;
          var otherContains = subnetContainsRange_(4, other.NETWORK_INT, other.BROADCAST_INT, 4, parsedSub.networkInt, parsedSub.broadcastInt);
          if (otherContains && Number(other.PREFIX_LEN) < parsedSub.prefixLen && !clean_(other.CUSTOMER_ID)) return false;
          return true;
        });
        if (conflictSub) throw makeConflictError_("Konflik overlap: " + parsedSub.cidr + " bertabrakan dengan " + conflictSub.CIDR + ".");

        var sId = genSubId_();
        var gwVal = (autoGateway && prefixLen <= 30) ? parsedSub.firstUsable : "";
        var sRec = {
          SUBNET_ID: sId,
          PARENT_SUBNET_ID: clean_(cand.parentSubnetId),
          CIDR: parsedSub.cidr,
          IP_VERSION: 4,
          NETWORK_INT: parsedSub.networkInt,
          BROADCAST_INT: parsedSub.broadcastInt,
          PREFIX_LEN: prefixLen,
          SUBNET_NAME: rawClientName ? (rawClientName + " (" + parsedSub.cidr + ")") : ((statusFinal === "Reserved" ? "Reserved " : "Alokasi ") + parsedSub.cidr),
          VRF: clean_(cand.vrf),
          ROLE: defaultRole,
          STATUS: statusFinal,
          DC_ID: dcFinal,
          VLAN_ID: vlanFinal,
          GATEWAY: gwVal,
          CUSTOMER_ID: customerId,
          RAW_CLIENT_NAME: rawClientName,
          MATCH_STATUS: matchStatus,
          MATCH_SCORE: matchScore,
          MATCH_NOTE: matchNote || "Disediakan melalui IP Provisioner (/" + prefixLen + ")",
          SOURCE_LABEL: "Provisioner",
          NOTES: clean_(payload.notes),
          CREATED_AT: now,
          CREATED_BY: auth.actor,
          UPDATED_AT: now,
          UPDATED_BY: auth.actor,
          IS_DELETED: false,
          OWNER_ENTITY: ownerEnt,
          TENANT_ENTITY: tenantEnt,
          REGION_CODE: regFinal,
          GATEWAY_ROUTER: routerFinal,
          GATEWAY_INTERFACE: ifaceFinal,
          TICKET_NO: ticketNo,
          QUARANTINE_UNTIL: "",
          TAGS: clean_(payload.tags)
        };
        newSubnets.push(sRec);
        activeSubnets.push(sRec);

        if (createGatewayHost && gwVal) {
          var gwParsed = parseIpOrCidr_(gwVal);
          var gwDup = activeAddrs.find(function(a) { return clean_(a.VRF) === clean_(cand.vrf) && clean_(a.IP_ADDRESS) === gwParsed.ip; });
          if (!gwDup) {
            var gwAddrRec = {
              IP_RECORD_ID: genAddrId_(),
              SUBNET_ID: sId,
              IP_ADDRESS: gwParsed.ip,
              IP_INT: String(gwParsed.ipInt),
              IP_VERSION: 4,
              PREFIX_LEN: prefixLen,
              VRF: clean_(cand.vrf),
              STATUS: "Gateway",
              ASSIGNMENT_TYPE: "Gateway",
              HOSTNAME: routerFinal || "GATEWAY",
              CUSTOMER_ID: "",
              SITE_RECORD_ID: "",
              INTERCONNECTION_ID: "",
              SWITCH_ID: "",
              DC_ID: dcFinal,
              VLAN_ID: vlanFinal,
              RAW_CLIENT_NAME: "",
              MATCH_STATUS: "Infrastructure",
              MATCH_SCORE: 0,
              MATCH_NOTE: "Gateway otomatis untuk " + parsedSub.cidr,
              MAC_ADDRESS: "",
              LIVE_STATUS: "Unknown",
              LAST_SEEN_AT: "",
              SOURCE_LABEL: "Provisioner",
              DESCRIPTION: "Gateway " + parsedSub.cidr,
              NOTES: "",
              CREATED_AT: now,
              CREATED_BY: auth.actor,
              UPDATED_AT: now,
              UPDATED_BY: auth.actor,
              IS_DELETED: false,
              OWNER_ENTITY: ownerEnt,
              TENANT_ENTITY: tenantEnt,
              REGION_CODE: regFinal,
              GATEWAY_ROUTER: routerFinal,
              GATEWAY_INTERFACE: ifaceFinal,
              TICKET_NO: ticketNo,
              QUARANTINE_UNTIL: "",
              TAGS: ""
            };
            newAddrs.push(gwAddrRec);
            activeAddrs.push(gwAddrRec);
          }
        }

        provisioned.push({
          recordType: "SUBNET",
          recordId: sId,
          cidr: parsedSub.cidr,
          gateway: gwVal,
          firstUsable: parsedSub.firstUsable,
          lastUsable: parsedSub.lastUsable,
          usableHosts: parsedSub.usableHosts,
          ownerEntity: ownerEnt,
          tenantEntity: tenantEnt,
          status: statusFinal
        });
      }
    });

    if (newSubnets.length > 0) appendObjectsBatch_(DB.IPAM_SUBNETS, newSubnets);
    if (newAddrs.length > 0) appendObjectsBatch_(DB.IPAM_ADDRESSES, newAddrs);

    logAction_(auth.actor, "PROVISION", "IPAM_PROVISION", provisioned[0] ? provisioned[0].recordId : "BATCH",
      "Provision " + provisioned.length + "x /" + prefixLen + " (" + statusFinal + "): " +
      provisioned.map(function(p) { return p.cidr; }).join(", ") +
      (rawClientName ? " -> " + rawClientName : "") +
      (ticketNo ? " [Tiket: " + ticketNo + "]" : ""));

    // Build ready-to-copy CLI snippet for the first provisioned record
    var cliSnippet = "";
    if (provisioned.length) {
      try {
        var snipRes = apiGenerateIpamConfigSnippet(sessionToken, {
          recordType: provisioned[0].recordType,
          recordId: provisioned[0].recordId,
          vendor: snippetVendor,
          interfaceName: clean_(payload.gatewayInterface),
          vlanId: clean_(payload.vlanId)
        });
        cliSnippet = snipRes.snippet || "";
      } catch (_se) {}
    }

    return {
      success: true,
      prefixLen: prefixLen,
      count: provisioned.length,
      status: statusFinal,
      provisioned: provisioned,
      vendor: snippetVendor,
      cliSnippet: cliSnippet,
      message: "Alokasi prefix berhasil: " + provisioned.length + "x /" + prefixLen + " (" +
        provisioned.map(function(p) { return p.cidr; }).join(", ") + ") dengan status " + statusFinal + "."
    };
  });
}

/**************** ROUTER GATEWAY (MIKROTIK SNMP) & PRE-ALLOCATION PING VERIFIER ****************/

var IPAM_ROUTERS_SETTING_KEY = "IPAM_GATEWAY_ROUTERS_JSON";

function readIpamRoutersRaw_() {
  var map = getSettingsMap_();
  var raw = map[IPAM_ROUTERS_SETTING_KEY] || "[]";
  var parsed = parseJsonSafe_(raw, []);
  return Array.isArray(parsed) ? parsed : [];
}

function saveIpamRoutersRaw_(list, actor) {
  var cleanList = Array.isArray(list) ? list : [];
  upsertSetting_(IPAM_ROUTERS_SETTING_KEY, JSON.stringify(cleanList), actor || "SYSTEM");
  if (typeof invalidateSheetCache_ === "function") invalidateSheetCache_(DB.SETTINGS);
}

function computeIpamRouterSnmpHealth_(rt) {
  if (!rt) return { state: "pending", active: false, label: "Belum Aktif" };
  var hasIp = clean_(rt.managementIp) !== "";
  var hasComm = clean_(rt.snmpCommunity) !== "";
  var enabled = rt.snmpEnabled === undefined ? (hasIp && hasComm) : isTrue_(rt.snmpEnabled);
  if (!enabled || !hasIp || !hasComm) {
    return { state: "unconfigured", active: false, label: "SNMP Nonaktif" };
  }
  var st = clean_(rt.snmpStatus).toLowerCase() || "pending";
  if (st === "connected") return { state: "connected", active: true, label: "SNMP Connected" };
  if (st === "auth_error") return { state: "auth_error", active: true, label: "Auth / Community Error" };
  if (st === "disconnected") return { state: "disconnected", active: true, label: "SNMP Disconnected" };
  if (st === "error") return { state: "error", active: true, label: "SNMP Error" };
  return { state: "pending", active: true, label: "Menunggu Sync" };
}

function sanitizeIpamRouterForAuth_(auth, rt) {
  var canViewMgmt = !!(auth && (auth.permissions["ipam:manage"] || auth.permissions["sensitive:view_mgmt_ip"]));
  var health = computeIpamRouterSnmpHealth_(rt);
  var copy = {
    routerId: clean_(rt.routerId),
    name: clean_(rt.name),
    vendor: clean_(rt.vendor) || "MikroTik",
    model: clean_(rt.model),
    role: clean_(rt.role) || "Core / Gateway",
    dcId: clean_(rt.dcId),
    regionCode: clean_(rt.regionCode),
    vrf: clean_(rt.vrf) || "Global Public",
    snmpEnabled: rt.snmpEnabled === undefined ? true : isTrue_(rt.snmpEnabled),
    snmpVersion: clean_(rt.snmpVersion) || "v2c",
    hasCommunity: clean_(rt.snmpCommunity) !== "",
    managementIp: canViewMgmt ? clean_(rt.managementIp) : (clean_(rt.managementIp) ? "Restricted" : ""),
    notes: clean_(rt.notes),
    snmpStatus: health.state,
    snmpLabel: health.label,
    lastSyncedAt: clean_(rt.lastSyncedAt),
    lastError: clean_(rt.lastError),
    telemetry: rt.telemetry && typeof rt.telemetry === "object" ? rt.telemetry : null,
    createdAt: clean_(rt.createdAt),
    updatedAt: clean_(rt.updatedAt)
  };
  return copy;
}

function apiGetIpamRouters(sessionToken) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  var raw = readIpamRoutersRaw_();
  var activeSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var subnetCidrSet = {};
  activeSubnets.forEach(function(s) {
    if (clean_(s.CIDR)) subnetCidrSet[clean_(s.CIDR)] = clean_(s.SUBNET_ID);
  });
  var dcMap = {};
  readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var connected = 0;
  var disconnected = 0;
  var pending = 0;
  var totalIfIps = 0;
  var totalArp = 0;
  var totalRoutes = 0;

  var routers = raw.map(function(rt) {
    var out = sanitizeIpamRouterForAuth_(auth, rt);
    var dc = out.dcId ? dcMap[out.dcId] : null;
    out.dcLabel = dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "";
    if (out.snmpStatus === "connected") connected++;
    else if (out.snmpStatus === "disconnected" || out.snmpStatus === "auth_error" || out.snmpStatus === "error") disconnected++;
    else pending++;

    var tel = out.telemetry || {};
    totalIfIps += Number(tel.interfaceIpCount || 0);
    totalArp += Number(tel.arpCount || 0);
    totalRoutes += Number(tel.routeCount || 0);

    // Annotate connected subnets whether they already exist in CIS IPAM
    if (Array.isArray(tel.connectedSubnets)) {
      tel.connectedSubnets = tel.connectedSubnets.map(function(cs) {
        var cStr = clean_(cs.cidr);
        return Object.assign({}, cs, {
          inIpam: !!subnetCidrSet[cStr],
          subnetId: subnetCidrSet[cStr] || ""
        });
      });
    }
    return out;
  });

  return {
    success: true,
    summary: {
      total: routers.length,
      connected: connected,
      disconnected: disconnected,
      pending: pending,
      totalInterfaceIps: totalIfIps,
      totalArpEntries: totalArp,
      totalRoutes: totalRoutes
    },
    routers: routers
  };
}

function apiSaveIpamRouter(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  payload = payload || {};

  return withLock_(function() {
    var list = readIpamRoutersRaw_();
    var routerId = clean_(payload.routerId);
    var name = clean_(payload.name || payload.hostname);
    var mgmtIpRaw = clean_(payload.managementIp);
    var mgmtHostOnly = mgmtIpRaw.split(":")[0];
    if (!name) throw new Error("Nama / Identity Router Gateway wajib diisi.");
    if (!mgmtIpRaw || !isValidIpv4WithOptionalPort_(mgmtIpRaw)) {
      throw new Error("IP SNMP Management Router tidak valid (gunakan IPv4 atau IPv4:port).");
    }

    var dup = list.find(function(r) {
      return clean_(r.routerId) !== routerId &&
        (clean_(r.name).toLowerCase() === name.toLowerCase() || clean_(r.managementIp).split(":")[0] === mgmtHostOnly);
    });
    if (dup) throw new Error("Router Gateway dengan nama atau IP yang sama sudah terdaftar (" + dup.name + ").");

    var existingIdx = routerId ? list.findIndex(function(r) { return clean_(r.routerId) === routerId; }) : -1;
    var existing = existingIdx >= 0 ? list[existingIdx] : null;
    var comm = clean_(payload.snmpCommunity) || (existing ? clean_(existing.snmpCommunity) : "");
    var snmpEnabled = payload.snmpEnabled === undefined ? true : isTrue_(payload.snmpEnabled);
    if (snmpEnabled && !comm) {
      throw new Error("SNMP Community read-only wajib diisi agar CIS dapat menarik ARP & Route table MikroTik.");
    }

    var verRaw = clean_(payload.snmpVersion).toLowerCase();
    var snmpVersion = ["v1", "v2c", "auto"].indexOf(verRaw) !== -1 ? verRaw : "v2c";
    var nowIso = new Date().toISOString();

    if (!routerId || !existing) {
      var maxSeq = 0;
      list.forEach(function(r) {
        var m = clean_(r.routerId).match(/^RTG-(\d+)$/i);
        if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
      });
      var nextNum = String(maxSeq + 1);
      while (nextNum.length < 4) nextNum = "0" + nextNum;
      routerId = "RTG-" + nextNum;
    }

    var rec = {
      routerId: routerId,
      name: name,
      vendor: clean_(payload.vendor) || (existing && clean_(existing.vendor)) || "MikroTik",
      model: clean_(payload.model) || (existing && clean_(existing.model)) || "",
      managementIp: mgmtIpRaw,
      snmpEnabled: snmpEnabled,
      snmpVersion: snmpVersion,
      snmpCommunity: comm,
      role: clean_(payload.role) || (existing && clean_(existing.role)) || "Core / Gateway",
      dcId: clean_(payload.dcId),
      regionCode: clean_(payload.regionCode).toUpperCase(),
      vrf: clean_(payload.vrf) || "Global Public",
      notes: clean_(payload.notes),
      snmpStatus: snmpEnabled ? (existing ? clean_(existing.snmpStatus) || "pending" : "pending") : "unconfigured",
      lastSyncedAt: existing ? clean_(existing.lastSyncedAt) : "",
      lastError: existing ? clean_(existing.lastError) : "",
      telemetry: existing && existing.telemetry ? existing.telemetry : null,
      createdAt: existing ? clean_(existing.createdAt) : nowIso,
      updatedAt: nowIso
    };

    if (existingIdx >= 0) list[existingIdx] = rec;
    else list.push(rec);
    saveIpamRoutersRaw_(list, auth.actor);

    logAction_(auth.actor, existing ? "UPDATE" : "CREATE", "IPAM_ROUTER", routerId,
      (existing ? "Perbarui" : "Tambah") + " Router Gateway " + name + " (" + rec.vendor + " · SNMP " + snmpVersion + ")");

    return {
      success: true,
      routerId: routerId,
      router: sanitizeIpamRouterForAuth_(auth, rec),
      message: "Router Gateway " + name + " berhasil disimpan."
    };
  });
}

function isValidIpv4WithOptionalPort_(raw) {
  var parts = clean_(raw).split(":");
  if (parts.length > 2) return false;
  if (parts.length === 2 && !/^\d{1,5}$/.test(parts[1])) return false;
  return parseIpOrCidr_(parts[0]) !== null;
}

function apiDeleteIpamRouter(sessionToken, routerId) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  var targetId = clean_(routerId);
  if (!targetId) throw new Error("routerId wajib diisi.");

  return withLock_(function() {
    var list = readIpamRoutersRaw_();
    var idx = list.findIndex(function(r) { return clean_(r.routerId) === targetId; });
    if (idx < 0) throw new Error("Router Gateway tidak ditemukan.");
    var removed = list.splice(idx, 1)[0];
    saveIpamRoutersRaw_(list, auth.actor);
    logAction_(auth.actor, "DELETE", "IPAM_ROUTER", targetId, "Hapus Router Gateway " + clean_(removed.name));
    return { success: true, message: "Router Gateway " + clean_(removed.name) + " berhasil dihapus." };
  });
}

function apiIngestRouterGatewaySnapshot_(payload, providedSecret) {
  ensureIpamTablesReady_();
  payload = payload || {};
  var expectedSecret = "";
  try {
    expectedSecret = clean_(PropertiesService.getScriptProperties().getProperty("SNMP_TRAP_WEBHOOK_SECRET"));
  } catch (_e) {}
  if (expectedSecret && clean_(providedSecret) !== expectedSecret) {
    throw new Error("Akses ditolak: secret webhook tidak valid.");
  }

  return withLock_(function() {
    var list = readIpamRoutersRaw_();
    var routerId = clean_(payload.routerId);
    var srcIp = clean_(payload.sourceIp).split(":")[0];
    var idx = routerId
      ? list.findIndex(function(r) { return clean_(r.routerId) === routerId; })
      : list.findIndex(function(r) { return clean_(r.managementIp).split(":")[0] === srcIp; });
    if (idx < 0) throw new Error("Router Gateway tidak ditemukan untuk ingestion snapshot.");

    var rt = list[idx];
    var now = new Date();
    var nowIso = now.toISOString();
    var statusIn = clean_(payload.snmpStatus).toLowerCase() || (clean_(payload.error) ? "disconnected" : "connected");

    rt.snmpStatus = statusIn;
    rt.lastSyncedAt = nowIso;
    rt.updatedAt = nowIso;
    if (statusIn === "connected") {
      rt.lastError = "";
      if (clean_(payload.model)) rt.model = clean_(payload.model);
      if (clean_(payload.vendor)) rt.vendor = clean_(payload.vendor);
      rt.telemetry = {
        sysName: clean_(payload.sysName) || rt.name,
        sysDescr: clean_(payload.sysDescr),
        softwareId: clean_(payload.softwareId),
        uptimeSeconds: Number(payload.uptimeSeconds || 0),
        interfaceIpCount: Number(payload.interfaceIpCount || 0),
        arpCount: Number(payload.arpCount || 0),
        routeCount: Number(payload.routeCount || 0),
        connectedSubnets: Array.isArray(payload.connectedSubnets) ? payload.connectedSubnets.slice(0, 80) : [],
        sampleRoutes: Array.isArray(payload.sampleRoutes) ? payload.sampleRoutes.slice(0, 100) : []
      };
    } else {
      rt.lastError = clean_(payload.error || payload.reason) || "SNMP tidak merespons.";
    }
    list[idx] = rt;
    saveIpamRoutersRaw_(list, "ROUTER_SNMP");

    // Enrich matching active IPAM addresses in the router's VRF with ARP & live Online status
    var arpList = Array.isArray(payload.arpEntries) ? payload.arpEntries : [];
    var updatedAddrs = 0;
    if (statusIn === "connected" && arpList.length > 0) {
      var vrf = clean_(rt.vrf) || "Global Public";
      var addrMap = {};
      readObjects_(DB.IPAM_ADDRESSES).forEach(function(a) {
        if (!isTrue_(a.IS_DELETED) && clean_(a.VRF) === vrf) {
          addrMap[clean_(a.IP_ADDRESS)] = a;
        }
      });
      arpList.forEach(function(ar) {
        var ip = clean_(ar.ip);
        var rec = addrMap[ip];
        if (!rec) return;
        var mac = clean_(ar.mac).toUpperCase();
        var patch = {
          LIVE_STATUS: "Online",
          LAST_SEEN_AT: nowIso,
          UPDATED_AT: now,
          UPDATED_BY: "ROUTER_SNMP"
        };
        if (mac) patch.MAC_ADDRESS = mac;
        if (!clean_(rec.GATEWAY_ROUTER)) patch.GATEWAY_ROUTER = rt.name;
        updateRowById_(DB.IPAM_ADDRESSES, "IP_RECORD_ID", rec.IP_RECORD_ID, patch);
        updatedAddrs++;
      });
    }

    return {
      success: true,
      routerId: rt.routerId,
      snmpStatus: rt.snmpStatus,
      updatedAddresses: updatedAddrs,
      message: rt.snmpStatus === "connected"
        ? ("Sync " + rt.name + " berhasil: " + Number((rt.telemetry && rt.telemetry.interfaceIpCount) || 0) + " Gateway IP, " + Number((rt.telemetry && rt.telemetry.arpCount) || 0) + " ARP, " + Number((rt.telemetry && rt.telemetry.routeCount) || 0) + " Route.")
        : ("Sync " + rt.name + " gagal: " + rt.lastError)
    };
  });
}

function apiSyncIpamRouterSnmp(sessionToken, routerId) {
  var auth = requireAuth_(sessionToken, "ipam:manage");
  ensureIpamTablesReady_();
  var rid = clean_(routerId);
  if (typeof __wizehubSyncIpamRouterSnmp === "function") {
    return __wizehubSyncIpamRouterSnmp(rid, auth.actor);
  }
  return {
    success: false,
    unsupportedRuntime: true,
    message: "Sinkronisasi SNMP Router Gateway langsung hanya tersedia pada server on-premise Node.js (branch nodejs-sql)."
  };
}

function apiVerifyIpamCandidatesLive(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "ipam:view");
  ensureIpamTablesReady_();
  payload = payload || {};
  var cidrs = [];
  if (clean_(payload.ipAddress)) cidrs.push(clean_(payload.ipAddress).indexOf("/") !== -1 ? clean_(payload.ipAddress) : (clean_(payload.ipAddress) + "/32"));
  if (Array.isArray(payload.cidrs)) {
    payload.cidrs.forEach(function(c) {
      var s = clean_(c);
      if (s && cidrs.indexOf(s) === -1) cidrs.push(s);
    });
  }
  cidrs = cidrs.slice(0, 12);
  if (!cidrs.length) throw new Error("Minimal satu IP atau prefix CIDR harus disertakan untuk verifikasi live.");

  if (typeof __wizehubVerifyIpamCandidates === "function") {
    return __wizehubVerifyIpamCandidates({
      cidrs: cidrs,
      vrf: clean_(payload.vrf) || "Global Public",
      dcId: clean_(payload.dcId),
      routerIds: Array.isArray(payload.routerIds) ? payload.routerIds : []
    }, auth.actor);
  }

  // Fallback pengecekan murni terhadap database CIS saat tidak berada di runtime Node.js on-premise
  var vrfTarget = clean_(payload.vrf || "Global Public").toLowerCase();
  var allSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  var allAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
  var results = cidrs.map(function(cidrStr) {
    var parsed = parseIpOrCidr_(cidrStr);
    if (!parsed || parsed.version !== 4) {
      return { cidr: cidrStr, valid: false, verdict: "INVALID", dbConflicts: ["Format CIDR IPv4 tidak valid."], pingAlive: [], arpHits: [], routeHits: [] };
    }
    var nStart = parsed.networkInt;
    var nEnd = parsed.broadcastInt;
    var dbConf = [];
    allSubnets.forEach(function(s) {
      if (Number(s.IP_VERSION) !== 4) return;
      if (vrfTarget && (clean_(s.VRF) || "Global Public").toLowerCase() !== vrfTarget) return;
      var sA = Number(s.NETWORK_INT);
      var sB = Number(s.BROADCAST_INT);
      var sPref = Number(s.PREFIX_LEN);
      var sRole = clean_(s.ROLE);
      var isParentPool = (sA <= nStart && sB >= nEnd && sPref < parsed.prefixLen) &&
        !clean_(s.CUSTOMER_ID) &&
        (/^(aggregate|pop\s*pool|dynamic\s*pool|container)$/i.test(sRole) || sPref <= 24);
      if (sA <= nEnd && sB >= nStart && !isParentPool) {
        if (!IPAM_FREE_KEYWORDS_RE_.test(clean_(s.STATUS)) && clean_(s.STATUS) !== "Deprecated") {
          dbConf.push(clean_(s.CIDR) + " (" + clean_(s.STATUS) + ")");
        }
      }
    });
    allAddrs.forEach(function(a) {
      if (Number(a.IP_VERSION) !== 4) return;
      if (vrfTarget && (clean_(a.VRF) || "Global Public").toLowerCase() !== vrfTarget) return;
      var aInt = Number(a.IP_INT);
      if (aInt >= nStart && aInt <= nEnd && !IPAM_FREE_KEYWORDS_RE_.test(clean_(a.STATUS)) && clean_(a.STATUS) !== "Deprecated") {
        dbConf.push(clean_(a.IP_ADDRESS) + " (" + clean_(a.STATUS) + ")");
      }
    });
    return {
      cidr: parsed.cidr,
      valid: true,
      liveSupported: false,
      verifiedClean: dbConf.length === 0,
      verdict: dbConf.length > 0 ? "DB_CONFLICT" : "DB_ONLY_FREE",
      dbConflicts: dbConf.slice(0, 10),
      pingAlive: [],
      arpHits: [],
      routeHits: []
    };
  });
  return {
    success: true,
    liveSupported: false,
    routersChecked: 0,
    pingEnabled: false,
    results: results,
    message: "Verifikasi Ping & Router SNMP live aktif pada server on-premise Node.js; hasil di atas diverifikasi terhadap DB CIS."
  };
}
