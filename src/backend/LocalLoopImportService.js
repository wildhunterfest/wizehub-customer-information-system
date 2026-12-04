/******************************************************
 * LOCALLOOPIMPORTSERVICE.JS
 * Impor CSV Local Loop & sinkronisasi master POP/DC,
 * Switch, Port, VLAN, Pelanggan, Site, dan Interkoneksi.
 ******************************************************/

var LOCAL_LOOP_SEED_SCHEMA_VERSION = "2026-12-04-v2";

function cleanCsvDash_(val) {
  var s = clean_(val).replace(/[\r\n\s]+/g, " ").trim();
  if (!s || /^[-—–]+$/.test(s)) return "";
  return s;
}

function cleanPortCsvVal_(val) {
  var s = cleanCsvDash_(val);
  return s.replace(/[,;]+$/g, "").trim();
}

function extractParenSite_(serviceName) {
  var m = clean_(serviceName).match(/\(([^()]{2,70})\)\s*\)?\s*$/);
  if (!m) return "";
  var inner = clean_(m[1]).replace(/^Site\s+/i, "").trim();
  return inner;
}

function extractBandwidthFromService_(serviceName) {
  var s = clean_(serviceName);
  if (!s) return "";
  var m = s.match(/(\d+(?:[.,]\d+)?)\s*(Gbps|Gb|Mbps|Mb)\b/i);
  if (m) {
    var unit = m[2].toLowerCase().charAt(0) === "g" ? "Gbps" : "Mbps";
    return m[1].replace(",", ".") + " " + unit;
  }
  var mShort = s.match(/\b(\d+(?:[.,]\d+)?)\s*(M|G)\b/i);
  if (mShort) {
    var u2 = mShort[2].toUpperCase() === "G" ? "Gbps" : "Mbps";
    return mShort[1] + " " + u2;
  }
  return "";
}

function dedupeVlanString_(vlanRaw) {
  var raw = cleanCsvDash_(vlanRaw);
  if (!raw) return "";
  var tokens = raw.split(/[,\s;]+/).map(clean_).filter(Boolean);
  var seen = {};
  var out = [];
  tokens.forEach(function(tok) {
    if (!seen[tok]) {
      seen[tok] = true;
      out.push(tok);
    }
  });
  return out.join(",");
}

function normalizeCompactKey_(val) {
  return clean_(val).toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function canonicalSwitchAlias_(rawSwitch) {
  var s = cleanCsvDash_(rawSwitch).replace(/\s+/g, " ").trim();
  if (!s) return "";
  var key = normalizeCompactKey_(s);
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  if (infra.SWITCH_ALIASES && infra.SWITCH_ALIASES[key]) {
    return infra.SWITCH_ALIASES[key];
  }
  return s;
}

function normalizeCompanyKeysStrict_(name) {
  var raw = clean_(name).toLowerCase();
  if (!raw) return { full: "", base: "" };
  var stripCorp = function(str) {
    return str
      .replace(/[.,]/g, " ")
      .replace(/\b(pt|cv|ud|tbk|persero)\b/gi, " ")
      .replace(/[^a-z0-9]/g, "");
  };
  var full = stripCorp(raw);
  var noParen = raw.replace(/\([^)]*\)/g, " ");
  var base = stripCorp(noParen);
  return { full: full, base: base || full };
}

function findMatchingCustomerId_(companyName, customerRecords) {
  var target = normalizeCompanyKeysStrict_(companyName);
  if (!target.base || target.base.length < 3) return null;

  for (var i = 0; i < customerRecords.length; i++) {
    var c = customerRecords[i];
    if (isTrue_(c.IS_DELETED)) continue;
    var k1 = normalizeCompanyKeysStrict_(c.COMPANY_NAME);
    var k2 = normalizeCompanyKeysStrict_(c.CUSTOMER_NAME);
    if ((target.full && (k1.full === target.full || k2.full === target.full)) ||
        (target.base && target.base.length >= 4 &&
          (k1.base === target.base || k2.base === target.base ||
           k1.full === target.base || k2.full === target.base))) {
      return c;
    }
  }
  return null;
}

function inferBranchFromPop_(dcCode) {
  var u = clean_(dcCode).toUpperCase();
  if (!u) return "";
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  if (Array.isArray(infra.POP_BRANCH_RULES)) {
    for (var i = 0; i < infra.POP_BRANCH_RULES.length; i++) {
      var rule = infra.POP_BRANCH_RULES[i];
      if (rule && Array.isArray(rule.tokens)) {
        for (var j = 0; j < rule.tokens.length; j++) {
          if (u.indexOf(rule.tokens[j]) !== -1) return rule.branch || "";
        }
      }
    }
  }
  if (u.indexOf("JKT") !== -1) return "Jakarta";
  if (u.indexOf("BDG") !== -1) return "Bandung";
  return "";
}

function inferLocalLoopSwitchMeta_(hostname) {
  var upper = clean_(hostname).toUpperCase();
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  if (Array.isArray(infra.SWITCH_META_RULES)) {
    for (var i = 0; i < infra.SWITCH_META_RULES.length; i++) {
      var r = infra.SWITCH_META_RULES[i];
      if (r && r.pattern && new RegExp(r.pattern).test(upper)) {
        return Object.assign({}, r.meta);
      }
    }
  }
  if (/ARISTA.*100G|7060CX/.test(upper)) {
    return {
      vendor: "Arista",
      model: "DCS-7060CX-32S",
      supportsHybrid: true,
      fullGenerate: true,
      prefix: "Ethernet",
      defaultRate: "100G QSFP28"
    };
  }
  if (/QFX5200|QFX-100G/.test(upper)) {
    return {
      vendor: "Juniper",
      model: "QFX5200-32C",
      supportsHybrid: true,
      fullGenerate: true,
      prefix: "et-0/0/",
      defaultRate: "100G QSFP28"
    };
  }
  if (/RUIJIE/.test(upper)) {
    return {
      vendor: "Ruijie",
      model: "",
      supportsHybrid: true,
      fullGenerate: false,
      prefix: "Te0/",
      defaultRate: "10G SFP+"
    };
  }
  if (/HUAWEI|SW-HW-/.test(upper)) {
    return {
      vendor: "Huawei",
      model: "",
      supportsHybrid: false,
      fullGenerate: false,
      prefix: "10GE1/0/",
      defaultRate: "10G SFP+"
    };
  }
  if (/ARISTA/.test(upper)) {
    return {
      vendor: "Arista",
      model: "",
      supportsHybrid: true,
      fullGenerate: false,
      prefix: "Ethernet1/",
      defaultRate: "10G SFP+"
    };
  }
  return {
    vendor: "",
    model: "",
    supportsHybrid: true,
    fullGenerate: false,
    prefix: "Ethernet1/",
    defaultRate: "10G SFP+"
  };
}

function inferPortRateForImport_(portName, swMeta) {
  var p = clean_(portName);
  if (/^(?:et-0\/0\/|Hu|HundredGig|100GE)/i.test(p)) return "100G QSFP28";
  if (/^(?:Fo|FortyGig|40GE)/i.test(p)) return "40G QSFP+";
  if (/^(?:TF|TFGig|25GE)/i.test(p)) return "25G SFP28";
  if (swMeta && swMeta.model === "DCS-7060CX-32S") {
    var numMatch = p.match(/(\d+)/);
    var idx = numMatch ? parseInt(numMatch[1], 10) : 0;
    return idx >= 33 ? "10G SFP+" : "100G QSFP28";
  }
  if (/^(?:Te|Ten|10GE|0\/33)/i.test(p)) return "10G SFP+";
  if (/\//.test(p) && /^(?:Ethernet|Et)?\d+\/[1-4]$/i.test(p)) return "100G QSFP28";
  return (swMeta && swMeta.defaultRate) ? swMeta.defaultRate : "10G SFP+";
}

function parseLocalLoopCsvRows_(csvText) {
  var grid = parseCsvText_(csvText);
  if (grid.length < 2) {
    throw new Error("CSV Local Loop minimal harus memiliki header dan 1 baris data.");
  }

  var headerNorms = grid[0].map(normalizeHeaderKey_);
  var findIdx = function(candidates) {
    for (var i = 0; i < candidates.length; i++) {
      var idx = headerNorms.indexOf(candidates[i]);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  var idxNo = findIdx(["NO", "NO."]);
  var idxComp = findIdx(["PERUSAHAAN", "COMPANY", "CUSTOMER_NAME", "PELANGGAN"]);
  var idxSite = findIdx(["SITE", "SITE NAME", "SITE_NAME"]);
  var idxSvc = findIdx(["LAYANAN", "SERVICE_NAME", "NAMA LAYANAN"]);
  var idxDc = findIdx(["DATA CENTER/POP", "DATA CENTER", "DATA_CENTER", "POP", "DC"]);
  var idxSw = findIdx(["SWITCH", "SWITCH A"]);
  var idxPort = findIdx(["PORT", "PORT A"]);
  var idxDcPair = findIdx(["DATA CENTER PASANGAN", "DC PASANGAN", "DATA CENTER B"]);
  var idxSwPair = findIdx(["SWITCH PASANGAN", "SWITCH B"]);
  var idxPortPair = findIdx(["PORT SWITCH PASANGAN", "PORT PASANGAN", "PORT B"]);
  var idxVlan = findIdx(["VLAN", "S-VLAN", "VLAN ID"]);
  var idxMode = findIdx(["MODE VLAN", "VLAN MODE", "MODE"]);
  var idxNote = findIdx(["KETERANGAN", "STATUS", "NOTES"]);
  var extraNoteIdxs = [];
  for (var hi = 0; hi < headerNorms.length; hi++) {
    if (!headerNorms[hi] && hi > Math.max(idxNote, idxPort, idxMode, idxVlan)) {
      extraNoteIdxs.push(hi);
    }
  }

  if (idxComp === -1 || (idxDc === -1 && idxSw === -1 && idxVlan === -1)) {
    throw new Error("Header CSV Local Loop tidak dikenali. Pastikan memuat kolom PERUSAHAAN, Data Center/POP, Switch, Port, Vlan, dan Mode Vlan.");
  }

  var cell = function(row, idx) {
    return (idx >= 0 && idx < row.length) ? cleanCsvDash_(row[idx]) : "";
  };

  var parsed = [];
  var currentNo = "";
  var currentCompany = "";
  var modeMemoryByCompSwitch = {};
  var lastActiveTopology = null;

  for (var r = 1; r < grid.length; r++) {
    var row = grid[r];
    if (!row || !row.some(function(c) { return clean_(c) !== ""; })) continue;

    var rawNo = cell(row, idxNo);
    var rawComp = cell(row, idxComp);
    if (rawComp) {
      currentCompany = rawComp;
      currentNo = rawNo || String(parsed.length + 1);
      lastActiveTopology = null;
    } else if (!currentCompany) {
      continue;
    }

    var siteVal = cell(row, idxSite);
    var svcVal = cell(row, idxSvc);
    var dcVal = cell(row, idxDc).toUpperCase();
    var swVal = canonicalSwitchAlias_(cell(row, idxSw));
    var portVal = cleanPortCsvVal_(idxPort >= 0 ? row[idxPort] : "");
    var dcPairVal = cell(row, idxDcPair).toUpperCase();
    var swPairVal = canonicalSwitchAlias_(cell(row, idxSwPair));
    var portPairVal = cleanPortCsvVal_(idxPortPair >= 0 ? row[idxPortPair] : "");
    var vlanClean = dedupeVlanString_(idxVlan >= 0 ? row[idxVlan] : "");
    var modeRaw = cell(row, idxMode);
    var ketVal = cell(row, idxNote);
    var extraTrailingNotes = [];
    extraNoteIdxs.forEach(function(ei) {
      var ev = cell(row, ei);
      if (ev) extraTrailingNotes.push(ev);
    });
    for (var ti = headerNorms.length; ti < row.length; ti++) {
      var tv = cell(row, ti);
      if (tv) extraTrailingNotes.push(tv);
    }
    var extraNoteStr = extraTrailingNotes.join("; ");

    var isTerminated = /^(?:ter|term|terminate|terminated|nonaktif|putus)$/i.test(ketVal) ||
      /terminat/i.test(ketVal);

    var topologyInherited = false;
    if (!isTerminated && !rawComp && vlanClean && lastActiveTopology) {
      if (!dcVal && !swVal && (lastActiveTopology.dcCode || lastActiveTopology.switchName)) {
        dcVal = lastActiveTopology.dcCode;
        swVal = lastActiveTopology.switchName;
        if (!portVal && lastActiveTopology.portName) portVal = lastActiveTopology.portName;
        topologyInherited = true;
      } else if (!portVal && lastActiveTopology.portName &&
          normalizeCompactKey_(dcVal) === normalizeCompactKey_(lastActiveTopology.dcCode) &&
          normalizeCompactKey_(swVal) === normalizeCompactKey_(lastActiveTopology.switchName)) {
        portVal = lastActiveTopology.portName;
        topologyInherited = true;
      }
    }

    var resolvedMode = "";
    if (/qinq/i.test(modeRaw)) resolvedMode = "QinQ";
    else if (/trunk/i.test(modeRaw)) resolvedMode = "Trunk";
    else if (/hybrid/i.test(modeRaw)) resolvedMode = "Hybrid";
    else if (/access/i.test(modeRaw)) resolvedMode = "Access";

    var memKey = normalizeCompactKey_(currentCompany) + "|" + normalizeCompactKey_(swVal);
    if (resolvedMode && swVal) {
      modeMemoryByCompSwitch[memKey] = resolvedMode;
    } else if (!resolvedMode && vlanClean) {
      if (vlanClean.indexOf(",") !== -1 || vlanClean.indexOf("-") !== -1) {
        resolvedMode = "Trunk";
      } else if (swVal && modeMemoryByCompSwitch[memKey]) {
        resolvedMode = modeMemoryByCompSwitch[memKey];
      } else if (topologyInherited && lastActiveTopology && lastActiveTopology.vlanMode) {
        resolvedMode = lastActiveTopology.vlanMode;
      } else if (dcVal || swVal) {
        resolvedMode = "Access";
      }
    }

    if (!isTerminated && (dcVal || swVal)) {
      var prevSameSwPort = (lastActiveTopology &&
        normalizeCompactKey_(dcVal) === normalizeCompactKey_(lastActiveTopology.dcCode) &&
        normalizeCompactKey_(swVal) === normalizeCompactKey_(lastActiveTopology.switchName))
        ? lastActiveTopology.portName : "";
      lastActiveTopology = {
        dcCode: dcVal,
        switchName: swVal,
        portName: portVal || prevSameSwPort,
        vlanMode: resolvedMode || (lastActiveTopology ? lastActiveTopology.vlanMode : "")
      };
    }

    var hasPrimaryEndpoint = !!(dcVal || swVal || portVal);
    var hasPairEndpoint = !!(dcPairVal || swPairVal || portPairVal);
    if (!siteVal && !svcVal && !hasPrimaryEndpoint && !hasPairEndpoint && !vlanClean && parsed.length > 0 && !rawComp) {
      continue;
    }

    var derivedSite = siteVal || extractParenSite_(svcVal) || (hasPrimaryEndpoint ? dcVal : "") || "Main Site";
    var bw = extractBandwidthFromService_(svcVal);

    parsed.push({
      rowNumber: r + 1,
      groupNo: currentNo,
      companyName: currentCompany,
      siteName: derivedSite,
      explicitSite: siteVal,
      serviceName: svcVal || "Locallop Metro E",
      bandwidth: bw,
      dcCode: dcVal,
      switchName: swVal,
      portName: portVal,
      pairDcCode: dcPairVal,
      pairSwitchName: swPairVal,
      pairPortName: portPairVal,
      vlanRaw: vlanClean,
      vlanMode: resolvedMode,
      vlanModeInferred: !modeRaw && !!resolvedMode,
      topologyInherited: topologyInherited,
      keterangan: ketVal,
      extraNote: extraNoteStr,
      isTerminated: isTerminated,
      siteStatus: isTerminated ? "Terminate" : "Active",
      connectionStatus: isTerminated ? "Inactive" : "Active"
    });
  }
  return parsed;
}

function getPortIdentityKeyForMatch_(portName) {
  var s = clean_(portName).toLowerCase().replace(/\s+/g, "");
  if (!s) return "";
  var brk = s.match(/^(?:ethernet|et)?(\d{1,3})\/([1-4])$/);
  if (brk && parseInt(brk[1], 10) >= 2) {
    return "BRK:" + brk[1] + "/" + brk[2];
  }
  var rj = s.match(/^(tengigabitethernet|tfgigabitethernet|fortygigabitethernet|hundredgigabitethernet|gigabitethernet|fastethernet|te|tf|fo|hu|gi|fa)(\d+)\/(\d+)$/);
  if (rj) {
    var pref = rj[1];
    if (pref === "tengigabitethernet") pref = "te";
    else if (pref === "tfgigabitethernet") pref = "tf";
    else if (pref === "fortygigabitethernet") pref = "fo";
    else if (pref === "hundredgigabitethernet") pref = "hu";
    else if (pref === "gigabitethernet") pref = "gi";
    else if (pref === "fastethernet") pref = "fa";
    return "RJ:" + pref + rj[2] + "/" + parseInt(rj[3], 10);
  }
  var mPrefixNum = s.match(/^(?:ethernet|et|gi|fa|port|xgigabitethernet)?(?:1\/(?:0\/)?)?(\d+)$/);
  if (mPrefixNum) return "NUM:" + parseInt(mPrefixNum[1], 10);
  if (/^\d+$/.test(s)) return "NUM:" + parseInt(s, 10);
  return "EXACT:" + s;
}

function formatCanonicalPortNameForCreate_(rawPortName, swMeta) {
  var p = cleanPortCsvVal_(rawPortName);
  if (!p) return "";
  var brk = p.match(/^(?:Ethernet|Et)?(\d{1,3}\/[1-4])$/i);
  if (brk && parseInt(brk[1].split("/")[0], 10) >= 2) {
    return "Ethernet" + brk[1];
  }
  var rj = p.replace(/\s+/g, "").match(/^(TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|Te|TF|Fo|Hu|Gi|Fa)(\d+)\/(\d+)$/i);
  if (rj) {
    var rp = rj[1];
    if (/^TenGigabitEthernet$/i.test(rp)) rp = "Te";
    else if (/^TFGigabitEthernet$/i.test(rp)) rp = "TF";
    else if (/^FortyGigabitEthernet$/i.test(rp)) rp = "Fo";
    else if (/^HundredGigabitEthernet$/i.test(rp)) rp = "Hu";
    else if (/^GigabitEthernet$/i.test(rp)) rp = "Gi";
    else if (/^FastEthernet$/i.test(rp)) rp = "Fa";
    return rp + rj[2] + "/" + parseInt(rj[3], 10);
  }
  var bareSlot = p.replace(/\s+/g, "").match(/^0\/(\d{1,3})$/);
  if (bareSlot && swMeta && /^(?:Te|Gi|TF|Fo|Hu)0\/$/i.test(swMeta.prefix)) {
    return swMeta.prefix + parseInt(bareSlot[1], 10);
  }
  if (/^\d+$/.test(p) || /^Et\d+$/i.test(p)) {
    var num = parseInt(p.replace(/[^0-9]/g, ""), 10);
    if (swMeta && swMeta.prefix) {
      return swMeta.prefix + num;
    }
    return String(num);
  }
  return p;
}

function ensurePortForImport_(ctx, swObj, rawPortName, portRate, desiredPolicy) {
  var cleanRaw = cleanPortCsvVal_(rawPortName);
  if (!cleanRaw || !swObj) return null;

  var swId = clean_(swObj.SWITCH_ID);
  var swPorts = ctx.portsBySwitch[swId] || [];
  var swMeta = inferLocalLoopSwitchMeta_(swObj.HOSTNAME);
  var canonicalRaw = formatCanonicalPortNameForCreate_(cleanRaw, swMeta);
  var targetLower = cleanRaw.toLowerCase();
  var canonicalLower = canonicalRaw.toLowerCase();
  var targetKey = getPortIdentityKeyForMatch_(cleanRaw);
  var canonicalKey = getPortIdentityKeyForMatch_(canonicalRaw);

  // 1. Exact or normalized match against existing ports on this switch
  var found = swPorts.find(function(p) {
    var pn = clean_(p.PORT_NAME).toLowerCase();
    var pKey = getPortIdentityKeyForMatch_(pn);
    return pn === targetLower || pn === canonicalLower || pKey === targetKey || pKey === canonicalKey;
  });

  // 2. For breakout notation (e.g. Ethernet21/1 on DCS-7060CX-32S whose auto-gen ports are Ethernet1..Ethernet34),
  //    bind cleanly to the matching physical slot #21 without creating an extra 35th slot.
  if (!found && targetKey.indexOf("BRK:") === 0) {
    var slotNum = targetKey.slice(4).split("/")[0];
    found = swPorts.find(function(p) {
      return getPortIdentityKeyForMatch_(p.PORT_NAME) === ("NUM:" + slotNum);
    });
    if (found && !clean_(found.PORT_NAME).includes("/")) {
      found.PORT_NAME = formatCanonicalPortNameForCreate_(cleanRaw, swMeta);
      ctx.markPortDirty(found);
    }
  }

  if (found) {
    if (desiredPolicy === "Shared" && clean_(found.ASSIGNMENT_POLICY).toUpperCase() === "DEDICATED") {
      found.ASSIGNMENT_POLICY = "Shared";
      ctx.markPortDirty(found);
    }
    if (!clean_(found.PORT_TYPE) && portRate) {
      found.PORT_TYPE = portRate;
      ctx.markPortDirty(found);
    }
    return found;
  }

  var newPort = {
    PORT_ID: ctx.nextPortId(),
    SWITCH_ID: swId,
    PORT_NAME: formatCanonicalPortNameForCreate_(cleanRaw, swMeta),
    PORT_TYPE: portRate || inferPortRateForImport_(cleanRaw, swMeta),
    OPERATIONAL_STATUS: "Up",
    ASSIGNMENT_POLICY: desiredPolicy || "Dedicated",
    ASSIGNMENT_STATUS: "Available",
    PORT_ROLE: "Client",
    UPLINK_TARGET: "",
    NOTES: "Diimpor dari CSV Local Loop"
  };
  ctx.newPorts.push(newPort);
  ctx.portMap[newPort.PORT_ID] = newPort;
  if (!ctx.portsBySwitch[swId]) ctx.portsBySwitch[swId] = [];
  ctx.portsBySwitch[swId].push(newPort);
  return newPort;
}

function importLocalLoopRecordsInternal_(actor, options) {
  options = options || {};
  var mode = clean_(options.mode).toLowerCase() || "seed";
  var csvText = mode === "csv"
    ? String(options.csvText || "")
    : (typeof getLocalLoopSeedCsvText_ === "function" ? getLocalLoopSeedCsvText_() : "");
  var records = parseLocalLoopCsvRows_(csvText);
  if (!records.length) {
    return { success: true, totalProcessed: 0, message: "Tidak ada baris data Local Loop yang valid pada CSV." };
  }

  var now = new Date();
  var nowIso = now.toISOString();

  // Read existing tables once
  var allDcs = readObjects_(DB.DC);
  var allRacks = readObjects_(DB.RACK);
  var allSwitches = readObjects_(DB.SWITCH);
  var allPorts = readObjects_(DB.PORT);
  var allVlans = readObjects_(DB.VLAN);
  var allCustomers = readObjects_(DB.CUSTOMERS);
  var allSites = readObjects_(DB.SITES);
  var allConns = readObjects_(DB.CONNECTIONS);

  var dcMap = {};
  var dcByCodeNorm = {};
  allDcs.forEach(function(d) {
    dcMap[clean_(d.DC_ID)] = d;
    dcByCodeNorm[normalizeCompactKey_(d.DC_CODE)] = d;
    if (clean_(d.DC_NAME)) dcByCodeNorm[normalizeCompactKey_(d.DC_NAME)] = d;
  });

  var rackMap = {};
  var racksByDc = {};
  allRacks.forEach(function(r) {
    rackMap[clean_(r.RACK_ID)] = r;
    var dcId = clean_(r.DC_ID);
    if (!racksByDc[dcId]) racksByDc[dcId] = [];
    racksByDc[dcId].push(r);
  });

  var switchMap = {};
  var switchesByDc = {};
  allSwitches.forEach(function(sw) {
    switchMap[clean_(sw.SWITCH_ID)] = sw;
    var r = rackMap[clean_(sw.RACK_ID)];
    var dcId = r ? clean_(r.DC_ID) : "";
    if (!switchesByDc[dcId]) switchesByDc[dcId] = [];
    switchesByDc[dcId].push(sw);
  });

  var portMap = {};
  var portsBySwitch = {};
  var maxPortNum = 0;
  allPorts.forEach(function(p) {
    portMap[clean_(p.PORT_ID)] = p;
    var swId = clean_(p.SWITCH_ID);
    if (!portsBySwitch[swId]) portsBySwitch[swId] = [];
    portsBySwitch[swId].push(p);
    var m = clean_(p.PORT_ID).match(/^PRT-(\d+)$/i);
    if (m) maxPortNum = Math.max(maxPortNum, parseInt(m[1], 10) || 0);
  });

  var maxRackNum = 0;
  allRacks.forEach(function(r) {
    var m = clean_(r.RACK_ID).match(/^RCK-(\d+)$/i);
    if (m) maxRackNum = Math.max(maxRackNum, parseInt(m[1], 10) || 0);
  });
  var maxSwNum = 0;
  allSwitches.forEach(function(sw) {
    var m = clean_(sw.SWITCH_ID).match(/^SW-(\d+)$/i);
    if (m) maxSwNum = Math.max(maxSwNum, parseInt(m[1], 10) || 0);
  });
  var maxVlanNum = 0;
  var existingVlanKeys = {};
  allVlans.forEach(function(v) {
    existingVlanKeys[clean_(v.SWITCH_ID) + "|" + clean_(v.VLAN_ID)] = v;
    var m = clean_(v.VLAN_POLICY_ID).match(/^VLP-(\d+)$/i);
    if (m) maxVlanNum = Math.max(maxVlanNum, parseInt(m[1], 10) || 0);
  });
  var maxCusNum = 0;
  allCustomers.forEach(function(c) {
    var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
    if (m) maxCusNum = Math.max(maxCusNum, parseInt(m[1], 10) || 0);
  });
  var maxSiteNum = 0;
  var existingSiteSigs = {};
  allSites.forEach(function(s) {
    var m = clean_(s.SITE_RECORD_ID).match(/^SIT-(\d+)$/i);
    if (m) maxSiteNum = Math.max(maxSiteNum, parseInt(m[1], 10) || 0);
    if (!isTrue_(s.IS_DELETED)) {
      var sig = [clean_(s.CUSTOMER_ID), normalizeCompactKey_(s.SITE_NAME), normalizeCompactKey_(s.SERVICE_NAME)].join("|");
      existingSiteSigs[sig] = s;
    }
  });
  var maxConnNum = 0;
  var existingConnSigs = {};
  var existingConnsByCustSw = {};
  var existingConnsBySwPort = {};
  var customerById = {};
  allCustomers.forEach(function(c) {
    customerById[clean_(c.CUSTOMER_ID)] = c;
  });
  var activeConnsList = [];
  allConns.forEach(function(cn) {
    var m = clean_(cn.INTERCONNECTION_ID).match(/^CON-(\d+)$/i);
    if (m) maxConnNum = Math.max(maxConnNum, parseInt(m[1], 10) || 0);
    if (!isTrue_(cn.IS_DELETED)) {
      activeConnsList.push(cn);
      var pt = portMap[clean_(cn.PORT_ID)];
      var ptKey = pt ? getPortIdentityKeyForMatch_(pt.PORT_NAME) : "";
      var cSig = [
        clean_(cn.CUSTOMER_ID),
        clean_(cn.SWITCH_ID),
        ptKey,
        clean_(cn.VLAN_MODE).toUpperCase(),
        clean_(cn.VLAN_ID),
        clean_(cn.ALLOWED_VLANS)
      ].join("|");
      existingConnSigs[cSig] = cn;
      var csKey = clean_(cn.CUSTOMER_ID) + "|" + clean_(cn.SWITCH_ID);
      if (!existingConnsByCustSw[csKey]) existingConnsByCustSw[csKey] = [];
      existingConnsByCustSw[csKey].push(cn);
      if (ptKey) {
        var spKey = clean_(cn.SWITCH_ID) + "|" + ptKey;
        if (!existingConnsBySwPort[spKey]) existingConnsBySwPort[spKey] = [];
        existingConnsBySwPort[spKey].push(cn);
      }
    }
  });

  var getConnVlanMap = function(cn) {
    var set = {};
    [clean_(cn.VLAN_ID), clean_(cn.ALLOWED_VLANS)].filter(Boolean).forEach(function(spec) {
      var p = parseVlanSpec_(spec);
      if (p && p.valid && p.vlans) {
        p.vlans.forEach(function(v) { set[String(v)] = true; });
      }
    });
    return set;
  };

  var padId = function(prefix, num) {
    var s = String(num);
    while (s.length < 4) s = "0" + s;
    return prefix + "-" + s;
  };

  var ctx = {
    dcMap: dcMap,
    rackMap: rackMap,
    switchMap: switchMap,
    portMap: portMap,
    portsBySwitch: portsBySwitch,
    newDcs: [],
    newRacks: [],
    newSwitches: [],
    newPorts: [],
    dirtyPortsMap: {},
    dirtySwitchesMap: {},
    newVlans: [],
    newCustomers: [],
    dirtyCustomersMap: {},
    newSites: [],
    dirtySitesMap: {},
    newConnections: [],
    dirtyConnsMap: {},
    nextRackId: function() { return padId("RCK", ++maxRackNum); },
    nextSwitchId: function() { return padId("SW", ++maxSwNum); },
    nextPortId: function() { return padId("PRT", ++maxPortNum); },
    nextVlanId: function() { return padId("VLP", ++maxVlanNum); },
    nextCustomerId: function() { return padId("CUS", ++maxCusNum); },
    nextSiteId: function() { return padId("SIT", ++maxSiteNum); },
    nextConnId: function() { return padId("CON", ++maxConnNum); },
    markPortDirty: function(p) {
      if (p && p._row) ctx.dirtyPortsMap[p.PORT_ID] = p;
    },
    markSwitchDirty: function(sw) {
      if (sw && sw._row) ctx.dirtySwitchesMap[sw.SWITCH_ID] = sw;
    },
    markCustomerDirty: function(c) {
      if (c && c._row) ctx.dirtyCustomersMap[c.CUSTOMER_ID] = c;
    },
    markSiteDirty: function(s) {
      if (s && s._row) ctx.dirtySitesMap[s.SITE_RECORD_ID] = s;
    },
    markConnDirty: function(cn) {
      if (cn && cn._row) ctx.dirtyConnsMap[cn.INTERCONNECTION_ID] = cn;
    }
  };

  function ensureDcAndRack(dcCodeRaw) {
    var code = clean_(dcCodeRaw).toUpperCase();
    if (!code) return { dc: null, rack: null };
    var norm = normalizeCompactKey_(code);
    var dc = dcByCodeNorm[norm] || null;
    if (!dc) {
      var slug = code.replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      var dcId = "DC-" + (slug || ctx.newDcs.length + 1);
      while (dcMap[dcId]) dcId = dcId + "-" + (ctx.newDcs.length + 1);
      dc = {
        DC_ID: dcId,
        DC_CODE: code,
        DC_NAME: code,
        LOCATION: inferBranchFromPop_(code),
        STATUS: "Active",
        NOTES: "Ditambahkan otomatis dari CSV Local Loop"
      };
      ctx.newDcs.push(dc);
      dcMap[dcId] = dc;
      dcByCodeNorm[norm] = dc;
    }
    var dcRacks = racksByDc[dc.DC_ID] || [];
    var rack = dcRacks.find(function(r) { return clean_(r.STATUS).toLowerCase() === "active"; }) || dcRacks[0] || null;
    if (!rack) {
      var rName = "RACK-" + code.replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "") + "-01";
      rack = {
        RACK_ID: ctx.nextRackId(),
        DC_ID: dc.DC_ID,
        RACK_NAME: rName,
        LOCATION: inferBranchFromPop_(code) || "Main POP",
        STATUS: "Active"
      };
      ctx.newRacks.push(rack);
      rackMap[rack.RACK_ID] = rack;
      racksByDc[dc.DC_ID] = [rack];
    }
    return { dc: dc, rack: rack };
  }

  function ensureSwitch(dcObj, defaultRack, rawSwName) {
    var swName = canonicalSwitchAlias_(rawSwName);
    if (!swName || !dcObj) return { sw: null, rack: defaultRack };
    var swNorm = normalizeCompactKey_(swName);
    var swNoPrefix = swNorm.replace(/^SW/, "");
    var dcSwitches = switchesByDc[dcObj.DC_ID] || [];

    var sw = dcSwitches.find(function(x) {
      var h = normalizeCompactKey_(x.HOSTNAME);
      return h === swNorm || (swNoPrefix.length >= 6 && h.replace(/^SW/, "") === swNoPrefix);
    }) || null;

    var meta = inferLocalLoopSwitchMeta_(swName);

    if (sw) {
      var swChanged = false;
      if (!clean_(sw.VENDOR) && meta.vendor) { sw.VENDOR = meta.vendor; swChanged = true; }
      if (!clean_(sw.MODEL) && meta.model) { sw.MODEL = meta.model; swChanged = true; }
      if (swChanged) ctx.markSwitchDirty(sw);
      // Correct stale @19 port rates on DCS-7050S-52* if any port still holds 40G QSFP+
      if (/DCS-7050S-52/i.test(clean_(sw.MODEL))) {
        (portsBySwitch[sw.SWITCH_ID] || []).forEach(function(p) {
          if (clean_(p.PORT_TYPE) === "40G QSFP+") {
            p.PORT_TYPE = "10G SFP+";
            ctx.markPortDirty(p);
          }
        });
      }
      var existingRack = rackMap[clean_(sw.RACK_ID)] || defaultRack;
      return { sw: sw, rack: existingRack };
    }

    var swId = ctx.nextSwitchId();
    sw = {
      SWITCH_ID: swId,
      RACK_ID: defaultRack.RACK_ID,
      HOSTNAME: swName,
      VENDOR: meta.vendor,
      MODEL: meta.model,
      MANAGEMENT_IP: "",
      STATUS: "Active",
      SUPPORTS_HYBRID: meta.supportsHybrid
    };
    ctx.newSwitches.push(sw);
    switchMap[swId] = sw;
    if (!switchesByDc[dcObj.DC_ID]) switchesByDc[dcObj.DC_ID] = [];
    switchesByDc[dcObj.DC_ID].push(sw);
    portsBySwitch[swId] = [];

    // Populate verified full chassis ports when exact datasheet model is known
    if (meta.fullGenerate && meta.model) {
      var spec = detectSwitchPortSpec_(meta.vendor, meta.model, swName);
      if (spec && spec.portCount > 0) {
        var expanded = [];
        spec.banks.forEach(function(bk) {
          for (var bi = 0; bi < bk.count; bi++) expanded.push(bk.portType);
        });
        var startNum = spec.startNumber !== undefined ? spec.startNumber : 1;
        for (var pi = 0; pi < spec.portCount; pi++) {
          var pObj = {
            PORT_ID: ctx.nextPortId(),
            SWITCH_ID: swId,
            PORT_NAME: spec.prefix + (startNum + pi),
            PORT_TYPE: expanded[pi] || spec.portType,
            OPERATIONAL_STATUS: "Up",
            ASSIGNMENT_POLICY: "Shared",
            ASSIGNMENT_STATUS: "Available",
            PORT_ROLE: "Client",
            UPLINK_TARGET: "",
            NOTES: "Auto-deteksi " + meta.model
          };
          ctx.newPorts.push(pObj);
          portMap[pObj.PORT_ID] = pObj;
          portsBySwitch[swId].push(pObj);
        }
      }
    }

    return { sw: sw, rack: defaultRack };
  }

  function registerVlanPolicies(swObj, vlanStr, vlanMode, labelNote) {
    if (!swObj || !clean_(vlanStr)) return;
    var parsedV = parseVlanSpec_(vlanStr);
    if (!parsedV.valid || !parsedV.vlans.length || parsedV.vlans.length > 100) return;
    var modeAllowed = vlanMode || "All";
    parsedV.vlans.forEach(function(vNum) {
      var vKey = swObj.SWITCH_ID + "|" + vNum;
      if (existingVlanKeys[vKey]) return;
      var pol = {
        VLAN_POLICY_ID: ctx.nextVlanId(),
        SWITCH_ID: swObj.SWITCH_ID,
        VLAN_ID: vNum,
        VLAN_NAME: (labelNote || "LOCAL-LOOP").slice(0, 48),
        MODE_ALLOWED: modeAllowed === "QinQ" ? "QinQ,Trunk" : (modeAllowed || "All"),
        STATUS: "Active"
      };
      ctx.newVlans.push(pol);
      existingVlanKeys[vKey] = pol;
    });
  }

  // Group rows by Company
  var companyGroups = [];
  var compMap = {};
  records.forEach(function(rec) {
    var compKey = normalizeCompanyKeysStrict_(rec.companyName).base || normalizeCompactKey_(rec.companyName);
    if (!compMap[compKey]) {
      compMap[compKey] = {
        key: compKey,
        companyName: rec.companyName,
        rows: []
      };
      companyGroups.push(compMap[compKey]);
    }
    compMap[compKey].rows.push(rec);
  });

  var customerSearchPool = allCustomers.slice();
  var matchedCustomersCount = 0;
  var createdCustomersCount = 0;
  var insertedSitesCount = 0;
  var insertedConnsCount = 0;
  var updatedConnsCount = 0;

  companyGroups.forEach(function(grp) {
    var activeRows = grp.rows.filter(function(r) { return !r.isTerminated; });
    var hasActive = activeRows.length > 0;
    var primaryRow = activeRows[0] || grp.rows[0];
    var popBranch = "";
    for (var ri = 0; ri < grp.rows.length && !popBranch; ri++) {
      popBranch = inferBranchFromPop_(grp.rows[ri].dcCode);
    }

    var cust = findMatchingCustomerId_(grp.companyName, customerSearchPool);
    if (cust) {
      matchedCustomersCount++;
      var dirty = false;
      var ext = parseExtendedFieldsSafe_(cust);
      if (!clean_(cust.SERVICE_TYPE) && primaryRow.serviceName) {
        cust.SERVICE_TYPE = primaryRow.serviceName;
        dirty = true;
      }
      if (!clean_(cust.BANDWIDTH) && primaryRow.bandwidth) {
        cust.BANDWIDTH = primaryRow.bandwidth;
        dirty = true;
      }
      if (!clean_(cust.SITE_NAME) && primaryRow.siteName) {
        cust.SITE_NAME = primaryRow.siteName;
        dirty = true;
      }
      if (!clean_(cust.BRANCH) && popBranch) {
        cust.BRANCH = popBranch;
        dirty = true;
      }
      if (!isTrue_(ext.LOCALLOOP)) {
        ext.LOCALLOOP = true;
        if (!clean_(ext.LAYANAN) && primaryRow.serviceName) ext.LAYANAN = primaryRow.serviceName;
        if (!clean_(ext.BANDWIDTH) && primaryRow.bandwidth) ext.BANDWIDTH = primaryRow.bandwidth;
        if (!clean_(ext.SITE) && primaryRow.siteName) ext.SITE = primaryRow.siteName;
        cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
        dirty = true;
      }
      if (dirty) {
        cust.UPDATED_AT = now;
        cust.UPDATED_BY = actor;
        ctx.markCustomerDirty(cust);
      }
    } else {
      createdCustomersCount++;
      var newCid = ctx.nextCustomerId();
      var extNew = {
        PERUSAHAAN: grp.companyName,
        LOCALLOOP: true,
        LAYANAN: primaryRow.serviceName,
        BANDWIDTH: primaryRow.bandwidth,
        SITE: primaryRow.siteName,
        DATA_CENTER_POP: primaryRow.dcCode,
        SWITCH: primaryRow.switchName,
        PORT: primaryRow.portName,
        VLAN_MODE: primaryRow.vlanMode,
        VLAN: primaryRow.vlanRaw,
        STATUS_BERLANGGANAN: hasActive ? "Active" : "Terminate"
      };
      cust = {
        CUSTOMER_ID: newCid,
        CUSTOMER_TYPE: "Local Loop",
        CUSTOMER_NAME: grp.companyName,
        COMPANY_NAME: grp.companyName,
        CUSTOMER_CATEGORY: grp.rows.length > 1 ? ("ISP / Local Loop (" + grp.rows.length + " Site)") : "ISP / Operator",
        CUSTOMER_STATUS: hasActive ? "Active" : "Inactive",
        CONTACT_PERSON: "",
        PHONE: "",
        ALTERNATIVE_PHONE: "",
        EMAIL: "",
        ADDRESS: "",
        CITY: "",
        PROVINCE: "",
        CUSTOMER_SOURCE: "Local Loop CSV",
        ASSIGNED_STAFF: "",
        SERVICE_TYPE: primaryRow.serviceName,
        NOTES: "Diimpor dari CSV Local Loop (" + grp.rows.length + " baris layanan). Lengkapi kontak & detail teknis.",
        CREATED_AT: now,
        CREATED_BY: actor,
        UPDATED_AT: now,
        UPDATED_BY: actor,
        DELETED_AT: "",
        DELETED_BY: "",
        IS_DELETED: false,
        COMPLETENESS_STATUS: "Incomplete",
        SOURCE_SHEET: "",
        SOURCE_ROW: "",
        SOURCE_KEY: "",
        ID_PELANGGAN: "",
        BRAND: "",
        BRANCH: popBranch,
        SEGMENT: "Local Loop",
        BANDWIDTH: primaryRow.bandwidth,
        SITE_NAME: primaryRow.siteName,
        IP_ADDRESS: "",
        SN_ONU: "",
        CONTRACT_STATUS: hasActive ? "Active" : "Terminate",
        MRR_AFTER_TAX: "",
        EXTENDED_FIELDS_JSON: serializeExtendedFieldsCompact_(extNew),
        LAST_SYNCED_AT: nowIso
      };
      ctx.newCustomers.push(cust);
      customerSearchPool.push(cust);
    }

    // Add Sites & Interconnections for each CSV row under this company
    grp.rows.forEach(function(rec) {
      var siteSig = [clean_(cust.CUSTOMER_ID), normalizeCompactKey_(rec.siteName), normalizeCompactKey_(rec.serviceName)].join("|");
      var techSummary = [rec.dcCode, rec.switchName, rec.portName, rec.vlanMode, rec.vlanRaw ? ("VLAN " + rec.vlanRaw) : ""].filter(Boolean).join(" / ");
      var existingSiteObj = existingSiteSigs[siteSig];
      if (!existingSiteObj && (rec.explicitSite || grp.rows.length > 1 || rec.vlanRaw || rec.dcCode || rec.isTerminated)) {
        var siteObj = {
          SITE_RECORD_ID: ctx.nextSiteId(),
          CUSTOMER_ID: clean_(cust.CUSTOMER_ID),
          COMPANY_NAME: grp.companyName,
          SOURCE_SHEET: "LOCALLOOP",
          SOURCE_TAB: "CSV-LocalLoop",
          NO_FB: "",
          EXTERNAL_CUSTOMER_ID: "",
          SITE_NAME: rec.siteName,
          BANDWIDTH: rec.bandwidth,
          SERVICE_NAME: rec.serviceName,
          TECH_CLIENT_NAME: "",
          SITE_BY_OLT: rec.switchName,
          SN_ONU: "",
          TECH_SERVICE: techSummary,
          IP_ADDRESS: "",
          ADDITIONAL_IP: "",
          START_DATE: "",
          END_DATE: "",
          INSTALL_ADDRESS: "",
          PRICE_EXC_PPN: "",
          SITE_STATUS: rec.siteStatus,
          MATCH_STATUS: "Matched",
          MATCH_NOTE: "Diimpor dari CSV Local Loop",
          STATUS_REASON: rec.isTerminated ? (rec.keterangan || "Terminate di CSV") : "",
          STATUS_CHANGED_AT: nowIso,
          NOTES: [
            rec.pairSwitchName ? ("Pasangan: " + [rec.pairDcCode, rec.pairSwitchName, rec.pairPortName].filter(Boolean).join(" / ")) : "",
            rec.extraNote ? ("Catatan CSV: " + rec.extraNote) : ""
          ].filter(Boolean).join(" · "),
          CREATED_AT: now,
          CREATED_BY: actor,
          UPDATED_AT: "",
          UPDATED_BY: "",
          IS_DELETED: false
        };
        ctx.newSites.push(siteObj);
        existingSiteSigs[siteSig] = siteObj;
        insertedSitesCount++;
      } else if (existingSiteObj && techSummary && clean_(existingSiteObj.TECH_SERVICE) !== techSummary && rec.topologyInherited) {
        existingSiteObj.SITE_BY_OLT = clean_(existingSiteObj.SITE_BY_OLT) || rec.switchName;
        existingSiteObj.TECH_SERVICE = techSummary;
        existingSiteObj.UPDATED_AT = now;
        existingSiteObj.UPDATED_BY = actor;
        ctx.markSiteDirty(existingSiteObj);
      }

      // Helper to add 1 endpoint connection (Primary or Paired Endpoint B)
      function addEndpointConnection(dcCode, swName, portRaw, isPairEndpoint, peerDesc) {
        if (!dcCode && !swName && !portRaw) return;
        var dcRes = ensureDcAndRack(dcCode);
        var swRes = (dcRes.dc && swName) ? ensureSwitch(dcRes.dc, dcRes.rack, swName) : { sw: null, rack: dcRes.rack };
        var swObj = swRes.sw;
        var rackObj = swRes.rack || dcRes.rack;
        var portPolicy = (rec.vlanMode === "Trunk" || rec.vlanMode === "QinQ") ? "Shared" : "Dedicated";
        var swMeta = swObj ? inferLocalLoopSwitchMeta_(swObj.HOSTNAME) : null;
        var portObj = (swObj && portRaw) ? ensurePortForImport_(ctx, swObj, portRaw, inferPortRateForImport_(portRaw, swMeta), portPolicy) : null;

        var vlanIdVal = (rec.vlanMode === "Access" || rec.vlanMode === "QinQ" || rec.vlanMode === "Hybrid") ? rec.vlanRaw : "";
        var allowedVlansVal = (rec.vlanMode === "Trunk" || rec.vlanMode === "Hybrid") ? rec.vlanRaw : "";
        if (rec.vlanRaw && !rec.vlanMode) {
          vlanIdVal = rec.vlanRaw;
        }
        if (swObj && rec.vlanRaw) {
          registerVlanPolicies(swObj, rec.vlanRaw, rec.vlanMode || "All", rec.companyName);
        }

        var portKey = portObj ? getPortIdentityKeyForMatch_(portObj.PORT_NAME) : "";
        var swIdStr = swObj ? clean_(swObj.SWITCH_ID) : "";
        var cSig = [
          clean_(cust.CUSTOMER_ID),
          swIdStr,
          portKey,
          clean_(rec.vlanMode).toUpperCase(),
          vlanIdVal,
          allowedVlansVal
        ].join("|");
        if (existingConnSigs[cSig]) return;

        var recParsedVlans = rec.vlanRaw ? parseVlanSpec_(rec.vlanRaw) : { valid: false, vlans: [] };
        var recVlanList = (recParsedVlans.valid && recParsedVlans.vlans) ? recParsedVlans.vlans.map(function(v) { return String(v); }) : [];

        // Check existing connections for this customer+switch (e.g. CLI-upgraded mode or legacy portless CSV row)
        if (swObj) {
          var csList = existingConnsByCustSw[clean_(cust.CUSTOMER_ID) + "|" + swIdStr] || [];
          for (var ci = 0; ci < csList.length; ci++) {
            var exCn = csList[ci];
            if (isTrue_(exCn.IS_DELETED)) continue;
            var exPt = portMap[clean_(exCn.PORT_ID)];
            var exPtKey = exPt ? getPortIdentityKeyForMatch_(exPt.PORT_NAME) : "";
            var samePortOrUpgrade = (portKey && exPtKey === portKey) || (!exPtKey && portKey) || (!portKey && !exPtKey);
            if (!samePortOrUpgrade) continue;

            var exVlanMap = getConnVlanMap(exCn);
            var coversAll = recVlanList.length > 0 && recVlanList.every(function(v) { return !!exVlanMap[v]; });
            var sameRawVlan = !recVlanList.length && clean_(exCn.VLAN_ID) === vlanIdVal && clean_(exCn.ALLOWED_VLANS) === allowedVlansVal;
            var cliSinglePortAuth = portKey && exPtKey === portKey &&
              clean_(exCn.CONNECTION_STATUS).toLowerCase() !== "inactive" &&
              clean_(exCn.INTERCONNECTION_NOTES).indexOf("CLI:") !== -1 &&
              (clean_(exCn.VLAN_MODE) === "Access" || clean_(exCn.VLAN_MODE) === "QinQ") &&
              (rec.vlanMode === "Access" || rec.vlanMode === "QinQ");
            if (coversAll || sameRawVlan || cliSinglePortAuth) {
              // Upgrade portless legacy connection cleanly when port is now known
              if (!clean_(exCn.PORT_ID) && portObj) {
                exCn.PORT_ID = clean_(portObj.PORT_ID);
                exCn.RACK_ID = rackObj ? clean_(rackObj.RACK_ID) : exCn.RACK_ID;
                exCn.DATA_CENTER_ID = dcRes.dc ? clean_(dcRes.dc.DC_ID) : exCn.DATA_CENTER_ID;
                exCn.KETERANGAN_DATA_CENTER = [
                  dcRes.dc ? clean_(dcRes.dc.DC_CODE) : "",
                  rackObj ? clean_(rackObj.RACK_NAME) : "",
                  swObj ? clean_(swObj.HOSTNAME) : "",
                  portObj ? clean_(portObj.PORT_NAME) : "",
                  formatVlanSummarySegment_(exCn),
                  clean_(exCn.VLAN_MODE)
                ].filter(Boolean).join(" / ");
                exCn.UPDATED_AT = now;
                exCn.UPDATED_BY = actor;
                ctx.markConnDirty(exCn);
                existingConnSigs[cSig] = exCn;
                updatedConnsCount++;
              }
              return;
            }
          }

          // Also guard against duplicating a port already carrying this exact VLAN under a short CLI-created client name
          if (portKey && recVlanList.length > 0) {
            var spList = existingConnsBySwPort[swIdStr + "|" + portKey] || [];
            for (var si = 0; si < spList.length; si++) {
              var spCn = spList[si];
              if (isTrue_(spCn.IS_DELETED) || clean_(spCn.CONNECTION_STATUS).toLowerCase() === "inactive") continue;
              var spOwner = customerById[clean_(spCn.CUSTOMER_ID)];
              var isCliPlaceholder = spOwner && clean_(spOwner.CUSTOMER_SOURCE) === "Switch CLI Config";
              if (clean_(spCn.CUSTOMER_ID) !== clean_(cust.CUSTOMER_ID) && !isCliPlaceholder) continue;
              var spVMap = getConnVlanMap(spCn);
              if (recVlanList.every(function(v) { return !!spVMap[v]; })) {
                return;
              }
            }
          }
        }

        var connId = ctx.nextConnId();
        var connObj = {
          INTERCONNECTION_ID: connId,
          CUSTOMER_ID: clean_(cust.CUSTOMER_ID),
          DATA_CENTER_ID: dcRes.dc ? clean_(dcRes.dc.DC_ID) : "",
          RACK_ID: rackObj ? clean_(rackObj.RACK_ID) : "",
          SWITCH_ID: swIdStr,
          PORT_ID: portObj ? clean_(portObj.PORT_ID) : "",
          VLAN_MODE: rec.vlanMode,
          VLAN_ID: vlanIdVal,
          NATIVE_VLAN: "",
          ALLOWED_VLANS: allowedVlansVal,
          KETERANGAN_DATA_CENTER: "",
          INTERCONNECTION_NOTES: [
            isPairEndpoint ? "[Endpoint B / Pasangan]" : "",
            rec.siteName && rec.siteName !== "Main Site" ? ("Site: " + rec.siteName) : "",
            rec.serviceName,
            peerDesc || "",
            rec.vlanModeInferred ? "Mode VLAN disimpulkan otomatis" : "",
            rec.keterangan ? ("Ket: " + rec.keterangan) : "",
            rec.extraNote ? ("Info CSV: " + rec.extraNote) : ""
          ].filter(Boolean).join(" · "),
          CONNECTION_STATUS: rec.connectionStatus,
          CREATED_AT: now,
          CREATED_BY: actor,
          UPDATED_AT: now,
          UPDATED_BY: actor,
          IS_DELETED: false
        };

        var ketParts = [
          dcRes.dc ? clean_(dcRes.dc.DC_CODE) : "",
          rackObj ? clean_(rackObj.RACK_NAME) : "",
          swObj ? clean_(swObj.HOSTNAME) : "",
          portObj ? clean_(portObj.PORT_NAME) : "",
          formatVlanSummarySegment_(connObj),
          clean_(connObj.VLAN_MODE)
        ].filter(Boolean);
        connObj.KETERANGAN_DATA_CENTER = ketParts.join(" / ");

        ctx.newConnections.push(connObj);
        existingConnSigs[cSig] = connObj;
        var csAddKey = clean_(cust.CUSTOMER_ID) + "|" + swIdStr;
        if (!existingConnsByCustSw[csAddKey]) existingConnsByCustSw[csAddKey] = [];
        existingConnsByCustSw[csAddKey].push(connObj);
        if (portKey && swIdStr) {
          var spAddKey = swIdStr + "|" + portKey;
          if (!existingConnsBySwPort[spAddKey]) existingConnsBySwPort[spAddKey] = [];
          existingConnsBySwPort[spAddKey].push(connObj);
        }
        insertedConnsCount++;
      }

      if (rec.dcCode || rec.switchName || rec.portName) {
        var peerDescA = (rec.pairDcCode || rec.pairSwitchName || rec.pairPortName)
          ? ("Pasangan: " + [rec.pairDcCode, rec.pairSwitchName, rec.pairPortName].filter(Boolean).join(" / "))
          : "";
        addEndpointConnection(rec.dcCode, rec.switchName, rec.portName, false, peerDescA);
      }
      if (rec.pairDcCode || rec.pairSwitchName || rec.pairPortName) {
        var peerDescB = "Pasangan dari: " + [rec.dcCode, rec.switchName, rec.portName].filter(Boolean).join(" / ");
        addEndpointConnection(rec.pairDcCode, rec.pairSwitchName, rec.pairPortName, true, peerDescB);
      }
    });
  });

  // Persist in batch order: master topology -> customers -> sites -> connections
  if (ctx.newDcs.length > 0) appendObjectsBatch_(DB.DC, ctx.newDcs);
  if (ctx.newRacks.length > 0) appendObjectsBatch_(DB.RACK, ctx.newRacks);
  if (ctx.newSwitches.length > 0) appendObjectsBatch_(DB.SWITCH, ctx.newSwitches);
  var dirtySwitches = Object.keys(ctx.dirtySwitchesMap).map(function(k) { return ctx.dirtySwitchesMap[k]; });
  if (dirtySwitches.length > 0) writeObjectsBatch_(DB.SWITCH, dirtySwitches);
  if (ctx.newPorts.length > 0) appendObjectsBatch_(DB.PORT, ctx.newPorts);
  var dirtyPorts = Object.keys(ctx.dirtyPortsMap).map(function(k) { return ctx.dirtyPortsMap[k]; });
  if (dirtyPorts.length > 0) writeObjectsBatch_(DB.PORT, dirtyPorts);
  if (ctx.newVlans.length > 0) appendObjectsBatch_(DB.VLAN, ctx.newVlans);

  if (ctx.newCustomers.length > 0) appendObjectsBatch_(DB.CUSTOMERS, ctx.newCustomers);
  var dirtyCusts = Object.keys(ctx.dirtyCustomersMap).map(function(k) { return ctx.dirtyCustomersMap[k]; });
  if (dirtyCusts.length > 0) writeObjectsBatch_(DB.CUSTOMERS, dirtyCusts);
  if (ctx.newSites.length > 0) appendObjectsBatch_(DB.SITES, ctx.newSites);
  var dirtySites = Object.keys(ctx.dirtySitesMap).map(function(k) { return ctx.dirtySitesMap[k]; });
  if (dirtySites.length > 0) writeObjectsBatch_(DB.SITES, dirtySites);
  if (ctx.newConnections.length > 0) appendObjectsBatch_(DB.CONNECTIONS, ctx.newConnections);
  var dirtyConns = Object.keys(ctx.dirtyConnsMap).map(function(k) { return ctx.dirtyConnsMap[k]; });
  if (dirtyConns.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConns);

  runBatchValidationNoLock_(actor, { skipNotifications: true });

  if (mode === "seed") {
    upsertSetting_("LOCAL_LOOP_CSV_SEED_IMPORTED", "true", actor);
    upsertSetting_("LOCAL_LOOP_CSV_SEED_VERSION", LOCAL_LOOP_SEED_SCHEMA_VERSION, actor);
  }
  invalidateAllCaches_();

  var msg = "Impor CSV Local Loop selesai: +" + ctx.newDcs.length + " DC/POP, +" +
    ctx.newSwitches.length + " Switch, +" + ctx.newPorts.length + " Port, +" +
    ctx.newVlans.length + " VLAN, +" + createdCustomersCount + " Pelanggan baru (" +
    matchedCustomersCount + " cocok DB), +" + insertedSitesCount + " Site, +" +
    insertedConnsCount + " Interkoneksi" +
    (updatedConnsCount > 0 ? (" (" + updatedConnsCount + " diperbarui)") : "") + ".";
  logAction_(actor, "IMPORT", "LOCAL_LOOP_CSV", mode.toUpperCase(), msg);

  return {
    success: true,
    totalRows: records.length,
    totalCompanies: companyGroups.length,
    dcsCreated: ctx.newDcs.length,
    racksCreated: ctx.newRacks.length,
    switchesCreated: ctx.newSwitches.length,
    portsCreated: ctx.newPorts.length,
    vlansCreated: ctx.newVlans.length,
    customersMatched: matchedCustomersCount,
    customersCreated: createdCustomersCount,
    sitesCreated: insertedSitesCount,
    connectionsCreated: insertedConnsCount,
    connectionsUpdated: updatedConnsCount,
    message: msg
  };
}

function apiImportLocalLoopCsv(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "interconnection:manage");
  options = options || {};
  var mode = clean_(options.mode).toLowerCase() || "csv";
  if (mode === "seed" && !auth.permissions["master:manage"] && !auth.permissions["customer:create"]) {
    throw new Error("Akses ditolak untuk mengimpor dataset seed Local Loop.");
  }
  return withLock_(function() {
    if (mode === "seed" && !isTrue_(options.force)) {
      var settings = getSettingsMap_();
      if (isTrue_(settings.LOCAL_LOOP_CSV_SEED_IMPORTED) &&
          clean_(settings.LOCAL_LOOP_CSV_SEED_VERSION) === LOCAL_LOOP_SEED_SCHEMA_VERSION) {
        return { success: true, skipped: true, totalRows: 0, message: "Dataset CSV Local Loop awal sudah diimpor sebelumnya." };
      }
    }
    return importLocalLoopRecordsInternal_(auth.actor, options);
  });
}
