/******************************************************
 * INTERCONNECTIONSERVICE.JS
 * Manajemen interkoneksi Local Loop, dropdown bertingkat,
 * validasi hierarki, konflik port/VLAN, dan ringkasan DC.
 ******************************************************/

function buildMasterMaps_() {
  var dcs = readObjects_(DB.DC);
  var racks = readObjects_(DB.RACK);
  var switches = readObjects_(DB.SWITCH);
  var ports = readObjects_(DB.PORT);
  var vlans = readObjects_(DB.VLAN);

  var dcMap = {};
  dcs.forEach(function(x) { dcMap[clean_(x.DC_ID)] = x; });

  var rackMap = {};
  racks.forEach(function(x) { rackMap[clean_(x.RACK_ID)] = x; });

  var switchMap = {};
  switches.forEach(function(x) { switchMap[clean_(x.SWITCH_ID)] = x; });

  var portMap = {};
  ports.forEach(function(x) { portMap[clean_(x.PORT_ID)] = x; });

  var vlansBySwitch = {};
  vlans.forEach(function(x) {
    var swId = clean_(x.SWITCH_ID);
    if (!vlansBySwitch[swId]) vlansBySwitch[swId] = [];
    vlansBySwitch[swId].push(x);
  });

  return {
    dcMap: dcMap,
    rackMap: rackMap,
    switchMap: switchMap,
    portMap: portMap,
    vlansBySwitch: vlansBySwitch
  };
}

function buildKeteranganDataCenter_(conn, maps) {
  var dc = maps.dcMap[clean_(conn.DATA_CENTER_ID)];
  var rack = maps.rackMap[clean_(conn.RACK_ID)];
  var sw = maps.switchMap[clean_(conn.SWITCH_ID)];
  var port = maps.portMap[clean_(conn.PORT_ID)];

  var parts = [];
  parts.push(dc ? clean_(dc.DC_CODE || dc.DC_NAME) : clean_(conn.DATA_CENTER_ID));
  if (rack || conn.RACK_ID) parts.push(rack ? clean_(rack.RACK_NAME) : clean_(conn.RACK_ID));
  if (sw || conn.SWITCH_ID) parts.push(sw ? clean_(sw.HOSTNAME) : clean_(conn.SWITCH_ID));
  if (port || conn.PORT_ID) parts.push(port ? clean_(port.PORT_NAME) : clean_(conn.PORT_ID));

  var mode = clean_(conn.VLAN_MODE);
  var vlanSegment = formatVlanSummarySegment_(conn);
  if (vlanSegment) parts.push(vlanSegment);
  if (mode) parts.push(mode);

  return parts.filter(Boolean).join(" / ");
}

function evaluateInterconnection_(conn, maps, allConnections, settingsMap, excludeConnectionId) {
  var issues = [];
  var dcId = clean_(conn.DATA_CENTER_ID);
  var rackId = clean_(conn.RACK_ID);
  var switchId = clean_(conn.SWITCH_ID);
  var portId = clean_(conn.PORT_ID);
  var connStatus = clean_(conn.CONNECTION_STATUS) || "Active";

  function addIssue(field, message, category, severity) {
    issues.push({
      field: field,
      message: message,
      category: category, // 'MISSING' | 'INVALID'
      severity: severity || "High"
    });
  }

  if (!dcId) addIssue("DATA_CENTER_ID", "Data Center belum dipilih.", "MISSING", "High");
  if (!rackId) addIssue("RACK_ID", "Rack belum dipilih.", "MISSING", "High");
  if (!switchId) addIssue("SWITCH_ID", "Switch belum dipilih.", "MISSING", "High");
  if (!portId) addIssue("PORT_ID", "Port belum dipilih.", "MISSING", "High");

  var dc = dcId ? maps.dcMap[dcId] : null;
  var rack = rackId ? maps.rackMap[rackId] : null;
  var sw = switchId ? maps.switchMap[switchId] : null;
  var port = portId ? maps.portMap[portId] : null;

  if (dcId) {
    if (!dc) {
      addIssue("DATA_CENTER_ID", "Data Center tidak ditemukan pada master.", "INVALID", "High");
    } else if (clean_(dc.STATUS).toLowerCase() !== "active") {
      addIssue("DATA_CENTER_ID", "Data Center '" + dc.DC_CODE + "' berstatus " + dc.STATUS + ".", "INVALID", "High");
    }
  }

  if (rackId) {
    if (!rack) {
      addIssue("RACK_ID", "Rack tidak ditemukan pada master.", "INVALID", "High");
    } else {
      if (dcId && clean_(rack.DC_ID) !== dcId) {
        addIssue("RACK_ID", "Rack '" + rack.RACK_NAME + "' tidak berada di Data Center terpilih.", "INVALID", "High");
      }
      if (clean_(rack.STATUS).toLowerCase() !== "active") {
        addIssue("RACK_ID", "Rack '" + rack.RACK_NAME + "' berstatus " + rack.STATUS + ".", "INVALID", "High");
      }
    }
  }

  if (switchId) {
    if (!sw) {
      addIssue("SWITCH_ID", "Switch tidak ditemukan pada master.", "INVALID", "High");
    } else {
      if (rackId && clean_(sw.RACK_ID) !== rackId) {
        addIssue("SWITCH_ID", "Switch '" + sw.HOSTNAME + "' tidak berada pada Rack terpilih.", "INVALID", "High");
      }
      if (clean_(sw.STATUS).toLowerCase() !== "active") {
        addIssue("SWITCH_ID", "Switch '" + sw.HOSTNAME + "' berstatus " + sw.STATUS + ".", "INVALID", "High");
      }
    }
  }

  if (portId) {
    if (!port) {
      addIssue("PORT_ID", "Port tidak ditemukan pada master.", "INVALID", "High");
    } else {
      if (switchId && clean_(port.SWITCH_ID) !== switchId) {
        addIssue("PORT_ID", "Port '" + port.PORT_NAME + "' tidak dimiliki oleh Switch terpilih.", "INVALID", "High");
      }
      var opStatus = clean_(port.OPERATIONAL_STATUS).toLowerCase();
      if (["inactive", "down", "faulty"].indexOf(opStatus) !== -1 && connStatus.toLowerCase() === "active") {
        addIssue("PORT_ID", "Port '" + port.PORT_NAME + "' berstatus operasional " + port.OPERATIONAL_STATUS + ".", "INVALID", "High");
      }
      if (normalizePortRole_(port.PORT_ROLE) === "Uplink" && ["active", "pending"].indexOf(connStatus.toLowerCase()) !== -1) {
        var upTarget = clean_(port.UPLINK_TARGET);
        addIssue("PORT_ID", "Port '" + port.PORT_NAME + "' diklasifikasikan sebagai Port Uplink" + (upTarget ? " (" + upTarget + ")" : "") + ", pilih Port Arah Client.", "INVALID", "High");
      }
    }
  }

  // VLAN validation
  var switchPolicies = switchId ? (maps.vlansBySwitch[switchId] || []) : [];
  var vlanEval = validateVlanConfiguration_(conn, sw, switchPolicies, settingsMap);
  if (!vlanEval.valid) {
    vlanEval.errors.forEach(function(err) {
      var cat = err.message.indexOf("wajib") !== -1 ? "MISSING" : "INVALID";
      addIssue(err.field, err.message, cat, "High");
    });
  }

  // Port & VLAN Conflict check (for Active or Pending connections)
  if (port && ["active", "pending"].indexOf(connStatus.toLowerCase()) !== -1) {
    var peers = (allConnections || []).filter(function(x) {
      return !isTrue_(x.IS_DELETED) &&
        clean_(x.PORT_ID) === portId &&
        clean_(x.INTERCONNECTION_ID) !== clean_(excludeConnectionId) &&
        ["active", "pending"].indexOf(clean_(x.CONNECTION_STATUS).toLowerCase()) !== -1;
    });

    if (peers.length > 0) {
      var policy = clean_(port.ASSIGNMENT_POLICY).toUpperCase();
      var allowSharedSetting = !settingsMap || settingsMap.ALLOW_SHARED_TRUNK_PORT === undefined || isTrue_(settingsMap.ALLOW_SHARED_TRUNK_PORT);
      var isSharedCapable = (policy === "SHARED" || policy === "TRUNK") && allowSharedSetting;

      if (!isSharedCapable) {
        addIssue("PORT_ID", "Port '" + port.PORT_NAME + "' bersifat Dedicated dan sudah dialokasikan ke " + peers[0].INTERCONNECTION_ID + ".", "INVALID", "High");
      } else {
        var reqVlans = vlanEval.expandedVlans;
        peers.forEach(function(peer) {
          var peerVlans = getAllVlansFromConnection_(peer);
          var overlap = findOverlappingVlans_(reqVlans, peerVlans);
          if (overlap.length > 0) {
            addIssue(
              "ALLOWED_VLANS",
              "Konflik VLAN (" + overlap.join(", ") + ") pada port shared '" + port.PORT_NAME + "' dengan interkoneksi " + peer.INTERCONNECTION_ID + ".",
              "INVALID",
              "High"
            );
          }
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    hasInvalid: issues.some(function(i) { return i.category === "INVALID"; }),
    issues: issues,
    expandedVlans: vlanEval.expandedVlans
  };
}

function enrichConnectionRow_(conn, maps, customerMap) {
  var copy = toClientObject_(conn);
  var dc = maps.dcMap[clean_(conn.DATA_CENTER_ID)];
  var rack = maps.rackMap[clean_(conn.RACK_ID)];
  var sw = maps.switchMap[clean_(conn.SWITCH_ID)];
  var port = maps.portMap[clean_(conn.PORT_ID)];
  var cust = customerMap ? customerMap[clean_(conn.CUSTOMER_ID)] : null;

  copy.DC_CODE = dc ? clean_(dc.DC_CODE) : "";
  copy.DC_NAME = dc ? clean_(dc.DC_NAME) : "";
  copy.RACK_NAME = rack ? clean_(rack.RACK_NAME) : "";
  copy.SWITCH_HOSTNAME = sw ? clean_(sw.HOSTNAME) : "";
  copy.PORT_NAME = port ? clean_(port.PORT_NAME) : "";
  copy.PORT_POLICY = port ? clean_(port.ASSIGNMENT_POLICY) : "";
  copy.PORT_ROLE = port ? normalizePortRole_(port.PORT_ROLE) : "Client";
  copy.PORT_ROLE_LABEL = copy.PORT_ROLE === "Uplink" ? "Port Uplink" : "Port Arah Client";
  copy.CUSTOMER_NAME = cust ? clean_(cust.CUSTOMER_NAME) : "";
  copy.COMPANY_NAME = cust ? clean_(cust.COMPANY_NAME) : "";
  if (!copy.KETERANGAN_DATA_CENTER) {
    copy.KETERANGAN_DATA_CENTER = buildKeteranganDataCenter_(conn, maps);
  }
  return copy;
}

function apiGetMasterHierarchyBundle(sessionToken) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  var dcs = readObjects_(DB.DC).filter(function(x) { return clean_(x.STATUS).toLowerCase() === "active"; }).map(toClientObject_);
  var racks = readObjects_(DB.RACK).filter(function(x) { return clean_(x.STATUS).toLowerCase() === "active"; }).map(toClientObject_);
  var switches = readObjects_(DB.SWITCH)
    .filter(function(x) { return clean_(x.STATUS).toLowerCase() === "active"; })
    .map(function(sw) { return maskSwitchForAuth_(auth, sw); });
  var ports = apiGetPortsBySwitch(sessionToken, "", false);
  var vlans = readObjects_(DB.VLAN).filter(function(x) { return clean_(x.STATUS).toLowerCase() === "active"; }).map(toClientObject_);

  return {
    dataCenters: dcs,
    racks: racks,
    switches: switches,
    ports: ports,
    vlans: vlans
  };
}

function apiGetInterconnections(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  filters = filters || {};

  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var customerMap = {};
  customers.forEach(function(c) {
    if (canUserAccessCustomer_(auth, c)) {
      customerMap[clean_(c.CUSTOMER_ID)] = c;
    }
  });

  var maps = buildMasterMaps_();
  var conns = readObjects_(DB.CONNECTIONS).filter(function(x) {
    return !isTrue_(x.IS_DELETED) && !!customerMap[clean_(x.CUSTOMER_ID)];
  });

  if (clean_(filters.customerId)) {
    conns = conns.filter(function(x) { return clean_(x.CUSTOMER_ID) === clean_(filters.customerId); });
  }
  if (clean_(filters.dataCenterId)) {
    conns = conns.filter(function(x) { return clean_(x.DATA_CENTER_ID) === clean_(filters.dataCenterId); });
  }
  if (clean_(filters.status)) {
    conns = conns.filter(function(x) { return clean_(x.CONNECTION_STATUS) === clean_(filters.status); });
  }
  if (clean_(filters.vlanMode)) {
    conns = conns.filter(function(x) { return clean_(x.VLAN_MODE) === clean_(filters.vlanMode); });
  }

  var enriched = conns.map(function(c) {
    return enrichConnectionRow_(c, maps, customerMap);
  });

  if (clean_(filters.search)) {
    var q = clean_(filters.search).toLowerCase();
    enriched = enriched.filter(function(c) {
      return clean_(c.CUSTOMER_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.INTERCONNECTION_ID).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.KETERANGAN_DATA_CENTER).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.SWITCH_HOSTNAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.PORT_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.VLAN_ID).toLowerCase().indexOf(q) !== -1 ||
        clean_(c.ALLOWED_VLANS).toLowerCase().indexOf(q) !== -1;
    });
  }

  enriched.sort(function(a, b) {
    return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
  });

  return enriched;
}

function prepareClientPortForConnection_(data, maps) {
  var pid = clean_(data && data.portId);
  if (pid) return { portId: pid, pendingPortRow: null };

  var swId = clean_(data && data.switchId);
  var pName = clean_(data && data.portName);
  if (!swId || !pName) return { portId: "", pendingPortRow: null };

  var allPorts = readObjects_(DB.PORT);
  var existing = allPorts.find(function(p) {
    return clean_(p.SWITCH_ID) === swId && clean_(p.PORT_NAME).toLowerCase() === pName.toLowerCase();
  });
  if (existing) {
    return { portId: clean_(existing.PORT_ID), pendingPortRow: null };
  }

  var sw = maps.switchMap[swId];
  if (!sw) return { portId: "", pendingPortRow: null };

  var newId = generateSequentialId_("PRT", allPorts, "PORT_ID", 4);
  var pendingPortRow = {
    PORT_ID: newId,
    SWITCH_ID: swId,
    PORT_NAME: pName,
    PORT_TYPE: clean_(data.portType) || "10G SFP+",
    OPERATIONAL_STATUS: "Up",
    ASSIGNMENT_POLICY: clean_(data.portPolicy) || "Dedicated",
    ASSIGNMENT_STATUS: "Available",
    PORT_ROLE: "Client",
    UPLINK_TARGET: "",
    NOTES: "Dibuat langsung dari interkoneksi pelanggan"
  };
  maps.portMap[newId] = pendingPortRow;
  return { portId: newId, pendingPortRow: pendingPortRow };
}

function addInterconnectionInternal_(auth, data, allowIncompleteDraft) {
  var customerId = clean_(data.customerId);
  var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
  if (!customer || isTrue_(customer.IS_DELETED)) {
    throw new Error("Pelanggan tidak ditemukan.");
  }
  if (!canUserAccessCustomer_(auth, customer)) {
    throw new Error("Akses ditolak untuk pelanggan ini.");
  }

  var allConnections = readObjects_(DB.CONNECTIONS);
  var maps = buildMasterMaps_();
  var settingsMap = getSettingsMap_();
  var portRes = prepareClientPortForConnection_(data, maps);

  var connId = generateSequentialId_("CON", allConnections, "INTERCONNECTION_ID", 4);
  var conn = {
    INTERCONNECTION_ID: connId,
    CUSTOMER_ID: customerId,
    DATA_CENTER_ID: clean_(data.dataCenterId),
    RACK_ID: clean_(data.rackId),
    SWITCH_ID: clean_(data.switchId),
    PORT_ID: portRes.portId,
    VLAN_MODE: clean_(data.vlanMode),
    VLAN_ID: clean_(data.vlanId),
    NATIVE_VLAN: clean_(data.nativeVlan),
    ALLOWED_VLANS: clean_(data.allowedVlans),
    KETERANGAN_DATA_CENTER: clean_(data.dataCenterDescription),
    INTERCONNECTION_NOTES: clean_(data.notes),
    CONNECTION_STATUS: clean_(data.status) || "Active",
    CREATED_AT: new Date(),
    CREATED_BY: auth.actor,
    UPDATED_AT: "",
    UPDATED_BY: "",
    IS_DELETED: false
  };

  if (!conn.KETERANGAN_DATA_CENTER) {
    conn.KETERANGAN_DATA_CENTER = buildKeteranganDataCenter_(conn, maps);
  }

  var evalRes = evaluateInterconnection_(conn, maps, allConnections, settingsMap, null);
  if (evalRes.hasInvalid) {
    throw new Error(evalRes.issues.filter(function(i) { return i.category === "INVALID"; }).map(function(i) { return i.message; }).join(" | "));
  }
  if (!allowIncompleteDraft && !evalRes.valid) {
    throw new Error(evalRes.issues.map(function(i) { return i.message; }).join(" | "));
  }
  if (typeof getBookingConflictForVlanList_ === "function") {
    var bConflicts = getBookingConflictForVlanList_(evalRes.expandedVlans, customer, conn.DATA_CENTER_ID, conn.SWITCH_ID, maps);
    if (bConflicts.length > 0) {
      throw new Error("VLAN " + bConflicts[0].vlanId + " sedang dibooking untuk " + bConflicts[0].customerName + " (" + bConflicts[0].bookingId + "). Lepaskan booking terlebih dahulu.");
    }
  }

  if (portRes.pendingPortRow) {
    appendObject_(DB.PORT, portRes.pendingPortRow);
    var swObj = maps.switchMap[conn.SWITCH_ID];
    logAction_(auth.actor, "CREATE", "MASTER_PORT", portRes.pendingPortRow.PORT_ID,
      "Menambahkan Port Client " + portRes.pendingPortRow.PORT_NAME + " pada Switch " + (swObj ? swObj.HOSTNAME : conn.SWITCH_ID) + " dari interkoneksi pelanggan");
  }

  appendObject_(DB.CONNECTIONS, conn);
  if (typeof activateVlanBookingsForConnection_ === "function") {
    activateVlanBookingsForConnection_(conn, customer, maps, auth.actor);
  }
  syncPortAssignmentStatus_(conn.PORT_ID);
  validateCustomer_(customerId);
  logAction_(auth.actor, "CREATE", "INTERCONNECTION", connId, "Menambahkan interkoneksi " + conn.KETERANGAN_DATA_CENTER + " untuk " + customerId);

  return {
    success: true,
    connectionId: connId,
    portId: conn.PORT_ID,
    message: "Interkoneksi berhasil ditambahkan."
  };
}

function apiAddInterconnection(sessionToken, data) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  data = data || {};
  return withLock_(function() {
    return addInterconnectionInternal_(auth, data, isTrue_(data.saveAsDraft));
  });
}

function updateInterconnectionInternal_(auth, connectionId, data, allowIncompleteDraft) {
  var conn = findById_(DB.CONNECTIONS, "INTERCONNECTION_ID", connectionId);
  if (!conn || isTrue_(conn.IS_DELETED)) {
    throw new Error("Data interkoneksi tidak ditemukan.");
  }

  var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", conn.CUSTOMER_ID);
  if (customer && !canUserAccessCustomer_(auth, customer)) {
    throw new Error("Akses ditolak untuk interkoneksi pelanggan ini.");
  }

  var previousPortId = clean_(conn.PORT_ID);
  var fields = {
    dataCenterId: "DATA_CENTER_ID",
    rackId: "RACK_ID",
    switchId: "SWITCH_ID",
    portId: "PORT_ID",
    vlanMode: "VLAN_MODE",
    vlanId: "VLAN_ID",
    nativeVlan: "NATIVE_VLAN",
    allowedVlans: "ALLOWED_VLANS",
    dataCenterDescription: "KETERANGAN_DATA_CENTER",
    notes: "INTERCONNECTION_NOTES",
    status: "CONNECTION_STATUS"
  };

  Object.keys(fields).forEach(function(key) {
    if (data[key] !== undefined) {
      conn[fields[key]] = clean_(data[key]);
    }
  });

  var maps = buildMasterMaps_();
  var portRes = (!clean_(conn.PORT_ID) && clean_(data.portName))
    ? prepareClientPortForConnection_(Object.assign({}, data, { switchId: conn.SWITCH_ID }), maps)
    : { portId: conn.PORT_ID, pendingPortRow: null };
  conn.PORT_ID = portRes.portId;
  if (!clean_(data.dataCenterDescription) || isTrue_(data.autoSummary)) {
    conn.KETERANGAN_DATA_CENTER = buildKeteranganDataCenter_(conn, maps);
  }

  var allConnections = readObjects_(DB.CONNECTIONS);
  var settingsMap = getSettingsMap_();
  var evalRes = evaluateInterconnection_(conn, maps, allConnections, settingsMap, connectionId);

  if (evalRes.hasInvalid) {
    throw new Error(evalRes.issues.filter(function(i) { return i.category === "INVALID"; }).map(function(i) { return i.message; }).join(" | "));
  }
  if (!allowIncompleteDraft && !evalRes.valid) {
    throw new Error(evalRes.issues.map(function(i) { return i.message; }).join(" | "));
  }
  if (typeof getBookingConflictForVlanList_ === "function") {
    var bConflictsUpd = getBookingConflictForVlanList_(evalRes.expandedVlans, customer, conn.DATA_CENTER_ID, conn.SWITCH_ID, maps);
    if (bConflictsUpd.length > 0) {
      throw new Error("VLAN " + bConflictsUpd[0].vlanId + " sedang dibooking untuk " + bConflictsUpd[0].customerName + " (" + bConflictsUpd[0].bookingId + "). Lepaskan booking terlebih dahulu.");
    }
  }

  if (portRes.pendingPortRow) {
    appendObject_(DB.PORT, portRes.pendingPortRow);
    var swObjUpd = maps.switchMap[conn.SWITCH_ID];
    logAction_(auth.actor, "CREATE", "MASTER_PORT", portRes.pendingPortRow.PORT_ID,
      "Menambahkan Port Client " + portRes.pendingPortRow.PORT_NAME + " pada Switch " + (swObjUpd ? swObjUpd.HOSTNAME : conn.SWITCH_ID) + " dari interkoneksi pelanggan");
  }

  conn.UPDATED_AT = new Date();
  conn.UPDATED_BY = auth.actor;
  writeObject_(DB.CONNECTIONS, conn._row, conn);
  if (typeof activateVlanBookingsForConnection_ === "function") {
    activateVlanBookingsForConnection_(conn, customer, maps, auth.actor);
  }

  if (previousPortId && previousPortId !== clean_(conn.PORT_ID)) {
    syncPortAssignmentStatus_(previousPortId);
  }
  syncPortAssignmentStatus_(conn.PORT_ID);
  validateCustomer_(conn.CUSTOMER_ID);

  logAction_(auth.actor, "UPDATE", "INTERCONNECTION", connectionId, "Memperbarui interkoneksi " + conn.KETERANGAN_DATA_CENTER);
  return {
    success: true,
    connectionId: connectionId,
    message: "Interkoneksi berhasil diperbarui."
  };
}

function apiUpdateInterconnection(sessionToken, connectionId, data) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  data = data || {};

  return withLock_(function() {
    return updateInterconnectionInternal_(auth, connectionId, data, isTrue_(data.saveAsDraft));
  });
}

function apiDeleteInterconnection(sessionToken, connectionId) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  return withLock_(function() {
    var conn = findById_(DB.CONNECTIONS, "INTERCONNECTION_ID", connectionId);
    if (!conn || isTrue_(conn.IS_DELETED)) {
      throw new Error("Interkoneksi tidak ditemukan.");
    }

    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", conn.CUSTOMER_ID);
    if (customer && !canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak.");
    }

    conn.IS_DELETED = true;
    conn.UPDATED_AT = new Date();
    conn.UPDATED_BY = auth.actor;
    writeObject_(DB.CONNECTIONS, conn._row, conn);

    syncPortAssignmentStatus_(conn.PORT_ID);
    validateCustomer_(conn.CUSTOMER_ID);
    logAction_(auth.actor, "ARCHIVE", "INTERCONNECTION", connectionId, "Mengarsipkan interkoneksi pelanggan " + conn.CUSTOMER_ID);

    return {
      success: true,
      message: "Interkoneksi berhasil diarsipkan."
    };
  });
}

function syncPortAssignmentStatus_(portId) {
  var pid = clean_(portId);
  if (!pid) return;
  var port = findById_(DB.PORT, "PORT_ID", pid);
  if (!port) return;
  var activeCount = readObjects_(DB.CONNECTIONS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) &&
      clean_(c.PORT_ID) === pid &&
      ["active", "pending"].indexOf(clean_(c.CONNECTION_STATUS).toLowerCase()) !== -1;
  }).length;
  var nextStatus = resolvePortAssignmentStatus_(port, activeCount);
  if (clean_(port.ASSIGNMENT_STATUS) !== nextStatus) {
    port.ASSIGNMENT_STATUS = nextStatus;
    writeObject_(DB.PORT, port._row, port);
  }
}
