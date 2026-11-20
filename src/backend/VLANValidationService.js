/******************************************************
 * VLANVALIDATIONSERVICE.JS
 * Validasi mode VLAN (Access/Trunk/Hybrid/QinQ), rentang
 * 1-4094, reserved VLAN, kebijakan switch, dan konflik.
 ******************************************************/

function formatVlanSummarySegment_(conn) {
  var mode = clean_(conn && conn.VLAN_MODE);
  var vlanId = clean_(conn && conn.VLAN_ID);
  var nativeVlan = clean_(conn && conn.NATIVE_VLAN);
  var allowedVlans = clean_(conn && conn.ALLOWED_VLANS);

  if (mode === "Access" && vlanId) {
    return "VLAN " + vlanId;
  }
  if (mode === "Trunk" && allowedVlans) {
    return "VLAN " + allowedVlans + (nativeVlan ? " (Native " + nativeVlan + ")" : "");
  }
  if (mode === "Hybrid") {
    return "Untagged " + (vlanId || "-") + " / Tagged " + (allowedVlans || "-");
  }
  if (mode === "QinQ" && (vlanId || allowedVlans)) {
    return "S-VLAN " + (vlanId || "-") + (allowedVlans ? " / C-VLAN " + allowedVlans : " / C-VLAN Transparent");
  }
  return "";
}

function getReservedVlanSet_(settingsMap) {
  var raw = (settingsMap && settingsMap.RESERVED_VLANS !== undefined)
    ? settingsMap.RESERVED_VLANS
    : CONFIG.RESERVED_VLANS_DEFAULT;
  var parsed = parseVlanSpec_(raw);
  var set = {};
  parsed.vlans.forEach(function(v) { set[v] = true; });
  return set;
}

function getAllVlansFromConnection_(connection) {
  var ids = {};
  var list = [];

  function addFromSpec(spec) {
    var parsed = parseVlanSpec_(spec);
    parsed.vlans.forEach(function(v) {
      if (!ids[v]) {
        ids[v] = true;
        list.push(v);
      }
    });
  }

  addFromSpec(connection.VLAN_ID);
  // Dalam mode QinQ, hanya outer S-VLAN (VLAN_ID) yang dipakai pada switch SP; inner C-VLAN terisolasi di dalam S-VLAN.
  if (clean_(connection.VLAN_MODE) !== "QinQ") {
    addFromSpec(connection.NATIVE_VLAN);
    addFromSpec(connection.ALLOWED_VLANS);
  }

  list.sort(function(a, b) { return a - b; });
  return list;
}

function validateVlanConfiguration_(connection, switchObj, switchPolicies, settingsMap) {
  var errors = [];
  var mode = clean_(connection.VLAN_MODE);
  var validModes = ["Access", "Trunk", "Hybrid", "QinQ"];

  if (!mode) {
    errors.push({ field: "VLAN_MODE", message: "VLAN Mode wajib dipilih." });
    return { valid: false, errors: errors, expandedVlans: [] };
  }
  if (validModes.indexOf(mode) === -1) {
    errors.push({ field: "VLAN_MODE", message: "VLAN Mode tidak valid (pilih Access, Trunk, Hybrid, atau QinQ)." });
    return { valid: false, errors: errors, expandedVlans: [] };
  }

  var allowHybridSetting = !settingsMap || settingsMap.ALLOW_HYBRID_VLAN === undefined || isTrue_(settingsMap.ALLOW_HYBRID_VLAN);
  var switchSupportsHybrid = !switchObj || switchObj.SUPPORTS_HYBRID === "" || switchObj.SUPPORTS_HYBRID === undefined || isTrue_(switchObj.SUPPORTS_HYBRID);

  if (mode === "Hybrid" && (!allowHybridSetting || !switchSupportsHybrid)) {
    errors.push({
      field: "VLAN_MODE",
      message: "Mode Hybrid tidak diizinkan oleh kebijakan jaringan atau tidak didukung oleh switch terpilih."
    });
  }

  var reservedSet = getReservedVlanSet_(settingsMap);
  var vlanIdStr = clean_(connection.VLAN_ID);
  var nativeVlanStr = clean_(connection.NATIVE_VLAN);
  var allowedVlansStr = clean_(connection.ALLOWED_VLANS);
  var collected = [];

  function checkSingleVlan(valStr, fieldName, label) {
    if (!/^\d+$/.test(valStr)) {
      errors.push({ field: fieldName, message: label + " harus berupa satu angka VLAN (1–4094)." });
      return null;
    }
    var num = parseInt(valStr, 10);
    if (num < 1 || num > 4094) {
      errors.push({ field: fieldName, message: label + " harus berada pada rentang 1–4094." });
      return null;
    }
    if (reservedSet[num]) {
      errors.push({ field: fieldName, message: "VLAN " + num + " termasuk VLAN yang dicadangkan/dibatasi." });
      return null;
    }
    collected.push(num);
    return num;
  }

  function checkVlanList(specStr, fieldName, label) {
    var parsed = parseVlanSpec_(specStr);
    if (!parsed.valid) {
      parsed.errors.forEach(function(e) {
        errors.push({ field: fieldName, message: e });
      });
      return [];
    }
    if (parsed.vlans.length === 0) {
      errors.push({ field: fieldName, message: label + " wajib diisi." });
      return [];
    }
    var blocked = parsed.vlans.filter(function(v) { return !!reservedSet[v]; });
    if (blocked.length > 0) {
      errors.push({
        field: fieldName,
        message: "Daftar VLAN mengandung VLAN tercadang/dibatasi: " + blocked.join(", ") + "."
      });
    }
    parsed.vlans.forEach(function(v) {
      if (collected.indexOf(v) === -1) collected.push(v);
    });
    return parsed.vlans;
  }

  if (mode === "Access") {
    if (!vlanIdStr) {
      errors.push({ field: "VLAN_ID", message: "VLAN ID wajib diisi untuk mode Access." });
    } else {
      checkSingleVlan(vlanIdStr, "VLAN_ID", "VLAN ID");
    }
  } else if (mode === "Trunk") {
    if (!allowedVlansStr) {
      errors.push({ field: "ALLOWED_VLANS", message: "Allowed VLANs wajib diisi untuk mode Trunk." });
    } else {
      checkVlanList(allowedVlansStr, "ALLOWED_VLANS", "Allowed VLANs");
    }
    if (nativeVlanStr) {
      checkSingleVlan(nativeVlanStr, "NATIVE_VLAN", "Native VLAN");
    }
  } else if (mode === "Hybrid") {
    if (!vlanIdStr) {
      errors.push({ field: "VLAN_ID", message: "Untagged VLAN ID wajib diisi untuk mode Hybrid." });
    } else {
      checkSingleVlan(vlanIdStr, "VLAN_ID", "Untagged VLAN ID");
    }
    if (!allowedVlansStr) {
      errors.push({ field: "ALLOWED_VLANS", message: "Tagged / Allowed VLANs wajib diisi untuk mode Hybrid." });
    } else {
      checkVlanList(allowedVlansStr, "ALLOWED_VLANS", "Tagged / Allowed VLANs");
    }
  } else if (mode === "QinQ") {
    if (!vlanIdStr) {
      errors.push({ field: "VLAN_ID", message: "S-VLAN (Outer VLAN) wajib diisi untuk mode QinQ." });
    } else {
      checkSingleVlan(vlanIdStr, "VLAN_ID", "S-VLAN (Outer VLAN)");
    }
    if (allowedVlansStr) {
      // C-VLAN dienkapsulasi di dalam S-VLAN sehingga tidak dicek ke kebijakan/konflik VLAN switch SP, hanya validasi rentang 1-4094.
      var parsedInner = parseVlanSpec_(allowedVlansStr);
      if (!parsedInner.valid) {
        parsedInner.errors.forEach(function(e) {
          errors.push({ field: "ALLOWED_VLANS", message: "C-VLAN: " + e });
        });
      }
    }
  }

  // Enforce switch VLAN policies if active policies are configured for that switch.
  var activePolicies = (switchPolicies || []).filter(function(p) {
    return clean_(p.STATUS).toLowerCase() === "active";
  });

  if (activePolicies.length > 0 && collected.length > 0) {
    var policyMap = {};
    activePolicies.forEach(function(p) {
      var idNum = parseInt(clean_(p.VLAN_ID), 10);
      if (!isNaN(idNum)) policyMap[idNum] = p;
    });

    var strictPolicy = !!(settingsMap && isTrue_(settingsMap.STRICT_VLAN_POLICY));
    collected.forEach(function(vlanNum) {
      var pol = policyMap[vlanNum];
      if (!pol) {
        if (strictPolicy) {
          errors.push({
            field: mode === "Trunk" ? "ALLOWED_VLANS" : "VLAN_ID",
            message: "VLAN " + vlanNum + " belum terdaftar/aktif dalam kebijakan MASTER_VLAN switch ini."
          });
        }
        return;
      }
      var allowedModes = clean_(pol.MODE_ALLOWED).toLowerCase();
      if (allowedModes && allowedModes !== "all" && allowedModes !== "any") {
        var tokens = allowedModes.split(/[,\s\/;]+/).filter(Boolean);
        if (tokens.indexOf(mode.toLowerCase()) === -1) {
          errors.push({
            field: "VLAN_MODE",
            message: "VLAN " + vlanNum + " (" + clean_(pol.VLAN_NAME) + ") hanya diizinkan untuk mode: " + pol.MODE_ALLOWED + "."
          });
        }
      }
    });
  }

  collected.sort(function(a, b) { return a - b; });
  return {
    valid: errors.length === 0,
    errors: errors,
    expandedVlans: collected
  };
}

function findOverlappingVlans_(vlansA, vlansB) {
  var setB = {};
  vlansB.forEach(function(v) { setB[v] = true; });
  return vlansA.filter(function(v) { return !!setB[v]; });
}

function apiGetVlanOptionsBySwitch(sessionToken, switchId) {
  requireAuth_(sessionToken, "interconnection:view");
  var targetSwitch = clean_(switchId);
  return readObjects_(DB.VLAN)
    .filter(function(v) {
      return clean_(v.SWITCH_ID) === targetSwitch &&
        clean_(v.STATUS).toLowerCase() === "active";
    })
    .map(toClientObject_);
}

function apiGetAllVlanPolicies(sessionToken, switchId) {
  requireAuth_(sessionToken, "master:view");
  var rows = readObjects_(DB.VLAN);
  if (clean_(switchId)) {
    rows = rows.filter(function(r) { return clean_(r.SWITCH_ID) === clean_(switchId); });
  }
  return rows.map(toClientObject_);
}

function apiSaveVlanPolicy(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var policyId = clean_(payload.vlanPolicyId);
    var switchId = clean_(payload.switchId);
    var vlanId = clean_(payload.vlanId);
    var vlanName = clean_(payload.vlanName);
    var modeAllowed = clean_(payload.modeAllowed) || "All";
    var status = clean_(payload.status) || "Active";

    if (!switchId) throw new Error("Switch wajib dipilih.");
    var sw = findById_(DB.SWITCH, "SWITCH_ID", switchId);
    if (!sw) throw new Error("Switch tidak ditemukan.");

    if (!/^\d+$/.test(vlanId)) throw new Error("VLAN ID harus berupa angka 1–4094.");
    var num = parseInt(vlanId, 10);
    if (num < 1 || num > 4094) throw new Error("VLAN ID harus berada di rentang 1–4094.");
    if (!vlanName) throw new Error("Nama VLAN wajib diisi.");

    var all = readObjects_(DB.VLAN);
    var dup = all.find(function(p) {
      return clean_(p.SWITCH_ID) === switchId &&
        String(p.VLAN_ID) === String(num) &&
        clean_(p.VLAN_POLICY_ID) !== policyId;
    });
    if (dup) {
      throw new Error("Kebijakan untuk VLAN " + num + " pada switch ini sudah ada (" + dup.VLAN_POLICY_ID + ").");
    }

    if (policyId) {
      var existing = findById_(DB.VLAN, "VLAN_POLICY_ID", policyId);
      if (!existing) throw new Error("Kebijakan VLAN tidak ditemukan.");
      existing.SWITCH_ID = switchId;
      existing.VLAN_ID = num;
      existing.VLAN_NAME = vlanName;
      existing.MODE_ALLOWED = modeAllowed;
      existing.STATUS = status;
      writeObject_(DB.VLAN, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "MASTER_VLAN", policyId, "Memperbarui kebijakan VLAN " + num + " (" + vlanName + ") di " + sw.HOSTNAME);
      return { success: true, vlanPolicyId: policyId, message: "Kebijakan VLAN berhasil diperbarui." };
    } else {
      var newId = generateSequentialId_("VLP", all, "VLAN_POLICY_ID", 4);
      appendObject_(DB.VLAN, {
        VLAN_POLICY_ID: newId,
        SWITCH_ID: switchId,
        VLAN_ID: num,
        VLAN_NAME: vlanName,
        MODE_ALLOWED: modeAllowed,
        STATUS: status
      });
      logAction_(auth.actor, "CREATE", "MASTER_VLAN", newId, "Menambahkan kebijakan VLAN " + num + " (" + vlanName + ") di " + sw.HOSTNAME);
      return { success: true, vlanPolicyId: newId, message: "Kebijakan VLAN berhasil ditambahkan." };
    }
  });
}
