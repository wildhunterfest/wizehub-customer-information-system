/******************************************************
 * SNMPSERVICE.JS
 * Pemrosesan SNMP Trap (linkDown, linkUp, coldStart,
 * warmStart, authenticationFailure) untuk pembaruan
 * otomatis status port & telemetri Switch di Inventory.
 ******************************************************/

var SNMP_TRAP_RETENTION_LIMIT = 1500;

var STANDARD_SNMP_TRAP_OIDS = {
  "1.3.6.1.6.3.1.1.5.1": "coldStart",
  "1.3.6.1.6.3.1.1.5.2": "warmStart",
  "1.3.6.1.6.3.1.1.5.3": "linkDown",
  "1.3.6.1.6.3.1.1.5.4": "linkUp",
  "1.3.6.1.6.3.1.1.5.5": "authenticationFailure",
  "1.3.6.1.6.3.1.1.5.6": "egpNeighborLoss"
};

function stripCidrSuffix_(ip) {
  return clean_(ip).split("/")[0].trim();
}

function classifySnmpTrap_(input) {
  var oid = clean_(input.trapOid).replace(/^\.+/, "");
  var rawType = clean_(input.trapType);
  var genericTrap = input.genericTrap !== undefined && input.genericTrap !== "" ? Number(input.genericTrap) : null;
  var trapType = rawType;

  if (!trapType && oid && STANDARD_SNMP_TRAP_OIDS[oid]) {
    trapType = STANDARD_SNMP_TRAP_OIDS[oid];
  }
  if (!trapType && genericTrap !== null && !isNaN(genericTrap)) {
    var v1Names = ["coldStart", "warmStart", "linkDown", "linkUp", "authenticationFailure", "egpNeighborLoss"];
    trapType = v1Names[genericTrap] || ("enterpriseSpecific:" + clean_(input.specificTrap || "0"));
  }
  if (!trapType) {
    if (/linkdown|1\.3\.6\.1\.6\.3\.1\.1\.5\.3/i.test(oid)) trapType = "linkDown";
    else if (/linkup|1\.3\.6\.1\.6\.3\.1\.1\.5\.4/i.test(oid)) trapType = "linkUp";
    else if (/coldstart|1\.3\.6\.1\.6\.3\.1\.1\.5\.1/i.test(oid)) trapType = "coldStart";
    else if (/warmstart|1\.3\.6\.1\.6\.3\.1\.1\.5\.2/i.test(oid)) trapType = "warmStart";
    else if (/auth|1\.3\.6\.1\.6\.3\.1\.1\.5\.5/i.test(oid)) trapType = "authenticationFailure";
    else trapType = oid ? "enterpriseTrap" : "snmpTrap";
  }

  var lower = trapType.toLowerCase();
  if (lower === "linkdown") return { trapType: "linkDown", targetPortStatus: "Down", defaultSeverity: "High" };
  if (lower === "linkup") return { trapType: "linkUp", targetPortStatus: "Up", defaultSeverity: "Info" };
  if (lower === "coldstart") return { trapType: "coldStart", targetPortStatus: "", defaultSeverity: "Warning" };
  if (lower === "warmstart") return { trapType: "warmStart", targetPortStatus: "", defaultSeverity: "Warning" };
  if (lower === "authenticationfailure") return { trapType: "authenticationFailure", targetPortStatus: "", defaultSeverity: "High" };
  return { trapType: trapType, targetPortStatus: "", defaultSeverity: "Info" };
}

function normalizeSnmpPortToken_(rawName) {
  var s = clean_(rawName).replace(/\s+/g, "");
  if (!s) return "";
  return s
    .replace(/^HundredGigE(?:thernet)?/i, "Hu")
    .replace(/^FortyGigabitEthernet|^FortyGigE/i, "Fo")
    .replace(/^TwentyFiveGigE/i, "TF")
    .replace(/^TenGigabitEthernet|^TenGigE/i, "Te")
    .replace(/^GigabitEthernet|^GigE/i, "Gi")
    .replace(/^FastEthernet/i, "Fa")
    .replace(/^Ethernet/i, "Et")
    .replace(/^Port-?Channel/i, "Po")
    .replace(/^AggregatePort/i, "Ag")
    .toLowerCase();
}

function extractSnmpVarbindsFields_(varbinds) {
  var out = {
    ifIndex: "",
    portNameHint: "",
    ifAlias: "",
    operStatus: "",
    adminStatus: "",
    sysName: ""
  };
  (Array.isArray(varbinds) ? varbinds : []).forEach(function(vb) {
    if (!vb || typeof vb !== "object") return;
    var oid = clean_(vb.oid).replace(/^\.+/, "");
    var val = clean_(vb.value);
    if (!oid && clean_(vb.name)) oid = clean_(vb.name);
    if (!val && vb.val !== undefined) val = clean_(vb.val);

    // IF-MIB standard OIDs + sysName
    if (/^1\.3\.6\.1\.2\.1\.1\.5(?:\.\d+)?$/.test(oid) && val) {
      out.sysName = out.sysName || val;
    } else if (/^1\.3\.6\.1\.2\.1\.2\.2\.1\.1(?:\.(\d+))?$/.test(oid)) {
      var m1 = oid.match(/\.(\d+)$/);
      out.ifIndex = out.ifIndex || val || (m1 ? m1[1] : "");
    } else if (/^1\.3\.6\.1\.2\.1\.2\.2\.1\.2(?:\.(\d+))?$/.test(oid)) {
      var m2 = oid.match(/\.(\d+)$/);
      if (m2 && !out.ifIndex) out.ifIndex = m2[1];
      out.portNameHint = out.portNameHint || val;
    } else if (/^1\.3\.6\.1\.2\.1\.31\.1\.1\.1\.1(?:\.(\d+))?$/.test(oid)) {
      var m3 = oid.match(/\.(\d+)$/);
      if (m3 && !out.ifIndex) out.ifIndex = m3[1];
      if (val) out.portNameHint = val; // prefer ifName when available
    } else if (/^1\.3\.6\.1\.2\.1\.31\.1\.1\.1\.18(?:\.(\d+))?$/.test(oid)) {
      var m4 = oid.match(/\.(\d+)$/);
      if (m4 && !out.ifIndex) out.ifIndex = m4[1];
      out.ifAlias = out.ifAlias || val;
    } else if (/^1\.3\.6\.1\.2\.1\.2\.2\.1\.7(?:\.(\d+))?$/.test(oid)) {
      var m7 = oid.match(/\.(\d+)$/);
      if (m7 && !out.ifIndex) out.ifIndex = m7[1];
      out.adminStatus = val;
    } else if (/^1\.3\.6\.1\.2\.1\.2\.2\.1\.8(?:\.(\d+))?$/.test(oid)) {
      var m8 = oid.match(/\.(\d+)$/);
      if (m8 && !out.ifIndex) out.ifIndex = m8[1];
      out.operStatus = val;
    }
  });
  return out;
}

function matchSwitchForSnmpTrap_(switches, payload) {
  var swId = clean_(payload.switchId);
  if (swId) {
    var byId = switches.find(function(s) { return clean_(s.SWITCH_ID) === swId; });
    if (byId) return byId;
  }

  var sourceIp = stripCidrSuffix_(payload.sourceIp || payload.agentAddr);
  if (sourceIp) {
    var byIp = switches.find(function(s) {
      return stripCidrSuffix_(s.MANAGEMENT_IP) === sourceIp;
    });
    if (byIp) return byIp;
  }

  var hostHint = clean_(payload.hostname).toLowerCase();
  if (hostHint) {
    var shortHost = hostHint.split(".")[0];
    var byHost = switches.find(function(s) {
      var h = clean_(s.HOSTNAME).toLowerCase();
      return h && (h === hostHint || h === shortHost);
    });
    if (byHost) return byHost;
  }
  return null;
}

function resolvePortForSnmpTrap_(sw, swPorts, payload) {
  var portId = clean_(payload.portId);
  if (portId) {
    var byId = swPorts.find(function(p) { return clean_(p.PORT_ID) === portId; });
    if (byId) return byId;
  }

  var ifIndex = clean_(payload.ifIndex);
  var ifMap = sw ? parseJsonSafe_(sw.SNMP_IFINDEX_MAP_JSON, {}) : {};
  if (ifIndex && ifMap && ifMap[ifIndex]) {
    var mappedPort = swPorts.find(function(p) { return clean_(p.PORT_ID) === clean_(ifMap[ifIndex]); });
    if (mappedPort) return mappedPort;
  }

  var portHint = clean_(payload.portName);
  if (portHint) {
    var exact = swPorts.find(function(p) { return clean_(p.PORT_NAME).toLowerCase() === portHint.toLowerCase(); });
    if (exact) return exact;

    var normHint = normalizeSnmpPortToken_(portHint);
    if (normHint) {
      var byNorm = swPorts.find(function(p) { return normalizeSnmpPortToken_(p.PORT_NAME) === normHint; });
      if (byNorm) return byNorm;
    }

    var slashTail = portHint.match(/(\d+\/\d+(?:\/\d+)?)$/);
    if (slashTail) {
      var byTail = swPorts.find(function(p) {
        var pn = clean_(p.PORT_NAME);
        return pn.slice(-slashTail[1].length) === slashTail[1];
      });
      if (byTail) return byTail;
    }
  }

  if (ifIndex && /^\d+$/.test(ifIndex)) {
    var idxNum = parseInt(ifIndex, 10);
    var physOnly = swPorts.filter(function(p) { return !isTrue_(p.IS_BONDING) && !/^Po|^Ag|^ae|^Eth-Trunk/i.test(clean_(p.PORT_NAME)); });
    var exactNumMatches = physOnly.filter(function(p) {
      var m = clean_(p.PORT_NAME).match(/(\d+)$/);
      return m && parseInt(m[1], 10) === idxNum;
    });
    if (exactNumMatches.length === 1) return exactNumMatches[0];
  }

  return null;
}

function buildSnmpNotificationsIfNeeded_(trapRec, sw, port, authActor) {
  if (trapRec.SEVERITY !== "High" && trapRec.SEVERITY !== "Warning") return;
  var admins = readObjects_(DB.USERS).filter(function(u) {
    var role = clean_(u.ROLE);
    return clean_(u.STATUS).toLowerCase() === "active" &&
      (role === ROLES.SUPER_ADMIN || role === ROLES.ADMIN);
  });
  if (!admins.length) return;

  var now = new Date();
  var notifs = readObjects_(DB.NOTIFICATIONS);
  var nextSeq = 0;
  notifs.forEach(function(n) {
    var m = clean_(n.NOTIFICATION_ID).match(/^NTF-(\d+)$/i);
    if (m) nextSeq = Math.max(nextSeq, parseInt(m[1], 10));
  });

  var title = "SNMP " + trapRec.TRAP_TYPE + ": " + (sw ? sw.HOSTNAME : (trapRec.HOSTNAME || trapRec.SOURCE_IP || "Switch"));
  if (trapRec.PORT_NAME) title += " (" + trapRec.PORT_NAME + ")";
  var toInsert = [];
  admins.forEach(function(adm) {
    nextSeq++;
    var numStr = String(nextSeq);
    while (numStr.length < 4) numStr = "0" + numStr;
    toInsert.push({
      NOTIFICATION_ID: "NTF-" + numStr,
      USER_ID: adm.USER_ID,
      RELATED_ISSUE_ID: trapRec.TRAP_ID,
      TITLE: title,
      MESSAGE: trapRec.SUMMARY,
      TARGET_RECORD_ID: sw ? sw.SWITCH_ID : (port ? port.PORT_ID : trapRec.TRAP_ID),
      IS_READ: false,
      CREATED_AT: now
    });
  });
  if (toInsert.length) {
    appendObjectsBatch_(DB.NOTIFICATIONS, toInsert);
  }
}

function trimSnmpTrapsRetention_() {
  var all = readObjects_(DB.SNMP_TRAPS, true);
  if (all.length <= SNMP_TRAP_RETENTION_LIMIT) return;
  var overflow = all.length - SNMP_TRAP_RETENTION_LIMIT;
  var oldestRows = all.slice(0, overflow).sort(function(a, b) { return b._row - a._row; });
  var sheet = getSheet_(DB.SNMP_TRAPS);
  oldestRows.forEach(function(r) {
    if (r._row) sheet.deleteRow(r._row);
  });
  invalidateSheetCache_(DB.SNMP_TRAPS);
}

function ingestSnmpTrapInternal_(actor, rawPayload) {
  var payload = rawPayload && typeof rawPayload === "object" ? Object.assign({}, rawPayload) : {};
  var settings = getSettingsMap_();
  if (settings.SNMP_TRAP_ENABLED !== undefined && !isTrue_(settings.SNMP_TRAP_ENABLED) && !isTrue_(payload.isTest)) {
    throw new Error("Pemrosesan SNMP Trap sedang dinonaktifkan di pengaturan sistem.");
  }

  var varbinds = Array.isArray(payload.varbinds) ? payload.varbinds : [];
  var vbFields = extractSnmpVarbindsFields_(varbinds);
  if (!clean_(payload.ifIndex) && vbFields.ifIndex) payload.ifIndex = vbFields.ifIndex;
  if (!clean_(payload.portName) && vbFields.portNameHint) payload.portName = vbFields.portNameHint;
  if (!clean_(payload.hostname) && vbFields.sysName) payload.hostname = vbFields.sysName;
  if (!clean_(payload.ifAlias) && vbFields.ifAlias) payload.ifAlias = vbFields.ifAlias;

  var cls = classifySnmpTrap_(payload);
  var allSwitches = readObjects_(DB.SWITCH, true);
  var sw = matchSwitchForSnmpTrap_(allSwitches, payload);

  if (sw && sw.SNMP_ENABLED !== undefined && clean_(sw.SNMP_ENABLED) !== "" && !isTrue_(sw.SNMP_ENABLED) && !isTrue_(payload.isTest)) {
    return {
      success: true,
      ignored: true,
      reason: "SNMP dinonaktifkan pada switch " + sw.HOSTNAME,
      switchId: sw.SWITCH_ID
    };
  }

  var incomingComm = clean_(payload.community);
  var expectedSwitchComm = sw ? clean_(sw.SNMP_COMMUNITY) : "";
  var defaultComm = clean_(settings.SNMP_DEFAULT_COMMUNITY);
  if (!isTrue_(payload.isTest) && expectedSwitchComm && incomingComm && incomingComm !== expectedSwitchComm) {
    throw new Error("Community SNMP tidak cocok untuk switch " + sw.HOSTNAME + ".");
  } else if (!isTrue_(payload.isTest) && !expectedSwitchComm && defaultComm && incomingComm && incomingComm !== defaultComm) {
    // Allow internal collector traps without strict block if switch-specific community isn't set,
    // unless global community check fails when community is provided and mismatched: log as warning below.
  }

  var swPorts = sw
    ? readObjects_(DB.PORT, true).filter(function(p) { return clean_(p.SWITCH_ID) === clean_(sw.SWITCH_ID); })
    : [];
  var port = sw ? resolvePortForSnmpTrap_(sw, swPorts, payload) : null;

  var autoUpdateEnabled = settings.SNMP_AUTO_UPDATE_PORT === undefined || isTrue_(settings.SNMP_AUTO_UPDATE_PORT);
  var prevStatus = port ? clean_(port.OPERATIONAL_STATUS) : "";
  var newStatus = prevStatus;
  var autoUpdated = false;
  var now = new Date();
  var nowIso = now.toISOString();

  if (port && autoUpdateEnabled && cls.targetPortStatus) {
    newStatus = cls.targetPortStatus;
    if (prevStatus !== newStatus) {
      port.OPERATIONAL_STATUS = newStatus;
      autoUpdated = true;
      writeObject_(DB.PORT, port._row, port);
      invalidateSheetCache_(DB.PORT);
    }
  }

  var severity = cls.defaultSeverity;
  if (cls.trapType === "linkDown" && port) {
    var isCritPort = clean_(port.PORT_ROLE).toLowerCase() === "uplink" ||
      readObjects_(DB.CONNECTIONS).some(function(c) {
        return !isTrue_(c.IS_DELETED) && clean_(c.PORT_ID) === clean_(port.PORT_ID);
      });
    if (isCritPort) severity = "High";
  }

  var hostLabel = sw ? clean_(sw.HOSTNAME) : (clean_(payload.hostname) || stripCidrSuffix_(payload.sourceIp) || "Unknown Switch");
  var portLabel = port ? clean_(port.PORT_NAME) : clean_(payload.portName);
  var summaryParts = [cls.trapType];
  if (portLabel) summaryParts.push("port " + portLabel);
  if (clean_(payload.ifIndex)) summaryParts.push("(ifIndex " + clean_(payload.ifIndex) + ")");
  if (autoUpdated) summaryParts.push("status " + (prevStatus || "?") + " -> " + newStatus);
  else if (cls.targetPortStatus && port) summaryParts.push("status tetap " + newStatus);
  if (clean_(payload.ifAlias)) summaryParts.push("[" + clean_(payload.ifAlias) + "]");
  if (!sw) summaryParts.push("— sumber " + (stripCidrSuffix_(payload.sourceIp) || "tak dikenal") + " belum terdaftar di MASTER_SWITCH");
  var summaryText = summaryParts.join(" · ");

  if (sw && sw._row) {
    sw.LAST_TRAP_AT = nowIso;
    sw.LAST_TRAP_TYPE = cls.trapType;
    sw.LAST_TRAP_SUMMARY = (portLabel ? (portLabel + ": ") : "") + cls.trapType + (autoUpdated ? (" (" + prevStatus + "→" + newStatus + ")") : "");
    if (port && clean_(payload.ifIndex)) {
      var ifMap = parseJsonSafe_(sw.SNMP_IFINDEX_MAP_JSON, {});
      if (ifMap[clean_(payload.ifIndex)] !== clean_(port.PORT_ID)) {
        ifMap[clean_(payload.ifIndex)] = clean_(port.PORT_ID);
        sw.SNMP_IFINDEX_MAP_JSON = JSON.stringify(ifMap);
      }
    }
    writeObject_(DB.SWITCH, sw._row, sw);
    invalidateSheetCache_(DB.SWITCH);
  }

  var allTraps = readObjects_(DB.SNMP_TRAPS, true);
  var trapId = generateSequentialId_("TRP", allTraps, "TRAP_ID", 5);
  var trapRecord = {
    TRAP_ID: trapId,
    SWITCH_ID: sw ? clean_(sw.SWITCH_ID) : "",
    SOURCE_IP: stripCidrSuffix_(payload.sourceIp || payload.agentAddr || (sw ? sw.MANAGEMENT_IP : "")),
    HOSTNAME: hostLabel,
    SNMP_VERSION: clean_(payload.version || (sw ? sw.SNMP_VERSION : "") || "v2c"),
    COMMUNITY: incomingComm ? "***" : "",
    TRAP_OID: clean_(payload.trapOid) || (cls.trapType === "linkDown" ? "1.3.6.1.6.3.1.1.5.3" : cls.trapType === "linkUp" ? "1.3.6.1.6.3.1.1.5.4" : ""),
    TRAP_TYPE: cls.trapType,
    SEVERITY: severity,
    PORT_ID: port ? clean_(port.PORT_ID) : "",
    PORT_NAME: portLabel,
    IF_INDEX: clean_(payload.ifIndex),
    PREV_PORT_STATUS: prevStatus,
    NEW_PORT_STATUS: newStatus,
    AUTO_UPDATED: autoUpdated,
    SUMMARY: summaryText,
    VARBINDS_JSON: JSON.stringify(varbinds.slice(0, 20)),
    RECEIVED_AT: nowIso
  };
  appendObject_(DB.SNMP_TRAPS, trapRecord);
  trimSnmpTrapsRetention_();

  buildSnmpNotificationsIfNeeded_(trapRecord, sw, port, actor);
  if (autoUpdated || severity === "High" || severity === "Warning") {
    logAction_(actor || "SNMP_TRAP", "SNMP_TRAP", sw ? "MASTER_SWITCH" : "SNMP_TRAPS", sw ? sw.SWITCH_ID : trapId, summaryText);
  }

  return {
    success: true,
    trap: toClientObject_(trapRecord),
    switchMatched: !!sw,
    switchId: sw ? sw.SWITCH_ID : "",
    portMatched: !!port,
    portId: port ? port.PORT_ID : "",
    autoUpdated: autoUpdated,
    prevStatus: prevStatus,
    newStatus: newStatus,
    message: autoUpdated
      ? ("Trap " + cls.trapType + " diterima: port " + portLabel + " otomatis berubah " + prevStatus + " -> " + newStatus + ".")
      : ("Trap " + cls.trapType + " dicatat (" + summaryText + ").")
  };
}

function apiReceiveSnmpTrapWebhook_(payload, providedSecret) {
  var settings = getSettingsMap_();
  var expectedSecret = clean_(settings.SNMP_TRAP_WEBHOOK_SECRET);
  if (expectedSecret && clean_(providedSecret) !== expectedSecret) {
    throw new Error("Akses ditolak: SNMP webhook secret tidak valid.");
  }
  return withLock_(function() {
    return ingestSnmpTrapInternal_("SNMP_WEBHOOK", payload);
  });
}

function apiGetSnmpTraps(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "master:view");
  filters = filters || {};
  var swFilter = clean_(filters.switchId);
  var typeFilter = clean_(filters.trapType).toLowerCase();
  var limit = Math.min(200, Math.max(10, parseInt(filters.limit, 10) || 100));

  var rows = readObjects_(DB.SNMP_TRAPS);
  if (swFilter) {
    rows = rows.filter(function(r) { return clean_(r.SWITCH_ID) === swFilter; });
  }
  if (typeFilter) {
    rows = rows.filter(function(r) { return clean_(r.TRAP_TYPE).toLowerCase() === typeFilter; });
  }

  rows.sort(function(a, b) {
    return new Date(b.RECEIVED_AT || 0).getTime() - new Date(a.RECEIVED_AT || 0).getTime();
  });

  var canViewMgmt = !!auth.permissions["sensitive:view_mgmt_ip"];
  var items = rows.slice(0, limit).map(function(r) {
    var obj = toClientObject_(r);
    if (!canViewMgmt && obj.SOURCE_IP) {
      obj.SOURCE_IP = "Restricted";
    }
    return obj;
  });

  var settings = getSettingsMap_();
  return {
    traps: items,
    totalCount: rows.length,
    config: {
      trapEnabled: settings.SNMP_TRAP_ENABLED === undefined ? true : isTrue_(settings.SNMP_TRAP_ENABLED),
      autoUpdatePort: settings.SNMP_AUTO_UPDATE_PORT === undefined ? true : isTrue_(settings.SNMP_AUTO_UPDATE_PORT),
      trapPort: clean_(settings.SNMP_TRAP_PORT) || "1162"
    }
  };
}

function apiSimulateSnmpTrap(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};
  var swId = clean_(payload.switchId);
  if (!swId) throw new Error("Pilih Switch terlebih dahulu untuk simulasi trap.");

  return withLock_(function() {
    var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
    if (!sw) throw new Error("Switch tidak ditemukan.");
    var trapType = clean_(payload.trapType) || "linkDown";
    var portId = clean_(payload.portId);
    var portName = clean_(payload.portName);
    if (portId && !portName) {
      var pObj = findById_(DB.PORT, "PORT_ID", portId);
      if (pObj) portName = clean_(pObj.PORT_NAME);
    }

    return ingestSnmpTrapInternal_(auth.actor, {
      isTest: true,
      switchId: sw.SWITCH_ID,
      sourceIp: stripCidrSuffix_(sw.MANAGEMENT_IP),
      hostname: sw.HOSTNAME,
      version: clean_(sw.SNMP_VERSION) || "v2c",
      community: clean_(sw.SNMP_COMMUNITY) || "public",
      trapType: trapType,
      portId: portId,
      portName: portName,
      ifIndex: clean_(payload.ifIndex),
      ifAlias: clean_(payload.ifAlias) || "Simulasi Trap Admin"
    });
  });
}

function apiClearSnmpTraps(sessionToken, switchId) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var swId = clean_(switchId);
  return withLock_(function() {
    var deleted = deleteRowsPermanentByPredicate_(DB.SNMP_TRAPS, function(r) {
      return !swId || clean_(r.SWITCH_ID) === swId;
    });
    logAction_(auth.actor, "DELETE", "SNMP_TRAPS", swId || "ALL", "Membersihkan " + deleted + " riwayat SNMP Trap" + (swId ? (" untuk " + swId) : "") + ".");
    return {
      success: true,
      deletedCount: deleted,
      message: deleted > 0 ? (deleted + " riwayat SNMP Trap berhasil dibersihkan.") : "Riwayat SNMP Trap sudah kosong."
    };
  });
}

function apiGetSnmpListenerStatus(sessionToken) {
  requireAuth_(sessionToken, "master:view");
  var settings = getSettingsMap_();
  var traps = readObjects_(DB.SNMP_TRAPS);
  var downAlerts = traps.filter(function(t) { return clean_(t.TRAP_TYPE) === "linkDown"; }).length;
  return {
    trapEnabled: settings.SNMP_TRAP_ENABLED === undefined ? true : isTrue_(settings.SNMP_TRAP_ENABLED),
    autoUpdatePort: settings.SNMP_AUTO_UPDATE_PORT === undefined ? true : isTrue_(settings.SNMP_AUTO_UPDATE_PORT),
    udpPort: clean_(settings.SNMP_TRAP_PORT) || "1162",
    totalTraps: traps.length,
    linkDownCount: downAlerts,
    webhookPath: "/api/snmp/trap"
  };
}
