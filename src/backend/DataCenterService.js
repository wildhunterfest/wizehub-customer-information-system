/******************************************************
 * DATACENTERSERVICE.JS
 * Pengelolaan MASTER_DC dan impact check perubahan.
 ******************************************************/

function apiGetDataCenters(sessionToken, includeInactive) {
  requireAuth_(sessionToken, "master:view");
  var rows = readObjects_(DB.DC);
  if (!isTrue_(includeInactive)) {
    rows = rows.filter(function(x) { return clean_(x.STATUS).toLowerCase() === "active"; });
  }
  return rows.map(toClientObject_);
}

function getDataCenterImpact_(dcId) {
  var racks = readObjects_(DB.RACK).filter(function(r) {
    return clean_(r.DC_ID) === clean_(dcId) && clean_(r.STATUS).toLowerCase() === "active";
  });
  var activeConns = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && clean_(c.DATA_CENTER_ID) === clean_(dcId);
  });
  return {
    activeRackCount: racks.length,
    activeConnectionCount: activeConns.length,
    customerIds: uniqueStrings_(activeConns.map(function(c) { return clean_(c.CUSTOMER_ID); }))
  };
}

function apiSaveDataCenter(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var dcId = clean_(payload.dcId);
    var dcCode = clean_(payload.dcCode).toUpperCase();
    var dcName = clean_(payload.dcName);
    var location = clean_(payload.location);
    var status = clean_(payload.status) || "Active";
    var notes = clean_(payload.notes);
    var confirmImpact = isTrue_(payload.confirmImpact);

    if (!dcCode) throw new Error("DC Code wajib diisi.");
    if (!dcName) throw new Error("Nama Data Center wajib diisi.");

    var all = readObjects_(DB.DC);
    var dup = all.find(function(x) {
      return clean_(x.DC_CODE).toUpperCase() === dcCode && clean_(x.DC_ID) !== dcId;
    });
    if (dup) throw new Error("DC Code '" + dcCode + "' sudah digunakan oleh " + dup.DC_ID + ".");

    if (dcId) {
      var existing = findById_(DB.DC, "DC_ID", dcId);
      if (!existing) throw new Error("Data Center tidak ditemukan.");

      var wasActive = clean_(existing.STATUS).toLowerCase() === "active";
      var becomingInactive = status.toLowerCase() !== "active";
      var impact = getDataCenterImpact_(dcId);

      if (wasActive && becomingInactive && (impact.activeRackCount > 0 || impact.activeConnectionCount > 0) && !confirmImpact) {
        return {
          requiresConfirmation: true,
          impact: impact,
          message: "Data Center ini memiliki " + impact.activeRackCount + " rack aktif dan " + impact.activeConnectionCount + " interkoneksi pelanggan. Lanjutkan menonaktifkan?"
        };
      }

      existing.DC_CODE = dcCode;
      existing.DC_NAME = dcName;
      existing.LOCATION = location;
      existing.STATUS = status;
      existing.NOTES = notes;
      writeObject_(DB.DC, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "MASTER_DC", dcId, "Memperbarui Data Center " + dcCode + " (" + status + ")");

      if (wasActive && becomingInactive && impact.customerIds.length > 0) {
        impact.customerIds.forEach(function(cid) { validateCustomer_(cid); });
      }

      return { success: true, dcId: dcId, message: "Data Center berhasil diperbarui." };
    } else {
      var newId = "DC-" + dcCode.replace(/[^A-Z0-9]/g, "");
      if (all.some(function(x) { return clean_(x.DC_ID) === newId; })) {
        newId = generateId_("DC");
      }
      appendObject_(DB.DC, {
        DC_ID: newId,
        DC_CODE: dcCode,
        DC_NAME: dcName,
        LOCATION: location,
        STATUS: status,
        NOTES: notes
      });
      logAction_(auth.actor, "CREATE", "MASTER_DC", newId, "Menambahkan Data Center " + dcCode + " - " + dcName);
      return { success: true, dcId: newId, message: "Data Center berhasil ditambahkan." };
    }
  });
}

function apiDeleteDataCenter(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var isObj = payload && typeof payload === "object";
  var dcId = clean_(isObj ? payload.dcId : payload);
  var confirmCascade = isObj && isTrue_(payload.confirmCascade);
  if (!dcId) throw new Error("Data Center wajib dipilih.");

  return withLock_(function() {
    var dc = findById_(DB.DC, "DC_ID", dcId);
    if (!dc) throw new Error("Data Center tidak ditemukan.");

    var racks = readObjects_(DB.RACK, true).filter(function(r) { return clean_(r.DC_ID) === dcId; });
    var rackIds = {};
    racks.forEach(function(r) { rackIds[clean_(r.RACK_ID)] = true; });

    var switches = readObjects_(DB.SWITCH, true).filter(function(s) { return !!rackIds[clean_(s.RACK_ID)]; });
    var switchIds = {};
    switches.forEach(function(s) { switchIds[clean_(s.SWITCH_ID)] = true; });

    var portCount = readObjects_(DB.PORT, true).filter(function(p) { return !!switchIds[clean_(p.SWITCH_ID)]; }).length;
    var vlanCount = readObjects_(DB.VLAN, true).filter(function(v) { return !!switchIds[clean_(v.SWITCH_ID)]; }).length;
    var activeConns = readObjects_(DB.CONNECTIONS, true).filter(function(c) {
      return !isTrue_(c.IS_DELETED) &&
        (clean_(c.DATA_CENTER_ID) === dcId || !!rackIds[clean_(c.RACK_ID)] || !!switchIds[clean_(c.SWITCH_ID)]);
    });

    if ((racks.length > 0 || switches.length > 0 || portCount > 0 || vlanCount > 0 || activeConns.length > 0) && !confirmCascade) {
      return {
        requiresConfirmation: true,
        hasActiveConnections: activeConns.length > 0,
        impact: {
          rackCount: racks.length,
          switchCount: switches.length,
          portCount: portCount,
          vlanCount: vlanCount,
          activeConnectionCount: activeConns.length
        },
        message: "Data Center '" + dc.DC_CODE + " — " + dc.DC_NAME + "' memiliki " +
          racks.length + " rack, " + switches.length + " switch, " + portCount + " port, " + vlanCount + " VLAN policy, dan " +
          activeConns.length + " interkoneksi pelanggan aktif. Seluruh Rack, Switch, Port, & VLAN di dalamnya akan dihapus permanen (dan interkoneksi diarsipkan). Lanjutkan?"
      };
    }

    var purged = purgeSwitchesAndChildren_(auth.actor, switchIds, function(c) {
      return clean_(c.DATA_CENTER_ID) === dcId || !!rackIds[clean_(c.RACK_ID)] || !!switchIds[clean_(c.SWITCH_ID)];
    });
    var deletedRacks = racks.length > 0
      ? deleteRowsPermanentByPredicate_(DB.RACK, function(r) { return clean_(r.DC_ID) === dcId; })
      : 0;
    var deletedDcs = deleteRowsPermanentByPredicate_(DB.DC, function(d) { return clean_(d.DC_ID) === dcId; });

    finalizeCascadeHierarchyDelete_(auth.actor, purged.customerIds);
    logAction_(
      auth.actor,
      "DELETE",
      "MASTER_DC",
      dcId,
      "Menghapus Data Center " + dc.DC_CODE + " (" + deletedRacks + " rack, " + purged.deletedSwitches + " switch, " + purged.deletedPorts + " port, " + purged.archivedConnections + " interkoneksi diarsipkan)"
    );

    return {
      success: true,
      dcId: dcId,
      deletedDataCenters: deletedDcs,
      deletedRacks: deletedRacks,
      deletedSwitches: purged.deletedSwitches,
      deletedPorts: purged.deletedPorts,
      deletedVlans: purged.deletedVlans,
      archivedConnections: purged.archivedConnections,
      message: "Data Center " + dc.DC_CODE + " berhasil dihapus" +
        ((deletedRacks || purged.deletedSwitches || purged.deletedPorts)
          ? (" (" + deletedRacks + " rack, " + purged.deletedSwitches + " switch, " + purged.deletedPorts + " port" + (purged.archivedConnections ? (", " + purged.archivedConnections + " interkoneksi diarsipkan") : "") + ").")
          : ".")
    };
  });
}

function uniqueStrings_(arr) {
  var seen = {};
  var out = [];
  (arr || []).forEach(function(item) {
    var val = clean_(item);
    if (val && !seen[val]) {
      seen[val] = true;
      out.push(val);
    }
  });
  return out;
}
