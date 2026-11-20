/******************************************************
 * RACKSERVICE.JS
 * Pengelolaan MASTER_RACK dan impact check perubahan parent.
 ******************************************************/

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
      appendObject_(DB.RACK, {
        RACK_ID: newId,
        DC_ID: dcId,
        RACK_NAME: rackName,
        LOCATION: location,
        STATUS: status
      });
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
