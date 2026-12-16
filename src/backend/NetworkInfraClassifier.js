/******************************************************
 * NETWORKINFRACLASSIFIER.JS
 * Klasifikasi peran port switch & deteksi entitas
 * infrastruktur jaringan (IXP / Peering, Upstream /
 * IP Transit, Content / CDN, Uplink / Downlink / Backbone,
 * Management / OOB, dan Artefak CLI) agar TIDAK masuk
 * ke MASTER_PELANGGAN sebagai pelanggan palsu.
 ******************************************************/

var INFRA_PORT_CATEGORIES = {
  IXP_PEERING: {
    code: "IXP_PEERING",
    label: "IXP / Peering",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-purple"
  },
  UPSTREAM_TRANSIT: {
    code: "UPSTREAM_TRANSIT",
    label: "Upstream / IP Transit",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-blue"
  },
  CONTENT_CDN: {
    code: "CONTENT_CDN",
    label: "Content / CDN",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-blue"
  },
  MANAGEMENT_OOB: {
    code: "MANAGEMENT_OOB",
    label: "Management / OOB",
    portRole: "Uplink",
    ipamRole: "Management",
    badgeClass: "badge-gray"
  },
  UPLINK_DOWNLINK_BACKBONE: {
    code: "UPLINK_DOWNLINK_BACKBONE",
    label: "Uplink / Downlink / Backbone",
    portRole: "Uplink",
    ipamRole: "PTP Link",
    badgeClass: "badge-yellow"
  },
  CLI_ARTIFACT: {
    code: "CLI_ARTIFACT",
    label: "Artefak CLI / Non-Pelanggan",
    portRole: "Client",
    ipamRole: "Reserved",
    badgeClass: "badge-red"
  }
};

function getInternalEntityTokens_() {
  var sheets = (typeof CONFIG !== "undefined" && CONFIG && Array.isArray(CONFIG.SOURCE_SHEETS))
    ? CONFIG.SOURCE_SHEETS
    : ["CIFO", "SIMAYA", "FORTIVA"];
  return sheets.map(function(s) { return clean_(s).toUpperCase(); }).filter(Boolean);
}

/**
 * Klasifikasikan deskripsi port / nama entitas menjadi kategori infrastruktur
 * non-pelanggan, atau null jika merupakan kandidat pelanggan/klien normal.
 *
 * @param {string} rawNameOrDesc Nama/deskripsi port atau nama entitas
 * @param {object} [opts] { vlanName, isFromSwitch, hasCommercialErpIdentity }
 * @returns {object|null} { isInfra: true, category, label, portRole, ipamRole, reason, confidence } | null
 */
function classifyNetworkPortDescription_(rawNameOrDesc, opts) {
  opts = opts || {};
  var text = clean_(rawNameOrDesc);
  var vlanName = clean_(opts.vlanName);
  var combined = [text, vlanName].filter(Boolean).join(" ").trim();
  if (!text) return null;

  var upper = text.toUpperCase();
  var combinedUpper = combined.toUpperCase();

  function makeResult(catKey, reason, confidence) {
    var meta = INFRA_PORT_CATEGORIES[catKey];
    return {
      isInfra: true,
      category: meta.code,
      label: meta.label,
      portRole: meta.portRole,
      ipamRole: meta.ipamRole,
      badgeClass: meta.badgeClass,
      reason: reason,
      confidence: confidence || "HIGH"
    };
  }

  // 1. CLI_ARTIFACT — kata kunci perintah CLI / placeholder port kosong yang tidak boleh jadi pelanggan
  var cliExactRe = /^(?:EXIT|END|QUIT|RETURN|SHUTDOWN|NO[\s_-]+SHUTDOWN|DISABLE|ENABLE|DESCRIPTION|INTERFACE|SWITCHPORT|VLAN|LACP|CHANNEL[\s_-]+GROUP|MTU|SPEED|DUPLEX|UNKNOWN|UNUSED|FREE|SPARE|RESERVED|IDLE|EMPTY|NONE|NULL|N\/A|NA|LOOPBACK|LO\d*|DUMMY|TEST|TESTING|TEMP|TEMPORARY|-+|_+|\.+)$/i;
  if (cliExactRe.test(text) || /^CLIENT\s+SW[-_\s]/i.test(text)) {
    return makeResult("CLI_ARTIFACT", "Token perintah CLI / placeholder port kosong ('" + text + "'), bukan pelanggan.", "HIGH");
  }

  // 2. MANAGEMENT_OOB — port manajemen, OOB, NMS, monitoring, console
  if (/(?:^|[\s_\-\/])(?:MGMT|MANAGEMENT|OOB|OUT[\s_-]?OF[\s_-]?BAND|IPMI|IDRAC|ILO|BMC|CONSOLE|NMS|ZABBIX|LIBRENMS|GRAFANA|CACTI|PRTG|SYSLOG|SNMP|TACACS|RADIUS|BASTION|JUMPBOX)(?:$|[\s_\-\/\d])/i.test(text)) {
    return makeResult("MANAGEMENT_OOB", "Teridentifikasi sebagai jalur Management / Out-of-Band / Monitoring.", "HIGH");
  }

  // 3. CONTENT_CDN — peering konten, CDN, local cache (prioritaskan di atas IXP jika menyebut Content/CDN/Cache secara eksplisit)
  if (/(?:^|[\s_\-\/])(?:CONTENT|CDN|GGC|GOOGLE[\s_-]+(?:GLOBAL[\s_-]+)?CACHE|FNA|META[\s_-]+CACHE|FACEBOOK[\s_-]+CACHE|AKAMAI|CLOUDFLARE|NETFLIX|OCA|FASTLY|CLOUDFRONT|TIKTOK|BYTEDANCE|ALIBABA[\s_-]+CDN|TENCENT[\s_-]+CDN|VALVE|STEAM[\s_-]+CACHE|GARENA|LOCAL[\s_-]+CACHE|OTT[\s_-]+CACHE)(?:$|[\s_\-\/])/i.test(text)) {
    return makeResult("CONTENT_CDN", "Teridentifikasi sebagai interkoneksi Content / CDN / Cache.", "HIGH");
  }

  // 4. IXP_PEERING — Internet Exchange (APJII, IIX, OpenIXP, NCIX, JKT-IX, peering, dll.)
  if (/(?:^|[\s_\-\/])(?:APJII|IIX|OPEN[\s_-]?IXP|OIXP|IXP|PEERING|PEER|BGP[\s_-]+PEER|NCIX|EPIX|SGIX|DE[\s_-]?CIX|AMS[\s_-]?IX|NL[\s_-]?IX|EQUINIX[\s_-]?IX|[A-Z]{2,5}[-_\s]IX|IX[-_\s][A-Z0-9]{2,}|IX)(?:$|[\s_\-\/\d])/i.test(text)) {
    return makeResult("IXP_PEERING", "Teridentifikasi sebagai interkoneksi IXP / Peering Exchange.", "HIGH");
  }

  // 5. UPSTREAM_TRANSIT — IP Transit, Upstream, Tier-1 global carriers
  if (/(?:^|[\s_\-\/])(?:IP[\s_-]+TRANSIT|IPT|TRANSIT|UPSTREAM|TIER[\s_-]?1|BGP[\s_-]+TRANSIT|GLOBAL[\s_-]+TRANSIT|INTL[\s_-]+TRANSIT|NTT|TELIA|ARELION|COGENT|HURRICANE|HE\.NET|PCCW|LUMEN|LEVEL3|GTT|TELIN|SINGTEL|TATA[\s_-]+COMM|ZAYO)(?:$|[\s_\-\/])/i.test(text)) {
    return makeResult("UPSTREAM_TRANSIT", "Teridentifikasi sebagai jalur Upstream / IP Transit.", "HIGH");
  }

  // 6. UPLINK_DOWNLINK_BACKBONE — Uplink, Downlink, Backbone, Core, Router/Switch, Port Interface eksplisit
  if (/(?:^|[\s_\-\/])(?:UPLINK|DOWNLINK|BACKBONE|CORE|DISTRIBUTION|DIST|AGGREGAT|INTER[\s_-]?(?:SWITCH|DC|POP)|POP[\s_-]?TO[\s_-]?POP|DC[\s_-]?TO[\s_-]?DC|TRUNK[\s_-]+TO|LINK[\s_-]+TO|BONDING|PORT[\s_-]?CHANNEL|ETH[\s_-]?TRUNK|BAGG|LAG[\s_-]*\d+|P2P[\s_-]+BACKBONE)(?:$|[\s_\-\/\d])/i.test(text)) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Teridentifikasi sebagai jalur Uplink / Downlink / Backbone antar perangkat.", "HIGH");
  }

  // Prefix infrastruktur standar dari deskripsi switch (TO-CORE, TO-SW, TO-RTR, TO-MX, TO-OLT, SW-, RO-, BB-, UP-, PO1, AG1)
  if (/^(?:ARISTA|BB[-_\s]|SW[-_\s]|HUAWEI[-_\s]|RUIJIE[-_\s]|JUNIPER[-_\s]|CISCO[-_\s]|MIKROTIK[-_\s]|RO[-_\s]|UP[-_\s]|PE[-_\s]|RR[-_\s]|BRAS[-_\s]|BNG[-_\s]|OLT[-_\s]|PO\d+|AG\d+|AE\d+|TO[\s_-]+(?:CORE|DIST|SW|SWITCH|RTR|ROUTER|MX\d*|QFX\d*|EX\d*|NE\d*|CCR\d*|CRS\d*|ARISTA|RUIJIE|HUAWEI|CISCO|JUNIPER|MIKROTIK|MKT|OLT|PE|BRAS|BNG|POP|DC|GW|GATEWAY|FW|FIREWALL))/i.test(text)) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Deskripsi port menunjuk ke perangkat router/switch/backbone jaringan.", "HIGH");
  }

  // Nama model router/switch atau nama port interface eksplisit (mis. "MX204 Et0/0/0", "To QFX5200", "et-0/0/1")
  if (/(?:^|[\s_\-\/])(?:MX\d{2,4}|QFX\d{3,4}|EX\d{3,4}|PTX\d{3,4}|ASR\d+[A-Z0-9]*|NCS\d+|CRS\d{3,4}|CCR\d{3,4}|RB\d{3,4}|NE\d{2,4}[A-Z]?|CE\d{4}|S\d{4}[A-Z]?|DCS-\d+|N9K|N3K|C9\d{3}|BRAS|BNG)(?:$|[\s_\-\/])/i.test(text) ||
      /(?:^|[\s_\-])(?:et|xe|ge|te|gi|fa|fo|hu|eth|ethernet|10ge|25ge|40ge|100ge)-?\d+\/\d+(?:\/\d+)?(?:$|[\s_\-])/i.test(text)) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Memuat model perangkat router/switch atau nama interface port jaringan.", "HIGH");
  }

  // Override custom dari LOCAL_INFRA_OVERRIDES jika ada
  var infraOv = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  if (infraOv.UPLINK_DESC_REGEX) {
    try {
      if (new RegExp(infraOv.UPLINK_DESC_REGEX, "i").test(text)) {
        return makeResult("UPLINK_DOWNLINK_BACKBONE", "Cocok dengan aturan deskripsi uplink/infrastruktur lokal.", "HIGH");
      }
    } catch (e) {}
  }

  // 7. Entitas internal sendiri (CIFO / SIMAYA / FORTIVA) pada port switch / non-ERP -> Inter-DC / Internal Backbone
  var internalTokens = getInternalEntityTokens_();
  var mentionsOwnEntity = internalTokens.some(function(ent) {
    var reEnt = new RegExp("(?:^|[\\s_\\-\\/])" + ent + "(?:$|[\\s_\\-\\/])", "i");
    return reEnt.test(upper);
  });
  if (mentionsOwnEntity && !opts.hasCommercialErpIdentity) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Memuat nama entitas internal sendiri (" + internalTokens.join("/") + ") tanpa identitas pelanggan ERP — terindikasi link Inter-DC / Internal Backbone.", "HIGH");
  }

  // Cek juga nama VLAN jika mengindikasikan IXP/Transit/Mgmt/Backbone (hanya bila opts.isFromSwitch)
  if (opts.isFromSwitch && vlanName && combinedUpper !== upper) {
    if (/(?:^|[\s_\-])(?:MGMT|MANAGEMENT|OOB|APJII|IIX|OPENIXP|IP[\s_-]?TRANSIT|UPSTREAM|BACKBONE|CORE)(?:$|[\s_\-])/i.test(vlanName)) {
      var subRes = classifyNetworkPortDescription_(vlanName, { isFromSwitch: false });
      if (subRes) {
        subRes.reason = "Nama VLAN port (" + vlanName + ") mengindikasikan " + subRes.label + ".";
        return subRes;
      }
    }
  }

  return null;
}

function buildInfraUplinkLabel_(classification, rawDesc) {
  if (!classification) return clean_(rawDesc);
  if (classification.category === "CLI_ARTIFACT") return "";
  var desc = clean_(rawDesc);
  var tag = "[" + classification.label + "]";
  if (!desc) return tag;
  if (desc.indexOf(tag) === 0) return desc;
  return tag + " " + desc;
}

/**
 * Deteksi apakah sebuah record di MASTER_PELANGGAN sebenarnya adalah port infrastruktur
 * / non-pelanggan (misalnya dari impor switch/SNMP atau tanpa identitas komersial ERP).
 */
function evaluateCustomerAsNonCustomerInfra_(cust, custConns, portsById, switchesById) {
  if (!cust || isTrue_(cust.IS_DELETED)) return null;
  var cid = clean_(cust.CUSTOMER_ID);
  var name = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);
  var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});

  var hasExtId = clean_(cust.ID_PELANGGAN || ext.ID_PELANGGAN || ext.CID_ERP || ext.SID_ERP) !== "";
  var hasFb = clean_(ext.NO_FB || ext.FB_ERP) !== "";
  var mrrNum = parseCurrencyNumber_(cust.MRR_AFTER_TAX || ext.HARGA_SETELAH_PPN || ext.HARGA_SEBELUM_PPN);
  var hasBilling = mrrNum !== null && mrrNum > 0;
  var hasContact = clean_(cust.PHONE) !== "" || clean_(cust.EMAIL) !== "";
  var srcLower = clean_(cust.CUSTOMER_SOURCE).toLowerCase();
  var isFromSwitch = srcLower.indexOf("switch") !== -1 || srcLower.indexOf("cli") !== -1 || srcLower.indexOf("snmp") !== -1 ||
    clean_(cust.NOTES).indexOf("Terdeteksi otomatis dari konfigurasi aktif") !== -1;
  var isCommercialErp = (clean_(cust.SOURCE_SHEET) !== "" && (hasExtId || hasBilling || hasFb)) ||
    (hasExtId && hasBilling);

  var cls = classifyNetworkPortDescription_(name, {
    isFromSwitch: isFromSwitch,
    hasCommercialErpIdentity: isCommercialErp
  });

  // Juga cek SERVICE_TYPE / SITE_NAME jika nama pelanggan generik (mis. "Client SW-...")
  if (!cls && isFromSwitch) {
    cls = classifyNetworkPortDescription_(clean_(cust.SITE_NAME) || clean_(cust.SERVICE_TYPE), {
      isFromSwitch: true,
      hasCommercialErpIdentity: isCommercialErp
    });
  }

  if (!cls) return null;

  // Guard anti-false-positive: jika punya identitas ERP komersial lengkap (ID_PELANGGAN + billing/kontak),
  // tandai MEDIUM (Manual Review) — JANGAN pernah auto-arsipkan pelanggan berbayar!
  var confidence = "HIGH";
  var recommendedAction = "RECLASSIFY_TO_INFRA";
  if (isCommercialErp || (hasBilling && hasContact)) {
    confidence = "MEDIUM";
    recommendedAction = "MANUAL_REVIEW";
  } else if (!isFromSwitch && hasContact && cls.category !== "CLI_ARTIFACT") {
    confidence = "MEDIUM";
    recommendedAction = "MANUAL_REVIEW";
  }

  var linkedPorts = (custConns || []).map(function(cn) {
    var p = portsById[clean_(cn.PORT_ID)];
    var sw = switchesById[clean_(cn.SWITCH_ID)];
    return {
      interconnectionId: clean_(cn.INTERCONNECTION_ID),
      switchId: clean_(cn.SWITCH_ID),
      switchHostname: sw ? clean_(sw.HOSTNAME) : clean_(cn.SWITCH_ID),
      portId: clean_(cn.PORT_ID),
      portName: p ? clean_(p.PORT_NAME) : "",
      vlanDisplay: clean_(cn.VLAN_ID || cn.ALLOWED_VLANS)
    };
  });

  return {
    customerId: cid,
    customerName: name,
    customerType: clean_(cust.CUSTOMER_TYPE),
    customerSource: clean_(cust.CUSTOMER_SOURCE || cust.SOURCE_SHEET || "Manual"),
    category: cls.category,
    categoryLabel: cls.label,
    badgeClass: cls.badgeClass,
    targetPortRole: cls.portRole,
    targetUplinkLabel: buildInfraUplinkLabel_(cls, name),
    reason: cls.reason,
    confidence: confidence,
    recommendedAction: recommendedAction,
    isFromSwitch: isFromSwitch,
    hasCommercialErp: isCommercialErp,
    linkedPortCount: linkedPorts.length,
    linkedPorts: linkedPorts
  };
}

function auditNonCustomerInfraRecordsInternal_(options) {
  options = options || {};
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var activeConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(cn) { return !isTrue_(cn.IS_DELETED); });
  var allPorts = readObjects_(DB.PORT) || [];
  var allSwitches = readObjects_(DB.SWITCH) || [];

  var portsById = {};
  allPorts.forEach(function(p) { portsById[clean_(p.PORT_ID)] = p; });
  var switchesById = {};
  allSwitches.forEach(function(s) { switchesById[clean_(s.SWITCH_ID)] = s; });

  var connsByCust = {};
  activeConns.forEach(function(cn) {
    var cid = clean_(cn.CUSTOMER_ID);
    if (!cid) return;
    if (!connsByCust[cid]) connsByCust[cid] = [];
    connsByCust[cid].push(cn);
  });

  var categoryFilter = clean_(options.category).toUpperCase();
  var confidenceFilter = clean_(options.confidence).toUpperCase();
  var searchQ = clean_(options.search).toLowerCase();

  var items = [];
  var byCategory = {
    IXP_PEERING: 0,
    UPSTREAM_TRANSIT: 0,
    CONTENT_CDN: 0,
    UPLINK_DOWNLINK_BACKBONE: 0,
    MANAGEMENT_OOB: 0,
    CLI_ARTIFACT: 0
  };
  var highCount = 0;
  var mediumCount = 0;

  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var res = evaluateCustomerAsNonCustomerInfra_(c, connsByCust[cid] || [], portsById, switchesById);
    if (!res) return;

    byCategory[res.category] = (byCategory[res.category] || 0) + 1;
    if (res.confidence === "HIGH") highCount++;
    else mediumCount++;

    if (categoryFilter && categoryFilter !== "ALL" && res.category !== categoryFilter) return;
    if (confidenceFilter && confidenceFilter !== "ALL" && res.confidence !== confidenceFilter) return;
    if (searchQ) {
      var hay = [res.customerId, res.customerName, res.categoryLabel, res.customerSource, res.reason].join(" ").toLowerCase();
      if (hay.indexOf(searchQ) === -1) return;
    }

    items.push(res);
  });

  var confRank = { HIGH: 0, MEDIUM: 1 };
  items.sort(function(a, b) {
    var cd = (confRank[a.confidence] || 9) - (confRank[b.confidence] || 9);
    if (cd !== 0) return cd;
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.customerName.localeCompare(b.customerName);
  });

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      totalActiveCustomers: activeCustomers.length,
      totalNonCustomerInfra: highCount + mediumCount,
      highConfidence: highCount,
      mediumConfidence: mediumCount,
      byCategory: byCategory
    },
    items: items
  };
}

/**
 * Reklasifikasi record infrastruktur / non-pelanggan keluar dari MASTER_PELANGGAN:
 * 1. Update MASTER_PORT terkait -> PORT_ROLE = "Uplink" + UPLINK_TARGET = "[Kategori] Nama" (kecuali CLI_ARTIFACT -> Available)
 * 2. Arsipkan INTERKONEKSI pelanggan palsu tersebut
 * 3. Lepas CUSTOMER_ID pada IPAM (ubah ROLE -> Infrastructure/Management/PTP Link)
 * 4. Arsipkan record di MASTER_PELANGGAN (status "Reclassified") + Resolve semua DATA_ISSUES terkait
 * 5. Catat penuh di LOG_AKTIVITAS
 */
function reclassifyInfraCustomersNoLock_(actor, options) {
  options = options || {};
  var targetCustomerId = clean_(options.customerId);
  var includeMedium = isTrue_(options.includeMedium);

  var audit = auditNonCustomerInfraRecordsInternal_({});
  var targets = audit.items.filter(function(it) {
    if (targetCustomerId) return it.customerId === targetCustomerId;
    if (it.confidence === "HIGH") return true;
    if (includeMedium && it.confidence === "MEDIUM") return true;
    return false;
  });

  if (targets.length === 0) {
    return {
      success: true,
      reclassifiedCount: 0,
      portsUpdated: 0,
      connectionsArchived: 0,
      issuesResolved: 0,
      ipamUpdated: 0,
      remainingHighConfidence: audit.summary.highConfidence,
      message: "Tidak ada record infrastruktur non-pelanggan (High Confidence) yang perlu direklasifikasi."
    };
  }

  var now = new Date();
  var targetMap = {};
  targets.forEach(function(t) { targetMap[t.customerId] = t; });

  var allCustomers = readObjects_(DB.CUSTOMERS) || [];
  var allConns = readObjects_(DB.CONNECTIONS) || [];
  var allPorts = readObjects_(DB.PORT) || [];
  var allIssues = readObjects_(DB.ISSUES) || [];
  var allIpamAddrs = readObjects_(DB.IPAM_ADDRESSES) || [];
  var allIpamSubs = readObjects_(DB.IPAM_SUBNETS) || [];

  var portById = {};
  allPorts.forEach(function(p) { portById[clean_(p.PORT_ID)] = p; });

  var dirtyCustomers = [];
  var dirtyConns = [];
  var dirtyPortsMap = {};
  var dirtyIssues = [];
  var dirtyIpamAddrs = [];
  var dirtyIpamSubs = [];
  var details = [];

  // 1. Archive fake client interconnections & reclassify physical switch ports
  allConns.forEach(function(cn) {
    if (isTrue_(cn.IS_DELETED)) return;
    var cid = clean_(cn.CUSTOMER_ID);
    var tMeta = targetMap[cid];
    if (!tMeta) return;

    var pid = clean_(cn.PORT_ID);
    var port = portById[pid];
    if (port) {
      if (tMeta.category === "CLI_ARTIFACT") {
        if (clean_(port.PORT_ROLE) !== "Uplink") {
          port.ASSIGNMENT_STATUS = "Available";
        }
        if (clean_(port.UPLINK_TARGET).toUpperCase() === tMeta.customerName.toUpperCase()) {
          port.UPLINK_TARGET = "";
        }
      } else {
        port.PORT_ROLE = "Uplink";
        port.ASSIGNMENT_POLICY = "Shared";
        port.UPLINK_TARGET = tMeta.targetUplinkLabel;
        port.ASSIGNMENT_STATUS = "Uplink Connected";
        var infraTag = "[INFRA: " + tMeta.category + "]";
        var curNotes = clean_(port.NOTES);
        if (curNotes.indexOf(infraTag) === -1) {
          port.NOTES = curNotes ? (curNotes + " · " + infraTag) : (tMeta.customerName + " · " + infraTag);
        }
      }
      dirtyPortsMap[pid] = port;
    }

    cn.IS_DELETED = true;
    cn.CONNECTION_STATUS = "Inactive";
    cn.INTERCONNECTION_NOTES = [
      clean_(cn.INTERCONNECTION_NOTES),
      "[RECLASSIFIED_INFRA: " + tMeta.categoryLabel + "]"
    ].filter(Boolean).join(" · ");
    cn.UPDATED_AT = now;
    cn.UPDATED_BY = actor;
    dirtyConns.push(cn);
  });

  // 2. Detach from IPAM customers & re-tag IPAM role to Infrastructure / Management / PTP Link
  allIpamAddrs.forEach(function(a) {
    if (isTrue_(a.IS_DELETED)) return;
    var tMeta = targetMap[clean_(a.CUSTOMER_ID)];
    if (!tMeta) return;
    var catMeta = INFRA_PORT_CATEGORIES[tMeta.category];
    a.CUSTOMER_ID = "";
    a.ASSIGNMENT_TYPE = (catMeta && catMeta.ipamRole) || "Infrastructure";
    a.MATCH_STATUS = "Infrastructure";
    a.MATCH_NOTE = "Direklasifikasi dari pelanggan non-komersial (" + tMeta.categoryLabel + ")";
    a.UPDATED_AT = now;
    a.UPDATED_BY = actor;
    dirtyIpamAddrs.push(a);
  });
  allIpamSubs.forEach(function(sb) {
    if (isTrue_(sb.IS_DELETED)) return;
    var tMeta = targetMap[clean_(sb.CUSTOMER_ID)];
    if (!tMeta) return;
    var catMeta = INFRA_PORT_CATEGORIES[tMeta.category];
    sb.CUSTOMER_ID = "";
    sb.ROLE = (catMeta && catMeta.ipamRole) || "Infrastructure";
    sb.MATCH_STATUS = "Infrastructure";
    sb.MATCH_NOTE = "Direklasifikasi dari pelanggan non-komersial (" + tMeta.categoryLabel + ")";
    sb.UPDATED_AT = now;
    sb.UPDATED_BY = actor;
    dirtyIpamSubs.push(sb);
  });

  // 3. Soft-archive non-customer records from MASTER_PELANGGAN
  allCustomers.forEach(function(c) {
    if (isTrue_(c.IS_DELETED)) return;
    var cid = clean_(c.CUSTOMER_ID);
    var tMeta = targetMap[cid];
    if (!tMeta) return;

    c.IS_DELETED = true;
    c.CUSTOMER_STATUS = "Reclassified";
    c.DELETED_AT = now;
    c.DELETED_BY = actor;
    c.UPDATED_AT = now;
    c.UPDATED_BY = actor;
    var tag = "[NON_CUSTOMER_INFRA: " + tMeta.category + " / " + tMeta.categoryLabel + "]";
    c.NOTES = clean_(c.NOTES) ? (clean_(c.NOTES) + " | " + tag) : tag;
    dirtyCustomers.push(c);

    details.push({
      customerId: cid,
      customerName: tMeta.customerName,
      category: tMeta.category,
      categoryLabel: tMeta.categoryLabel,
      targetUplinkLabel: tMeta.targetUplinkLabel,
      portsUpdated: tMeta.linkedPortCount
    });

    logAction_(actor, "RECLASSIFY_INFRA", "CUSTOMER", cid,
      "Mengeluarkan non-pelanggan '" + tMeta.customerName + "' dari MASTER_PELANGGAN -> " + tMeta.categoryLabel +
      (tMeta.linkedPortCount ? (" (" + tMeta.linkedPortCount + " port switch diubah ke Uplink/Infra)") : ""));
  });

  // 4. Resolve all open DATA_ISSUES for these reclassified records (clears false PHONE_OR_EMAIL queue!)
  allIssues.forEach(function(iss) {
    if (clean_(iss.ISSUE_STATUS) === "Resolved") return;
    if (!targetMap[clean_(iss.CUSTOMER_ID)]) return;
    iss.ISSUE_STATUS = "Resolved";
    iss.RESOLVED_AT = now;
    dirtyIssues.push(iss);
  });

  var dirtyPorts = Object.keys(dirtyPortsMap).map(function(k) { return dirtyPortsMap[k]; });
  if (dirtyPorts.length > 0) writeObjectsBatch_(DB.PORT, dirtyPorts);
  if (dirtyConns.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConns);
  if (dirtyCustomers.length > 0) writeObjectsBatch_(DB.CUSTOMERS, dirtyCustomers);
  if (dirtyIssues.length > 0) writeObjectsBatch_(DB.ISSUES, dirtyIssues);
  if (dirtyIpamAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyIpamAddrs);
  if (dirtyIpamSubs.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtyIpamSubs);

  if (dirtyCustomers.length > 0 && !options.skipValidation) {
    runBatchValidationNoLock_(actor, { skipNotifications: true });
  }
  invalidateAllCaches_();

  var afterAudit = auditNonCustomerInfraRecordsInternal_({});
  return {
    success: true,
    reclassifiedCount: dirtyCustomers.length,
    portsUpdated: dirtyPorts.length,
    connectionsArchived: dirtyConns.length,
    issuesResolved: dirtyIssues.length,
    ipamUpdated: dirtyIpamAddrs.length + dirtyIpamSubs.length,
    details: details,
    remainingHighConfidence: afterAudit.summary.highConfidence,
    remainingTotal: afterAudit.summary.totalNonCustomerInfra,
    message: "Reklasifikasi selesai: " + dirtyCustomers.length + " entitas non-pelanggan dikeluarkan dari MASTER_PELANGGAN, " +
      dirtyPorts.length + " port switch diperbarui ke peran Infrastruktur/Uplink, dan " + dirtyIssues.length + " issue palsu diselesaikan."
  };
}

function apiAuditNonCustomerInfra(sessionToken, filters) {
  requireAuth_(sessionToken, "customer:view");
  return auditNonCustomerInfraRecordsInternal_(filters || {});
}

function apiReclassifyNonCustomerInfra(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    return reclassifyInfraCustomersNoLock_(auth.actor, options || {});
  });
}
