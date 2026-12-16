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

/**
 * 1. PENCARIAN GLOBAL UNIVERSAL (Ctrl+K) LINTAS SELURUH MODUL CIS
 * Mencari Pelanggan, Site/Bundling, Switch/DC/Rack, Port + MAC Aktif,
 * Interkoneksi/VLAN, serta Subnet/IP IPAM dengan mematuhi RBAC & masking.
 */
function apiGlobalSearch(sessionToken, query, options) {
  var auth = requireAuth_(sessionToken, "customer:view");
  options = options || {};
  var qRaw = clean_(query);
  var qLower = qRaw.toLowerCase();
  var macQueryHex = (/[a-f0-9][:\-.][a-f0-9]/i.test(qRaw) || /^[0-9a-f]{4,}$/i.test(qRaw))
    ? normalizeMacLookupToken_(qRaw)
    : "";
  var categoryFilter = clean_(options.category).toLowerCase() || "all";
  var limitPerGroup = Math.max(3, Math.min(25, parseInt(options.limit, 10) || 10));

  if (!qRaw || qRaw.length < 2) {
    return {
      query: qRaw,
      totalMatches: 0,
      counts: { customers: 0, ports: 0, switches: 0, connections: 0, ipam: 0 },
      items: []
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

  // A. Pelanggan & Site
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
    if (score === 0) return;

    var subParts = [];
    if (clean_(c.ID_PELANGGAN || ext.ID_PELANGGAN)) subParts.push(clean_(c.ID_PELANGGAN || ext.ID_PELANGGAN));
    if (clean_(c.BRAND || c.SOURCE_SHEET)) subParts.push(clean_(c.BRAND || c.SOURCE_SHEET));
    if (clean_(c.CITY)) subParts.push(clean_(c.CITY));
    if (custIp) subParts.push("IP: " + custIp);
    if (custSn) subParts.push("SN: " + custSn);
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
      badgeTone: clean_(c.CUSTOMER_STATUS) === "Active" ? "green" : "gray"
    });
  });

  // Master topology lookup maps
  var maps = buildMasterMaps_();
  var conns = readObjects_(DB.CONNECTIONS).filter(function(cn) { return !isTrue_(cn.IS_DELETED); });
  var connsByPort = {};
  conns.forEach(function(cn) {
    var pid = clean_(cn.PORT_ID);
    if (!pid) return;
    if (!connsByPort[pid]) connsByPort[pid] = [];
    connsByPort[pid].push(cn);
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
  }

  // C. Switch Ports + SNMP Telemetry (LLDP + Active MAC Addresses)
  if (canViewMaster || canViewInterconn) {
    var telemetryBySwitch = {};
    Object.keys(maps.switchMap).forEach(function(swId) {
      var tel = parseJsonSafe_(maps.switchMap[swId].SNMP_TELEMETRY_JSON, null);
      telemetryBySwitch[swId] = (tel && tel.ports && typeof tel.ports === "object") ? tel.ports : {};
    });

    Object.keys(maps.portMap).forEach(function(pid) {
      var p = maps.portMap[pid];
      var sw = maps.switchMap[clean_(p.SWITCH_ID)];
      var rk = sw ? maps.rackMap[clean_(sw.RACK_ID)] : null;
      var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
      var pTel = (sw && telemetryBySwitch[clean_(sw.SWITCH_ID)] && telemetryBySwitch[clean_(sw.SWITCH_ID)][pid]) || null;

      var portConns = connsByPort[pid] || [];
      var connCustNames = [];
      var connVlans = [];
      portConns.forEach(function(cn) {
        var cid = clean_(cn.CUSTOMER_ID);
        if (accessibleCustMap[cid]) {
          connCustNames.push(allCustNameMap[cid] || cid);
        }
        var v = clean_(cn.ALLOWED_VLANS || cn.VLAN_ID);
        if (v) connVlans.push(v);
      });

      var lldp = pTel && pTel.lldpNeighbor ? clean_(pTel.lldpNeighbor) : "";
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
      var score = scoreHit(
        [pid, p.PORT_NAME, p.BONDING_GROUP, cleanTarget, cleanNotes],
        [lldp, sw && sw.HOSTNAME, dc && dc.DC_CODE].concat(connCustNames).concat(connVlans)
      );
      if (matchedMac) score = Math.max(score, 96);
      if (!score) return;

      var opStatus = clean_(p.OPERATIONAL_STATUS) || "Up";
      var isDown = ["down", "inactive", "faulty", "not present", "notpresent", "lowerlayerdown", "dormant", "shutdown", "disabled"].indexOf(opStatus.toLowerCase()) !== -1;
      var desc = cleanNotes || cleanTarget || connCustNames.slice(0, 2).join(", ");
      var sub = [
        dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
        desc,
        matchedMac ? ("MAC: " + matchedMac) : "",
        lldp ? ("LLDP: " + lldp) : "",
        connVlans.length ? ("VLAN " + connVlans.join(", ")) : ""
      ].filter(Boolean).join(" · ");

      resultsByCat.ports.push({
        category: "ports",
        type: "port",
        score: score,
        id: pid,
        portId: pid,
        switchId: sw ? clean_(sw.SWITCH_ID) : "",
        dcId: dc ? clean_(dc.DC_ID) : "",
        title: (sw ? clean_(sw.HOSTNAME) : clean_(p.SWITCH_ID)) + " : " + clean_(p.PORT_NAME),
        subtitle: sub || (clean_(p.PORT_TYPE) + " · " + clean_(p.PORT_ROLE)),
        badge: isDown ? "Down" : "Up",
        badgeTone: isDown ? "gray" : "green"
      });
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
      var custName = allCustNameMap[cid] || cid;
      var primary = [cn.INTERCONNECTION_ID, cn.VLAN_ID, cn.ALLOWED_VLANS, custName];
      var secondary = [cn.KETERANGAN_DATA_CENTER, cn.INTERCONNECTION_NOTES, sw && sw.HOSTNAME, pt && pt.PORT_NAME, dc && dc.DC_CODE];
      var score = scoreHit(primary, secondary);
      if (!score) return;

      resultsByCat.connections.push({
        category: "connections",
        type: "connection",
        score: score,
        id: clean_(cn.INTERCONNECTION_ID),
        customerId: cid,
        switchId: clean_(cn.SWITCH_ID),
        portId: clean_(cn.PORT_ID),
        title: custName + " · VLAN " + clean_(cn.ALLOWED_VLANS || cn.VLAN_ID || "-"),
        subtitle: [
          dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
          sw ? clean_(sw.HOSTNAME) : "",
          pt ? clean_(pt.PORT_NAME) : "",
          clean_(cn.VLAN_MODE)
        ].filter(Boolean).join(" · "),
        badge: clean_(cn.CONNECTION_STATUS) || "Active",
        badgeTone: clean_(cn.CONNECTION_STATUS) === "Active" ? "green" : "gray"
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
    category: categoryFilter,
    totalMatches: totalMatches,
    counts: counts,
    items: items
  };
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

  // Index hostname switches secara toleran untuk mencocokkan LLDP neighbor antar-switch
  var swByNormHost = {};
  swList.forEach(function(sw) {
    var h = clean_(sw.HOSTNAME).toUpperCase();
    if (!h) return;
    swByNormHost[h] = sw;
    swByNormHost[h.replace(/[^A-Z0-9]/g, "")] = sw;
    var shortH = h.replace(/\.(?:CORP|LOCAL|LAN|INTERNAL|NET|ID)$/i, "");
    swByNormHost[shortH] = sw;
  });

  var findInternalSwitchByText_ = function(rawText) {
    var s = clean_(rawText).toUpperCase();
    if (!s) return null;
    if (swByNormHost[s]) return swByNormHost[s];
    var compact = s.replace(/[^A-Z0-9]/g, "");
    if (swByNormHost[compact]) return swByNormHost[compact];
    for (var i = 0; i < swList.length; i++) {
      var hostU = clean_(swList[i].HOSTNAME).toUpperCase();
      if (hostU.length >= 4 && s.indexOf(hostU) !== -1) return swList[i];
    }
    return null;
  };

  var swPortsBySw = {};
  allPorts.forEach(function(p) {
    var swId = clean_(p.SWITCH_ID);
    if (!swPortsBySw[swId]) swPortsBySw[swId] = [];
    swPortsBySw[swId].push(p);
  });

  var telemetryBySw = {};
  swList.forEach(function(sw) {
    var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
    telemetryBySw[clean_(sw.SWITCH_ID)] = tel && typeof tel === "object" ? tel : {};
  });

  // Bangun Node Switch lengkap dengan ringkasan kesehatan & peran tier
  var nodes = [];
  var nodeById = {};
  var dcSummaryMap = {};
  dcList.forEach(function(dc) {
    var dcId = clean_(dc.DC_ID);
    dcSummaryMap[dcId] = {
      dcId: dcId,
      dcCode: clean_(dc.DC_CODE) || dcId,
      dcName: clean_(dc.DC_NAME) || dcId,
      location: clean_(dc.LOCATION),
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

    var node = {
      nodeId: swId,
      switchId: swId,
      hostname: clean_(sw.HOSTNAME) || swId,
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      managementIp: safeSw.MANAGEMENT_IP || "",
      dcId: dcId,
      dcCode: dcCode,
      dcName: dc ? clean_(dc.DC_NAME) : dcCode,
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
      errorPortCount: Number(tel.errorPortCount || 0)
    };
    nodes.push(node);
    nodeById[swId] = node;

    dcSummaryMap[dcId].switchCount++;
    dcSummaryMap[dcId].totalPorts += ports.length;
    dcSummaryMap[dcId].upPorts += upCnt;
    dcSummaryMap[dcId].emptyPorts += emptyCnt;
  });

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
      var remoteSw = findInternalSwitchByText_(lldpInfo.sysName) || findInternalSwitchByText_(upTarget) || findInternalSwitchByText_(notes);
      if (remoteSw && clean_(remoteSw.SWITCH_ID) === swId) remoteSw = null;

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
          cls: cls,
          lldpInfo: lldpInfo,
          members: []
        };
        groupOrder.push(gKey);
      } else {
        if (!groupedCandidates[gKey].remoteSwitchId && remoteSw) {
          groupedCandidates[gKey].remoteSwitchId = clean_(remoteSw.SWITCH_ID);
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
      remoteSwitchId: g.remoteSwitchId,
      remotePortHint: g.remotePortHint,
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

    var linkObj = {
      linkId: "LNK-" + (links.length + 1),
      sourceId: gA.switchId,
      sourceHostname: srcNodeA ? srcNodeA.hostname : gA.switchId,
      sourceDcCode: srcNodeA ? srcNodeA.dcCode : "",
      sourcePortLabel: gA.portLabel,
      targetId: targetId,
      targetLabel: targetLabel,
      targetDcCode: dstNode ? dstNode.dcCode : "",
      targetPortLabel: gB ? gB.portLabel : (gA.remotePortHint || stripInfraTagText_(gA.primaryPort.UPLINK_TARGET || gA.primaryPort.NOTES)),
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
      ports: allMembers
    };
    links.push(linkObj);

    if (!isInternal && extNodeMap[targetId]) {
      extNodeMap[targetId].linkCount++;
      extNodeMap[targetId].totalCapacityMbps += capMbps;
      extNodeMap[targetId].totalTrafficBps += (totalInBps + totalOutBps);
    }
  }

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

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalDataCenters: dcsOut.length,
      totalSwitches: nodes.length,
      snmpConnectedSwitches: nodes.filter(function(n) { return n.snmpState === "connected"; }).length,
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
