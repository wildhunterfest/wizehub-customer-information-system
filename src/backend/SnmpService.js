/******************************************************
 * SNMPSERVICE.JS
 * Pemrosesan SNMP Trap (linkDown, linkUp, coldStart,
 * warmStart, authenticationFailure) untuk pembaruan
 * otomatis status port & telemetri Switch di Inventory.
 ******************************************************/

var SNMP_TRAP_RETENTION_LIMIT = 1500;
var SNMP_MAINTENANCE_SETTING_KEY = "SNMP_MAINTENANCE_JSON";

function readSwitchMaintenanceMap_(settingsMap) {
  var map = settingsMap || getSettingsMap_();
  var parsed = parseJsonSafe_(map[SNMP_MAINTENANCE_SETTING_KEY] || "{}", {});
  if (!parsed || typeof parsed !== "object") return {};
  var nowMs = Date.now();
  var active = {};
  Object.keys(parsed).forEach(function(swId) {
    var entry = parsed[swId];
    if (!entry || !entry.untilIso) return;
    var untilMs = Date.parse(entry.untilIso);
    if (!isNaN(untilMs) && untilMs > nowMs) {
      active[clean_(swId)] = {
        untilIso: entry.untilIso,
        reason: clean_(entry.reason),
        setBy: clean_(entry.setBy),
        setAt: clean_(entry.setAt)
      };
    }
  });
  return active;
}

function isSwitchInMaintenance_(switchId, settingsMap) {
  var sid = clean_(switchId);
  if (!sid) return null;
  var mMap = readSwitchMaintenanceMap_(settingsMap);
  return mMap[sid] || null;
}

function apiToggleSwitchMaintenance(sessionToken, switchId, durationMinutes, reason) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var sid = clean_(switchId);
  if (!sid) throw new Error("Switch ID wajib diisi.");
  var sw = findById_(DB.SWITCH, "SWITCH_ID", sid);
  if (!sw) throw new Error("Switch tidak ditemukan.");
  var mins = parseInt(durationMinutes, 10);
  if (isNaN(mins) || mins < 0) mins = 60;
  if (mins > 1440) mins = 1440; // Maksimal 24 jam per sekali mute

  return withLock_(function() {
    var mMap = readSwitchMaintenanceMap_();
    if (mins === 0) {
      delete mMap[sid];
      upsertSetting_(SNMP_MAINTENANCE_SETTING_KEY, JSON.stringify(mMap), auth.actor);
      logAction_(auth.actor, "UPDATE", "MASTER_SWITCH", sid, "Menonaktifkan Maintenance Mode / Mute Alert untuk " + sw.HOSTNAME + ".");
      return { success: true, active: false, switchId: sid, maintenance: null, message: "Maintenance Mode untuk " + sw.HOSTNAME + " dinonaktifkan." };
    }
    var nowMs = Date.now();
    var untilIso = new Date(nowMs + mins * 60 * 1000).toISOString();
    var entry = {
      untilIso: untilIso,
      reason: clean_(reason) || "Maintenance terjadwal",
      setBy: auth.actor,
      setAt: new Date(nowMs).toISOString()
    };
    mMap[sid] = entry;
    upsertSetting_(SNMP_MAINTENANCE_SETTING_KEY, JSON.stringify(mMap), auth.actor);
    logAction_(auth.actor, "UPDATE", "MASTER_SWITCH", sid, "Mengaktifkan Maintenance Mode / Mute Alert " + mins + " menit untuk " + sw.HOSTNAME + " (" + entry.reason + ").");
    return {
      success: true,
      active: true,
      switchId: sid,
      maintenance: entry,
      message: "Alert SNMP untuk " + sw.HOSTNAME + " di-mute selama " + mins + " menit."
    };
  });
}

function apiBulkToggleDcMaintenance(sessionToken, targetKey, durationMinutes, reason) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var key = clean_(targetKey);
  if (!key) throw new Error("Data Center atau Koridor target wajib dipilih.");
  var mins = parseInt(durationMinutes, 10);
  if (isNaN(mins) || mins < 0) mins = 60;
  if (mins > 1440) mins = 1440;

  var maps = buildMasterMaps_();
  var allSwitches = readObjects_(DB.SWITCH) || [];
  var isCorridor = /^CORRIDOR:/i.test(key);
  var corridorCode = isCorridor ? key.replace(/^CORRIDOR:/i, "").toUpperCase() : "";
  var dcObj = !isCorridor ? maps.dcMap[key] : null;
  if (!isCorridor && !dcObj) throw new Error("Data Center tidak ditemukan.");

  var targetSwitches = allSwitches.filter(function(sw) {
    var rk = maps.rackMap[clean_(sw.RACK_ID)];
    var dc = rk ? maps.dcMap[clean_(rk.DC_ID)] : null;
    if (!isCorridor) return dc && clean_(dc.DC_ID) === key;
    var geo = typeof classifyTopologyGeoCorridor_ === "function" ? classifyTopologyGeoCorridor_(dc, sw) : { zoneKey: "OTHER" };
    return geo.zoneKey === corridorCode;
  });
  if (!targetSwitches.length) throw new Error("Tidak ada switch pada Data Center / Koridor tersebut.");

  var targetLabel = isCorridor ? ("Koridor " + corridorCode) : (clean_(dcObj.DC_CODE) || clean_(dcObj.DC_NAME));
  return withLock_(function() {
    var mMap = readSwitchMaintenanceMap_();
    var nowMs = Date.now();
    var untilIso = mins > 0 ? new Date(nowMs + mins * 60 * 1000).toISOString() : "";
    var cleanReason = clean_(reason) || ("Maintenance massal " + targetLabel);

    targetSwitches.forEach(function(sw) {
      var sid = clean_(sw.SWITCH_ID);
      if (mins === 0) {
        delete mMap[sid];
      } else {
        mMap[sid] = {
          untilIso: untilIso,
          reason: cleanReason,
          setBy: auth.actor,
          setAt: new Date(nowMs).toISOString()
        };
      }
    });
    upsertSetting_(SNMP_MAINTENANCE_SETTING_KEY, JSON.stringify(mMap), auth.actor);
    logAction_(auth.actor, "UPDATE", "MASTER_DC", key,
      mins === 0
        ? ("Menonaktifkan Maintenance Mode massal untuk " + targetSwitches.length + " switch di " + targetLabel + ".")
        : ("Mengaktifkan Maintenance Mode massal " + mins + " menit untuk " + targetSwitches.length + " switch di " + targetLabel + " (" + cleanReason + ")."));
    return {
      success: true,
      active: mins > 0,
      targetKey: key,
      targetLabel: targetLabel,
      affectedSwitches: targetSwitches.length,
      untilIso: untilIso,
      message: mins === 0
        ? ("Mute alert untuk " + targetSwitches.length + " switch di " + targetLabel + " dinonaktifkan.")
        : ("Mute alert " + mins + " menit aktif untuk " + targetSwitches.length + " switch di " + targetLabel + ".")
    };
  });
}

var SNMP_ALERT_ROUTES_SETTING_KEY = "SNMP_ALERT_ROUTES_JSON";

function readAlertRoutesRaw_(settingsMap) {
  var map = settingsMap || getSettingsMap_();
  var arr = parseJsonSafe_(map[SNMP_ALERT_ROUTES_SETTING_KEY] || "[]", []);
  return Array.isArray(arr) ? arr : [];
}

function sanitizeAlertRouteForClient_(r) {
  var hook = clean_(r && r.webhookUrl);
  var hookHint = "";
  if (hook) {
    var m = hook.match(/^(https?:\/\/[^\/]+)/i);
    hookHint = m ? (m[1] + "/•••") : "Configured";
  }
  return {
    id: clean_(r && r.id),
    name: clean_(r && r.name),
    scopeType: clean_(r && r.scopeType) || "corridor",
    scopeValue: clean_(r && r.scopeValue),
    severities: Array.isArray(r && r.severities) ? r.severities : ["High", "Warning"],
    hasTelegramToken: clean_(r && r.telegramToken) !== "",
    telegramChatId: clean_(r && r.telegramChatId),
    hasWebhook: hook !== "",
    webhookHint: hookHint,
    enabled: r && r.enabled !== undefined ? !!r.enabled : true,
    updatedBy: clean_(r && r.updatedBy),
    updatedAt: clean_(r && r.updatedAt)
  };
}

function resolveMatchingAlertRoutes_(sw, severity, settingsMap) {
  var routes = readAlertRoutesRaw_(settingsMap).filter(function(r) { return r && r.enabled !== false; });
  if (!routes.length) return [];
  var sevStr = clean_(severity) || "High";
  var maps = sw ? buildMasterMaps_() : null;
  var rk = (sw && maps) ? maps.rackMap[clean_(sw.RACK_ID)] : null;
  var dc = (rk && maps) ? maps.dcMap[clean_(rk.DC_ID)] : null;
  var dcId = dc ? clean_(dc.DC_ID) : "";
  var geo = (typeof classifyTopologyGeoCorridor_ === "function" && (dc || sw))
    ? classifyTopologyGeoCorridor_(dc, sw)
    : { zoneKey: "OTHER", zoneLabel: "" };

  return routes.filter(function(r) {
    var sevs = Array.isArray(r.severities) && r.severities.length ? r.severities : ["High", "Warning"];
    if (sevs.indexOf(sevStr) === -1 && !(sevStr === "Critical" && sevs.indexOf("High") !== -1)) return false;
    var st = clean_(r.scopeType).toLowerCase();
    var sv = clean_(r.scopeValue);
    if (st === "all" || !sv) return true;
    if (st === "dc") return dcId && sv === dcId;
    if (st === "corridor") return geo.zoneKey && sv.toUpperCase() === geo.zoneKey.toUpperCase();
    return false;
  });
}

function apiGetAlertRoutes(sessionToken) {
  requireAuth_(sessionToken, "settings:manage");
  var list = readAlertRoutesRaw_().map(sanitizeAlertRouteForClient_);
  return { success: true, items: list };
}

function apiSaveAlertRoute(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  payload = payload && typeof payload === "object" ? payload : {};
  var name = clean_(payload.name);
  if (!name) throw new Error("Nama rute alert wajib diisi.");
  var scopeType = clean_(payload.scopeType).toLowerCase();
  if (["corridor", "dc", "all"].indexOf(scopeType) === -1) scopeType = "corridor";
  var scopeValue = scopeType === "all" ? "ALL" : clean_(payload.scopeValue);
  if (scopeType !== "all" && !scopeValue) throw new Error("Wilayah atau Data Center target wajib dipilih.");

  return withLock_(function() {
    var list = readAlertRoutesRaw_();
    var id = clean_(payload.id) || ("ALR-" + Date.now().toString(36).toUpperCase());
    var existingIdx = list.findIndex(function(x) { return x && clean_(x.id) === id; });
    var prev = existingIdx >= 0 ? list[existingIdx] : {};
    var tgToken = clean_(payload.telegramToken) || clean_(prev.telegramToken);
    var tgChat = clean_(payload.telegramChatId);
    var hookUrl = clean_(payload.webhookUrl) || (isTrue_(payload.clearWebhook) ? "" : clean_(prev.webhookUrl));
    if (!hookUrl && !(tgToken && tgChat)) {
      throw new Error("Isi minimal Telegram Bot Token + Chat ID atau Webhook URL untuk rute alert ini.");
    }
    var sevs = Array.isArray(payload.severities) && payload.severities.length ? payload.severities.map(clean_).filter(Boolean) : ["High", "Warning"];
    var rec = {
      id: id,
      name: name,
      scopeType: scopeType,
      scopeValue: scopeValue,
      severities: sevs,
      telegramToken: tgToken,
      telegramChatId: tgChat,
      webhookUrl: hookUrl,
      enabled: payload.enabled !== undefined ? !!payload.enabled : true,
      updatedBy: auth.actor,
      updatedAt: new Date().toISOString()
    };
    if (existingIdx >= 0) list[existingIdx] = rec;
    else list.push(rec);
    upsertSetting_(SNMP_ALERT_ROUTES_SETTING_KEY, JSON.stringify(list), auth.actor);
    logAction_(auth.actor, existingIdx >= 0 ? "UPDATE" : "CREATE", "PENGATURAN", id, "Menyimpan rute alert NOC " + name + " (" + scopeType + ":" + scopeValue + ").");
    return { success: true, item: sanitizeAlertRouteForClient_(rec), message: "Rute alert NOC berhasil disimpan." };
  });
}

function apiDeleteAlertRoute(sessionToken, routeId) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  var id = clean_(routeId);
  if (!id) throw new Error("ID rute alert wajib diisi.");
  return withLock_(function() {
    var list = readAlertRoutesRaw_();
    var next = list.filter(function(x) { return x && clean_(x.id) !== id; });
    if (next.length === list.length) throw new Error("Rute alert tidak ditemukan.");
    upsertSetting_(SNMP_ALERT_ROUTES_SETTING_KEY, JSON.stringify(next), auth.actor);
    logAction_(auth.actor, "DELETE", "PENGATURAN", id, "Menghapus rute alert NOC " + id + ".");
    return { success: true, deletedId: id, message: "Rute alert NOC berhasil dihapus." };
  });
}

function checkAndRecordSnmpFlapCooldown_(switchId, portId, trapType, cooldownSeconds) {
  var cd = parseInt(cooldownSeconds, 10);
  if (isNaN(cd) || cd <= 0) return { suppressed: false, count: 1 };
  var swKey = clean_(switchId);
  var pKey = clean_(portId);
  var tKey = clean_(trapType);
  if (!swKey || !pKey || !tKey) return { suppressed: false, count: 1 };
  // Hanya terapkan anti-flapping pada event per-port (bukan recovery switch / reboot)
  if (["linkDown", "linkUp", "opticWarn", "portErrors"].indexOf(tKey) === -1) {
    return { suppressed: false, count: 1 };
  }
  try {
    var cache = CacheService.getScriptCache();
    var cKey = "SNMP_FLAP_" + swKey + "_" + pKey + "_" + tKey;
    var raw = cache.get(cKey);
    var nowMs = Date.now();
    if (raw) {
      var prev = parseJsonSafe_(raw, null);
      if (prev && prev.lastSentMs && (nowMs - Number(prev.lastSentMs)) < (cd * 1000)) {
        prev.count = Number(prev.count || 1) + 1;
        cache.put(cKey, JSON.stringify(prev), Math.min(21600, Math.max(60, cd)));
        return { suppressed: true, count: prev.count };
      }
    }
    cache.put(cKey, JSON.stringify({ lastSentMs: nowMs, count: 1 }), Math.min(21600, Math.max(60, cd)));
    return { suppressed: false, count: 1 };
  } catch (_e) {
    return { suppressed: false, count: 1 };
  }
}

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
    .replace(/^FourHundredGig(?:abit)?E(?:thernet)?|^400GE/i, "400ge")
    .replace(/^TwoHundredGig(?:abit)?E(?:thernet)?|^200GE/i, "200ge")
    .replace(/^HundredGig(?:abit)?E(?:thernet)?|^100GE|^cgei-/i, "hu")
    .replace(/^FortyGig(?:abit)?E(?:thernet)?|^40GE|^xlgei-/i, "fo")
    .replace(/^Twenty-?FiveGig(?:abit)?E(?:thernet)?|^TFGig(?:abit)?E(?:thernet)?|^25GE|^xxvgei-/i, "tf")
    .replace(/^Ten-?Gig(?:abit)?E(?:thernet)?|^XGigabitEthernet|^TGigaEthernet|^XGE|^XG(?=\d)|^10GE|^xgei-/i, "te")
    .replace(/^Multi-?Gig(?:abit)?E(?:thernet)?|^MultiGE/i, "mge")
    .replace(/^GigabitEthernet|^GigaEthernet|^GigE|^GE(?=\d)|^gei-/i, "gi")
    .replace(/^FastEthernet/i, "fa")
    .replace(/^Ethernet/i, "et")
    .replace(/^Port-?Channel/i, "po")
    .replace(/^AggregatePort/i, "ag")
    .replace(/^Bridge-?Aggregation/i, "bagg")
    .replace(/^Port-?aggregator/i, "pa")
    .replace(/^smartgroup/i, "smartgroup")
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
  var trapVer = clean_(payload.version).toLowerCase();
  var trapUser = clean_(payload.username);
  var trapComm = clean_(payload.community);

  if (sourceIp) {
    var ipMatches = switches.filter(function(s) {
      return stripCidrSuffix_(s.MANAGEMENT_IP) === sourceIp;
    });
    if (ipMatches.length === 1) return ipMatches[0];
    if (ipMatches.length > 1) {
      if (trapVer === "v3") {
        var v3Match = ipMatches.find(function(s) {
          if (clean_(s.SNMP_VERSION).toLowerCase() !== "v3") return false;
          var cfg = parseSwitchSnmpV3Config_(s);
          return cfg && (!trapUser || cfg.username === trapUser);
        });
        if (v3Match) return v3Match;
      } else if (trapComm) {
        var commMatch = ipMatches.find(function(s) {
          return clean_(s.SNMP_VERSION).toLowerCase() !== "v3" && clean_(s.SNMP_COMMUNITY) === trapComm;
        });
        if (commMatch) return commMatch;
      }
      return ipMatches[0];
    }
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

function canonicalSingleSlotKey_(normToken) {
  var m = clean_(normToken).toLowerCase().match(/^([a-z]+)(?:(?:0|1)\/(?:0\/)?)?(\d+)$/);
  return m ? (m[1] + "#" + String(parseInt(m[2], 10))) : "";
}

function isSnmpEmptyPlaceholderNote_(text) {
  var s = clean_(text);
  if (!s) return true;
  return /^(?:not\s*present|notpresent|notconnect|not\s*connected|sfp\s*absent|disabled|down|unused|free|spare|empty|-+)$/i.test(s);
}

function isSnmpNotPresentOper_(raw) {
  var s = clean_(raw).toLowerCase().replace(/[\s_-]+/g, "");
  return s === "6" || s === "notpresent" || s === "7" || s === "lowerlayerdown" || s === "5" || s === "dormant";
}

function resolvePortForSnmpTrap_(sw, swPorts, payload) {
  var portId = clean_(payload.portId);
  if (portId) {
    var byId = swPorts.find(function(p) { return clean_(p.PORT_ID) === portId; });
    if (byId) return byId;
  }

  var ifIndex = clean_(payload.ifIndex);
  var portHint = clean_(payload.portName);
  var normHint = portHint ? normalizeSnmpPortToken_(portHint) : "";
  var ifMap = sw ? parseJsonSafe_(sw.SNMP_IFINDEX_MAP_JSON, {}) : {};
  if (ifIndex && ifMap && ifMap[ifIndex]) {
    var mappedPort = swPorts.find(function(p) { return clean_(p.PORT_ID) === clean_(ifMap[ifIndex]); });
    if (mappedPort && (!normHint || normalizeSnmpPortToken_(mappedPort.PORT_NAME) === normHint)) {
      return mappedPort;
    }
  }

  if (portHint) {
    var exact = swPorts.find(function(p) { return clean_(p.PORT_NAME).toLowerCase() === portHint.toLowerCase(); });
    if (exact) return exact;

    if (normHint) {
      var byNorm = swPorts.find(function(p) { return normalizeSnmpPortToken_(p.PORT_NAME) === normHint; });
      if (byNorm) return byNorm;

      // Single-slot alias equivalence across vendors (e.g., Arista Ethernet27 <-> Ethernet1/27, Gi0/1 <-> Gi1/0/1)
      var hintSlotKey = canonicalSingleSlotKey_(normHint);
      if (hintSlotKey) {
        var singleSlotMatches = swPorts.filter(function(p) {
          return !isBondingPortRow_(p) && canonicalSingleSlotKey_(normalizeSnmpPortToken_(p.PORT_NAME)) === hintSlotKey;
        });
        if (singleSlotMatches.length === 1) return singleSlotMatches[0];
      }
    }

    var slashTail = portHint.match(/(?:^|[^0-9])(\d+\/\d+(?:\/\d+)?)$/);
    if (slashTail) {
      var hintFamilyMatch = normHint.match(/^([a-z]+)/);
      var hintFamily = hintFamilyMatch ? hintFamilyMatch[1] : "";
      var tailStr = slashTail[1];
      var byTail = swPorts.find(function(p) {
        var pn = clean_(p.PORT_NAME);
        if (pn.length < tailStr.length || pn.slice(-tailStr.length) !== tailStr) return false;
        if (pn.length > tailStr.length && /\d/.test(pn.charAt(pn.length - tailStr.length - 1))) return false;
        var pnNorm = normalizeSnmpPortToken_(pn);
        var pnFamMatch = pnNorm.match(/^([a-z]+)/);
        var pnFam = pnFamMatch ? pnFamMatch[1] : "";
        if (hintFamily && pnFam && hintFamily !== pnFam) {
          // Do not cross-match distinct port speed families (e.g., 40GE1/0/1 vs 10GE1/0/1)
          return false;
        }
        return true;
      });
      if (byTail) return byTail;
    }
  }

  if (!portHint && ifIndex && /^\d+$/.test(ifIndex)) {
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

function buildPortImpactContext_(port, connsByPort, custMap) {
  var pid = port ? clean_(port.PORT_ID) : "";
  var conns = (pid && connsByPort && connsByPort[pid]) ? connsByPort[pid] : [];
  if (!conns.length && pid && !connsByPort) {
    conns = readObjects_(DB.CONNECTIONS).filter(function(c) {
      return !isTrue_(c.IS_DELETED) &&
        ["active", "pending"].indexOf(clean_(c.CONNECTION_STATUS).toLowerCase()) !== -1 &&
        clean_(c.PORT_ID) === pid;
    });
  }
  if (conns.length > 0) {
    var cMap = custMap;
    if (!cMap) {
      cMap = {};
      readObjects_(DB.CUSTOMERS).forEach(function(cu) {
        if (!isTrue_(cu.IS_DELETED)) cMap[clean_(cu.CUSTOMER_ID)] = cu;
      });
    }
    var names = [];
    var primaryCustId = "";
    conns.forEach(function(c) {
      var cid = clean_(c.CUSTOMER_ID);
      if (!primaryCustId && cid) primaryCustId = cid;
      var cu = cMap[cid];
      var nm = cu ? (clean_(cu.CUSTOMER_NAME) || clean_(cu.COMPANY_NAME) || cid) : cid;
      var vlanTag = clean_(c.VLAN_ID || c.ALLOWED_VLANS);
      var lbl = nm + (vlanTag ? " (VLAN " + vlanTag + ")" : "");
      if (lbl && names.indexOf(lbl) === -1) names.push(lbl);
    });
    return {
      isCritical: true,
      customerId: primaryCustId,
      customerCount: conns.length,
      label: "Pelanggan terdampak: " + names.slice(0, 3).join(", ") + (names.length > 3 ? " (+" + (names.length - 3) + ")" : "")
    };
  }
  if (port && clean_(port.PORT_ROLE) === "Uplink") {
    var target = clean_(port.UPLINK_TARGET);
    return {
      isCritical: true,
      customerId: "",
      customerCount: 0,
      label: target ? ("↑ Uplink → " + target) : "↑ Port Uplink"
    };
  }
  return { isCritical: false, customerId: "", customerCount: 0, label: "" };
}

function dispatchOutboundSnmpAlertIfConfigured_(title, message, severity, opts) {
  opts = opts || {};
  var settings = getSettingsMap_();
  var minSev = clean_(settings.SNMP_ALERT_MIN_SEVERITY || "High").toLowerCase();
  var sevLow = clean_(severity || "High").toLowerCase();
  var allowed = opts.force === true ||
    sevLow === "high" ||
    (minSev === "warning" && sevLow === "warning") ||
    (minSev === "info" && (sevLow === "warning" || sevLow === "info"));
  if (!allowed) {
    return { attempted: false, sentChannels: [], errors: [], skippedReason: "Severity di bawah ambang " + (settings.SNMP_ALERT_MIN_SEVERITY || "High") };
  }

  var tgToken = clean_(settings.SNMP_ALERT_TELEGRAM_TOKEN);
  var tgChat = clean_(settings.SNMP_ALERT_TELEGRAM_CHAT_ID);
  var hookUrl = clean_(settings.SNMP_ALERT_WEBHOOK_URL);
  var matchedRoutes = (!opts.skipRoutes && opts.sw) ? resolveMatchingAlertRoutes_(opts.sw, severity, settings) : [];
  if (!hookUrl && !(tgToken && tgChat) && !matchedRoutes.length) {
    return { attempted: false, sentChannels: [], errors: [], skippedReason: "Telegram Token/Chat ID, Webhook URL, dan Rute Alert Wilayah belum dikonfigurasi." };
  }

  var sentChannels = [];
  var errors = [];
  var textBody = title + "\n" + message;
  var postJson = function(channelName, url, payloadObj) {
    var bodyStr = JSON.stringify(payloadObj);
    try {
      if (typeof UrlFetchApp !== "undefined" && UrlFetchApp && typeof UrlFetchApp.fetch === "function") {
        var resp = UrlFetchApp.fetch(url, {
          method: "post",
          contentType: "application/json",
          payload: bodyStr,
          muteHttpExceptions: true
        });
        var code = resp && typeof resp.getResponseCode === "function" ? resp.getResponseCode() : 200;
        if (code >= 200 && code < 300) sentChannels.push(channelName + " (HTTP " + code + ")");
        else errors.push(channelName + " HTTP " + code);
      } else if (typeof fetch === "function") {
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: bodyStr
        }).catch(function() {});
        sentChannels.push(channelName + " (async)");
      } else {
        errors.push(channelName + ": HTTP client tidak tersedia di runtime.");
      }
    } catch (postErr) {
      errors.push(channelName + ": " + String(postErr && postErr.message ? postErr.message : postErr));
    }
  };

  if (tgToken && tgChat) {
    postJson("Telegram", "https://api.telegram.org/bot" + tgToken + "/sendMessage", {
      chat_id: tgChat,
      text: textBody
    });
  }
  if (hookUrl) {
    postJson("Webhook", hookUrl, {
      event: opts.eventType || "wizehub_snmp_alert",
      severity: severity || "High",
      title: title,
      message: message,
      text: textBody,
      timestamp: new Date().toISOString()
    });
  }
  matchedRoutes.forEach(function(rt) {
    var rTag = clean_(rt.name) || clean_(rt.scopeValue);
    var rText = "[" + rTag + "] " + textBody;
    if (clean_(rt.telegramToken) && clean_(rt.telegramChatId)) {
      postJson("Route Telegram (" + rTag + ")", "https://api.telegram.org/bot" + clean_(rt.telegramToken) + "/sendMessage", {
        chat_id: clean_(rt.telegramChatId),
        text: rText
      });
    }
    if (clean_(rt.webhookUrl)) {
      postJson("Route Webhook (" + rTag + ")", clean_(rt.webhookUrl), {
        event: opts.eventType || "wizehub_snmp_alert",
        route: rTag,
        scope: rt.scopeType + ":" + rt.scopeValue,
        severity: severity || "High",
        title: title,
        message: message,
        text: rText,
        timestamp: new Date().toISOString()
      });
    }
  });
  return { attempted: true, sentChannels: sentChannels, errors: errors, matchedRoutes: matchedRoutes.map(function(r) { return r.id; }) };
}

function apiTestOutboundAlert(sessionToken) {
  var auth = requireAuth_(sessionToken, "settings:manage");
  var settings = getSettingsMap_();
  var tgToken = clean_(settings.SNMP_ALERT_TELEGRAM_TOKEN);
  var tgChat = clean_(settings.SNMP_ALERT_TELEGRAM_CHAT_ID);
  var hookUrl = clean_(settings.SNMP_ALERT_WEBHOOK_URL);
  if (!hookUrl && !(tgToken && tgChat)) {
    throw new Error("Konfigurasi alert eksternal kosong. Isi Telegram Bot Token + Chat ID atau Webhook URL terlebih dahulu lalu klik Simpan Pengaturan.");
  }
  var title = "[WizeHub CIS] Uji Coba Alert NOC";
  var msg = "Koneksi notifikasi eksternal berhasil diuji oleh " + auth.actor + " pada " + new Date().toISOString() + ".";
  var res = dispatchOutboundSnmpAlertIfConfigured_(title, msg, "High", { force: true, eventType: "wizehub_alert_test" });
  logAction_(auth.actor, "TEST_ALERT", "NOTIFICATION", "OUTBOUND", "Uji kirim alert eksternal: " + (res.sentChannels.join(", ") || res.errors.join("; ")));
  if (!res.sentChannels.length && res.errors.length) {
    throw new Error("Gagal mengirim uji alert: " + res.errors.join(" | "));
  }
  return {
    success: true,
    sentChannels: res.sentChannels,
    errors: res.errors,
    message: "Uji alert dikirim melalui: " + res.sentChannels.join(", ") + (res.errors.length ? (" (catatan: " + res.errors.join("; ") + ")") : ".")
  };
}

function buildSnmpNotificationsIfNeeded_(trapRec, sw, port, authActor, overrideTitle, overrideMessage, targetRecordOverride) {
  var isRecoveryInfo = clean_(trapRec.TRAP_TYPE) === "linkUp" || clean_(trapRec.TRAP_TYPE) === "snmpUp";
  if (trapRec.SEVERITY !== "High" && trapRec.SEVERITY !== "Warning" && !isRecoveryInfo) return;
  var admins = readObjects_(DB.USERS).filter(function(u) {
    var role = clean_(u.ROLE);
    return clean_(u.STATUS).toLowerCase() === "active" &&
      (role === ROLES.SUPER_ADMIN || role === ROLES.ADMIN);
  });
  if (!admins.length) return;

  var impact = port ? buildPortImpactContext_(port) : { isCritical: false, customerId: "", label: "" };
  if (isRecoveryInfo && clean_(trapRec.TRAP_TYPE) === "linkUp" && !impact.isCritical && !overrideTitle) return;

  var now = new Date();
  var notifs = readObjects_(DB.NOTIFICATIONS);
  var nextSeq = 0;
  notifs.forEach(function(n) {
    var m = clean_(n.NOTIFICATION_ID).match(/^NTF-(\d+)$/i);
    if (m) nextSeq = Math.max(nextSeq, parseInt(m[1], 10));
  });

  var hostLbl = sw ? clean_(sw.HOSTNAME) : (clean_(trapRec.HOSTNAME) || clean_(trapRec.SOURCE_IP) || "Switch");
  var portSuffix = clean_(trapRec.PORT_NAME) ? (" (" + clean_(trapRec.PORT_NAME) + ")") : "";
  var title = clean_(overrideTitle);
  if (!title) {
    var tt = clean_(trapRec.TRAP_TYPE);
    if (tt === "linkDown") title = "🔴 Port Mati: " + hostLbl + portSuffix;
    else if (tt === "linkUp") title = "🟢 Port Pulih: " + hostLbl + portSuffix;
    else if (tt === "snmpDown") title = "🔴 SNMP Putus: " + hostLbl;
    else if (tt === "snmpUp") title = "🟢 SNMP Pulih: " + hostLbl;
    else if (tt === "switchReboot") title = "⚠ Switch Reboot: " + hostLbl;
    else if (tt === "opticWarn") title = "🟠 Optik Lemah: " + hostLbl + portSuffix;
    else if (tt === "portErrors") title = "🟠 Error/CRC Port: " + hostLbl + portSuffix;
    else title = "SNMP " + tt + ": " + hostLbl + portSuffix;
  }

  var msg = clean_(overrideMessage) || clean_(trapRec.SUMMARY);
  if (impact.label && msg.indexOf(impact.label) === -1) {
    msg = msg ? (msg + " · " + impact.label) : impact.label;
  }
  var targetRecId = clean_(targetRecordOverride) || impact.customerId || (sw ? clean_(sw.SWITCH_ID) : (port ? clean_(port.PORT_ID) : clean_(trapRec.TRAP_ID)));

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
      MESSAGE: msg,
      TARGET_RECORD_ID: targetRecId,
      IS_READ: false,
      CREATED_AT: now
    });
  });
  if (toInsert.length) {
    appendObjectsBatch_(DB.NOTIFICATIONS, toInsert);
    if (typeof trimNotificationsRetention_ === "function" && (notifs.length + toInsert.length) > 1550) {
      trimNotificationsRetention_(false);
    }
  }
  dispatchOutboundSnmpAlertIfConfigured_(title, msg, trapRec.SEVERITY, { sw: sw });
}

function recordSnmpEventAndNotify_(spec) {
  var sw = spec.sw || null;
  var port = spec.port || null;
  var swId = sw ? clean_(sw.SWITCH_ID) : clean_(spec.switchId);
  var pId = port ? clean_(port.PORT_ID) : clean_(spec.portId);
  var trapType = clean_(spec.trapType) || "snmpEvent";
  var nowIso = clean_(spec.receivedAt) || new Date().toISOString();
  var settings = getSettingsMap_();
  var maintInfo = isSwitchInMaintenance_(swId, settings);
  var cooldownSec = settings.SNMP_FLAP_COOLDOWN_SECONDS !== undefined && settings.SNMP_FLAP_COOLDOWN_SECONDS !== ""
    ? parseInt(settings.SNMP_FLAP_COOLDOWN_SECONDS, 10)
    : 300;
  var flapCheck = (spec.notify && !maintInfo)
    ? checkAndRecordSnmpFlapCooldown_(swId, pId, trapType, cooldownSec)
    : { suppressed: false, count: 1 };

  var allTraps = readObjects_(DB.SNMP_TRAPS, true);
  var trapId = generateSequentialId_("TRP", allTraps, "TRAP_ID", 5);
  var summaryStr = clean_(spec.summary);
  if (maintInfo && summaryStr.indexOf("[MAINTENANCE]") === -1) {
    summaryStr = "[MAINTENANCE] " + summaryStr;
  } else if (flapCheck.suppressed && summaryStr.indexOf("[FLAP-MUTED]") === -1) {
    summaryStr = "[FLAP-MUTED #" + flapCheck.count + "] " + summaryStr;
  }
  var trapRecord = {
    TRAP_ID: trapId,
    SWITCH_ID: swId,
    SOURCE_IP: stripCidrSuffix_(spec.sourceIp || (sw ? sw.MANAGEMENT_IP : "")),
    HOSTNAME: sw ? clean_(sw.HOSTNAME) : clean_(spec.hostname),
    SNMP_VERSION: clean_(spec.version || (sw ? sw.SNMP_VERSION : "") || "v2c"),
    COMMUNITY: "",
    TRAP_OID: clean_(spec.trapOid),
    TRAP_TYPE: trapType,
    SEVERITY: clean_(spec.severity) || "Info",
    PORT_ID: pId,
    PORT_NAME: port ? clean_(port.PORT_NAME) : clean_(spec.portName),
    IF_INDEX: clean_(spec.ifIndex),
    PREV_PORT_STATUS: clean_(spec.prevStatus),
    NEW_PORT_STATUS: clean_(spec.newStatus),
    AUTO_UPDATED: spec.autoUpdated !== undefined ? !!spec.autoUpdated : true,
    SUMMARY: summaryStr,
    VARBINDS_JSON: spec.meta ? JSON.stringify(spec.meta) : "[]",
    RECEIVED_AT: nowIso
  };
  appendObject_(DB.SNMP_TRAPS, trapRecord);
  if (allTraps.length >= SNMP_TRAP_RETENTION_LIMIT) {
    trimSnmpTrapsRetention_();
  }
  if (spec.notify && !maintInfo && !flapCheck.suppressed) {
    buildSnmpNotificationsIfNeeded_(
      trapRecord,
      sw,
      port,
      spec.actor || "SNMP_POLLER",
      spec.notifTitle,
      spec.notifMessage,
      spec.targetRecordId
    );
  }
  return trapRecord;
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
  var catFilter = clean_(filters.category).toLowerCase();
  var qFilter = clean_(filters.query).toLowerCase();
  var limit = Math.min(250, Math.max(10, parseInt(filters.limit, 10) || 100));

  var rows = readObjects_(DB.SNMP_TRAPS);
  if (swFilter) {
    rows = rows.filter(function(r) { return clean_(r.SWITCH_ID) === swFilter; });
  }
  if (typeFilter) {
    rows = rows.filter(function(r) { return clean_(r.TRAP_TYPE).toLowerCase() === typeFilter; });
  }
  if (catFilter && catFilter !== "all") {
    rows = rows.filter(function(r) {
      var tt = clean_(r.TRAP_TYPE).toLowerCase();
      if (catFilter === "port_down") return tt === "linkdown";
      if (catFilter === "snmp_down") return tt === "snmpdown" || tt === "authenticationfailure";
      if (catFilter === "recovery") return tt === "linkup" || tt === "snmpup";
      if (catFilter === "optic_error") return tt === "opticwarn" || tt === "porterrors";
      if (catFilter === "reboot") return tt === "switchreboot" || tt === "coldstart" || tt === "warmstart";
      return true;
    });
  }
  if (qFilter) {
    rows = rows.filter(function(r) {
      var hay = [r.HOSTNAME, r.PORT_NAME, r.TRAP_TYPE, r.SUMMARY, r.SEVERITY].join(" ").toLowerCase();
      return hay.indexOf(qFilter) !== -1;
    });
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
    pollPort: clean_(settings.SNMP_POLL_PORT) || "161",
    totalTraps: traps.length,
    linkDownCount: downAlerts,
    webhookPath: "/api/snmp/trap"
  };
}

function detectSwitchVendorAndModelFromSnmp_(payload) {
  var p = payload || {};
  var rawVendor = clean_(p.vendor || p.entPhysicalMfgName);
  var rawModel = clean_(p.model || p.entPhysicalModelName);
  var sysDescr = clean_(p.sysDescr);
  var sysObjId = clean_(p.sysObjectID).replace(/^\.+/, "");
  var sysName = clean_(p.sysName || p.hostname);
  if (sysName && sysName.indexOf(".") !== -1 && !/^\d+\.\d+\.\d+\.\d+$/.test(sysName)) {
    sysName = sysName.split(".")[0];
  }

  var vendor = (typeof detectSwitchVendorFromCatalog_ === "function")
    ? detectSwitchVendorFromCatalog_(sysObjId, sysDescr, rawVendor)
    : rawVendor;
  var model = (typeof extractSwitchModelFromCatalog_ === "function")
    ? extractSwitchModelFromCatalog_(sysDescr, rawModel)
    : rawModel;

  return {
    sysName: sysName,
    vendor: vendor,
    model: model
  };
}

function inferBankRateFromHwSpec_(portName, hwSpec) {
  if (!hwSpec || !Array.isArray(hwSpec.banks) || !hwSpec.banks.length) return "";
  var s = clean_(portName);
  var num = NaN;
  var tri = s.match(/(\d+)\/(\d+)\/(\d+)$/);
  if (tri) {
    var pMid = parseInt(tri[2], 10);
    var pLast = parseInt(tri[3], 10);
    num = (pMid >= 10 && pLast <= 4) ? pMid : pLast;
  } else {
    var duo = s.match(/(\d+)\/(\d+)$/);
    if (duo) {
      var a = parseInt(duo[1], 10);
      var b = parseInt(duo[2], 10);
      num = (a >= 10 && b <= 4) ? a : b;
    } else {
      var single = s.match(/(\d+)$/);
      if (single) num = parseInt(single[1], 10);
    }
  }
  if (isNaN(num)) return "";
  var cursor = hwSpec.startNumber !== undefined ? Number(hwSpec.startNumber) : 1;
  for (var i = 0; i < hwSpec.banks.length; i++) {
    var bnk = hwSpec.banks[i];
    var bStart = bnk.startNumber !== undefined ? Number(bnk.startNumber) : cursor;
    var bCount = Number(bnk.count || 0);
    if (num >= bStart && num < bStart + bCount && bnk.portType) {
      return clean_(bnk.portType);
    }
    cursor = bStart + bCount;
  }
  return "";
}

function inferSnmpPortTypeRate_(speedMbps, portName, currentType, ifType, hwSpec, operStatus) {
  var mbps = Number(speedMbps) || 0;
  var name = clean_(portName);
  var isLinkUp = normalizeSnmpOperStatus_(operStatus) === "Up";
  if (Number(ifType) === 161 || isBondingPortName_(name)) return "LAG / Bonding";

  // Hardware cage speed declared directly in interface name across 30+ switch vendors
  var cageRate = "";
  if (/^(?:400GE|FourHundredGig)/i.test(name)) cageRate = "400G QSFP-DD";
  else if (/^(?:200GE|TwoHundredGig)/i.test(name)) cageRate = "200G QSFP56";
  else if (/^(?:Hu|HundredGig|100GE|cgei-|qsfp28)/i.test(name)) cageRate = "100G QSFP28";
  else if (/^(?:Fo|FortyGig|40GE|xlgei-|qsfpplus|qsfp(?!28))/i.test(name)) cageRate = "40G QSFP+";
  else if (/^(?:TF|TFGig|Twenty-?FiveGig|25GE|xxvgei-|sfp28)/i.test(name)) cageRate = "25G SFP28";
  else if (/^(?:Te|Ten-?Gig|XGigabit|TGigaEthernet|XGE|XG(?=\d)|10GE|xe-|xgei-|sfp-?sfpplus)/i.test(name)) cageRate = "10G SFP+";
  else if (/^et-/i.test(name)) cageRate = inferBankRateFromHwSpec_(name, hwSpec) || (hwSpec && hwSpec.portType) || "100G QSFP28";
  else if (/^(?:Gi|Gig|GigaEthernet|ge-|gei-|GE(?=\d)|sfp(?!28|-?sfpplus))/i.test(name)) {
    cageRate = clean_(currentType).toLowerCase().indexOf("copper") !== -1 ? "1G Copper" : "1G SFP";
  } else if (/^(?:Fa|Fast|ether\d)/i.test(name)) {
    cageRate = "1G Copper";
  } else if (/^(?:Et(?:h(?:ernet)?)?\s*\d|swp\d|port\s*\d|\d+[:/]\d+)/i.test(name)) {
    // Generic multi-vendor port numbering (Arista, Cisco Nexus, Dell OS10, Cumulus swp, Fortinet/Allied port, Extreme 1:1, Aruba/Nokia/Brocade 1/1/1)
    cageRate = inferBankRateFromHwSpec_(name, hwSpec);
  }

  // When a port is Down (unplugged) or reports saturated 32-bit ifSpeed (4295 Mbps), trust native hardware cage rate
  var isSaturated32BitSpeed = mbps >= 4290 && mbps <= 4300;
  if ((!isLinkUp || isSaturated32BitSpeed) && cageRate) return cageRate;

  if (mbps >= 400000) return "400G QSFP-DD";
  if (mbps >= 200000) return "200G QSFP56";
  if (mbps >= 100000) return "100G QSFP28";
  if (mbps >= 40000) return "40G QSFP+";
  if (mbps >= 25000) return "25G SFP28";
  if (mbps >= 10000) return "10G SFP+";
  if (mbps >= 1000 && !isSaturated32BitSpeed) {
    if (clean_(currentType).toLowerCase().indexOf("copper") !== -1 || /^(?:ether\d|Fa)/i.test(name)) return "1G Copper";
    return "1G SFP";
  }
  if (mbps > 0 && mbps < 1000) return "1G Copper";
  return cageRate || clean_(currentType) || (hwSpec && hwSpec.portType) || "1G SFP";
}

function isDefaultAutoVlanName_(vid, vName) {
  var idStr = String(parseInt(clean_(vid), 10) || clean_(vid));
  var nm = clean_(vName);
  if (!nm) return true;
  if (/^(?:default|vlan[-_\s]*default|native)$/i.test(nm)) return true;
  return new RegExp("^VLAN[\\s_\\-]*0*" + idStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i").test(nm);
}

function normalizeSnmpOperStatus_(raw) {
  var s = clean_(raw).toLowerCase().replace(/[\s_-]+/g, "");
  if (s === "1" || s === "up") return "Up";
  // RFC 2863 IF-MIB::ifOperStatus: 2=down, 3=testing, 4=unknown, 5=dormant, 6=notPresent (empty SFP cage), 7=lowerLayerDown
  if (s === "2" || s === "down" ||
      s === "3" || s === "testing" ||
      s === "4" || s === "unknown" ||
      s === "5" || s === "dormant" ||
      s === "6" || s === "notpresent" ||
      s === "7" || s === "lowerlayerdown" ||
      s === "notconnect" || s === "notconnected" || s === "disabled" || s === "shutdown" || s === "inactive") {
    return "Down";
  }
  return "";
}

function isManageableSnmpInterfaceName_(rawName, ifType) {
  var s = clean_(rawName);
  if (!s) return false;
  var t = Number(ifType || 0);
  // Exclude virtual, loopback, management OOB, tunnel, subinterface & internal control-plane interfaces across all switch vendors
  if (/^(?:vlan|vl\d|vlanif|irb|bvi|bdi\d|svi\d|null|nu\d*$|lo\d*$|loopback|inloop|management|mgmt|m-gig|meth|me\d|oob|eth0$|em0$|fxp\d|vme|console|aux|stack|cpu|vty|tunnel|gre|tun|mtun|utun|sit\d|nve\d|vxlan|vtep|bridge|wireguard|wg\d|ovpn|l2tp|pptp|sstp|pppoe|eoip|ipip|veth|appgig|bluetooth|virtual|control|inband|internal|backplane|fabric|cpp\b|vrf|span|mirror|erspan|recycle|rcy-|fpc\d|pc-\d|pfe-|pfh-|cbp\d|demux|esi|fts\d|gr-|ip-|lc-|lt-|mt-|pd-|pe-|pip\d|pp\d|rbeb|sp-|st\d|bme|jsrv|lsi|pimd|pime|tap|dsc)/i.test(s)) {
    return false;
  }
  // Exclude L3/VLAN subinterfaces (e.g. ge-0/0/0.0, Ethernet1/1.100, 10GE1/0/1.200) while preserving Allied Telesis physical port1.0.1
  if (/\.\d+$/.test(s) && !/^port\d+\.\d+\.\d+$/i.test(s)) return false;
  // Exclude explicit non-physical loopback / tunnel / L2-L3 VLAN ifTypes unless clearly a bonding/LAG interface
  if ((t === 24 || t === 131 || t === 135 || t === 136 || t === 209) && !isBondingPortName_(s)) {
    return false;
  }
  if (/^(?:Gi|Gig|Gigabit|GigaEthernet|TGigaEthernet|Te|Ten-?Gig|XG|XGigabit|XGE|Fo|Forty|Hu|Hundred|TF|TFGig|Twenty-?Five|TwoHundred|FourHundred|Multi-?Gig|MultiGE|Fa|Fast|Et|Eth|GE|10GE|25GE|40GE|100GE|200GE|400GE|ge-|xe-|et-|gei-|xgei-|xxvgei-|xlgei-|cgei-|sfp|qsfp|ether|combo|swp\d|port\s*\d|Po\d|Port-?Channel|Port-?aggregator|Ag\d|AggregatePort|Eth-?Trunk|ae\d|BAGG|Bridge-?Aggregation|Trk\d|lag-?\d|bonding|bond\d|smartgroup\d|sa\d|\d+[:/]\d+)/i.test(s)) {
    return true;
  }
  if (t === 6 || t === 161) return true;
  return false;
}

function normalizeMstpStateName_(raw) {
  var s = clean_(raw).toLowerCase();
  if (!s) return "";
  if (s === "forwarding" || s === "fwd" || s === "5") return "Forwarding";
  if (s === "discarding" || s === "blocking" || s === "blk" || s === "disc" || s === "2") return "Discarding";
  if (s === "learning" || s === "lrn" || s === "4") return "Learning";
  if (s === "listening" || s === "lsn" || s === "3") return "Listening";
  if (s === "disabled" || s === "broken" || s === "1" || s === "6") return "Disabled";
  return clean_(raw);
}

function normalizeMstpRoleName_(raw) {
  var s = clean_(raw).toLowerCase();
  if (!s) return "";
  if (s === "root" || s === "rp") return "Root";
  if (s === "designated" || s === "desg" || s === "dp") return "Designated";
  if (s === "alternate" || s === "altn" || s === "alt") return "Alternate";
  if (s === "backup" || s === "bak" || s === "bkup") return "Backup";
  if (s === "master" || s === "mstr" || s === "boundary") return "Master";
  if (s === "disabled" || s === "dis") return "Disabled";
  return clean_(raw);
}

function normalizeIncomingMstpTelemetry_(rawMstp, ifMap, swPortsAll) {
  if (!rawMstp || typeof rawMstp !== "object") return null;
  var byNormName = {};
  (swPortsAll || []).forEach(function(p) {
    var pid = clean_(p.PORT_ID);
    if (!pid) return;
    var pNm = clean_(p.PORT_NAME);
    if (pNm) {
      byNormName[pNm.toLowerCase()] = pid;
      byNormName[normalizeSnmpPortToken_(pNm)] = pid;
      if (isBondingPortRow_(p)) {
        var bNorm = normalizeBondingName_(pNm);
        if (bNorm) byNormName[bNorm.toLowerCase()] = pid;
      }
    }
  });
  var resolvePid = function(entry) {
    if (!entry) return "";
    if (clean_(entry.portId)) return clean_(entry.portId);
    var ifIdx = clean_(entry.ifIndex);
    if (ifIdx && ifMap && ifMap[ifIdx]) return clean_(ifMap[ifIdx]);
    var pNm = clean_(entry.portName);
    if (pNm) {
      var direct = byNormName[pNm.toLowerCase()] || byNormName[normalizeSnmpPortToken_(pNm)];
      if (direct) return direct;
      var bNorm = normalizeBondingName_(pNm);
      if (bNorm && byNormName[bNorm.toLowerCase()]) return byNormName[bNorm.toLowerCase()];
    }
    return "";
  };

  var rawInsts = rawMstp.instances && typeof rawMstp.instances === "object" ? rawMstp.instances : {};
  var normInsts = {};
  var instKeys = Object.keys(rawInsts);
  for (var ki = 0; ki < instKeys.length; ki++) {
    var k = String(instKeys[ki]);
    var inst = rawInsts[k];
    if (!inst || typeof inst !== "object") continue;
    var instIdNum = parseInt(inst.instanceId !== undefined ? inst.instanceId : k, 10);
    if (isNaN(instIdNum) || instIdNum < 0) continue;
    var kStr = String(instIdNum);
    var portsOut = {};
    var rawPorts = inst.ports;
    if (Array.isArray(rawPorts)) {
      rawPorts.forEach(function(pe) {
        var pid = resolvePid(pe);
        if (!pid) return;
        portsOut[pid] = {
          state: normalizeMstpStateName_(pe.state),
          role: normalizeMstpRoleName_(pe.role),
          cost: (pe.cost !== undefined && pe.cost !== null && isFinite(Number(pe.cost))) ? Number(pe.cost) : null,
          designatedBridge: clean_(pe.designatedBridge),
          ifIndex: clean_(pe.ifIndex)
        };
      });
    } else if (rawPorts && typeof rawPorts === "object") {
      Object.keys(rawPorts).forEach(function(pk) {
        var pe = rawPorts[pk];
        if (!pe || typeof pe !== "object") return;
        var pid = resolvePid(Object.assign({ ifIndex: /^\d+$/.test(pk) ? pk : "", portId: /^PRT-/i.test(pk) ? pk : "", portName: pk }, pe));
        if (!pid) return;
        portsOut[pid] = {
          state: normalizeMstpStateName_(pe.state),
          role: normalizeMstpRoleName_(pe.role),
          cost: (pe.cost !== undefined && pe.cost !== null && isFinite(Number(pe.cost))) ? Number(pe.cost) : null,
          designatedBridge: clean_(pe.designatedBridge),
          ifIndex: clean_(pe.ifIndex)
        };
      });
    }
    var rootPortPid = "";
    if (clean_(inst.rootPortId)) rootPortPid = clean_(inst.rootPortId);
    else if (clean_(inst.rootPortIfIndex) && ifMap && ifMap[clean_(inst.rootPortIfIndex)]) rootPortPid = clean_(ifMap[clean_(inst.rootPortIfIndex)]);
    else if (clean_(inst.rootPortName)) rootPortPid = resolvePid({ portName: inst.rootPortName });

    var vlansClean = clean_(inst.vlans);
    if (instIdNum > 0 && !vlansClean && Object.keys(portsOut).length === 0) {
      continue;
    }

    normInsts[kStr] = {
      instanceId: instIdNum,
      name: clean_(inst.name) || (instIdNum === 0 ? "CIST (Instance 0)" : ("MSTI " + instIdNum)),
      rootBridgeId: clean_(inst.rootBridgeId),
      isRoot: isTrue_(inst.isRoot),
      rootCost: (inst.rootCost !== undefined && inst.rootCost !== null && isFinite(Number(inst.rootCost))) ? Number(inst.rootCost) : 0,
      rootPortId: rootPortPid,
      vlans: vlansClean || (instIdNum === 0 ? "default" : ""),
      bridgePriority: (inst.bridgePriority !== undefined && inst.bridgePriority !== null && isFinite(Number(inst.bridgePriority))) ? Number(inst.bridgePriority) : null,
      ports: portsOut
    };
  }
  var cleanRegion = clean_(rawMstp.regionName);
  if (/^\d+$/.test(cleanRegion)) cleanRegion = "";
  var cleanRev = (rawMstp.revision !== undefined && rawMstp.revision !== null && isFinite(Number(rawMstp.revision))) ? Number(rawMstp.revision) : 0;
  if (cleanRev < 0 || cleanRev >= 65535) cleanRev = 0;

  if (!Object.keys(normInsts).length && !clean_(rawMstp.bridgeId) && !cleanRegion) return null;
  return {
    protocol: clean_(rawMstp.protocol) || (Object.keys(normInsts).length > 1 || cleanRegion ? "MSTP" : "STP/RSTP"),
    regionName: cleanRegion,
    revision: cleanRev,
    digest: clean_(rawMstp.digest),
    bridgeId: clean_(rawMstp.bridgeId),
    bridgeMac: clean_(rawMstp.bridgeMac),
    bridgePriority: (rawMstp.bridgePriority !== undefined && rawMstp.bridgePriority !== null && isFinite(Number(rawMstp.bridgePriority))) ? Number(rawMstp.bridgePriority) : 32768,
    instances: normInsts
  };
}

function ingestSnmpPollSnapshotInternal_(actor, pollSnapshot) {
  var payload = pollSnapshot && typeof pollSnapshot === "object" ? Object.assign({}, pollSnapshot) : {};
  var settings = getSettingsMap_();
  var autoUpdateEnabled = settings.SNMP_AUTO_UPDATE_PORT === undefined || isTrue_(settings.SNMP_AUTO_UPDATE_PORT);
  var allSwitches = readObjects_(DB.SWITCH, true);
  var sw = matchSwitchForSnmpTrap_(allSwitches, {
    switchId: payload.switchId,
    sourceIp: payload.sourceIp || payload.managementIp,
    hostname: payload.hostname || payload.sysName
  });
  if (!sw) {
    throw new Error("Switch tidak ditemukan untuk SNMP Poll.");
  }

  if (sw.SNMP_ENABLED !== undefined && clean_(sw.SNMP_ENABLED) !== "" && !isTrue_(sw.SNMP_ENABLED) && !isTrue_(payload.isTest)) {
    return {
      success: true,
      ignored: true,
      switchId: sw.SWITCH_ID,
      message: "SNMP dinonaktifkan pada switch " + sw.HOSTNAME + "."
    };
  }

  var incomingComm = clean_(payload.community);
  var expectedComm = clean_(sw.SNMP_COMMUNITY);
  if (!isTrue_(payload.isTest) && expectedComm && incomingComm && incomingComm !== expectedComm) {
    throw new Error("SNMP Community tidak cocok untuk switch " + sw.HOSTNAME + ".");
  }

  var identity = detectSwitchVendorAndModelFromSnmp_(payload);
  var switchMetaChanged = false;
  if (identity.vendor && !clean_(sw.VENDOR)) {
    sw.VENDOR = identity.vendor;
    switchMetaChanged = true;
  }
  if (identity.model && !clean_(sw.MODEL)) {
    sw.MODEL = identity.model;
    switchMetaChanged = true;
  }
  if (identity.sysName && (!clean_(sw.HOSTNAME) || /^SW-(?:\d+\.|NEW)/i.test(clean_(sw.HOSTNAME)))) {
    var hostConflict = allSwitches.some(function(other) {
      return clean_(other.SWITCH_ID) !== clean_(sw.SWITCH_ID) &&
        clean_(other.HOSTNAME).toLowerCase() === identity.sysName.toLowerCase();
    });
    if (!hostConflict) {
      sw.HOSTNAME = identity.sysName;
      switchMetaChanged = true;
    }
  }
  var detectedHwSpec = detectSwitchPortSpec_(
    clean_(sw.VENDOR) || identity.vendor,
    clean_(sw.MODEL) || identity.model,
    clean_(sw.HOSTNAME) || identity.sysName
  );

  var nowIso = new Date().toISOString();
  var prevTrapType = clean_(sw.LAST_TRAP_TYPE);
  var prevTelemetry = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, {});
  var prevPortMetrics = (prevTelemetry && prevTelemetry.ports && typeof prevTelemetry.ports === "object") ? prevTelemetry.ports : {};
  var nextPortMetrics = {};

  var swPorts = readObjects_(DB.PORT, true).filter(function(p) {
    return clean_(p.SWITCH_ID) === clean_(sw.SWITCH_ID);
  });
  var activeConnsByPort = {};
  readObjects_(DB.CONNECTIONS).forEach(function(c) {
    if (!isTrue_(c.IS_DELETED) && ["active", "pending"].indexOf(clean_(c.CONNECTION_STATUS).toLowerCase()) !== -1 && clean_(c.PORT_ID)) {
      var pidKey = clean_(c.PORT_ID);
      if (!activeConnsByPort[pidKey]) activeConnsByPort[pidKey] = [];
      activeConnsByPort[pidKey].push(c);
    }
  });
  var ifMap = parseJsonSafe_(sw.SNMP_IFINDEX_MAP_JSON, {});
  var polledPorts = Array.isArray(payload.ports) ? payload.ports : [];
  var polledLagMemberCount = polledPorts.filter(function(item) {
    if (!item || typeof item !== "object") return false;
    var pNm = clean_(item.portName || item.ifName || item.ifDescr);
    var isB = Number(item.ifType || 0) === 161 || isBondingPortName_(pNm);
    return !isB && !!clean_(item.bondingGroup);
  }).length;
  var syncBondingRemovals = isTrue_(payload.hasLagTelemetry) && polledLagMemberCount > 0;

  var updatedPorts = 0;
  var updatedPortRowsBatch = [];
  var updatedPortSeen = {};
  var createdPorts = 0;
  var prunedPorts = 0;
  var statusChanges = [];
  var opticAlerts = [];
  var errorAlerts = [];
  var upCount = 0;
  var downCount = 0;
  var newPortsBatch = [];
  var nextPortSeqNum = 0;
  var formatSeqId = function(prefix, num, padLen) {
    var s = String(num);
    while (s.length < (padLen || 4)) s = "0" + s;
    return prefix + "-" + s;
  };
  var computeMaxSeq = function(rows, prefix, field) {
    var maxN = 0;
    var rx = new RegExp("^" + prefix + "-(\\d+)$", "i");
    for (var ri = 0; ri < rows.length; ri++) {
      var mSeq = clean_(rows[ri][field]).match(rx);
      if (mSeq) {
        var nSeq = parseInt(mSeq[1], 10);
        if (!isNaN(nSeq) && nSeq > maxN) maxN = nSeq;
      }
    }
    return maxN;
  };
  var seenPortIds = {};
  var manageablePolledCount = 0;
  var lldpNeighborCount = 0;
  var opticAlertCount = 0;
  var errorPortCount = 0;
  var isFastPoll = clean_(payload.polledTier).toLowerCase() === "fast";

  polledPorts.forEach(function(item) {
    if (!item || typeof item !== "object") return;
    var pName = clean_(item.portName || item.ifName || item.ifDescr);
    var ifIdx = clean_(item.ifIndex);
    var rawOperIn = item.rawOperStatus !== undefined ? item.rawOperStatus : item.operStatus;
    var isNotPresentOper = isSnmpNotPresentOper_(rawOperIn);
    var oper = normalizeSnmpOperStatus_(item.operStatus) || normalizeSnmpOperStatus_(rawOperIn);

    var matched = resolvePortForSnmpTrap_(sw, swPorts, {
      portId: item.portId,
      ifIndex: ifIdx,
      portName: pName
    });

    var speedMbps = Number(item.speedMbps || 0);
    var ifType = Number(item.ifType || 0);
    var manageable = !!matched || (!!pName && isManageableSnmpInterfaceName_(pName, ifType));
    if (!manageable) return;
    manageablePolledCount++;
    if (oper === "Up") upCount++;
    else if (oper === "Down") downCount++;

    var isBond = ifType === 161 || isBondingPortName_(pName);
    var rateLabel = clean_(item.rate) || inferSnmpPortTypeRate_(speedMbps, pName, matched ? matched.PORT_TYPE : "", ifType, detectedHwSpec, oper);
    var aliasText = clean_(item.ifAlias);
    var lldpText = clean_(item.lldpNeighbor);
    var vlanModeHint = clean_(item.vlanMode);
    var rawVlanTag = clean_(item.vlanSummary || item.allowedVlans || (item.pvid ? ("VLAN " + item.pvid) : ""));
    var vlanHint = (vlanModeHint && rawVlanTag && rawVlanTag.toLowerCase().indexOf(vlanModeHint.toLowerCase()) === -1)
      ? (vlanModeHint + " " + rawVlanTag)
      : rawVlanTag;
    var bondingGrp = isBond
      ? normalizeBondingName_(pName)
      : (clean_(item.bondingGroup) ? normalizeBondingName_(item.bondingGroup) : "");
    var hasClientConn = !!(matched && activeConnsByPort[clean_(matched.PORT_ID)] && activeConnsByPort[clean_(matched.PORT_ID)].length > 0);
    var snmpInfraCls = typeof classifyNetworkPortDescription_ === "function"
      ? classifyNetworkPortDescription_(aliasText, { vlanName: vlanHint, isFromSwitch: true })
      : null;
    var isInfraUplink = !!(snmpInfraCls && snmpInfraCls.category !== "CLI_ARTIFACT");
    var isLikelyUplink = (!hasClientConn && !!lldpText) || isInfraUplink ||
      /uplink|downlink|trunk|core|peer|transit|backbone|metro|ptp|\bix\b|apjii|iix|mgmt|management|oob|content|cdn|to[\s_-]+(?:sw|rtr|core|pop|dc|mx\d)/i.test(aliasText);
    var uplinkLabelCandidate = lldpText
      ? ("[LLDP] " + lldpText)
      : (isInfraUplink && typeof buildInfraUplinkLabel_ === "function" ? buildInfraUplinkLabel_(snmpInfraCls, aliasText) : aliasText);

    var resolvedPortObj = null;
    if (matched) {
      resolvedPortObj = matched;
      seenPortIds[clean_(matched.PORT_ID)] = true;
      var changed = false;
      var prevOp = clean_(matched.OPERATIONAL_STATUS);
      if (autoUpdateEnabled && oper && prevOp !== oper) {
        matched.OPERATIONAL_STATUS = oper;
        changed = true;
        statusChanges.push({
          portId: matched.PORT_ID,
          portName: matched.PORT_NAME,
          portObj: matched,
          ifIndex: ifIdx,
          from: prevOp || "-",
          to: oper,
          isNotPresent: isNotPresentOper,
          isOccupiedOrUplink: hasClientConn || clean_(matched.PORT_ROLE) === "Uplink"
        });
      }
      if (rateLabel && clean_(matched.PORT_TYPE) !== rateLabel && (speedMbps > 0 || isBond || !clean_(matched.PORT_TYPE) || oper === "Down")) {
        if (!isBondingPortRow_(matched) || rateLabel === "LAG / Bonding") {
          matched.PORT_TYPE = rateLabel;
          changed = true;
        }
      }
      if (bondingGrp && clean_(matched.BONDING_GROUP) !== bondingGrp) {
        matched.BONDING_GROUP = bondingGrp;
        changed = true;
      } else if (!isBond && !bondingGrp && syncBondingRemovals && clean_(matched.BONDING_GROUP)) {
        matched.BONDING_GROUP = "";
        changed = true;
      }
      if (isLikelyUplink && !hasClientConn && clean_(matched.PORT_ROLE) !== "Uplink") {
        matched.PORT_ROLE = "Uplink";
        changed = true;
      }
      if (clean_(matched.PORT_ROLE) === "Uplink" && uplinkLabelCandidate) {
        var curUpTarget = clean_(matched.UPLINK_TARGET);
        var isAutoInfraTag = /^\[(?:IXP\s*\/\s*Peering|Upstream\s*\/\s*IP\s*Transit|Content\s*\/\s*CDN|Uplink\s*\/\s*Downlink\s*\/\s*Backbone|Management\s*\/\s*OOB|Server\s*Farm(?:\s*\/\s*Internal)?)\]/i.test(curUpTarget);
        if (!curUpTarget || (lldpText && curUpTarget.indexOf("[LLDP]") === 0) || (isInfraUplink && (curUpTarget.indexOf("[") !== 0 || isAutoInfraTag))) {
          var nextUpTarget = uplinkLabelCandidate;
          if (curUpTarget !== nextUpTarget) {
            matched.UPLINK_TARGET = nextUpTarget;
            changed = true;
          }
        }
      }
      var curNotes = clean_(matched.NOTES);
      var preservedFastTail = "";
      if (isFastPoll && !vlanHint && curNotes) {
        var tailSegs = [];
        curNotes.split(/\s*·\s*/).forEach(function(seg) {
          var sg = clean_(seg);
          if (/^(?:Trunk|Access|Hybrid|QinQ|VLANs?|PVID)\b/i.test(sg) || /^\[INFRA:\s*[A-Z_]+\]$/i.test(sg)) {
            tailSegs.push(sg);
          }
        });
        if (tailSegs.length) preservedFastTail = tailSegs.join(" · ");
      }
      var desiredNote = isSnmpEmptyPlaceholderNote_(aliasText) ? "" : aliasText;
      if (vlanHint && (!desiredNote || desiredNote.toLowerCase().indexOf("vlan") === -1)) {
        desiredNote = desiredNote ? (desiredNote + " · " + vlanHint) : vlanHint;
      } else if (isFastPoll && preservedFastTail) {
        desiredNote = desiredNote ? (desiredNote + " · " + preservedFastTail) : preservedFastTail;
      }
      var hasLiveAlias = !isSnmpEmptyPlaceholderNote_(aliasText);
      var prevSnmpAlias = clean_(prevPortMetrics[clean_(matched.PORT_ID)] && prevPortMetrics[clean_(matched.PORT_ID)].ifAlias);
      var curNotesStartsWithPrevAlias = !!(prevSnmpAlias && curNotes && curNotes.toLowerCase().indexOf(prevSnmpAlias.toLowerCase()) === 0);
      if (hasLiveAlias || curNotesStartsWithPrevAlias) {
        // Deskripsi ifAlias live dari switch SNMP selalu menjadi sumber kebenaran agar setup/plug port baru langsung ter-update
        if (curNotes !== desiredNote) {
          matched.NOTES = desiredNote;
          changed = true;
        }
      } else if (desiredNote && (!curNotes || curNotes.indexOf("[SNMP]") === 0 || isSnmpEmptyPlaceholderNote_(curNotes))) {
        if (curNotes !== desiredNote) {
          matched.NOTES = desiredNote;
          changed = true;
        }
      } else if (!desiredNote && isSnmpEmptyPlaceholderNote_(curNotes) && curNotes !== "") {
        matched.NOTES = "";
        changed = true;
      }
      if (changed && matched._row && !updatedPortSeen[clean_(matched.PORT_ID)]) {
        updatedPortSeen[clean_(matched.PORT_ID)] = true;
        updatedPortRowsBatch.push(matched);
        updatedPorts++;
      }
      if (ifIdx) {
        ifMap[ifIdx] = clean_(matched.PORT_ID);
      }
    } else if (pName && isManageableSnmpInterfaceName_(pName, ifType)) {
      if (!nextPortSeqNum) {
        nextPortSeqNum = computeMaxSeq(readObjects_(DB.PORT, true), "PRT", "PORT_ID");
      }
      nextPortSeqNum++;
      var newPortId = formatSeqId("PRT", nextPortSeqNum, 5);
      seenPortIds[newPortId] = true;
      var noteVal = isSnmpEmptyPlaceholderNote_(aliasText) ? "" : aliasText;
      if (vlanHint && (!noteVal || noteVal.toLowerCase().indexOf("vlan") === -1)) {
        noteVal = noteVal ? (noteVal + " · " + vlanHint) : vlanHint;
      }
      var newPortObj = {
        PORT_ID: newPortId,
        SWITCH_ID: clean_(sw.SWITCH_ID),
        PORT_NAME: pName,
        PORT_TYPE: rateLabel,
        PORT_ROLE: isLikelyUplink ? "Uplink" : "Client",
        UPLINK_TARGET: isLikelyUplink ? uplinkLabelCandidate : "",
        BONDING_GROUP: bondingGrp,
        STATUS: "Active",
        OPERATIONAL_STATUS: oper || "Down",
        NOTES: noteVal
      };
      resolvedPortObj = newPortObj;
      newPortsBatch.push(newPortObj);
      swPorts.push(newPortObj);
      createdPorts++;
      if (ifIdx) ifMap[ifIdx] = newPortId;
    }

    // Merge live port telemetry (traffic bps, CRC/errors, DDM optics, LLDP neighbor, MAC count, lastChangeAt)
    if (resolvedPortObj && clean_(resolvedPortObj.PORT_ID)) {
      var rPid = clean_(resolvedPortObj.PORT_ID);
      var prevM = prevPortMetrics[rPid] || {};
      var m = {};
      var setNumIfProvided = function(key, val, fallback) {
        if (val !== undefined && val !== null && val !== "" && !isNaN(Number(val))) {
          m[key] = Number(val);
        } else if (fallback !== undefined && fallback !== null) {
          m[key] = fallback;
        }
      };
      setNumIfProvided("inBps", item.inBps, prevM.inBps);
      setNumIfProvided("outBps", item.outBps, prevM.outBps);
      setNumIfProvided("inErr", item.inErr, prevM.inErr);
      setNumIfProvided("outErr", item.outErr, prevM.outErr);
      setNumIfProvided("inDisc", item.inDisc, prevM.inDisc);
      setNumIfProvided("errDelta", item.errDelta, 0);
      setNumIfProvided("rxDbm", item.rxDbm, prevM.rxDbm);
      setNumIfProvided("txDbm", item.txDbm, prevM.txDbm);
      setNumIfProvided("opticTempC", item.opticTempC, prevM.opticTempC);
      setNumIfProvided("macCount", item.macCount, prevM.macCount);
      if (Array.isArray(item.macList)) {
        m.macList = item.macList.slice(0, 24).map(function(entry) {
          if (typeof entry === "string") return { mac: clean_(entry), vlan: "" };
          return { mac: clean_(entry && entry.mac), vlan: clean_(entry && entry.vlan) };
        }).filter(function(entry) { return entry.mac !== ""; });
      } else if (payload.polledTier === "fast" && Array.isArray(prevM.macList)) {
        m.macList = prevM.macList;
      }
      if (item.ifAlias !== undefined) {
        m.ifAlias = isSnmpEmptyPlaceholderNote_(aliasText) ? "" : aliasText;
      } else if (prevM.ifAlias !== undefined) {
        m.ifAlias = prevM.ifAlias;
      }
      var itemPvid = clean_(item.pvid);
      if (itemPvid && /^\d+$/.test(itemPvid)) {
        m.pvid = itemPvid;
      } else if (payload.polledTier === "fast" && prevM.pvid) {
        m.pvid = prevM.pvid;
      }
      if (vlanModeHint) {
        m.vlanMode = vlanModeHint;
      } else if (payload.polledTier === "fast" && prevM.vlanMode) {
        m.vlanMode = prevM.vlanMode;
      }
      var normPortVlanArr = function(arr) {
        if (!Array.isArray(arr)) return [];
        var seenV = {};
        var outV = [];
        arr.forEach(function(vv) {
          var n = parseInt(clean_(vv), 10);
          if (!isNaN(n) && n >= 1 && n <= 4094 && !seenV[n]) {
            seenV[n] = true;
            outV.push(n);
          }
        });
        outV.sort(function(a, b) { return a - b; });
        return outV;
      };
      var itemAllowedArr = Array.isArray(item.allowedVlans) ? normPortVlanArr(item.allowedVlans) : [];
      var itemUntaggedArr = Array.isArray(item.untaggedVlans) ? normPortVlanArr(item.untaggedVlans) : [];
      var itemTaggedArr = Array.isArray(item.taggedVlans) ? normPortVlanArr(item.taggedVlans) : [];
      var itemVlanSumStr = clean_(item.vlanSummary || item.allowedVlanRanges);
      var itemIsBulkVlanAll = isTrue_(item.isBulkVlanAll) ||
        itemAllowedArr.length > 120 ||
        /\b(?:vlan\s*all|allow[-\s]*pass\s+vlan\s+all)\b/i.test(itemVlanSumStr);

      if (itemIsBulkVlanAll) {
        m.isBulkVlanAll = true;
        m.vlanCount = Number(item.vlanCount) || itemAllowedArr.length || 0;
        m.allowedVlanRanges = clean_(item.allowedVlanRanges || itemVlanSumStr);
        m.allowedVlans = [];
        m.untaggedVlans = [];
        m.taggedVlans = [];
      } else {
        if (payload.polledTier !== "fast") {
          m.isBulkVlanAll = false;
          if (clean_(item.allowedVlanRanges)) m.allowedVlanRanges = clean_(item.allowedVlanRanges);
        } else if (prevM.isBulkVlanAll) {
          m.isBulkVlanAll = true;
          m.vlanCount = prevM.vlanCount || 0;
          if (prevM.allowedVlanRanges) m.allowedVlanRanges = prevM.allowedVlanRanges;
        }
        if (itemAllowedArr.length > 0) m.allowedVlans = itemAllowedArr;
        else if (payload.polledTier === "fast" && !m.isBulkVlanAll && Array.isArray(prevM.allowedVlans)) m.allowedVlans = prevM.allowedVlans;
        else if (payload.polledTier !== "fast") m.allowedVlans = [];
        if (itemUntaggedArr.length > 0) m.untaggedVlans = itemUntaggedArr;
        else if (payload.polledTier === "fast" && !m.isBulkVlanAll && Array.isArray(prevM.untaggedVlans)) m.untaggedVlans = prevM.untaggedVlans;
        else if (payload.polledTier !== "fast") m.untaggedVlans = [];
        if (itemTaggedArr.length > 0) m.taggedVlans = itemTaggedArr;
        else if (payload.polledTier === "fast" && !m.isBulkVlanAll && Array.isArray(prevM.taggedVlans)) m.taggedVlans = prevM.taggedVlans;
        else if (payload.polledTier !== "fast") m.taggedVlans = [];
      }
      if (lldpText) m.lldpNeighbor = lldpText;
      else if (payload.polledTier === "fast" && prevM.lldpNeighbor) m.lldpNeighbor = prevM.lldpNeighbor;
      var statusChangedThisPoll = statusChanges.some(function(sc) { return clean_(sc.portId) === rPid; });
      if (clean_(item.lastChangeAt)) m.lastChangeAt = clean_(item.lastChangeAt);
      else if (statusChangedThisPoll) m.lastChangeAt = nowIso;
      else if (prevM.lastChangeAt) m.lastChangeAt = prevM.lastChangeAt;

      if (m.rxDbm !== undefined && m.rxDbm !== null && !isNaN(m.rxDbm) && m.rxDbm > -60 && m.rxDbm < 15) {
        m.opticStatus = m.rxDbm <= -26 ? "crit" : (m.rxDbm <= -22 ? "warn" : "ok");
      } else if (prevM.opticStatus && payload.polledTier === "fast") {
        m.opticStatus = prevM.opticStatus;
      }

      if (m.lldpNeighbor) lldpNeighborCount++;
      if (m.opticStatus === "warn" || m.opticStatus === "crit") {
        opticAlertCount++;
        var prevOptSt = prevM.opticStatus || "ok";
        if (oper === "Up" && (prevOptSt === "ok" || (prevOptSt === "warn" && m.opticStatus === "crit"))) {
          opticAlerts.push({ portObj: resolvedPortObj, ifIndex: ifIdx, rxDbm: m.rxDbm, txDbm: m.txDbm, level: m.opticStatus });
        }
      }
      var errDeltaNum = Number(m.errDelta || 0);
      var totalErrNum = Number(m.inErr || 0) + Number(m.outErr || 0);
      if (errDeltaNum > 0 || totalErrNum >= 100) {
        errorPortCount++;
        if (oper === "Up" && errDeltaNum >= 50 && Number(prevM.errDelta || 0) < 50) {
          errorAlerts.push({ portObj: resolvedPortObj, ifIndex: ifIdx, errDelta: errDeltaNum, totalErr: totalErrNum });
        }
      }
      if (Object.keys(m).length > 0) {
        nextPortMetrics[rPid] = m;
      }
    }
  });

  if (updatedPortRowsBatch.length > 0) {
    writeObjectsBatch_(DB.PORT, updatedPortRowsBatch);
  }
  if (newPortsBatch.length) {
    appendObjectsBatch_(DB.PORT, newPortsBatch);
  }

  // On a full SNMP walk (>= 12 manageable ports):
  // 1) Deduplicate ghost alias ports (e.g., stale Ethernet1/27 duplicating live SNMP Ethernet27) while safely migrating active INTERKONEKSI
  // 2) Prune un-polled empty/placeholder ports (including stale "Not Present" / "notconnect" ports)
  if (!isFastPoll && manageablePolledCount >= 12) {
    var allConnsForPrune = readObjects_(DB.CONNECTIONS);
    var activeConnPortIds = {};
    var activeConnsByPid = {};
    allConnsForPrune.forEach(function(c) {
      if (isTrue_(c.IS_DELETED)) return;
      var cPid = clean_(c.PORT_ID);
      if (!cPid) return;
      activeConnPortIds[cPid] = true;
      if (!activeConnsByPid[cPid]) activeConnsByPid[cPid] = [];
      activeConnsByPid[cPid].push(c);
    });

    // Index uniquely seen physical SNMP ports by canonical single-slot key (e.g., et#27)
    var seenKeyCount = {};
    var seenBySlotKey = {};
    swPorts.forEach(function(p) {
      var pid = clean_(p.PORT_ID);
      if (!pid || !seenPortIds[pid] || isBondingPortRow_(p)) return;
      var sk = canonicalSingleSlotKey_(normalizeSnmpPortToken_(p.PORT_NAME));
      if (!sk) return;
      seenKeyCount[sk] = (seenKeyCount[sk] || 0) + 1;
      seenBySlotKey[sk] = p;
    });

    var staleIds = {};
    var migratedConns = [];
    var updatedPeers = {};
    swPorts.forEach(function(p) {
      var pid = clean_(p.PORT_ID);
      if (!pid || seenPortIds[pid] || isBondingPortRow_(p)) return;

      var sk = canonicalSingleSlotKey_(normalizeSnmpPortToken_(p.PORT_NAME));
      var livePeer = (sk && seenKeyCount[sk] === 1) ? seenBySlotKey[sk] : null;
      if (livePeer && clean_(livePeer.PORT_ID) !== pid) {
        // Migrasi relasi interkoneksi aktif dari ghost port ke port SNMP live agar nol kehilangan data
        var ghostConns = activeConnsByPid[pid] || [];
        ghostConns.forEach(function(cn) {
          cn.PORT_ID = clean_(livePeer.PORT_ID);
          migratedConns.push(cn);
        });
        if (clean_(p.UPLINK_TARGET) && !clean_(livePeer.UPLINK_TARGET) && !isSnmpEmptyPlaceholderNote_(p.UPLINK_TARGET)) {
          livePeer.UPLINK_TARGET = clean_(p.UPLINK_TARGET);
          if (clean_(p.PORT_ROLE) === "Uplink") livePeer.PORT_ROLE = "Uplink";
          updatedPeers[clean_(livePeer.PORT_ID)] = livePeer;
        }
        if (clean_(p.NOTES) && !clean_(livePeer.NOTES) && !isSnmpEmptyPlaceholderNote_(p.NOTES)) {
          livePeer.NOTES = clean_(p.NOTES);
          updatedPeers[clean_(livePeer.PORT_ID)] = livePeer;
        }
        staleIds[pid] = true;
        return;
      }

      if (activeConnPortIds[pid]) return;
      if (clean_(p.UPLINK_TARGET) && !isSnmpEmptyPlaceholderNote_(p.UPLINK_TARGET)) return;
      if (clean_(p.NOTES) && !isSnmpEmptyPlaceholderNote_(p.NOTES)) return;
      staleIds[pid] = true;
    });

    var peerList = Object.keys(updatedPeers).map(function(k) { return updatedPeers[k]; }).filter(function(x) { return x && x._row; });
    if (peerList.length > 0) {
      writeObjectsBatch_(DB.PORT, peerList);
      updatedPorts += peerList.length;
    }
    if (migratedConns.length > 0) {
      writeObjectsBatch_(DB.CONNECTIONS, migratedConns);
      invalidateSheetCache_(DB.CONNECTIONS);
    }
    if (Object.keys(staleIds).length > 0) {
      prunedPorts = deleteRowsPermanentByPredicate_(DB.PORT, function(r) {
        return clean_(r.SWITCH_ID) === clean_(sw.SWITCH_ID) && !!staleIds[clean_(r.PORT_ID)];
      });
    }
  }
  if (updatedPorts > 0 || newPortsBatch.length > 0 || prunedPorts > 0) {
    invalidateSheetCache_(DB.PORT);
  }

  var polledVlans = Array.isArray(payload.vlans) ? payload.vlans : [];
  var shouldPruneVlans = isTrue_(payload.pruneUnusedDefaultVlans);
  if (polledVlans.length > 0 || shouldPruneVlans) {
    var allVlans = readObjects_(DB.VLAN, true);
    var swVlanByKey = {};
    var maxVlpSeq = 0;
    var vlpRx = /^VLP-(\d+)$/i;
    for (var vi = 0; vi < allVlans.length; vi++) {
      var vRow = allVlans[vi];
      var mVlp = clean_(vRow.VLAN_POLICY_ID).match(vlpRx);
      if (mVlp) {
        var vn = parseInt(mVlp[1], 10);
        if (!isNaN(vn) && vn > maxVlpSeq) maxVlpSeq = vn;
      }
      if (clean_(vRow.SWITCH_ID) === clean_(sw.SWITCH_ID)) {
        var vk = clean_(vRow.VLAN_ID);
        if (vk) swVlanByKey[vk] = vRow;
      }
    }
    var newVlansBatch = [];
    var updatedVlanRowsBatch = [];
    var updatedVlanSeen = {};
    var updatedVlans = 0;
    var prunedVlans = 0;
    var polledVlanIdSet = {};

    polledVlans.forEach(function(vItem) {
      if (!vItem || typeof vItem !== "object") return;
      var vid = clean_(vItem.vlanId || vItem.id);
      var vidNum = parseInt(vid, 10);
      if (!vid || vid === "1" || (vidNum >= 1002 && vidNum <= 1005)) return;
      polledVlanIdSet[String(parseInt(vid, 10) || vid)] = true;
      var vName = clean_(vItem.vlanName || vItem.name) || ("VLAN " + vid);
      var vMode = clean_(vItem.modeAllowed || vItem.mode) || "Trunk";
      var existingV = swVlanByKey[vid] || swVlanByKey[String(vidNum)] || null;
      if (existingV) {
        var curVName = clean_(existingV.VLAN_NAME);
        var shouldUpdateVName = vName && curVName !== vName && existingV._row &&
          (!curVName || isDefaultAutoVlanName_(vid, curVName) || !isDefaultAutoVlanName_(vid, vName));
        if (shouldUpdateVName) {
          existingV.VLAN_NAME = vName;
          var eVlpId = clean_(existingV.VLAN_POLICY_ID);
          if (!updatedVlanSeen[eVlpId]) {
            updatedVlanSeen[eVlpId] = true;
            updatedVlanRowsBatch.push(existingV);
          }
          updatedVlans++;
        }
      } else {
        maxVlpSeq++;
        var newVPolicyId = formatSeqId("VLP", maxVlpSeq, 4);
        var newVObj = {
          VLAN_POLICY_ID: newVPolicyId,
          SWITCH_ID: clean_(sw.SWITCH_ID),
          VLAN_ID: parseInt(vid, 10) || vid,
          VLAN_NAME: vName,
          MODE_ALLOWED: vMode,
          STATUS: clean_(vItem.status) || "Active"
        };
        newVlansBatch.push(newVObj);
        swVlanByKey[vid] = newVObj;
      }
    });

    if (updatedVlanRowsBatch.length > 0) {
      writeObjectsBatch_(DB.VLAN, updatedVlanRowsBatch);
    }
    if (newVlansBatch.length) {
      appendObjectsBatch_(DB.VLAN, newVlansBatch);
    }
    if (shouldPruneVlans && Object.keys(polledVlanIdSet).length > 0) {
      var usedConnVlans = {};
      readObjects_(DB.CONNECTIONS).forEach(function(c) {
        if (isTrue_(c.IS_DELETED) || clean_(c.SWITCH_ID) !== clean_(sw.SWITCH_ID)) return;
        [clean_(c.VLAN_ID), clean_(c.ALLOWED_VLANS), clean_(c.S_VLAN), clean_(c.C_VLAN)].join(",").split(/[^0-9]+/).forEach(function(tok) {
          if (tok) usedConnVlans[String(parseInt(tok, 10) || tok)] = true;
        });
      });
      prunedVlans = deleteRowsPermanentByPredicate_(DB.VLAN, function(r) {
        if (clean_(r.SWITCH_ID) !== clean_(sw.SWITCH_ID)) return false;
        var k = String(parseInt(clean_(r.VLAN_ID), 10) || clean_(r.VLAN_ID));
        if (!k || polledVlanIdSet[k] || usedConnVlans[k]) return false;
        return isDefaultAutoVlanName_(k, r.VLAN_NAME);
      });
    }
    if (updatedVlans > 0 || newVlansBatch.length > 0 || prunedVlans > 0) {
      invalidateSheetCache_(DB.VLAN);
    }
  } else {
    var newVlansBatch = [];
    var updatedVlans = 0;
    var prunedVlans = 0;
  }

  var inTel = (payload.telemetry && typeof payload.telemetry === "object") ? payload.telemetry : {};
  var prevUptime = Number(prevTelemetry.uptimeSeconds || 0);
  var nextUptime = (inTel.uptimeSeconds !== undefined && inTel.uptimeSeconds !== null) ? Number(inTel.uptimeSeconds) : prevUptime;
  var pollNowMs = (payload.sampledAtMs && isFinite(Number(payload.sampledAtMs))) ? Number(payload.sampledAtMs) : Date.now();
  var histSettings = getSettingsMap_();
  var histIntervalSec = Math.max(30, parseInt(histSettings.SNMP_HISTORY_INTERVAL_SECONDS, 10) || 300);
  var histIntervalMs = histIntervalSec * 1000;

  // Compute switch aggregate physical traffic & sparse port history samples
  var aggInBps = 0;
  var aggOutBps = 0;
  var historyPortSamples = [];
  var changedPidSet = {};
  statusChanges.forEach(function(sc) { if (sc && sc.portId) changedPidSet[clean_(sc.portId)] = true; });
  var swPortByPid = {};
  swPorts.forEach(function(p) { swPortByPid[clean_(p.PORT_ID)] = p; });
  newPortsBatch.forEach(function(p) { swPortByPid[clean_(p.PORT_ID)] = p; });

  Object.keys(nextPortMetrics).forEach(function(pid) {
    var pm = nextPortMetrics[pid];
    var pObj = swPortByPid[pid] || null;
    var isLag = pObj ? isBondingPortRow_(pObj) : false;
    var operUp = pObj ? (clean_(pObj.OPERATIONAL_STATUS).toLowerCase() === "up" ? 1 : 0) : null;
    var inB = (pm.inBps !== undefined && pm.inBps !== null && isFinite(Number(pm.inBps))) ? Math.max(0, Math.round(Number(pm.inBps))) : null;
    var outB = (pm.outBps !== undefined && pm.outBps !== null && isFinite(Number(pm.outBps))) ? Math.max(0, Math.round(Number(pm.outBps))) : null;
    if (!isLag) {
      if (inB !== null) aggInBps += inB;
      if (outB !== null) aggOutBps += outB;
    }
    var rxD = (pm.rxDbm !== undefined && pm.rxDbm !== null && isFinite(Number(pm.rxDbm))) ? Number(pm.rxDbm) : null;
    var txD = (pm.txDbm !== undefined && pm.txDbm !== null && isFinite(Number(pm.txDbm))) ? Number(pm.txDbm) : null;
    var errD = (pm.errDelta !== undefined && pm.errDelta !== null && isFinite(Number(pm.errDelta))) ? Math.max(0, Math.round(Number(pm.errDelta))) : 0;
    var isInteresting = (operUp === 1) ||
      !!changedPidSet[pid] ||
      !!(activeConnsByPort[pid] && activeConnsByPort[pid].length > 0) ||
      (pObj && clean_(pObj.PORT_ROLE) === "Uplink") ||
      (inB !== null && inB > 0) ||
      (outB !== null && outB > 0) ||
      rxD !== null ||
      errD > 0;
    if (isInteresting) {
      historyPortSamples.push({
        portId: pid,
        operUp: operUp,
        inBps: inB,
        outBps: outB,
        rxDbm: rxD,
        txDbm: txD,
        errDelta: errD
      });
    }
  });

  var prevSwHistory = Array.isArray(prevTelemetry.history) ? prevTelemetry.history.slice(-47) : [];
  var lastSwHistTs = prevSwHistory.length ? Number(prevSwHistory[prevSwHistory.length - 1].ts || 0) : 0;
  var shouldAppendRing = !!payload.forceHistorySample || statusChanges.length > 0 || !lastSwHistTs || (pollNowMs - lastSwHistTs) >= histIntervalMs;
  if (shouldAppendRing) {
    prevSwHistory.push({
      ts: pollNowMs,
      operUp: 1,
      cpu: (inTel.cpuPct !== undefined && inTel.cpuPct !== null) ? Number(inTel.cpuPct) : (prevTelemetry.cpuPct !== undefined ? prevTelemetry.cpuPct : null),
      mem: (inTel.memPct !== undefined && inTel.memPct !== null) ? Number(inTel.memPct) : (prevTelemetry.memPct !== undefined ? prevTelemetry.memPct : null),
      temp: (inTel.tempC !== undefined && inTel.tempC !== null) ? Number(inTel.tempC) : (prevTelemetry.tempC !== undefined ? prevTelemetry.tempC : null),
      up: upCount,
      down: downCount,
      inBps: aggInBps,
      outBps: aggOutBps
    });
    if (prevSwHistory.length > 48) prevSwHistory = prevSwHistory.slice(-48);
    // Ephemeral CacheService ring per port (zero extra MySQL KV writes; fallback for GAS / non-SQL mode)
    if (historyPortSamples.length > 0 && historyPortSamples.length <= 128) {
      try {
        var phCache = CacheService.getScriptCache();
        for (var hpi = 0; hpi < historyPortSamples.length; hpi++) {
          var ps = historyPortSamples[hpi];
          var phKey = "SNMP_PHIST_" + clean_(sw.SWITCH_ID) + "_" + ps.portId;
          var phArr = parseJsonSafe_(phCache.get(phKey) || "[]", []);
          if (!Array.isArray(phArr)) phArr = [];
          phArr.push({
            ts: pollNowMs,
            operUp: ps.operUp,
            inBps: ps.inBps,
            outBps: ps.outBps,
            rxDbm: ps.rxDbm,
            txDbm: ps.txDbm,
            errDelta: ps.errDelta
          });
          if (phArr.length > 48) phArr = phArr.slice(-48);
          phCache.put(phKey, JSON.stringify(phArr), 21600);
        }
      } catch (_phErr) {}
    }
  }

  var nextMstp = null;
  if (payload.mstp && typeof payload.mstp === "object") {
    nextMstp = normalizeIncomingMstpTelemetry_(payload.mstp, ifMap, swPorts.concat(newPortsBatch));
  } else if (prevTelemetry.mstp && typeof prevTelemetry.mstp === "object") {
    nextMstp = prevTelemetry.mstp;
  }

  var nextTelemetry = {
    sysName: clean_(payload.sysName) || clean_(prevTelemetry.sysName),
    uptimeSeconds: nextUptime || 0,
    cpuPct: (inTel.cpuPct !== undefined && inTel.cpuPct !== null) ? Number(inTel.cpuPct) : (prevTelemetry.cpuPct !== undefined ? prevTelemetry.cpuPct : null),
    memPct: (inTel.memPct !== undefined && inTel.memPct !== null) ? Number(inTel.memPct) : (prevTelemetry.memPct !== undefined ? prevTelemetry.memPct : null),
    tempC: (inTel.tempC !== undefined && inTel.tempC !== null) ? Number(inTel.tempC) : (prevTelemetry.tempC !== undefined ? prevTelemetry.tempC : null),
    psuAlert: inTel.psuAlert !== undefined ? clean_(inTel.psuAlert) : clean_(prevTelemetry.psuAlert),
    fanAlert: inTel.fanAlert !== undefined ? clean_(inTel.fanAlert) : clean_(prevTelemetry.fanAlert),
    lldpCount: lldpNeighborCount,
    opticAlertCount: opticAlertCount,
    errorPortCount: errorPortCount,
    polledTier: clean_(payload.polledTier) || "full",
    updatedAt: new Date(pollNowMs).toISOString(),
    history: prevSwHistory,
    mstp: nextMstp,
    ports: nextPortMetrics
  };

  var totalPolled = manageablePolledCount;
  var summaryText = (totalPolled > 0)
    ? (upCount + " Up · " + downCount + " Down" + (polledVlans.length ? (" · " + polledVlans.length + " VLAN") : ""))
    : ("SNMP reachable (" + clean_(payload.sysName || sw.HOSTNAME) + ")");

  if (sw._row) {
    sw.LAST_TRAP_AT = nowIso;
    sw.LAST_TRAP_TYPE = "SNMP Poll";
    sw.LAST_TRAP_SUMMARY = summaryText;
    sw.SNMP_IFINDEX_MAP_JSON = JSON.stringify(ifMap);
    sw.SNMP_TELEMETRY_JSON = JSON.stringify(nextTelemetry);
    writeObject_(DB.SWITCH, sw._row, sw);
    invalidateSheetCache_(DB.SWITCH);
  }

  // Real-time update Booking VLAN (Booked -> Activated) saat switch SNMP membaca VLAN baru aktif
  if (typeof reconcileVlanBookingsFromSnmp_ === "function") {
    try {
      reconcileVlanBookingsFromSnmp_(sw, polledVlans, polledPorts, actor);
    } catch (_vlanRecErr) {}
  }

  // Event Log & Notification Center alerts for SNMP recovery, switch reboot, port Down/Up, optic attenuation & CRC spikes
  var custMapForAlert = null;
  var getCustMap = function() {
    if (!custMapForAlert) {
      custMapForAlert = {};
      readObjects_(DB.CUSTOMERS).forEach(function(cu) {
        if (!isTrue_(cu.IS_DELETED)) custMapForAlert[clean_(cu.CUSTOMER_ID)] = cu;
      });
    }
    return custMapForAlert;
  };

  if (prevTrapType === "SNMP Disconnected" || prevTrapType === "SNMP Auth Error" || prevTrapType === "SNMP Error") {
    recordSnmpEventAndNotify_({
      sw: sw,
      trapType: "snmpUp",
      severity: "Info",
      prevStatus: prevTrapType,
      newStatus: "Connected",
      summary: "Koneksi SNMP " + sw.HOSTNAME + " (" + stripCidrSuffix_(sw.MANAGEMENT_IP) + ") kembali pulih (" + summaryText + ").",
      notifTitle: "🟢 SNMP Pulih: " + sw.HOSTNAME,
      notify: true,
      actor: actor,
      receivedAt: nowIso
    });
  }

  if (prevUptime > 300 && nextUptime > 0 && (nextUptime + 60) < prevUptime) {
    recordSnmpEventAndNotify_({
      sw: sw,
      trapType: "switchReboot",
      severity: "Warning",
      prevStatus: Math.round(prevUptime / 60) + "m",
      newStatus: Math.round(nextUptime / 60) + "m",
      summary: "Terdeteksi restart/reboot pada " + sw.HOSTNAME + " (uptime turun dari " + Math.round(prevUptime / 60) + " menit menjadi " + Math.round(nextUptime / 60) + " menit).",
      notifTitle: "⚠ Switch Reboot: " + sw.HOSTNAME,
      notify: true,
      actor: actor,
      receivedAt: nowIso
    });
  }

  if (statusChanges.length > 0) {
    // Abaikan port kosong (notPresent) yang tidak terhubung klien/uplink agar koreksi status awal tidak memicu spam alarm Port Mati
    var reportableChanges = statusChanges.filter(function(sc) {
      return !(sc.to === "Down" && sc.isNotPresent && !sc.isOccupiedOrUplink);
    });
    var cMap = getCustMap();
    var massChange = reportableChanges.length > 15;
    var downChanges = reportableChanges.filter(function(sc) { return sc.to === "Down"; });
    reportableChanges.forEach(function(sc) {
      var impact = buildPortImpactContext_(sc.portObj, activeConnsByPort, cMap);
      var isGoingDown = sc.to === "Down";
      var evSummary = (isGoingDown ? "Port mati (Up → Down)" : "Port pulih (Down → Up)") +
        " · " + sw.HOSTNAME + " " + sc.portName +
        (impact.label ? (" · " + impact.label) : "");
      recordSnmpEventAndNotify_({
        sw: sw,
        port: sc.portObj,
        ifIndex: sc.ifIndex,
        trapType: isGoingDown ? "linkDown" : "linkUp",
        severity: isGoingDown ? (impact.isCritical ? "High" : "Warning") : "Info",
        prevStatus: sc.from,
        newStatus: sc.to,
        summary: evSummary,
        notifTitle: (isGoingDown ? "🔴 Port Mati: " : "🟢 Port Pulih: ") + sw.HOSTNAME + " (" + sc.portName + ")",
        notifMessage: evSummary,
        targetRecordId: impact.customerId || sw.SWITCH_ID,
        notify: !massChange && (isGoingDown || impact.isCritical),
        actor: actor,
        receivedAt: nowIso
      });
    });
    if (massChange && downChanges.length > 0) {
      recordSnmpEventAndNotify_({
        sw: sw,
        trapType: "linkDown",
        severity: "High",
        prevStatus: "Up",
        newStatus: "Down",
        summary: downChanges.length + " port pada " + sw.HOSTNAME + " berubah Down bersamaan (" + downChanges.slice(0, 6).map(function(x) { return x.portName; }).join(", ") + (downChanges.length > 6 ? ", ..." : "") + ").",
        notifTitle: "🔴 " + downChanges.length + " Port Mati Massal: " + sw.HOSTNAME,
        notify: true,
        actor: actor,
        receivedAt: nowIso
      });
    }
  }

  opticAlerts.slice(0, 6).forEach(function(oa) {
    var impact = buildPortImpactContext_(oa.portObj, activeConnsByPort, getCustMap());
    var isCrit = oa.level === "crit";
    var oMsg = "Redaman optik " + (isCrit ? "KRITIS" : "tinggi") + " pada " + oa.portObj.PORT_NAME +
      " (Rx: " + oa.rxDbm.toFixed(1) + " dBm" + (oa.txDbm !== undefined ? (", Tx: " + oa.txDbm.toFixed(1) + " dBm") : "") + ")" +
      (impact.label ? (" · " + impact.label) : "");
    recordSnmpEventAndNotify_({
      sw: sw,
      port: oa.portObj,
      ifIndex: oa.ifIndex,
      trapType: "opticWarn",
      severity: isCrit ? "High" : "Warning",
      summary: oMsg,
      notifTitle: (isCrit ? "🔴 Optik Kritis: " : "🟠 Optik Lemah: ") + sw.HOSTNAME + " (" + oa.portObj.PORT_NAME + ")",
      notifMessage: oMsg,
      targetRecordId: impact.customerId || sw.SWITCH_ID,
      notify: true,
      actor: actor,
      receivedAt: nowIso
    });
  });

  errorAlerts.slice(0, 6).forEach(function(ea) {
    var impact = buildPortImpactContext_(ea.portObj, activeConnsByPort, getCustMap());
    var eMsg = "Lonjakan error/CRC (+" + ea.errDelta + " error, total " + ea.totalErr + ") pada " + ea.portObj.PORT_NAME +
      (impact.label ? (" · " + impact.label) : "");
    recordSnmpEventAndNotify_({
      sw: sw,
      port: ea.portObj,
      ifIndex: ea.ifIndex,
      trapType: "portErrors",
      severity: impact.isCritical ? "High" : "Warning",
      summary: eMsg,
      notifTitle: "🟠 Error/CRC Port: " + sw.HOSTNAME + " (" + ea.portObj.PORT_NAME + ")",
      notifMessage: eMsg,
      targetRecordId: impact.customerId || sw.SWITCH_ID,
      notify: true,
      actor: actor,
      receivedAt: nowIso
    });
  });

  if (statusChanges.length > 0 || createdPorts > 0 || newVlansBatch.length > 0 || switchMetaChanged) {
    logAction_(
      actor || "SNMP_POLLER",
      "SNMP_POLL",
      "MASTER_SWITCH",
      sw.SWITCH_ID,
      sw.HOSTNAME + ": " + summaryText + " (" + updatedPorts + " update, " + createdPorts + " port baru, " + newVlansBatch.length + " VLAN baru)"
    );
  }

  return {
    success: true,
    switchId: sw.SWITCH_ID,
    hostname: sw.HOSTNAME,
    vendor: sw.VENDOR,
    model: sw.MODEL,
    polledAt: nowIso,
    totalPortsPolled: totalPolled,
    upCount: upCount,
    downCount: downCount,
    updatedPorts: updatedPorts,
    createdPorts: createdPorts,
    updatedVlans: updatedVlans,
    createdVlans: newVlansBatch.length,
    statusChanges: statusChanges.map(function(sc) {
      return { portId: sc.portId, portName: sc.portName, from: sc.from, to: sc.to };
    }),
    telemetry: {
      uptimeSeconds: nextTelemetry.uptimeSeconds,
      cpuPct: nextTelemetry.cpuPct,
      memPct: nextTelemetry.memPct,
      tempC: nextTelemetry.tempC,
      lldpCount: lldpNeighborCount,
      opticAlertCount: opticAlertCount,
      errorPortCount: errorPortCount
    },
    historySnapshot: {
      switchId: clean_(sw.SWITCH_ID),
      sampledAtMs: pollNowMs,
      force: !!payload.forceHistorySample || statusChanges.length > 0,
      intervalSec: histIntervalSec,
      switchSample: {
        operUp: 1,
        inBps: aggInBps,
        outBps: aggOutBps,
        cpuPct: nextTelemetry.cpuPct,
        memPct: nextTelemetry.memPct,
        tempC: nextTelemetry.tempC,
        upPorts: upCount,
        downPorts: downCount
      },
      portSamples: historyPortSamples
    },
    summary: summaryText,
    message: "SNMP Sync " + sw.HOSTNAME + " selesai: " + summaryText + "."
  };
}

function apiIngestSnmpPollSnapshot_(payload, providedSecret) {
  var settings = getSettingsMap_();
  var expectedSecret = clean_(settings.SNMP_TRAP_WEBHOOK_SECRET);
  if (expectedSecret && clean_(providedSecret) !== expectedSecret) {
    throw new Error("Akses ditolak: SNMP webhook secret tidak valid.");
  }
  return withLock_(function() {
    return ingestSnmpPollSnapshotInternal_("SNMP_POLLER", payload);
  });
}

function classifySnmpFailureReason_(rawMessage, mgmtIp) {
  var msg = clean_(rawMessage || "Kendala koneksi SNMP");
  if (/Apps Script|collector|Node\.js|standalone|Mode GAS/i.test(msg)) {
    return {
      type: "SNMP Collector",
      summary: msg.length > 180 ? (msg.slice(0, 177) + "...") : msg
    };
  }
  if (/community|auth|authentication|usm|unknownUserName|wrongDigest|decryption|unsupportedSecurityLevel|notInTimeWindow/i.test(msg)) {
    return {
      type: "SNMP Auth Error",
      summary: msg.length > 180 ? (msg.slice(0, 177) + "...") : msg
    };
  }
  if (/timeout|timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|unreachable|tidak merespons/i.test(msg)) {
    return {
      type: "SNMP Disconnected",
      summary: msg.length > 180 ? (msg.slice(0, 177) + "...") : msg
    };
  }
  return {
    type: "SNMP Error",
    summary: msg.length > 180 ? (msg.slice(0, 177) + "...") : msg
  };
}

function recordSnmpPollFailureInternal_(actor, switchId, errorMessage, forcedType) {
  var swId = clean_(switchId);
  if (!swId) return null;
  var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
  if (!sw || !sw._row) return null;

  var cls = classifySnmpFailureReason_(errorMessage, sw.MANAGEMENT_IP);
  var nextType = clean_(forcedType) || cls.type;
  var nextSummary = cls.summary;
  var prevType = clean_(sw.LAST_TRAP_TYPE);
  var prevSummary = clean_(sw.LAST_TRAP_SUMMARY);
  var nowIso = new Date().toISOString();

  sw.LAST_TRAP_AT = nowIso;
  sw.LAST_TRAP_TYPE = nextType;
  sw.LAST_TRAP_SUMMARY = nextSummary;
  writeObject_(DB.SWITCH, sw._row, sw);
  invalidateSheetCache_(DB.SWITCH);

  if (prevType !== nextType || prevSummary !== nextSummary) {
    logAction_(
      actor || "SNMP_POLLER",
      "SNMP_STATUS",
      "MASTER_SWITCH",
      sw.SWITCH_ID,
      sw.HOSTNAME + " [" + nextType + "]: " + nextSummary
    );
    // Log SNMP outage into SNMP_TRAPS & push Notification Center alert on state transition (skip GAS collector hint)
    if (nextType !== "SNMP Collector" && prevType !== nextType) {
      recordSnmpEventAndNotify_({
        sw: sw,
        trapType: "snmpDown",
        severity: "High",
        prevStatus: prevType || "Connected",
        newStatus: nextType,
        summary: sw.HOSTNAME + " (" + stripCidrSuffix_(sw.MANAGEMENT_IP) + ") · " + nextType + ": " + nextSummary,
        notifTitle: "🔴 SNMP Putus: " + sw.HOSTNAME,
        notifMessage: (stripCidrSuffix_(sw.MANAGEMENT_IP) ? (stripCidrSuffix_(sw.MANAGEMENT_IP) + " · ") : "") + nextType + " — " + nextSummary,
        targetRecordId: sw.SWITCH_ID,
        notify: true,
        actor: actor || "SNMP_POLLER",
        receivedAt: nowIso
      });
    }
  }
  return {
    switchId: sw.SWITCH_ID,
    statusType: nextType,
    summary: nextSummary,
    checkedAt: nowIso
  };
}

function parseSwitchSnmpV3Config_(sw) {
  if (!sw) return null;
  var parsed = parseJsonSafe_(sw.SNMP_V3_CONFIG_JSON, null);
  if (!parsed || typeof parsed !== "object" || !clean_(parsed.username)) return null;
  return {
    username: clean_(parsed.username),
    securityLevel: clean_(parsed.securityLevel) || "authPriv",
    authProtocol: clean_(parsed.authProtocol) || "SHA",
    authPassword: clean_(parsed.authPassword),
    privProtocol: clean_(parsed.privProtocol) || "AES",
    privPassword: clean_(parsed.privPassword),
    contextName: clean_(parsed.contextName)
  };
}

function hasSwitchSnmpCredentials_(sw) {
  if (!sw) return false;
  var ver = clean_(sw.SNMP_VERSION).toLowerCase();
  if (ver === "v3" || ver === "3") {
    var v3 = parseSwitchSnmpV3Config_(sw);
    if (v3 && v3.username) return true;
    var v3Sum = sw.SNMP_V3_SUMMARY;
    return !!(v3Sum && clean_(v3Sum.username));
  }
  return !!clean_(sw.SNMP_COMMUNITY);
}

function computeSwitchSnmpHealth_(sw) {
  var hasIp = !!clean_(sw && sw.MANAGEMENT_IP);
  var isV3 = clean_(sw && sw.SNMP_VERSION).toLowerCase() === "v3";
  var hasCred = hasSwitchSnmpCredentials_(sw);
  var snmpEnabled = (sw && sw.SNMP_ENABLED !== undefined && clean_(sw.SNMP_ENABLED) !== "")
    ? isTrue_(sw.SNMP_ENABLED)
    : hasCred;

  if (!hasIp || !hasCred) {
    return {
      configured: false,
      active: false,
      state: "unconfigured",
      label: "",
      badgeClass: "badge-gray",
      reason: isV3
        ? "Isi Management IP dan kredensial SNMP v3 (Username USM) untuk mengaktifkan monitoring."
        : "Isi Management IP dan SNMP Community untuk mengaktifkan monitoring SNMP.",
      lastCheckedAt: ""
    };
  }
  if (!snmpEnabled) {
    return {
      configured: true,
      active: false,
      state: "disabled",
      label: "SNMP Nonaktif",
      badgeClass: "badge-gray",
      reason: "Monitoring SNMP dinonaktifkan pada switch ini.",
      lastCheckedAt: clean_(sw.LAST_TRAP_AT)
    };
  }

  var lastAt = clean_(sw.LAST_TRAP_AT);
  var lastType = clean_(sw.LAST_TRAP_TYPE);
  var lastSummary = clean_(sw.LAST_TRAP_SUMMARY);

  if (lastType === "SNMP Disconnected") {
    return {
      configured: true,
      active: true,
      state: "disconnected",
      label: "SNMP Disconnected",
      badgeClass: "badge-red",
      reason: lastSummary || "Switch tidak merespons polling SNMP (UDP 161).",
      lastCheckedAt: lastAt
    };
  }
  if (lastType === "SNMP Auth Error" || lastType === "authenticationFailure") {
    return {
      configured: true,
      active: true,
      state: "auth_error",
      label: "SNMP Auth Error",
      badgeClass: "badge-red",
      reason: lastSummary || (isV3 ? "Kredensial SNMP v3 (Username/Auth/Priv) tidak cocok atau ditolak switch." : "SNMP Community tidak cocok atau ditolak oleh switch."),
      lastCheckedAt: lastAt
    };
  }
  if (lastType === "SNMP Collector" || lastType === "SNMP Mode Error" || lastType === "SNMP Error") {
    return {
      configured: true,
      active: true,
      state: "error",
      label: lastType === "SNMP Collector" ? "Butuh Node / Collector" : "SNMP Kendala",
      badgeClass: "badge-yellow",
      reason: lastSummary || "Terjadi kendala saat menyinkronkan data SNMP.",
      lastCheckedAt: lastAt
    };
  }
  if (!lastAt) {
    return {
      configured: true,
      active: true,
      state: "pending",
      label: "Menunggu Sync SNMP",
      badgeClass: "badge-blue",
      reason: "SNMP siap — menunggu siklus sync pertama atau klik ↻ SNMP.",
      lastCheckedAt: ""
    };
  }

  var ageMs = Date.now() - new Date(lastAt).getTime();
  if (!isNaN(ageMs) && ageMs > 15 * 60 * 1000) {
    return {
      configured: true,
      active: true,
      state: "stale",
      label: "SNMP Terputus (Stale)",
      badgeClass: "badge-yellow",
      reason: "Tidak ada update SNMP lebih dari 15 menit" + (lastSummary ? " (terakhir: " + lastSummary + ")" : "") + ".",
      lastCheckedAt: lastAt
    };
  }

  return {
    configured: true,
    active: true,
    state: "connected",
    label: "SNMP Connected",
    badgeClass: "badge-green",
    reason: lastSummary || "Terhubung & data port/VLAN sinkron.",
    lastCheckedAt: lastAt
  };
}

function apiSyncSwitchSnmpNow(sessionToken, switchId) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var swId = clean_(switchId);
  if (!swId) throw new Error("Switch ID wajib diisi.");
  var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
  if (!sw) throw new Error("Switch tidak ditemukan.");
  if (!clean_(sw.MANAGEMENT_IP)) {
    throw new Error("Isi Management IP terlebih dahulu pada Switch " + sw.HOSTNAME + ".");
  }
  var isV3 = clean_(sw.SNMP_VERSION).toLowerCase() === "v3";
  if (!hasSwitchSnmpCredentials_(sw)) {
    throw new Error(isV3
      ? ("Isi kredensial SNMP v3 (Username USM) terlebih dahulu pada Switch " + sw.HOSTNAME + ".")
      : ("Isi SNMP Community terlebih dahulu pada Switch " + sw.HOSTNAME + "."));
  }
  if (typeof globalThis !== "undefined" && globalThis.__NODE_SNMP_POLLER__ && typeof globalThis.__NODE_SNMP_POLLER__.syncSwitchNow === "function") {
    return globalThis.__NODE_SNMP_POLLER__.syncSwitchNow(swId, auth.actor);
  }
  var gasMsg = "Mode Google Apps Script tidak bisa menjangkau UDP port 161 (" + sw.MANAGEMENT_IP + ") secara langsung. Gunakan server Node.js standalone atau collector lokal ke /api/snmp/poll.";
  withLock_(function() {
    recordSnmpPollFailureInternal_(auth.actor, swId, gasMsg, "SNMP Collector");
  });
  throw new Error(gasMsg);
}

function apiGetSnmpInventoryAudit(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "master:view");
  filters = filters || {};
  var inv = apiGetInventoryOverview(sessionToken);
  var canViewMgmt = !!auth.permissions["sensitive:view_mgmt_ip"];
  var dcById = {};
  (inv.dataCenters || []).forEach(function(d) { dcById[clean_(d.DC_ID)] = d; });
  var rackById = {};
  (inv.racks || []).forEach(function(r) { rackById[clean_(r.RACK_ID)] = r; });
  var swById = {};
  (inv.switches || []).forEach(function(sw) { swById[clean_(sw.SWITCH_ID)] = sw; });

  var offlineSwitches = [];
  var unbilledPorts = [];
  var downActiveClients = [];
  var opticWarnings = [];
  var errorPorts = [];

  (inv.switches || []).forEach(function(sw) {
    var h = sw.SNMP_HEALTH || {};
    var rk = rackById[clean_(sw.RACK_ID)] || null;
    var dc = rk ? (dcById[clean_(rk.DC_ID)] || null) : null;
    if (h.state === "disconnected" || h.state === "auth_error" || h.state === "stale" || h.state === "error") {
      offlineSwitches.push({
        switchId: sw.SWITCH_ID,
        hostname: sw.HOSTNAME,
        vendor: sw.VENDOR,
        model: sw.MODEL,
        managementIp: canViewMgmt ? sw.MANAGEMENT_IP : "Restricted",
        snmpVersion: sw.SNMP_VERSION || "v2c",
        dcCode: dc ? dc.DC_CODE : "",
        rackName: rk ? rk.RACK_NAME : "",
        state: h.state,
        label: h.label,
        reason: h.reason,
        lastCheckedAt: h.lastCheckedAt || ""
      });
    }
  });

  (inv.ports || []).forEach(function(p) {
    if (p.IS_BONDING) return;
    var sw = swById[clean_(p.SWITCH_ID)];
    if (!sw) return;
    var rk = rackById[clean_(sw.RACK_ID)] || null;
    var dc = rk ? (dcById[clean_(rk.DC_ID)] || null) : null;
    var isConnected = sw.SNMP_HEALTH && sw.SNMP_HEALTH.state === "connected";
    var isDown = ["down", "inactive", "faulty"].indexOf(clean_(p.OPERATIONAL_STATUS).toLowerCase()) !== -1;
    var m = p.SNMP_METRICS || {};
    var inBps = Number(m.inBps || 0);
    var outBps = Number(m.outBps || 0);
    var totalBps = inBps + outBps;
    var macCount = Number(m.macCount || 0);
    var errDelta = Number(m.errDelta || 0);
    var totalErr = Number(m.inErr || 0) + Number(m.outErr || 0);
    var baseItem = {
      portId: p.PORT_ID,
      switchId: sw.SWITCH_ID,
      hostname: sw.HOSTNAME,
      dcCode: dc ? dc.DC_CODE : "",
      rackName: rk ? rk.RACK_NAME : "",
      portName: p.PORT_NAME,
      portType: p.PORT_TYPE,
      portRole: p.PORT_ROLE,
      operStatus: p.OPERATIONAL_STATUS,
      notes: p.NOTES || "",
      connectedSummary: p.CONNECTED_SUMMARY || "",
      primaryCustomerId: (Array.isArray(p.ACTIVE_ALLOCATIONS) && p.ACTIVE_ALLOCATIONS[0]) ? p.ACTIVE_ALLOCATIONS[0].customerId : "",
      inBps: inBps,
      outBps: outBps,
      macCount: macCount,
      rxDbm: m.rxDbm !== undefined ? m.rxDbm : null,
      txDbm: m.txDbm !== undefined ? m.txDbm : null,
      opticStatus: m.opticStatus || "",
      errDelta: errDelta,
      totalErr: totalErr,
      lldpNeighbor: m.lldpNeighbor || "",
      lastChangeAt: m.lastChangeAt || ""
    };

    var portNotesInfra = typeof classifyNetworkPortDescription_ === "function"
      ? classifyNetworkPortDescription_(clean_(p.UPLINK_TARGET || p.NOTES), { isFromSwitch: true })
      : null;
    if (isConnected && !isDown && !p.IS_OCCUPIED && p.PORT_ROLE !== "Uplink" && !portNotesInfra) {
      unbilledPorts.push(baseItem);
    }
    if (isConnected && isDown && p.ACTIVE_COUNT > 0) {
      downActiveClients.push(baseItem);
    }
    if (m.opticStatus === "warn" || m.opticStatus === "crit") {
      opticWarnings.push(baseItem);
    }
    if (errDelta > 0 || totalErr >= 100) {
      errorPorts.push(baseItem);
    }
  });

  unbilledPorts.sort(function(a, b) {
    return ((b.inBps + b.outBps) - (a.inBps + a.outBps)) || (b.macCount - a.macCount);
  });
  opticWarnings.sort(function(a, b) {
    return (Number(a.rxDbm || 0) - Number(b.rxDbm || 0));
  });
  errorPorts.sort(function(a, b) {
    return (b.errDelta - a.errDelta) || (b.totalErr - a.totalErr);
  });

  var trapFeed = apiGetSnmpTraps(sessionToken, {
    switchId: clean_(filters.switchId),
    category: clean_(filters.category) || "all",
    query: clean_(filters.query),
    limit: 120
  });

  return {
    summary: {
      offlineSwitches: offlineSwitches.length,
      unbilledPorts: unbilledPorts.length,
      downActiveClients: downActiveClients.length,
      opticWarnings: opticWarnings.length,
      errorPorts: errorPorts.length,
      recentEvents: trapFeed.totalCount
    },
    offlineSwitches: offlineSwitches,
    unbilledPorts: unbilledPorts.slice(0, 120),
    downActiveClients: downActiveClients.slice(0, 120),
    opticWarnings: opticWarnings.slice(0, 100),
    errorPorts: errorPorts.slice(0, 100),
    recentEvents: trapFeed.traps || []
  };
}

/**
 * Fallback pembacaan traffic port (mode non-UDP / GAS).
 * Pada server Node.js + MySQL standalone, fungsi ini di-intercept oleh
 * WizeHubRuntime -> SnmpPoller.pollSinglePortLive() untuk melakukan SNMP GET
 * langsung (real-time tiap 2 detik) ke switch tanpa menulis ke database.
 */
function apiPollPortLiveTraffic(sessionToken, switchId, portId) {
  requireAuth_(sessionToken, "master:view");
  var swId = clean_(switchId);
  var pId = clean_(portId);
  var sw = swId ? findById_(DB.SWITCH, "SWITCH_ID", swId) : null;
  var port = pId ? findById_(DB.PORT, "PORT_ID", pId) : null;
  var tel = sw ? parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, null) : null;
  var pm = (tel && tel.ports && pId && tel.ports[pId]) ? tel.ports[pId] : null;
  var lastChangeIso = (pm && pm.lastChangeAt) ? clean_(pm.lastChangeAt) : "";
  var parsedChangeMs = lastChangeIso ? Date.parse(lastChangeIso) : NaN;
  var portUptimeSec = (!isNaN(parsedChangeMs) && parsedChangeMs > 0) ? Math.max(0, Math.floor((Date.now() - parsedChangeMs) / 1000)) : null;
  return {
    supported: false,
    live: false,
    switchId: swId,
    portId: pId,
    operStatus: port ? clean_(port.OPERATIONAL_STATUS) : "",
    ifAlias: (pm && pm.ifAlias !== undefined) ? clean_(pm.ifAlias) : "",
    inBps: (pm && pm.inBps !== undefined && pm.inBps !== null) ? Number(pm.inBps) : null,
    outBps: (pm && pm.outBps !== undefined && pm.outBps !== null) ? Number(pm.outBps) : null,
    inErr: (pm && pm.inErr !== undefined && pm.inErr !== null) ? Number(pm.inErr) : null,
    outErr: (pm && pm.outErr !== undefined && pm.outErr !== null) ? Number(pm.outErr) : null,
    lastChangeAt: lastChangeIso,
    portUptimeSeconds: portUptimeSec,
    sampledAt: new Date().toISOString()
  };
}

/**
 * Ambil daftar MAC address aktif yang terdeteksi pada port switch tertentu.
 * Pada server Node.js + MySQL standalone, fungsi ini di-intercept oleh
 * WizeHubRuntime -> SnmpPoller.getPortActiveMacs() untuk mengambil daftar lengkap
 * dari tabel FDB RAM atau walk SNMP Q-BRIDGE/BRIDGE on-demand.
 */
function apiGetPortActiveMacs(sessionToken, switchId, portId) {
  requireAuth_(sessionToken, "master:view");
  var swId = clean_(switchId);
  var pId = clean_(portId);
  var sw = swId ? findById_(DB.SWITCH, "SWITCH_ID", swId) : null;
  var tel = sw ? parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, null) : null;
  var pm = (tel && tel.ports && pId && tel.ports[pId]) ? tel.ports[pId] : null;
  var macs = (pm && Array.isArray(pm.macList)) ? pm.macList : [];
  return {
    success: true,
    switchId: swId,
    portId: pId,
    totalCount: (pm && pm.macCount !== undefined && pm.macCount !== null) ? Number(pm.macCount) : macs.length,
    macs: macs,
    source: "telemetry_cache"
  };
}

/******************************************************
 * TIME-SERIES TELEMETRY HISTORY & SLA UPTIME ENGINE
 ******************************************************/

function parseTelemetryRangeHours_(payload) {
  payload = payload || {};
  var rawRange = clean_(payload.range || payload.window).toLowerCase();
  if (rawRange === "6h" || rawRange === "6jam") return 6;
  if (rawRange === "12h" || rawRange === "12jam") return 12;
  if (rawRange === "24h" || rawRange === "1d" || rawRange === "24jam") return 24;
  if (rawRange === "7d" || rawRange === "168h" || rawRange === "7hari") return 168;
  var hrs = parseInt(payload.rangeHours, 10);
  if (!isNaN(hrs) && hrs >= 1) return Math.min(168, hrs);
  return 24;
}

function readLocalRingTelemetrySamples_(sw, portId, sinceMs) {
  var tel = parseJsonSafe_(sw && sw.SNMP_TELEMETRY_JSON, null) || {};
  var out = [];
  if (!portId) {
    var ring = Array.isArray(tel.history) ? tel.history : [];
    ring.forEach(function(pt) {
      var ts = Number(pt && pt.ts);
      if (!isFinite(ts) || ts < sinceMs) return;
      out.push({
        ts: ts,
        operUp: pt.operUp !== undefined && pt.operUp !== null ? Number(pt.operUp) : 1,
        inBps: pt.inBps !== undefined && pt.inBps !== null ? Number(pt.inBps) : null,
        outBps: pt.outBps !== undefined && pt.outBps !== null ? Number(pt.outBps) : null,
        cpuPct: pt.cpu !== undefined && pt.cpu !== null ? Number(pt.cpu) : null,
        memPct: pt.mem !== undefined && pt.mem !== null ? Number(pt.mem) : null,
        tempC: pt.temp !== undefined && pt.temp !== null ? Number(pt.temp) : null,
        upPorts: pt.up !== undefined && pt.up !== null ? Number(pt.up) : null,
        downPorts: pt.down !== undefined && pt.down !== null ? Number(pt.down) : null
      });
    });
    return out;
  }

  try {
    var phCache = CacheService.getScriptCache();
    var phKey = "SNMP_PHIST_" + clean_(sw.SWITCH_ID) + "_" + clean_(portId);
    var arr = parseJsonSafe_(phCache.get(phKey) || "[]", []);
    if (Array.isArray(arr)) {
      arr.forEach(function(pt) {
        var ts = Number(pt && pt.ts);
        if (!isFinite(ts) || ts < sinceMs) return;
        out.push({
          ts: ts,
          operUp: pt.operUp !== undefined && pt.operUp !== null ? Number(pt.operUp) : null,
          inBps: pt.inBps !== undefined && pt.inBps !== null ? Number(pt.inBps) : null,
          outBps: pt.outBps !== undefined && pt.outBps !== null ? Number(pt.outBps) : null,
          rxDbm: pt.rxDbm !== undefined && pt.rxDbm !== null ? Number(pt.rxDbm) : null,
          txDbm: pt.txDbm !== undefined && pt.txDbm !== null ? Number(pt.txDbm) : null,
          errDelta: pt.errDelta !== undefined && pt.errDelta !== null ? Number(pt.errDelta) : 0
        });
      });
    }
  } catch (_e) {}
  return out;
}

function buildTelemetryHistoryResponse_(sw, port, swPorts, rawSamples, trapRows, rangeHours, sourceTag) {
  var nowMs = Date.now();
  var windowMs = rangeHours * 3600 * 1000;
  var sinceMs = nowMs - windowMs;
  var isPortMode = !!(port && clean_(port.PORT_ID));
  var tel = parseJsonSafe_(sw.SNMP_TELEMETRY_JSON, null) || {};
  var samples = Array.isArray(rawSamples) ? rawSamples.slice() : [];

  // Normalize & filter samples within window
  samples = samples.map(function(s) {
    var ts = Number(s.ts || s.sampledAtMs || s.SAMPLED_AT_MS || 0);
    if (!isFinite(ts) || ts <= 0) return null;
    var numOrNull = function(v) { return (v !== undefined && v !== null && v !== "" && isFinite(Number(v))) ? Number(v) : null; };
    return {
      ts: ts,
      operUp: numOrNull(s.operUp !== undefined ? s.operUp : s.OPER_UP),
      inBps: numOrNull(s.inBps !== undefined ? s.inBps : s.IN_BPS),
      outBps: numOrNull(s.outBps !== undefined ? s.outBps : s.OUT_BPS),
      rxDbm: numOrNull(s.rxDbm !== undefined ? s.rxDbm : s.RX_DBM),
      txDbm: numOrNull(s.txDbm !== undefined ? s.txDbm : s.TX_DBM),
      errDelta: numOrNull(s.errDelta !== undefined ? s.errDelta : s.ERR_DELTA),
      cpuPct: numOrNull(s.cpuPct !== undefined ? s.cpuPct : s.CPU_PCT),
      memPct: numOrNull(s.memPct !== undefined ? s.memPct : s.MEM_PCT),
      tempC: numOrNull(s.tempC !== undefined ? s.tempC : s.TEMP_C),
      upPorts: numOrNull(s.upPorts !== undefined ? s.upPorts : s.UP_PORTS),
      downPorts: numOrNull(s.downPorts !== undefined ? s.downPorts : s.DOWN_PORTS)
    };
  }).filter(function(s) {
    return s && s.ts >= sinceMs && s.ts <= (nowMs + 60000);
  });

  // Merge latest live snapshot if newer by > 30s so freshly polled switches always display current values
  var telUpdatedMs = tel.updatedAt ? Date.parse(tel.updatedAt) : NaN;
  if (!isNaN(telUpdatedMs) && telUpdatedMs >= sinceMs) {
    var latestTs = samples.length ? samples[samples.length - 1].ts : 0;
    if (!latestTs || (telUpdatedMs - latestTs) > 30000) {
      if (isPortMode) {
        var pm = (tel.ports && tel.ports[clean_(port.PORT_ID)]) ? tel.ports[clean_(port.PORT_ID)] : null;
        if (pm) {
          samples.push({
            ts: telUpdatedMs,
            operUp: clean_(port.OPERATIONAL_STATUS).toLowerCase() === "up" ? 1 : 0,
            inBps: (pm.inBps !== undefined && pm.inBps !== null) ? Number(pm.inBps) : null,
            outBps: (pm.outBps !== undefined && pm.outBps !== null) ? Number(pm.outBps) : null,
            rxDbm: (pm.rxDbm !== undefined && pm.rxDbm !== null) ? Number(pm.rxDbm) : null,
            txDbm: (pm.txDbm !== undefined && pm.txDbm !== null) ? Number(pm.txDbm) : null,
            errDelta: (pm.errDelta !== undefined && pm.errDelta !== null) ? Number(pm.errDelta) : 0,
            cpuPct: null, memPct: null, tempC: null, upPorts: null, downPorts: null
          });
        }
      } else {
        var liveUp = 0;
        var liveDown = 0;
        var liveIn = 0;
        var liveOut = 0;
        (swPorts || []).forEach(function(p) {
          if (isBondingPortRow_(p)) return;
          if (clean_(p.OPERATIONAL_STATUS).toLowerCase() === "up") liveUp++;
          else liveDown++;
          var m = (tel.ports && tel.ports[clean_(p.PORT_ID)]) ? tel.ports[clean_(p.PORT_ID)] : null;
          if (m && m.inBps) liveIn += Number(m.inBps) || 0;
          if (m && m.outBps) liveOut += Number(m.outBps) || 0;
        });
        samples.push({
          ts: telUpdatedMs,
          operUp: clean_(sw.LAST_TRAP_TYPE) === "SNMP Disconnected" ? 0 : 1,
          inBps: liveIn,
          outBps: liveOut,
          rxDbm: null, txDbm: null, errDelta: null,
          cpuPct: (tel.cpuPct !== undefined && tel.cpuPct !== null) ? Number(tel.cpuPct) : null,
          memPct: (tel.memPct !== undefined && tel.memPct !== null) ? Number(tel.memPct) : null,
          tempC: (tel.tempC !== undefined && tel.tempC !== null) ? Number(tel.tempC) : null,
          upPorts: liveUp,
          downPorts: liveDown
        });
      }
    }
  }

  samples.sort(function(a, b) { return a.ts - b.ts; });

  // Correlate SNMP_TRAPS events in window
  var targetSwId = clean_(sw.SWITCH_ID);
  var targetPortId = isPortMode ? clean_(port.PORT_ID) : "";
  var targetPortName = isPortMode ? clean_(port.PORT_NAME).toLowerCase() : "";
  var events = (trapRows || []).filter(function(t) {
    if (clean_(t.SWITCH_ID) !== targetSwId) return false;
    var evMs = Date.parse(t.RECEIVED_AT || "");
    if (isNaN(evMs) || evMs < sinceMs) return false;
    if (isPortMode) {
      var tpId = clean_(t.PORT_ID);
      var tpName = clean_(t.PORT_NAME).toLowerCase();
      var tt = clean_(t.TRAP_TYPE);
      if (tt === "snmpDown" || tt === "snmpUp" || tt === "switchReboot") return true;
      return (tpId && tpId === targetPortId) || (tpName && tpName === targetPortName);
    }
    return true;
  }).map(function(t) {
    return {
      trapId: clean_(t.TRAP_ID),
      receivedAt: clean_(t.RECEIVED_AT),
      ts: Date.parse(t.RECEIVED_AT || "") || 0,
      trapType: clean_(t.TRAP_TYPE),
      severity: clean_(t.SEVERITY) || "Info",
      portId: clean_(t.PORT_ID),
      portName: clean_(t.PORT_NAME),
      prevStatus: clean_(t.PREV_PORT_STATUS),
      newStatus: clean_(t.NEW_PORT_STATUS),
      summary: clean_(t.SUMMARY)
    };
  }).sort(function(a, b) { return b.ts - a.ts; });

  // Compute summary stats across raw samples before downsampling
  var inSum = 0, inCnt = 0, peakIn = 0;
  var outSum = 0, outCnt = 0, peakOut = 0;
  var rxSum = 0, rxCnt = 0, minRx = null, maxRx = null, latestRx = null, latestTx = null;
  var totalErrDelta = 0;
  var cpuSum = 0, cpuCnt = 0, peakCpu = null;
  var memSum = 0, memCnt = 0;
  var tempSum = 0, tempCnt = 0, peakTemp = null;
  var upSampleCnt = 0, statusSampleCnt = 0;

  samples.forEach(function(s) {
    if (s.inBps !== null) { inSum += s.inBps; inCnt++; if (s.inBps > peakIn) peakIn = s.inBps; }
    if (s.outBps !== null) { outSum += s.outBps; outCnt++; if (s.outBps > peakOut) peakOut = s.outBps; }
    if (s.rxDbm !== null) {
      rxSum += s.rxDbm; rxCnt++;
      if (minRx === null || s.rxDbm < minRx) minRx = s.rxDbm;
      if (maxRx === null || s.rxDbm > maxRx) maxRx = s.rxDbm;
      latestRx = s.rxDbm;
    }
    if (s.txDbm !== null) latestTx = s.txDbm;
    if (s.errDelta !== null && s.errDelta > 0) totalErrDelta += s.errDelta;
    if (s.cpuPct !== null) { cpuSum += s.cpuPct; cpuCnt++; if (peakCpu === null || s.cpuPct > peakCpu) peakCpu = s.cpuPct; }
    if (s.memPct !== null) { memSum += s.memPct; memCnt++; }
    if (s.tempC !== null) { tempSum += s.tempC; tempCnt++; if (peakTemp === null || s.tempC > peakTemp) peakTemp = s.tempC; }
    if (s.operUp !== null) {
      statusSampleCnt++;
      if (s.operUp >= 1) upSampleCnt++;
    }
  });

  // Compute outage & flap counts + SLA Uptime %
  var outageCount = 0;
  var flapCount = 0;
  var downEventsAsc = events.slice().reverse();
  var trapDownMs = 0;
  var openDownStartMs = null;
  downEventsAsc.forEach(function(ev) {
    var tt = ev.trapType;
    if (isPortMode) {
      if (tt === "linkDown") {
        outageCount++;
        flapCount++;
        if (openDownStartMs === null) openDownStartMs = ev.ts;
      } else if (tt === "linkUp") {
        flapCount++;
        if (openDownStartMs !== null) {
          trapDownMs += Math.max(0, ev.ts - openDownStartMs);
          openDownStartMs = null;
        }
      }
    } else {
      if (tt === "snmpDown" || tt === "switchReboot") {
        outageCount++;
        if (tt === "snmpDown" && openDownStartMs === null) openDownStartMs = ev.ts;
      } else if (tt === "snmpUp") {
        if (openDownStartMs !== null) {
          trapDownMs += Math.max(0, ev.ts - openDownStartMs);
          openDownStartMs = null;
        }
      } else if (tt === "linkDown" || tt === "linkUp") {
        flapCount++;
      }
    }
  });
  var curStatusStr = isPortMode
    ? clean_(port.OPERATIONAL_STATUS)
    : (clean_(sw.LAST_TRAP_TYPE) === "SNMP Disconnected" ? "Disconnected" : "Connected");
  var isCurrentlyDown = isPortMode
    ? ["down", "inactive", "faulty"].indexOf(curStatusStr.toLowerCase()) !== -1
    : (curStatusStr === "Disconnected");
  if (openDownStartMs !== null && isCurrentlyDown) {
    trapDownMs += Math.max(0, nowMs - openDownStartMs);
  }

  var uptimePct = null;
  var downtimeMinutes = 0;
  var effectiveSpanMs = samples.length >= 2
    ? Math.max(60000, Math.min(windowMs, Math.max(samples[samples.length - 1].ts - samples[0].ts, 300000)))
    : windowMs;
  if (statusSampleCnt > 0) {
    var sampleUptimePct = (upSampleCnt / statusSampleCnt) * 100;
    var sampleDownMin = ((statusSampleCnt - upSampleCnt) / statusSampleCnt) * (effectiveSpanMs / 60000);
    var trapDownMin = Math.min(windowMs / 60000, trapDownMs / 60000);
    downtimeMinutes = Math.round(Math.max(sampleDownMin, trapDownMin) * 10) / 10;
    var trapUptimePct = Math.max(0, 100 - ((trapDownMin / (windowMs / 60000)) * 100));
    uptimePct = Math.round(Math.min(sampleUptimePct, trapUptimePct) * 100) / 100;
  } else if (trapDownMs > 0) {
    downtimeMinutes = Math.round((trapDownMs / 60000) * 10) / 10;
    uptimePct = Math.round(Math.max(0, 100 - ((trapDownMs / windowMs) * 100)) * 100) / 100;
  } else if (curStatusStr) {
    uptimePct = isCurrentlyDown ? 0 : 100;
    downtimeMinutes = isCurrentlyDown ? Math.round(windowMs / 60000) : 0;
  }

  // Downsample only when > 120 raw samples so charts stay ultra-responsive while keeping exact peaks
  var maxPoints = 120;
  var points = [];
  if (samples.length <= maxPoints) {
    points = samples.map(function(s) {
      return {
        ts: s.ts,
        iso: new Date(s.ts).toISOString(),
        operUp: s.operUp,
        inBps: s.inBps,
        peakInBps: s.inBps,
        outBps: s.outBps,
        peakOutBps: s.outBps,
        rxDbm: s.rxDbm !== null ? Math.round(s.rxDbm * 100) / 100 : null,
        txDbm: s.txDbm !== null ? Math.round(s.txDbm * 100) / 100 : null,
        errDelta: s.errDelta !== null ? s.errDelta : 0,
        cpuPct: s.cpuPct !== null ? Math.round(s.cpuPct * 10) / 10 : null,
        memPct: s.memPct !== null ? Math.round(s.memPct * 10) / 10 : null,
        tempC: s.tempC !== null ? Math.round(s.tempC * 10) / 10 : null,
        upPorts: s.upPorts,
        downPorts: s.downPorts
      };
    });
  } else {
    var bucketMs = Math.max(60000, Math.ceil(windowMs / maxPoints));
    var bMap = {};
    var bOrder = [];
    samples.forEach(function(s) {
      var bk = Math.floor(s.ts / bucketMs) * bucketMs;
      if (!bMap[bk]) {
        bMap[bk] = {
          ts: bk, cnt: 0, upCnt: 0, stCnt: 0,
          inSum: 0, inCnt: 0, inMax: 0,
          outSum: 0, outCnt: 0, outMax: 0,
          rxSum: 0, rxCnt: 0, txSum: 0, txCnt: 0,
          errSum: 0,
          cpuSum: 0, cpuCnt: 0, memSum: 0, memCnt: 0, tempSum: 0, tempCnt: 0,
          upPorts: null, downPorts: null
        };
        bOrder.push(bk);
      }
      var b = bMap[bk];
      b.cnt++;
      if (s.operUp !== null) { b.stCnt++; if (s.operUp >= 1) b.upCnt++; }
      if (s.inBps !== null) { b.inSum += s.inBps; b.inCnt++; if (s.inBps > b.inMax) b.inMax = s.inBps; }
      if (s.outBps !== null) { b.outSum += s.outBps; b.outCnt++; if (s.outBps > b.outMax) b.outMax = s.outBps; }
      if (s.rxDbm !== null) { b.rxSum += s.rxDbm; b.rxCnt++; }
      if (s.txDbm !== null) { b.txSum += s.txDbm; b.txCnt++; }
      if (s.errDelta !== null && s.errDelta > 0) b.errSum += s.errDelta;
      if (s.cpuPct !== null) { b.cpuSum += s.cpuPct; b.cpuCnt++; }
      if (s.memPct !== null) { b.memSum += s.memPct; b.memCnt++; }
      if (s.tempC !== null) { b.tempSum += s.tempC; b.tempCnt++; }
      if (s.upPorts !== null) b.upPorts = s.upPorts;
      if (s.downPorts !== null) b.downPorts = s.downPorts;
    });
    points = bOrder.map(function(bk) {
      var b = bMap[bk];
      return {
        ts: b.ts,
        iso: new Date(b.ts).toISOString(),
        operUp: b.stCnt ? (b.upCnt === b.stCnt ? 1 : (b.upCnt === 0 ? 0 : Math.round((b.upCnt / b.stCnt) * 100) / 100)) : null,
        inBps: b.inCnt ? Math.round(b.inSum / b.inCnt) : null,
        peakInBps: b.inCnt ? Math.round(b.inMax) : null,
        outBps: b.outCnt ? Math.round(b.outSum / b.outCnt) : null,
        peakOutBps: b.outCnt ? Math.round(b.outMax) : null,
        rxDbm: b.rxCnt ? Math.round((b.rxSum / b.rxCnt) * 100) / 100 : null,
        txDbm: b.txCnt ? Math.round((b.txSum / b.txCnt) * 100) / 100 : null,
        errDelta: b.errSum,
        cpuPct: b.cpuCnt ? Math.round((b.cpuSum / b.cpuCnt) * 10) / 10 : null,
        memPct: b.memCnt ? Math.round((b.memSum / b.memCnt) * 10) / 10 : null,
        tempC: b.tempCnt ? Math.round((b.tempSum / b.tempCnt) * 10) / 10 : null,
        upPorts: b.upPorts,
        downPorts: b.downPorts
      };
    });
  }

  var latestPt = samples.length ? samples[samples.length - 1] : null;
  var portsSummary = (swPorts || []).map(function(p) {
    return {
      portId: clean_(p.PORT_ID),
      portName: clean_(p.PORT_NAME),
      portType: clean_(p.PORT_TYPE),
      operStatus: clean_(p.OPERATIONAL_STATUS),
      notes: clean_(p.NOTES)
    };
  });

  return {
    success: true,
    mode: isPortMode ? "port" : "switch",
    source: sourceTag || "ring_buffer",
    rangeHours: rangeHours,
    rangeLabel: rangeHours <= 6 ? "6 Jam" : (rangeHours <= 24 ? "24 Jam" : "7 Hari"),
    generatedAt: new Date(nowMs).toISOString(),
    switchInfo: {
      switchId: clean_(sw.SWITCH_ID),
      hostname: clean_(sw.HOSTNAME),
      vendor: clean_(sw.VENDOR),
      model: clean_(sw.MODEL),
      snmpVersion: clean_(sw.SNMP_VERSION) || "v2c",
      status: clean_(sw.STATUS)
    },
    portInfo: isPortMode ? {
      portId: clean_(port.PORT_ID),
      portName: clean_(port.PORT_NAME),
      portType: clean_(port.PORT_TYPE),
      operStatus: clean_(port.OPERATIONAL_STATUS),
      notes: clean_(port.NOTES)
    } : null,
    sla: {
      uptimePct: uptimePct,
      downtimeMinutes: downtimeMinutes,
      outageCount: outageCount,
      flapCount: flapCount,
      currentStatus: curStatusStr,
      windowHours: rangeHours
    },
    stats: {
      sampleCount: samples.length,
      avgInBps: inCnt ? Math.round(inSum / inCnt) : null,
      peakInBps: inCnt ? Math.round(peakIn) : null,
      latestInBps: latestPt ? latestPt.inBps : null,
      avgOutBps: outCnt ? Math.round(outSum / outCnt) : null,
      peakOutBps: outCnt ? Math.round(peakOut) : null,
      latestOutBps: latestPt ? latestPt.outBps : null,
      minRxDbm: minRx !== null ? Math.round(minRx * 100) / 100 : null,
      maxRxDbm: maxRx !== null ? Math.round(maxRx * 100) / 100 : null,
      avgRxDbm: rxCnt ? Math.round((rxSum / rxCnt) * 100) / 100 : null,
      latestRxDbm: latestRx !== null ? Math.round(latestRx * 100) / 100 : null,
      latestTxDbm: latestTx !== null ? Math.round(latestTx * 100) / 100 : null,
      totalErrDelta: totalErrDelta,
      avgCpuPct: cpuCnt ? Math.round((cpuSum / cpuCnt) * 10) / 10 : null,
      peakCpuPct: peakCpu !== null ? Math.round(peakCpu * 10) / 10 : null,
      avgMemPct: memCnt ? Math.round((memSum / memCnt) * 10) / 10 : null,
      avgTempC: tempCnt ? Math.round((tempSum / tempCnt) * 10) / 10 : null,
      peakTempC: peakTemp !== null ? Math.round(peakTemp * 10) / 10 : null
    },
    points: points,
    events: events.slice(0, 60),
    ports: portsSummary
  };
}

function apiGetTelemetryHistoryWithSamples_(sessionToken, payload, externalSamples, sourceTag) {
  requireAuth_(sessionToken, "master:view");
  payload = payload || {};
  var swId = clean_(payload.switchId);
  var pId = clean_(payload.portId);
  if (!swId) throw new Error("Switch ID wajib diisi.");
  var sw = findById_(DB.SWITCH, "SWITCH_ID", swId);
  if (!sw) throw new Error("Switch tidak ditemukan.");
  var swPorts = readObjects_(DB.PORT).filter(function(p) { return clean_(p.SWITCH_ID) === swId; });
  var port = null;
  if (pId) {
    port = swPorts.find(function(p) { return clean_(p.PORT_ID) === pId; }) || null;
    if (!port) throw new Error("Port tidak ditemukan pada switch ini.");
  }
  var rangeHours = parseTelemetryRangeHours_(payload);
  var sinceMs = Date.now() - (rangeHours * 3600 * 1000);
  var samples = Array.isArray(externalSamples) && externalSamples.length > 0
    ? externalSamples
    : readLocalRingTelemetrySamples_(sw, pId, sinceMs);
  var traps = readObjects_(DB.SNMP_TRAPS);
  return buildTelemetryHistoryResponse_(sw, port, swPorts, samples, traps, rangeHours, Array.isArray(externalSamples) && externalSamples.length > 0 ? (sourceTag || "mysql_history") : "ring_buffer");
}

function apiGetTelemetryHistory(sessionToken, payload) {
  return apiGetTelemetryHistoryWithSamples_(sessionToken, payload, null, "ring_buffer");
}

function formatTelemetryHistoryCsv_(histRes) {
  var rows = histRes && Array.isArray(histRes.points) ? histRes.points : [];
  var isPort = histRes && histRes.mode === "port";
  var headers = isPort
    ? ["Timestamp_ISO", "Switch", "Port", "Oper_Up", "In_bps", "Peak_In_bps", "Out_bps", "Peak_Out_bps", "Rx_dBm", "Tx_dBm", "Err_Delta"]
    : ["Timestamp_ISO", "Switch", "Oper_Up", "Agg_In_bps", "Peak_In_bps", "Agg_Out_bps", "Peak_Out_bps", "CPU_Pct", "Mem_Pct", "Temp_C", "Up_Ports", "Down_Ports"];
  var esc = function(v) {
    var s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? ('"' + s.replace(/"/g, '""') + '"') : s;
  };
  var swName = (histRes && histRes.switchInfo && histRes.switchInfo.hostname) || "switch";
  var portName = (histRes && histRes.portInfo && histRes.portInfo.portName) || "";
  var lines = [headers.join(",")];
  rows.forEach(function(pt) {
    var vals = isPort
      ? [pt.iso, swName, portName, pt.operUp, pt.inBps, pt.peakInBps, pt.outBps, pt.peakOutBps, pt.rxDbm, pt.txDbm, pt.errDelta]
      : [pt.iso, swName, pt.operUp, pt.inBps, pt.peakInBps, pt.outBps, pt.peakOutBps, pt.cpuPct, pt.memPct, pt.tempC, pt.upPorts, pt.downPorts];
    lines.push(vals.map(esc).join(","));
  });
  var safeSlug = (swName + (portName ? "_" + portName : "")).replace(/[^a-zA-Z0-9_-]+/g, "_");
  return {
    success: true,
    filename: "WizeHub_Telemetry_" + safeSlug + "_" + (histRes.rangeHours || 24) + "h.csv",
    content: lines.join("\r\n"),
    rowCount: rows.length
  };
}

function apiExportTelemetryHistoryCsv(sessionToken, payload) {
  var hist = apiGetTelemetryHistory(sessionToken, payload);
  return formatTelemetryHistoryCsv_(hist);
}
