/******************************************************
 * PORTSERVICE.JS
 * Pengelolaan MASTER_PORT, klasifikasi arah (Client/Uplink),
 * batch generate jumlah port, dan impact check perubahan.
 ******************************************************/

function normalizePortRole_(role) {
  return clean_(role).toLowerCase() === "uplink" ? "Uplink" : "Client";
}

function isBondingPortName_(name) {
  var s = clean_(name);
  if (!s) return false;
  return /^(?:Po\d+|Port-?Channel\s*\d+|Port-?aggregator\s*\d+|Ag\d+|AggregatePort\s*\d+|Eth-?Trunk\s*\d+|ae\d+|BAGG\d+|Bridge-?Aggregation\s*\d+|Trk\d+|lag-?\s*\d+|bonding[a-z0-9_-]*|bond\d+|smartgroup\s*\d+|sa\d+|LAG\s*\d+)$/i.test(s);
}

function normalizeBondingName_(rawName, fallbackPrefix) {
  var s = clean_(rawName);
  if (!s) return "";
  var m;
  if ((m = s.match(/^(?:Port-?Channel|Po)\s*(\d+)$/i))) return "Po" + parseInt(m[1], 10);
  if ((m = s.match(/^Port-?aggregator\s*(\d+)$/i))) return "Port-aggregator" + parseInt(m[1], 10);
  if ((m = s.match(/^(?:AggregatePort|Ag)\s*(\d+)$/i))) return "Ag" + parseInt(m[1], 10);
  if ((m = s.match(/^Eth-?Trunk\s*(\d+)$/i))) return "Eth-Trunk" + parseInt(m[1], 10);
  if ((m = s.match(/^ae\s*(\d+)$/i))) return "ae" + parseInt(m[1], 10);
  if ((m = s.match(/^(?:Bridge-?Aggregation|BAGG)\s*(\d+)$/i))) return "BAGG" + parseInt(m[1], 10);
  if ((m = s.match(/^Trk\s*(\d+)$/i))) return "Trk" + parseInt(m[1], 10);
  if ((m = s.match(/^smartgroup\s*(\d+)$/i))) return "smartgroup" + parseInt(m[1], 10);
  if ((m = s.match(/^sa\s*(\d+)$/i))) return "sa" + parseInt(m[1], 10);
  if ((m = s.match(/^bond\s*(\d+)$/i))) return "bond" + parseInt(m[1], 10);
  if ((m = s.match(/^lag-?\s*(\d+)$/i))) {
    var pref = clean_(fallbackPrefix);
    return (pref && /^lag-?$/i.test(pref) ? pref : "lag") + parseInt(m[1], 10);
  }
  if ((m = s.match(/^bonding[\s_-]*([a-z0-9_-]+)$/i))) return "bonding" + m[1];
  if (/^\d+$/.test(s) && clean_(fallbackPrefix)) return clean_(fallbackPrefix) + parseInt(s, 10);
  return s;
}

function isBondingPortRow_(port) {
  if (!port) return false;
  var pt = clean_(port.PORT_TYPE).toLowerCase();
  if (pt.indexOf("lag") !== -1 || pt.indexOf("bonding") !== -1 || pt.indexOf("port-channel") !== -1 || pt.indexOf("eth-trunk") !== -1 || pt.indexOf("aggregate") !== -1) {
    return true;
  }
  return isBondingPortName_(port.PORT_NAME);
}

function extractBondingGroupFromText_(uplinkTarget, notes) {
  var combined = [clean_(uplinkTarget), clean_(notes)].filter(Boolean).join(" ");
  if (!combined) return "";
  var m = combined.match(/\b(Port-?Channel\s*\d+|Po\d+|AggregatePort\s*\d+|Ag\d+|Eth-?Trunk\s*\d+|ae\d+|Bridge-?Aggregation\s*\d+|BAGG\d+|Trk\d+|lag\s*\d+|bonding[a-z0-9_-]*)\b/i);
  return m ? normalizeBondingName_(m[1]) : "";
}

function parsePortSpeedGbps_(portType) {
  var s = clean_(portType).toUpperCase();
  var m = s.match(/(\d+(?:\.\d+)?)\s*G/);
  if (m) return parseFloat(m[1]) || 0;
  var mb = s.match(/(\d+(?:\.\d+)?)\s*M/);
  if (mb) return (parseFloat(mb[1]) || 0) / 1000;
  return 0;
}

function detectSwitchBondingSpec_(vendor, model, hostname, existingSwPorts) {
  var upper = [clean_(vendor), clean_(model), clean_(hostname)].join(" ").toUpperCase();
  var spec = null;

  // Priority 1: Observe actual bonding naming already present on this switch (CLI or manual)
  var existingNames = [];
  (existingSwPorts || []).forEach(function(p) {
    var bg = clean_(p.BONDING_GROUP) || (isBondingPortRow_(p) ? normalizeBondingName_(p.PORT_NAME) : extractBondingGroupFromText_(p.UPLINK_TARGET, p.NOTES));
    if (bg && existingNames.indexOf(bg) === -1) existingNames.push(bg);
  });

  if (existingNames.length > 0) {
    var firstBg = existingNames[0];
    if (/^Eth-Trunk/i.test(firstBg)) {
      spec = { prefix: "Eth-Trunk", fullPrefix: "Eth-Trunk", label: "Eth-Trunk (Huawei VRP)", cliKind: "eth-trunk", startNumber: 1, detectedFrom: "existing" };
    } else if (/^Ag\d/i.test(firstBg)) {
      spec = { prefix: "Ag", fullPrefix: "AggregatePort", label: "AggregatePort / Ag (Ruijie)", cliKind: "ag", startNumber: 1, detectedFrom: "existing" };
    } else if (/^ae\d/i.test(firstBg)) {
      spec = { prefix: "ae", fullPrefix: "ae", label: "Aggregated Ethernet / ae (Juniper)", cliKind: "ae", startNumber: 0, detectedFrom: "existing" };
    } else if (/^BAGG\d/i.test(firstBg)) {
      spec = { prefix: "BAGG", fullPrefix: "Bridge-Aggregation", label: "Bridge-Aggregation / BAGG (H3C)", cliKind: "bagg", startNumber: 1, detectedFrom: "existing" };
    } else if (/^Trk\d/i.test(firstBg)) {
      spec = { prefix: "Trk", fullPrefix: "Trk", label: "Trunk / Trk (HP Aruba)", cliKind: "trk", startNumber: 1, detectedFrom: "existing" };
    } else if (/^lag\d/i.test(firstBg)) {
      spec = { prefix: "lag", fullPrefix: "lag", label: "LAG (Aruba CX)", cliKind: "lag", startNumber: 1, detectedFrom: "existing" };
    } else if (/^bonding/i.test(firstBg)) {
      spec = { prefix: "bonding", fullPrefix: "bonding", label: "Bonding (MikroTik)", cliKind: "bonding", startNumber: 1, detectedFrom: "existing" };
    } else if (/^Po\d/i.test(firstBg)) {
      spec = { prefix: "Po", fullPrefix: "Port-Channel", label: "Port-Channel / Po", cliKind: "po", startNumber: 1, detectedFrom: "existing" };
    }
  }

  // Priority 2: Vendor / model / hostname hardware signature (check Ruijie before Huawei so RG-S5750 matches Ruijie)
  if (!spec) {
    if (/RUIJIE|RG-S|REYEE|\bFS\b|S5860|S5850|N8550/.test(upper)) {
      spec = { prefix: "Ag", fullPrefix: "AggregatePort", label: "AggregatePort / Ag (Ruijie)", cliKind: "ag", startNumber: 1, detectedFrom: "vendor" };
    } else if (/HUAWEI|CE\d{4}|S57\d{2}|S67\d{2}|S53\d{2}|NE\d{2}|SW-HW\b/.test(upper)) {
      spec = { prefix: "Eth-Trunk", fullPrefix: "Eth-Trunk", label: "Eth-Trunk (Huawei VRP)", cliKind: "eth-trunk", startNumber: 1, detectedFrom: "vendor" };
    } else if (/JUNIPER|QFX|EX\d{4}|MX\d{2,3}|SRX|PTX|JUNOS/.test(upper)) {
      spec = { prefix: "ae", fullPrefix: "ae", label: "Aggregated Ethernet / ae (Juniper)", cliKind: "ae", startNumber: 0, detectedFrom: "vendor" };
    } else if (/MIKROTIK|CRS\d|CCR\d|RB\d{3,4}|ROUTEROS/.test(upper)) {
      spec = { prefix: "bonding", fullPrefix: "bonding", label: "Bonding (MikroTik)", cliKind: "bonding", startNumber: 1, detectedFrom: "vendor" };
    } else if (/H3C|COMWARE|S5130|S5560|S5820|S6800/.test(upper)) {
      spec = { prefix: "BAGG", fullPrefix: "Bridge-Aggregation", label: "Bridge-Aggregation / BAGG (H3C)", cliKind: "bagg", startNumber: 1, detectedFrom: "vendor" };
    } else if (/ARUBA|PROCURVE|2930|6300|8320|8360|8400/.test(upper)) {
      spec = { prefix: "lag", fullPrefix: "lag", label: "LAG / Trk (Aruba / HP)", cliKind: "lag", startNumber: 1, detectedFrom: "vendor" };
    } else if (/ARISTA|DCS-|EOS|CISCO|NEXUS|N9K|N3K|CATALYST|C9\d{3}|WS-C|DELL|OS10|FORCE10/.test(upper)) {
      spec = { prefix: "Po", fullPrefix: "Port-Channel", label: "Port-Channel / Po (Arista / Cisco / Dell)", cliKind: "po", startNumber: 1, detectedFrom: "vendor" };
    } else if (typeof detectSwitchBondingFromCatalog_ === "function" && detectSwitchBondingFromCatalog_(upper)) {
      spec = detectSwitchBondingFromCatalog_(upper);
    } else {
      spec = { prefix: "Po", fullPrefix: "Port-Channel", label: "Port-Channel / LAG", cliKind: "po", startNumber: 1, detectedFrom: "default" };
    }
  }

  // Suggest next free bonding number
  var usedNums = {};
  existingNames.forEach(function(nm) {
    var m = nm.match(/(\d+)$/);
    if (m) usedNums[parseInt(m[1], 10)] = true;
  });
  var nextNum = spec.startNumber;
  while (usedNums[nextNum]) nextNum++;
  spec.nextSuggestedName = spec.prefix + nextNum;
  spec.examples = [spec.prefix + spec.startNumber, spec.prefix + (spec.startNumber + 1)];
  return spec;
}

function portPrefixTierRank_(portName) {
  var s = clean_(portName);
  if (/^(?:FastEthernet|Fa\s*\d|ether\d)/i.test(s)) return 1;
  if (/^(?:GigabitEthernet|GigaEthernet|GigE|Gi\s*\d|GE\s*\d|ge-|gei-|sfp(?!28|-?sfpplus)|combo)/i.test(s)) return 2;
  if (/^(?:Multi-?Gig|MultiGE|mge)/i.test(s)) return 2.5;
  if (/^(?:Ten-?Gig(?:abit)?E|XGigabitEthernet|TGigaEthernet|XGE|XG\s*\d|10GE|Te\s*\d|xe-|xgei-|sfp-?sfpplus)/i.test(s)) return 3;
  if (/^(?:Twenty-?FiveGig|TFGig|25GE|TF\s*\d|xxvgei-|sfp28)/i.test(s)) return 4;
  if (/^(?:FortyGig|40GE|Fo\s*\d|xlgei-|qsfpplus|qsfp(?!28))/i.test(s)) return 5;
  if (/^(?:HundredGig|100GE|Hu\s*\d|et-|cgei-|qsfp28)/i.test(s)) return 6;
  if (/^(?:TwoHundredGig|200GE)/i.test(s)) return 7;
  if (/^(?:FourHundredGig|400GE)/i.test(s)) return 8;
  return 0;
}

function naturalPortCompare_(aName, bName) {
  var aLag = isBondingPortName_(aName) ? 1 : 0;
  var bLag = isBondingPortName_(bName) ? 1 : 0;
  if (aLag !== bLag) return aLag - bLag;

  var aTier = portPrefixTierRank_(aName);
  var bTier = portPrefixTierRank_(bName);
  if (aTier > 0 && bTier > 0 && aTier !== bTier) return aTier - bTier;

  var ax = String(aName || "").split(/(\d+)/);
  var bx = String(bName || "").split(/(\d+)/);
  var len = Math.max(ax.length, bx.length);
  for (var i = 0; i < len; i++) {
    var ap = ax[i] || "";
    var bp = bx[i] || "";
    if (ap === bp) continue;
    var an = /^\d+$/.test(ap);
    var bn = /^\d+$/.test(bp);
    if (an && bn) {
      var diff = parseInt(ap, 10) - parseInt(bp, 10);
      if (diff !== 0) return diff;
    } else {
      return ap.toLowerCase().localeCompare(bp.toLowerCase());
    }
  }
  return 0;
}

function resolvePortAssignmentStatus_(port, activeCount) {
  var role = normalizePortRole_(port && port.PORT_ROLE);
  if (activeCount > 0) {
    var policy = clean_(port && port.ASSIGNMENT_POLICY).toUpperCase();
    return (policy === "SHARED" || policy === "TRUNK") ? "Shared (" + activeCount + ")" : "Assigned";
  }
  if (role === "Uplink" && clean_(port && port.UPLINK_TARGET)) {
    return "Uplink Connected";
  }
  return "Available";
}

function computePortAllocationMap_(auth) {
  var custMap = {};
  readObjects_(DB.CUSTOMERS).forEach(function(cust) {
    if (!isTrue_(cust.IS_DELETED)) {
      custMap[clean_(cust.CUSTOMER_ID)] = cust;
    }
  });

  var conns = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) &&
      ["active", "pending"].indexOf(clean_(c.CONNECTION_STATUS).toLowerCase()) !== -1;
  });

  var map = {};
  conns.forEach(function(c) {
    var pid = clean_(c.PORT_ID);
    if (!pid) return;
    if (!map[pid]) map[pid] = [];
    var custId = clean_(c.CUSTOMER_ID);
    var cust = custMap[custId] || null;
    var canSeeCustomer = !auth || !cust || canUserAccessCustomer_(auth, cust);
    map[pid].push({
      interconnectionId: clean_(c.INTERCONNECTION_ID),
      customerId: canSeeCustomer ? custId : "",
      customerName: canSeeCustomer ? clean_(cust && cust.CUSTOMER_NAME) || custId : "Terisi (Pelanggan Terbatas)",
      companyName: canSeeCustomer ? clean_(cust && cust.COMPANY_NAME) : "",
      externalId: canSeeCustomer ? clean_(cust && cust.ID_PELANGGAN) : "",
      customerStatus: canSeeCustomer ? clean_(cust && cust.CUSTOMER_STATUS) : "",
      city: canSeeCustomer ? clean_(cust && cust.CITY) : "",
      vlanMode: clean_(c.VLAN_MODE),
      vlanId: clean_(c.VLAN_ID),
      allowedVlans: clean_(c.ALLOWED_VLANS),
      nativeVlan: clean_(c.NATIVE_VLAN),
      vlanSummary: formatVlanSummarySegment_(c) || clean_(c.VLAN_ID || c.ALLOWED_VLANS),
      connectionStatus: clean_(c.CONNECTION_STATUS) || "Active"
    });
  });
  return map;
}

function enrichPortRow_(p, allocMap) {
  var copy = toClientObject_(p);
  var role = normalizePortRole_(p.PORT_ROLE);
  var uplinkTarget = clean_(p.UPLINK_TARGET);
  var opLower = clean_(p.OPERATIONAL_STATUS).toLowerCase();
  var isInactiveOp = ["inactive", "down", "faulty"].indexOf(opLower) !== -1;
  var allocs = allocMap[clean_(p.PORT_ID)] || [];
  var isOccupied = allocs.length > 0 || (role === "Uplink" && uplinkTarget !== "" && !isInactiveOp);

  var explicitInfraTag = typeof parseExplicitInfraTag_ === "function"
    ? (parseExplicitInfraTag_(p.NOTES) || parseExplicitInfraTag_(uplinkTarget))
    : null;
  var infraCls = explicitInfraTag
    ? (explicitInfraTag.explicitClient ? null : explicitInfraTag)
    : ((role === "Uplink" && typeof classifyNetworkPortDescription_ === "function")
        ? classifyNetworkPortDescription_(uplinkTarget || clean_(p.NOTES), { isFromSwitch: true })
        : null);
  if (infraCls && infraCls.category === "CLI_ARTIFACT") infraCls = null;

  copy.PORT_ROLE = role;
  copy.INFRA_CATEGORY = infraCls ? infraCls.category : (role === "Uplink" ? "UPLINK_DOWNLINK_BACKBONE" : "");
  copy.INFRA_CATEGORY_LABEL = infraCls ? infraCls.label : (role === "Uplink" ? "Port Uplink" : "Port Arah Client");
  copy.INFRA_BADGE_CLASS = infraCls ? infraCls.badgeClass : (role === "Uplink" ? "badge-yellow" : "badge-blue");
  copy.PORT_ROLE_LABEL = copy.INFRA_CATEGORY_LABEL;
  copy.UPLINK_TARGET = uplinkTarget;
  copy.NOTES = clean_(p.NOTES);
  copy.IS_BONDING = isBondingPortRow_(p);
  copy.BONDING_GROUP = normalizeBondingName_(p.BONDING_GROUP) ||
    (copy.IS_BONDING ? normalizeBondingName_(p.PORT_NAME) : extractBondingGroupFromText_(uplinkTarget, p.NOTES));
  copy.ACTIVE_ALLOCATIONS = allocs;
  copy.ACTIVE_COUNT = allocs.length;
  copy.IS_OCCUPIED = isOccupied;
  copy.ASSIGNMENT_STATUS = resolvePortAssignmentStatus_(copy, allocs.length);
  if (allocs.length > 0) {
    copy.CONNECTED_SUMMARY = allocs.map(function(a) {
      return a.customerName + (a.vlanSummary ? " (" + a.vlanSummary + ")" : "");
    }).join(", ");
  } else if (role === "Uplink" && uplinkTarget) {
    copy.CONNECTED_SUMMARY = "Uplink → " + uplinkTarget;
  } else {
    copy.CONNECTED_SUMMARY = "";
  }
  return copy;
}

function apiGetPortsBySwitch(sessionToken, switchId, includeInactive) {
  var auth = requireAuth_(sessionToken, "master:view");
  var targetSw = clean_(switchId);
  var rows = readObjects_(DB.PORT);
  if (targetSw) {
    rows = rows.filter(function(p) { return clean_(p.SWITCH_ID) === targetSw; });
  }
  if (!isTrue_(includeInactive)) {
    rows = rows.filter(function(p) {
      return clean_(p.OPERATIONAL_STATUS).toLowerCase() !== "inactive";
    });
  }

  rows.sort(function(a, b) {
    var swDiff = clean_(a.SWITCH_ID).localeCompare(clean_(b.SWITCH_ID));
    if (swDiff !== 0) return swDiff;
    return naturalPortCompare_(a.PORT_NAME, b.PORT_NAME);
  });

  var allocMap = computePortAllocationMap_(auth);
  return rows.map(function(p) {
    return enrichPortRow_(p, allocMap);
  });
}

function getPortImpact_(portId) {
  var activeConns = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && clean_(c.PORT_ID) === clean_(portId);
  });
  return {
    activeConnectionCount: activeConns.length,
    customerIds: uniqueStrings_(activeConns.map(function(c) { return clean_(c.CUSTOMER_ID); }))
  };
}

function apiSavePort(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var portId = clean_(payload.portId);
    var switchId = clean_(payload.switchId);
    var portName = clean_(payload.portName);
    var portType = clean_(payload.portType) || "10G SFP+";
    var opStatus = clean_(payload.operationalStatus) || "Up";
    var policy = clean_(payload.assignmentPolicy) || "Dedicated";
    var portRole = normalizePortRole_(payload.portRole);
    var uplinkTarget = clean_(payload.uplinkTarget);
    var notes = clean_(payload.notes);
    var bondingGroup = normalizeBondingName_(payload.bondingGroup);
    var confirmImpact = isTrue_(payload.confirmImpact);

    if (!switchId) throw new Error("Switch wajib dipilih.");
    var sw = findById_(DB.SWITCH, "SWITCH_ID", switchId);
    if (!sw) throw new Error("Switch tidak ditemukan.");
    if (!portName) throw new Error("Nama port wajib diisi (contoh: Ethernet1/24).");

    var all = readObjects_(DB.PORT);
    var dup = all.find(function(p) {
      return clean_(p.SWITCH_ID) === switchId &&
        clean_(p.PORT_NAME).toLowerCase() === portName.toLowerCase() &&
        clean_(p.PORT_ID) !== portId;
    });
    if (dup) throw new Error("Port '" + portName + "' sudah ada di switch ini.");

    var allocMap = computePortAllocationMap_(auth);
    var existingAllocs = portId ? (allocMap[portId] || []) : [];

    if (portId) {
      var existing = findById_(DB.PORT, "PORT_ID", portId);
      if (!existing) throw new Error("Port tidak ditemukan.");

      var becomingUnavailable = ["inactive", "down", "faulty"].indexOf(opStatus.toLowerCase()) !== -1;
      var policyRestricted = policy.toLowerCase() === "dedicated" && existingAllocs.length > 1;
      var parentChanged = clean_(existing.SWITCH_ID) !== switchId;
      var switchingToUplinkWithClients = portRole === "Uplink" && existingAllocs.length > 0;

      if (policyRestricted) {
        throw new Error("Port saat ini dipakai bersama oleh " + existingAllocs.length + " interkoneksi sehingga tidak bisa diubah ke Dedicated.");
      }

      if ((becomingUnavailable || parentChanged || switchingToUplinkWithClients) && existingAllocs.length > 0 && !confirmImpact) {
        return {
          requiresConfirmation: true,
          impact: { activeConnectionCount: existingAllocs.length },
          message: switchingToUplinkWithClients
            ? "Port ini sedang digunakan oleh " + existingAllocs.length + " interkoneksi pelanggan. Mengubah arah ke Uplink akan menandai interkoneksi pelanggan tersebut tidak valid. Lanjutkan?"
            : "Port ini sedang digunakan oleh " + existingAllocs.length + " interkoneksi pelanggan. Lanjutkan perubahan?"
        };
      }

      existing.SWITCH_ID = switchId;
      existing.PORT_NAME = portName;
      existing.PORT_TYPE = portType;
      existing.OPERATIONAL_STATUS = opStatus;
      existing.ASSIGNMENT_POLICY = policy;
      existing.PORT_ROLE = portRole;
      existing.UPLINK_TARGET = portRole === "Uplink" ? uplinkTarget : "";
      existing.NOTES = notes;
      if (payload.bondingGroup !== undefined) {
        existing.BONDING_GROUP = bondingGroup;
      }
      existing.ASSIGNMENT_STATUS = resolvePortAssignmentStatus_(existing, existingAllocs.length);
      writeObject_(DB.PORT, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "MASTER_PORT", portId, "Memperbarui Port " + portName + " (" + portRole + ", " + opStatus + ", " + policy + ")");

      if (becomingUnavailable || parentChanged || switchingToUplinkWithClients) {
        existingAllocs.forEach(function(a) { validateCustomer_(a.customerId); });
      }

      return { success: true, portId: portId, message: "Port berhasil diperbarui." };
    } else {
      var newId = generateSequentialId_("PRT", all, "PORT_ID", 4);
      var newRow = {
        PORT_ID: newId,
        SWITCH_ID: switchId,
        PORT_NAME: portName,
        PORT_TYPE: portType,
        OPERATIONAL_STATUS: opStatus,
        ASSIGNMENT_POLICY: policy,
        PORT_ROLE: portRole,
        UPLINK_TARGET: portRole === "Uplink" ? uplinkTarget : "",
        NOTES: notes,
        BONDING_GROUP: bondingGroup,
        ASSIGNMENT_STATUS: "Available"
      };
      newRow.ASSIGNMENT_STATUS = resolvePortAssignmentStatus_(newRow, 0);
      appendObject_(DB.PORT, newRow);
      logAction_(auth.actor, "CREATE", "MASTER_PORT", newId, "Menambahkan Port " + portName + " (" + portRole + ") pada Switch " + sw.HOSTNAME);
      return { success: true, portId: newId, message: "Port berhasil ditambahkan." };
    }
  });
}

function generateSwitchPortsInternal_(auth, sw, spec) {
  spec = spec || {};
  var switchId = clean_(sw && sw.SWITCH_ID);
  if (!switchId) throw new Error("Switch tidak ditemukan.");

  var count = parseInt(spec.portCount, 10);
  if (isNaN(count) || count < 1 || count > 128) {
    throw new Error("Jumlah port harus diisi angka antara 1 sampai 128.");
  }

  var prefix = spec.prefix === undefined || spec.prefix === null
    ? "Ethernet1/"
    : String(spec.prefix).replace(/[\r\n]+/g, "").trimStart();
  var startNum = spec.startNumber !== undefined && spec.startNumber !== ""
    ? parseInt(spec.startNumber, 10)
    : 1;
  if (isNaN(startNum) || startNum < 0) startNum = 1;

  var portType = clean_(spec.portType) || "10G SFP+";
  var opStatus = clean_(spec.operationalStatus) || "Up";
  var clientPolicy = clean_(spec.assignmentPolicy) || "Dedicated";
  var roleModeRaw = clean_(spec.roleMode).toLowerCase();
  var roleMode = roleModeRaw === "uplink" ? "Uplink" : (roleModeRaw === "mixed" ? "Mixed" : "Client");
  var uplinkCount = roleMode === "Uplink"
    ? count
    : (roleMode === "Mixed" ? Math.min(count, Math.max(0, parseInt(spec.uplinkCount, 10) || 0)) : 0);
  var uplinkPolicy = clean_(spec.uplinkPolicy) || (roleMode === "Uplink" ? clientPolicy : "Trunk");
  var uplinkType = clean_(spec.uplinkType);
  var uplinkTarget = clean_(spec.uplinkTarget);
  var notes = clean_(spec.notes);

  var resolvedBanks = Array.isArray(spec.portBanks) && spec.portBanks.length > 0 ? spec.portBanks : null;
  if (!resolvedBanks) {
    var autoSpec = detectSwitchPortSpec_(sw.VENDOR, sw.MODEL, sw.HOSTNAME);
    if (autoSpec && autoSpec.portCount === count && (!clean_(spec.portType) || clean_(spec.portType) === autoSpec.portType)) {
      resolvedBanks = autoSpec.banks;
    }
  }
  var expandedRates = [];
  var expandedPrefixes = [];
  if (resolvedBanks) {
    resolvedBanks.forEach(function(bk) {
      var bkCnt = parseInt(bk && bk.count, 10) || 0;
      var bkRate = clean_(bk && bk.portType) || portType;
      var bkPref = (bk && bk.prefix !== undefined && bk.prefix !== null && String(bk.prefix) !== "") ? String(bk.prefix) : prefix;
      for (var bi = 0; bi < bkCnt; bi++) {
        expandedRates.push(bkRate);
        expandedPrefixes.push(bkPref);
      }
    });
  }

  var replaceExistingSameSlot = isTrue_(spec.replaceExistingSameSlot);
  var allPorts = readObjects_(DB.PORT);
  var swPorts = [];
  var existingNames = {};
  var swPortsByTailNum = {};

  var extractSingleTailNum = function(portName) {
    var pn = clean_(portName).replace(/\s+/g, "");
    if (!pn) return null;
    // Skip multi-lane breakout sub-ports (/2, /3, /4) so they don't collide
    var slashM = pn.match(/^(?:Ethernet|Eth|Et)?(\d+)\/(\d+)$/i);
    if (slashM && parseInt(slashM[1], 10) >= 2) return null;
    var numM = pn.match(/^(?:(?:TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|Ethernet|Eth|Et|Gi|Te|TF|Fo|Hu|Fa|Port\s*|sfp-sfpplus|ether)?(?:1\/0\/|1\/|0\/)?)(\d+)$/i);
    return numM ? parseInt(numM[1], 10) : null;
  };

  allPorts.forEach(function(p) {
    if (clean_(p.SWITCH_ID) === switchId) {
      swPorts.push(p);
      existingNames[clean_(p.PORT_NAME).toLowerCase()] = p;
      if (!isBondingPortRow_(p)) {
        var tn = extractSingleTailNum(p.PORT_NAME);
        if (tn !== null) {
          if (!swPortsByTailNum[tn]) swPortsByTailNum[tn] = [];
          swPortsByTailNum[tn].push(p);
        }
      }
    }
  });

  var allConns = replaceExistingSameSlot ? readObjects_(DB.CONNECTIONS) : [];
  var swConns = allConns.filter(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.SWITCH_ID) === switchId; });

  var nextIdBase = generateSequentialId_("PRT", allPorts, "PORT_ID", 4);
  var nextNumMatch = nextIdBase.match(/^PRT-(\d+)$/i);
  var nextNum = nextNumMatch ? parseInt(nextNumMatch[1], 10) : (allPorts.length + 1);

  var toCreate = [];
  var toUpdateMap = {};
  var dirtyConnsMap = {};
  var toDeleteGhosts = [];
  var deletedGhostIds = {};
  var skipped = [];
  var updatedCount = 0;

  for (var i = 0; i < count; i++) {
    var num = startNum + i;
    var itemPrefix = expandedPrefixes[i] !== undefined ? expandedPrefixes[i] : prefix;
    var pName = clean_(itemPrefix + num);
    if (!pName) continue;

    var isUplink = i >= (count - uplinkCount);
    var pRole = isUplink ? "Uplink" : "Client";
    var baseRate = expandedRates[i] || portType;
    var resolvedRate = isUplink && uplinkType ? uplinkType : baseRate;

    var exByName = existingNames[pName.toLowerCase()];
    var sameNumList = replaceExistingSameSlot
      ? (swPortsByTailNum[num] || []).filter(function(p) { return !deletedGhostIds[p.PORT_ID]; })
      : [];

    if (replaceExistingSameSlot && (exByName || sameNumList.length > 0)) {
      var survivor = exByName || null;
      if (!survivor && sameNumList.length > 0) {
        var connIdx = sameNumList.findIndex(function(p) {
          return swConns.some(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === clean_(p.PORT_ID); });
        });
        survivor = sameNumList[connIdx >= 0 ? connIdx : 0];
      }
      var oldPortName = survivor.PORT_NAME;
      var changed = false;
      if (clean_(survivor.PORT_NAME) !== pName) {
        delete existingNames[clean_(survivor.PORT_NAME).toLowerCase()];
        survivor.PORT_NAME = pName;
        existingNames[pName.toLowerCase()] = survivor;
        changed = true;
      }
      if (resolvedRate && clean_(survivor.PORT_TYPE) !== resolvedRate) {
        survivor.PORT_TYPE = resolvedRate;
        changed = true;
      }
      if (changed && survivor._row) {
        toUpdateMap[survivor.PORT_ID] = survivor;
        updatedCount++;
      }

      // Update KETERANGAN_DATA_CENTER on connections kept on renamed survivor
      if (clean_(oldPortName) !== pName) {
        swConns.forEach(function(cn) {
          if (!isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === clean_(survivor.PORT_ID)) {
            cn.KETERANGAN_DATA_CENTER = clean_(cn.KETERANGAN_DATA_CENTER).replace(" / " + oldPortName + " / ", " / " + pName + " / ");
            cn.UPDATED_AT = new Date();
            cn.UPDATED_BY = auth.actor;
            if (cn._row) dirtyConnsMap[cn.INTERCONNECTION_ID] = cn;
          }
        });
      }

      // Consolidate duplicate ghost rows for the same slot number (e.g. old Gi0/ + 20 + Te0/)
      sameNumList.forEach(function(dupP) {
        if (clean_(dupP.PORT_ID) === clean_(survivor.PORT_ID)) return;
        var dupPid = clean_(dupP.PORT_ID);
        var survPid = clean_(survivor.PORT_ID);
        var survConns = swConns.filter(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === survPid; });
        swConns.forEach(function(gcn) {
          if (isTrue_(gcn.IS_DELETED) || clean_(gcn.PORT_ID) !== dupPid) return;
          var hasDupConn = survConns.some(function(scn) {
            return clean_(scn.CUSTOMER_ID) === clean_(gcn.CUSTOMER_ID) &&
              clean_(scn.VLAN_ID) === clean_(gcn.VLAN_ID) &&
              clean_(scn.ALLOWED_VLANS) === clean_(gcn.ALLOWED_VLANS);
          });
          if (hasDupConn) {
            gcn.IS_DELETED = true;
          } else {
            gcn.PORT_ID = survPid;
            gcn.KETERANGAN_DATA_CENTER = clean_(gcn.KETERANGAN_DATA_CENTER).replace(" / " + dupP.PORT_NAME + " / ", " / " + pName + " / ");
            survConns.push(gcn);
          }
          gcn.UPDATED_AT = new Date();
          gcn.UPDATED_BY = auth.actor;
          if (gcn._row) dirtyConnsMap[gcn.INTERCONNECTION_ID] = gcn;
        });
        deletedGhostIds[dupPid] = true;
        if (dupP._row) toDeleteGhosts.push(dupP);
      });
      continue;
    }

    if (exByName) {
      skipped.push(pName);
      continue;
    }

    var seq = String(nextNum++);
    while (seq.length < 4) seq = "0" + seq;
    var row = {
      PORT_ID: "PRT-" + seq,
      SWITCH_ID: switchId,
      PORT_NAME: pName,
      PORT_TYPE: resolvedRate,
      OPERATIONAL_STATUS: opStatus,
      ASSIGNMENT_POLICY: isUplink ? uplinkPolicy : clientPolicy,
      ASSIGNMENT_STATUS: (isUplink && uplinkTarget) ? "Uplink Connected" : "Available",
      PORT_ROLE: pRole,
      UPLINK_TARGET: isUplink ? uplinkTarget : "",
      NOTES: notes
    };
    existingNames[pName.toLowerCase()] = row;
    toCreate.push(row);
  }

  var toUpdateList = Object.keys(toUpdateMap).map(function(k) { return toUpdateMap[k]; });
  var dirtyConnsList = Object.keys(dirtyConnsMap).map(function(k) { return dirtyConnsMap[k]; });

  if (toCreate.length === 0 && toUpdateList.length === 0 && toDeleteGhosts.length === 0) {
    throw new Error("Semua port (" + count + ") dengan prefix '" + prefix + "' mulai " + startNum + " sudah ada di switch " + sw.HOSTNAME + ".");
  }

  if (toCreate.length > 0) appendObjectsBatch_(DB.PORT, toCreate);
  if (toUpdateList.length > 0) writeObjectsBatch_(DB.PORT, toUpdateList);
  if (dirtyConnsList.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConnsList);
  if (toDeleteGhosts.length > 0) {
    toDeleteGhosts.sort(function(a, b) { return b._row - a._row; }).forEach(function(g) {
      deleteRowPermanent_(DB.PORT, g._row);
    });
  }

  var clientCreated = toCreate.filter(function(r) { return r.PORT_ROLE === "Client"; }).length;
  var uplinkCreated = toCreate.length - clientCreated;
  logAction_(
    auth.actor,
    "CREATE",
    "MASTER_PORT",
    switchId,
    "Generate/Update port Switch " + sw.HOSTNAME + " (+" + toCreate.length + " baru, " + updatedCount + " diperbarui, " + toDeleteGhosts.length + " duplikat dirapikan)"
  );

  var msgOut = toCreate.length > 0 && updatedCount === 0
    ? (toCreate.length + " port berhasil dibuat di " + sw.HOSTNAME + " (" + clientCreated + " Client, " + uplinkCreated + " Uplink" + (skipped.length ? ", " + skipped.length + " sudah ada" : "") + ").")
    : ("Port " + sw.HOSTNAME + " berhasil diperbarui: " + updatedCount + " prefix/rate disinkronkan, +" + toCreate.length + " port baru" + (toDeleteGhosts.length ? (", " + toDeleteGhosts.length + " duplikat dibersihkan") : "") + ".");

  return {
    success: true,
    switchId: switchId,
    createdCount: toCreate.length,
    updatedCount: updatedCount,
    cleanedDuplicates: toDeleteGhosts.length,
    clientCreated: clientCreated,
    uplinkCreated: uplinkCreated,
    skippedCount: skipped.length,
    portIds: toCreate.map(function(r) { return r.PORT_ID; }),
    message: msgOut
  };
}

function apiGenerateSwitchPorts(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};
  return withLock_(function() {
    var switchId = clean_(payload.switchId);
    if (!switchId) throw new Error("Switch wajib dipilih.");
    var sw = findById_(DB.SWITCH, "SWITCH_ID", switchId);
    if (!sw) throw new Error("Switch tidak ditemukan.");
    return generateSwitchPortsInternal_(auth, sw, payload);
  });
}

function suffixToDefaultRate_(suf, upper, fallbackRate) {
  var s = String(suf || "").toUpperCase();
  if (s === "XQ" || s === "CQ") return /DCS-7050/i.test(upper) ? "40G QSFP+" : "100G QSFP28";
  if (s === "QXS" || s === "Q+" || s === "Q" || s === "XC") return "40G QSFP+";
  if (s === "XS") return /RG-S6\d{3}|RUIJIE.*XS/i.test(upper) ? "10G SFP+" : (/CE68|QFX51|S65/i.test(upper) ? "25G SFP28" : "10G SFP+");
  if (s === "VS") return "25G SFP28";
  if (s === "S+" || s === "X") return "10G SFP+";
  if (s === "S") return /CE68|NEXUS/i.test(upper) ? "25G SFP28" : (/C9200|S57/i.test(upper) ? "10G SFP+" : "1G SFP");
  if (/^(GT|G|P|T)$/.test(s)) return /TX|TC/i.test(upper) ? "10G Copper" : "1G Copper";
  return fallbackRate || "1G Copper";
}

function prefixForRateAndSwitch_(rate, upper, defaultPrefix) {
  if (/RUIJIE|RG-S/i.test(upper)) {
    if (rate === "100G QSFP28") return "Hu0/";
    if (rate === "40G QSFP+") return "Fo0/";
    if (rate === "25G SFP28") return "TF0/";
    if (rate === "10G SFP+") return "Te0/";
    return "Gi0/";
  }
  return defaultPrefix;
}

function detectSwitchPortSpec_(vendor, model, hostname) {
  var text = [vendor, model, hostname].map(clean_).filter(Boolean).join(" ").trim();
  if (!text) return null;
  var upper = text.toUpperCase();

  var portCount = 0;
  var prefix = "Ethernet1/";
  var portType = "1G Copper";
  var secondaryCount = 0;
  var secondaryType = "10G SFP+";
  var banks = null;

  if (/ARISTA|DCS-/i.test(upper)) {
    prefix = "Ethernet1/";
    portType = /TX/i.test(upper) ? "10G Copper" : "10G SFP+";
    secondaryType = "40G QSFP+";
  } else if (/NEXUS|N9K|N3K/i.test(upper)) {
    prefix = "Ethernet1/";
    portType = /93180|25G|YC/i.test(upper) ? "25G SFP28" : (/TC|TX/i.test(upper) ? "10G Copper" : "10G SFP+");
    secondaryType = /93\d{3}/i.test(upper) ? "100G QSFP28" : "40G QSFP+";
  } else if (/CISCO|CATALYST|WS-C|C9200|C9300|C2960|C3750|C3850/i.test(upper)) {
    prefix = "Gi1/0/";
    portType = "1G Copper";
    secondaryType = "10G SFP+";
  } else if (/MIKROTIK|CRS|CCR|RB\d{3,4}/i.test(upper)) {
    var isFiberMain = /^\D*\d*-?\d+(?:S\+|XS)/i.test(upper) || /CRS317|CRS309|CRS312|CRS518|CCR2\d{3}/i.test(upper);
    prefix = isFiberMain ? "sfp-sfpplus" : "ether";
    portType = /25G|XS/i.test(upper) ? "25G SFP28" : (isFiberMain ? "10G SFP+" : "1G Copper");
    secondaryType = /Q\+|XQ/i.test(upper) ? "40G QSFP+" : "10G SFP+";
  } else if (/RUIJIE|RG-S/i.test(upper)) {
    var isRuijie1G = /S29\d{2}|S53\d{2}|S5750|24GT|48GT|24P|48P/.test(upper) && !/XS|S6\d{3}|10G/.test(upper);
    prefix = isRuijie1G ? "Gi0/" : "Te0/";
    portType = isRuijie1G ? "1G Copper" : "10G SFP+";
    secondaryType = isRuijie1G ? "10G SFP+" : "40G QSFP+";
  } else if (/HUAWEI|CE68|S57\d{2}|S67\d{2}/i.test(upper)) {
    prefix = /CE68|S67/i.test(upper) ? "10GE1/0/" : "GE0/0/";
    portType = /CE68|S67/i.test(upper) ? "10G SFP+" : "1G Copper";
    secondaryType = /CQ|6C|40G|100G/i.test(upper) ? "100G QSFP28" : "10G SFP+";
  } else if (/JUNIPER|EX\d{4}|QFX\d{4}/i.test(upper)) {
    prefix = /QFX/i.test(upper) ? "xe-0/0/" : "ge-0/0/";
    portType = /QFX/i.test(upper) ? "10G SFP+" : "1G Copper";
    secondaryType = "40G QSFP+";
  } else if (/TP-?LINK|SG\d|UNIFI|UBIQUITI|USW/i.test(upper)) {
    prefix = "Port ";
    portType = /XG|USW-PRO|AGG/i.test(upper) ? "10G SFP+" : "1G Copper";
    secondaryType = "10G SFP+";
  }

  // Datasheet-Verified Hardware Catalog (80+ models across 30+ switch vendors)
  if (typeof lookupSwitchModelCatalog_ === "function") {
    var catalogHit = lookupSwitchModelCatalog_(upper);
    if (catalogHit) return catalogHit;
  }

  // Fallback Family Detection (Arista generic DCS-*-52/64/32, Huawei/Cisco/Ruijie generic suffix patterns)
  var startNumber = 1;
  if (/QFX|EX\d{4}|JUNIPER/i.test(upper)) startNumber = 0;

  if (/DCS-7060CX|7060CX|ARISTA.*100G/i.test(upper)) {
    portCount = 34; secondaryCount = 2; prefix = "Ethernet";
    banks = [{ count: 32, portType: "100G QSFP28" }, { count: 2, portType: "10G SFP+" }];
  } else if (/QFX5200|QFX-100G/i.test(upper)) {
    portCount = 32; prefix = "et-0/0/"; startNumber = 0; portType = "100G QSFP28";
    banks = [{ count: 32, portType: "100G QSFP28" }];
  } else if (/QFX5110-32Q/i.test(upper)) {
    portCount = 32; secondaryCount = 4; prefix = "et-0/0/"; startNumber = 0;
    banks = [{ count: 28, portType: "40G QSFP+" }, { count: 4, portType: "100G QSFP28" }];
  } else if (/QFX5120-48Y/i.test(upper)) {
    portCount = 56; secondaryCount = 8; prefix = "xe-0/0/"; startNumber = 0;
    banks = [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }];
  } else if (/S6730-?H24X6C/i.test(upper)) {
    portCount = 30; secondaryCount = 6; prefix = "10GE1/0/";
    banks = [{ count: 24, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }];
  } else if (/S6730-?H48X6C/i.test(upper)) {
    portCount = 54; secondaryCount = 6; prefix = "10GE1/0/";
    banks = [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }];
  } else if (/RG-S6220-?48XS6QXS|S6220-?48XS/i.test(upper)) {
    portCount = 54; secondaryCount = 6; prefix = "Te0/"; portType = "10G SFP+";
    banks = [
      { count: 48, portType: "10G SFP+", prefix: "Te0/" },
      { count: 6, portType: "40G QSFP+", prefix: "Fo0/" }
    ];
  } else if (/RG-S6220-?24XS|S6220-?24/i.test(upper)) {
    portCount = 24; prefix = "Te0/"; portType = "10G SFP+";
    banks = [{ count: 24, portType: "10G SFP+", prefix: "Te0/" }];
  } else if (/RG-S6120-?20XS4VS2QXS/i.test(upper)) {
    portCount = 26; secondaryCount = 6; prefix = "Te0/"; portType = "10G SFP+";
    banks = [
      { count: 20, portType: "10G SFP+", prefix: "Te0/" },
      { count: 4, portType: "25G SFP28", prefix: "TF0/" },
      { count: 2, portType: "40G QSFP+", prefix: "Fo0/" }
    ];
  } else if (/RG-S6510-?48VS8CQ|RG-S6520/i.test(upper)) {
    portCount = 56; secondaryCount = 8; prefix = "TF0/"; portType = "25G SFP28";
    banks = [
      { count: 48, portType: "25G SFP28", prefix: "TF0/" },
      { count: 8, portType: "100G QSFP28", prefix: "Hu0/" }
    ];
  } else if (/RG-S5750.*28|S5750C-28/i.test(upper)) {
    portCount = 28; secondaryCount = 4; prefix = "Gi0/";
    banks = [
      { count: 24, portType: "1G SFP", prefix: "Gi0/" },
      { count: 4, portType: "10G SFP+", prefix: "Te0/" }
    ];
  } else {
    var aristaMatch = upper.match(/DCS-\d+[A-Z0-9]*-(\d+)(?=[-\s]|$)/);
    if (aristaMatch) {
      var arNum = parseInt(aristaMatch[1], 10);
      if (arNum === 52) {
        portCount = 52;
        banks = [{ count: 52, portType: portType }];
      } else if (arNum === 64) {
        portCount = 52;
        secondaryCount = 4;
        banks = [{ count: 48, portType: portType }, { count: 4, portType: "40G QSFP+" }];
      } else if (arNum === 32) {
        portCount = 32;
        portType = "40G QSFP+";
        banks = [{ count: 32, portType: "40G QSFP+" }];
      } else if (arNum === 48 || arNum === 24) {
        portCount = arNum;
        banks = [{ count: arNum, portType: portType }];
      }
    }
  }

  // Pattern 1: Explicit "24 + 4" / "48 port + 4 SFP+"
  if (!portCount) {
    var explicitPlus = upper.match(/\b(\d{1,2})\s*(?:PORT|PORTS|P|G|T)?\s*\+\s*(\d{1,2})\b/);
    if (explicitPlus) {
      var p1 = parseInt(explicitPlus[1], 10);
      var p2 = parseInt(explicitPlus[2], 10);
      if (p1 + p2 >= 2 && p1 + p2 <= 128) {
        portCount = p1 + p2;
        secondaryCount = p2;
        banks = [
          { count: p1, portType: portType },
          { count: p2, portType: secondaryType }
        ];
      }
    }
  }

  // Pattern 2: Compact dual-number suffix e.g. 24T4X, 48S8CQ, 24GT4XS, 48X6C, RG-S6220-48XS4QXS
  if (!portCount) {
    var dualCompact = upper.match(/(\d{1,2})(GT|G|T|P|XS|VS|S\+|S|X)(\d{1,2})(QXS|XS|XC|CQ|Q\+|X|Q|C|S|G)\b/);
    if (dualCompact) {
      var aCnt = parseInt(dualCompact[1], 10);
      var aSuf = dualCompact[2];
      var uCnt = parseInt(dualCompact[3], 10);
      var uSuf = dualCompact[4];
      if ([8, 12, 16, 20, 24, 48].indexOf(aCnt) !== -1 && uCnt >= 1 && uCnt <= 16) {
        portType = suffixToDefaultRate_(aSuf, upper, portType);
        secondaryType = suffixToDefaultRate_(uSuf, upper, secondaryType);
        if (/CE68/i.test(upper) && aSuf === "S") portType = "25G SFP28";
        portCount = aCnt + uCnt;
        secondaryCount = uCnt;
        prefix = prefixForRateAndSwitch_(portType, upper, prefix);
        var secPref = prefixForRateAndSwitch_(secondaryType, upper, prefix);
        banks = [
          { count: aCnt, portType: portType, prefix: prefix },
          { count: uCnt, portType: secondaryType, prefix: secPref }
        ];
      }
    }
  }

  // Pattern 3: Segmented suffixes such as "-24P-4S+", "-24S+2Q+", "-48G-4S+2Q+", "-1G-12XS-2XQ", "-24T-4X"
  if (!portCount) {
    var segs = upper.match(/(?:^|[-+])(\d{1,2})(XS|XQ|XC|CQ|Q\+|S\+|GT|G|P|T|S|X)(?=[-+A-Z\s]|$)/g);
    if (segs && segs.length >= 1) {
      var parsedSegs = segs.map(function(tok) {
        var m = tok.match(/(\d+)(.+)$/);
        return { n: parseInt(m[1], 10), suf: m[2] };
      });
      if (parsedSegs.length >= 2 && parsedSegs[0].n === 1 && parsedSegs[0].suf === "G" && parsedSegs[1].n >= 8) {
        parsedSegs.shift();
      }
      if (parsedSegs.length >= 2) {
        var sumSeg = parsedSegs.reduce(function(acc, x) { return acc + x.n; }, 0);
        if (sumSeg >= 4 && sumSeg <= 128 && parsedSegs[0].n >= 4) {
          portCount = sumSeg;
          banks = parsedSegs.map(function(ps) {
            return { count: ps.n, portType: suffixToDefaultRate_(ps.suf, upper, portType) };
          });
          portType = banks[0].portType;
          secondaryCount = sumSeg - banks[0].count;
          secondaryType = banks[banks.length - 1].portType;
        }
      } else if (parsedSegs.length === 1 && [5, 8, 10, 12, 16, 18, 24, 28, 32, 48, 52].indexOf(parsedSegs[0].n) !== -1) {
        portCount = parsedSegs[0].n;
        portType = suffixToDefaultRate_(parsedSegs[0].suf, upper, portType);
        banks = [{ count: portCount, portType: portType }];
      }
    }
  }

  if (!portCount) {
    if (/NEXUS\s*93180|N9K-C93180/i.test(upper)) {
      portCount = 54; secondaryCount = 6;
      banks = [{ count: 48, portType: "25G SFP28" }, { count: 6, portType: "100G QSFP28" }];
    } else if (/NEXUS\s*93108|N9K-C93108/i.test(upper)) {
      portCount = 54; secondaryCount = 6;
      banks = [{ count: 48, portType: "10G Copper" }, { count: 6, portType: "100G QSFP28" }];
    } else if (/NEXUS\s*9336|N9K-C9336/i.test(upper)) {
      portCount = 36; portType = "100G QSFP28";
      banks = [{ count: 36, portType: "100G QSFP28" }];
    } else if (/CE6865|CE68\d{2}/i.test(upper)) {
      portCount = 56; secondaryCount = 8;
      banks = [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }];
    } else if (/CRS326/i.test(upper)) {
      portCount = 26; secondaryCount = 2;
      banks = [{ count: 24, portType: portType }, { count: 2, portType: "10G SFP+" }];
    } else if (/CRS328/i.test(upper)) {
      portCount = 28; secondaryCount = 4;
      banks = [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }];
    } else if (/CRS354/i.test(upper)) {
      portCount = 54; secondaryCount = 6;
      banks = [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }, { count: 2, portType: "40G QSFP+" }];
    } else if (/CRS317/i.test(upper)) {
      portCount = 16; portType = "10G SFP+";
      banks = [{ count: 16, portType: "10G SFP+" }];
    } else if (/CRS309/i.test(upper)) {
      portCount = 8; portType = "10G SFP+";
      banks = [{ count: 8, portType: "10G SFP+" }];
    } else if (/CRS312/i.test(upper)) {
      portCount = 12; portType = "10G Copper";
      banks = [{ count: 8, portType: "10G Copper" }, { count: 4, portType: "10G SFP+" }];
    } else if (/CRS518/i.test(upper)) {
      portCount = 18; secondaryCount = 2; portType = "25G SFP28";
      banks = [{ count: 16, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }];
    } else if (/CCR2216/i.test(upper)) {
      portCount = 14; secondaryCount = 2; portType = "25G SFP28";
      banks = [{ count: 12, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }];
    } else if (/CCR2116/i.test(upper)) {
      portCount = 16; secondaryCount = 4; portType = "1G Copper";
      banks = [{ count: 12, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }];
    } else if (/CCR2004/i.test(upper)) {
      portCount = 14; secondaryCount = 2; portType = "10G SFP+";
      banks = [{ count: 12, portType: "10G SFP+" }, { count: 2, portType: "25G SFP28" }];
    } else if (/RB4011|RB5009/i.test(upper)) {
      portCount = 10; secondaryCount = 1; portType = "1G Copper";
      banks = [{ count: 9, portType: "1G Copper" }, { count: 1, portType: "10G SFP+" }];
    }
  }

  // Pattern 5: Explicit "24 PORT" / embedded SG3428 / standalone token
  if (!portCount) {
    var explicitWord = upper.match(/\b(\d{1,3})\s*PORTS?\b/);
    if (explicitWord) {
      var ew = parseInt(explicitWord[1], 10);
      if (ew >= 2 && ew <= 128) portCount = ew;
    }
  }
  if (!portCount) {
    var tokMatches = upper.match(/(?:^|[-_\s/])(56|54|52|48|36|32|30|28|26|24|18|16|12|10|8|5)(?=[A-Z\s+\-_/]|$)/g);
    if (tokMatches && tokMatches.length) {
      portCount = parseInt(tokMatches[tokMatches.length - 1].replace(/[^0-9]/g, ""), 10);
    } else {
      var emb = upper.match(/(?:SG\d{2}|S\d{3,4}[A-Z]*-|C\d{4}[A-Z]*-?)(\d{2})/);
      if (emb) {
        var eNum = parseInt(emb[1], 10);
        if ([10, 16, 18, 24, 26, 28, 30, 48, 52, 54, 56].indexOf(eNum) !== -1) portCount = eNum;
      }
    }
  }

  if (!portCount || portCount < 1 || portCount > 128) return null;
  if (!banks) {
    if (portCount === 52) {
      secondaryCount = 4;
      banks = [{ count: 48, portType: portType }, { count: 4, portType: secondaryType }];
    } else if (portCount === 28) {
      secondaryCount = 4;
      banks = [{ count: 24, portType: portType }, { count: 4, portType: secondaryType }];
    } else if (portCount === 26) {
      secondaryCount = 2;
      banks = [{ count: 24, portType: portType }, { count: 2, portType: secondaryType }];
    } else {
      banks = [{ count: portCount, portType: portType }];
    }
  }

  var rateSummary = banks.map(function(b) {
    return b.count + "\u00d7 " + b.portType;
  }).join(" \u00b7 ");

  return {
    portCount: portCount,
    clientCount: portCount,
    uplinkCount: 0,
    secondaryCount: secondaryCount,
    secondaryType: banks.length > 1 ? banks[banks.length - 1].portType : portType,
    prefix: prefix,
    startNumber: startNumber,
    portType: banks[0].portType,
    banks: banks,
    rateSummary: rateSummary,
    summary: portCount + " Port (" + rateSummary + ")"
  };
}

function apiDetectSwitchPortSpec(sessionToken, vendor, model, hostname) {
  requireAuth_(sessionToken, "master:view");
  return detectSwitchPortSpec_(vendor, model, hostname);
}

function apiDetectSwitchBondingSpec(sessionToken, vendor, model, hostname, switchId) {
  requireAuth_(sessionToken, "master:view");
  var swPorts = clean_(switchId)
    ? readObjects_(DB.PORT).filter(function(p) { return clean_(p.SWITCH_ID) === clean_(switchId); })
    : [];
  return detectSwitchBondingSpec_(vendor, model, hostname, swPorts);
}

function apiSaveSwitchBonding(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var switchId = clean_(payload.switchId);
    if (!switchId) throw new Error("Switch wajib dipilih.");
    var sw = findById_(DB.SWITCH, "SWITCH_ID", switchId);
    if (!sw) throw new Error("Switch tidak ditemukan.");

    var allPorts = readObjects_(DB.PORT);
    var swPorts = allPorts.filter(function(p) { return clean_(p.SWITCH_ID) === switchId; });
    var bSpec = detectSwitchBondingSpec_(sw.VENDOR, sw.MODEL, sw.HOSTNAME, swPorts);

    var portId = clean_(payload.portId);
    var previousName = normalizeBondingName_(payload.previousName);
    var rawLagName = clean_(payload.bondingName) || bSpec.nextSuggestedName;
    var lagName = normalizeBondingName_(rawLagName, bSpec.prefix);
    if (!lagName) throw new Error("Nama Bonding / Port-Channel wajib diisi (contoh: " + bSpec.nextSuggestedName + ").");

    var role = normalizePortRole_(payload.portRole || "Uplink");
    var opStatus = clean_(payload.operationalStatus) || "Up";
    var policy = clean_(payload.assignmentPolicy) || "Trunk";
    var targetDesc = clean_(payload.targetDescription || payload.uplinkTarget);
    var notes = clean_(payload.notes);
    var memberPortIds = Array.isArray(payload.memberPortIds)
      ? payload.memberPortIds.map(clean_).filter(Boolean)
      : [];
    var memberSet = {};
    memberPortIds.forEach(function(id) { memberSet[id] = true; });

    // Check duplicate logical bonding name on same switch
    var dup = swPorts.find(function(p) {
      return isBondingPortRow_(p) &&
        clean_(p.PORT_ID) !== portId &&
        normalizeBondingName_(p.PORT_NAME).toLowerCase() === lagName.toLowerCase();
    });
    if (dup) {
      throw new Error("Bonding '" + lagName + "' sudah ada di switch " + sw.HOSTNAME + ".");
    }

    var existingLogical = portId
      ? swPorts.find(function(p) { return clean_(p.PORT_ID) === portId; }) || null
      : (previousName
          ? swPorts.find(function(p) { return isBondingPortRow_(p) && normalizeBondingName_(p.PORT_NAME).toLowerCase() === previousName.toLowerCase(); }) || null
          : null);

    var oldGroupName = existingLogical
      ? normalizeBondingName_(existingLogical.BONDING_GROUP || existingLogical.PORT_NAME)
      : previousName;

    var allocMap = computePortAllocationMap_(auth);
    var existingAllocs = existingLogical ? (allocMap[clean_(existingLogical.PORT_ID)] || []) : [];

    var logicalNoteParts = [];
    if (targetDesc) logicalNoteParts.push(targetDesc);
    if (notes && notes !== targetDesc) logicalNoteParts.push(notes);
    var logicalNotes = logicalNoteParts.join(" · ");

    var savedPortId = "";
    if (existingLogical) {
      savedPortId = clean_(existingLogical.PORT_ID);
      existingLogical.PORT_NAME = lagName;
      existingLogical.PORT_TYPE = "LAG / Bonding";
      existingLogical.OPERATIONAL_STATUS = opStatus;
      existingLogical.ASSIGNMENT_POLICY = policy;
      existingLogical.PORT_ROLE = role;
      existingLogical.UPLINK_TARGET = role === "Uplink" ? targetDesc : "";
      existingLogical.NOTES = logicalNotes;
      existingLogical.BONDING_GROUP = lagName;
      existingLogical.ASSIGNMENT_STATUS = resolvePortAssignmentStatus_(existingLogical, existingAllocs.length);
      writeObject_(DB.PORT, existingLogical._row, existingLogical);
    } else {
      savedPortId = generateSequentialId_("PRT", allPorts, "PORT_ID", 4);
      var newLagRow = {
        PORT_ID: savedPortId,
        SWITCH_ID: switchId,
        PORT_NAME: lagName,
        PORT_TYPE: "LAG / Bonding",
        OPERATIONAL_STATUS: opStatus,
        ASSIGNMENT_POLICY: policy,
        PORT_ROLE: role,
        UPLINK_TARGET: role === "Uplink" ? targetDesc : "",
        NOTES: logicalNotes,
        BONDING_GROUP: lagName,
        ASSIGNMENT_STATUS: "Available"
      };
      newLagRow.ASSIGNMENT_STATUS = resolvePortAssignmentStatus_(newLagRow, 0);
      appendObject_(DB.PORT, newLagRow);
    }

    // Sync physical member ports
    var dirtyMembers = [];
    var isLogicalDown = ["inactive", "down", "faulty"].indexOf(opStatus.toLowerCase()) !== -1;
    swPorts.forEach(function(p) {
      if (isBondingPortRow_(p) || clean_(p.PORT_ID) === savedPortId) return;
      var pid = clean_(p.PORT_ID);
      var curBg = normalizeBondingName_(p.BONDING_GROUP) || extractBondingGroupFromText_(p.UPLINK_TARGET, p.NOTES);
      var isSelected = !!memberSet[pid];
      var wasInThisGroup = (oldGroupName && curBg.toLowerCase() === oldGroupName.toLowerCase()) ||
        (curBg.toLowerCase() === lagName.toLowerCase());

      if (isSelected) {
        p.BONDING_GROUP = lagName;
        p.PORT_ROLE = role;
        p.ASSIGNMENT_POLICY = policy;
        var pDown = ["inactive", "down", "faulty"].indexOf(clean_(p.OPERATIONAL_STATUS).toLowerCase()) !== -1;
        if (role === "Uplink" && !isLogicalDown && !pDown && targetDesc) {
          p.UPLINK_TARGET = lagName + " → " + targetDesc;
          p.ASSIGNMENT_STATUS = "Uplink Connected";
        } else if (role !== "Uplink") {
          p.UPLINK_TARGET = "";
        }
        if (p._row) dirtyMembers.push(p);
      } else if (wasInThisGroup) {
        p.BONDING_GROUP = "";
        if (clean_(p.UPLINK_TARGET).indexOf(oldGroupName || lagName) === 0) {
          p.UPLINK_TARGET = "";
          p.ASSIGNMENT_STATUS = "Available";
        }
        if (p._row) dirtyMembers.push(p);
      }
    });

    if (dirtyMembers.length > 0) {
      writeObjectsBatch_(DB.PORT, dirtyMembers);
    }

    var memberCount = memberPortIds.length;
    logAction_(auth.actor, existingLogical ? "UPDATE" : "CREATE", "MASTER_PORT", savedPortId,
      "Bonding " + lagName + " pada " + sw.HOSTNAME + " (" + role + ", " + memberCount + " member port)");

    return {
      success: true,
      portId: savedPortId,
      bondingName: lagName,
      memberCount: memberCount,
      message: "Bonding " + lagName + " pada " + sw.HOSTNAME + " berhasil disimpan (" + memberCount + " member port)."
    };
  });
}

function apiDeleteSwitchBonding(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var switchId = clean_(payload.switchId);
    var portId = clean_(payload.portId);
    var bondingName = normalizeBondingName_(payload.bondingName);

    var allPorts = readObjects_(DB.PORT);
    var targetLogical = portId
      ? allPorts.find(function(p) { return clean_(p.PORT_ID) === portId; }) || null
      : (switchId && bondingName
          ? allPorts.find(function(p) { return clean_(p.SWITCH_ID) === switchId && isBondingPortRow_(p) && normalizeBondingName_(p.PORT_NAME).toLowerCase() === bondingName.toLowerCase(); }) || null
          : null);

    if (targetLogical) {
      switchId = clean_(targetLogical.SWITCH_ID);
      bondingName = normalizeBondingName_(targetLogical.BONDING_GROUP || targetLogical.PORT_NAME);
      var impact = getPortImpact_(targetLogical.PORT_ID);
      if (impact.activeConnectionCount > 0) {
        throw new Error("Bonding " + bondingName + " sedang digunakan oleh " + impact.activeConnectionCount + " interkoneksi pelanggan. Pindahkan atau hapus interkoneksi terlebih dahulu.");
      }
    }

    if (!switchId || !bondingName) {
      throw new Error("Data Bonding / Port-Channel tidak ditemukan.");
    }

    // Detach all physical member ports from this bonding group (keep physical ports intact)
    var dirtyMembers = [];
    allPorts.forEach(function(p) {
      if (clean_(p.SWITCH_ID) !== switchId || isBondingPortRow_(p)) return;
      var curBg = normalizeBondingName_(p.BONDING_GROUP) || extractBondingGroupFromText_(p.UPLINK_TARGET, p.NOTES);
      if (curBg.toLowerCase() === bondingName.toLowerCase()) {
        p.BONDING_GROUP = "";
        if (clean_(p.UPLINK_TARGET).toLowerCase().indexOf(bondingName.toLowerCase()) !== -1) {
          p.UPLINK_TARGET = "";
          p.ASSIGNMENT_STATUS = "Available";
        }
        if (p._row) dirtyMembers.push(p);
      }
    });
    if (dirtyMembers.length > 0) {
      writeObjectsBatch_(DB.PORT, dirtyMembers);
    }

    if (targetLogical && targetLogical._row) {
      deleteRowPermanent_(DB.PORT, targetLogical._row);
    }

    logAction_(auth.actor, "DELETE", "MASTER_PORT", portId || switchId,
      "Melepas/menghapus Bonding " + bondingName + " (" + dirtyMembers.length + " member port dilepas)");

    return {
      success: true,
      bondingName: bondingName,
      detachedCount: dirtyMembers.length,
      message: "Bonding " + bondingName + " berhasil dihapus (" + dirtyMembers.length + " port fisik dilepas tanpa dihapus)."
    };
  });
}

function inferPortRateFromNotesOrPrefix_(portName, notes, fallbackRate) {
  var pn = clean_(portName).toUpperCase();
  var nt = clean_(notes).toUpperCase();

  // 1. Explicit optic in NOTES (most authoritative when synced from CLI)
  if (nt) {
    if (/100GBASE|QSFP28/.test(nt)) return "100G QSFP28";
    if (/40GBASE|QSFP\+/.test(nt)) return "40G QSFP+";
    if (/25GBASE|SFP28/.test(nt)) return "25G SFP28";
    if (/10GBASE-T/.test(nt)) return "10G Copper";
    if (/10GBASE|SFP\+/.test(nt)) return "10G SFP+";
    if (/10\/100\/1000|1000BASE-T|RJ45/.test(nt)) return "1G Copper";
    if (/1000BASE/.test(nt)) return "1G SFP";
  }

  // 2. Authoritative interface speed prefix (Ruijie Fo/Hu/TF/Te/Gi, Huawei 100GE/40GE/25GE/10GE)
  if (/^(?:HUNDREDGIGABITETHERNET|HU|100GE)\s*\d/.test(pn)) return "100G QSFP28";
  if (/^(?:FORTYGIGABITETHERNET|FO|40GE)\s*\d/.test(pn)) return "40G QSFP+";
  if (/^(?:TFGIGABITETHERNET|TF|25GE)\s*\d/.test(pn)) return "25G SFP28";
  if (/^(?:TENGIGABITETHERNET|XGIGABITETHERNET|XGE|TE|10GE)\s*\d/.test(pn)) return "10G SFP+";
  if (/^(?:GIGABITETHERNET|GI|GE)\s*\d/.test(pn)) return /SFP|FIBER/.test(nt) ? "1G SFP" : (fallbackRate || "1G Copper");

  return "";
}

function syncSwitchPortsToSpecInternal_(actor, sw) {
  var swId = clean_(sw.SWITCH_ID);
  var spec = detectSwitchPortSpec_(sw.VENDOR, sw.MODEL, sw.HOSTNAME);
  var swPorts = readObjects_(DB.PORT).filter(function(p) {
    return clean_(p.SWITCH_ID) === swId && !isBondingPortRow_(p);
  });
  if (!swPorts.length) return { updatedCount: 0, cleanedDuplicates: 0, message: "Switch belum memiliki port." };

  var now = new Date();
  var allConns = readObjects_(DB.CONNECTIONS);
  var swConns = allConns.filter(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.SWITCH_ID) === swId; });
  var dirtyConnsMap = {};
  var batchMap = {};
  var ghostsToDelete = [];
  var ghostIdSet = {};

  // Phase 1: Deduplicate QSFP breakout ghosts (e.g. Ethernet1/2..34 or Ethernet2..34 alongside Ethernet2/1..32/1)
  var lanePrimaryByCage = {};
  var brokenOutCages = {};
  swPorts.forEach(function(p) {
    var m = clean_(p.PORT_NAME).replace(/\s+/g, "").match(/^(?:Ethernet|Eth|Et)(\d{1,3})\/([1-4])$/i);
    if (m) {
      var cage = parseInt(m[1], 10);
      var lane = parseInt(m[2], 10);
      if (cage >= 2) {
        if (lane === 1) lanePrimaryByCage[cage] = p;
        if (lane >= 2) brokenOutCages[cage] = true;
      }
    }
  });
  var hasLaneBreakout = Object.keys(lanePrimaryByCage).length >= 2;
  if (hasLaneBreakout) {
    swPorts.forEach(function(p) {
      var pn = clean_(p.PORT_NAME).replace(/\s+/g, "");
      var mGhost = pn.match(/^(?:Ethernet|Eth|Et)(?:1\/)?(\d{1,3})$/i);
      if (!mGhost) return;
      var gCage = parseInt(mGhost[1], 10);
      var target = lanePrimaryByCage[gCage];
      if (!target || clean_(target.PORT_ID) === clean_(p.PORT_ID)) return;

      // Migrate any connections from ghost -> target (deduplicating identical customer+VLAN)
      var ghostPid = clean_(p.PORT_ID);
      var targetPid = clean_(target.PORT_ID);
      var targetConns = swConns.filter(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === targetPid; });
      swConns.forEach(function(gcn) {
        if (isTrue_(gcn.IS_DELETED) || clean_(gcn.PORT_ID) !== ghostPid) return;
        var isDup = targetConns.some(function(tcn) {
          return clean_(tcn.CUSTOMER_ID) === clean_(gcn.CUSTOMER_ID) &&
            clean_(tcn.VLAN_ID) === clean_(gcn.VLAN_ID) &&
            clean_(tcn.ALLOWED_VLANS) === clean_(gcn.ALLOWED_VLANS);
        });
        if (isDup) {
          gcn.IS_DELETED = true;
        } else {
          gcn.PORT_ID = targetPid;
          gcn.KETERANGAN_DATA_CENTER = clean_(gcn.KETERANGAN_DATA_CENTER).replace(p.PORT_NAME, target.PORT_NAME);
          targetConns.push(gcn);
        }
        gcn.UPDATED_AT = now;
        gcn.UPDATED_BY = actor || "SYSTEM";
        if (gcn._row) dirtyConnsMap[gcn.INTERCONNECTION_ID] = gcn;
      });

      ghostIdSet[ghostPid] = true;
      if (p._row) ghostsToDelete.push(p);
    });
  }

  var livePorts = swPorts.filter(function(p) { return !ghostIdSet[clean_(p.PORT_ID)]; });

  // Phase 2: Normalize bare Ruijie port names ("20", "0/33") -> "Te0/20", "Te0/33" (or Gi0/ for 1G Ruijie models)
  var swUpper = [clean_(sw.VENDOR), clean_(sw.MODEL), clean_(sw.HOSTNAME)].join(" ").toUpperCase();
  var isRuijieSw = /RUIJIE|RG-S/.test(swUpper);
  var isRuijie1G = /S29\d{2}|S53\d{2}|S5750|24GT|48GT|24P|48P/.test(swUpper) && !/XS|S6\d{3}|10G/.test(swUpper);
  var ruijieDefaultPref = isRuijie1G ? "Gi0/" : "Te0/";
  var renamedCount = 0;

  if (isRuijieSw) {
    var usedLower = {};
    livePorts.forEach(function(p) { usedLower[clean_(p.PORT_NAME).toLowerCase()] = true; });
    livePorts.forEach(function(p) {
      var pn = clean_(p.PORT_NAME);
      var bareM = pn.match(/^(?:0\/)?(\d{1,3})$/);
      if (!bareM) return;
      var newName = ruijieDefaultPref + parseInt(bareM[1], 10);
      if (usedLower[newName.toLowerCase()]) return;
      var oldName = p.PORT_NAME;
      p.PORT_NAME = newName;
      usedLower[newName.toLowerCase()] = true;
      batchMap[p.PORT_ID] = p;
      renamedCount++;
      swConns.forEach(function(cn) {
        if (!isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === clean_(p.PORT_ID)) {
          cn.KETERANGAN_DATA_CENTER = clean_(cn.KETERANGAN_DATA_CENTER).replace(" / " + oldName + " / ", " / " + newName + " / ");
          cn.UPDATED_AT = now;
          cn.UPDATED_BY = actor || "SYSTEM";
          if (cn._row) dirtyConnsMap[cn.INTERCONNECTION_ID] = cn;
        }
      });
    });
  }

  // Phase 3: Re-evaluate exact per-port rate & backfill BONDING_GROUP
  livePorts.sort(function(a, b) { return naturalPortCompare_(a.PORT_NAME, b.PORT_NAME); });

  var expandedRates = [];
  if (spec && Array.isArray(spec.banks)) {
    spec.banks.forEach(function(bk) {
      for (var i = 0; i < (parseInt(bk.count, 10) || 0); i++) expandedRates.push(bk.portType);
    });
  }

  livePorts.forEach(function(p, idx) {
    var pn = clean_(p.PORT_NAME).replace(/\s+/g, "");
    var targetRate = inferPortRateFromNotesOrPrefix_(p.PORT_NAME, p.NOTES, spec ? spec.portType : "");

    if (!targetRate && hasLaneBreakout) {
      var lm = pn.match(/^(?:Ethernet|Eth|Et)(\d{1,3})\/([1-4])$/i);
      if (lm) {
        var cNum = parseInt(lm[1], 10);
        if (brokenOutCages[cNum]) {
          targetRate = "10G SFP+";
        } else if (expandedRates[cNum - 1]) {
          targetRate = expandedRates[cNum - 1];
        }
      } else {
        var lmSfp = pn.match(/^(?:Ethernet|Eth|Et)(?:1\/)?(\d{1,3})$/i);
        if (lmSfp && expandedRates[parseInt(lmSfp[1], 10) - 1]) {
          targetRate = expandedRates[parseInt(lmSfp[1], 10) - 1];
        }
      }
    }
    if (!targetRate && spec && expandedRates.length === livePorts.length && expandedRates[idx]) {
      targetRate = expandedRates[idx];
    }

    var changed = false;
    if (targetRate && clean_(p.PORT_TYPE) !== targetRate) {
      p.PORT_TYPE = targetRate;
      changed = true;
    }
    if (!clean_(p.BONDING_GROUP)) {
      var inferredBg = extractBondingGroupFromText_(p.UPLINK_TARGET, p.NOTES);
      if (inferredBg) {
        p.BONDING_GROUP = inferredBg;
        changed = true;
      }
    }
    if (changed && p._row) batchMap[p.PORT_ID] = p;
  });

  var batch = Object.keys(batchMap).map(function(k) { return batchMap[k]; });
  if (batch.length > 0) writeObjectsBatch_(DB.PORT, batch);

  var dirtyConns = Object.keys(dirtyConnsMap).map(function(k) { return dirtyConnsMap[k]; });
  if (dirtyConns.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConns);

  var cleanedDuplicates = 0;
  if (ghostsToDelete.length > 0) {
    ghostsToDelete.sort(function(a, b) { return b._row - a._row; }).forEach(function(g) {
      deleteRowPermanent_(DB.PORT, g._row);
      cleanedDuplicates++;
    });
  }

  if (batch.length > 0 || cleanedDuplicates > 0) {
    invalidateAllCaches_();
    logAction_(actor || "SYSTEM", "SYNC", "MASTER_PORT", swId,
      "Rapikan/Sync port " + sw.HOSTNAME + ": " + batch.length + " diperbarui" +
      (renamedCount ? (", " + renamedCount + " prefix diperbaiki") : "") +
      (cleanedDuplicates ? (", " + cleanedDuplicates + " duplikat dibersihkan") : ""));
  }

  var msgParts = [];
  if (cleanedDuplicates) msgParts.push(cleanedDuplicates + " port duplikat dibersihkan");
  if (renamedCount) msgParts.push(renamedCount + " prefix port dinormalisasi (" + ruijieDefaultPref + ")");
  if (batch.length) msgParts.push(batch.length + " port disinkronkan rate/metadata-nya");

  return {
    updatedCount: batch.length,
    renamedCount: renamedCount,
    cleanedDuplicates: cleanedDuplicates,
    rateSummary: spec ? spec.rateSummary : "",
    message: msgParts.length ? ("Rapikan port " + sw.HOSTNAME + " selesai: " + msgParts.join(", ") + ".") : "Seluruh port sudah rapi & sesuai spesifikasi."
  };
}

function apiSyncSwitchPortsSpec(sessionToken, switchId) {
  var auth = requireAuth_(sessionToken, "master:manage");
  return withLock_(function() {
    var sw = findById_(DB.SWITCH, "SWITCH_ID", clean_(switchId));
    if (!sw) throw new Error("Switch tidak ditemukan.");
    return syncSwitchPortsToSpecInternal_(auth.actor, sw);
  });
}
