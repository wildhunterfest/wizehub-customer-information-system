/******************************************************
 * SWITCHSERVICE.JS
 * Pengelolaan MASTER_SWITCH, pembatasan Management IP,
 * dan impact check perubahan parent/status.
 ******************************************************/

function apiGetSwitchesByRack(sessionToken, rackId, includeInactive) {
  var auth = requireAuth_(sessionToken, "master:view");
  var targetRack = clean_(rackId);
  var rows = readObjects_(DB.SWITCH);
  if (targetRack) {
    rows = rows.filter(function(s) { return clean_(s.RACK_ID) === targetRack; });
  }
  if (!isTrue_(includeInactive)) {
    rows = rows.filter(function(s) { return clean_(s.STATUS).toLowerCase() === "active"; });
  }
  return rows.map(function(sw) {
    return maskSwitchForAuth_(auth, sw);
  });
}

function getSwitchImpact_(switchId) {
  var ports = readObjects_(DB.PORT).filter(function(p) {
    return clean_(p.SWITCH_ID) === clean_(switchId) && clean_(p.OPERATIONAL_STATUS).toLowerCase() !== "inactive";
  });
  var activeConns = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && clean_(c.SWITCH_ID) === clean_(switchId);
  });
  return {
    activePortCount: ports.length,
    activeConnectionCount: activeConns.length,
    customerIds: uniqueStrings_(activeConns.map(function(c) { return clean_(c.CUSTOMER_ID); }))
  };
}

function syncInterconnectionHierarchy_(actor, matchFn, newDcId, newRackId) {
  var allConns = readObjects_(DB.CONNECTIONS);
  var matching = allConns.filter(function(c) {
    return !isTrue_(c.IS_DELETED) && matchFn(c);
  });
  if (!matching.length) return { updatedCount: 0, customerIds: [] };

  var maps = buildMasterMaps_();
  var now = new Date();
  var dirty = [];
  var custIds = [];
  matching.forEach(function(c) {
    var dcId = newDcId !== undefined ? clean_(newDcId) : clean_(c.DATA_CENTER_ID);
    var rackId = newRackId !== undefined ? clean_(newRackId) : clean_(c.RACK_ID);
    var temp = Object.assign({}, c, { DATA_CENTER_ID: dcId, RACK_ID: rackId });
    var nextKet = buildKeteranganDataCenter_(temp, maps);
    if (clean_(c.DATA_CENTER_ID) !== dcId || clean_(c.RACK_ID) !== rackId || clean_(c.KETERANGAN_DATA_CENTER) !== nextKet) {
      c.DATA_CENTER_ID = dcId;
      c.RACK_ID = rackId;
      c.KETERANGAN_DATA_CENTER = nextKet;
      c.UPDATED_AT = now;
      c.UPDATED_BY = actor;
      if (c._row) dirty.push(c);
    }
    if (clean_(c.CUSTOMER_ID) && custIds.indexOf(clean_(c.CUSTOMER_ID)) === -1) {
      custIds.push(clean_(c.CUSTOMER_ID));
    }
  });
  if (dirty.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirty);
  return { updatedCount: dirty.length, customerIds: custIds };
}

function normalizeSnmpV3Payload_(rawV3, existingRawJson) {
  var prev = parseJsonSafe_(existingRawJson || "", {}) || {};
  if (!rawV3 || typeof rawV3 !== "object") {
    return Object.keys(prev).length ? prev : null;
  }
  var username = clean_(rawV3.username !== undefined ? rawV3.username : prev.username);
  var secRaw = clean_(rawV3.securityLevel || prev.securityLevel || "authPriv");
  var secLow = secRaw.toLowerCase();
  var securityLevel = secLow === "noauthnopriv"
    ? "noAuthNoPriv"
    : (secLow === "authnopriv" ? "authNoPriv" : "authPriv");

  var authProtoRaw = clean_(rawV3.authProtocol || prev.authProtocol || "SHA").toUpperCase();
  var authProtocol = (authProtoRaw === "MD5" || authProtoRaw === "SHA256" || authProtoRaw === "SHA-256")
    ? (authProtoRaw === "SHA-256" ? "SHA256" : authProtoRaw)
    : "SHA";

  var privProtoRaw = clean_(rawV3.privProtocol || prev.privProtocol || "AES").toUpperCase();
  var privProtocol = (privProtoRaw === "DES") ? "DES" : "AES";

  var authPassword = clean_(rawV3.authPassword);
  if (!authPassword && !isTrue_(rawV3.clearAuthPassword) && clean_(prev.authPassword)) {
    authPassword = clean_(prev.authPassword);
  }
  var privPassword = clean_(rawV3.privPassword);
  if (!privPassword && !isTrue_(rawV3.clearPrivPassword) && clean_(prev.privPassword)) {
    privPassword = clean_(prev.privPassword);
  }
  if (securityLevel === "noAuthNoPriv") {
    authPassword = "";
    privPassword = "";
  } else if (securityLevel === "authNoPriv") {
    privPassword = "";
  }

  var contextName = clean_(rawV3.contextName !== undefined ? rawV3.contextName : prev.contextName);
  if (!username) return null;
  return {
    username: username,
    securityLevel: securityLevel,
    authProtocol: securityLevel === "noAuthNoPriv" ? "" : authProtocol,
    authPassword: authPassword,
    privProtocol: securityLevel === "authPriv" ? privProtocol : "",
    privPassword: privPassword,
    contextName: contextName
  };
}

function validateSnmpV3Config_(v3Obj) {
  if (!v3Obj || !clean_(v3Obj.username)) {
    throw new Error("SNMP v3 membutuhkan Username USM.");
  }
  if (v3Obj.securityLevel === "authNoPriv" || v3Obj.securityLevel === "authPriv") {
    if (!clean_(v3Obj.authPassword) || clean_(v3Obj.authPassword).length < 8) {
      throw new Error("SNMP v3 (" + v3Obj.securityLevel + ") membutuhkan Auth Password minimal 8 karakter (standar RFC 3414).");
    }
  }
  if (v3Obj.securityLevel === "authPriv") {
    if (!clean_(v3Obj.privPassword) || clean_(v3Obj.privPassword).length < 8) {
      throw new Error("SNMP v3 (authPriv) membutuhkan Privacy Password minimal 8 karakter (standar RFC 3414).");
    }
  }
}

function apiSaveSwitch(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var switchId = clean_(payload.switchId);
    var requestedDcId = clean_(payload.dcId);
    var rackId = clean_(payload.rackId);
    var newRackName = clean_(payload.newRackName);
    var hostname = clean_(payload.hostname);
    var vendor = clean_(payload.vendor);
    var model = clean_(payload.model);
    var mgmtIp = clean_(payload.managementIp);
    var supportsHybrid = payload.supportsHybrid === undefined ? true : isTrue_(payload.supportsHybrid);
    var hasSnmpEnabled = payload.snmpEnabled !== undefined;
    var snmpEnabled = hasSnmpEnabled ? isTrue_(payload.snmpEnabled) : true;
    var hasSnmpVersion = payload.snmpVersion !== undefined;
    var rawSnmpVer = clean_(payload.snmpVersion).toLowerCase();
    var snmpVersion = (rawSnmpVer === "v1" || rawSnmpVer === "1")
      ? "v1"
      : ((rawSnmpVer === "v3" || rawSnmpVer === "3") ? "v3" : (rawSnmpVer === "auto" ? "auto" : "v2c"));
    var hasSnmpCommunity = payload.snmpCommunity !== undefined;
    var snmpCommunity = clean_(payload.snmpCommunity);
    var hasSnmpV3 = payload.snmpV3 !== undefined && payload.snmpV3 !== null;
    var status = clean_(payload.status) || "Active";
    var confirmImpact = isTrue_(payload.confirmImpact);

    var rack = null;
    var targetDcId = "";
    var targetDc = null;
    var allRacks = readObjects_(DB.RACK);

    if (rackId) {
      rack = allRacks.find(function(r) { return clean_(r.RACK_ID) === rackId; }) || null;
      if (!rack) throw new Error("Rack tidak ditemukan.");
      targetDcId = clean_(rack.DC_ID);
      if (requestedDcId && targetDcId !== requestedDcId) {
        throw new Error("Rack terpilih tidak berada di Data Center yang dipilih.");
      }
      targetDc = findById_(DB.DC, "DC_ID", targetDcId);
    } else if (requestedDcId && newRackName) {
      targetDc = findById_(DB.DC, "DC_ID", requestedDcId);
      if (!targetDc) throw new Error("Data Center tidak ditemukan.");
      targetDcId = requestedDcId;
      rack = allRacks.find(function(r) {
        return clean_(r.DC_ID) === targetDcId && clean_(r.RACK_NAME).toLowerCase() === newRackName.toLowerCase();
      }) || null;
      if (rack) rackId = clean_(rack.RACK_ID);
    } else {
      throw new Error("Data Center dan Rack wajib dipilih.");
    }

    var targetRackLabel = rack ? rack.RACK_NAME : newRackName;
    if (mgmtIp && !isValidIpOrCidr_(mgmtIp)) {
      throw new Error("Format Management IP tidak valid (contoh: 10.10.1.5).");
    }
    var hasV3UserInput = hasSnmpV3 && typeof payload.snmpV3 === "object" && !!clean_(payload.snmpV3.username);
    if (!hostname && mgmtIp && (snmpCommunity || (snmpVersion === "v3" && hasV3UserInput))) {
      hostname = "SW-" + mgmtIp.split("/")[0].trim();
    }
    if (!hostname) throw new Error("Hostname switch wajib diisi (atau isi Management IP + kredensial SNMP).");

    var all = readObjects_(DB.SWITCH);
    var dup = all.find(function(s) {
      return clean_(s.HOSTNAME).toLowerCase() === hostname.toLowerCase() &&
        clean_(s.SWITCH_ID) !== switchId;
    });
    if (dup) throw new Error("Hostname switch '" + hostname + "' sudah digunakan oleh " + dup.SWITCH_ID + ".");

    var ensureTargetRack = function() {
      if (rack) return rack;
      var newRackId = generateSequentialId_("RCK", allRacks, "RACK_ID", 4);
      var newRackObj = {
        RACK_ID: newRackId,
        DC_ID: targetDcId,
        RACK_NAME: newRackName,
        LOCATION: (targetDc && clean_(targetDc.LOCATION)) ? targetDc.LOCATION : "",
        STATUS: "Active"
      };
      appendObject_(DB.RACK, newRackObj);
      logAction_(auth.actor, "CREATE", "MASTER_RACK", newRackId, "Menambahkan Rack " + newRackName + " di " + (targetDc ? targetDc.DC_CODE : targetDcId));
      rackId = newRackId;
      rack = newRackObj;
      return newRackObj;
    };

    if (switchId) {
      var existing = findById_(DB.SWITCH, "SWITCH_ID", switchId);
      if (!existing) throw new Error("Switch tidak ditemukan.");

      var oldRack = allRacks.find(function(r) { return clean_(r.RACK_ID) === clean_(existing.RACK_ID); }) || null;
      var oldDcId = oldRack ? clean_(oldRack.DC_ID) : "";
      var parentChanged = !rackId || clean_(existing.RACK_ID) !== rackId;
      var dcChanged = parentChanged && oldDcId !== targetDcId;
      var hostnameChanged = clean_(existing.HOSTNAME) !== hostname;
      var becomingInactive = clean_(existing.STATUS).toLowerCase() === "active" && status.toLowerCase() !== "active";
      var impact = getSwitchImpact_(switchId);

      if ((parentChanged || becomingInactive) && (impact.activePortCount > 0 || impact.activeConnectionCount > 0) && !confirmImpact) {
        var destText = (targetDc ? targetDc.DC_CODE : targetDcId) + " / " + targetRackLabel;
        return {
          requiresConfirmation: true,
          impact: impact,
          message: parentChanged
            ? ("Memindahkan Switch '" + hostname + "' ke " + destText + " berdampak pada " + impact.activePortCount + " port dan " + impact.activeConnectionCount + " interkoneksi pelanggan. Lokasi DC/Rack pada seluruh interkoneksi terkait akan ikut diperbarui otomatis. Lanjutkan?")
            : ("Perubahan Switch ini berdampak pada " + impact.activePortCount + " port dan " + impact.activeConnectionCount + " interkoneksi pelanggan. Lanjutkan?")
        };
      }

      var effectiveVer = hasSnmpVersion ? snmpVersion : (clean_(existing.SNMP_VERSION).toLowerCase() || "v2c");
      var nextV3Json = clean_(existing.SNMP_V3_CONFIG_JSON);
      var v3Changed = false;
      if (effectiveVer === "v3") {
        if (auth.permissions["sensitive:view_mgmt_ip"] && hasSnmpV3) {
          var normalizedV3 = normalizeSnmpV3Payload_(payload.snmpV3, existing.SNMP_V3_CONFIG_JSON);
          validateSnmpV3Config_(normalizedV3);
          var serializedV3 = JSON.stringify(normalizedV3);
          v3Changed = serializedV3 !== clean_(existing.SNMP_V3_CONFIG_JSON);
          nextV3Json = serializedV3;
        } else if (hasSnmpVersion && clean_(existing.SNMP_VERSION).toLowerCase() !== "v3") {
          var existingV3 = normalizeSnmpV3Payload_(null, existing.SNMP_V3_CONFIG_JSON);
          validateSnmpV3Config_(existingV3);
        }
      }

      ensureTargetRack();

      existing.RACK_ID = rackId;
      existing.HOSTNAME = hostname;
      existing.VENDOR = vendor;
      existing.MODEL = model;
      var ipChanged = false;
      var commChanged = false;
      var verChanged = false;
      if (auth.permissions["sensitive:view_mgmt_ip"] && mgmtIp !== "Restricted") {
        ipChanged = clean_(existing.MANAGEMENT_IP) !== mgmtIp;
        existing.MANAGEMENT_IP = mgmtIp;
      }
      if (hasSnmpVersion) {
        verChanged = clean_(existing.SNMP_VERSION || "v2c").toLowerCase() !== snmpVersion;
        existing.SNMP_VERSION = snmpVersion;
      } else if (!clean_(existing.SNMP_VERSION)) {
        existing.SNMP_VERSION = "v2c";
      }
      if (hasSnmpCommunity && auth.permissions["sensitive:view_mgmt_ip"] && snmpCommunity !== "Restricted") {
        commChanged = clean_(existing.SNMP_COMMUNITY) !== snmpCommunity;
        existing.SNMP_COMMUNITY = snmpCommunity;
      }
      if (effectiveVer === "v3" && auth.permissions["sensitive:view_mgmt_ip"] && hasSnmpV3) {
        existing.SNMP_V3_CONFIG_JSON = nextV3Json;
      }
      if (hasSnmpEnabled) {
        existing.SNMP_ENABLED = snmpEnabled;
      } else if (effectiveVer === "v3") {
        existing.SNMP_ENABLED = !!clean_(existing.SNMP_V3_CONFIG_JSON);
      } else if (hasSnmpCommunity && auth.permissions["sensitive:view_mgmt_ip"] && snmpCommunity !== "Restricted") {
        existing.SNMP_ENABLED = !!snmpCommunity;
      }
      if (ipChanged || commChanged || verChanged || v3Changed) {
        existing.LAST_TRAP_AT = "";
        existing.LAST_TRAP_TYPE = "";
        existing.LAST_TRAP_SUMMARY = "";
        existing.SNMP_TELEMETRY_JSON = "{}";
      }
      existing.SUPPORTS_HYBRID = supportsHybrid;
      existing.STATUS = status;
      writeObject_(DB.SWITCH, existing._row, existing);
      logAction_(
        auth.actor,
        "UPDATE",
        "MASTER_SWITCH",
        switchId,
        "Memperbarui Switch " + hostname + " (" + (targetDc ? targetDc.DC_CODE : targetDcId) + " / " + rack.RACK_NAME + ", " + status + ")"
      );

      var touchedCustomerIds = impact.customerIds.slice();
      if (parentChanged || hostnameChanged) {
        var cascade = syncInterconnectionHierarchy_(
          auth.actor,
          function(c) { return clean_(c.SWITCH_ID) === switchId; },
          targetDcId,
          rackId
        );
        touchedCustomerIds = uniqueStrings_(touchedCustomerIds.concat(cascade.customerIds));
      }

      if ((parentChanged || hostnameChanged || becomingInactive) && touchedCustomerIds.length > 0) {
        touchedCustomerIds.forEach(function(cid) { validateCustomer_(cid); });
      }
      if (parentChanged || hostnameChanged || becomingInactive) {
        invalidateAllCaches_();
      }

      return {
        success: true,
        switchId: switchId,
        dcId: targetDcId,
        rackId: rackId,
        message: parentChanged
          ? ("Switch " + hostname + " berhasil dipindahkan ke " + (dcChanged ? (targetDc ? targetDc.DC_CODE : targetDcId) + " / " : "") + rack.RACK_NAME + ".")
          : "Switch berhasil diperbarui."
      };
    } else {
      var createdV3Json = "";
      if (snmpVersion === "v3") {
        var createdV3 = normalizeSnmpV3Payload_(payload.snmpV3, "");
        if (createdV3 || hasSnmpV3) {
          validateSnmpV3Config_(createdV3);
          createdV3Json = JSON.stringify(createdV3);
        }
      }
      ensureTargetRack();
      var newId = generateSequentialId_("SW", all, "SWITCH_ID", 4);
      var hasCreds = snmpVersion === "v3" ? !!createdV3Json : !!snmpCommunity;
      var createdSw = {
        SWITCH_ID: newId,
        RACK_ID: rackId,
        HOSTNAME: hostname,
        VENDOR: vendor,
        MODEL: model,
        MANAGEMENT_IP: mgmtIp,
        STATUS: status,
        SUPPORTS_HYBRID: supportsHybrid,
        SNMP_ENABLED: hasSnmpEnabled ? snmpEnabled : hasCreds,
        SNMP_VERSION: snmpVersion || "v2c",
        SNMP_COMMUNITY: snmpVersion === "v3" ? "" : snmpCommunity,
        LAST_TRAP_AT: "",
        LAST_TRAP_TYPE: "",
        LAST_TRAP_SUMMARY: "",
        SNMP_IFINDEX_MAP_JSON: "{}",
        SNMP_TELEMETRY_JSON: "{}",
        SNMP_V3_CONFIG_JSON: createdV3Json
      };
      appendObject_(DB.SWITCH, createdSw);
      logAction_(auth.actor, "CREATE", "MASTER_SWITCH", newId, "Menambahkan Switch " + hostname + " di Rack " + rack.RACK_NAME);

      var initPortCount = parseInt(payload.initialPortCount, 10) || 0;
      var autoSpec = detectSwitchPortSpec_(vendor, model, hostname);
      var finalPortCount = initPortCount > 0 ? initPortCount : (isTrue_(payload.autoDetectPorts) && autoSpec ? autoSpec.portCount : 0);
      var portsCreated = 0;
      if (finalPortCount > 0) {
        var resolvedUplink = payload.uplinkPortCount !== undefined && payload.uplinkPortCount !== ""
          ? (parseInt(payload.uplinkPortCount, 10) || 0)
          : 0;
        var matchedBanks = (Array.isArray(payload.portBanks) && payload.portBanks.length > 0)
          ? payload.portBanks
          : (autoSpec && autoSpec.portCount === finalPortCount ? autoSpec.banks : null);
        var genRes = generateSwitchPortsInternal_(auth, createdSw, {
          portCount: finalPortCount,
          prefix: payload.portPrefix || (autoSpec ? autoSpec.prefix : "Ethernet1/"),
          startNumber: payload.portStartNumber !== undefined && payload.portStartNumber !== "" ? payload.portStartNumber : (autoSpec ? autoSpec.startNumber : 1),
          portType: payload.portType || (autoSpec ? autoSpec.portType : "10G SFP+"),
          portBanks: matchedBanks,
          uplinkType: payload.uplinkType || "",
          assignmentPolicy: payload.portPolicy || "Dedicated",
          roleMode: payload.portRoleMode || (resolvedUplink > 0 ? "Mixed" : "Client"),
          uplinkCount: resolvedUplink,
          uplinkPolicy: payload.uplinkPolicy || "Trunk",
          uplinkTarget: payload.uplinkTarget || ""
        });
        portsCreated = genRes.createdCount;
      }

      return {
        success: true,
        switchId: newId,
        dcId: targetDcId,
        rackId: rackId,
        portsCreated: portsCreated,
        message: portsCreated > 0
          ? "Switch " + hostname + " berhasil ditambahkan beserta " + portsCreated + " port."
          : "Switch berhasil ditambahkan."
      };
    }
  });
}

function archiveConnectionsByPredicate_(actor, matchFn) {
  var allConns = readObjects_(DB.CONNECTIONS, true);
  var now = new Date();
  var dirty = [];
  var activeArchived = 0;
  var touchedCustIds = [];
  allConns.forEach(function(c) {
    if (!matchFn(c)) return;
    if (!isTrue_(c.IS_DELETED)) {
      c.IS_DELETED = true;
      c.UPDATED_AT = now;
      c.UPDATED_BY = actor;
      if (c._row) dirty.push(c);
      activeArchived++;
      if (clean_(c.CUSTOMER_ID) && touchedCustIds.indexOf(clean_(c.CUSTOMER_ID)) === -1) {
        touchedCustIds.push(clean_(c.CUSTOMER_ID));
      }
    }
  });
  if (dirty.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirty);
  return { archivedCount: activeArchived, customerIds: touchedCustIds };
}

function purgeSwitchesAndChildren_(actor, switchIdMap, connMatchFn) {
  var connRes = archiveConnectionsByPredicate_(actor, connMatchFn);
  var hasSwitches = Object.keys(switchIdMap || {}).length > 0;
  var deletedPorts = hasSwitches
    ? deleteRowsPermanentByPredicate_(DB.PORT, function(p) { return !!switchIdMap[clean_(p.SWITCH_ID)]; })
    : 0;
  var deletedVlans = hasSwitches
    ? deleteRowsPermanentByPredicate_(DB.VLAN, function(v) { return !!switchIdMap[clean_(v.SWITCH_ID)]; })
    : 0;
  var deletedSwitches = hasSwitches
    ? deleteRowsPermanentByPredicate_(DB.SWITCH, function(s) { return !!switchIdMap[clean_(s.SWITCH_ID)]; })
    : 0;
  return {
    archivedConnections: connRes.archivedCount,
    customerIds: connRes.customerIds,
    deletedPorts: deletedPorts,
    deletedVlans: deletedVlans,
    deletedSwitches: deletedSwitches
  };
}

function finalizeCascadeHierarchyDelete_(actor, custIds) {
  if (custIds && custIds.length > 0) {
    custIds.forEach(function(cid) { validateCustomer_(cid); });
    runBatchValidationNoLock_(actor, { skipNotifications: true });
  }
  invalidateAllCaches_();
}

function apiDeleteSwitch(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var isObj = payload && typeof payload === "object";
  var switchId = clean_(isObj ? payload.switchId : payload);
  var confirmCascade = isObj && isTrue_(payload.confirmCascade);
  if (!switchId) throw new Error("Switch wajib dipilih.");

  return withLock_(function() {
    var sw = findById_(DB.SWITCH, "SWITCH_ID", switchId);
    if (!sw) throw new Error("Switch tidak ditemukan.");

    var ports = readObjects_(DB.PORT, true).filter(function(p) { return clean_(p.SWITCH_ID) === switchId; });
    var vlans = readObjects_(DB.VLAN, true).filter(function(v) { return clean_(v.SWITCH_ID) === switchId; });
    var activeConns = readObjects_(DB.CONNECTIONS, true).filter(function(c) {
      return !isTrue_(c.IS_DELETED) && clean_(c.SWITCH_ID) === switchId;
    });

    if ((activeConns.length > 0 || ports.length > 0 || vlans.length > 0) && !confirmCascade) {
      return {
        requiresConfirmation: true,
        hasActiveConnections: activeConns.length > 0,
        impact: {
          portCount: ports.length,
          vlanCount: vlans.length,
          activeConnectionCount: activeConns.length
        },
        message: activeConns.length > 0
          ? ("Switch '" + sw.HOSTNAME + "' masih memiliki " + activeConns.length + " interkoneksi pelanggan aktif, " + ports.length + " port, dan " + vlans.length + " VLAN policy. Menghapus Switch akan mengarsipkan interkoneksi terkait dan menghapus seluruh Port & VLAN Policy secara permanen. Lanjutkan?")
          : ("Hapus permanen Switch '" + sw.HOSTNAME + "' beserta " + ports.length + " port dan " + vlans.length + " VLAN policy di dalamnya?")
      };
    }

    var swMap = {};
    swMap[switchId] = true;
    var purged = purgeSwitchesAndChildren_(auth.actor, swMap, function(c) {
      return clean_(c.SWITCH_ID) === switchId;
    });
    finalizeCascadeHierarchyDelete_(auth.actor, purged.customerIds);
    logAction_(
      auth.actor,
      "DELETE",
      "MASTER_SWITCH",
      switchId,
      "Menghapus Switch " + sw.HOSTNAME + " (" + purged.deletedPorts + " port, " + purged.deletedVlans + " VLAN, " + purged.archivedConnections + " interkoneksi diarsipkan)"
    );

    return {
      success: true,
      switchId: switchId,
      deletedSwitches: purged.deletedSwitches,
      deletedPorts: purged.deletedPorts,
      deletedVlans: purged.deletedVlans,
      archivedConnections: purged.archivedConnections,
      message: "Switch " + sw.HOSTNAME + " berhasil dihapus" +
        ((purged.deletedPorts || purged.deletedVlans || purged.archivedConnections)
          ? (" (" + purged.deletedPorts + " port, " + purged.deletedVlans + " VLAN" + (purged.archivedConnections ? (", " + purged.archivedConnections + " interkoneksi diarsipkan") : "") + ").")
          : ".")
    };
  });
}
