/******************************************************
 * OPERATIONSINSIGHTSSERVICE.JS
 * Tiga layanan operasional terpadu WizeHub CIS:
 *   1. Global Universal Search (Ctrl+K) lintas Pelanggan,
 *      Site, Switch/DC/Rack, Port + MAC Aktif, VLAN & IPAM
 *   2. Auto Network Topology Map (LLDP/CDP, Bonding/LAG,
 *      IXP/Peering, Upstream/Transit, Content/CDN & Inter-DC)
 *   3. Capacity Planning & Early Warning (Port Switch,
 *      Utilisasi Uplink/Backbone & Exhaustion IPv4 IPAM)
 ******************************************************/

/**
 * Parse nominal link speed (Mbps) dari deskripsi tipe atau nama port switch.
 *
 * @param {string} portType Tipe transceiver/port (mis. "10G SFP+", "100G QSFP28")
 * @param {string} portName Nama interface (mis. "10GE1/0/1", "Hu1/0/1")
 * @returns {number} Kecepatan nominal dalam Mbps (0 bila tidak diketahui)
 */
function parseNominalPortSpeedMbps_(portType, portName) {
  var combined = [clean_(portType), clean_(portName)].join(" ");
  if (!combined) return 0;
  var gm = combined.match(/\b(400|200|100|50|40|25|10|2\.5|1)\s*G(?:bps|E|b|ig)?\b/i);
  if (gm) return Math.round(parseFloat(gm[1]) * 1000);
  if (/\b(?:400GE|FourHundredGig)/i.test(combined)) return 400000;
  if (/\b(?:200GE|TwoHundredGig)/i.test(combined)) return 200000;
  if (/\b(?:100GE|HundredGig|QSFP28|Hu\d|cgei-|et-\d)/i.test(combined)) return 100000;
  if (/\b(?:40GE|FortyGig|QSFP\+?|Fo\d|xlgei-)/i.test(combined)) return 40000;
  if (/\b(?:25GE|Twenty-?FiveGig|SFP28|TF\d|xxvgei-)/i.test(combined)) return 25000;
  if (/\b(?:10GE|Ten-?Gig|XGigabit|XGE|SFP\+|sfp-sfpplus|Te\d|xe-\d|xgei-)/i.test(combined)) return 10000;
  if (/\b(?:Multi-?Gig|mge|2\.5G)/i.test(combined)) return 2500;
  if (/\b(?:Gigabit|GigE|Gi\d|GE\d|1000M|1G|Copper|RJ45|SFP\b|ether\d|ge-\d|gei-)/i.test(combined)) return 1000;
  if (/\b(?:FastEthernet|100M|Fa\d)/i.test(combined)) return 100;
  return 0;
}

function normalizeMacLookupToken_(raw) {
  var hex = String(raw || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  return hex;
}

function formatBpsBackend_(bps) {
  var n = Number(bps || 0);
  if (!isFinite(n) || n <= 0) return "0 bps";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + " Gbps";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + " Mbps";
  if (n >= 1e3) return Math.round(n / 1e3) + " Kbps";
  return Math.round(n) + " bps";
}

function stripInfraTagText_(text) {
  return clean_(text)
    .replace(/^\[(?:IXP\s*\/\s*Peering|Upstream\s*\/\s*IP\s*Transit|Content\s*\/\s*CDN|Uplink\s*\/\s*Downlink\s*\/\s*Backbone|Management\s*\/\s*OOB)\]\s*/i, "")
    .replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "")
    .replace(/^\[LLDP\]\s*/i, "")
    .trim();
}

function isPortDownOpStatus_(opStatus) {
  var low = clean_(opStatus).toLowerCase();
  return ["down", "inactive", "faulty", "not present", "notpresent", "lowerlayerdown", "dormant", "shutdown", "disabled"].indexOf(low) !== -1;
}

function vlanSpecContainsId_(spec, targetNum) {
  if (!targetNum || !spec) return false;
  var tokens = String(spec).split(/[,\s;/]+/).filter(Boolean);
  for (var i = 0; i < tokens.length; i++) {
    var tk = tokens[i].trim();
    if (/^\d+$/.test(tk)) {
      if (parseInt(tk, 10) === targetNum) return true;
      continue;
    }
    var m = tk.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      var a = parseInt(m[1], 10);
      var b = parseInt(m[2], 10);
      if (targetNum >= Math.min(a, b) && targetNum <= Math.max(a, b)) return true;
    }
  }
  return false;
}

function extractPortSlotSignature_(rawPort) {
  var s = clean_(rawPort);
  if (!s) return { numbers: [], lastNum: null, tailPair: "", isBonding: false, normalized: "" };
  var numsMatch = s.match(/\d+/g);
  var numbers = numsMatch ? numsMatch.map(function(x) { return parseInt(x, 10); }) : [];
  // Abaikan prefix angka speed interface spt "10GE1/0/6" -> [1,0,6], "100GE1/0/1" -> [1,0,1], "40GE1/0/2" -> [1,0,2]
  var afterSpeed = s.replace(/^(?:400|200|100|50|40|25|10|2\.5|1)G(?:E|bps|b)?/i, "");
  var portNumsMatch = afterSpeed.match(/\d+/g);
  var portNums = portNumsMatch ? portNumsMatch.map(function(x) { return parseInt(x, 10); }) : numbers;
  var lastNum = portNums.length ? portNums[portNums.length - 1] : null;
  var tailPair = portNums.length >= 2 ? (portNums[portNums.length - 2] + "/" + portNums[portNums.length - 1]) : (lastNum !== null ? String(lastNum) : "");
  var isBonding = typeof isBondingPortName_ === "function" ? isBondingPortName_(s) : /^(?:po|ag|eth-?trunk|ae|bagg|trk|lag|bond)/i.test(s);
  var norm = s.toLowerCase().replace(/\s+/g, "").replace(/tengigabitethernet|ten-?gig/g, "10ge").replace(/gigabitethernet|gige/g, "ge").replace(/aggregateport/g, "ag").replace(/port-?channel/g, "po").replace(/ethernet/g, "eth");
  return { numbers: portNums, lastNum: lastNum, tailPair: tailPair, isBonding: isBonding, normalized: norm };
}

function computeTextSimilarityPct_(queryText, candidateText) {
  var q = clean_(queryText).toLowerCase();
  var c = clean_(candidateText).toLowerCase();
  if (!q || !c || q.length < 2 || c.length < 2) return 0;
  if (c === q) return 100;
  if (c.indexOf(q) === 0) return 94;
  if (c.indexOf(q) !== -1) return 88;

  var qTokens = q.split(/[\s\-_./:,]+/).filter(function(t) { return t.length >= 2; });
  var cTokens = c.split(/[\s\-_./:,]+/).filter(function(t) { return t.length >= 2; });
  var tokenScore = 0;
  if (qTokens.length > 0 && cTokens.length > 0) {
    var matchedToks = 0;
    qTokens.forEach(function(qt) {
      if (cTokens.some(function(ct) { return ct === qt || ct.indexOf(qt) === 0 || (qt.length >= 3 && ct.indexOf(qt) !== -1); })) {
        matchedToks++;
      }
    });
    tokenScore = Math.round((matchedToks / qTokens.length) * 84);
  }

  // Dice character-bigram similarity (tahan typo & kata terpotong)
  var buildBigrams = function(str) {
    var s = str.replace(/[^a-z0-9]/g, "");
    var out = {};
    var cnt = 0;
    for (var i = 0; i < s.length - 1; i++) {
      var bg = s.slice(i, i + 2);
      out[bg] = (out[bg] || 0) + 1;
      cnt++;
    }
    return { map: out, count: cnt };
  };
  var bgQ = buildBigrams(q);
  var bgC = buildBigrams(c);
  var diceScore = 0;
  if (bgQ.count > 0 && bgC.count > 0) {
    var inter = 0;
    Object.keys(bgQ.map).forEach(function(k) {
      if (bgC.map[k]) inter += Math.min(bgQ.map[k], bgC.map[k]);
    });
    diceScore = Math.round((2 * inter * 100) / (bgQ.count + bgC.count));
  }
  return Math.max(tokenScore, diceScore);
}

function parseSearchQueryIntent_(qRaw, explicitMode) {
  var raw = clean_(qRaw);
  var mode = clean_(explicitMode).toLowerCase() || "auto";
  if (["auto", "user", "vlan", "port"].indexOf(mode) === -1) mode = "auto";
  var eff = raw;

  if (/^(?:vlan|v)\s*[:=#]?\s*\d{1,4}$/i.test(raw)) {
    mode = mode === "auto" ? "vlan" : mode;
    eff = raw.replace(/^(?:vlan|v)\s*[:=#]?\s*/i, "");
  } else if (/^vlan\s*[:=#]?\s+.+/i.test(raw)) {
    mode = mode === "auto" ? "vlan" : mode;
    eff = raw.replace(/^vlan\s*[:=#]?\s*/i, "");
  } else if (/^(?:port|int|interface|eth|gi|te|xe|hu|fo|po|ag|ae)\s*[:=#]\s*.+/i.test(raw)) {
    mode = mode === "auto" ? "port" : mode;
    eff = raw.replace(/^(?:port|int|interface)\s*[:=#]?\s*/i, "");
  } else if (/^(?:user|client|pelanggan|cust|customer)\s*[:=#]\s*.+/i.test(raw)) {
    mode = mode === "auto" ? "user" : mode;
    eff = raw.replace(/^(?:user|client|pelanggan|cust|customer)\s*[:=#]?\s*/i, "");
  }

  var cleanLower = clean_(eff).toLowerCase();
  var vlanNum = null;
  if (/^\d{1,4}$/.test(cleanLower)) {
    var vn = parseInt(cleanLower, 10);
    if (vn >= 1 && vn <= 4094) vlanNum = vn;
  }
  var looksLikePort = /\b(?:100ge|40ge|25ge|10ge|ge|gi|te|xe|fe|fa|hu|fo|eth|ethernet|port|po|ag|eth-trunk|ae|bagg|trk|lag|bond)\b/i.test(cleanLower) || /\d+\/\d+(?:\/\d+)?/.test(cleanLower);
  if (mode === "auto" && looksLikePort && !vlanNum) mode = "port";

  var macQueryHex = (/[a-f0-9][:\-.][a-f0-9]/i.test(raw) || /^[0-9a-f]{4,}$/i.test(raw))
    ? normalizeMacLookupToken_(raw)
    : "";

  return {
    raw: raw,
    effectiveQuery: eff,
    cleanLower: cleanLower,
    mode: mode,
    vlanNum: vlanNum,
    looksLikePort: looksLikePort,
    portSig: extractPortSlotSignature_(eff),
    macQueryHex: macQueryHex
  };
}

/**
 * 1. PENCARIAN GLOBAL UNIVERSAL (Ctrl+K & Explorer Smart Search) LINTAS SELURUH MODUL CIS
 * Mendukung pencarian User/Client, VLAN (termasuk range Trunk/QinQ), Port & Bonding lintas vendor,
 * MAC Aktif SNMP, Switch/DC/Rack, dan IPAM + rekomendasi similarity otomatis sesuai RBAC.
 */
function apiGlobalSearch(sessionToken, query, options) {
  var auth = requireAuth_(sessionToken, "customer:view");
  options = options || {};
  var intent = parseSearchQueryIntent_(query, options.mode);
  var qRaw = intent.raw;
  var qLower = intent.cleanLower;
  var macQueryHex = intent.macQueryHex;
  var categoryFilter = clean_(options.category).toLowerCase() || "all";
  var limitPerGroup = Math.max(3, Math.min(25, parseInt(options.limit, 10) || 10));

  if (!qRaw || (qLower.length < 2 && intent.vlanNum === null)) {
    return {
      query: qRaw,
      intentMode: intent.mode,
      totalMatches: 0,
      counts: { customers: 0, ports: 0, switches: 0, connections: 0, ipam: 0 },
      items: [],
      similarity: []
    };
  }

  var canViewMgmtIp = !!auth.permissions["sensitive:view_mgmt_ip"];
  var canViewIpam = !!auth.permissions["ipam:view"];
  var canViewInterconn = !!auth.permissions["interconnection:view"];
  var canViewMaster = !!auth.permissions["master:view"];
  var hideCoreIpam = !auth.permissions["ipam:manage"] && !canViewMgmtIp;

  var allCustomers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var accessibleCustMap = {};
  var allCustNameMap = {};
  allCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    allCustNameMap[cid] = clean_(c.COMPANY_NAME || c.CUSTOMER_NAME);
    if (canUserAccessCustomer_(auth, c)) accessibleCustMap[cid] = c;
  });

  // Sites indexed by customerId for fast multi-site match enrichment
  var siteHitsByCust = {};
  var sites = readObjects_(DB.SITES).filter(function(s) { return !isTrue_(s.IS_DELETED); });
  sites.forEach(function(s) {
    var cid = clean_(s.CUSTOMER_ID);
    if (!accessibleCustMap[cid]) return;
    var hay = [s.SITE_NAME, s.INSTALL_ADDRESS, s.NO_FB, s.EXTERNAL_CUSTOMER_ID, s.TECH_CLIENT_NAME, s.SN_ONU, s.IP_ADDRESS, s.ADDITIONAL_IP, s.SITE_BY_OLT].join(" ").toLowerCase();
    if (hay.indexOf(qLower) !== -1) {
      if (!siteHitsByCust[cid]) siteHitsByCust[cid] = [];
      siteHitsByCust[cid].push(clean_(s.SITE_NAME) || clean_(s.NO_FB));
    }
  });

  // Master topology lookup maps & pre-indexed telemetry / connections
  var maps = buildMasterMaps_();
  var conns = readObjects_(DB.CONNECTIONS).filter(function(cn) { return !isTrue_(cn.IS_DELETED); });
  var vlansAll = readObjects_(DB.VLAN) || [];
  var connsByPort = {};
  var connsByCust = {};
  var vlansBySwitch = {};
  conns.forEach(function(cn) {
    var pid = clean_(cn.PORT_ID);
    var cid = clean_(cn.CUSTOMER_ID);
    if (pid) {
      if (!connsByPort[pid]) connsByPort[pid] = [];
      connsByPort[pid].push(cn);
    }
    if (cid && accessibleCustMap[cid]) {
      if (!connsByCust[cid]) connsByCust[cid] = [];
      connsByCust[cid].push(cn);
    }
  });
  vlansAll.forEach(function(v) {
    var swId = clean_(v.SWITCH_ID);
    if (!swId) return;
    if (!vlansBySwitch[swId]) vlansBySwitch[swId] = [];
    vlansBySwitch[swId].push(v);
  });

  var telemetryBySwitch = {};
  Object.keys(maps.switchMap).forEach(function(swId) {
    var tel = parseJsonSafe_(maps.switchMap[swId].SNMP_TELEMETRY_JSON, null);
    telemetryBySwitch[swId] = (tel && tel.ports && typeof tel.ports === "object") ? tel.ports : {};
  });

  var resultsByCat = {
    customers: [],
    ports: [],
    switches: [],
    connections: [],
    ipam: []
  };

  function scoreHit(primaryTexts, secondaryTexts) {
    for (var i = 0; i < primaryTexts.length; i++) {
      var p = clean_(primaryTexts[i]).toLowerCase();
      if (!p) continue;
      if (p === qLower) return 100;
      if (p.indexOf(qLower) === 0) return 85;
    }
    for (var j = 0; j < primaryTexts.length; j++) {
      if (clean_(primaryTexts[j]).toLowerCase().indexOf(qLower) !== -1) return 72;
    }
    for (var k = 0; k < secondaryTexts.length; k++) {
      if (clean_(secondaryTexts[k]).toLowerCase().indexOf(qLower) !== -1) return 55;
    }
    return 0;
  }

  // A. Pelanggan & Site beserta binding Switch/Port/VLAN aktifnya
  Object.keys(accessibleCustMap).forEach(function(cid) {
    var c = accessibleCustMap[cid];
    var ext = parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {});
    var compName = clean_(c.COMPANY_NAME || c.CUSTOMER_NAME);
    var custSites = siteHitsByCust[cid] || [];
    var custIp = clean_(c.IP_ADDRESS || ext.IP_ADDRESS);
    var custSn = clean_(c.SN_ONU || ext.SN_ONU);
    var primary = [cid, c.ID_PELANGGAN, ext.ID_PELANGGAN, ext.CID_ERP, ext.SID_ERP, ext.NO_FB, compName, c.CUSTOMER_NAME, custIp, ext.IP_ADDRESS_TAMBAHAN, custSn];
    var secondary = [c.PHONE, c.EMAIL, c.CITY, c.SITE_NAME, c.BANDWIDTH, c.SERVICE_TYPE, ext.VLAN_ID_TEKNIS, c.NOTES].concat(custSites);
    var score = scoreHit(primary, secondary);
    if (score === 0 && custSites.length > 0) score = 68;
    if (score === 0 && qLower.length >= 3) {
      var simName = computeTextSimilarityPct_(qLower, [compName, c.CUSTOMER_NAME, ext.ID_PELANGGAN].filter(Boolean).join(" "));
      if (simName >= 56) score = Math.round(simName * 0.72);
    }
    if (score === 0) return;

    var custConns = connsByCust[cid] || [];
    var bindings = custConns.slice(0, 6).map(function(cn) {
      var sw = maps.switchMap[clean_(cn.SWITCH_ID)];
      var pt = maps.portMap[clean_(cn.PORT_ID)];
      var rk = sw ? maps.rackMap[clean_(sw.RACK_ID)] : null;
      var dc = maps.dcMap[clean_(cn.DATA_CENTER_ID)] || (rk ? maps.dcMap[clean_(rk.DC_ID)] : null);
      var pTel = (sw && pt && telemetryBySwitch[clean_(sw.SWITCH_ID)] && telemetryBySwitch[clean_(sw.SWITCH_ID)][clean_(pt.PORT_ID)]) || null;
      var vSum = typeof formatVlanSummarySegment_ === "function" ? formatVlanSummarySegment_(cn) : clean_(cn.ALLOWED_VLANS || cn.VLAN_ID);
      return {
        interconnectionId: clean_(cn.INTERCONNECTION_ID),
        dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
        rackName: rk ? clean_(rk.RACK_NAME) : "",
        switchId: sw ? clean_(sw.SWITCH_ID) : "",
        switchHostname: sw ? clean_(sw.HOSTNAME) : "",
        portId: pt ? clean_(pt.PORT_ID) : "",
        portName: pt ? clean_(pt.PORT_NAME) : "",
        portType: pt ? clean_(pt.PORT_TYPE) : "",
        bondingGroup: pt ? clean_(pt.BONDING_GROUP) : "",
        operationalStatus: pt ? (clean_(pt.OPERATIONAL_STATUS) || "Up") : "",
        vlanMode: clean_(cn.VLAN_MODE),
        vlanSummary: vSum || clean_(cn.ALLOWED_VLANS || cn.VLAN_ID),
        connectionStatus: clean_(cn.CONNECTION_STATUS) || "Active",
        trafficInBps: pTel && pTel.inBps != null ? Number(pTel.inBps) : null,
        trafficOutBps: pTel && pTel.outBps != null ? Number(pTel.outBps) : null
      };
    });

    var subParts = [];
    if (clean_(c.ID_PELANGGAN || ext.ID_PELANGGAN)) subParts.push(clean_(c.ID_PELANGGAN || ext.ID_PELANGGAN));
    if (clean_(c.BRAND || c.SOURCE_SHEET)) subParts.push(clean_(c.BRAND || c.SOURCE_SHEET));
    if (clean_(c.CITY)) subParts.push(clean_(c.CITY));
    if (custIp) subParts.push("IP: " + custIp);
    if (custSn) subParts.push("SN: " + custSn);
    if (bindings.length > 0) {
      var b0 = bindings[0];
      subParts.push([b0.switchHostname, b0.portName, b0.vlanSummary].filter(Boolean).join(" · ") + (bindings.length > 1 ? (" (+" + (bindings.length - 1) + " port)") : ""));
    } else if (ext.VLAN_ID_TEKNIS || ext.PORT) {
      subParts.push([ext.SWITCH, ext.PORT, ext.VLAN_ID_TEKNIS ? ("VLAN " + ext.VLAN_ID_TEKNIS) : ""].filter(Boolean).join(" · "));
    }
    if (custSites.length > 0) subParts.push("Site: " + custSites.slice(0, 2).join(", "));

    resultsByCat.customers.push({
      category: "customers",
      type: "customer",
      score: score,
      id: cid,
      customerId: cid,
      title: compName || cid,
      subtitle: subParts.join(" · ") || clean_(c.CUSTOMER_TYPE),
      badge: clean_(c.CUSTOMER_STATUS) || "Active",
      badgeTone: clean_(c.CUSTOMER_STATUS) === "Active" ? "green" : "gray",
      details: {
        customerId: cid,
        externalId: clean_(c.ID_PELANGGAN || ext.ID_PELANGGAN),
        customerStatus: clean_(c.CUSTOMER_STATUS) || "Active",
        city: clean_(c.CITY),
        bandwidth: clean_(c.BANDWIDTH),
        ipAddress: custIp,
        snOnu: custSn,
        bindings: bindings
      }
    });
  });

  // B. Data Center, Rack & Switch
  if (canViewMaster || canViewInterconn) {
    Object.keys(maps.dcMap).forEach(function(dcId) {
      var dc = maps.dcMap[dcId];
      var score = scoreHit([dc.DC_CODE, dc.DC_NAME], [dc.LOCATION, dc.NOTES]);
      if (!score) return;
      resultsByCat.switches.push({
        category: "switches",
        type: "dc",
        score: score,
        id: dcId,
        dcId: dcId,
        title: (clean_(dc.DC_CODE) ? (clean_(dc.DC_CODE) + " — ") : "") + clean_(dc.DC_NAME),
        subtitle: "Data Center · " + (clean_(dc.LOCATION) || "-"),
        badge: clean_(dc.STATUS) || "Active",
        badgeTone: "blue"
      });
    });

    Object.keys(maps.switchMap).forEach(function(swId) {
      var sw = maps.switchMap[swId];
      var rk = maps.rackMap[clean_(sw.RACK_ID)];
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var safeSw = maskSwitchForAuth_(auth, sw);
      var primary = [sw.HOSTNAME, swId];
      if (canViewMgmtIp && clean_(sw.MANAGEMENT_IP)) primary.push(sw.MANAGEMENT_IP);
      var secondary = [sw.VENDOR, sw.MODEL, rk && rk.RACK_NAME, dc && dc.DC_CODE, dc && dc.DC_NAME, sw.LAST_TRAP_SUMMARY];
      var score = scoreHit(primary, secondary);
      if (!score) return;

      resultsByCat.switches.push({
        category: "switches",
        type: "switch",
        score: score,
        id: swId,
        switchId: swId,
        dcId: dc ? clean_(dc.DC_ID) : "",
        rackId: rk ? clean_(rk.RACK_ID) : "",
        title: clean_(sw.HOSTNAME) || swId,
        subtitle: [
          dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          rk ? clean_(rk.RACK_NAME) : "",
          clean_(sw.VENDOR) + " " + clean_(sw.MODEL),
          safeSw.MANAGEMENT_IP ? ("IP: " + safeSw.MANAGEMENT_IP) : ""
        ].filter(Boolean).join(" · "),
        badge: clean_(sw.STATUS) || "Active",
        badgeTone: clean_(sw.LAST_TRAP_TYPE) === "SNMP Error" ? "red" : "green"
      });
    });

    // VLAN Policy hits matching VLAN ID or VLAN Name
    vlansAll.forEach(function(v) {
      var sw = maps.switchMap[clean_(v.SWITCH_ID)];
      if (!sw) return;
      var rk = maps.rackMap[clean_(sw.RACK_ID)];
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var vIdStr = clean_(v.VLAN_ID);
      var vName = clean_(v.VLAN_NAME);
      var score = scoreHit([vIdStr, "vlan " + vIdStr, vName], [v.MODE_ALLOWED, sw.HOSTNAME, dc && dc.DC_CODE]);
      if (!score && intent.vlanNum && parseInt(vIdStr, 10) === intent.vlanNum) score = 100;
      if (!score) return;

      resultsByCat.switches.push({
        category: "switches",
        type: "vlan_policy",
        score: score,
        id: clean_(v.VLAN_POLICY_ID) || (sw.SWITCH_ID + ":" + vIdStr),
        vlanPolicyId: clean_(v.VLAN_POLICY_ID),
        vlanId: vIdStr,
        switchId: clean_(sw.SWITCH_ID),
        dcId: dc ? clean_(dc.DC_ID) : "",
        title: "VLAN " + vIdStr + (vName ? (" — " + vName) : ""),
        subtitle: [
          dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          clean_(sw.HOSTNAME),
          v.MODE_ALLOWED ? ("Mode: " + clean_(v.MODE_ALLOWED)) : ""
        ].filter(Boolean).join(" · "),
        badge: clean_(v.STATUS) || "Active",
        badgeTone: clean_(v.STATUS) === "Active" ? "blue" : "gray",
        details: {
          vlanId: vIdStr,
          vlanName: vName,
          modeAllowed: clean_(v.MODE_ALLOWED),
          switchHostname: clean_(sw.HOSTNAME),
          dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : ""
        }
      });
    });
  }

  // C. Switch Ports + SNMP Telemetry (LLDP + Active MAC Addresses + Client + Expanded VLAN Ranges)
  var matchedPortsForSim = [];
  if (canViewMaster || canViewInterconn) {
    Object.keys(maps.portMap).forEach(function(pid) {
      var p = maps.portMap[pid];
      var sw = maps.switchMap[clean_(p.SWITCH_ID)];
      var rk = sw ? maps.rackMap[clean_(sw.RACK_ID)] : null;
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var pTel = (sw && telemetryBySwitch[clean_(sw.SWITCH_ID)] && telemetryBySwitch[clean_(sw.SWITCH_ID)][pid]) || null;

      var portConns = connsByPort[pid] || [];
      var connCustNames = [];
      var connExtIds = [];
      var connVlans = [];
      var connModes = [];
      var accessibleClients = [];
      portConns.forEach(function(cn) {
        var cid = clean_(cn.CUSTOMER_ID);
        if (accessibleCustMap[cid]) {
          var cObj = accessibleCustMap[cid];
          var cNm = allCustNameMap[cid] || cid;
          connCustNames.push(cNm);
          if (clean_(cObj.ID_PELANGGAN)) connExtIds.push(clean_(cObj.ID_PELANGGAN));
          accessibleClients.push({
            customerId: cid,
            customerName: cNm,
            externalId: clean_(cObj.ID_PELANGGAN),
            customerStatus: clean_(cObj.CUSTOMER_STATUS) || "Active",
            connectionStatus: clean_(cn.CONNECTION_STATUS) || "Active",
            vlanMode: clean_(cn.VLAN_MODE),
            vlanSummary: (typeof formatVlanSummarySegment_ === "function" ? formatVlanSummarySegment_(cn) : "") || clean_(cn.ALLOWED_VLANS || cn.VLAN_ID)
          });
        }
        var v = clean_(cn.ALLOWED_VLANS || cn.VLAN_ID);
        if (v) connVlans.push(v);
        if (clean_(cn.VLAN_MODE)) connModes.push(clean_(cn.VLAN_MODE));
      });

      var lldp = pTel && pTel.lldpNeighbor ? clean_(pTel.lldpNeighbor) : "";
      var ifAlias = pTel && pTel.ifAlias ? clean_(pTel.ifAlias) : "";
      var pVlanLive = pTel && pTel.vlan ? String(pTel.vlan) : "";
      var pTaggedLive = pTel && Array.isArray(pTel.taggedVlans) ? pTel.taggedVlans.join(",") : clean_(pTel && pTel.taggedVlans);
      var macList = (pTel && Array.isArray(pTel.macList)) ? pTel.macList : [];
      var matchedMac = null;
      if (macQueryHex && macQueryHex.length >= 4) {
        for (var mi = 0; mi < macList.length; mi++) {
          var mStr = typeof macList[mi] === "string" ? macList[mi] : clean_(macList[mi] && macList[mi].mac);
          if (mStr && normalizeMacLookupToken_(mStr).indexOf(macQueryHex) !== -1) {
            matchedMac = mStr + (macList[mi] && macList[mi].vlan ? (" (VLAN " + macList[mi].vlan + ")") : "");
            break;
          }
        }
      }

      var cleanNotes = stripInfraTagText_(p.NOTES);
      var cleanTarget = stripInfraTagText_(p.UPLINK_TARGET);
      var pSig = extractPortSlotSignature_(p.PORT_NAME);

      var primaryList = [pid, p.PORT_NAME, p.BONDING_GROUP, cleanTarget, cleanNotes, ifAlias].concat(connCustNames).concat(connExtIds);
      var secondaryList = [lldp, sw && sw.HOSTNAME, dc && dc.DC_CODE, pVlanLive, pTaggedLive, p.PORT_TYPE, p.PORT_ROLE].concat(connVlans);
      var score = scoreHit(primaryList, secondaryList);
      var matchReasons = [];

      if (matchedMac) {
        score = Math.max(score, 96);
        matchReasons.push("MAC SNMP " + matchedMac);
      }

      if (intent.vlanNum) {
        var inConnRange = connVlans.some(function(spec) { return vlanSpecContainsId_(spec, intent.vlanNum); });
        var inLiveVlan = (pVlanLive && parseInt(pVlanLive, 10) === intent.vlanNum) || vlanSpecContainsId_(pTaggedLive, intent.vlanNum);
        var inNotesVlan = vlanSpecContainsId_((cleanNotes.match(/vlan[:\s]*([0-9,\-\s]+)/i) || [])[1] || "", intent.vlanNum);
        if (inConnRange || inLiveVlan || inNotesVlan) {
          score = Math.max(score, inConnRange ? 92 : 84);
          matchReasons.push("Carry VLAN " + intent.vlanNum);
        }
      }

      if (intent.portSig && intent.portSig.normalized && pSig.normalized) {
        if (pSig.normalized === intent.portSig.normalized) {
          score = Math.max(score, 98);
          matchReasons.push("Exact Port");
        } else if (intent.portSig.tailPair && pSig.tailPair && pSig.tailPair === intent.portSig.tailPair && intent.portSig.numbers.length >= 2) {
          score = Math.max(score, 78);
          matchReasons.push("Port Index " + pSig.tailPair);
        }
      }

      if (!score && qLower.length >= 3) {
        var bestCustSim = 0;
        connCustNames.concat([cleanNotes, cleanTarget, ifAlias]).forEach(function(txt) {
          var sPct = computeTextSimilarityPct_(qLower, txt);
          if (sPct > bestCustSim) bestCustSim = sPct;
        });
        if (bestCustSim >= 60) {
          score = Math.round(bestCustSim * 0.7);
          matchReasons.push("Mirip " + bestCustSim + "%");
        }
      }

      if (!score) return;

      var opStatus = clean_(p.OPERATIONAL_STATUS) || "Up";
      var isDown = isPortDownOpStatus_(opStatus);
      var desc = connCustNames.length ? connCustNames.slice(0, 2).join(", ") : (cleanNotes || cleanTarget || ifAlias);
      var allVlanDisplay = connVlans.length ? connVlans.join(", ") : (pTaggedLive || pVlanLive || "");
      var sub = [
        dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
        desc,
        clean_(p.BONDING_GROUP) ? ("LAG: " + clean_(p.BONDING_GROUP)) : "",
        matchedMac ? ("MAC: " + matchedMac) : "",
        lldp ? ("LLDP: " + lldp) : "",
        allVlanDisplay ? ("VLAN " + allVlanDisplay) : ""
      ].filter(Boolean).join(" · ");

      var rowObj = {
        category: "ports",
        type: "port",
        score: score,
        id: pid,
        portId: pid,
        switchId: sw ? clean_(sw.SWITCH_ID) : "",
        dcId: dc ? clean_(dc.DC_ID) : "",
        title: (sw ? clean_(sw.HOSTNAME) : clean_(p.SWITCH_ID)) + " : " + clean_(p.PORT_NAME),
        subtitle: sub || (clean_(p.PORT_TYPE) + " · " + clean_(p.PORT_ROLE)),
        badge: isDown ? "Down" : (portConns.length > 0 || clean_(p.UPLINK_TARGET) ? "Up · Terisi" : "Up"),
        badgeTone: isDown ? "red" : "green",
        details: {
          dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          rackName: rk ? clean_(rk.RACK_NAME) : "",
          switchId: sw ? clean_(sw.SWITCH_ID) : "",
          switchHostname: sw ? clean_(sw.HOSTNAME) : "",
          switchModel: sw ? [sw.VENDOR, sw.MODEL].filter(Boolean).join(" ") : "",
          portId: pid,
          portName: clean_(p.PORT_NAME),
          portType: clean_(p.PORT_TYPE),
          portRole: clean_(p.PORT_ROLE),
          bondingGroup: clean_(p.BONDING_GROUP),
          operationalStatus: opStatus,
          isDown: isDown,
          vlanMode: connModes.length ? connModes[0] : (pTaggedLive ? "Trunk" : (pVlanLive ? "Access" : "")),
          vlanSummary: allVlanDisplay,
          clients: accessibleClients,
          description: cleanNotes || cleanTarget || ifAlias,
          lldpNeighbor: lldp,
          trafficInBps: pTel && pTel.inBps != null ? Number(pTel.inBps) : null,
          trafficOutBps: pTel && pTel.outBps != null ? Number(pTel.outBps) : null,
          rxDbm: pTel && pTel.rxDbm != null ? Number(pTel.rxDbm) : null,
          matchReason: matchReasons.join(" · ")
        }
      };
      resultsByCat.ports.push(rowObj);
      matchedPortsForSim.push({ port: p, sw: sw, dc: dc, pTel: pTel, clients: accessibleClients, vlans: allVlanDisplay, isDown: isDown });
    });
  }

  // D. Interconnections & VLAN Policies
  if (canViewInterconn) {
    conns.forEach(function(cn) {
      var cid = clean_(cn.CUSTOMER_ID);
      if (!accessibleCustMap[cid]) return;
      var sw = maps.switchMap[clean_(cn.SWITCH_ID)];
      var pt = maps.portMap[clean_(cn.PORT_ID)];
      var dc = maps.dcMap[clean_(cn.DATA_CENTER_ID)];
      var custObj = accessibleCustMap[cid];
      var custName = allCustNameMap[cid] || cid;
      var pTel = (sw && pt && telemetryBySwitch[clean_(sw.SWITCH_ID)] && telemetryBySwitch[clean_(sw.SWITCH_ID)][clean_(pt.PORT_ID)]) || null;
      var primary = [cn.INTERCONNECTION_ID, cn.VLAN_ID, cn.ALLOWED_VLANS, custName, custObj && custObj.ID_PELANGGAN];
      var secondary = [cn.KETERANGAN_DATA_CENTER, cn.INTERCONNECTION_NOTES, sw && sw.HOSTNAME, pt && pt.PORT_NAME, dc && dc.DC_CODE];
      var score = scoreHit(primary, secondary);
      if (intent.vlanNum && (vlanSpecContainsId_(cn.ALLOWED_VLANS, intent.vlanNum) || vlanSpecContainsId_(cn.VLAN_ID, intent.vlanNum))) {
        score = Math.max(score, 95);
      }
      if (!score) return;

      var vSummary = (typeof formatVlanSummarySegment_ === "function" ? formatVlanSummarySegment_(cn) : "") || ("VLAN " + clean_(cn.ALLOWED_VLANS || cn.VLAN_ID || "-"));
      resultsByCat.connections.push({
        category: "connections",
        type: "connection",
        score: score,
        id: clean_(cn.INTERCONNECTION_ID),
        customerId: cid,
        switchId: clean_(cn.SWITCH_ID),
        portId: clean_(cn.PORT_ID),
        title: custName + " · " + vSummary,
        subtitle: [
          dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          sw ? clean_(sw.HOSTNAME) : "",
          pt ? clean_(pt.PORT_NAME) : "",
          pt && pt.OPERATIONAL_STATUS ? pt.OPERATIONAL_STATUS : "",
          clean_(cn.VLAN_MODE)
        ].filter(Boolean).join(" · "),
        badge: clean_(cn.CONNECTION_STATUS) || "Active",
        badgeTone: clean_(cn.CONNECTION_STATUS) === "Active" ? "green" : "gray",
        details: {
          customerId: cid,
          customerName: custName,
          externalId: clean_(custObj && custObj.ID_PELANGGAN),
          customerStatus: clean_(custObj && custObj.CUSTOMER_STATUS) || "Active",
          dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          switchId: clean_(cn.SWITCH_ID),
          switchHostname: sw ? clean_(sw.HOSTNAME) : "",
          portId: clean_(cn.PORT_ID),
          portName: pt ? clean_(pt.PORT_NAME) : "",
          portType: pt ? clean_(pt.PORT_TYPE) : "",
          bondingGroup: pt ? clean_(pt.BONDING_GROUP) : "",
          operationalStatus: pt ? (clean_(pt.OPERATIONAL_STATUS) || "Up") : "",
          vlanMode: clean_(cn.VLAN_MODE),
          vlanSummary: clean_(cn.ALLOWED_VLANS || cn.VLAN_ID),
          trafficInBps: pTel && pTel.inBps != null ? Number(pTel.inBps) : null,
          trafficOutBps: pTel && pTel.outBps != null ? Number(pTel.outBps) : null
        }
      });
    });
  }

  // E. IPAM Subnets & IP Addresses
  if (canViewIpam && typeof parseIpOrCidr_ === "function") {
    var subnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    subnets.forEach(function(s) {
      if (hideCoreIpam && typeof isIpamCoreRestricted_ === "function" && isIpamCoreRestricted_(s, true)) return;
      var cid = clean_(s.CUSTOMER_ID);
      if (cid && !accessibleCustMap[cid]) return;
      var custNm = cid ? (allCustNameMap[cid] || cid) : clean_(s.RAW_CLIENT_NAME);
      var score = scoreHit([s.CIDR, s.SUBNET_ID, s.VLAN_ID, custNm], [s.SUBNET_NAME, s.GATEWAY, s.GATEWAY_ROUTER, s.TICKET_NO, s.NOTES, s.OWNER_ENTITY]);
      if (intent.vlanNum && vlanSpecContainsId_(s.VLAN_ID, intent.vlanNum)) score = Math.max(score, 80);
      if (!score) return;

      resultsByCat.ipam.push({
        category: "ipam",
        type: "ipam_subnet",
        score: score,
        id: clean_(s.SUBNET_ID),
        subnetId: clean_(s.SUBNET_ID),
        customerId: cid,
        queryHint: clean_(s.CIDR),
        title: clean_(s.CIDR) + (clean_(s.SUBNET_NAME) ? (" — " + clean_(s.SUBNET_NAME)) : ""),
        subtitle: [clean_(s.OWNER_ENTITY), clean_(s.VRF), custNm, clean_(s.VLAN_ID) ? ("VLAN " + clean_(s.VLAN_ID)) : ""].filter(Boolean).join(" · "),
        badge: clean_(s.STATUS) || "Active",
        badgeTone: clean_(s.STATUS) === "Free" ? "blue" : "purple"
      });
    });

    var addrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    addrs.forEach(function(a) {
      if (hideCoreIpam && typeof isIpamCoreRestricted_ === "function" && isIpamCoreRestricted_(a, false)) return;
      var cid = clean_(a.CUSTOMER_ID);
      if (cid && !accessibleCustMap[cid]) return;
      var custNm = cid ? (allCustNameMap[cid] || cid) : clean_(a.RAW_CLIENT_NAME);
      var score = scoreHit([a.IP_ADDRESS, a.IP_RECORD_ID, custNm, a.MAC_ADDRESS], [a.HOSTNAME, a.VLAN_ID, a.TICKET_NO, a.GATEWAY_ROUTER, a.NOTES]);
      if (macQueryHex && macQueryHex.length >= 4 && clean_(a.MAC_ADDRESS) && normalizeMacLookupToken_(a.MAC_ADDRESS).indexOf(macQueryHex) !== -1) {
        score = Math.max(score, 95);
      }
      if (intent.vlanNum && vlanSpecContainsId_(a.VLAN_ID, intent.vlanNum)) score = Math.max(score, 75);
      if (!score) return;

      resultsByCat.ipam.push({
        category: "ipam",
        type: "ipam_address",
        score: score,
        id: clean_(a.IP_RECORD_ID),
        subnetId: clean_(a.SUBNET_ID),
        ipRecordId: clean_(a.IP_RECORD_ID),
        customerId: cid,
        queryHint: clean_(a.IP_ADDRESS),
        title: clean_(a.IP_ADDRESS) + (custNm ? (" — " + custNm) : ""),
        subtitle: [
          clean_(a.OWNER_ENTITY),
          clean_(a.VRF),
          clean_(a.MAC_ADDRESS) ? ("MAC " + clean_(a.MAC_ADDRESS)) : "",
          clean_(a.VLAN_ID) ? ("VLAN " + clean_(a.VLAN_ID)) : ""
        ].filter(Boolean).join(" · "),
        badge: clean_(a.LIVE_STATUS) === "Online" ? "Online" : (clean_(a.STATUS) || "Active"),
        badgeTone: clean_(a.LIVE_STATUS) === "Online" ? "green" : "gray"
      });
    });
  }

  var similarity = buildSearchSimilarityRecommendations_({
    intent: intent,
    maps: maps,
    vlansAll: vlansAll,
    vlansBySwitch: vlansBySwitch,
    connsByPort: connsByPort,
    accessibleCustMap: accessibleCustMap,
    allCustNameMap: allCustNameMap,
    telemetryBySwitch: telemetryBySwitch,
    matchedPorts: matchedPortsForSim,
    exactPortIds: resultsByCat.ports.map(function(x) { return x.portId; }),
    exactCustIds: resultsByCat.customers.map(function(x) { return x.customerId; }),
    canViewMaster: canViewMaster,
    canViewInterconn: canViewInterconn
  });

  var counts = {
    customers: resultsByCat.customers.length,
    ports: resultsByCat.ports.length,
    switches: resultsByCat.switches.length,
    connections: resultsByCat.connections.length,
    ipam: resultsByCat.ipam.length
  };
  var totalMatches = counts.customers + counts.ports + counts.switches + counts.connections + counts.ipam;

  var sortAndSlice = function(arr, lim) {
    return arr.sort(function(a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.title || "").localeCompare(String(b.title || ""));
    }).slice(0, lim);
  };

  var items = [];
  if (categoryFilter === "all") {
    ["customers", "ports", "switches", "ipam", "connections"].forEach(function(cat) {
      items = items.concat(sortAndSlice(resultsByCat[cat], limitPerGroup));
    });
    items.sort(function(a, b) { return b.score - a.score; });
    items = items.slice(0, 50);
  } else if (resultsByCat[categoryFilter]) {
    items = sortAndSlice(resultsByCat[categoryFilter], 40);
  }

  return {
    query: qRaw,
    intentMode: intent.mode,
    category: categoryFilter,
    totalMatches: totalMatches,
    counts: counts,
    items: items,
    similarity: similarity
  };
}

function buildSearchSimilarityRecommendations_(ctx) {
  if (!ctx || (!ctx.canViewMaster && !ctx.canViewInterconn)) return [];
  var intent = ctx.intent;
  var maps = ctx.maps;
  var recs = [];
  var seenKeys = {};
  var kindCounts = {};
  var exactPortSet = {};
  (ctx.exactPortIds || []).forEach(function(id) { exactPortSet[id] = true; });
  var exactCustSet = {};
  (ctx.exactCustIds || []).forEach(function(id) { exactCustSet[id] = true; });

  function pushRec(rec) {
    if (!rec || !rec.key || seenKeys[rec.key]) return;
    seenKeys[rec.key] = true;
    recs.push(rec);
  }

  var qLower = intent.cleanLower;

  // 1. VLAN Similarity (VLAN Berdekatan / Seri Mirip & VLAN ID Kosong Terdekat)
  if (intent.vlanNum && (intent.mode === "vlan" || intent.mode === "auto")) {
    var targetV = intent.vlanNum;
    var targetSwIds = {};
    ctx.matchedPorts.forEach(function(mp) { if (mp.sw) targetSwIds[clean_(mp.sw.SWITCH_ID)] = true; });

    (ctx.vlansAll || []).forEach(function(v) {
      var vNum = parseInt(clean_(v.VLAN_ID), 10);
      if (!vNum || vNum === targetV) return;
      var sw = maps.switchMap[clean_(v.SWITCH_ID)];
      if (!sw) return;
      var rk = maps.rackMap[clean_(sw.RACK_ID)];
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var diff = Math.abs(vNum - targetV);
      var sameStrPattern = String(vNum).indexOf(String(targetV)) !== -1 || (String(targetV).length >= 2 && String(vNum).slice(-String(targetV).length) === String(targetV));
      if (diff > 15 && !sameStrPattern) return;

      var simPct = diff <= 2 ? 93 : (diff <= 5 ? 86 : (sameStrPattern ? 80 : 72));
      var reason = sameStrPattern && diff > 15 ? ("Seri VLAN " + targetV) : ("VLAN Berdekatan (±" + diff + ")");
      pushRec({
        key: "vlan:" + clean_(sw.SWITCH_ID) + ":" + vNum,
        kind: "vlan_neighbor",
        similarityPct: simPct,
        reason: reason,
        title: "VLAN " + vNum + (clean_(v.VLAN_NAME) ? (" — " + clean_(v.VLAN_NAME)) : ""),
        subtitle: [dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "", clean_(sw.HOSTNAME), clean_(v.MODE_ALLOWED)].filter(Boolean).join(" · "),
        badge: clean_(v.STATUS) || "Active",
        badgeTone: "blue",
        switchId: clean_(sw.SWITCH_ID),
        dcId: dc ? clean_(dc.DC_ID) : "",
        vlanId: String(vNum)
      });
    });

    // Rekomendasi VLAN Kosong Terdekat pada Switch yang terlibat
    var focusSwIds = Object.keys(targetSwIds);
    if (!focusSwIds.length) {
      focusSwIds = Object.keys(maps.switchMap).slice(0, 2);
    }
    focusSwIds.slice(0, 2).forEach(function(swId) {
      var sw = maps.switchMap[swId];
      if (!sw) return;
      var rk = maps.rackMap[clean_(sw.RACK_ID)];
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var usedSet = {};
      (ctx.vlansBySwitch[swId] || []).forEach(function(vx) {
        var vn = parseInt(clean_(vx.VLAN_ID), 10);
        if (vn) usedSet[vn] = true;
      });
      var candidates = [];
      for (var d = 1; d <= 20 && candidates.length < 3; d++) {
        if (targetV + d <= 4094 && !usedSet[targetV + d]) candidates.push(targetV + d);
        if (candidates.length < 3 && targetV - d >= 2 && !usedSet[targetV - d]) candidates.push(targetV - d);
      }
      if (candidates.length > 0) {
        candidates.sort(function(a, b) { return a - b; });
        pushRec({
          key: "vlan-free:" + swId + ":" + candidates[0],
          kind: "vlan_free_candidate",
          similarityPct: 90,
          reason: "VLAN Kosong Terdekat",
          title: "Rekomendasi VLAN Bebas: " + candidates.join(", ") + " (" + clean_(sw.HOSTNAME) + ")",
          subtitle: (dc ? clean_(dc.DC_CODE || dc.DC_NAME) + " · " : "") + "Belum terdaftar di VLAN Policy " + clean_(sw.HOSTNAME),
          badge: "Siap Pakai",
          badgeTone: "green",
          switchId: swId,
          dcId: dc ? clean_(dc.DC_ID) : "",
          vlanId: String(candidates[0])
        });
      }
    });
  }

  // 2. Port Similarity (Ekuivalen Lintas Switch, Port Kosong Rate Sama, Member Bonding)
  if ((intent.portSig && intent.portSig.lastNum !== null && (intent.mode === "port" || intent.mode === "auto")) || ctx.matchedPorts.length > 0) {
    var refSig = intent.portSig && intent.portSig.lastNum !== null ? intent.portSig : null;
    var refPort = ctx.matchedPorts.length > 0 ? ctx.matchedPorts[0].port : null;
    var refTel = ctx.matchedPorts.length > 0 ? ctx.matchedPorts[0].pTel : null;
    var refLldpLow = refTel && refTel.lldpNeighbor ? clean_(refTel.lldpNeighbor).toLowerCase() : "";
    var refSpeed = refPort ? parseNominalPortSpeedMbps_(refPort.PORT_TYPE, refPort.PORT_NAME) : 0;
    var refSwId = refPort ? clean_(refPort.SWITCH_ID) : "";
    var refBond = refPort ? clean_(refPort.BONDING_GROUP) : "";

    Object.keys(maps.portMap).forEach(function(pid) {
      var p = maps.portMap[pid];
      if (exactPortSet[pid] || isBondingPortRow_(p)) return;
      var sw = maps.switchMap[clean_(p.SWITCH_ID)];
      if (!sw) return;
      var rk = maps.rackMap[clean_(sw.RACK_ID)];
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var opDown = isPortDownOpStatus_(p.OPERATIONAL_STATUS);
      var conns = ctx.connsByPort[pid] || [];
      var isEmpty = !opDown && conns.length === 0 && !clean_(p.UPLINK_TARGET);
      var pSpd = parseNominalPortSpeedMbps_(p.PORT_TYPE, p.PORT_NAME);
      var pSig = extractPortSlotSignature_(p.PORT_NAME);

      var clientNames = [];
      conns.forEach(function(cn) {
        var cid = clean_(cn.CUSTOMER_ID);
        if (ctx.accessibleCustMap[cid]) clientNames.push(ctx.allCustNameMap[cid] || cid);
      });

      if (refBond && clean_(p.BONDING_GROUP) === refBond && clean_(p.SWITCH_ID) === refSwId) {
        pushRec({
          key: "port-lag:" + pid,
          kind: "port_lag_member",
          similarityPct: 95,
          reason: "Member " + refBond,
          title: clean_(sw.HOSTNAME) + " : " + clean_(p.PORT_NAME),
          subtitle: [clean_(p.PORT_TYPE), clientNames.join(", ") || clean_(p.UPLINK_TARGET || p.NOTES)].filter(Boolean).join(" · "),
          badge: opDown ? "Down" : "Up",
          badgeTone: opDown ? "red" : "green",
          switchId: clean_(sw.SWITCH_ID),
          portId: pid,
          dcId: dc ? clean_(dc.DC_ID) : ""
        });
        return;
      }

      if (refSwId && clean_(p.SWITCH_ID) === refSwId && isEmpty && (!refSpeed || pSpd === refSpeed)) {
        pushRec({
          key: "port-spare:" + pid,
          kind: "port_spare_same_speed",
          similarityPct: 88,
          reason: "Port Kosong " + (clean_(p.PORT_TYPE) || "Serupa"),
          title: clean_(sw.HOSTNAME) + " : " + clean_(p.PORT_NAME) + " (Siap Pakai)",
          subtitle: [dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "", clean_(p.PORT_TYPE), "Status: Kosong · Role " + clean_(p.PORT_ROLE || "Client")].filter(Boolean).join(" · "),
          badge: "Kosong",
          badgeTone: "blue",
          switchId: clean_(sw.SWITCH_ID),
          portId: pid,
          dcId: dc ? clean_(dc.DC_ID) : ""
        });
        return;
      }

      if (refSig && pSig.lastNum !== null && pSig.lastNum === refSig.lastNum) {
        var sameTail = !!(refSig.tailPair && pSig.tailPair === refSig.tailPair);
        var sameSpd = !!(refSpeed && pSpd && pSpd === refSpeed);
        var differentSwitch = clean_(sw.SWITCH_ID) !== refSwId;
        var lldpPeer = !!(refLldpLow && clean_(sw.HOSTNAME) && refLldpLow.indexOf(clean_(sw.HOSTNAME).toLowerCase()) !== -1);
        var simPct = (sameTail ? 84 : 74) + (sameSpd ? 7 : 0) + (differentSwitch ? 2 : 0) + (lldpPeer ? 6 : 0);
        pushRec({
          key: "port-equiv:" + pid,
          kind: "port_equivalent",
          similarityPct: Math.min(94, simPct),
          reason: (sameTail ? ("Pola Port " + pSig.tailPair) : ("Port Index #" + pSig.lastNum)) + (sameSpd && p.PORT_TYPE ? (" · " + p.PORT_TYPE) : "") + (lldpPeer ? " · Peer LLDP" : ""),
          title: clean_(sw.HOSTNAME) + " : " + clean_(p.PORT_NAME),
          subtitle: [dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "", clean_(p.PORT_TYPE), clientNames.join(", ") || stripInfraTagText_(p.NOTES || p.UPLINK_TARGET) || "Kosong"].filter(Boolean).join(" · "),
          badge: opDown ? "Down" : (conns.length || clean_(p.UPLINK_TARGET) ? "Up · Terisi" : "Kosong"),
          badgeTone: opDown ? "red" : (conns.length || clean_(p.UPLINK_TARGET) ? "green" : "gray"),
          switchId: clean_(sw.SWITCH_ID),
          portId: pid,
          dcId: dc ? clean_(dc.DC_ID) : ""
        });
      }
    });
  }

  // 3. Fuzzy User / Description Similarity jika hasil eksak terbatas atau mode user
  if (qLower.length >= 3 && (intent.mode === "user" || intent.mode === "auto")) {
    Object.keys(ctx.accessibleCustMap).forEach(function(cid) {
      if (exactCustSet[cid]) return;
      var c = ctx.accessibleCustMap[cid];
      var cname = clean_(c.COMPANY_NAME || c.CUSTOMER_NAME);
      var simPct = computeTextSimilarityPct_(qLower, cname);
      if (simPct >= 48) {
        pushRec({
          key: "cust-sim:" + cid,
          kind: "customer_fuzzy",
          similarityPct: simPct,
          reason: "Kemiripan Nama (" + simPct + "%)",
          title: cname,
          subtitle: [clean_(c.ID_PELANGGAN), clean_(c.CITY), clean_(c.SERVICE_TYPE)].filter(Boolean).join(" · ") || cid,
          badge: clean_(c.CUSTOMER_STATUS) || "Active",
          badgeTone: clean_(c.CUSTOMER_STATUS) === "Active" ? "green" : "gray",
          customerId: cid
        });
      }
    });
  }

  recs.sort(function(a, b) {
    return (b.similarityPct || 0) - (a.similarityPct || 0);
  });
  var diverse = [];
  var swKindCounts = {};
  recs.forEach(function(r) {
    var k = r.kind || "other";
    var maxPerKind = k === "port_equivalent" ? 8 : 4;
    var swKey = k + ":" + clean_(r.switchId || r.dcId || "");
    kindCounts[k] = (kindCounts[k] || 0) + 1;
    swKindCounts[swKey] = (swKindCounts[swKey] || 0) + 1;
    if (kindCounts[k] <= maxPerKind && (k !== "port_equivalent" || swKindCounts[swKey] <= 1) && diverse.length < 16) {
      diverse.push(r);
    }
  });
  return diverse;
}

/**
 * Normalisasi nama neighbor LLDP/CDP atau target uplink untuk pencocokan antar-switch internal.
 */
function parseLldpNeighborTarget_(rawText) {
  var s = stripInfraTagText_(rawText);
  if (!s) return { sysName: "", portHint: "" };
  var mParen = s.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  var rawHost = mParen ? clean_(mParen[1]) : s;
  var portHint = mParen ? clean_(mParen[2]) : "";
  // Hapus suffix FQDN seperti .corp / .local / .id
  var shortHost = rawHost.split(/\s+/)[0].replace(/\.(?:corp|local|lan|internal|net|id)$/i, "");
  return { sysName: shortHost, rawHost: rawHost, portHint: portHint };
}

function resolveTopologyExternalGroup_(port, infraCls, lldpInfo) {
  var cat = (infraCls && infraCls.category) ? infraCls.category : "UPLINK_DOWNLINK_BACKBONE";
  var targetText = lldpInfo && lldpInfo.sysName ? lldpInfo.sysName : stripInfraTagText_(clean_(port.UPLINK_TARGET) || clean_(port.NOTES));
  var upper = targetText.toUpperCase();

  if (cat === "IXP_PEERING") {
    if (/APJII/.test(upper)) return { id: "EXT:IXP:APJII", label: "APJII IXP", kind: "IXP_PEERING", subtitle: "Indonesia Internet Exchange" };
    if (/OPEN[\s_-]?IXP|OIXP/.test(upper)) return { id: "EXT:IXP:OPENIXP", label: "OpenIXP", kind: "IXP_PEERING", subtitle: "Open Peering Exchange" };
    if (/\bIIX\b/.test(upper)) return { id: "EXT:IXP:IIX", label: "IIX Peering", kind: "IXP_PEERING", subtitle: "Domestic Peering Exchange" };
    if (/NCIX|EPIX|SGIX|DE[\s_-]?CIX|JKT[\s_-]?IX|BDG[\s_-]?IX/.test(upper)) {
      var mIxp = upper.match(/(NCIX|EPIX|SGIX|DE[\s_-]?CIX|JKT[\s_-]?IX|BDG[\s_-]?IX)/);
      var nmIxp = mIxp ? mIxp[1] : "IXP Peering";
      return { id: "EXT:IXP:" + nmIxp, label: nmIxp, kind: "IXP_PEERING", subtitle: "IXP / Peering" };
    }
    return { id: "EXT:IXP:" + (lldpInfo.sysName || "PEERING"), label: lldpInfo.sysName || "IXP / Peering", kind: "IXP_PEERING", subtitle: "IXP / Peering" };
  }
  if (cat === "UPSTREAM_TRANSIT") {
    var carrierM = upper.match(/\b(NTT|TELIA|ARELION|COGENT|HURRICANE|HE\.NET|PCCW|LUMEN|LEVEL3|GTT|TELIN|SINGTEL|TATA[\s_-]+COMM|ZAYO)\b/);
    var carrier = carrierM ? carrierM[1] : (lldpInfo.sysName || targetText.slice(0, 26) || "IP Transit");
    return { id: "EXT:TRANSIT:" + carrier.replace(/\s+/g, "_"), label: carrier, kind: "UPSTREAM_TRANSIT", subtitle: "Upstream / IP Transit" };
  }
  if (cat === "CONTENT_CDN") {
    var cdnM = upper.match(/\b(GGC|GOOGLE[\s_-]+CACHE|FNA|META|AKAMAI|CLOUDFLARE|NETFLIX|OCA|FASTLY|BYTEDANCE|TIKTOK|ALIBABA|TENCENT|VALVE|GARENA)\b/);
    var cdnName = cdnM ? cdnM[1] : "Content / CDN";
    return { id: "EXT:CDN:" + cdnName.replace(/\s+/g, "_"), label: cdnName, kind: "CONTENT_CDN", subtitle: "Content / Local Cache" };
  }
  if (cat === "MANAGEMENT_OOB") {
    return { id: "EXT:MGMT:OOB", label: "Management / OOB", kind: "MANAGEMENT_OOB", subtitle: "NMS & Console Network" };
  }
  var cleanExt = (lldpInfo && lldpInfo.sysName) ? lldpInfo.sysName : (targetText || "External Uplink");
  if (cleanExt.length > 26) cleanExt = cleanExt.slice(0, 26).trim();
  return {
    id: "EXT:BACKBONE:" + cleanExt.toUpperCase().replace(/[^A-Z0-9]+/g, "_"),
    label: cleanExt,
    kind: "UPLINK_DOWNLINK_BACKBONE",
    subtitle: "Router / External Uplink"
  };
}

/**
 * Klasifikasi Koridor Geografis Jaringan (Jakarta Core -> Bekasi & Pantura -> Bandung Raya -> Priangan Timur).
 * Digunakan oleh Topology Map agar penempatan switch dan DC rapi berurutan dari barat ke timur.
 */
function classifyTopologyGeoCorridor_(dc, sw) {
  var dcCode = clean_(dc && dc.DC_CODE);
  var dcName = clean_(dc && dc.DC_NAME);
  var dcLoc = clean_(dc && dc.LOCATION);
  var host = clean_(sw && sw.HOSTNAME);
  var text = [dcCode, dcName, host, dcLoc].filter(Boolean).join(" ").toUpperCase();

  // 4. Priangan Timur (Garut -> Tasikmalaya -> Ciamis -> Banjar / Pangandaran)
  if (/\b(?:GARUT|GRT|CIMANUK|TAROGONG|LIMBANGAN|CIKAJANG)\b/.test(text)) {
    return { zoneKey: "PRI_TIM", zoneLabel: "Priangan Timur", zoneOrder: 40, subOrder: 41, subLabel: "Garut" };
  }
  if (/\b(?:TASIKMALAYA|TASIK|TSM|SINGAPARNA|RAJAPOLAH)\b/.test(text)) {
    return { zoneKey: "PRI_TIM", zoneLabel: "Priangan Timur", zoneOrder: 40, subOrder: 42, subLabel: "Tasikmalaya" };
  }
  if (/\b(?:CIAMIS|CMS|KAWALI)\b/.test(text)) {
    return { zoneKey: "PRI_TIM", zoneLabel: "Priangan Timur", zoneOrder: 40, subOrder: 43, subLabel: "Ciamis" };
  }
  if (/\b(?:BANJAR|PANGANDARAN|BJR|PND)\b/.test(text)) {
    return { zoneKey: "PRI_TIM", zoneLabel: "Priangan Timur", zoneOrder: 40, subOrder: 44, subLabel: "Banjar & Pangandaran" };
  }

  // 1. Jakarta Core (Cyber / APJII / IIX -> IDC Duren Tiga / Area31 -> Jakarta Lainnya)
  if (/\b(?:CYBER|CYBER[\s_-]*1|CYBER[\s_-]*2|CYB|IIX|OPENIXP|KUNINGAN)\b/.test(text)) {
    return { zoneKey: "JKT", zoneLabel: "Jakarta Core", zoneOrder: 10, subOrder: 11, subLabel: "Cyber / IXP JKT" };
  }
  if (/\b(?:IDC|DUREN[\s_-]*TIGA|IDC3D|AREA[\s_-]*31|TIFA|MATRIX|SIGMA)\b/.test(text)) {
    return { zoneKey: "JKT", zoneLabel: "Jakarta Core", zoneOrder: 10, subOrder: 12, subLabel: "IDC Duren Tiga" };
  }
  if (/\b(?:JAKARTA|JKT|DKI|SUDIRMAN|SLIPI|SIMATUPANG|MAMPANG|PANCORAN|KEMAYORAN)\b/.test(text)) {
    return { zoneKey: "JKT", zoneLabel: "Jakarta Core", zoneOrder: 10, subOrder: 13, subLabel: "Jakarta" };
  }

  // 2. Bekasi & Koridor Pantura (Bodetabek -> Bekasi/Cikarang -> Karawang/Purwakarta -> Subang -> Cirebon)
  if (/\b(?:BEKASI|BKS|CIKARANG|CIBITUNG|TAMBUN|JABABEKA|MM2100|HEXA[\s_-]*ILG)\b/.test(text)) {
    return { zoneKey: "BKS_PNT", zoneLabel: "Bekasi & Pantura", zoneOrder: 20, subOrder: 22, subLabel: "Bekasi & Cikarang" };
  }
  if (/\b(?:KARAWANG|KRW|CIKAMPEK|PURWAKARTA|PWK)\b/.test(text)) {
    return { zoneKey: "BKS_PNT", zoneLabel: "Bekasi & Pantura", zoneOrder: 20, subOrder: 23, subLabel: "Karawang & Purwakarta" };
  }
  if (/\b(?:SUBANG|SBG|PAMANUKAN|KALIJATI)\b/.test(text)) {
    return { zoneKey: "BKS_PNT", zoneLabel: "Bekasi & Pantura", zoneOrder: 20, subOrder: 24, subLabel: "Subang" };
  }
  if (/\b(?:CIREBON|CRB|INDRAMAYU|MAJALENGKA)\b/.test(text)) {
    return { zoneKey: "BKS_PNT", zoneLabel: "Bekasi & Pantura", zoneOrder: 20, subOrder: 25, subLabel: "Cirebon & Pantura" };
  }
  if (/\b(?:BOGOR|BGR|DEPOK|DPK|TANGERANG|TNG|BANTEN|SERPONG|CIBINONG)\b/.test(text)) {
    return { zoneKey: "BKS_PNT", zoneLabel: "Bekasi & Pantura", zoneOrder: 20, subOrder: 21, subLabel: "Bodetabek" };
  }

  // 3. Bandung Raya (BBU APJII/Neuviz -> CNDC/Neucentrix/Monex -> Bandung Kota/Cimahi -> Soreang/Kab. Bandung/Sumedang)
  if (/\b(?:BBU|NEUVIZ|BUMIPUTERA)\b/.test(text)) {
    return { zoneKey: "BDG", zoneLabel: "Bandung Raya", zoneOrder: 30, subOrder: 31, subLabel: "BBU / Neuviz" };
  }
  if (/\b(?:CNDC|NCIX|NEUCENTRIX|MONEX|LEMBONG|ASIA[\s_-]*AFRIKA|BRAGA)\b/.test(text)) {
    return { zoneKey: "BDG", zoneLabel: "Bandung Raya", zoneOrder: 30, subOrder: 32, subLabel: "CNDC / Monex" };
  }
  if (/\b(?:SOREANG|SOR|CIWIDEY|PATUHA|MAJALAYA|BALEENDAH|BANJARAN|RANCAEKEK|JATINANGOR|SUMEDANG|SMD)\b/.test(text)) {
    return { zoneKey: "BDG", zoneLabel: "Bandung Raya", zoneOrder: 30, subOrder: 34, subLabel: "Bandung Selatan & Sumedang" };
  }
  if (/\b(?:BANDUNG|BDG|CIMAHI|CMH|PADALARANG|PASTEUR|DAGO|SUKABUMI|CIANJUR|CIBADUYUT)\b/.test(text)) {
    return { zoneKey: "BDG", zoneLabel: "Bandung Raya", zoneOrder: 30, subOrder: 33, subLabel: "Bandung Kota" };
  }

  return { zoneKey: "OTHER", zoneLabel: "Area / POP Lainnya", zoneOrder: 50, subOrder: 50, subLabel: dcCode || "Lainnya" };
}

/**
 * 2. KONSTRUKTOR PETA TOPOLOGI JARINGAN OTOMATIS (LLDP + LAG + INFRA PORT + DC)
 * Dipakai oleh Topology Map Viewer & Capacity Planning engine.
 */
function buildNetworkTopologyInternal_(auth, options) {
  options = options || {};
  var maps = buildMasterMaps_();
  var allPorts = readObjects_(DB.PORT) || [];
  var allConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(cn) {
    return !isTrue_(cn.IS_DELETED) && ["active", "pending"].indexOf(clean_(cn.CONNECTION_STATUS).toLowerCase()) !== -1;
  });

  var connsByPort = {};
  allConns.forEach(function(cn) {
    var pid = clean_(cn.PORT_ID);
    if (!pid) return;
    if (!connsByPort[pid]) connsByPort[pid] = [];
    connsByPort[pid].push(cn);
  });

  var dcList = Object.keys(maps.dcMap).map(function(id) { return maps.dcMap[id]; });
  var swList = Object.keys(maps.switchMap).map(function(id) { return maps.switchMap[id]; });

  var telemetryBySw = {};
  swList.forEach(function(sw) {
    var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
    telemetryBySw[clean_(sw.SWITCH_ID)] = tel && typeof tel === "object" ? tel : {};
  });

  // Index hostname & SNMP sysName switches secara toleran untuk mencocokkan LLDP neighbor antar-switch
  var swByNormHost = {};
  var swMatchEntries = [];
  swList.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    var tel = telemetryBySw[swId] || {};
    var names = [clean_(sw.HOSTNAME), clean_(tel.sysName)].filter(Boolean);
    names.forEach(function(nm) {
      var h = nm.toUpperCase();
      var compact = h.replace(/[^A-Z0-9]/g, "");
      var shortH = h.replace(/\.(?:CORP|LOCAL|LAN|INTERNAL|NET|ID)$/i, "");
      var shortCompact = shortH.replace(/[^A-Z0-9]/g, "");
      if (h) swByNormHost[h] = sw;
      if (compact) swByNormHost[compact] = sw;
      if (shortH) swByNormHost[shortH] = sw;
      if (shortCompact) swByNormHost[shortCompact] = sw;
      if (compact.length >= 6) {
        swMatchEntries.push({ sw: sw, hostU: h, compact: compact });
      }
    });
  });

  var findInternalSwitchByText_ = function(rawText) {
    var s = clean_(rawText).toUpperCase();
    if (!s) return null;
    if (swByNormHost[s]) return swByNormHost[s];
    var compact = s.replace(/[^A-Z0-9]/g, "");
    if (compact && swByNormHost[compact]) return swByNormHost[compact];
    for (var i = 0; i < swMatchEntries.length; i++) {
      var ent = swMatchEntries[i];
      if (s.indexOf(ent.hostU) !== -1 || (compact && compact.indexOf(ent.compact) !== -1)) {
        return ent.sw;
      }
    }
    return null;
  };

  var swPortsBySw = {};
  allPorts.forEach(function(p) {
    var swId = clean_(p.SWITCH_ID);
    if (!swPortsBySw[swId]) swPortsBySw[swId] = [];
    swPortsBySw[swId].push(p);
  });

  // Bangun Node Switch lengkap dengan ringkasan kesehatan, koridor geografis & peran tier
  var nodes = [];
  var nodeById = {};
  var dcSummaryMap = {};
  dcList.forEach(function(dc) {
    var dcId = clean_(dc.DC_ID);
    var geoDc = classifyTopologyGeoCorridor_(dc, null);
    dcSummaryMap[dcId] = {
      dcId: dcId,
      dcCode: clean_(dc.DC_CODE) || dcId,
      dcName: clean_(dc.DC_NAME) || dcId,
      location: clean_(dc.LOCATION),
      geoZoneKey: geoDc.zoneKey,
      geoZoneLabel: geoDc.zoneLabel,
      geoZoneOrder: geoDc.zoneOrder,
      geoSubOrder: geoDc.subOrder,
      switchCount: 0,
      totalPorts: 0,
      upPorts: 0,
      emptyPorts: 0
    };
  });

  swList.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    var safeSw = auth ? maskSwitchForAuth_(auth, sw) : toClientObject_(sw);
    var rk = maps.rackMap[clean_(sw.RACK_ID)];
    var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
    var dcId = dc ? clean_(dc.DC_ID) : "UNASSIGNED";
    var dcCode = dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "Unassigned";
    if (!dcSummaryMap[dcId]) {
      dcSummaryMap[dcId] = { dcId: dcId, dcCode: dcCode, dcName: dcCode, location: "", switchCount: 0, totalPorts: 0, upPorts: 0, emptyPorts: 0 };
    }

    var tel = telemetryBySw[swId] || {};
    var portMetrics = (tel.ports && typeof tel.ports === "object") ? tel.ports : {};
    var health = typeof computeSwitchSnmpHealth_ === "function"
      ? computeSwitchSnmpHealth_(sw)
      : { state: clean_(sw.LAST_TRAP_TYPE) === "SNMP Poll" ? "connected" : "never" };
    var isSnmpLive = health.state === "connected" || clean_(sw.LAST_TRAP_TYPE) === "SNMP Poll";

    var ports = (swPortsBySw[swId] || []).filter(function(p) { return !isBondingPortRow_(p); });
    var upCnt = 0;
    var downAlertCnt = 0;
    var emptyCnt = 0;
    var uplinkCnt = 0;
    var clientOccupiedCnt = 0;
    var highSpeedCnt = 0;

    ports.forEach(function(p) {
      var pid = clean_(p.PORT_ID);
      var op = clean_(p.OPERATIONAL_STATUS).toLowerCase();
      var isDown = ["down", "inactive", "faulty", "not present", "notpresent", "lowerlayerdown", "dormant", "shutdown", "disabled"].indexOf(op) !== -1;
      var hasClient = !!(connsByPort[pid] && connsByPort[pid].length > 0);
      var isUplink = normalizePortRole_(p.PORT_ROLE) === "Uplink";
      var spd = parseNominalPortSpeedMbps_(p.PORT_TYPE, p.PORT_NAME);
      if (spd >= 40000) highSpeedCnt++;
      if (isUplink) uplinkCnt++;
      if (hasClient) clientOccupiedCnt++;
      if (!isDown && (isSnmpLive || hasClient || (isUplink && clean_(p.UPLINK_TARGET)))) upCnt++;
      else if (isDown && (!isSnmpLive || hasClient || isUplink)) downAlertCnt++;
      else emptyCnt++;
    });

    var hUpper = clean_(sw.HOSTNAME + " " + sw.MODEL).toUpperCase();
    var tier = "access";
    if (/\b(?:CORE|BORDER|BGP|MX\d{2,4}|NE\d{2,4}|QFX52\d{2}|CE68\d{2}|DCS-7060)\b/.test(hUpper) || highSpeedCnt >= 4 || uplinkCnt >= 8) {
      tier = "core";
    } else if (/\b(?:DIST|AGG|DISTRIBUTION|SWCORE)\b/.test(hUpper) || uplinkCnt >= 4) {
      tier = "distribution";
    }

    var rawMstp = (tel.mstp && typeof tel.mstp === "object") ? tel.mstp : null;
    var mstpNodeSummary = null;
    if (rawMstp && rawMstp.instances && typeof rawMstp.instances === "object") {
      var instOut = {};
      var instIds = [];
      Object.keys(rawMstp.instances).forEach(function(ik) {
        var ins = rawMstp.instances[ik];
        if (!ins || typeof ins !== "object") return;
        var idNum = parseInt(ins.instanceId !== undefined ? ins.instanceId : ik, 10);
        if (isNaN(idNum) || idNum < 0) return;
        var fwdCnt = 0;
        var blkCnt = 0;
        var pMap = ins.ports && typeof ins.ports === "object" ? ins.ports : {};
        Object.keys(pMap).forEach(function(pk) {
          var st = clean_(pMap[pk] && pMap[pk].state).toLowerCase();
          var rl = clean_(pMap[pk] && pMap[pk].role).toLowerCase();
          if (st === "forwarding") fwdCnt++;
          else if (st === "discarding" || st === "blocking" || rl === "alternate" || rl === "backup") blkCnt++;
        });
        var insVlans = clean_(ins.vlans);
        // Saring MSTI kosong / artefak tabel default switch yang tidak memiliki port aktif maupun VLAN terpetakan
        if (idNum > 0 && !insVlans && fwdCnt === 0 && blkCnt === 0) return;
        instIds.push(idNum);
        instOut[String(idNum)] = {
          instanceId: idNum,
          name: clean_(ins.name) || (idNum === 0 ? "CIST (Instance 0)" : ("MSTI " + idNum)),
          isRoot: isTrue_(ins.isRoot),
          rootBridgeId: clean_(ins.rootBridgeId),
          rootCost: Number(ins.rootCost || 0),
          rootPortId: clean_(ins.rootPortId),
          vlans: insVlans || (idNum === 0 ? "default" : ""),
          bridgePriority: ins.bridgePriority !== undefined && ins.bridgePriority !== null ? Number(ins.bridgePriority) : Number(rawMstp.bridgePriority || 32768),
          forwardingCount: fwdCnt,
          blockingCount: blkCnt
        };
      });
      instIds.sort(function(a, b) { return a - b; });
      var safeRegion = clean_(rawMstp.regionName);
      if (/^\d+$/.test(safeRegion)) safeRegion = "";
      var safeRev = Number(rawMstp.revision || 0);
      if (isNaN(safeRev) || safeRev < 0 || safeRev >= 65535) safeRev = 0;
      if (instIds.length > 0 || clean_(rawMstp.bridgeId) || safeRegion) {
        mstpNodeSummary = {
          enabled: true,
          protocol: clean_(rawMstp.protocol) || (instIds.length > 1 || safeRegion ? "MSTP" : "STP/RSTP"),
          regionName: safeRegion,
          revision: safeRev,
          digest: clean_(rawMstp.digest),
          bridgeId: clean_(rawMstp.bridgeId),
          bridgeMac: clean_(rawMstp.bridgeMac),
          bridgePriority: Number(rawMstp.bridgePriority || 32768),
          instanceIds: instIds,
          instances: instOut
        };
      }
    }

    var geo = classifyTopologyGeoCorridor_(dc, sw);
    if (dcSummaryMap[dcId] && dcSummaryMap[dcId].geoZoneOrder === 50 && geo.zoneOrder < 50) {
      dcSummaryMap[dcId].geoZoneKey = geo.zoneKey;
      dcSummaryMap[dcId].geoZoneLabel = geo.zoneLabel;
      dcSummaryMap[dcId].geoZoneOrder = geo.zoneOrder;
      dcSummaryMap[dcId].geoSubOrder = geo.subOrder;
    }

    var node = {
      nodeId: swId,
      switchId: swId,
      hostname: clean_(sw.HOSTNAME) || swId,
      sysName: clean_(tel.sysName),
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      managementIp: safeSw.MANAGEMENT_IP || "",
      dcId: dcId,
      dcCode: dcCode,
      dcName: dc ? clean_(dc.DC_NAME) : dcCode,
      geoZoneKey: geo.zoneKey,
      geoZoneLabel: geo.zoneLabel,
      geoZoneOrder: geo.zoneOrder,
      geoSubOrder: geo.subOrder,
      geoSubLabel: geo.subLabel,
      rackId: rk ? clean_(rk.RACK_ID) : "",
      rackName: rk ? clean_(rk.RACK_NAME) : "",
      tier: tier,
      snmpState: health.state || "never",
      cpuPct: tel.cpuPct !== undefined ? tel.cpuPct : null,
      memPct: tel.memPct !== undefined ? tel.memPct : null,
      tempC: tel.tempC !== undefined ? tel.tempC : null,
      uptimeSeconds: Number(tel.uptimeSeconds || 0),
      totalPorts: ports.length,
      upPorts: upCnt,
      downPorts: downAlertCnt,
      emptyPorts: emptyCnt,
      clientPorts: clientOccupiedCnt,
      uplinkPorts: uplinkCnt,
      opticAlertCount: Number(tel.opticAlertCount || 0),
      errorPortCount: Number(tel.errorPortCount || 0),
      mstp: mstpNodeSummary
    };
    nodes.push(node);
    nodeById[swId] = node;

    dcSummaryMap[dcId].switchCount++;
    dcSummaryMap[dcId].totalPorts += ports.length;
    dcSummaryMap[dcId].upPorts += upCnt;
    dcSummaryMap[dcId].emptyPorts += emptyCnt;
  });

  var TOPOLOGY_MANUAL_LINKS_KEY = "TOPOLOGY_MANUAL_LINKS_JSON";
  var readManualTopologyLinks_ = function() {
    var sMap = getSettingsMap_();
    var arr = parseJsonSafe_(sMap[TOPOLOGY_MANUAL_LINKS_KEY] || "[]", []);
    return Array.isArray(arr) ? arr : [];
  };

  // Build POP / DC keyword -> primary switch index for inter-DC backbone ports that cross DWDM/Metro (no LLDP)
  var popKeywordRules = [
    { key: "GARUT", rx: /\b(?:GARUT|GRT|CIMANUK)\b/i },
    { key: "TASIK", rx: /\b(?:TASIKMALAYA|TASIK|TSM)\b/i },
    { key: "CIAMIS", rx: /\b(?:CIAMIS|CMS)\b/i },
    { key: "BANJAR", rx: /\b(?:BANJAR|PANGANDARAN|BJR)\b/i },
    { key: "SOREANG", rx: /\b(?:SOREANG|SOR)\b/i },
    { key: "SUBANG", rx: /\b(?:SUBANG|SBG)\b/i },
    { key: "BEKASI", rx: /\b(?:BEKASI|BKS|CIKARANG|HEXA[\s_-]*ILG)\b/i },
    { key: "KARAWANG", rx: /\b(?:KARAWANG|KRW|PURWAKARTA)\b/i },
    { key: "CYBER", rx: /\b(?:CYBER|CYBER[\s_-]*1|CYB)\b/i },
    { key: "IDC", rx: /\b(?:IDC|DUREN[\s_-]*TIGA|IDC3D)\b/i },
    { key: "BBU", rx: /\b(?:BBU|BUMIPUTERA)\b/i },
    { key: "NEUVIZ", rx: /\b(?:NEUVIZ)\b/i },
    { key: "CNDC", rx: /\b(?:CNDC|NCIX|NEUCENTRIX)\b/i },
    { key: "MONEX", rx: /\b(?:MONEX)\b/i }
  ];
  var switchesByDcId = {};
  swList.forEach(function(sw) {
    var rk = maps.rackMap[clean_(sw.RACK_ID)];
    var dId = rk ? clean_(rk.DC_ID) : "";
    if (!dId) return;
    if (!switchesByDcId[dId]) switchesByDcId[dId] = [];
    switchesByDcId[dId].push(sw);
  });
  var dcByPopKey = {};
  dcList.forEach(function(dc) {
    var dId = clean_(dc.DC_ID);
    var dSws = switchesByDcId[dId] || [];
    if (!dSws.length) return;
    var txt = [dc.DC_CODE, dc.DC_NAME, dc.LOCATION].concat(dSws.map(function(s) { return s.HOSTNAME; })).join(" ");
    popKeywordRules.forEach(function(rule) {
      if (rule.rx.test(txt)) {
        if (!dcByPopKey[rule.key]) dcByPopKey[rule.key] = [];
        if (dcByPopKey[rule.key].indexOf(dId) === -1) dcByPopKey[rule.key].push(dId);
      }
    });
  });
  var pickPrimarySwitchInDc_ = function(dcId) {
    var list = (switchesByDcId[dcId] || []).slice();
    if (!list.length) return null;
    list.sort(function(a, b) {
      var na = nodeById[clean_(a.SWITCH_ID)];
      var nb = nodeById[clean_(b.SWITCH_ID)];
      var tRank = function(n) { return !n ? 9 : (n.tier === "core" ? 0 : (n.tier === "distribution" ? 1 : 2)); };
      return tRank(na) - tRank(nb) || ((nb && nb.uplinkPorts) || 0) - ((na && na.uplinkPorts) || 0);
    });
    return list[0];
  };
  var findInternalSwitchByPopHint_ = function(rawText, srcDcId, cls) {
    var s = clean_(rawText);
    if (!s) return null;
    if (cls && ["IXP_PEERING", "UPSTREAM_TRANSIT", "CONTENT_CDN", "MANAGEMENT_OOB"].indexOf(cls.category) !== -1) return null;
    if (!/\b(?:TO|BACKBONE|BB|UPLINK|DOWNLINK|METRO|DWDM|TRUNK|RING|LINK|POP|DC|INTER|BH|BACKHAUL|FO|CORE|DIST|AGG)\b|->|=>/i.test(s)) return null;
    for (var i = 0; i < popKeywordRules.length; i++) {
      var rule = popKeywordRules[i];
      if (!rule.rx.test(s)) continue;
      var matchedDcs = (dcByPopKey[rule.key] || []).filter(function(dId) { return dId !== srcDcId; });
      if (matchedDcs.length === 1) {
        return pickPrimarySwitchInDc_(matchedDcs[0]);
      }
    }
    return null;
  };

  // Kumpulkan port infrastruktur / uplink / LLDP (grouped by Bonding/LAG bila tergabung di LAG)
  var groupedCandidates = {};
  var groupOrder = [];

  swList.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    var swPorts = swPortsBySw[swId] || [];
    var tel = telemetryBySw[swId] || {};
    var portMetrics = (tel.ports && typeof tel.ports === "object") ? tel.ports : {};
    var logicalLagPorts = {};
    swPorts.forEach(function(p) {
      if (isBondingPortRow_(p)) logicalLagPorts[normalizeBondingName_(p.PORT_NAME)] = p;
    });

    swPorts.forEach(function(p) {
      if (isBondingPortRow_(p)) return;
      var pid = clean_(p.PORT_ID);
      var pm = portMetrics[pid] || {};
      var hasClientConn = !!(connsByPort[pid] && connsByPort[pid].length > 0);
      if (hasClientConn) return;

      var role = normalizePortRole_(p.PORT_ROLE);
      var upTarget = clean_(p.UPLINK_TARGET);
      var notes = clean_(p.NOTES);
      var lldp = clean_(pm.lldpNeighbor);
      var explicitTag = typeof parseExplicitInfraTag_ === "function" ? (parseExplicitInfraTag_(notes) || parseExplicitInfraTag_(upTarget)) : null;
      if (explicitTag && explicitTag.explicitClient) return;

      var cls = (explicitTag && explicitTag.isInfra)
        ? explicitTag
        : (typeof classifyNetworkPortDescription_ === "function"
            ? classifyNetworkPortDescription_(upTarget || notes || lldp, { isFromSwitch: true })
            : null);
      if (cls && cls.category === "CLI_ARTIFACT") cls = null;

      var bondingGrp = normalizeBondingName_(p.BONDING_GROUP);
      if (role !== "Uplink" && !lldp && !cls && !bondingGrp) return;

      var lldpInfo = parseLldpNeighborTarget_(lldp);
      var ifAliasTxt = clean_(pm.ifAlias);
      var remoteSw = findInternalSwitchByText_(lldpInfo.sysName) ||
        findInternalSwitchByText_(upTarget) ||
        findInternalSwitchByText_(notes) ||
        findInternalSwitchByText_(ifAliasTxt);
      var discoverySrc = remoteSw ? "lldp" : "";
      if (!remoteSw) {
        var srcDcOfSw = nodeById[swId] ? nodeById[swId].dcId : "";
        remoteSw = findInternalSwitchByPopHint_([upTarget, ifAliasTxt, notes].filter(Boolean).join(" "), srcDcOfSw, cls);
        if (remoteSw) discoverySrc = "pop_inferred";
      }
      if (remoteSw && clean_(remoteSw.SWITCH_ID) === swId) { remoteSw = null; discoverySrc = ""; }

      var logicalLag = bondingGrp ? logicalLagPorts[bondingGrp] : null;
      var gKey = bondingGrp ? ("LAG|" + swId + "|" + bondingGrp) : ("PORT|" + pid);
      if (!groupedCandidates[gKey]) {
        groupedCandidates[gKey] = {
          key: gKey,
          switchId: swId,
          bondingGroup: bondingGrp,
          logicalLagId: logicalLag ? clean_(logicalLag.PORT_ID) : "",
          remoteSwitchId: remoteSw ? clean_(remoteSw.SWITCH_ID) : "",
          remotePortHint: lldpInfo.portHint || "",
          discoverySource: discoverySrc,
          cls: cls,
          lldpInfo: lldpInfo,
          members: []
        };
        groupOrder.push(gKey);
      } else {
        if (!groupedCandidates[gKey].remoteSwitchId && remoteSw) {
          groupedCandidates[gKey].remoteSwitchId = clean_(remoteSw.SWITCH_ID);
          groupedCandidates[gKey].discoverySource = discoverySrc;
        }
        if (!groupedCandidates[gKey].remotePortHint && lldpInfo.portHint) {
          groupedCandidates[gKey].remotePortHint = lldpInfo.portHint;
        }
        if (!groupedCandidates[gKey].cls && cls) groupedCandidates[gKey].cls = cls;
        if (!groupedCandidates[gKey].lldpInfo.sysName && lldpInfo.sysName) groupedCandidates[gKey].lldpInfo = lldpInfo;
      }
      groupedCandidates[gKey].members.push({ port: p, metrics: pm, lldp: lldp });
    });
  });

  // Konversi setiap kandidat menjadi directional link descriptor, lalu gabungkan bidirectional A<->B
  var builtGroups = groupOrder.map(function(k) {
    var g = groupedCandidates[k];
    var srcNode = nodeById[g.switchId];
    var capMbps = 0;
    var inBps = 0;
    var outBps = 0;
    var upMem = 0;
    var downMem = 0;
    var errDeltaSum = 0;
    var totalErrSum = 0;
    var worstOptic = "";
    var worstRxDbm = null;
    var memberDetails = g.members.map(function(item) {
      var pt = item.port;
      var m = item.metrics || {};
      var spd = parseNominalPortSpeedMbps_(pt.PORT_TYPE, pt.PORT_NAME) || 10000;
      var op = clean_(pt.OPERATIONAL_STATUS) || "Up";
      var isDown = ["down", "inactive", "faulty", "not present", "notpresent", "lowerlayerdown", "dormant", "shutdown", "disabled"].indexOf(op.toLowerCase()) !== -1;
      if (isDown) downMem++;
      else {
        upMem++;
        capMbps += spd;
      }
      var mIn = Number(m.inBps || 0);
      var mOut = Number(m.outBps || 0);
      inBps += mIn;
      outBps += mOut;
      errDeltaSum += Number(m.errDelta || 0);
      totalErrSum += Number(m.inErr || 0) + Number(m.outErr || 0);
      if (m.opticStatus === "crit") worstOptic = "crit";
      else if (m.opticStatus === "warn" && worstOptic !== "crit") worstOptic = "warn";
      if (m.rxDbm !== undefined && m.rxDbm !== null && !isNaN(Number(m.rxDbm))) {
        worstRxDbm = worstRxDbm === null ? Number(m.rxDbm) : Math.min(worstRxDbm, Number(m.rxDbm));
      }
      return {
        portId: clean_(pt.PORT_ID),
        switchId: g.switchId,
        switchHostname: srcNode ? srcNode.hostname : g.switchId,
        portName: clean_(pt.PORT_NAME),
        portType: clean_(pt.PORT_TYPE),
        operStatus: isDown ? "Down" : "Up",
        description: stripInfraTagText_(clean_(pt.UPLINK_TARGET) || clean_(pt.NOTES)),
        lldpNeighbor: item.lldp || "",
        inBps: mIn,
        outBps: mOut,
        rxDbm: m.rxDbm !== undefined ? m.rxDbm : null,
        opticStatus: m.opticStatus || "",
        inErr: Number(m.inErr || 0),
        outErr: Number(m.outErr || 0)
      };
    });
    // Bila seluruh member LAG down, tetap hitung kapasitas nominal gabungan agar utilisasi terdefinisi jelas
    if (capMbps === 0) {
      g.members.forEach(function(item) {
        capMbps += parseNominalPortSpeedMbps_(item.port.PORT_TYPE, item.port.PORT_NAME) || 10000;
      });
    }

    var primaryPort = g.members[0].port;
    var portLabel = g.bondingGroup
      ? (g.bondingGroup + " (" + memberDetails.map(function(md) { return md.portName; }).slice(0, 4).join(", ") + (memberDetails.length > 4 ? ", ..." : "") + ")")
      : memberDetails[0].portName;

    return {
      key: g.key,
      switchId: g.switchId,
      logicalLagId: g.logicalLagId || "",
      remoteSwitchId: g.remoteSwitchId,
      remotePortHint: g.remotePortHint,
      discoverySource: g.discoverySource || "",
      bondingGroup: g.bondingGroup,
      cls: g.cls,
      lldpInfo: g.lldpInfo,
      primaryPort: primaryPort,
      portLabel: portLabel,
      capacityMbps: capMbps,
      inBps: inBps,
      outBps: outBps,
      upMembers: upMem,
      downMembers: downMem,
      memberCount: memberDetails.length,
      errDelta: errDeltaSum,
      totalErr: totalErrSum,
      opticStatus: worstOptic,
      worstRxDbm: worstRxDbm,
      members: memberDetails,
      merged: false
    };
  });

  var links = [];
  var extNodeMap = {};
  var normPortShort_ = function(s) {
    return typeof normalizeSnmpPortToken_ === "function"
      ? normalizeSnmpPortToken_(s)
      : clean_(s).toLowerCase().replace(/\s+/g, "");
  };

  for (var idxA = 0; idxA < builtGroups.length; idxA++) {
    var gA = builtGroups[idxA];
    if (gA.merged) continue;

    var srcNodeA = nodeById[gA.switchId];
    var dstNode = gA.remoteSwitchId ? nodeById[gA.remoteSwitchId] : null;
    var gB = null;

    if (dstNode) {
      // Cari link pasangan di sisi switch tujuan (gB.remoteSwitchId === gA.switchId)
      for (var idxB = idxA + 1; idxB < builtGroups.length; idxB++) {
        var candB = builtGroups[idxB];
        if (candB.merged || candB.switchId !== dstNode.switchId || candB.remoteSwitchId !== gA.switchId) continue;
        var aExpectB = normPortShort_(gA.remotePortHint);
        var bExpectA = normPortShort_(candB.remotePortHint);
        var bMatchesA = !aExpectB || candB.members.some(function(m) { return normPortShort_(m.portName) === aExpectB; }) || normPortShort_(candB.bondingGroup) === aExpectB;
        var aMatchesB = !bExpectA || gA.members.some(function(m) { return normPortShort_(m.portName) === bExpectA; }) || normPortShort_(gA.bondingGroup) === bExpectA;
        if (bMatchesA && aMatchesB) {
          gB = candB;
          candB.merged = true;
          break;
        }
      }
    }

    var targetId = "";
    var targetLabel = "";
    var category = "UPLINK_DOWNLINK_BACKBONE";
    var categoryLabel = "Uplink / Downlink / Backbone";
    var isInterDc = false;
    var isInternal = false;

    if (dstNode) {
      isInternal = true;
      targetId = dstNode.nodeId;
      targetLabel = dstNode.hostname;
      isInterDc = !!(srcNodeA && dstNode.dcId !== srcNodeA.dcId);
      category = "INTER_SWITCH";
      categoryLabel = isInterDc ? "Inter-DC Backbone" : "Intra-DC Interlink";
    } else {
      var extMeta = resolveTopologyExternalGroup_(gA.primaryPort, gA.cls, gA.lldpInfo);
      targetId = extMeta.id;
      targetLabel = extMeta.label;
      category = extMeta.kind;
      categoryLabel = extMeta.subtitle;
      if (!extNodeMap[targetId]) {
        extNodeMap[targetId] = {
          nodeId: targetId,
          label: extMeta.label,
          category: extMeta.kind,
          subtitle: extMeta.subtitle,
          linkCount: 0,
          totalCapacityMbps: 0,
          totalTrafficBps: 0
        };
      }
    }

    var totalInBps = Math.max(gA.inBps, gB ? gB.outBps : 0);
    var totalOutBps = Math.max(gA.outBps, gB ? gB.inBps : 0);
    var peakBps = Math.max(totalInBps, totalOutBps);
    var capMbps = gB ? Math.max(gA.capacityMbps, gB.capacityMbps) : gA.capacityMbps;
    var utilPct = capMbps > 0 ? Math.min(100, Math.round((peakBps / (capMbps * 1e6)) * 1000) / 10) : 0;

    var allMembers = gA.members.concat(gB ? gB.members : []);
    var allUp = gA.upMembers + (gB ? gB.upMembers : 0);
    var allDown = gA.downMembers + (gB ? gB.downMembers : 0);
    var combinedOptic = (gA.opticStatus === "crit" || (gB && gB.opticStatus === "crit"))
      ? "crit"
      : ((gA.opticStatus === "warn" || (gB && gB.opticStatus === "warn")) ? "warn" : "");
    var combinedErrDelta = gA.errDelta + (gB ? gB.errDelta : 0);
    var combinedErrTotal = gA.totalErr + (gB ? gB.totalErr : 0);

    var srcSnmpConnected = srcNodeA && srcNodeA.snmpState === "connected";
    var healthState = "up";
    if (allUp === 0 && allDown > 0) healthState = "down";
    else if (allDown > 0 || combinedOptic === "crit" || utilPct >= 85 || combinedErrDelta >= 50) healthState = "crit";
    else if (combinedOptic === "warn" || utilPct >= 65 || combinedErrTotal >= 100) healthState = "warn";
    else if (!srcSnmpConnected && peakBps === 0) healthState = "standby";

    var lookupGroupMstpPort_ = function(grp, instKey) {
      if (!grp) return null;
      var telSw = telemetryBySw[grp.switchId] || {};
      var mstpSw = telSw.mstp;
      if (!mstpSw || !mstpSw.instances) return null;
      var instObj = mstpSw.instances[instKey] || (String(instKey) !== "0" ? mstpSw.instances["0"] : null);
      if (!instObj) return null;
      var pMap = instObj.ports || {};
      if (grp.logicalLagId && pMap[grp.logicalLagId]) return pMap[grp.logicalLagId];
      for (var mi = 0; mi < grp.members.length; mi++) {
        var pid = grp.members[mi].portId;
        if (pid && pMap[pid]) return pMap[pid];
      }
      return null;
    };

    var mstpByInstance = {};
    var instUnion = {};
    [gA.switchId, dstNode ? dstNode.switchId : ""].forEach(function(sid) {
      if (!sid) return;
      var mSw = telemetryBySw[sid] && telemetryBySw[sid].mstp;
      if (mSw && mSw.instances) {
        Object.keys(mSw.instances).forEach(function(k) { instUnion[k] = true; });
      }
    });
    Object.keys(instUnion).forEach(function(ik) {
      var pA = lookupGroupMstpPort_(gA, ik);
      var pB = gB ? lookupGroupMstpPort_(gB, ik) : null;
      if (!pA && !pB) return;
      var sA = pA ? clean_(pA.state) : "";
      var rA = pA ? clean_(pA.role) : "";
      var sB = pB ? clean_(pB.state) : "";
      var rB = pB ? clean_(pB.role) : "";
      var isBlkA = sA === "Discarding" || rA === "Alternate" || rA === "Backup";
      var isBlkB = sB === "Discarding" || rB === "Alternate" || rB === "Backup";
      var eff = "unknown";
      var blkSide = "";
      if (isBlkA || isBlkB) {
        eff = "blocked";
        blkSide = (isBlkA && isBlkB) ? "both" : (isBlkA ? "source" : "target");
      } else if (sA === "Forwarding" || sB === "Forwarding") {
        eff = "forwarding";
      } else if (sA === "Learning" || sB === "Learning" || sA === "Listening" || sB === "Listening") {
        eff = "learning";
      } else if (sA === "Disabled" || sB === "Disabled") {
        eff = "disabled";
      }
      var dir = "flat";
      if (rA === "Root" || rB === "Designated") dir = "src_to_dst";
      else if (rB === "Root" || rA === "Designated") dir = "dst_to_src";
      mstpByInstance[ik] = {
        instanceId: parseInt(ik, 10) || 0,
        srcState: sA,
        srcRole: rA,
        srcCost: pA && pA.cost !== undefined ? pA.cost : null,
        dstState: sB,
        dstRole: rB,
        dstCost: pB && pB.cost !== undefined ? pB.cost : null,
        effectiveState: eff,
        blockingSide: blkSide,
        direction: dir
      };
    });

    var linkObj = {
      linkId: "LNK-" + (links.length + 1),
      sourceId: gA.switchId,
      sourceHostname: srcNodeA ? srcNodeA.hostname : gA.switchId,
      sourceDcCode: srcNodeA ? srcNodeA.dcCode : "",
      sourcePortLabel: gA.portLabel,
      sourceLogicalLagId: gA.logicalLagId || "",
      sourceMemberIds: gA.members.map(function(m) { return m.portId; }),
      targetId: targetId,
      targetLabel: targetLabel,
      targetDcCode: dstNode ? dstNode.dcCode : "",
      targetPortLabel: gB ? gB.portLabel : (gA.remotePortHint || stripInfraTagText_(gA.primaryPort.UPLINK_TARGET || gA.primaryPort.NOTES)),
      targetLogicalLagId: gB ? (gB.logicalLagId || "") : "",
      targetMemberIds: gB ? gB.members.map(function(m) { return m.portId; }) : [],
      isInternal: isInternal,
      isInterDc: isInterDc,
      bidirectional: !!gB,
      category: category,
      categoryLabel: categoryLabel,
      bondingGroup: gA.bondingGroup || (gB ? gB.bondingGroup : ""),
      capacityMbps: capMbps,
      capacityLabel: capMbps >= 1000 ? (Math.round((capMbps / 1000) * 10) / 10 + " Gbps") : (capMbps + " Mbps"),
      inBps: totalInBps,
      outBps: totalOutBps,
      peakBps: peakBps,
      utilizationPct: utilPct,
      opticStatus: combinedOptic,
      worstRxDbm: gA.worstRxDbm !== null ? gA.worstRxDbm : (gB ? gB.worstRxDbm : null),
      errDelta: combinedErrDelta,
      totalErr: combinedErrTotal,
      upMembers: allUp,
      downMembers: allDown,
      health: healthState,
      discoverySource: gA.discoverySource || (gB && gB.discoverySource) || (isInternal ? "lldp" : "external"),
      isManual: false,
      manualLinkId: "",
      carrierNotes: "",
      mstpByInstance: mstpByInstance,
      ports: allMembers
    };
    links.push(linkObj);

    if (!isInternal && extNodeMap[targetId]) {
      extNodeMap[targetId].linkCount++;
      extNodeMap[targetId].totalCapacityMbps += capMbps;
      extNodeMap[targetId].totalTrafficBps += (totalInBps + totalOutBps);
    }
  }

  // Gabungkan Pinned / Manual Backbone Links (untuk jalur Metro / DWDM / L2 Tunnel tanpa LLDP)
  var manualLinks = readManualTopologyLinks_();
  manualLinks.forEach(function(ml) {
    if (!ml || !ml.id) return;
    var sId = clean_(ml.sourceSwitchId);
    var tId = clean_(ml.targetSwitchId);
    var sn = nodeById[sId];
    var tn = nodeById[tId];
    if (!sn || !tn || sId === tId) return;
    var sPid = clean_(ml.sourcePortId);
    var tPid = clean_(ml.targetPortId);
    var sPort = sPid ? maps.portMap[sPid] : null;
    var tPort = tPid ? maps.portMap[tPid] : null;
    var sPm = (sPid && telemetryBySw[sId] && telemetryBySw[sId].ports) ? (telemetryBySw[sId].ports[sPid] || {}) : {};
    var tPm = (tPid && telemetryBySw[tId] && telemetryBySw[tId].ports) ? (telemetryBySw[tId].ports[tPid] || {}) : {};
    var inBpsM = Math.max(Number(sPm.inBps || 0), Number(tPm.outBps || 0));
    var outBpsM = Math.max(Number(sPm.outBps || 0), Number(tPm.inBps || 0));
    var peakM = Math.max(inBpsM, outBpsM);
    var capM = Number(ml.capacityMbps || 0) || (sPort ? parseNominalPortSpeedMbps_(sPort.PORT_TYPE, sPort.PORT_NAME) : 10000) || 10000;
    var utilM = capM > 0 ? Math.min(100, Math.round((peakM / (capM * 1e6)) * 1000) / 10) : 0;
    var isInterDcM = sn.dcId !== tn.dcId;
    var mHealth = "up";
    if ((sPort && clean_(sPort.OPERATIONAL_STATUS).toLowerCase() === "down") || (tPort && clean_(tPort.OPERATIONAL_STATUS).toLowerCase() === "down")) {
      mHealth = "down";
    } else if (utilM >= 85) mHealth = "crit";
    else if (utilM >= 65) mHealth = "warn";

    var mstpMapM = {};
    if (sPid || tPid) {
      var uInst = {};
      [sId, tId].forEach(function(swk) {
        var msw = telemetryBySw[swk] && telemetryBySw[swk].mstp;
        if (msw && msw.instances) Object.keys(msw.instances).forEach(function(k) { uInst[k] = true; });
      });
      Object.keys(uInst).forEach(function(ik) {
        var getP = function(swk, pidk) {
          if (!pidk) return null;
          var msw = telemetryBySw[swk] && telemetryBySw[swk].mstp;
          if (!msw || !msw.instances) return null;
          var ins = msw.instances[ik] || (String(ik) !== "0" ? msw.instances["0"] : null);
          return (ins && ins.ports && ins.ports[pidk]) ? ins.ports[pidk] : null;
        };
        var pA = getP(sId, sPid);
        var pB = getP(tId, tPid);
        if (!pA && !pB) return;
        var sA = pA ? clean_(pA.state) : ""; var rA = pA ? clean_(pA.role) : "";
        var sB = pB ? clean_(pB.state) : ""; var rB = pB ? clean_(pB.role) : "";
        var blkA = sA === "Discarding" || rA === "Alternate" || rA === "Backup";
        var blkB = sB === "Discarding" || rB === "Alternate" || rB === "Backup";
        mstpMapM[ik] = {
          instanceId: parseInt(ik, 10) || 0,
          srcState: sA, srcRole: rA, srcCost: pA && pA.cost !== undefined ? pA.cost : null,
          dstState: sB, dstRole: rB, dstCost: pB && pB.cost !== undefined ? pB.cost : null,
          effectiveState: (blkA || blkB) ? "blocked" : ((sA === "Forwarding" || sB === "Forwarding") ? "forwarding" : "unknown"),
          blockingSide: (blkA && blkB) ? "both" : (blkA ? "source" : (blkB ? "target" : "")),
          direction: (rA === "Root" || rB === "Designated") ? "src_to_dst" : ((rB === "Root" || rA === "Designated") ? "dst_to_src" : "flat")
        };
      });
    }

    var mPorts = [];
    if (sPort) mPorts.push({ portId: sPid, switchId: sId, hostname: sn.hostname, portName: clean_(sPort.PORT_NAME), portType: clean_(sPort.PORT_TYPE), operStatus: clean_(sPort.OPERATIONAL_STATUS) || "Up", inBps: Number(sPm.inBps || 0), outBps: Number(sPm.outBps || 0) });
    if (tPort) mPorts.push({ portId: tPid, switchId: tId, hostname: tn.hostname, portName: clean_(tPort.PORT_NAME), portType: clean_(tPort.PORT_TYPE), operStatus: clean_(tPort.OPERATIONAL_STATUS) || "Up", inBps: Number(tPm.inBps || 0), outBps: Number(tPm.outBps || 0) });

    links.push({
      linkId: "MLNK-" + clean_(ml.id),
      sourceId: sId,
      sourceHostname: sn.hostname,
      sourceDcCode: sn.dcCode,
      sourcePortLabel: (sPort ? clean_(sPort.PORT_NAME) : clean_(ml.sourcePortLabel)) || (clean_(ml.linkType) || "Backbone"),
      sourceLogicalLagId: "",
      sourceMemberIds: sPid ? [sPid] : [],
      targetId: tId,
      targetLabel: tn.hostname,
      targetDcCode: tn.dcCode,
      targetPortLabel: (tPort ? clean_(tPort.PORT_NAME) : clean_(ml.targetPortLabel)) || (clean_(ml.linkType) || "Backbone"),
      targetLogicalLagId: "",
      targetMemberIds: tPid ? [tPid] : [],
      isInternal: true,
      isInterDc: isInterDcM,
      bidirectional: true,
      category: "INTER_SWITCH",
      categoryLabel: isInterDcM ? "Inter-DC Backbone (Manual / Metro)" : "Intra-DC Inter-Switch (Manual)",
      bondingGroup: "",
      capacityMbps: capM,
      capacityLabel: capM >= 1000 ? (Math.round((capM / 1000) * 10) / 10 + " Gbps") : (capM + " Mbps"),
      inBps: inBpsM,
      outBps: outBpsM,
      peakBps: peakM,
      utilizationPct: utilM,
      opticStatus: "",
      worstRxDbm: null,
      errDelta: 0,
      totalErr: 0,
      upMembers: mHealth === "down" ? 0 : Math.max(1, mPorts.length),
      downMembers: mHealth === "down" ? 1 : 0,
      health: mHealth,
      discoverySource: "manual",
      isManual: true,
      manualLinkId: clean_(ml.id),
      carrierNotes: clean_(ml.carrierNotes),
      mstpByInstance: mstpMapM,
      ports: mPorts
    });
  });

  // Terapkan filter optional (dcId, category, search)
  var fDc = clean_(options.dcId);
  var fCat = clean_(options.category).toUpperCase();
  var fSearch = clean_(options.search).toLowerCase();

  var filteredLinks = links.filter(function(lk) {
    if (fDc) {
      var sn = nodeById[lk.sourceId];
      var tn = lk.isInternal ? nodeById[lk.targetId] : null;
      if ((!sn || sn.dcId !== fDc) && (!tn || tn.dcId !== fDc)) return false;
    }
    if (fCat && fCat !== "ALL") {
      if (fCat === "ALERTS") {
        if (lk.health !== "down" && lk.health !== "crit" && lk.health !== "warn") return false;
      } else if (lk.category !== fCat) {
        return false;
      }
    }
    if (fSearch) {
      var hay = [lk.sourceHostname, lk.targetLabel, lk.sourceDcCode, lk.targetDcCode, lk.sourcePortLabel, lk.targetPortLabel, lk.categoryLabel, lk.bondingGroup].join(" ").toLowerCase();
      if (hay.indexOf(fSearch) === -1) return false;
    }
    return true;
  });

  var externalNodes = Object.keys(extNodeMap).map(function(k) { return extNodeMap[k]; }).sort(function(a, b) {
    return b.linkCount - a.linkCount || a.label.localeCompare(b.label);
  });

  var dcsOut = Object.keys(dcSummaryMap).map(function(k) { return dcSummaryMap[k]; }).filter(function(d) {
    return d.switchCount > 0 || d.dcId !== "UNASSIGNED";
  }).sort(function(a, b) {
    return (a.geoZoneOrder || 50) - (b.geoZoneOrder || 50) ||
      (a.geoSubOrder || 50) - (b.geoSubOrder || 50) ||
      String(a.dcCode || "").localeCompare(String(b.dcCode || ""));
  });

  nodes.sort(function(a, b) {
    return (a.geoZoneOrder || 50) - (b.geoZoneOrder || 50) ||
      (a.geoSubOrder || 50) - (b.geoSubOrder || 50) ||
      String(a.dcCode || "").localeCompare(String(b.dcCode || "")) ||
      String(a.hostname || "").localeCompare(String(b.hostname || ""));
  });

  var totalCapGbps = 0;
  var totalLiveBps = 0;
  var healthyCnt = 0;
  var degradedCnt = 0;
  var downCnt = 0;
  var interDcCnt = 0;
  var intraDcCnt = 0;
  var ixpCnt = 0;
  var transitCnt = 0;
  var cdnCnt = 0;

  links.forEach(function(lk) {
    totalCapGbps += (lk.capacityMbps || 0) / 1000;
    totalLiveBps += (lk.peakBps || 0);
    if (lk.health === "down") downCnt++;
    else if (lk.health === "crit" || lk.health === "warn") degradedCnt++;
    else healthyCnt++;
    if (lk.isInterDc) interDcCnt++;
    else if (lk.isInternal) intraDcCnt++;
    if (lk.category === "IXP_PEERING") ixpCnt++;
    else if (lk.category === "UPSTREAM_TRANSIT") transitCnt++;
    else if (lk.category === "CONTENT_CDN") cdnCnt++;
  });

  filteredLinks.sort(function(a, b) {
    var rank = { down: 0, crit: 1, warn: 2, up: 3, standby: 4 };
    var rd = (rank[a.health] !== undefined ? rank[a.health] : 9) - (rank[b.health] !== undefined ? rank[b.health] : 9);
    if (rd !== 0) return rd;
    return b.utilizationPct - a.utilizationPct || b.peakBps - a.peakBps;
  });

  // Bangun Ringkasan & Audit Konsistensi MSTP Lintas Switch
  var mstpRegionMap = {};
  var mstpInstSummaryMap = {};
  var stpEnabledCount = 0;
  var mstpMultiInstCount = 0;
  var mstpAudits = [];

  nodes.forEach(function(n) {
    if (!n.mstp || !n.mstp.enabled) return;
    stpEnabledCount++;
    if ((n.mstp.instanceIds || []).length > 1 || clean_(n.mstp.regionName)) mstpMultiInstCount++;
    if (clean_(n.mstp.regionName) || clean_(n.mstp.digest)) {
      var rKey = (clean_(n.mstp.regionName) || "(Unnamed)") + "|rev:" + (n.mstp.revision || 0) + "|" + (clean_(n.mstp.digest) || "-");
      if (!mstpRegionMap[rKey]) {
        mstpRegionMap[rKey] = {
          key: rKey,
          regionName: clean_(n.mstp.regionName) || "(Tanpa Nama)",
          revision: Number(n.mstp.revision || 0),
          digest: clean_(n.mstp.digest),
          switchIds: [],
          hostnames: []
        };
      }
      mstpRegionMap[rKey].switchIds.push(n.switchId);
      mstpRegionMap[rKey].hostnames.push(n.hostname);
    }
    Object.keys(n.mstp.instances || {}).forEach(function(ik) {
      var ins = n.mstp.instances[ik];
      if (!mstpInstSummaryMap[ik]) {
        mstpInstSummaryMap[ik] = {
          instanceId: ins.instanceId,
          name: ins.name,
          vlansSet: {},
          rootSwitchIds: [],
          rootHostnames: [],
          switchCount: 0,
          forwardingLinks: 0,
          blockedLinks: 0
        };
      }
      var bucket = mstpInstSummaryMap[ik];
      bucket.switchCount++;
      if (ins.vlans && ins.vlans !== "default") bucket.vlansSet[ins.vlans] = true;
      if (ins.isRoot) {
        bucket.rootSwitchIds.push(n.switchId);
        bucket.rootHostnames.push(n.hostname);
      }
    });
  });

  links.forEach(function(lk) {
    if (!lk.isInternal || !lk.mstpByInstance) return;
    Object.keys(lk.mstpByInstance).forEach(function(ik) {
      var st = lk.mstpByInstance[ik];
      var b = mstpInstSummaryMap[ik];
      if (!b || !st) return;
      if (st.effectiveState === "forwarding") b.forwardingLinks++;
      else if (st.effectiveState === "blocked") b.blockedLinks++;
    });
  });

  var availableInstances = Object.keys(mstpInstSummaryMap).map(function(ik) {
    var b = mstpInstSummaryMap[ik];
    var vList = Object.keys(b.vlansSet);
    return {
      instanceId: b.instanceId,
      name: b.name,
      vlans: vList.length ? vList.join("; ") : (b.instanceId === 0 ? "Default / Unmapped VLANs" : ""),
      rootSwitchIds: b.rootSwitchIds,
      rootHostnames: b.rootHostnames,
      switchCount: b.switchCount,
      forwardingLinks: b.forwardingLinks,
      blockedLinks: b.blockedLinks
    };
  }).filter(function(inst) {
    // Selalu tampilkan CIST (0); untuk MSTI > 0 hanya tampilkan bila benar-benar terpakai (punya VLAN atau link STP aktif)
    return inst.instanceId === 0 || Boolean(inst.vlans) || inst.forwardingLinks > 0 || inst.blockedLinks > 0;
  }).sort(function(a, b) { return a.instanceId - b.instanceId; });

  var regionsList = Object.keys(mstpRegionMap).map(function(k) { return mstpRegionMap[k]; });
  if (regionsList.length > 1) {
    mstpAudits.push({
      severity: "WARNING",
      code: "REGION_MISMATCH",
      title: "Perbedaan MST Region / Revision / Digest Terdeteksi (" + regionsList.length + " Region)",
      detail: regionsList.map(function(r) { return r.regionName + " rev " + r.revision + " (" + r.hostnames.join(", ") + ")"; }).join(" vs "),
      switchIds: regionsList.reduce(function(acc, r) { return acc.concat(r.switchIds); }, [])
    });
  }
  availableInstances.forEach(function(inst) {
    if (inst.rootSwitchIds.length > 1) {
      mstpAudits.push({
        severity: "WARNING",
        code: "SPLIT_ROOT",
        title: inst.name + " Memiliki " + inst.rootSwitchIds.length + " Root Bridge Berbeda",
        detail: "Root Bridge: " + inst.rootHostnames.join(", ") + ". Periksa apakah jaringan terpisah menjadi beberapa domain L2 atau terjadi split-region MSTP.",
        switchIds: inst.rootSwitchIds
      });
    }
    inst.rootSwitchIds.forEach(function(rSwId) {
      var rNode = nodeById[rSwId];
      if (!rNode || !rNode.mstp || !rNode.mstp.instances) return;
      var rIns = rNode.mstp.instances[String(inst.instanceId)];
      if (rNode.tier === "access" || (rIns && rIns.bridgePriority >= 32768 && nodes.length >= 3)) {
        mstpAudits.push({
          severity: "WARNING",
          code: "SUBOPTIMAL_ROOT",
          title: "Root Bridge " + inst.name + " Kurang Ideal: " + rNode.hostname,
          detail: rNode.hostname + " bertipe " + rNode.tier.toUpperCase() + " dengan Bridge Priority " + (rIns ? rIns.bridgePriority : 32768) + ". Disarankan set priority 4096/8192 pada Core Switch.",
          switchIds: [rSwId]
        });
      }
    });
  });

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalDataCenters: dcsOut.length,
      totalSwitches: nodes.length,
      snmpConnectedSwitches: nodes.filter(function(n) { return n.snmpState === "connected"; }).length,
      stpEnabledSwitches: stpEnabledCount,
      mstpMultiInstanceSwitches: mstpMultiInstCount,
      totalLinks: links.length,
      interDcLinks: interDcCnt,
      intraDcLinks: intraDcCnt,
      ixpLinks: ixpCnt,
      transitLinks: transitCnt,
      cdnLinks: cdnCnt,
      healthyLinks: healthyCnt,
      degradedLinks: degradedCnt,
      downLinks: downCnt,
      totalBackboneCapacityGbps: Math.round(totalCapGbps * 10) / 10,
      totalLiveTrafficBps: totalLiveBps
    },
    mstpOverview: {
      stpEnabledSwitches: stpEnabledCount,
      mstpMultiInstanceSwitches: mstpMultiInstCount,
      availableInstances: availableInstances,
      regions: regionsList,
      audits: mstpAudits
    },
    dataCenters: dcsOut,
    nodes: nodes,
    externalNodes: externalNodes,
    links: filteredLinks
  };
}

function apiGetNetworkTopology(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  return buildNetworkTopologyInternal_(auth, options || {});
}

/******************************************************
 * MSTP & VLAN PATH TRACER + FAILOVER SIMULATOR
 ******************************************************/

function resolveSwitchMstiForVlan_(mstpObj, vlanNum) {
  if (!mstpObj || !mstpObj.instances || !vlanNum) return 0;
  var keys = Object.keys(mstpObj.instances);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (String(k) === "0") continue;
    var ins = mstpObj.instances[k];
    if (ins && clean_(ins.vlans) && vlanSpecContainsId_(ins.vlans, vlanNum)) {
      return parseInt(k, 10) || 0;
    }
  }
  return 0;
}

function checkPortSideCarriesVlan_(swId, portIds, logicalLagId, portMap, telBySw, swVlanPolicyMap, vlanNum) {
  var tel = telBySw[swId] || {};
  var pMetrics = (tel.ports && typeof tel.ports === "object") ? tel.ports : {};
  var checkList = [];
  if (logicalLagId) checkList.push(logicalLagId);
  (portIds || []).forEach(function(pid) { if (pid && checkList.indexOf(pid) === -1) checkList.push(pid); });

  var fdbMacs = [];
  var seenMac = {};
  var explicitHit = "";
  var hasExplicitPortVlanData = false;

  for (var i = 0; i < checkList.length; i++) {
    var pid = checkList[i];
    var pObj = portMap[pid] || null;
    var pm = pMetrics[pid] || null;
    if (pm) {
      if (Array.isArray(pm.macList)) {
        pm.macList.forEach(function(mc) {
          var mVlan = parseInt(clean_(mc && mc.vlan), 10);
          var mAddr = clean_(mc && mc.mac);
          if (mVlan === vlanNum && mAddr && !seenMac[mAddr]) {
            seenMac[mAddr] = true;
            fdbMacs.push(mAddr);
          }
        });
      }
      if (pm.isBulkVlanAll) {
        hasExplicitPortVlanData = true;
        if (!explicitHit) explicitHit = "vlan_all";
      } else {
        var hasLists = (Array.isArray(pm.allowedVlans) && pm.allowedVlans.length > 0) ||
          (Array.isArray(pm.taggedVlans) && pm.taggedVlans.length > 0) ||
          (Array.isArray(pm.untaggedVlans) && pm.untaggedVlans.length > 0) ||
          !!clean_(pm.allowedVlanRanges) ||
          !!clean_(pm.pvid) ||
          !!clean_(pm.vlan);
        if (hasLists) {
          hasExplicitPortVlanData = true;
          var inAllowed = (Array.isArray(pm.allowedVlans) && pm.allowedVlans.some(function(v) { return parseInt(v, 10) === vlanNum; })) ||
            (Array.isArray(pm.taggedVlans) && pm.taggedVlans.some(function(v) { return parseInt(v, 10) === vlanNum; })) ||
            (Array.isArray(pm.untaggedVlans) && pm.untaggedVlans.some(function(v) { return parseInt(v, 10) === vlanNum; })) ||
            (clean_(pm.allowedVlanRanges) && vlanSpecContainsId_(pm.allowedVlanRanges, vlanNum)) ||
            (clean_(pm.pvid) && parseInt(clean_(pm.pvid), 10) === vlanNum) ||
            (clean_(pm.vlan) && parseInt(clean_(pm.vlan), 10) === vlanNum);
          if (inAllowed) explicitHit = "snmp_trunk";
        }
      }
    }
    if (!explicitHit && pObj && clean_(pObj.NOTES)) {
      var nVlanM = clean_(pObj.NOTES).match(/\b(?:trunk|access|hybrid|allowed)?\s*vlans?[:\s]+([0-9,\-\s]+)/i);
      if (nVlanM && vlanSpecContainsId_(nVlanM[1], vlanNum)) {
        hasExplicitPortVlanData = true;
        explicitHit = "port_notes";
      }
    }
  }

  if (fdbMacs.length > 0 && !explicitHit) explicitHit = "fdb_confirmed";
  if (explicitHit) {
    return { carries: true, mode: explicitHit, fdbMacs: fdbMacs };
  }
  // Fallback when switch has VLAN policy in MASTER_VLAN but port didn't expose Q-BRIDGE egress table
  if (!hasExplicitPortVlanData && swVlanPolicyMap[swId] && swVlanPolicyMap[swId][vlanNum]) {
    return { carries: true, mode: "switch_policy_inferred", fdbMacs: fdbMacs };
  }
  return { carries: false, mode: hasExplicitPortVlanData ? "pruned" : "unknown", fdbMacs: fdbMacs };
}

function traceVlanMstpPathInternal_(auth, options) {
  options = options || {};
  var topo = buildNetworkTopologyInternal_(auth, { dcId: clean_(options.dcId) });
  var maps = buildMasterMaps_();
  var allSwitches = readObjects_(DB.SWITCH) || [];
  var allPorts = readObjects_(DB.PORT) || [];
  var allVlans = readObjects_(DB.VLAN) || [];
  var allConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && ["active", "pending"].indexOf(clean_(c.CONNECTION_STATUS).toLowerCase()) !== -1;
  });
  var allCusts = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var custById = {};
  allCusts.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var telBySw = {};
  allSwitches.forEach(function(sw) {
    telBySw[clean_(sw.SWITCH_ID)] = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {}) || {};
  });
  var swVlanPolicyMap = {};
  allVlans.forEach(function(v) {
    var sid = clean_(v.SWITCH_ID);
    var vid = parseInt(clean_(v.VLAN_ID), 10);
    if (!sid || !vid) return;
    if (!swVlanPolicyMap[sid]) swVlanPolicyMap[sid] = {};
    swVlanPolicyMap[sid][vid] = clean_(v.VLAN_NAME) || ("VLAN " + vid);
  });

  var rawQuery = clean_(options.query || options.vlanId);
  var vlanNum = null;
  var matchedCustomer = null;
  var candidateVlans = [];

  if (rawQuery) {
    var numOnly = rawQuery.replace(/^vlan\s*/i, "").trim();
    if (/^\d{1,4}$/.test(numOnly)) {
      var parsedV = parseInt(numOnly, 10);
      if (parsedV >= 1 && parsedV <= 4094) vlanNum = parsedV;
    } else {
      // Cari pelanggan berdasarkan nama / perusahaan / ID Pelanggan -> ambil VLAN aktifnya
      var qLow = rawQuery.toLowerCase();
      var matchedCusts = allCusts.filter(function(c) {
        return [c.CUSTOMER_NAME, c.COMPANY_NAME, c.CUSTOMER_ID, c.ID_PELANGGAN].join(" ").toLowerCase().indexOf(qLow) !== -1;
      });
      var matchedCustSet = {};
      matchedCusts.forEach(function(c) { matchedCustSet[clean_(c.CUSTOMER_ID)] = c; });
      var custConns = allConns.filter(function(cn) { return !!matchedCustSet[clean_(cn.CUSTOMER_ID)]; });
      var seenCand = {};
      custConns.forEach(function(cn) {
        var cObj = matchedCustSet[clean_(cn.CUSTOMER_ID)];
        var vToks = [clean_(cn.VLAN_ID), clean_(cn.ALLOWED_VLANS)].join(",").split(/[^0-9]+/).filter(Boolean);
        vToks.forEach(function(vt) {
          var vn = parseInt(vt, 10);
          if (vn >= 2 && vn <= 4094 && !seenCand[vn]) {
            seenCand[vn] = true;
            candidateVlans.push({
              vlanId: vn,
              customerId: clean_(cn.CUSTOMER_ID),
              customerName: clean_(cObj && (cObj.COMPANY_NAME || cObj.CUSTOMER_NAME)) || clean_(cn.CUSTOMER_ID)
            });
          }
        });
      });
      if (candidateVlans.length > 0) {
        vlanNum = candidateVlans[0].vlanId;
        matchedCustomer = { customerId: candidateVlans[0].customerId, customerName: candidateVlans[0].customerName };
      } else {
        // Cari juga pada deskripsi port (NOTES / ifAlias) jika pelanggan belum punya record INTERKONEKSI
        for (var pi = 0; pi < allPorts.length; pi++) {
          var pt = allPorts[pi];
          var pm = (telBySw[clean_(pt.SWITCH_ID)] && telBySw[clean_(pt.SWITCH_ID)].ports) ? telBySw[clean_(pt.SWITCH_ID)].ports[clean_(pt.PORT_ID)] : null;
          var descHay = [pt.NOTES, pt.UPLINK_TARGET, pm && pm.ifAlias].join(" ").toLowerCase();
          if (descHay.indexOf(qLow) !== -1) {
            var pVlan = (pm && (pm.pvid || pm.vlan)) ? parseInt(pm.pvid || pm.vlan, 10) : null;
            if (!pVlan && pm && Array.isArray(pm.untaggedVlans) && pm.untaggedVlans.length === 1) pVlan = parseInt(pm.untaggedVlans[0], 10);
            if (!pVlan && pm && Array.isArray(pm.allowedVlans) && pm.allowedVlans.length === 1) pVlan = parseInt(pm.allowedVlans[0], 10);
            if (pVlan && pVlan >= 2 && pVlan <= 4094) {
              vlanNum = pVlan;
              matchedCustomer = { customerId: "", customerName: clean_(pm && pm.ifAlias) || clean_(pt.NOTES) };
              break;
            }
          }
        }
      }
    }
  }

  var failedLinkId = clean_(options.failedLinkId);
  var requestedInst = (options.instanceId !== undefined && options.instanceId !== null && clean_(options.instanceId) !== "")
    ? parseInt(options.instanceId, 10)
    : null;
  var traceMode = vlanNum ? "vlan" : "mstp_instance";

  // Determine effective MST instance ID per switch
  var nodeInstMap = {};
  var resolvedInstanceId = (requestedInst !== null && !isNaN(requestedInst)) ? requestedInst : 0;
  var instVotes = {};
  topo.nodes.forEach(function(n) {
    var instId = traceMode === "vlan"
      ? resolveSwitchMstiForVlan_(telBySw[n.switchId] && telBySw[n.switchId].mstp, vlanNum)
      : resolvedInstanceId;
    nodeInstMap[n.switchId] = instId;
    instVotes[instId] = (instVotes[instId] || 0) + 1;
  });
  if (traceMode === "vlan") {
    var bestInst = 0;
    var bestVotes = 0;
    Object.keys(instVotes).forEach(function(k) {
      var ki = parseInt(k, 10);
      if (ki > 0 && instVotes[k] >= bestVotes) {
        bestInst = ki;
        bestVotes = instVotes[k];
      }
    });
    resolvedInstanceId = bestVotes > 0 ? bestInst : 0;
  }

  // Find endpoints & FDB live MAC hops when tracing a specific VLAN
  var endpoints = [];
  var endpointSwitchIds = {};
  var fdbHops = [];
  var fdbSwitchIds = {};
  if (traceMode === "vlan") {
    allConns.forEach(function(cn) {
      var matchV = vlanSpecContainsId_(cn.VLAN_ID, vlanNum) || vlanSpecContainsId_(cn.ALLOWED_VLANS, vlanNum) || parseInt(clean_(cn.NATIVE_VLAN), 10) === vlanNum;
      if (!matchV) return;
      var sw = maps.switchMap[clean_(cn.SWITCH_ID)];
      var pt = maps.portMap[clean_(cn.PORT_ID)];
      var dc = maps.dcMap[clean_(cn.DATA_CENTER_ID)];
      var cu = custById[clean_(cn.CUSTOMER_ID)];
      if (!sw) return;
      endpointSwitchIds[clean_(sw.SWITCH_ID)] = true;
      endpoints.push({
        switchId: clean_(sw.SWITCH_ID),
        hostname: clean_(sw.HOSTNAME),
        dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
        portId: pt ? clean_(pt.PORT_ID) : clean_(cn.PORT_ID),
        portName: pt ? clean_(pt.PORT_NAME) : "",
        operStatus: pt ? clean_(pt.OPERATIONAL_STATUS) : "",
        vlanMode: clean_(cn.VLAN_MODE) || "Access",
        customerId: clean_(cn.CUSTOMER_ID),
        customerName: clean_(cu && (cu.COMPANY_NAME || cu.CUSTOMER_NAME)) || clean_(cn.CUSTOMER_ID),
        source: "interconnection"
      });
    });

    // Scan SNMP FDB MAC list & Access ports for live confirmation on this VLAN
    allPorts.forEach(function(pt) {
      var swId = clean_(pt.SWITCH_ID);
      var pid = clean_(pt.PORT_ID);
      var sw = maps.switchMap[swId];
      if (!sw) return;
      var pm = (telBySw[swId] && telBySw[swId].ports) ? telBySw[swId].ports[pid] : null;
      if (!pm) return;
      if (Array.isArray(pm.macList)) {
        var matchingMacs = [];
        pm.macList.forEach(function(mc) {
          if (parseInt(clean_(mc && mc.vlan), 10) === vlanNum && clean_(mc && mc.mac)) {
            matchingMacs.push(clean_(mc.mac));
          }
        });
        if (matchingMacs.length > 0) {
          fdbSwitchIds[swId] = true;
          fdbHops.push({
            switchId: swId,
            hostname: clean_(sw.HOSTNAME),
            portId: pid,
            portName: clean_(pt.PORT_NAME),
            macCount: matchingMacs.length,
            sampleMacs: matchingMacs.slice(0, 5)
          });
        }
      }
      // Access/non-uplink port carrying this VLAN even without INTERKONEKSI record
      var pmCarriesAccessVlan = (parseInt(clean_(pm.pvid || pm.vlan), 10) === vlanNum) ||
        (Array.isArray(pm.untaggedVlans) && pm.untaggedVlans.some(function(v) { return parseInt(v, 10) === vlanNum; })) ||
        (!pm.isBulkVlanAll && Array.isArray(pm.allowedVlans) && pm.allowedVlans.length <= 20 && pm.allowedVlans.some(function(v) { return parseInt(v, 10) === vlanNum; }));
      if (!isBondingPortRow_(pt) && normalizePortRole_(pt.PORT_ROLE) !== "Uplink" &&
          pmCarriesAccessVlan && !endpoints.some(function(e) { return e.portId === pid; })) {
        var rk = maps.rackMap[clean_(sw.RACK_ID)];
        var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
        endpointSwitchIds[swId] = true;
        endpoints.push({
          switchId: swId,
          hostname: clean_(sw.HOSTNAME),
          dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          portId: pid,
          portName: clean_(pt.PORT_NAME),
          operStatus: clean_(pt.OPERATIONAL_STATUS),
          vlanMode: "Access",
          customerId: "",
          customerName: clean_(pm.ifAlias || pt.NOTES) || "Port Akses SNMP",
          source: "snmp_access_port"
        });
      }
    });
  }

  // Classify every internal link under the active trace mode
  var linkStates = {};
  var activeAdj = {};
  var activeNodeIds = {};
  var blockedLinks = [];
  var mismatchLinks = [];
  var activeForwardLinks = [];
  var failedLinkObj = null;

  (topo.links || []).forEach(function(lk) {
    if (!lk.isInternal) {
      linkStates[lk.linkId] = { status: "external", carriesVlan: false, mstpState: null };
      return;
    }
    var srcInst = nodeInstMap[lk.sourceId];
    var dstInst = nodeInstMap[lk.targetId];
    var preferredInst = (srcInst !== undefined && srcInst > 0)
      ? srcInst
      : ((dstInst !== undefined && dstInst > 0) ? dstInst : resolvedInstanceId);
    var instKey = String(preferredInst !== undefined ? preferredInst : resolvedInstanceId);
    var mstpInfo = (lk.mstpByInstance && (lk.mstpByInstance[instKey] || lk.mstpByInstance[String(resolvedInstanceId)] || lk.mstpByInstance["0"])) || null;
    var isSimulatedFailed = !!(failedLinkId && lk.linkId === failedLinkId);
    if (isSimulatedFailed) failedLinkObj = lk;

    if (traceMode === "mstp_instance") {
      var st = "active_forward";
      if (isSimulatedFailed || lk.health === "down") st = "link_down";
      else if (mstpInfo && mstpInfo.effectiveState === "blocked") st = "mstp_blocked";
      else if (mstpInfo && mstpInfo.effectiveState === "disabled") st = "link_down";

      linkStates[lk.linkId] = {
        status: st,
        carriesVlan: true,
        mstpState: mstpInfo,
        isSimulatedFailed: isSimulatedFailed
      };
      activeNodeIds[lk.sourceId] = true;
      activeNodeIds[lk.targetId] = true;
      if (st === "active_forward") {
        activeForwardLinks.push(lk);
        if (!activeAdj[lk.sourceId]) activeAdj[lk.sourceId] = [];
        if (!activeAdj[lk.targetId]) activeAdj[lk.targetId] = [];
        activeAdj[lk.sourceId].push({ to: lk.targetId, link: lk });
        activeAdj[lk.targetId].push({ to: lk.sourceId, link: lk });
      } else if (st === "mstp_blocked") {
        blockedLinks.push(lk);
      }
      return;
    }

    // VLAN trace mode
    var srcCheck = checkPortSideCarriesVlan_(lk.sourceId, lk.sourceMemberIds, lk.sourceLogicalLagId, maps.portMap, telBySw, swVlanPolicyMap, vlanNum);
    var dstCheck = lk.bidirectional
      ? checkPortSideCarriesVlan_(lk.targetId, lk.targetMemberIds, lk.targetLogicalLagId, maps.portMap, telBySw, swVlanPolicyMap, vlanNum)
      : { carries: srcCheck.carries, mode: srcCheck.carries ? "inferred_peer" : "unknown", fdbMacs: [] };

    var status = "not_carried";
    if (srcCheck.carries && dstCheck.carries) {
      if (isSimulatedFailed || lk.health === "down") status = "link_down";
      else if (mstpInfo && mstpInfo.effectiveState === "blocked") status = "mstp_blocked";
      else status = "active_forward";
    } else if (srcCheck.carries !== dstCheck.carries) {
      status = "vlan_mismatch";
      mismatchLinks.push(lk);
    }

    linkStates[lk.linkId] = {
      status: status,
      carriesVlan: srcCheck.carries || dstCheck.carries,
      srcVlanMode: srcCheck.mode,
      dstVlanMode: dstCheck.mode,
      fdbConfirmed: (srcCheck.fdbMacs.length + dstCheck.fdbMacs.length) > 0,
      mstpState: mstpInfo,
      isSimulatedFailed: isSimulatedFailed
    };

    if (status !== "not_carried") {
      activeNodeIds[lk.sourceId] = true;
      activeNodeIds[lk.targetId] = true;
    }
    if (status === "active_forward") {
      activeForwardLinks.push(lk);
      if (!activeAdj[lk.sourceId]) activeAdj[lk.sourceId] = [];
      if (!activeAdj[lk.targetId]) activeAdj[lk.targetId] = [];
      activeAdj[lk.sourceId].push({ to: lk.targetId, link: lk });
      activeAdj[lk.targetId].push({ to: lk.sourceId, link: lk });
    } else if (status === "mstp_blocked") {
      blockedLinks.push(lk);
    }
  });

  // Also include endpoint & FDB switches in activeNodeIds
  Object.keys(endpointSwitchIds).forEach(function(sid) { activeNodeIds[sid] = true; });
  Object.keys(fdbSwitchIds).forEach(function(sid) { activeNodeIds[sid] = true; });

  // Failover Simulation: if failedLinkId was cut, find which blocked (Alternate) link restores connectivity!
  var failoverRerouteLinkIds = [];
  if (failedLinkObj) {
    // Compute connected components on remaining activeAdj
    var compOf = {};
    var compId = 0;
    Object.keys(activeNodeIds).forEach(function(startId) {
      if (compOf[startId]) return;
      compId++;
      var q = [startId];
      compOf[startId] = compId;
      while (q.length) {
        var cur = q.shift();
        (activeAdj[cur] || []).forEach(function(edge) {
          if (!compOf[edge.to]) {
            compOf[edge.to] = compId;
            q.push(edge.to);
          }
        });
      }
    });
    // Any blocked link bridging two different components will unblock during MSTP reconvergence!
    var mergedComps = {};
    var findRootComp = function(c) {
      while (mergedComps[c]) c = mergedComps[c];
      return c;
    };
    blockedLinks.forEach(function(blkLk) {
      var cA = findRootComp(compOf[blkLk.sourceId]);
      var cB = findRootComp(compOf[blkLk.targetId]);
      if (cA && cB && cA !== cB) {
        failoverRerouteLinkIds.push(blkLk.linkId);
        linkStates[blkLk.linkId].status = "failover_reroute";
        mergedComps[cB] = cA;
      }
    });
  }

  // Compute Hop-by-Hop ordered paths (from Root Bridge or first Endpoint Switch)
  var rootNodeIds = [];
  topo.nodes.forEach(function(n) {
    if (!n.mstp || !n.mstp.instances) return;
    var ins = n.mstp.instances[String(resolvedInstanceId)] || n.mstp.instances["0"];
    if (ins && ins.isRoot) rootNodeIds.push(n.switchId);
  });

  var nodeMap = {};
  topo.nodes.forEach(function(n) { nodeMap[n.switchId] = n; });
  var bfsStart = (rootNodeIds.find(function(rid) { return !!activeNodeIds[rid]; })) ||
    Object.keys(endpointSwitchIds)[0] ||
    Object.keys(activeNodeIds)[0] || "";

  var hopSteps = [];
  if (bfsStart) {
    var visited = {};
    visited[bfsStart] = true;
    var queue = [{ id: bfsStart, depth: 0 }];
    while (queue.length) {
      var item = queue.shift();
      (activeAdj[item.id] || []).forEach(function(edge) {
        if (visited[edge.to]) return;
        visited[edge.to] = true;
        var fromN = nodeMap[item.id];
        var toN = nodeMap[edge.to];
        var ls = linkStates[edge.link.linkId] || {};
        var isSrc = edge.link.sourceId === item.id;
        hopSteps.push({
          hop: hopSteps.length + 1,
          depth: item.depth + 1,
          linkId: edge.link.linkId,
          fromSwitchId: item.id,
          fromHostname: fromN ? fromN.hostname : item.id,
          fromDcCode: fromN ? fromN.dcCode : "",
          fromPort: isSrc ? edge.link.sourcePortLabel : edge.link.targetPortLabel,
          toSwitchId: edge.to,
          toHostname: toN ? toN.hostname : edge.to,
          toDcCode: toN ? toN.dcCode : "",
          toPort: isSrc ? edge.link.targetPortLabel : edge.link.sourcePortLabel,
          capacityLabel: edge.link.capacityLabel,
          peakBps: edge.link.peakBps,
          mstpRoleFrom: ls.mstpState ? (isSrc ? ls.mstpState.srcRole : ls.mstpState.dstRole) : "",
          mstpRoleTo: ls.mstpState ? (isSrc ? ls.mstpState.dstRole : ls.mstpState.srcRole) : "",
          fdbConfirmed: !!ls.fdbConfirmed
        });
        queue.push({ id: edge.to, depth: item.depth + 1 });
      });
    }
  }

  var traceAudits = [];
  if (mismatchLinks.length > 0) {
    traceAudits.push({
      severity: "CRITICAL",
      code: "VLAN_BLACKHOLE",
      title: "VLAN " + vlanNum + " Tidak Sinkron (Pruning Mismatch) di " + mismatchLinks.length + " Link",
      detail: mismatchLinks.map(function(lk) { return lk.sourceHostname + " ↔ " + lk.targetLabel + " (" + lk.sourcePortLabel + ")"; }).join("; ")
    });
  }
  if (failedLinkObj) {
    if (failoverRerouteLinkIds.length > 0) {
      traceAudits.push({
        severity: "INFO",
        code: "FAILOVER_READY",
        title: "Simulasi Failover Berhasil: " + failoverRerouteLinkIds.length + " Jalur Alternate Siap Mengambil Alih",
        detail: "Jika " + failedLinkObj.sourceHostname + " ↔ " + failedLinkObj.targetLabel + " putus, MSTP membuka jalur backup (" + failoverRerouteLinkIds.join(", ") + ")."
      });
    } else {
      traceAudits.push({
        severity: "CRITICAL",
        code: "FAILOVER_SPOF",
        title: "Single Point of Failure: Tidak Ada Jalur Backup MSTP!",
        detail: "Jika " + failedLinkObj.sourceHostname + " ↔ " + failedLinkObj.targetLabel + " putus, tidak ada link Alternate/Blocked yang bisa menyambungkan ulang jalur."
      });
    }
  } else if (traceMode === "vlan" && activeForwardLinks.length > 0 && blockedLinks.length === 0) {
    traceAudits.push({
      severity: "INFO",
      code: "NO_BACKUP_PATH",
      title: "Jalur VLAN " + vlanNum + " Tidak Memiliki Link Backup MSTP (Linear / Non-Ring)",
      detail: "Ditemukan " + activeForwardLinks.length + " link aktif Forwarding tanpa jalur Alternate/Blocked cadangan."
    });
  }
  if (topo.mstpOverview && topo.mstpOverview.stpEnabledSwitches === 0) {
    traceAudits.push({
      severity: "INFO",
      code: "NO_STP_TELEMETRY",
      title: "Telemetri MSTP Belum Tersinkron — Klik ↻ SNMP pada Switch",
      detail: "Jalur VLAN tetap dipetakan dari LLDP/LAG & VLAN port; jalankan sinkronisasi SNMP agar Root Bridge & status Forwarding/Blocking tampil real-time."
    });
  }

  return {
    success: true,
    mode: traceMode,
    query: rawQuery,
    vlanId: vlanNum,
    vlanName: vlanNum ? (Object.keys(swVlanPolicyMap).map(function(s) { return swVlanPolicyMap[s][vlanNum]; }).find(Boolean) || ("VLAN " + vlanNum)) : "",
    matchedCustomer: matchedCustomer,
    candidateVlans: candidateVlans,
    instanceId: resolvedInstanceId,
    instanceName: resolvedInstanceId === 0 ? "CIST (Instance 0)" : ("MSTI " + resolvedInstanceId),
    rootSwitchIds: rootNodeIds,
    activeNodeIds: Object.keys(activeNodeIds),
    endpointSwitchIds: Object.keys(endpointSwitchIds),
    fdbSwitchIds: Object.keys(fdbSwitchIds),
    endpoints: endpoints,
    fdbHops: fdbHops,
    linkStates: linkStates,
    hopSteps: hopSteps,
    failedLinkId: failedLinkId,
    failoverRerouteLinkIds: failoverRerouteLinkIds,
    summary: {
      activeNodes: Object.keys(activeNodeIds).length,
      activeForwardLinks: activeForwardLinks.length,
      blockedBackupLinks: blockedLinks.length,
      mismatchLinks: mismatchLinks.length,
      endpointsCount: endpoints.length,
      fdbConfirmedNodes: Object.keys(fdbSwitchIds).length
    },
    audits: traceAudits.concat((topo.mstpOverview && topo.mstpOverview.audits) || [])
  };
}

function apiTraceVlanMstpPath(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  return traceVlanMstpPathInternal_(auth, options || {});
}

function apiGetTopologyManualLinks(sessionToken) {
  requireAuth_(sessionToken, "interconnection:view");
  var sMap = getSettingsMap_();
  var list = parseJsonSafe_(sMap.TOPOLOGY_MANUAL_LINKS_JSON || "[]", []);
  return { success: true, items: Array.isArray(list) ? list : [] };
}

function apiSaveTopologyManualLink(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload && typeof payload === "object" ? payload : {};
  var srcSwId = clean_(payload.sourceSwitchId);
  var dstSwId = clean_(payload.targetSwitchId);
  if (!srcSwId || !dstSwId) throw new Error("Switch asal dan switch tujuan wajib dipilih.");
  if (srcSwId === dstSwId) throw new Error("Switch asal dan tujuan tidak boleh sama.");
  var srcSw = findById_(DB.SWITCH, "SWITCH_ID", srcSwId);
  var dstSw = findById_(DB.SWITCH, "SWITCH_ID", dstSwId);
  if (!srcSw || !dstSw) throw new Error("Switch asal atau tujuan tidak ditemukan.");

  var capMbps = parseInt(payload.capacityMbps, 10);
  if (isNaN(capMbps) || capMbps <= 0) capMbps = 10000;
  var srcPortId = clean_(payload.sourcePortId);
  var dstPortId = clean_(payload.targetPortId);
  var srcPortObj = srcPortId ? findById_(DB.PORT, "PORT_ID", srcPortId) : null;
  var dstPortObj = dstPortId ? findById_(DB.PORT, "PORT_ID", dstPortId) : null;

  return withLock_(function() {
    var sMap = getSettingsMap_();
    var list = parseJsonSafe_(sMap.TOPOLOGY_MANUAL_LINKS_JSON || "[]", []);
    if (!Array.isArray(list)) list = [];
    var id = clean_(payload.id) || ("TML-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 5).toUpperCase());
    var rec = {
      id: id,
      sourceSwitchId: srcSwId,
      sourcePortId: srcPortObj ? clean_(srcPortObj.PORT_ID) : "",
      sourcePortLabel: clean_(payload.sourcePortLabel) || (srcPortObj ? clean_(srcPortObj.PORT_NAME) : ""),
      targetSwitchId: dstSwId,
      targetPortId: dstPortObj ? clean_(dstPortObj.PORT_ID) : "",
      targetPortLabel: clean_(payload.targetPortLabel) || (dstPortObj ? clean_(dstPortObj.PORT_NAME) : ""),
      capacityMbps: capMbps,
      linkType: clean_(payload.linkType) || "Metro / DWDM",
      carrierNotes: clean_(payload.carrierNotes),
      updatedBy: auth.actor,
      updatedAt: new Date().toISOString()
    };
    var idx = list.findIndex(function(x) { return x && clean_(x.id) === id; });
    if (idx >= 0) list[idx] = rec;
    else list.push(rec);
    upsertSetting_("TOPOLOGY_MANUAL_LINKS_JSON", JSON.stringify(list), auth.actor);
    logAction_(auth.actor, idx >= 0 ? "UPDATE" : "CREATE", "INTERCONNECTION", id,
      "Menautkan link backbone manual " + srcSw.HOSTNAME + " <-> " + dstSw.HOSTNAME + " (" + capMbps + " Mbps" + (rec.carrierNotes ? (" · " + rec.carrierNotes) : "") + ").");
    return { success: true, item: rec, message: "Link backbone " + srcSw.HOSTNAME + " ↔ " + dstSw.HOSTNAME + " berhasil ditautkan ke Topology Map." };
  });
}

function apiDeleteTopologyManualLink(sessionToken, manualLinkId) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  var id = clean_(manualLinkId);
  if (!id) throw new Error("ID link manual wajib diisi.");
  return withLock_(function() {
    var sMap = getSettingsMap_();
    var list = parseJsonSafe_(sMap.TOPOLOGY_MANUAL_LINKS_JSON || "[]", []);
    if (!Array.isArray(list)) list = [];
    var next = list.filter(function(x) { return x && clean_(x.id) !== id; });
    if (next.length === list.length) throw new Error("Link backbone manual tidak ditemukan.");
    upsertSetting_("TOPOLOGY_MANUAL_LINKS_JSON", JSON.stringify(next), auth.actor);
    logAction_(auth.actor, "DELETE", "INTERCONNECTION", id, "Menghapus link backbone manual " + id + " dari Topology Map.");
    return { success: true, deletedId: id, message: "Link backbone manual berhasil dihapus." };
  });
}

/**
 * 3. CAPACITY PLANNING & EARLY WARNING ENGINE
 * Menganalisis kapasitas port Switch/DC, saturasi traffic Uplink/Backbone/IXP/Transit,
 * dan proyeksi kehabisan blok IPv4 IPAM beserta daftar peringatan dini yang dapat
 * langsung ditindaklanjuti dari Dashboard.
 */
function apiGetCapacityPlanning(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:view");
  options = options || {};

  var topo = buildNetworkTopologyInternal_(auth, {});
  var allPorts = readObjects_(DB.PORT) || [];
  var activeConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(cn) {
    return !isTrue_(cn.IS_DELETED) && ["active", "pending"].indexOf(clean_(cn.CONNECTION_STATUS).toLowerCase()) !== -1;
  });
  var connPortsSet = {};
  activeConns.forEach(function(cn) {
    if (clean_(cn.PORT_ID)) connPortsSet[clean_(cn.PORT_ID)] = true;
  });

  var portsBySw = {};
  allPorts.forEach(function(p) {
    if (isBondingPortRow_(p)) return;
    var swId = clean_(p.SWITCH_ID);
    if (!portsBySw[swId]) portsBySw[swId] = [];
    portsBySw[swId].push(p);
  });

  var alerts = [];
  var switchCapacity = [];
  var totalSwitchPorts = 0;
  var usedSwitchPorts = 0;

  topo.nodes.forEach(function(swNode) {
    var swPorts = portsBySw[swNode.switchId] || [];
    var isSnmpLive = swNode.snmpState === "connected";
    var totalP = swPorts.length;
    var usedP = 0;
    var clientUsedP = 0;
    var uplinkP = 0;

    swPorts.forEach(function(p) {
      var pid = clean_(p.PORT_ID);
      var op = clean_(p.OPERATIONAL_STATUS).toLowerCase();
      var isDown = ["down", "inactive", "faulty", "not present", "notpresent", "lowerlayerdown", "dormant", "shutdown", "disabled"].indexOf(op) !== -1;
      var hasConn = !!connPortsSet[pid];
      var isUpRole = normalizePortRole_(p.PORT_ROLE) === "Uplink";
      if (hasConn) clientUsedP++;
      if (isUpRole) uplinkP++;
      if (hasConn || (isUpRole && (clean_(p.UPLINK_TARGET) || !isDown)) || (isSnmpLive && !isDown)) {
        usedP++;
      }
    });

    totalSwitchPorts += totalP;
    usedSwitchPorts += usedP;
    var freeP = Math.max(0, totalP - usedP);
    var utilPct = totalP > 0 ? Math.round((usedP / totalP) * 1000) / 10 : 0;
    var level = "ok";
    if (totalP >= 4 && (utilPct >= 85 || (totalP >= 12 && freeP <= 2))) level = "critical";
    else if (totalP >= 4 && utilPct >= 75) level = "warning";

    switchCapacity.push({
      switchId: swNode.switchId,
      hostname: swNode.hostname,
      dcId: swNode.dcId,
      dcCode: swNode.dcCode,
      vendorModel: [swNode.vendor, swNode.model].filter(Boolean).join(" "),
      totalPorts: totalP,
      usedPorts: usedP,
      freePorts: freeP,
      clientPorts: clientUsedP,
      uplinkPorts: uplinkP,
      utilizationPct: utilPct,
      level: level
    });

    if (level === "critical" || level === "warning") {
      alerts.push({
        id: "CAP-SW-" + swNode.switchId,
        severity: level === "critical" ? "CRITICAL" : "WARNING",
        domain: "SWITCH_PORTS",
        title: "Kapasitas Port Switch Hampir Penuh: " + swNode.hostname,
        description: usedP + "/" + totalP + " port terpakai (" + utilPct + "%), tersisa " + freeP + " port kosong di " + swNode.dcCode + ".",
        metricPct: utilPct,
        actionType: "switch",
        switchId: swNode.switchId,
        dcId: swNode.dcId,
        buttonLabel: "Lihat Switch"
      });
    }
  });

  switchCapacity.sort(function(a, b) {
    return b.utilizationPct - a.utilizationPct || a.freePorts - b.freePorts;
  });

  // 2. Link & Bandwidth Capacity
  var linkCapacity = topo.links.map(function(lk) {
    var level = "ok";
    if (lk.health === "down" || lk.health === "crit" || lk.utilizationPct >= 80) level = "critical";
    else if (lk.health === "warn" || lk.utilizationPct >= 65) level = "warning";

    if (lk.health === "down") {
      alerts.push({
        id: "CAP-LNK-DOWN-" + lk.linkId,
        severity: "CRITICAL",
        domain: "LINK_HEALTH",
        title: "Link Infrastruktur Down: " + lk.sourceHostname + " → " + lk.targetLabel,
        description: "Port " + lk.sourcePortLabel + " (" + lk.categoryLabel + ") berstatus Down. Segera periksa link fisik / transceiver.",
        metricPct: 100,
        actionType: "port",
        switchId: lk.sourceId,
        portId: (lk.ports[0] && lk.ports[0].portId) || "",
        buttonLabel: "Cek Port"
      });
    } else if (lk.utilizationPct >= 65) {
      alerts.push({
        id: "CAP-LNK-BW-" + lk.linkId,
        severity: lk.utilizationPct >= 80 ? "CRITICAL" : "WARNING",
        domain: "BANDWIDTH",
        title: "Utilisasi Link Tinggi (" + lk.utilizationPct + "%): " + lk.sourceHostname + " → " + lk.targetLabel,
        description: "Peak " + formatBpsBackend_(lk.peakBps) + " dari kapasitas " + lk.capacityLabel + " (" + lk.categoryLabel + "). Pertimbangkan upgrade port / tambah member LAG.",
        metricPct: lk.utilizationPct,
        actionType: "port",
        switchId: lk.sourceId,
        portId: (lk.ports[0] && lk.ports[0].portId) || "",
        buttonLabel: "Inspeksi Link"
      });
    } else if (lk.opticStatus === "crit" || lk.opticStatus === "warn") {
      alerts.push({
        id: "CAP-OPT-" + lk.linkId,
        severity: lk.opticStatus === "crit" ? "CRITICAL" : "WARNING",
        domain: "OPTIC_HEALTH",
        title: "Redaman Optik Link " + (lk.opticStatus === "crit" ? "Kritis" : "Lemah") + ": " + lk.sourceHostname + " → " + lk.targetLabel,
        description: "Port " + lk.sourcePortLabel + (lk.worstRxDbm !== null ? (" mencatat Rx " + lk.worstRxDbm.toFixed(1) + " dBm") : "") + ".",
        metricPct: lk.opticStatus === "crit" ? 95 : 70,
        actionType: "port",
        switchId: lk.sourceId,
        portId: (lk.ports[0] && lk.ports[0].portId) || "",
        buttonLabel: "Cek Optik"
      });
    }

    return {
      linkId: lk.linkId,
      sourceId: lk.sourceId,
      sourceHostname: lk.sourceHostname,
      portId: (lk.ports[0] && lk.ports[0].portId) || "",
      sourcePortLabel: lk.sourcePortLabel,
      targetLabel: lk.targetLabel,
      category: lk.category,
      categoryLabel: lk.categoryLabel,
      capacityLabel: lk.capacityLabel,
      capacityMbps: lk.capacityMbps,
      inBps: lk.inBps,
      outBps: lk.outBps,
      peakBps: lk.peakBps,
      utilizationPct: lk.utilizationPct,
      health: lk.health,
      level: level
    };
  });

  linkCapacity.sort(function(a, b) {
    return b.utilizationPct - a.utilizationPct || b.peakBps - a.peakBps;
  });

  // 3. IPAM IPv4 Exhaustion & Zombie Reclaim Capacity
  var ipamPools = [];
  var ipamEntitySummary = [];
  var totalIpUsable = 0;
  var totalIpUsed = 0;
  var zombieCount = 0;
  var freeSlash29Total = 0;
  var freeSlash30Total = 0;

  if (auth.permissions["ipam:view"] && typeof computeSubnetUtilization_ === "function") {
    var hideCoreIpam = !auth.permissions["ipam:manage"] && !auth.permissions["sensitive:view_mgmt_ip"];
    var rawSubnets = readObjects_(DB.IPAM_SUBNETS).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var rawAddrs = readObjects_(DB.IPAM_ADDRESSES).filter(function(a) { return !isTrue_(a.IS_DELETED); });
    var cisIdx = typeof buildIpamCisCustomerIndex_ === "function" ? buildIpamCisCustomerIndex_() : { byId: {}, dcMap: {} };

    var entityAcc = {};
    rawSubnets.forEach(function(s) {
      if (hideCoreIpam && typeof isIpamCoreRestricted_ === "function" && isIpamCoreRestricted_(s, true)) return;
      if (Number(s.IP_VERSION) !== 4) return;
      var pLen = Number(s.PREFIX_LEN);
      var parsed = parseIpOrCidr_(s.CIDR);
      var entMeta = typeof inferIpamEntityAndTags_ === "function"
        ? inferIpamEntityAndTags_(parsed, s.VRF, s.ROLE, [s.SUBNET_NAME, s.NOTES].join(" "), s.OWNER_ENTITY, s.TENANT_ENTITY, s.TAGS)
        : { ownerEntity: clean_(s.OWNER_ENTITY) || "CIFO" };
      var ownerEnt = entMeta.ownerEntity || "CIFO";

      var util = computeSubnetUtilization_(s, rawSubnets, rawAddrs);
      var cust = cisIdx.byId ? cisIdx.byId[clean_(s.CUSTOMER_ID)] : null;
      if (cust && cust.isInactive && clean_(s.STATUS) !== "Free" && clean_(s.STATUS) !== "Available" && clean_(s.STATUS) !== "Deprecated") {
        zombieCount++;
      }

      // Hitung kapasitas pool di tingkat /21../24 atau block mandiri non-pelanggan (termasuk POP Pool /25-/29)
      var isPoolLevel = (pLen <= 24) || (!clean_(s.PARENT_SUBNET_ID) && !clean_(s.CUSTOMER_ID) && (pLen <= 29 || /pool|infrastructure/i.test(clean_(s.ROLE))));
      if (!isPoolLevel) return;

      if (pLen === 24 || !rawSubnets.some(function(other) {
        return other.SUBNET_ID !== s.SUBNET_ID && Number(other.IP_VERSION) === 4 && Number(other.PREFIX_LEN) === 24 &&
          clean_(other.PARENT_SUBNET_ID) === clean_(s.SUBNET_ID);
      })) {
        if (!entityAcc[ownerEnt]) entityAcc[ownerEnt] = { entity: ownerEnt, poolCount: 0, usable: 0, used: 0 };
        entityAcc[ownerEnt].poolCount++;
        entityAcc[ownerEnt].usable += (util.usableHosts || 0);
        entityAcc[ownerEnt].used += Math.min(util.usableHosts || 0, util.usedCount || 0);
        totalIpUsable += (util.usableHosts || 0);
        totalIpUsed += Math.min(util.usableHosts || 0, util.usedCount || 0);
      }

      var dcLbl = cisIdx.dcMap && cisIdx.dcMap[clean_(s.DC_ID)]
        ? clean_(cisIdx.dcMap[clean_(s.DC_ID)].DC_CODE || cisIdx.dcMap[clean_(s.DC_ID)].DC_NAME)
        : clean_(s.DC_ID);
      var level = util.utilizationPct >= 85 ? "critical" : (util.utilizationPct >= 75 ? "warning" : "ok");

      ipamPools.push({
        subnetId: clean_(s.SUBNET_ID),
        cidr: clean_(s.CIDR),
        subnetName: clean_(s.SUBNET_NAME),
        ownerEntity: ownerEnt,
        vrf: clean_(s.VRF),
        dcLabel: dcLbl,
        usableHosts: util.usableHosts || 0,
        usedCount: util.usedCount || 0,
        freeCount: util.freeCount || 0,
        utilizationPct: util.utilizationPct || 0,
        level: level
      });

      if (level === "critical" || level === "warning") {
        alerts.push({
          id: "CAP-IPAM-" + clean_(s.SUBNET_ID),
          severity: level === "critical" ? "CRITICAL" : "WARNING",
          domain: "IPAM_EXHAUSTION",
          title: "Pool IPv4 Hampir Habis (" + util.utilizationPct + "%): " + clean_(s.CIDR),
          description: (clean_(s.SUBNET_NAME) ? clean_(s.SUBNET_NAME) + " · " : "") + ownerEnt + " — tersisa " + (util.freeCount || 0) + " IP kosong dari " + (util.usableHosts || 0) + ".",
          metricPct: util.utilizationPct,
          actionType: "ipam_pool",
          subnetId: clean_(s.SUBNET_ID),
          cidr: clean_(s.CIDR),
          buttonLabel: "Buka IPAM"
        });
      }
    });

    rawAddrs.forEach(function(a) {
      if (hideCoreIpam && typeof isIpamCoreRestricted_ === "function" && isIpamCoreRestricted_(a, false)) return;
      var cust = cisIdx.byId ? cisIdx.byId[clean_(a.CUSTOMER_ID)] : null;
      if (cust && cust.isInactive && clean_(a.STATUS) !== "Available" && clean_(a.STATUS) !== "Deprecated") {
        zombieCount++;
      }
    });

    if (typeof computeIpamFreeAvailability_ === "function") {
      var freeAvail = computeIpamFreeAvailability_(rawSubnets, rawAddrs, { prefixLen: 29 }, cisIdx.dcMap || {}, hideCoreIpam);
      var m29 = (freeAvail.matrix || []).find(function(x) { return x.prefixLen === 29; });
      var m30 = (freeAvail.matrix || []).find(function(x) { return x.prefixLen === 30; });
      freeSlash29Total = m29 ? m29.availableBlocks : 0;
      freeSlash30Total = m30 ? m30.availableBlocks : 0;
    }

    if (zombieCount > 0) {
      alerts.push({
        id: "CAP-IPAM-ZOMBIE",
        severity: zombieCount >= 10 ? "WARNING" : "INFO",
        domain: "IPAM_RECLAIM",
        title: zombieCount + " Alamat/Blok IP Zombie Siap Reclaim",
        description: "Terdapat alokasi IP pada pelanggan Churn/Terminated yang bisa dilepas kembali untuk menambah stok IPv4 kosong.",
        metricPct: 50,
        actionType: "ipam_reclaim",
        buttonLabel: "Buka Reclaim"
      });
    }

    ipamEntitySummary = Object.keys(entityAcc).map(function(ent) {
      var row = entityAcc[ent];
      return {
        entity: row.entity,
        poolCount: row.poolCount,
        usable: row.usable,
        used: row.used,
        free: Math.max(0, row.usable - row.used),
        utilizationPct: row.usable > 0 ? Math.min(100, Math.round((row.used / row.usable) * 1000) / 10) : 0
      };
    }).sort(function(a, b) { return b.utilizationPct - a.utilizationPct; });

    ipamPools.sort(function(a, b) { return b.utilizationPct - a.utilizationPct || b.usedCount - a.usedCount; });
  }

  var sevRank = { CRITICAL: 0, WARNING: 1, INFO: 2 };
  alerts.sort(function(a, b) {
    var sr = (sevRank[a.severity] !== undefined ? sevRank[a.severity] : 9) - (sevRank[b.severity] !== undefined ? sevRank[b.severity] : 9);
    if (sr !== 0) return sr;
    return (b.metricPct || 0) - (a.metricPct || 0);
  });

  var overallPortUtilPct = totalSwitchPorts > 0 ? Math.round((usedSwitchPorts / totalSwitchPorts) * 1000) / 10 : 0;
  var overallIpamUtilPct = totalIpUsable > 0 ? Math.round((totalIpUsed / totalIpUsable) * 1000) / 10 : 0;
  var saturatedLinksCount = linkCapacity.filter(function(l) { return l.utilizationPct >= 80; }).length;
  var congestedSwitchesCount = switchCapacity.filter(function(s) { return s.level !== "ok"; }).length;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalAlerts: alerts.length,
      criticalAlerts: alerts.filter(function(a) { return a.severity === "CRITICAL"; }).length,
      warningAlerts: alerts.filter(function(a) { return a.severity === "WARNING"; }).length,
      totalSwitchPorts: totalSwitchPorts,
      usedSwitchPorts: usedSwitchPorts,
      freeSwitchPorts: Math.max(0, totalSwitchPorts - usedSwitchPorts),
      overallPortUtilPct: overallPortUtilPct,
      congestedSwitchesCount: congestedSwitchesCount,
      totalInfraLinks: topo.summary.totalLinks,
      saturatedLinksCount: saturatedLinksCount,
      downLinksCount: topo.summary.downLinks,
      totalBackboneCapacityGbps: topo.summary.totalBackboneCapacityGbps,
      totalLiveTrafficBps: topo.summary.totalLiveTrafficBps,
      totalIpUsable: totalIpUsable,
      totalIpUsed: totalIpUsed,
      totalIpFree: Math.max(0, totalIpUsable - totalIpUsed),
      overallIpamUtilPct: overallIpamUtilPct,
      freeSlash29Total: freeSlash29Total,
      freeSlash30Total: freeSlash30Total,
      zombieCount: zombieCount
    },
    alerts: alerts.slice(0, 40),
    switchCapacity: switchCapacity.slice(0, 30),
    linkCapacity: linkCapacity.slice(0, 30),
    ipamEntitySummary: ipamEntitySummary,
    ipamCapacity: ipamPools.slice(0, 30)
  };
}

/******************************************************
 * 4. PENDING IP & VLAN DISCOVERY REMINDER ENGINE
 * Memantau Prefix IP baru (Router Gateway SNMP yang belum masuk IPAM)
 * serta VLAN baru aktif di switch yang belum ditautkan ke pelanggan CIS.
 ******************************************************/

var DISCOVERY_IGNORED_SETTING_KEY = "DISCOVERY_IGNORED_JSON";
var DISCOVERY_REMINDER_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 jam

function readDiscoveryIgnoredMap_() {
  var sMap = getSettingsMap_();
  var parsed = parseJsonSafe_(sMap[DISCOVERY_IGNORED_SETTING_KEY] || "{}", {});
  return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
}

function saveDiscoveryIgnoredMap_(mapObj, actor) {
  var cleanMap = (mapObj && typeof mapObj === "object" && !Array.isArray(mapObj)) ? mapObj : {};
  var keys = Object.keys(cleanMap);
  if (keys.length > 500) {
    keys.sort(function(a, b) {
      return String((cleanMap[b] && cleanMap[b].ignoredAt) || "").localeCompare(String((cleanMap[a] && cleanMap[a].ignoredAt) || ""));
    });
    var trimmed = {};
    keys.slice(0, 500).forEach(function(k) { trimmed[k] = cleanMap[k]; });
    cleanMap = trimmed;
  }
  upsertSetting_(DISCOVERY_IGNORED_SETTING_KEY, JSON.stringify(cleanMap), actor || "SYSTEM");
}

function apiGetPendingDiscoveryItems(sessionToken) {
  var auth = requireAuth_(sessionToken, "");
  var canManageIp = !!(auth.permissions && auth.permissions["ipam:manage"]);
  var canManageVlan = !!(auth.permissions && auth.permissions["interconnection:manage"]);
  var ignoredMap = readDiscoveryIgnoredMap_();

  var ipItems = [];
  if (canManageIp && typeof readIpamRoutersRaw_ === "function") {
    var activeSubnets = (readObjects_(DB.IPAM_SUBNETS) || []).filter(function(s) { return !isTrue_(s.IS_DELETED); });
    var subnetCidrSet = {};
    activeSubnets.forEach(function(s) {
      var c = clean_(s.CIDR);
      if (c) subnetCidrSet[c] = clean_(s.SUBNET_ID);
    });
    var dcMap = {};
    (readObjects_(DB.DC) || []).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

    var seenCidr = {};
    readIpamRoutersRaw_().forEach(function(rt) {
      var tel = rt && rt.telemetry && typeof rt.telemetry === "object" ? rt.telemetry : {};
      var connSubs = Array.isArray(tel.connectedSubnets) ? tel.connectedSubnets : [];
      var dc = clean_(rt.dcId) ? dcMap[clean_(rt.dcId)] : null;
      var dcLabel = dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "";
      connSubs.forEach(function(cs) {
        var cidr = clean_(cs && cs.cidr);
        if (!cidr || subnetCidrSet[cidr] || seenCidr[cidr]) return;
        var itemKey = "IP:" + cidr;
        if (ignoredMap[itemKey]) return;
        seenCidr[cidr] = true;
        ipItems.push({
          itemKey: itemKey,
          kind: "ip",
          cidr: cidr,
          gatewayIp: clean_(cs.ip),
          routerId: clean_(rt.routerId),
          routerName: clean_(rt.name) || "Router Gateway",
          vrf: clean_(rt.vrf) || "Global Public",
          dcId: clean_(rt.dcId),
          dcLabel: dcLabel,
          regionCode: clean_(rt.regionCode),
          detectedAt: clean_(rt.lastSyncedAt || rt.lastSyncAt || rt.updatedAt || "")
        });
      });
    });
    ipItems.sort(function(a, b) {
      return String(b.detectedAt).localeCompare(String(a.detectedAt)) || a.cidr.localeCompare(b.cidr);
    });
  }

  var vlanItems = [];
  if (canManageVlan && typeof buildVlanInventoryIndex_ === "function") {
    var vIdx = buildVlanInventoryIndex_({ status: "UNMATCHED_SWITCH" });
    var rawList = (vIdx && Array.isArray(vIdx.items)) ? vIdx.items : [];
    rawList.forEach(function(it) {
      var vid = parseInt(it && it.vlanId, 10);
      if (isNaN(vid) || vid < 2) return;
      var edges = Array.isArray(it.edgeBindings) ? it.edgeBindings : [];
      var eb = edges.find(function(e) { return !clean_(e.customerId); }) || edges[0] || null;
      if (!eb) return;
      var dKey = clean_(eb.domainKey) || "ALL";
      var itemKey = "VLAN:" + dKey + ":" + vid;
      if (ignoredMap[itemKey]) return;
      vlanItems.push({
        itemKey: itemKey,
        kind: "vlan",
        vlanId: vid,
        domainKey: dKey,
        domainLabel: clean_(eb.domainLabel) || dKey,
        switchId: clean_(eb.switchId),
        switchHostname: clean_(eb.switchHostname) || clean_(it.primarySwitchHostname),
        portId: clean_(eb.portId),
        portName: clean_(eb.portName),
        description: clean_(eb.portDescription || it.primaryLabel),
        detectedAt: clean_(it.lastSeenAt || "")
      });
    });
    vlanItems.sort(function(a, b) {
      return String(b.detectedAt).localeCompare(String(a.detectedAt)) || (a.vlanId - b.vlanId);
    });
  }

  return {
    success: true,
    generatedAt: new Date().toISOString(),
    reminderIntervalMs: DISCOVERY_REMINDER_INTERVAL_MS,
    counts: {
      ip: ipItems.length,
      vlan: vlanItems.length,
      total: ipItems.length + vlanItems.length
    },
    ipItems: ipItems.slice(0, 60),
    vlanItems: vlanItems.slice(0, 60)
  };
}

function apiIgnoreDiscoveryItem(sessionToken, itemKey, restore) {
  var auth = requireAuth_(sessionToken, "");
  if (!auth.permissions["ipam:manage"] && !auth.permissions["interconnection:manage"]) {
    throw new Error("Akses ditolak: Anda tidak memiliki izin mengelola pendataan IP/VLAN.");
  }
  var key = clean_(itemKey).slice(0, 120);
  if (!key || !/^(?:IP|VLAN):/.test(key)) {
    throw new Error("Kunci item deteksi tidak valid.");
  }
  return withLock_(function() {
    var map = readDiscoveryIgnoredMap_();
    if (isTrue_(restore)) {
      delete map[key];
    } else {
      map[key] = {
        ignoredAt: new Date().toISOString(),
        ignoredBy: auth.actor
      };
    }
    saveDiscoveryIgnoredMap_(map, auth.actor);
    logAction_(auth.actor, isTrue_(restore) ? "RESTORE" : "IGNORE", "DISCOVERY", key,
      (isTrue_(restore) ? "Mengaktifkan kembali pengingat deteksi " : "Mengabaikan pengingat deteksi ") + key + ".");
    return {
      success: true,
      itemKey: key,
      ignored: !isTrue_(restore),
      message: isTrue_(restore)
        ? ("Pengingat untuk " + key + " diaktifkan kembali.")
        : ("Item " + key + " diabaikan dari pengingat pop-up.")
    };
  });
}
