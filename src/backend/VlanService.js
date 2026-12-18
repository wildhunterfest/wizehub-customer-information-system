/******************************************************
 * VLANSERVICE.JS
 * Database VLAN Terpusat Global (2-4094), Deteksi Ketersediaan,
 * Pemetaan Switch SNMP -> Client, Pencarian VLAN Kosong,
 * & Booking/Reservasi dengan Auto-Aktivasi Real-Time.
 ******************************************************/

var VLAN_BOOKINGS_SETTING_KEY = "VLAN_BOOKINGS_JSON";
var VLAN_POOL_MIN_ID = 2;
var VLAN_POOL_MAX_ID = 4094;
var VLAN_BULK_TRUNK_THRESHOLD = 160;

var VLAN_STATUS_META = {
  AVAILABLE: { key: "AVAILABLE", code: "A", label: "Available", badge: "badge-green", hex: "#10b981" },
  CLIENT_USED: { key: "CLIENT_USED", code: "C", label: "Used · Client", badge: "badge-blue", hex: "#2563eb" },
  BOOKED: { key: "BOOKED", code: "B", label: "Booked", badge: "badge-amber", hex: "#f59e0b" },
  UNMATCHED_SWITCH: { key: "UNMATCHED_SWITCH", code: "U", label: "Switch (Belum Taut Client)", badge: "badge-amber", hex: "#eab308" },
  INFRA: { key: "INFRA", code: "I", label: "Used · Infra / Uplink", badge: "badge-purple", hex: "#7c3aed" },
  IDLE_SWITCH: { key: "IDLE_SWITCH", code: "D", label: "Idle (Switch Config)", badge: "badge-gray", hex: "#f97316" },
  ZOMBIE: { key: "ZOMBIE", code: "Z", label: "Zombie (Client Non-Aktif)", badge: "badge-rose", hex: "#ec4899" },
  CONFLICT: { key: "CONFLICT", code: "X", label: "Konflik / Duplikat", badge: "badge-red", hex: "#e11d48" },
  RESERVED: { key: "RESERVED", code: "R", label: "Reserved Sistem", badge: "badge-gray", hex: "#64748b" }
};

function readVlanBookingsRaw_() {
  var map = getSettingsMap_();
  var raw = map[VLAN_BOOKINGS_SETTING_KEY] || "[]";
  var parsed = parseJsonSafe_(raw, []);
  if (!Array.isArray(parsed)) return [];
  var todayIso = new Date().toISOString().slice(0, 10);
  return parsed
    .filter(function(b) { return b && typeof b === "object" && clean_(b.bookingId); })
    .map(function(b) {
      var copy = Object.assign({}, b);
      var st = clean_(copy.status) || "Booked";
      if (st === "Booked" && clean_(copy.expiresAt) && clean_(copy.expiresAt).slice(0, 10) < todayIso) {
        copy.status = "Expired";
      }
      return copy;
    });
}

function writeVlanBookingsRaw_(list, actor) {
  var arr = Array.isArray(list) ? list : [];
  var active = [];
  var history = [];
  arr.forEach(function(b) {
    if (!b || !b.vlanId) return;
    if (clean_(b.status) === "Booked") active.push(b);
    else history.push(b);
  });
  history.sort(function(a, b) {
    return new Date(b.updatedAt || b.bookedAt || 0).getTime() - new Date(a.updatedAt || a.bookedAt || 0).getTime();
  });
  var trimmed = active.concat(history.slice(0, 220));
  upsertSetting_(VLAN_BOOKINGS_SETTING_KEY, JSON.stringify(trimmed), actor || "SYSTEM");
}

function expandBoundedVlanSpec_(rawSpec, cap) {
  var limit = cap || VLAN_BULK_TRUNK_THRESHOLD;
  var text = clean_(rawSpec);
  if (!text) return { valid: true, vlans: [], intervals: [], approxCount: 0, isBulkPassThrough: false };

  var tokens = text.split(/[,\s;]+/).filter(Boolean);
  var intervals = [];
  var approxCount = 0;

  for (var i = 0; i < tokens.length; i++) {
    var tk = tokens[i].trim();
    if (/^\d+$/.test(tk)) {
      var single = parseInt(tk, 10);
      if (single >= 1 && single <= VLAN_POOL_MAX_ID) {
        intervals.push([single, single]);
        approxCount += 1;
      }
      continue;
    }
    var rm = tk.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rm) {
      var a = parseInt(rm[1], 10);
      var b = parseInt(rm[2], 10);
      var lo = Math.max(1, Math.min(a, b));
      var hi = Math.min(VLAN_POOL_MAX_ID, Math.max(a, b));
      if (lo <= hi) {
        intervals.push([lo, hi]);
        approxCount += (hi - lo + 1);
      }
    }
  }

  if (approxCount > limit) {
    return {
      valid: true,
      vlans: [],
      intervals: intervals,
      approxCount: approxCount,
      isBulkPassThrough: true
    };
  }

  var set = {};
  var vlans = [];
  intervals.forEach(function(iv) {
    for (var v = iv[0]; v <= iv[1]; v++) {
      if (!set[v]) {
        set[v] = true;
        vlans.push(v);
      }
    }
  });
  vlans.sort(function(x, y) { return x - y; });
  return {
    valid: true,
    vlans: vlans,
    intervals: intervals,
    approxCount: vlans.length,
    isBulkPassThrough: false
  };
}

function intervalsContainVlan_(intervals, vlanId) {
  if (!Array.isArray(intervals) || !intervals.length) return false;
  for (var i = 0; i < intervals.length; i++) {
    if (vlanId >= intervals[i][0] && vlanId <= intervals[i][1]) return true;
  }
  return false;
}

function extractSwitchPortVlanSpecs_(portObj, portTel) {
  var collectedIntervals = [];
  var explicitMap = {};
  var explicitList = [];
  var rawSpecs = [];
  var isBulkPassThrough = false;
  var approxCount = 0;
  var detectedMode = clean_(portTel && portTel.vlanMode);

  var ingestSpec = function(rawSpec, weightCap) {
    var cleanStr = clean_(rawSpec).replace(/^(?:Trunk|Access|Hybrid|QinQ)\s+/i, "").replace(/^(?:VLANs?|PVID)\s*[:=]?\s*/i, "").trim();
    if (!cleanStr) return;
    rawSpecs.push(cleanStr);
    var parsed = expandBoundedVlanSpec_(cleanStr, weightCap || VLAN_BULK_TRUNK_THRESHOLD);
    if (parsed.isBulkPassThrough) {
      isBulkPassThrough = true;
      approxCount = Math.max(approxCount, parsed.approxCount);
      parsed.intervals.forEach(function(iv) { collectedIntervals.push(iv); });
    } else {
      parsed.vlans.forEach(function(v) {
        if (!explicitMap[v]) {
          explicitMap[v] = true;
          explicitList.push(v);
        }
      });
    }
  };

  if (portTel) {
    if (clean_(portTel.pvid)) ingestSpec(String(portTel.pvid), 40);
    if (clean_(portTel.vlan)) ingestSpec(String(portTel.vlan), 40);
    if (Array.isArray(portTel.untaggedVlans) && portTel.untaggedVlans.length) {
      ingestSpec(portTel.untaggedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
    if (Array.isArray(portTel.taggedVlans) && portTel.taggedVlans.length) {
      ingestSpec(portTel.taggedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
    if (Array.isArray(portTel.allowedVlans) && portTel.allowedVlans.length) {
      ingestSpec(portTel.allowedVlans.join(","), VLAN_BULK_TRUNK_THRESHOLD);
    }
  }

  // Fallback / enrichment dari NOTES switch port (contoh: "PT-X · Trunk 310,418" atau "VLAN 61,87,89-100")
  var notesStr = clean_(portObj && portObj.NOTES).replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "").trim();
  if (notesStr) {
    notesStr.split(/\s*·\s*/).forEach(function(seg) {
      var m = seg.match(/^(Trunk|Access|Hybrid|QinQ)\s+(?:VLANs?\s+)?([0-9,\-\s;]+)$/i);
      if (m) {
        if (!detectedMode) detectedMode = m[1].toLowerCase() === "qinq" ? "QinQ" : (m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase());
        ingestSpec(m[2], VLAN_BULK_TRUNK_THRESHOLD);
        return;
      }
      var m2 = seg.match(/^(?:VLANs?|PVID)\s*[:=]?\s*([0-9,\-\s;]+)$/i);
      if (m2) {
        ingestSpec(m2[1], VLAN_BULK_TRUNK_THRESHOLD);
      }
    });
  }

  if (!isBulkPassThrough && explicitList.length > VLAN_BULK_TRUNK_THRESHOLD) {
    isBulkPassThrough = true;
    approxCount = explicitList.length;
    collectedIntervals = explicitList.map(function(v) { return [v, v]; });
    explicitList = [];
  } else if (!isBulkPassThrough) {
    approxCount = explicitList.length;
  }

  return {
    vlans: explicitList,
    intervals: collectedIntervals,
    isBulkPassThrough: isBulkPassThrough,
    approxCount: approxCount,
    mode: detectedMode || (explicitList.length > 1 || isBulkPassThrough ? "Trunk" : (explicitList.length === 1 ? "Access" : "")),
    summaryText: rawSpecs[0] || ""
  };
}

function cleanSwitchPortLabelForClientMatch_(rawText) {
  var s = typeof stripInfraTagText_ === "function" ? stripInfraTagText_(rawText) : clean_(rawText);
  if (!s) return "";
  var segs = s.split(/\s*·\s*/).map(function(x) { return x.trim(); }).filter(Boolean);
  var out = [];
  segs.forEach(function(seg) {
    if (/^(?:connected|notconnect|not\s*connected|not\s*present|notpresent|sfp\s*absent|down|up|disabled|err-disabled|shutdown|inactive|available|-+|none)$/i.test(seg)) return;
    if (/^(?:Trunk|Access|Hybrid|QinQ|VLANs?|PVID)\b/i.test(seg)) return;
    if (/^to[-_\s]+(?:sw|rtr|pop|dc|core|agg|dist)\b/i.test(seg)) return;
    out.push(seg);
  });
  return out.join(" · ").replace(/^(?:TO|FROM|CLIENT|CUST|PTP|B2B|DIA|LL)[-_:\s]+/i, "").trim();
}

function buildCustomerLookupForVlan_() {
  var customers = readObjects_(DB.CUSTOMERS) || [];
  var sites = readObjects_(DB.SITES) || [];
  var byId = {};
  var candidates = [];

  customers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    if (!cid) return;
    var isDel = isTrue_(c.IS_DELETED);
    var st = clean_(c.CUSTOMER_STATUS) || "Active";
    var isTerm = isDel || /^(?:terminate|terminated|inactive|churn|archived)$/i.test(st);
    var info = {
      customerId: cid,
      customerName: clean_(c.COMPANY_NAME) || clean_(c.CUSTOMER_NAME) || cid,
      altName: clean_(c.CUSTOMER_NAME),
      externalId: clean_(c.ID_PELANGGAN),
      status: isDel ? "Archived" : st,
      isTerminated: isTerm
    };
    byId[cid] = info;
    if (!isDel) {
      candidates.push(info);
    }
  });

  var siteNamesByCust = {};
  sites.forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid || !byId[cid]) return;
    var st = clean_(s.SITE_STATUS) || "Active";
    if (/^(?:churn|terminate)/i.test(st)) return;
    if (!siteNamesByCust[cid]) siteNamesByCust[cid] = [];
    [s.SITE_NAME, s.TECH_CLIENT_NAME, s.COMPANY_NAME].forEach(function(lbl) {
      if (clean_(lbl)) siteNamesByCust[cid].push(clean_(lbl));
    });
  });

  return { byId: byId, candidates: candidates, siteNamesByCust: siteNamesByCust };
}

function matchLabelToCustomerForVlan_(rawLabel, custLookup) {
  var cleaned = cleanSwitchPortLabelForClientMatch_(rawLabel);
  if (!cleaned || cleaned.length < 3) return null;
  var normInput = typeof normalizeCompanyKey_ === "function"
    ? normalizeCompanyKey_(cleaned)
    : cleaned.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!normInput || normInput.length < 4) return null;

  var best = null;
  var bestScore = 0;

  custLookup.candidates.forEach(function(c) {
    var labels = [c.customerName, c.altName, c.externalId].concat(custLookup.siteNamesByCust[c.customerId] || []).filter(Boolean);
    for (var i = 0; i < labels.length; i++) {
      var target = labels[i];
      var normTarget = typeof normalizeCompanyKey_ === "function"
        ? normalizeCompanyKey_(target)
        : target.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!normTarget || normTarget.length < 4) continue;
      var score = 0;
      if (normTarget === normInput) {
        score = 100;
      } else if (typeof computeCompanyMatchScore_ === "function") {
        score = computeCompanyMatchScore_(cleaned, target);
      } else if (Math.min(normTarget.length, normInput.length) >= 6 &&
        (normTarget.indexOf(normInput) !== -1 || normInput.indexOf(normTarget) !== -1)) {
        score = 80;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
      if (bestScore === 100) break;
    }
  });

  if (best && bestScore >= 78) {
    return {
      customerId: best.customerId,
      customerName: best.customerName,
      customerStatus: best.status,
      isTerminated: best.isTerminated,
      matchScore: bestScore
    };
  }
  return null;
}

function buildVlanInventoryIndex_(filters) {
  filters = filters || {};
  var settingsMap = getSettingsMap_();
  var reservedSet = getReservedVlanSet_(settingsMap);
  var dcs = readObjects_(DB.DC) || [];
  var racks = readObjects_(DB.RACK) || [];
  var switches = readObjects_(DB.SWITCH) || [];
  var ports = readObjects_(DB.PORT) || [];
  var vlanPolicies = readObjects_(DB.VLAN) || [];
  var connections = readObjects_(DB.CONNECTIONS) || [];
  var bookings = readVlanBookingsRaw_();
  var custLookup = buildCustomerLookupForVlan_();

  var dcMap = {};
  dcs.forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });
  var rackMap = {};
  racks.forEach(function(r) { rackMap[clean_(r.RACK_ID)] = r; });

  var switchMap = {};
  var switchMetaMap = {};
  var switchesSyncedCount = 0;
  var latestSnmpAt = "";
  switches.forEach(function(sw) {
    var swId = clean_(sw.SWITCH_ID);
    if (!swId) return;
    switchMap[swId] = sw;
    var rk = rackMap[clean_(sw.RACK_ID)];
    var dc = rk ? dcMap[clean_(rk.DC_ID)] : null;
    var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
    var lastTrap = clean_(sw.LAST_TRAP_TYPE);
    var updatedAt = clean_((tel && tel.updatedAt) || sw.LAST_TRAP_AT);
    if (lastTrap === "SNMP Poll" || lastTrap === "SNMP Recovery" || isTrue_(sw.SNMP_ENABLED)) {
      switchesSyncedCount++;
    }
    if (updatedAt && (!latestSnmpAt || updatedAt > latestSnmpAt)) {
      latestSnmpAt = updatedAt;
    }
    switchMetaMap[swId] = {
      switchId: swId,
      hostname: clean_(sw.HOSTNAME) || swId,
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      dcId: dc ? clean_(dc.DC_ID) : "",
      dcCode: dc ? clean_(dc.DC_CODE || dc.DC_NAME) : "",
      dcName: dc ? clean_(dc.DC_NAME) : "",
      rackName: rk ? clean_(rk.RACK_NAME) : "",
      portMetrics: (tel && tel.ports && typeof tel.ports === "object") ? tel.ports : {},
      updatedAt: updatedAt
    };
  });

  var policyCountBySwitch = {};
  vlanPolicies.forEach(function(vp) {
    var swId = clean_(vp.SWITCH_ID);
    if (swId) policyCountBySwitch[swId] = (policyCountBySwitch[swId] || 0) + 1;
  });

  var portMap = {};
  ports.forEach(function(p) {
    var pid = clean_(p.PORT_ID);
    if (pid) portMap[pid] = p;
  });

  // Index explicit connections by portId and collect VLANs
  var connsByPort = {};
  connections.forEach(function(cn) {
    if (isTrue_(cn.IS_DELETED)) return;
    if (clean_(cn.CONNECTION_STATUS).toLowerCase() === "inactive") return;
    var pid = clean_(cn.PORT_ID);
    if (pid) {
      if (!connsByPort[pid]) connsByPort[pid] = [];
      connsByPort[pid].push(cn);
    }
  });

  // Per-VLAN global bucket map
  var buckets = {};
  var getBucket = function(vidNum) {
    if (!buckets[vidNum]) {
      buckets[vidNum] = {
        vlanId: vidNum,
        switchVlanNames: [],
        _nameSeen: {},
        switchPolicies: [],
        edgeBindings: [],
        _edgeSeen: {},
        infraBindings: [],
        _infraSeen: {},
        carryUplinks: [],
        bookings: [],
        activeClientKeys: {},
        terminatedClientKeys: {},
        clientSummaries: [],
        _clientSeen: {},
        totalMacCount: 0,
        lastSeenAt: ""
      };
    }
    return buckets[vidNum];
  };

  var bulkCarriers = []; // Uplinks & large trunks indexed once without polluting 4094 buckets

  // 1. Ingest Switch VLAN table (MASTER_VLAN)
  vlanPolicies.forEach(function(vp) {
    var vNum = parseInt(clean_(vp.VLAN_ID), 10);
    if (isNaN(vNum) || vNum < 1 || vNum > VLAN_POOL_MAX_ID) return;
    if (clean_(vp.STATUS).toLowerCase() === "inactive") return;
    var swId = clean_(vp.SWITCH_ID);
    var swMeta = switchMetaMap[swId];
    if (!swMeta) return;
    var vName = clean_(vp.VLAN_NAME);
    var isDefaultAuto = typeof isDefaultAutoVlanName_ === "function"
      ? isDefaultAutoVlanName_(vNum, vName)
      : (!vName || new RegExp("^VLAN\\s*0*" + vNum + "$", "i").test(vName));
    var swPolTotal = policyCountBySwitch[swId] || 0;

    // Jika switch mem-dump > 50 VLAN VTP/dot1q dengan nama default generik ("VLAN 0123"), hanya simpan bila punya nama custom / aktif di port
    if (isDefaultAuto && swPolTotal > 50) return;

    var bk = getBucket(vNum);
    bk.switchPolicies.push({
      vlanPolicyId: clean_(vp.VLAN_POLICY_ID),
      switchId: swId,
      switchHostname: swMeta.hostname,
      dcId: swMeta.dcId,
      dcCode: swMeta.dcCode,
      vlanName: vName || ("VLAN " + vNum),
      modeAllowed: clean_(vp.MODE_ALLOWED) || "All",
      isDefaultAutoName: isDefaultAuto
    });
    if (vName && !isDefaultAuto && !bk._nameSeen[vName.toLowerCase()]) {
      bk._nameSeen[vName.toLowerCase()] = true;
      bk.switchVlanNames.push(vName);
    }
  });

  // 2. Helper untuk menambah client attribution ke bucket VLAN
  var registerClientForBucket = function(bk, custInfo) {
    if (!custInfo) return;
    var key = custInfo.customerId ? ("ID:" + custInfo.customerId) : ("RAW:" + custInfo.customerName.toLowerCase());
    if (custInfo.isTerminated) {
      bk.terminatedClientKeys[key] = custInfo;
    } else {
      bk.activeClientKeys[key] = custInfo;
    }
    if (!bk._clientSeen[key]) {
      bk._clientSeen[key] = true;
      bk.clientSummaries.push(custInfo);
    }
  };

  // 3. Ingest Switch Ports + SNMP Telemetry + Interkoneksi
  ports.forEach(function(p) {
    var pid = clean_(p.PORT_ID);
    var swId = clean_(p.SWITCH_ID);
    var swMeta = switchMetaMap[swId];
    if (!pid || !swMeta) return;
    var pTel = swMeta.portMetrics[pid] || null;
    var portConns = connsByPort[pid] || [];
    var hasExplicitConn = portConns.length > 0;
    var isBond = typeof isBondingPortRow_ === "function"
      ? isBondingPortRow_(p)
      : /^(?:po|ag|eth-?trunk|ae|bagg|trk|lag|bond)/i.test(clean_(p.PORT_NAME));
    var lldpNeighbor = clean_(pTel && pTel.lldpNeighbor);
    var rawAlias = clean_(pTel && pTel.ifAlias);
    var rawDesc = rawAlias || cleanSwitchPortLabelForClientMatch_(p.NOTES) || clean_(p.UPLINK_TARGET);
    var infraCls = typeof classifyNetworkPortDescription_ === "function"
      ? classifyNetworkPortDescription_(rawAlias || p.NOTES || p.UPLINK_TARGET, { isFromSwitch: true })
      : null;

    var macList = (pTel && Array.isArray(pTel.macList)) ? pTel.macList : [];
    var macsByVlan = {};
    macList.forEach(function(entry) {
      if (!entry || typeof entry !== "object") return;
      var mv = parseInt(clean_(entry.vlan), 10);
      if (!isNaN(mv) && mv >= 1 && mv <= VLAN_POOL_MAX_ID) {
        macsByVlan[mv] = (macsByVlan[mv] || 0) + 1;
      }
    });

    // 3a. Explicit Interconnections pada port ini
    portConns.forEach(function(cn) {
      var cid = clean_(cn.CUSTOMER_ID);
      var custObj = custLookup.byId[cid] || {
        customerId: cid,
        customerName: cid || "Pelanggan CIS",
        status: "Active",
        isTerminated: false
      };
      var connVlans = typeof getAllVlansFromConnection_ === "function"
        ? getAllVlansFromConnection_(cn)
        : expandBoundedVlanSpec_(cn.ALLOWED_VLANS || cn.VLAN_ID, 256).vlans;
      connVlans.forEach(function(vNum) {
        var bk = getBucket(vNum);
        var eKey = pid + "::" + (cid || "CONN");
        if (!bk._edgeSeen[eKey]) {
          bk._edgeSeen[eKey] = true;
          bk.edgeBindings.push({
            source: "interconnection",
            interconnectionId: clean_(cn.INTERCONNECTION_ID),
            switchId: swId,
            switchHostname: swMeta.hostname,
            dcId: swMeta.dcId,
            dcCode: swMeta.dcCode,
            portId: pid,
            portName: clean_(p.PORT_NAME),
            operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
            vlanMode: clean_(cn.VLAN_MODE) || "Access",
            portDescription: rawDesc || custObj.customerName,
            customerId: custObj.customerId,
            customerName: custObj.customerName,
            customerStatus: custObj.status,
            isTerminated: custObj.isTerminated,
            macCount: macsByVlan[vNum] || 0,
            inBps: pTel && pTel.inBps !== undefined ? pTel.inBps : null,
            outBps: pTel && pTel.outBps !== undefined ? pTel.outBps : null
          });
          bk.totalMacCount += (macsByVlan[vNum] || 0);
        }
        registerClientForBucket(bk, Object.assign({ source: "INTERKONEKSI", matchScore: 100 }, custObj));
        if (swMeta.updatedAt && (!bk.lastSeenAt || swMeta.updatedAt > bk.lastSeenAt)) {
          bk.lastSeenAt = swMeta.updatedAt;
        }
      });
    });

    // 3b. Switch SNMP Port VLAN Telemetry (murni dari switch)
    var pVlanMeta = extractSwitchPortVlanSpecs_(p, pTel);
    if (!pVlanMeta.vlans.length && !pVlanMeta.intervals.length) return;

    var isInfraDedicated = !!(infraCls && (infraCls.category === "MANAGEMENT_OOB" || infraCls.category === "IXP_PEERING" || infraCls.category === "UPSTREAM_TRANSIT" || infraCls.category === "CONTENT_CDN"));
    var isBackboneCarry = !hasExplicitConn && (
      pVlanMeta.isBulkPassThrough ||
      isBond ||
      clean_(p.PORT_ROLE) === "Uplink" ||
      !!lldpNeighbor ||
      (infraCls && infraCls.category === "INTER_SWITCH")
    );

    if (isBackboneCarry && !isInfraDedicated) {
      bulkCarriers.push({
        switchId: swId,
        switchHostname: swMeta.hostname,
        dcId: swMeta.dcId,
        dcCode: swMeta.dcCode,
        portId: pid,
        portName: clean_(p.PORT_NAME),
        operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
        lldpNeighbor: lldpNeighbor,
        vlanMode: pVlanMeta.mode || "Trunk",
        summaryText: pVlanMeta.summaryText || (pVlanMeta.approxCount + " VLANs"),
        approxCount: pVlanMeta.approxCount,
        vlans: pVlanMeta.vlans,
        intervals: pVlanMeta.intervals
      });
      return;
    }

    // Edge port atau Dedicated Infra VLAN (MGMT / IXP / Transit / CDN)
    var matchedFromPort = (!hasExplicitConn && !isInfraDedicated && rawDesc)
      ? matchLabelToCustomerForVlan_(rawDesc, custLookup)
      : null;

    pVlanMeta.vlans.forEach(function(vNum) {
      var bk = getBucket(vNum);
      if (isInfraDedicated) {
        var iKey = pid + "::INFRA";
        if (!bk._infraSeen[iKey]) {
          bk._infraSeen[iKey] = true;
          bk.infraBindings.push({
            category: infraCls ? infraCls.category : "INFRA",
            switchId: swId,
            switchHostname: swMeta.hostname,
            dcId: swMeta.dcId,
            dcCode: swMeta.dcCode,
            portId: pid,
            portName: clean_(p.PORT_NAME),
            operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
            vlanMode: pVlanMeta.mode,
            portDescription: rawDesc || clean_(p.UPLINK_TARGET) || clean_(p.NOTES),
            macCount: macsByVlan[vNum] || 0
          });
          bk.totalMacCount += (macsByVlan[vNum] || 0);
        }
        return;
      }

      // Skip apabila port sudah ditautkan lewat INTERKONEKSI untuk pelanggan ini di VLAN yang sama
      var alreadyConnOnPort = bk.edgeBindings.some(function(eb) { return eb.portId === pid && eb.source === "interconnection"; });
      if (alreadyConnOnPort) return;

      // Coba cocokkan juga dari nama VLAN switch bila label port kosong
      var matched = matchedFromPort;
      if (!matched && bk.switchVlanNames.length) {
        for (var vi = 0; vi < bk.switchVlanNames.length; vi++) {
          var vCust = matchLabelToCustomerForVlan_(bk.switchVlanNames[vi], custLookup);
          if (vCust) {
            matched = vCust;
            break;
          }
        }
      }

      var rawPortCustKey = matched
        ? ("ID:" + matched.customerId)
        : (rawDesc ? ("SWLBL:" + rawDesc.toLowerCase()) : ("PORT:" + swId + "/" + pid));
      var eKey2 = pid + "::" + rawPortCustKey;
      if (!bk._edgeSeen[eKey2]) {
        bk._edgeSeen[eKey2] = true;
        bk.edgeBindings.push({
          source: "switch_snmp",
          switchId: swId,
          switchHostname: swMeta.hostname,
          dcId: swMeta.dcId,
          dcCode: swMeta.dcCode,
          portId: pid,
          portName: clean_(p.PORT_NAME),
          operStatus: clean_(p.OPERATIONAL_STATUS) || "Up",
          vlanMode: pVlanMeta.mode,
          portDescription: rawDesc || bk.switchVlanNames[0] || ("Port " + clean_(p.PORT_NAME)),
          customerId: matched ? matched.customerId : "",
          customerName: matched ? matched.customerName : "",
          customerStatus: matched ? matched.status : "",
          isTerminated: matched ? matched.isTerminated : false,
          matchScore: matched ? matched.matchScore : 0,
          macCount: macsByVlan[vNum] || 0,
          inBps: pTel && pTel.inBps !== undefined ? pTel.inBps : null,
          outBps: pTel && pTel.outBps !== undefined ? pTel.outBps : null
        });
        bk.totalMacCount += (macsByVlan[vNum] || 0);
      }

      if (matched) {
        registerClientForBucket(bk, Object.assign({ source: "Switch SNMP Auto-Match", matchScore: matched.matchScore }, matched));
      } else if (rawDesc || bk.switchVlanNames.length) {
        var lbl = rawDesc || bk.switchVlanNames[0];
        var rawNorm = typeof normalizeCompanyKey_ === "function" ? normalizeCompanyKey_(lbl) : lbl.toLowerCase().replace(/[^a-z0-9]/g, "");
        bk.activeClientKeys["LBL:" + (rawNorm || lbl.toLowerCase())] = {
          customerId: "",
          customerName: lbl,
          status: "Unmatched Switch",
          isTerminated: false,
          source: "Switch SNMP"
        };
      } else {
        bk.activeClientKeys["PORT:" + swId + "/" + pid] = {
          customerId: "",
          customerName: swMeta.hostname + " / " + clean_(p.PORT_NAME),
          status: "Port Active",
          isTerminated: false,
          source: "Switch SNMP"
        };
      }
      if (swMeta.updatedAt && (!bk.lastSeenAt || swMeta.updatedAt > bk.lastSeenAt)) {
        bk.lastSeenAt = swMeta.updatedAt;
      }
    });
  });

  // 4. Pasangkan nama VLAN switch ke customer bila belum punya edge port (IDLE atau INFRA)
  Object.keys(buckets).forEach(function(k) {
    var bk = buckets[k];
    if (bk.edgeBindings.length === 0 && bk.infraBindings.length === 0 && bk.switchVlanNames.length > 0) {
      for (var i = 0; i < bk.switchVlanNames.length; i++) {
        var vnm = bk.switchVlanNames[i];
        var infraV = typeof classifyNetworkPortDescription_ === "function"
          ? classifyNetworkPortDescription_(vnm, { isFromSwitch: true })
          : null;
        if (infraV && infraV.category !== "CLI_ARTIFACT") {
          bk.infraBindings.push({
            category: infraV.category,
            switchId: bk.switchPolicies[0] ? bk.switchPolicies[0].switchId : "",
            switchHostname: bk.switchPolicies[0] ? bk.switchPolicies[0].switchHostname : "",
            dcId: bk.switchPolicies[0] ? bk.switchPolicies[0].dcId : "",
            dcCode: bk.switchPolicies[0] ? bk.switchPolicies[0].dcCode : "",
            portId: "",
            portName: "VLAN Policy Switch",
            operStatus: "Configured",
            vlanMode: bk.switchPolicies[0] ? bk.switchPolicies[0].modeAllowed : "",
            portDescription: vnm,
            macCount: 0
          });
          break;
        }
        var mc = matchLabelToCustomerForVlan_(vnm, custLookup);
        if (mc) {
          registerClientForBucket(bk, Object.assign({ source: "Switch VLAN Name", matchScore: mc.matchScore }, mc));
          break;
        }
      }
    }
  });

  // 5. Ingest Bookings
  var activeBookingsByVlan = {};
  bookings.forEach(function(b) {
    var vid = parseInt(b.vlanId, 10);
    if (isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) return;
    if (clean_(b.status) === "Booked") {
      if (!activeBookingsByVlan[vid]) activeBookingsByVlan[vid] = [];
      activeBookingsByVlan[vid].push(b);
      getBucket(vid).bookings.push(b);
    }
  });

  // 6. Evaluasi status global seluruh 1..4094 (fokus 2..4094 untuk pool global)
  var kpis = {
    totalPool: (VLAN_POOL_MAX_ID - VLAN_POOL_MIN_ID + 1), // 4093
    availableCount: 0,
    clientUsedCount: 0,
    bookedCount: 0,
    infraCount: 0,
    unmatchedSwitchCount: 0,
    idleSwitchCount: 0,
    conflictCount: 0,
    zombieCount: 0,
    reservedCount: 0,
    switchesSyncedCount: switchesSyncedCount,
    totalSwitchesCount: switches.length,
    lastSnmpSyncAt: latestSnmpAt
  };

  var compactNonAvailable = {};
  var evaluatedByVlan = {};

  for (var vid = 1; vid <= VLAN_POOL_MAX_ID; vid++) {
    var isPoolVlan = vid >= VLAN_POOL_MIN_ID;
    var bk = buckets[vid] || null;
    var stKey = "AVAILABLE";
    var conflictReason = "";

    if (reservedSet[vid]) {
      stKey = "RESERVED";
    } else if (bk) {
      var activeKeysArr = Object.keys(bk.activeClientKeys);
      var termKeysArr = Object.keys(bk.terminatedClientKeys);
      var activeBooked = activeBookingsByVlan[vid] || [];

      if (activeKeysArr.length > 1) {
        stKey = "CONFLICT";
        conflictReason = "Terdeteksi dipakai oleh " + activeKeysArr.length + " entitas berbeda secara bersamaan pada scope global.";
      } else if (activeBooked.length > 1) {
        stKey = "CONFLICT";
        conflictReason = "Terdapat lebih dari 1 booking aktif untuk VLAN yang sama.";
      } else if (activeBooked.length === 1 && (activeKeysArr.length >= 1 || bk.infraBindings.length >= 1)) {
        // Cek apakah client yang memakai di switch sama dengan pemegang booking
        var b0 = activeBooked[0];
        var bKey = b0.customerId ? ("ID:" + b0.customerId) : "";
        var sameEntity = (bKey && bk.activeClientKeys[bKey]) ||
          (bk.clientSummaries.length === 1 && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(b0.customerName, bk.clientSummaries[0].customerName) >= 78);
        if (sameEntity) {
          stKey = "CLIENT_USED";
        } else {
          stKey = "CONFLICT";
          conflictReason = "Sudah dibooking untuk " + (b0.customerName || "-") + " namun terdeteksi terpakai di switch oleh entitas lain.";
        }
      } else if (termKeysArr.length > 0 && activeKeysArr.length === 0) {
        stKey = "ZOMBIE";
      } else if (bk.clientSummaries.length > 0) {
        stKey = "CLIENT_USED";
      } else if (bk.infraBindings.length > 0 && bk.edgeBindings.length === 0) {
        stKey = "INFRA";
      } else if (bk.edgeBindings.length > 0) {
        stKey = "UNMATCHED_SWITCH";
      } else if (activeBooked.length > 0) {
        stKey = "BOOKED";
      } else if (bk.switchPolicies.length > 0) {
        stKey = "IDLE_SWITCH";
      }
    }

    if (isPoolVlan) {
      if (stKey === "AVAILABLE") kpis.availableCount++;
      else if (stKey === "CLIENT_USED") kpis.clientUsedCount++;
      else if (stKey === "BOOKED") kpis.bookedCount++;
      else if (stKey === "INFRA") kpis.infraCount++;
      else if (stKey === "UNMATCHED_SWITCH") kpis.unmatchedSwitchCount++;
      else if (stKey === "IDLE_SWITCH") kpis.idleSwitchCount++;
      else if (stKey === "CONFLICT") kpis.conflictCount++;
      else if (stKey === "ZOMBIE") kpis.zombieCount++;
      else if (stKey === "RESERVED") kpis.reservedCount++;
    }

    if (stKey !== "AVAILABLE") {
      var stMeta = VLAN_STATUS_META[stKey];
      var activeB0 = (bk && bk.bookings && bk.bookings[0]) || null;
      var primaryLbl = "";
      if (bk && bk.clientSummaries.length) primaryLbl = bk.clientSummaries[0].customerName;
      else if (activeB0) primaryLbl = activeB0.customerName;
      else if (bk && bk.switchVlanNames.length) primaryLbl = bk.switchVlanNames[0];
      else if (bk && bk.edgeBindings.length) primaryLbl = bk.edgeBindings[0].portDescription;
      else if (bk && bk.infraBindings.length) primaryLbl = bk.infraBindings[0].portDescription;
      else if (stKey === "RESERVED") primaryLbl = "Reserved Sistem";

      compactNonAvailable[vid] = {
        s: stMeta.code,
        k: stKey,
        l: primaryLbl.slice(0, 48)
      };

      var carryCount = 0;
      var carryPreview = [];
      for (var ci = 0; ci < bulkCarriers.length; ci++) {
        var cr = bulkCarriers[ci];
        if (cr.vlans.indexOf(vid) !== -1 || intervalsContainVlan_(cr.intervals, vid)) {
          carryCount++;
          if (carryPreview.length < 4) {
            carryPreview.push(cr.switchHostname + ":" + cr.portName);
          }
        }
      }

      var primarySwitchHost = "";
      if (bk && bk.edgeBindings.length) primarySwitchHost = bk.edgeBindings[0].switchHostname;
      else if (bk && bk.infraBindings.length) primarySwitchHost = bk.infraBindings[0].switchHostname;
      else if (bk && bk.switchPolicies.length) primarySwitchHost = bk.switchPolicies[0].switchHostname;
      else if (activeB0 && switchMetaMap[activeB0.targetSwitchId]) primarySwitchHost = switchMetaMap[activeB0.targetSwitchId].hostname;

      evaluatedByVlan[vid] = {
        vlanId: vid,
        status: stKey,
        statusLabel: stMeta.label,
        badgeClass: stMeta.badge,
        primaryLabel: primaryLbl || ("VLAN " + vid),
        primarySwitchHostname: primarySwitchHost,
        switchVlanNames: bk ? bk.switchVlanNames : [],
        clients: bk ? bk.clientSummaries : [],
        edgeBindings: bk ? bk.edgeBindings : [],
        infraBindings: bk ? bk.infraBindings : [],
        switchPolicies: bk ? bk.switchPolicies : [],
        bookings: bk ? bk.bookings : [],
        carryUplinkCount: carryCount,
        carryUplinkPreview: carryPreview,
        totalMacCount: bk ? bk.totalMacCount : 0,
        lastSeenAt: bk ? bk.lastSeenAt : "",
        conflictReason: conflictReason
      };
    }
  }

  // Filter items untuk tabel Direktori VLAN
  var fDc = clean_(filters.dcId);
  var fSw = clean_(filters.switchId);
  var fSt = clean_(filters.status).toUpperCase();
  var fSearch = clean_(filters.search).toLowerCase();

  var items = Object.keys(evaluatedByVlan)
    .map(function(k) { return evaluatedByVlan[k]; })
    .filter(function(item) {
      if (item.vlanId === 1 && !fSt && !fSearch) return false; // Skip default VLAN 1 unless queried
      if (fSt && item.status !== fSt) return false;
      if (fDc) {
        var matchDc = item.edgeBindings.some(function(b) { return b.dcId === fDc; }) ||
          item.infraBindings.some(function(b) { return b.dcId === fDc; }) ||
          item.switchPolicies.some(function(p) { return p.dcId === fDc; }) ||
          item.bookings.some(function(b) { return clean_(b.targetDcId) === fDc; });
        if (!matchDc) return false;
      }
      if (fSw) {
        var matchSw = item.edgeBindings.some(function(b) { return b.switchId === fSw; }) ||
          item.infraBindings.some(function(b) { return b.switchId === fSw; }) ||
          item.switchPolicies.some(function(p) { return p.switchId === fSw; }) ||
          item.bookings.some(function(b) { return clean_(b.targetSwitchId) === fSw; });
        if (!matchSw) return false;
      }
      if (fSearch) {
        var hay = [
          String(item.vlanId),
          "vlan " + item.vlanId,
          item.primaryLabel,
          item.statusLabel,
          item.switchVlanNames.join(" "),
          item.clients.map(function(c) { return [c.customerId, c.customerName, c.externalId].join(" "); }).join(" "),
          item.edgeBindings.map(function(b) { return [b.switchHostname, b.dcCode, b.portName, b.portDescription, b.customerName].join(" "); }).join(" "),
          item.infraBindings.map(function(b) { return [b.switchHostname, b.portName, b.portDescription].join(" "); }).join(" "),
          item.bookings.map(function(b) { return [b.bookingId, b.customerName, b.vlanName, b.ticketNo].join(" "); }).join(" ")
        ].join(" ").toLowerCase();
        if (hay.indexOf(fSearch) === -1) return false;
      }
      return true;
    })
    .sort(function(a, b) {
      if (a.status === "CONFLICT" && b.status !== "CONFLICT") return -1;
      if (b.status === "CONFLICT" && a.status !== "CONFLICT") return 1;
      return a.vlanId - b.vlanId;
    });

  return {
    kpis: kpis,
    compactNonAvailable: compactNonAvailable,
    evaluatedByVlan: evaluatedByVlan,
    items: items,
    bookings: bookings,
    bulkCarriers: bulkCarriers,
    switchMetaMap: switchMetaMap,
    filterOptions: {
      dataCenters: dcs.map(function(d) {
        return { dcId: clean_(d.DC_ID), dcCode: clean_(d.DC_CODE || d.DC_NAME), dcName: clean_(d.DC_NAME) };
      }),
      switches: switches.map(function(sw) {
        var m = switchMetaMap[clean_(sw.SWITCH_ID)] || {};
        return {
          switchId: clean_(sw.SWITCH_ID),
          hostname: clean_(sw.HOSTNAME),
          dcId: m.dcId || "",
          dcCode: m.dcCode || "",
          snmpEnabled: isTrue_(sw.SNMP_ENABLED)
        };
      })
    }
  };
}

function reconcileVlanBookingsFromSnmp_(sw, polledVlans, polledPorts, actor) {
  var bookings = readVlanBookingsRaw_();
  var activeBooked = bookings.filter(function(b) { return clean_(b.status) === "Booked"; });
  if (!activeBooked.length) return { activatedCount: 0 };

  var bookedByVid = {};
  activeBooked.forEach(function(b) {
    var vid = parseInt(b.vlanId, 10);
    if (!isNaN(vid)) {
      if (!bookedByVid[vid]) bookedByVid[vid] = [];
      bookedByVid[vid].push(b);
    }
  });

  var swId = clean_(sw && sw.SWITCH_ID);
  var swHost = clean_(sw && sw.HOSTNAME) || swId;
  var detectedVids = {}; // vid -> { portName, vlanName }

  (Array.isArray(polledVlans) ? polledVlans : []).forEach(function(vItem) {
    var vid = parseInt(clean_(vItem && (vItem.vlanId || vItem.id)), 10);
    if (isNaN(vid) || !bookedByVid[vid]) return;
    var vName = clean_(vItem && (vItem.vlanName || vItem.name));
    var isDef = typeof isDefaultAutoVlanName_ === "function" ? isDefaultAutoVlanName_(vid, vName) : (!vName);
    var bookedTargetsThisSw = bookedByVid[vid].some(function(b) { return clean_(b.targetSwitchId) === swId; });
    if (!isDef || bookedTargetsThisSw) {
      detectedVids[vid] = detectedVids[vid] || { portName: "", vlanName: vName };
    }
  });

  (Array.isArray(polledPorts) ? polledPorts : []).forEach(function(pItem) {
    if (!pItem || typeof pItem !== "object") return;
    var pName = clean_(pItem.portName || pItem.ifName || pItem.ifDescr);
    var isBond = typeof isBondingPortName_ === "function" && isBondingPortName_(pName);
    var lldp = clean_(pItem.lldpNeighbor);
    if (isBond || lldp) return; // Abaikan carry port inter-switch agar tidak false-trigger aktivasi dini
    var pMeta = extractSwitchPortVlanSpecs_(
      { NOTES: clean_(pItem.ifAlias) },
      pItem
    );
    if (pMeta.isBulkPassThrough) return;
    pMeta.vlans.forEach(function(vid) {
      if (!bookedByVid[vid]) return;
      detectedVids[vid] = { portName: pName, vlanName: clean_(pItem.ifAlias) || clean_(pItem.vlanSummary) };
    });
  });

  var nowIso = new Date().toISOString();
  var activated = [];
  bookings.forEach(function(b) {
    if (clean_(b.status) !== "Booked") return;
    var vid = parseInt(b.vlanId, 10);
    var hit = detectedVids[vid];
    if (!hit) return;
    b.status = "Activated";
    b.activatedAt = nowIso;
    b.activatedSwitchId = swId;
    b.activatedSwitchName = swHost;
    b.activatedPortName = hit.portName || "";
    b.updatedAt = nowIso;
    activated.push(b);
  });

  if (activated.length > 0) {
    writeVlanBookingsRaw_(bookings, actor || "SNMP_AUTO_POLLER");
    activated.forEach(function(ab) {
      var msg = "VLAN " + ab.vlanId + " (Booking " + ab.bookingId + " untuk " + (ab.customerName || ab.vlanName || "-") + ") otomatis berstatus Activated setelah terdeteksi di switch " + swHost + (ab.activatedPortName ? (" port " + ab.activatedPortName) : "") + ".";
      logAction_(actor || "SNMP_AUTO_POLLER", "SYNC", "VLAN_BOOKING", ab.bookingId, msg);
      if (typeof createNotification_ === "function") {
        try {
          createNotification_("admin", "VLAN_BOOKING_ACTIVATED", "VLAN Booking Aktif di Switch", msg, "VLAN_BOOKING", ab.bookingId);
        } catch (_nErr) {}
      }
    });
  }

  return { activatedCount: activated.length, activated: activated };
}

function apiGetVlanDatabaseOverview(sessionToken, filters) {
  requireAuth_(sessionToken, "interconnection:view");
  var idx = buildVlanInventoryIndex_(filters || {});
  return {
    kpis: idx.kpis,
    compactNonAvailable: idx.compactNonAvailable,
    items: idx.items,
    bookings: idx.bookings,
    filterOptions: idx.filterOptions
  };
}

function apiGetVlanDetail(sessionToken, vlanId) {
  requireAuth_(sessionToken, "interconnection:view");
  var vid = parseInt(clean_(vlanId), 10);
  if (isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) {
    throw new Error("VLAN ID harus berupa angka valid 1–4094.");
  }
  var idx = buildVlanInventoryIndex_({});
  var existing = idx.evaluatedByVlan[vid];

  // Ambil daftar MAC aktif yang lewat pada VLAN ini dari semua switch SNMP
  var liveMacs = [];
  Object.keys(idx.switchMetaMap).forEach(function(swId) {
    var swMeta = idx.switchMetaMap[swId];
    var pMetrics = swMeta.portMetrics || {};
    Object.keys(pMetrics).forEach(function(pid) {
      var pm = pMetrics[pid];
      var mList = Array.isArray(pm && pm.macList) ? pm.macList : [];
      var portObj = findById_(DB.PORT, "PORT_ID", pid);
      mList.forEach(function(entry) {
        if (!entry || typeof entry !== "object") return;
        if (parseInt(clean_(entry.vlan), 10) === vid) {
          liveMacs.push({
            switchHostname: swMeta.hostname,
            portName: portObj ? clean_(portObj.PORT_NAME) : pid,
            mac: clean_(entry.mac)
          });
        }
      });
    });
  });

  // Jalur uplink/backbone trunk yang membawa VLAN ini
  var carriers = [];
  idx.bulkCarriers.forEach(function(cr) {
    if (cr.vlans.indexOf(vid) !== -1 || intervalsContainVlan_(cr.intervals, vid)) {
      carriers.push({
        switchId: cr.switchId,
        switchHostname: cr.switchHostname,
        dcCode: cr.dcCode,
        portId: cr.portId,
        portName: cr.portName,
        operStatus: cr.operStatus,
        lldpNeighbor: cr.lldpNeighbor,
        vlanMode: cr.vlanMode
      });
    }
  });

  if (!existing) {
    return {
      vlanId: vid,
      status: "AVAILABLE",
      statusLabel: VLAN_STATUS_META.AVAILABLE.label,
      badgeClass: VLAN_STATUS_META.AVAILABLE.badge,
      isGloballyFree: true,
      primaryLabel: "Belum digunakan di switch mana pun (Bebas Global)",
      switchVlanNames: [],
      clients: [],
      edgeBindings: [],
      infraBindings: [],
      switchPolicies: [],
      bookings: [],
      carryUplinkCount: carriers.length,
      carryUplinks: carriers,
      liveMacs: liveMacs,
      conflictReason: ""
    };
  }

  return Object.assign({}, existing, {
    isGloballyFree: false,
    carryUplinks: carriers,
    liveMacs: liveMacs
  });
}

function apiFindAvailableVlans(sessionToken, opts) {
  requireAuth_(sessionToken, "interconnection:view");
  opts = opts || {};
  var rStart = Math.max(VLAN_POOL_MIN_ID, parseInt(opts.rangeStart, 10) || VLAN_POOL_MIN_ID);
  var rEnd = Math.min(VLAN_POOL_MAX_ID, parseInt(opts.rangeEnd, 10) || VLAN_POOL_MAX_ID);
  if (rStart > rEnd) throw new Error("Range VLAN awal harus <= akhir.");
  var count = Math.max(1, Math.min(30, parseInt(opts.count, 10) || 1));
  var contiguous = isTrue_(opts.contiguous);
  var includeIdleSwitch = isTrue_(opts.includeIdleSwitch);

  var idx = buildVlanInventoryIndex_({});
  var isVlanFree = function(v) {
    var ev = idx.evaluatedByVlan[v];
    if (!ev) return true;
    if (includeIdleSwitch && ev.status === "IDLE_SWITCH") return true;
    return false;
  };

  var candidates = [];
  var blocks = [];

  if (contiguous && count > 1) {
    var streak = [];
    for (var v = rStart; v <= rEnd; v++) {
      if (isVlanFree(v)) {
        streak.push(v);
        if (streak.length === count) {
          blocks.push({
            start: streak[0],
            end: streak[streak.length - 1],
            spec: streak[0] + "-" + streak[streak.length - 1],
            vlans: streak.slice()
          });
          if (blocks.length >= 10) break;
          // Lanjut setelah blok agar rekomendasi tidak tumpang tindih
          streak = [];
        }
      } else {
        streak = [];
      }
    }
    candidates = blocks.length ? blocks[0].vlans : [];
  } else {
    for (var vv = rStart; vv <= rEnd; vv++) {
      if (isVlanFree(vv)) {
        candidates.push(vv);
        if (candidates.length >= Math.max(count * 3, 24) || candidates.length >= 60) break;
      }
    }
  }

  return {
    success: true,
    rangeStart: rStart,
    rangeEnd: rEnd,
    requestedCount: count,
    contiguous: contiguous,
    candidates: candidates.slice(0, Math.max(count, 20)),
    blocks: blocks,
    globalAvailableCount: idx.kpis.availableCount
  };
}

function apiSaveVlanBooking(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload || {};

  return withLock_(function() {
    var bookingId = clean_(payload.bookingId);
    var customerId = clean_(payload.customerId);
    var customerName = clean_(payload.customerName);
    if (customerId && !customerName) {
      var cu = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
      if (cu) customerName = clean_(cu.COMPANY_NAME) || clean_(cu.CUSTOMER_NAME);
    }
    if (!customerName && !clean_(payload.vlanName)) {
      throw new Error("Nama Client atau Nama VLAN rencana wajib diisi.");
    }

    var targetDcId = clean_(payload.targetDcId);
    var targetSwitchId = clean_(payload.targetSwitchId);
    var targetPortId = clean_(payload.targetPortId);
    if (targetSwitchId && !targetDcId) {
      var swObj = findById_(DB.SWITCH, "SWITCH_ID", targetSwitchId);
      if (swObj) {
        var rkObj = findById_(DB.RACK, "RACK_ID", swObj.RACK_ID);
        if (rkObj) targetDcId = clean_(rkObj.DC_ID);
      }
    }

    var bookings = readVlanBookingsRaw_();
    var idx = buildVlanInventoryIndex_({});
    var nowIso = new Date().toISOString();

    if (bookingId) {
      var existing = bookings.find(function(b) { return clean_(b.bookingId) === bookingId; });
      if (!existing) throw new Error("Data Booking VLAN tidak ditemukan.");
      existing.vlanName = clean_(payload.vlanName) || existing.vlanName;
      existing.customerId = customerId;
      existing.customerName = customerName || existing.customerName;
      existing.targetDcId = targetDcId;
      existing.targetSwitchId = targetSwitchId;
      existing.targetPortId = targetPortId;
      existing.vlanMode = clean_(payload.vlanMode) || existing.vlanMode || "Access";
      existing.ticketNo = clean_(payload.ticketNo);
      existing.expiresAt = clean_(payload.expiresAt);
      existing.notes = clean_(payload.notes);
      existing.updatedAt = nowIso;
      writeVlanBookingsRaw_(bookings, auth.actor);
      logAction_(auth.actor, "UPDATE", "VLAN_BOOKING", bookingId, "Memperbarui booking VLAN " + existing.vlanId + " (" + existing.customerName + ").");
      return { success: true, bookingId: bookingId, message: "Booking VLAN " + existing.vlanId + " berhasil diperbarui." };
    }

    var rawSpec = clean_(payload.vlanSpec || payload.vlanId);
    var parsed = parseVlanSpec_(rawSpec);
    if (!parsed.valid || !parsed.vlans.length) {
      throw new Error(parsed.errors[0] || "VLAN ID (2–4094) wajib diisi.");
    }
    if (parsed.vlans.length > 20) {
      throw new Error("Maksimal 20 VLAN per aksi booking.");
    }

    // Validasi ketat keunikan global
    for (var i = 0; i < parsed.vlans.length; i++) {
      var vid = parsed.vlans[i];
      if (vid < VLAN_POOL_MIN_ID || vid > VLAN_POOL_MAX_ID) {
        throw new Error("VLAN " + vid + " harus berada dalam rentang global 2–4094.");
      }
      var ev = idx.evaluatedByVlan[vid];
      if (ev && !isTrue_(payload.allowIdleOverride && ev.status === "IDLE_SWITCH")) {
        throw new Error("VLAN " + vid + " tidak tersedia (" + ev.statusLabel + ": " + (ev.primaryLabel || "-") + ").");
      }
    }

    var existingIdList = bookings.map(function(b) { return { VLAN_BOOKING_ID: b.bookingId }; });
    var createdIds = [];
    parsed.vlans.forEach(function(vid) {
      var newId = generateSequentialId_("VLB", existingIdList, "VLAN_BOOKING_ID", 4);
      existingIdList.push({ VLAN_BOOKING_ID: newId });
      var rec = {
        bookingId: newId,
        vlanId: vid,
        vlanName: clean_(payload.vlanName) || ((customerName || "VLAN") + " " + vid),
        customerId: customerId,
        customerName: customerName || clean_(payload.vlanName),
        targetDcId: targetDcId,
        targetSwitchId: targetSwitchId,
        targetPortId: targetPortId,
        vlanMode: clean_(payload.vlanMode) || "Access",
        ticketNo: clean_(payload.ticketNo),
        expiresAt: clean_(payload.expiresAt),
        notes: clean_(payload.notes),
        status: "Booked",
        bookedAt: nowIso,
        bookedBy: auth.actor,
        activatedAt: "",
        activatedSwitchId: "",
        activatedSwitchName: "",
        activatedPortName: "",
        releasedAt: "",
        releasedBy: "",
        updatedAt: nowIso
      };
      bookings.unshift(rec);
      createdIds.push(newId);
    });

    writeVlanBookingsRaw_(bookings, auth.actor);
    logAction_(auth.actor, "CREATE", "VLAN_BOOKING", createdIds.join(","), "Booking " + parsed.vlans.length + " VLAN (" + parsed.vlans.join(",") + ") untuk " + (customerName || "-") + ".");
    return {
      success: true,
      bookingIds: createdIds,
      vlanIds: parsed.vlans,
      message: parsed.vlans.length + " VLAN (" + parsed.vlans.join(", ") + ") berhasil dibooking."
    };
  });
}

function apiReleaseVlanBooking(sessionToken, bookingId, mode) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  var bid = clean_(bookingId);
  var act = clean_(mode).toLowerCase() || "release";
  if (!bid) throw new Error("Booking ID wajib diisi.");

  return withLock_(function() {
    var bookings = readVlanBookingsRaw_();
    var idxPos = -1;
    for (var i = 0; i < bookings.length; i++) {
      if (clean_(bookings[i].bookingId) === bid) {
        idxPos = i;
        break;
      }
    }
    if (idxPos === -1) throw new Error("Booking VLAN tidak ditemukan.");
    var item = bookings[idxPos];

    if (act === "delete") {
      bookings.splice(idxPos, 1);
      writeVlanBookingsRaw_(bookings, auth.actor);
      logAction_(auth.actor, "DELETE", "VLAN_BOOKING", bid, "Menghapus permanen booking VLAN " + item.vlanId + ".");
      return { success: true, message: "Booking VLAN " + item.vlanId + " dihapus permanen." };
    }

    item.status = "Released";
    item.releasedAt = new Date().toISOString();
    item.releasedBy = auth.actor;
    item.updatedAt = item.releasedAt;
    writeVlanBookingsRaw_(bookings, auth.actor);
    logAction_(auth.actor, "RELEASE", "VLAN_BOOKING", bid, "Melepaskan booking VLAN " + item.vlanId + " kembali ke pool Available.");
    return { success: true, message: "Booking VLAN " + item.vlanId + " berhasil dilepaskan (Available)." };
  });
}

function apiLinkVlanUsageToCustomer(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  payload = payload || {};
  var swId = clean_(payload.switchId);
  var portId = clean_(payload.portId);
  var vid = parseInt(clean_(payload.vlanId), 10);
  if (!swId || !portId || isNaN(vid) || vid < 1 || vid > VLAN_POOL_MAX_ID) {
    throw new Error("Switch, Port, dan VLAN ID valid wajib diisi.");
  }

  var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
  var port = findById_(DB.PORT, "PORT_ID", portId);
  if (!sw || !port) throw new Error("Switch atau Port tidak ditemukan.");
  var rk = findById_(DB.RACK, "RACK_ID", sw.RACK_ID);
  var dcId = rk ? clean_(rk.DC_ID) : "";

  if (isTrue_(payload.markAsInfra)) {
    return withLock_(function() {
      port.PORT_ROLE = "Uplink";
      var curTgt = clean_(port.UPLINK_TARGET);
      var infLbl = clean_(payload.infraLabel) || clean_(port.NOTES) || ("Infra VLAN " + vid);
      if (infLbl.indexOf("[INFRA:") === -1) {
        port.UPLINK_TARGET = curTgt || ("[INFRA: UPLINK_DOWNLINK_BACKBONE] " + infLbl);
      }
      writeObject_(DB.PORT, port._row, port);
      invalidateSheetCache_(DB.PORT);
      logAction_(auth.actor, "UPDATE", "MASTER_PORT", portId, "Menandai port " + port.PORT_NAME + " (VLAN " + vid + ") sebagai Infrastruktur / Non-Pelanggan.");
      return { success: true, message: "Port & VLAN " + vid + " ditandai sebagai Infrastruktur." };
    });
  }

  var customerId = clean_(payload.customerId);
  if (!customerId) throw new Error("Pelanggan CIS wajib dipilih untuk ditautkan ke VLAN " + vid + ".");
  var vMode = clean_(payload.vlanMode) || "Access";

  var connRes = apiAddInterconnection(sessionToken, {
    customerId: customerId,
    dataCenterId: dcId,
    rackId: clean_(sw.RACK_ID),
    switchId: swId,
    portId: portId,
    vlanMode: vMode,
    vlanId: (vMode === "Access" || vMode === "Hybrid" || vMode === "QinQ") ? String(vid) : "",
    allowedVlans: (vMode === "Trunk" || vMode === "Hybrid") ? String(vid) : "",
    connectionStatus: "Active",
    notes: clean_(payload.notes) || "Ditautkan dari Database VLAN"
  });

  // Bila sebelumnya ada booking aktif VLAN ini untuk customer yang sama, tandai Activated
  var bookings = readVlanBookingsRaw_();
  var touchedBooking = false;
  var nowIso = new Date().toISOString();
  bookings.forEach(function(b) {
    if (clean_(b.status) === "Booked" && parseInt(b.vlanId, 10) === vid) {
      b.status = "Activated";
      b.activatedAt = nowIso;
      b.activatedSwitchId = swId;
      b.activatedSwitchName = clean_(sw.HOSTNAME);
      b.activatedPortName = clean_(port.PORT_NAME);
      b.updatedAt = nowIso;
      touchedBooking = true;
    }
  });
  if (touchedBooking) writeVlanBookingsRaw_(bookings, auth.actor);

  return {
    success: true,
    interconnectionId: connRes && connRes.interconnectionId,
    message: "VLAN " + vid + " berhasil ditautkan ke pelanggan CIS."
  };
}

function getBookingConflictForVlanList_(vlanIds, customer) {
  if (!Array.isArray(vlanIds) || !vlanIds.length) return [];
  var bookings = readVlanBookingsRaw_();
  var active = bookings.filter(function(b) { return clean_(b.status) === "Booked"; });
  if (!active.length) return [];

  var custId = clean_(customer && customer.CUSTOMER_ID);
  var custNm = clean_(customer && (customer.COMPANY_NAME || customer.CUSTOMER_NAME));
  var conflicts = [];

  active.forEach(function(b) {
    var vid = parseInt(b.vlanId, 10);
    if (vlanIds.indexOf(vid) === -1) return;
    var bCid = clean_(b.customerId);
    var bNm = clean_(b.customerName);
    var sameCust = (bCid && custId && bCid === custId) ||
      (!bCid && bNm && custNm && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(bNm, custNm) >= 78);
    if (!sameCust && (bCid || bNm)) {
      conflicts.push({ vlanId: vid, bookingId: b.bookingId, customerName: bNm || bCid });
    }
  });
  return conflicts;
}

function activateVlanBookingsForConnection_(conn, customer, maps, actor) {
  var vlanIds = typeof getAllVlansFromConnection_ === "function" ? getAllVlansFromConnection_(conn) : [];
  if (!vlanIds.length) return;
  var bookings = readVlanBookingsRaw_();
  var changed = false;
  var nowIso = new Date().toISOString();
  var swObj = maps && maps.switchMap ? maps.switchMap[clean_(conn.SWITCH_ID)] : null;
  var portObj = maps && maps.portMap ? maps.portMap[clean_(conn.PORT_ID)] : null;
  var custId = clean_(customer && customer.CUSTOMER_ID);
  var custNm = clean_(customer && (customer.COMPANY_NAME || customer.CUSTOMER_NAME));

  bookings.forEach(function(b) {
    if (clean_(b.status) !== "Booked") return;
    var vid = parseInt(b.vlanId, 10);
    if (vlanIds.indexOf(vid) === -1) return;
    var bCid = clean_(b.customerId);
    var bNm = clean_(b.customerName);
    var sameOrGeneric = !bCid || (custId && bCid === custId) ||
      (bNm && custNm && typeof computeCompanyMatchScore_ === "function" && computeCompanyMatchScore_(bNm, custNm) >= 78);
    if (!sameOrGeneric) return;
    b.status = "Activated";
    b.activatedAt = nowIso;
    b.activatedSwitchId = clean_(conn.SWITCH_ID);
    b.activatedSwitchName = swObj ? clean_(swObj.HOSTNAME) : "";
    b.activatedPortName = portObj ? clean_(portObj.PORT_NAME) : "";
    b.updatedAt = nowIso;
    changed = true;
  });
  if (changed) writeVlanBookingsRaw_(bookings, actor || "SYSTEM");
}

function apiSyncVlansFromAllSwitches(sessionToken) {
  requireAuth_(sessionToken, "interconnection:manage");
  // Di Node.js standalone (lib/gasRuntime.js) method ini langsung memanggil SnmpPoller.pollAllSwitches({ forceFull: true }).
  // Pada fallback non-Node.js, jalankan rekonsiliasi lokal & refresh overview.
  var switches = readObjects_(DB.SWITCH) || [];
  var reconciled = 0;
  switches.forEach(function(sw) {
    var swPorts = (readObjects_(DB.PORT) || []).filter(function(p) { return clean_(p.SWITCH_ID) === clean_(sw.SWITCH_ID); });
    var swVlans = (readObjects_(DB.VLAN) || []).filter(function(v) { return clean_(v.SWITCH_ID) === clean_(sw.SWITCH_ID); });
    var r = reconcileVlanBookingsFromSnmp_(sw, swVlans, swPorts, "MANUAL_VLAN_SYNC");
    reconciled += (r && r.activatedCount) || 0;
  });
  return {
    success: true,
    mode: "local_reconcile",
    polledSwitches: 0,
    activatedBookings: reconciled,
    message: "Sinkronisasi VLAN selesai (" + reconciled + " booking teraktivasi)."
  };
}

function apiGetExternalVlanOverview_(sessionToken, filters) {
  requireAuth_(sessionToken, "interconnection:view");
  var idx = buildVlanInventoryIndex_(filters || {});
  return {
    summary: idx.kpis,
    totalItems: idx.items.length,
    items: idx.items.slice(0, 500),
    bookings: idx.bookings
  };
}

function apiCheckExternalVlanAvailability_(sessionToken, opts) {
  requireAuth_(sessionToken, "interconnection:view");
  opts = opts || {};
  if (clean_(opts.checkVlan)) {
    var detail = apiGetVlanDetail(sessionToken, opts.checkVlan);
    return {
      checkVlan: detail.vlanId,
      available: !!detail.isGloballyFree,
      status: detail.status,
      statusLabel: detail.statusLabel,
      primaryLabel: detail.primaryLabel,
      clients: detail.clients,
      edgeBindings: detail.edgeBindings,
      bookings: detail.bookings
    };
  }
  return apiFindAvailableVlans(sessionToken, opts);
}
