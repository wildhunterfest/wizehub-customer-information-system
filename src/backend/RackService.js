/******************************************************
 * RACKSERVICE.JS
 * Pengelolaan MASTER_RACK, katalog spesifikasi Rack/DC,
 * dan impact check perubahan parent.
 ******************************************************/

var RACK_MASTER_SEED_VERSION = "2026-12-04-v1";

var RACK_SPEC_FIELD_PAIRS_ = [
  ["rackType", "RACK_TYPE"],
  ["rackSize", "RACK_SIZE"],
  ["powerCapacity", "POWER_CAPACITY"],
  ["weightRack", "WEIGHT_RACK"],
  ["weightMax", "WEIGHT_MAX"],
  ["typeMmr", "TYPE_MMR"],
  ["tenant", "TENANT"],
  ["notes", "NOTES"]
];

function extractRackSpecFields_(payload, existing) {
  var out = {};
  RACK_SPEC_FIELD_PAIRS_.forEach(function(pair) {
    var pKey = pair[0];
    var col = pair[1];
    if (payload && payload[pKey] !== undefined) {
      out[col] = clean_(payload[pKey]);
    } else if (existing) {
      out[col] = clean_(existing[col]);
    } else {
      out[col] = "";
    }
  });
  return out;
}

function compactRackMasterKey_(val) {
  return clean_(val).toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function apiGetRacksByDataCenter(sessionToken, dcId, includeInactive) {
  requireAuth_(sessionToken, "master:view");
  var targetDc = clean_(dcId);
  var rows = readObjects_(DB.RACK);
  if (targetDc) {
    rows = rows.filter(function(r) { return clean_(r.DC_ID) === targetDc; });
  }
  if (!isTrue_(includeInactive)) {
    rows = rows.filter(function(r) { return clean_(r.STATUS).toLowerCase() === "active"; });
  }
  return rows.map(toClientObject_);
}

function getRackImpact_(rackId) {
  var switches = readObjects_(DB.SWITCH).filter(function(s) {
    return clean_(s.RACK_ID) === clean_(rackId) && clean_(s.STATUS).toLowerCase() === "active";
  });
  var activeConns = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && clean_(c.RACK_ID) === clean_(rackId);
  });
  return {
    activeSwitchCount: switches.length,
    activeConnectionCount: activeConns.length,
    customerIds: uniqueStrings_(activeConns.map(function(c) { return clean_(c.CUSTOMER_ID); }))
  };
}

function apiSaveRack(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var rackId = clean_(payload.rackId);
    var dcId = clean_(payload.dcId);
    var rackName = clean_(payload.rackName);
    var location = clean_(payload.location);
    var status = clean_(payload.status) || "Active";
    var confirmImpact = isTrue_(payload.confirmImpact);
    var specs = extractRackSpecFields_(payload, null);

    if (!dcId) throw new Error("Data Center wajib dipilih.");
    var dc = findById_(DB.DC, "DC_ID", dcId);
    if (!dc) throw new Error("Data Center tidak ditemukan.");
    if (!rackName) throw new Error("Nama/nomor Rack wajib diisi.");

    var all = readObjects_(DB.RACK);
    var dup = all.find(function(r) {
      return clean_(r.DC_ID) === dcId &&
        clean_(r.RACK_NAME).toLowerCase() === rackName.toLowerCase() &&
        clean_(r.RACK_ID) !== rackId;
    });
    if (dup) throw new Error("Rack '" + rackName + "' sudah ada di Data Center ini.");

    if (rackId) {
      var existing = findById_(DB.RACK, "RACK_ID", rackId);
      if (!existing) throw new Error("Rack tidak ditemukan.");

      var parentChanged = clean_(existing.DC_ID) !== dcId;
      var rackNameChanged = clean_(existing.RACK_NAME) !== rackName;
      var becomingInactive = clean_(existing.STATUS).toLowerCase() === "active" && status.toLowerCase() !== "active";
      var impact = getRackImpact_(rackId);

      if ((parentChanged || becomingInactive) && (impact.activeSwitchCount > 0 || impact.activeConnectionCount > 0) && !confirmImpact) {
        return {
          requiresConfirmation: true,
          impact: impact,
          message: "Perubahan Rack ini berdampak pada " + impact.activeSwitchCount + " switch aktif dan " + impact.activeConnectionCount + " interkoneksi pelanggan. Lanjutkan?"
        };
      }

      existing.DC_ID = dcId;
      existing.RACK_NAME = rackName;
      existing.LOCATION = location;
      existing.STATUS = status;
      var updatedSpecs = extractRackSpecFields_(payload, existing);
      Object.keys(updatedSpecs).forEach(function(col) {
        existing[col] = updatedSpecs[col];
      });
      writeObject_(DB.RACK, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "MASTER_RACK", rackId, "Memperbarui Rack " + rackName + " (DC: " + dc.DC_CODE + ", Status: " + status + ")");

      var touchedCids = impact.customerIds.slice();
      if (parentChanged || rackNameChanged) {
        var cascade = syncInterconnectionHierarchy_(
          auth.actor,
          function(c) { return clean_(c.RACK_ID) === rackId; },
          dcId,
          rackId
        );
        touchedCids = uniqueStrings_(touchedCids.concat(cascade.customerIds));
      }

      if ((parentChanged || rackNameChanged || becomingInactive) && touchedCids.length > 0) {
        touchedCids.forEach(function(cid) { validateCustomer_(cid); });
      }
      if (parentChanged || rackNameChanged || becomingInactive) {
        invalidateAllCaches_();
      }

      return { success: true, rackId: rackId, message: "Rack berhasil diperbarui." };
    } else {
      var newId = generateSequentialId_("RCK", all, "RACK_ID", 4);
      var newRackObj = {
        RACK_ID: newId,
        DC_ID: dcId,
        RACK_NAME: rackName,
        LOCATION: location,
        STATUS: status
      };
      Object.keys(specs).forEach(function(col) {
        newRackObj[col] = specs[col];
      });
      appendObject_(DB.RACK, newRackObj);
      logAction_(auth.actor, "CREATE", "MASTER_RACK", newId, "Menambahkan Rack " + rackName + " di " + dc.DC_CODE);
      return { success: true, rackId: newId, message: "Rack berhasil ditambahkan." };
    }
  });
}

function apiDeleteRack(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var isObj = payload && typeof payload === "object";
  var rackId = clean_(isObj ? payload.rackId : payload);
  var confirmCascade = isObj && isTrue_(payload.confirmCascade);
  if (!rackId) throw new Error("Rack wajib dipilih.");

  return withLock_(function() {
    var rack = findById_(DB.RACK, "RACK_ID", rackId);
    if (!rack) throw new Error("Rack tidak ditemukan.");

    var dc = findById_(DB.DC, "DC_ID", clean_(rack.DC_ID));
    var dcLabel = dc ? (dc.DC_CODE + " / ") : "";
    var switches = readObjects_(DB.SWITCH, true).filter(function(s) { return clean_(s.RACK_ID) === rackId; });
    var switchIds = {};
    switches.forEach(function(s) { switchIds[clean_(s.SWITCH_ID)] = true; });

    var portCount = readObjects_(DB.PORT, true).filter(function(p) { return !!switchIds[clean_(p.SWITCH_ID)]; }).length;
    var vlanCount = readObjects_(DB.VLAN, true).filter(function(v) { return !!switchIds[clean_(v.SWITCH_ID)]; }).length;
    var activeConns = readObjects_(DB.CONNECTIONS, true).filter(function(c) {
      return !isTrue_(c.IS_DELETED) && (clean_(c.RACK_ID) === rackId || !!switchIds[clean_(c.SWITCH_ID)]);
    });

    if ((switches.length > 0 || portCount > 0 || vlanCount > 0 || activeConns.length > 0) && !confirmCascade) {
      return {
        requiresConfirmation: true,
        hasActiveConnections: activeConns.length > 0,
        impact: {
          switchCount: switches.length,
          portCount: portCount,
          vlanCount: vlanCount,
          activeConnectionCount: activeConns.length
        },
        message: "Rack '" + dcLabel + rack.RACK_NAME + "' masih memiliki " +
          switches.length + " switch, " + portCount + " port, " + vlanCount + " VLAN policy, dan " +
          activeConns.length + " interkoneksi pelanggan aktif. Seluruh Switch, Port, & VLAN di dalam Rack ini akan dihapus permanen (dan interkoneksi diarsipkan). Lanjutkan?"
      };
    }

    var purged = purgeSwitchesAndChildren_(auth.actor, switchIds, function(c) {
      return clean_(c.RACK_ID) === rackId || !!switchIds[clean_(c.SWITCH_ID)];
    });
    var deletedRacks = deleteRowsPermanentByPredicate_(DB.RACK, function(r) { return clean_(r.RACK_ID) === rackId; });

    finalizeCascadeHierarchyDelete_(auth.actor, purged.customerIds);
    logAction_(
      auth.actor,
      "DELETE",
      "MASTER_RACK",
      rackId,
      "Menghapus Rack " + dcLabel + rack.RACK_NAME + " (" + purged.deletedSwitches + " switch, " + purged.deletedPorts + " port, " + purged.archivedConnections + " interkoneksi diarsipkan)"
    );

    return {
      success: true,
      rackId: rackId,
      dcId: clean_(rack.DC_ID),
      deletedRacks: deletedRacks,
      deletedSwitches: purged.deletedSwitches,
      deletedPorts: purged.deletedPorts,
      deletedVlans: purged.deletedVlans,
      archivedConnections: purged.archivedConnections,
      message: "Rack " + rack.RACK_NAME + " berhasil dihapus" +
        ((purged.deletedSwitches || purged.deletedPorts)
          ? (" (" + purged.deletedSwitches + " switch, " + purged.deletedPorts + " port" + (purged.archivedConnections ? (", " + purged.archivedConnections + " interkoneksi diarsipkan") : "") + ").")
          : ".")
    };
  });
}

function indexDcLookupMaps_(dcList, byId, byKey) {
  (dcList || []).forEach(function(d) {
    byId[clean_(d.DC_ID)] = d;
    if (clean_(d.DC_CODE)) byKey[compactRackMasterKey_(d.DC_CODE)] = d;
    if (clean_(d.DC_NAME)) byKey[compactRackMasterKey_(d.DC_NAME)] = d;
  });
}

function resolveCatalogTargetDc_(item, dcById, dcByKey) {
  if (!item) return null;
  if (clean_(item.dcId) && dcById[clean_(item.dcId)]) return dcById[clean_(item.dcId)];
  var candidates = [item.dcCode, item.dcName].concat(Array.isArray(item.aliases) ? item.aliases : []);
  for (var i = 0; i < candidates.length; i++) {
    var k = compactRackMasterKey_(candidates[i]);
    if (k && dcByKey[k]) return dcByKey[k];
  }
  return null;
}

function findMatchingRackInDc_(dcRacks, rackName, renameFromList) {
  var targetLower = clean_(rackName).toLowerCase();
  var targetCompact = compactRackMasterKey_(rackName);
  var exact = (dcRacks || []).find(function(r) {
    return clean_(r.RACK_NAME).toLowerCase() === targetLower ||
      (targetCompact && compactRackMasterKey_(r.RACK_NAME) === targetCompact);
  });
  if (exact) return { rack: exact, matchedAlias: false };

  var aliases = Array.isArray(renameFromList) ? renameFromList : [];
  for (var i = 0; i < aliases.length; i++) {
    var aLower = clean_(aliases[i]).toLowerCase();
    var aCompact = compactRackMasterKey_(aliases[i]);
    var hit = (dcRacks || []).find(function(r) {
      return clean_(r.RACK_NAME).toLowerCase() === aLower ||
        (aCompact && compactRackMasterKey_(r.RACK_NAME) === aCompact);
    });
    if (hit) return { rack: hit, matchedAlias: true };
  }
  return { rack: null, matchedAlias: false };
}

/**
 * Menyelaraskan katalog Master DC & Master Rack dari dataset lokal (tanpa menyentuh data klien).
 */
function syncRackMasterCatalogInternal_(actor, options) {
  options = options || {};
  var seed = (typeof getRackMasterCatalogSeed_ === "function") ? getRackMasterCatalogSeed_() : null;
  if (!seed || (!Array.isArray(seed.dataCenters) && !Array.isArray(seed.racks))) {
    return {
      success: true,
      skipped: true,
      dcsCreated: 0,
      dcsUpdated: 0,
      racksCreated: 0,
      racksUpdated: 0,
      racksRenamed: 0,
      message: "Katalog seed Master DC & Rack tidak tersedia pada lingkungan ini."
    };
  }

  ensureSheetHeaders_(getSheet_(DB.DC), HEADERS.MASTER_DC);
  ensureSheetHeaders_(getSheet_(DB.RACK), HEADERS.MASTER_RACK);

  var allDcs = readObjects_(DB.DC, true);
  var allRacks = readObjects_(DB.RACK, true);
  var dcById = {};
  var dcByKey = {};
  indexDcLookupMaps_(allDcs, dcById, dcByKey);

  var racksByDc = {};
  var maxRackNum = 0;
  allRacks.forEach(function(r) {
    var did = clean_(r.DC_ID);
    if (!racksByDc[did]) racksByDc[did] = [];
    racksByDc[did].push(r);
    var m = clean_(r.RACK_ID).match(/^RCK-(\d+)$/i);
    if (m) maxRackNum = Math.max(maxRackNum, parseInt(m[1], 10) || 0);
  });

  var newDcs = [];
  var dirtyDcMap = {};

  (seed.dataCenters || []).forEach(function(dcSeed) {
    var existing = resolveCatalogTargetDc_(dcSeed, dcById, dcByKey);
    var dcCode = clean_(dcSeed.dcCode).toUpperCase();
    var dcName = clean_(dcSeed.dcName) || dcCode;
    if (!dcCode) return;

    if (!existing) {
      var candidateId = clean_(dcSeed.dcId) || ("DC-" + dcCode.replace(/[^A-Z0-9]/g, ""));
      if (!candidateId || dcById[candidateId]) candidateId = generateId_("DC");
      var newDc = {
        DC_ID: candidateId,
        DC_CODE: dcCode,
        DC_NAME: dcName,
        LOCATION: clean_(dcSeed.location),
        STATUS: clean_(dcSeed.status) || "Active",
        NOTES: clean_(dcSeed.notes)
      };
      newDcs.push(newDc);
      dcById[newDc.DC_ID] = newDc;
      dcByKey[compactRackMasterKey_(newDc.DC_CODE)] = newDc;
      dcByKey[compactRackMasterKey_(newDc.DC_NAME)] = newDc;
    } else {
      var changedDc = false;
      if (!clean_(existing.LOCATION) && clean_(dcSeed.location)) {
        existing.LOCATION = clean_(dcSeed.location);
        changedDc = true;
      }
      if (!clean_(existing.NOTES) && clean_(dcSeed.notes)) {
        existing.NOTES = clean_(dcSeed.notes);
        changedDc = true;
      }
      if (changedDc && existing._row) dirtyDcMap[existing.DC_ID] = existing;
    }
    if (Array.isArray(dcSeed.aliases)) {
      var resolvedDc = existing || newDcs[newDcs.length - 1];
      dcSeed.aliases.forEach(function(al) {
        var ak = compactRackMasterKey_(al);
        if (ak && !dcByKey[ak] && resolvedDc) dcByKey[ak] = resolvedDc;
      });
    }
  });

  var newRacks = [];
  var dirtyRackMap = {};
  var renamedRackIds = {};
  var renamedCount = 0;

  (seed.racks || []).forEach(function(rkSeed) {
    var targetDc = resolveCatalogTargetDc_(rkSeed, dcById, dcByKey);
    var targetRackName = clean_(rkSeed.rackName);
    if (!targetDc || !targetRackName) return;

    var dcId = clean_(targetDc.DC_ID);
    if (!racksByDc[dcId]) racksByDc[dcId] = [];
    var match = findMatchingRackInDc_(racksByDc[dcId], targetRackName, rkSeed.renameFrom);

    if (match.rack) {
      var r = match.rack;
      var changed = false;

      if (match.matchedAlias && clean_(r.RACK_NAME).toLowerCase() !== targetRackName.toLowerCase()) {
        r.RACK_NAME = targetRackName;
        renamedRackIds[clean_(r.RACK_ID)] = true;
        renamedCount++;
        changed = true;
      }

      var curLoc = clean_(r.LOCATION);
      var replaceLocList = Array.isArray(rkSeed.replaceGenericLocations) ? rkSeed.replaceGenericLocations : [];
      var isGenericLoc = replaceLocList.some(function(g) {
        return curLoc.toLowerCase() === clean_(g).toLowerCase();
      });
      if (clean_(rkSeed.location) && (!curLoc || isGenericLoc) && curLoc !== clean_(rkSeed.location)) {
        r.LOCATION = clean_(rkSeed.location);
        changed = true;
      }

      RACK_SPEC_FIELD_PAIRS_.forEach(function(pair) {
        var pKey = pair[0];
        var col = pair[1];
        var incoming = clean_(rkSeed[pKey]);
        if (incoming && (!clean_(r[col]) || isTrue_(options.overwriteSpecs)) && clean_(r[col]) !== incoming) {
          r[col] = incoming;
          changed = true;
        }
      });

      if (changed && r._row) dirtyRackMap[r.RACK_ID] = r;
    } else {
      var nextNum = String(++maxRackNum);
      while (nextNum.length < 4) nextNum = "0" + nextNum;
      var createdSpecs = extractRackSpecFields_(rkSeed, null);
      var newRack = {
        RACK_ID: "RCK-" + nextNum,
        DC_ID: dcId,
        RACK_NAME: targetRackName,
        LOCATION: clean_(rkSeed.location),
        STATUS: clean_(rkSeed.status) || "Active"
      };
      Object.keys(createdSpecs).forEach(function(col) {
        newRack[col] = createdSpecs[col];
      });
      newRacks.push(newRack);
      racksByDc[dcId].push(newRack);
    }
  });

  if (newDcs.length > 0) appendObjectsBatch_(DB.DC, newDcs);
  var dirtyDcs = Object.keys(dirtyDcMap).map(function(k) { return dirtyDcMap[k]; });
  if (dirtyDcs.length > 0) writeObjectsBatch_(DB.DC, dirtyDcs);

  if (newRacks.length > 0) appendObjectsBatch_(DB.RACK, newRacks);
  var dirtyRacks = Object.keys(dirtyRackMap).map(function(k) { return dirtyRackMap[k]; });
  if (dirtyRacks.length > 0) writeObjectsBatch_(DB.RACK, dirtyRacks);

  if (Object.keys(renamedRackIds).length > 0) {
    var cascade = syncInterconnectionHierarchy_(actor, function(c) {
      return !!renamedRackIds[clean_(c.RACK_ID)];
    });
    if (cascade && Array.isArray(cascade.customerIds) && cascade.customerIds.length > 0) {
      cascade.customerIds.forEach(function(cid) { validateCustomer_(cid); });
    }
  }

  upsertSetting_("RACK_MASTER_SEED_IMPORTED", "true", actor);
  upsertSetting_("RACK_MASTER_SEED_VERSION", RACK_MASTER_SEED_VERSION, actor);
  invalidateAllCaches_();

  var msg = "Sinkronisasi Katalog Master DC & Rack selesai: +" +
    newDcs.length + " DC baru, +" +
    newRacks.length + " Rack baru, " +
    dirtyRacks.length + " Rack diperbarui" +
    (renamedCount > 0 ? (" (" + renamedCount + " di-rename)") : "") + ".";
  logAction_(actor, "SYNC", "MASTER_RACK", "CATALOG_SEED", msg);

  return {
    success: true,
    skipped: false,
    dcsCreated: newDcs.length,
    dcsUpdated: dirtyDcs.length,
    racksCreated: newRacks.length,
    racksUpdated: dirtyRacks.length,
    racksRenamed: renamedCount,
    message: msg
  };
}

function apiSyncRackMasterCatalog(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "master:manage");
  options = options || {};
  return withLock_(function() {
    if (!isTrue_(options.force)) {
      var settings = getSettingsMap_();
      if (isTrue_(settings.RACK_MASTER_SEED_IMPORTED) &&
          clean_(settings.RACK_MASTER_SEED_VERSION) === RACK_MASTER_SEED_VERSION) {
        return {
          success: true,
          skipped: true,
          dcsCreated: 0,
          dcsUpdated: 0,
          racksCreated: 0,
          racksUpdated: 0,
          racksRenamed: 0,
          message: "Katalog Master DC & Rack sudah disinkronkan sebelumnya."
        };
      }
    }
    return syncRackMasterCatalogInternal_(auth.actor, options);
  });
}
