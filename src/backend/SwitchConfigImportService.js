/******************************************************
 * SWITCHCONFIGIMPORTSERVICE.JS
 * Multi-vendor Switch CLI Parser & Importer
 * (Arista EOS, Cisco IOS/NX-OS, Ruijie RGOS, Huawei VRP,
 *  Juniper Junos, H3C Comware, Aruba/HP, MikroTik)
 * ke MASTER_SWITCH, MASTER_PORT (+ Bonding/LAG),
 * MASTER_VLAN, & INTERKONEKSI.
 ******************************************************/

function isSensitiveConfigLine_(line) {
  var s = clean_(line).toLowerCase();
  if (!s) return false;
  return /^(enable\s+secret|enable\s+password|username\s+.*(secret|password)|local-user\s+.*password|snmp-server\s+community|snmp-agent\s+community|tacacs-server\s+key|radius-server\s+key|password\s+|secret\s+|super\s+password|set\s+system\s+login\s+user\s+.*encrypted-password|encrypted-password\s+|community\s+)/.test(s) ||
    /##\s*secret-data/i.test(s);
}

function normalizeHuaweiVlanList_(rawSpec) {
  var s = clean_(rawSpec)
    .replace(/\bto\b/gi, "-")
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, ",")
    .replace(/,+/g, ",")
    .replace(/^,|,$/g, "");
  return s;
}

function parseCliPortCanonicalInfo_(portName) {
  var s = clean_(portName).replace(/\s+/g, "");
  if (!s) return { key: "", cage: 0, lane: 0, isBreakout: false, canonical: "" };

  // Juniper style: et-0/0/28, xe-0/0/1, ge-0/0/0 (and optional breakout lane xe-0/0/5:0)
  var jun = s.match(/^(et|xe|ge)-(\d+)\/(\d+)\/(\d+)(?::(\d+))?$/i);
  if (jun) {
    var jCage = parseInt(jun[4], 10);
    var hasColon = jun[5] !== undefined;
    var jLane = hasColon ? parseInt(jun[5], 10) : 0;
    var jp = jun[1].toLowerCase() + "-" + jun[2] + "/" + jun[3] + "/" + jCage + (hasColon ? (":" + jLane) : "");
    return { key: "JUN:" + jp, cage: jCage, lane: jLane, isBreakout: hasColon, canonical: jp };
  }

  // Huawei style: 10GE1/0/1, 25GE1/0/1, 40GE1/0/1, 100GE1/0/1, XGigabitEthernet0/0/1, GigabitEthernet0/0/1
  var hw = s.match(/^(10GE|25GE|40GE|100GE|XGE|XGigabitEthernet|GigabitEthernet|GE)(\d+)\/(\d+)\/(\d+)$/i);
  if (hw) {
    var hNum = parseInt(hw[4], 10);
    var hCanon = hw[1] + hw[2] + "/" + hw[3] + "/" + hNum;
    return { key: "HW:" + hw[2] + "/" + hw[3] + "/" + hNum, cage: hNum, lane: 0, isBreakout: false, canonical: hCanon };
  }

  // Ruijie / Cisco 2-part non-Ethernet: Gi0/1, Te0/14, TF0/1, TenGigabitEthernet0/14, GigabitEthernet0/1, Fo0/49, Hu0/49
  var rj = s.match(/^(TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|Te|TF|Gi|Fa|Fo|Hu)(\d+)\/(\d+)$/i);
  if (rj) {
    var rPref = rj[1];
    if (/^TenGigabitEthernet$/i.test(rPref)) rPref = "Te";
    else if (/^TFGigabitEthernet$/i.test(rPref)) rPref = "TF";
    else if (/^GigabitEthernet$/i.test(rPref)) rPref = "Gi";
    else if (/^FastEthernet$/i.test(rPref)) rPref = "Fa";
    else if (/^FortyGigabitEthernet$/i.test(rPref)) rPref = "Fo";
    else if (/^HundredGigabitEthernet$/i.test(rPref)) rPref = "Hu";
    var rPort = parseInt(rj[3], 10);
    return { key: "RJ:" + rPref.toLowerCase() + rj[2] + "/" + rPort, cage: rPort, lane: 0, isBreakout: false, canonical: rPref + rj[2] + "/" + rPort };
  }

  // Arista / Cisco Ethernet: Ethernet29/2, Et20/1, Ethernet1/52, Et1, Ethernet12
  var ethSlash = s.match(/^(?:Ethernet|Eth|Et)(\d{1,3})\/(\d{1,3})$/i);
  if (ethSlash) {
    var a = parseInt(ethSlash[1], 10);
    var b = parseInt(ethSlash[2], 10);
    return {
      key: "ETH:" + a + "/" + b,
      cage: a,
      lane: b,
      isBreakout: a >= 2 && b >= 1 && b <= 4,
      canonical: "Ethernet" + a + "/" + b
    };
  }

  var ethSingle = s.match(/^(?:Ethernet|Eth|Et)(\d{1,3})$/i);
  if (ethSingle) {
    var n = parseInt(ethSingle[1], 10);
    return { key: "NUM:" + n, cage: n, lane: 0, isBreakout: false, canonical: "Ethernet" + n };
  }

  // Ruijie / Cisco 3-part stack ports: Te1/0/1, Fo1/0/49, TenGigabitEthernet1/0/1, FortyGigabitEthernet1/0/49, Gi1/0/1
  var c3 = s.match(/^(TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|Ethernet|Eth|Et|Gi|Te|TF|Fo|Hu|Fa)(\d+)\/(\d+)\/(\d+)$/i);
  if (c3) {
    var cp = c3[1];
    if (/^TenGigabitEthernet$/i.test(cp)) cp = "Te";
    else if (/^TFGigabitEthernet$/i.test(cp)) cp = "TF";
    else if (/^FortyGigabitEthernet$/i.test(cp)) cp = "Fo";
    else if (/^HundredGigabitEthernet$/i.test(cp)) cp = "Hu";
    else if (/^GigabitEthernet$/i.test(cp)) cp = "Gi";
    else if (/^FastEthernet$/i.test(cp)) cp = "Fa";
    else if (/^(?:Ethernet|Eth|Et)$/i.test(cp)) cp = "Ethernet";
    var n3 = parseInt(c3[4], 10);
    var canonical3 = cp + c3[2] + "/" + c3[3] + "/" + n3;
    return { key: "STK:" + canonical3.toLowerCase(), cage: n3, lane: 0, isBreakout: false, canonical: canonical3 };
  }

  if (/^\d+$/.test(s)) {
    var np = parseInt(s, 10);
    return { key: "NUM:" + np, cage: np, lane: 0, isBreakout: false, canonical: s };
  }

  return { key: "EXACT:" + s.toLowerCase(), cage: 0, lane: 0, isBreakout: false, canonical: clean_(portName) };
}

function normalizeCliPortNumKey_(portName) {
  var s = clean_(portName).replace(/\s+/g, "");
  if (!s) return "";
  var brk = s.match(/^(?:Ethernet|Eth|Et)(\d{1,3}\/[1-4])$/i);
  if (brk && parseInt(brk[1].split("/")[0], 10) >= 2) {
    return "BRK:" + brk[1];
  }
  var m = s.match(/^(?:Ethernet|Eth|Et|GigabitEthernet|Gi|FastEthernet|Fa)(?:1\/(?:0\/)?)?(\d+)$/i);
  if (m) return "NUM:" + parseInt(m[1], 10);
  if (/^\d+$/.test(s)) return "NUM:" + parseInt(s, 10);
  return parseCliPortCanonicalInfo_(portName).key;
}

function classifyCliPortRole_(iface) {
  if (iface.channelGroup) {
    var poDesc = clean_(iface.portChannel && iface.portChannel.description);
    if (poDesc && /^(?:BACKHAH?UL-|LL-|XCONN-)/i.test(poDesc)) {
      var poTail = poDesc.replace(/^(?:BACKHAH?UL-|LL-|XCONN-)/i, "").trim();
      var poInfra = typeof classifyNetworkPortDescription_ === "function"
        ? classifyNetworkPortDescription_(poTail, { isFromSwitch: true })
        : null;
      if (!poInfra) return "Client";
    }
    return "Uplink";
  }
  var desc = clean_(iface.description || iface.statusName);
  if (!desc) {
    // Unlabeled multi-VLAN trunk bridge ports (e.g. Junos QFX/EX distribution trunks) are Uplinks, not un-named Clients
    if (iface.vlanMode === "Trunk" && /[,-]/.test(clean_(iface.allowedVlans))) return "Uplink";
    return "Client";
  }
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  var clientRe = infra.CLIENT_DESC_REGEX ? new RegExp(infra.CLIENT_DESC_REGEX, "i") : /^(?:BACKHAH?UL-|LL-|XCONN-)/i;
  if (clientRe.test(desc)) {
    var strippedClientDesc = desc.replace(/^(?:BACKHAH?UL-|LL-|XCONN-)/i, "").trim();
    var subInfra = typeof classifyNetworkPortDescription_ === "function"
      ? classifyNetworkPortDescription_(strippedClientDesc, { isFromSwitch: true })
      : null;
    if (subInfra && subInfra.category !== "CLI_ARTIFACT") {
      iface.infraClass = subInfra;
      return subInfra.portRole;
    }
    return "Client";
  }
  if (typeof classifyNetworkPortDescription_ === "function") {
    var netCls = classifyNetworkPortDescription_(desc, { isFromSwitch: true });
    if (netCls) {
      iface.infraClass = netCls;
      return netCls.portRole;
    }
  }
  var uplinkRe = infra.UPLINK_DESC_REGEX
    ? new RegExp(infra.UPLINK_DESC_REGEX, "i")
    : /^(?:ARISTA|BB-|BACKBONE|UPLINK|DOWNLINK|CORE-|SW-|HUAWEI-|TO-CORE|TO-RUIJIE|TO-ARISTA|TO-MX|TO-HUAWEI|TO-QFX|TO-HW-|BONDING-|TRUNK-TO-|PEER-|LINK-TO-|PO\d|AG\d|ETH-TRUNK|RO-|UP-)/i;
  if (uplinkRe.test(desc)) {
    return "Uplink";
  }
  return "Client";
}

function deriveClientNameFromCliPort_(desc, vlanName) {
  var rawDesc = clean_(desc);
  var rawVlan = clean_(vlanName);
  var base = rawDesc
    .replace(/^BACKHAH?UL[-_\s]+/i, "")
    .replace(/^QINQI?[-_\s]+/i, "")
    .replace(/^QNQI[-_\s]+/i, "")
    .replace(/^SVLAN[-_\s]+/i, "")
    .replace(/^LL[-_\s]+/i, "")
    .trim();

  if (!base && rawVlan) {
    base = rawVlan
      .replace(/^BACKHAH?UL[-_\s]+/i, "")
      .replace(/^QINQI?[-_\s]+/i, "")
      .replace(/^QNQI[-_\s]+/i, "")
      .replace(/^SVLAN[-_\s]+/i, "")
      .trim();
  }
  if (!base) return "";

  var vlanHasPt = /(?:^|[-_\s])PT[-_\s]/i.test(rawVlan);
  if (vlanHasPt && !/^PT\b/i.test(base)) {
    base = "PT " + base;
  }

  var upperAcronyms = Object.assign({
    PT: true, CV: true, TBK: true, AWS: true,
    BDG: true, JKT: true, IIX: true, IPT: true,
    NOC: true, ISP: true
  }, (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES && LOCAL_INFRA_OVERRIDES.EXTRA_ACRONYMS) || {});

  var words = base.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().split(" ");
  return words.map(function(w) {
    var u = w.toUpperCase();
    if (upperAcronyms[u]) return u;
    if (w.toLowerCase() === "via") return "via";
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(" ");
}

function resolveCliPortRate_(iface, detectedSpec, cageNumber, fallbackRate, isBrokenOutCage) {
  var optic = clean_(iface.opticType).toUpperCase();
  var speed = clean_(iface.speed).toUpperCase().replace(/^A-/, "");

  // 1. Explicit optic / transceiver type from show interfaces status
  if (optic && optic !== "NOT PRESENT" && optic !== "UNKNOWN" && optic !== "N/A") {
    if (/100G|QSFP28/.test(optic)) return "100G QSFP28";
    if (/40G|QSFP\+/.test(optic)) return "40G QSFP+";
    if (/25G|SFP28/.test(optic)) return "25G SFP28";
    if (/10GBASE-T/.test(optic)) return "10G Copper";
    if (/10G|SFP\+/.test(optic)) return "10G SFP+";
    if (/10\/100\/1000|1000BASE-T|RJ45/.test(optic)) return "1G Copper";
    if (/1000BASE|1G|SFP/.test(optic)) return "1G SFP";
  }

  // 2. Explicit speed column (e.g. 100G, 40G, 25G, 10G, 1000, 1G)
  if (speed && speed !== "AUTO" && speed !== "UNASSIGNED") {
    if (/^100G$|^100000/.test(speed)) return "100G QSFP28";
    if (/^40G$|^40000/.test(speed)) return "40G QSFP+";
    if (/^25G$|^25000/.test(speed)) return "25G SFP28";
    if (/^10G$|^10000/.test(speed)) return "10G SFP+";
    if (/^1G$|^1000$/.test(speed)) return /COPPER/.test(String(fallbackRate || "").toUpperCase()) ? "1G Copper" : "1G SFP";
  }

  // 3. Interface prefix hint (100GE, 40GE, 25GE, 10GE, Hu, Fo, TF, Te, Gi)
  var rawUpper = clean_(iface.rawPort).replace(/\s+/g, "").toUpperCase();
  if (/^(?:100GE|HUNDREDGIGABITETHERNET|HU)\d/.test(rawUpper)) return "100G QSFP28";
  if (/^(?:40GE|FORTYGIGABITETHERNET|FO)\d/.test(rawUpper)) return "40G QSFP+";
  if (/^(?:25GE|TFGIGABITETHERNET|TF)\d/.test(rawUpper)) return "25G SFP28";
  if (/^(?:10GE|XGE|XGIGABITETHERNET|TENGIGABITETHERNET|TE)\d/.test(rawUpper)) return "10G SFP+";
  if (/^(?:GIGABITETHERNET|GI)\d/.test(rawUpper)) return /FIBER|SFP/.test(optic) ? "1G SFP" : "1G Copper";

  // 4. Broken-out sub-lane on QSFP28/QSFP+ cage defaults to 10G SFP+ (or 25G SFP28)
  if (isBrokenOutCage) {
    return "10G SFP+";
  }

  // 5. Hardware datasheet bank index (e.g. DCS-7060CX-32S: 1..32 = 100G QSFP28, 33..34 = 10G SFP+; QFX5200-32C: 0..31 = 100G QSFP28)
  if (detectedSpec && Array.isArray(detectedSpec.banks) && detectedSpec.banks.length > 0) {
    var startIdx = detectedSpec.startNumber !== undefined ? detectedSpec.startNumber : 1;
    if (cageNumber >= startIdx) {
      var offset = cageNumber - startIdx;
      var cursor = 0;
      for (var bi = 0; bi < detectedSpec.banks.length; bi++) {
        var bk = detectedSpec.banks[bi];
        var cnt = parseInt(bk.count, 10) || 0;
        if (offset < cursor + cnt) {
          return bk.portType;
        }
        cursor += cnt;
      }
    }
  }

  return fallbackRate || "10G SFP+";
}

function expandDiscreteVlanSpec_(spec, maxRangeSpan) {
  var text = clean_(spec);
  if (!text) return { vlans: [], ranges: [] };
  var limit = (typeof maxRangeSpan === "number" && maxRangeSpan >= 0) ? maxRangeSpan : 32;
  var parts = text.split(/[,\s;]+/).filter(Boolean);
  var set = {};
  var vlans = [];
  var ranges = [];

  parts.forEach(function(part) {
    if (/^\d+$/.test(part)) {
      var n = parseInt(part, 10);
      if (n >= 1 && n <= 4094) {
        ranges.push([n, n]);
        if (!set[n]) { set[n] = true; vlans.push(n); }
      }
      return;
    }
    var rm = part.match(/^(\d+)-(\d+)$/);
    if (rm) {
      var a = parseInt(rm[1], 10);
      var b = parseInt(rm[2], 10);
      if (a >= 1 && b <= 4094 && a <= b) {
        ranges.push([a, b]);
        if ((b - a) <= limit) {
          for (var v = a; v <= b; v++) {
            if (!set[v]) { set[v] = true; vlans.push(v); }
          }
        }
      }
    }
  });

  vlans.sort(function(a, b) { return a - b; });
  return { vlans: vlans, ranges: ranges };
}

function isVlanInParsedSpec_(vlanId, parsedSpec) {
  if (!parsedSpec || !parsedSpec.ranges || !parsedSpec.ranges.length) return false;
  var n = parseInt(vlanId, 10);
  if (isNaN(n) || n < 1 || n > 4094) return false;
  for (var i = 0; i < parsedSpec.ranges.length; i++) {
    var r = parsedSpec.ranges[i];
    if (n >= r[0] && n <= r[1]) return true;
  }
  return false;
}

function compressJunosVlanList_(rawTokens, symToVlanId) {
  var intervals = [];
  (rawTokens || []).forEach(function(rawTok) {
    var tok = clean_(rawTok).replace(/^["']|["']$/g, "");
    if (!tok || /^default$/i.test(tok) || /^none$/i.test(tok)) return;
    if (/^all$/i.test(tok)) {
      intervals.push([2, 4094]);
      return;
    }
    var rm = tok.match(/^(\d+)-(\d+)$/);
    if (rm) {
      var a = Math.max(2, parseInt(rm[1], 10));
      var b = Math.min(4094, parseInt(rm[2], 10));
      if (a <= b) intervals.push([a, b]);
      return;
    }
    if (/^\d+$/.test(tok)) {
      var n = parseInt(tok, 10);
      if (n >= 2 && n <= 4094) intervals.push([n, n]);
      return;
    }
    var resolved = (symToVlanId && (symToVlanId[tok] || symToVlanId[tok.toLowerCase()])) || 0;
    if (!resolved) {
      var vm = tok.match(/^v(?:lan)?[-_]?(\d{1,4})$/i);
      if (vm) resolved = parseInt(vm[1], 10);
    }
    if (resolved >= 2 && resolved <= 4094) {
      intervals.push([resolved, resolved]);
    }
  });

  if (!intervals.length) return "";
  intervals.sort(function(x, y) { return x[0] !== y[0] ? (x[0] - y[0]) : (x[1] - y[1]); });
  var merged = [intervals[0].slice()];
  for (var i = 1; i < intervals.length; i++) {
    var cur = merged[merged.length - 1];
    var nxt = intervals[i];
    if (nxt[0] <= cur[1] + 1) {
      if (nxt[1] > cur[1]) cur[1] = nxt[1];
    } else {
      merged.push(nxt.slice());
    }
  }
  return merged.map(function(r) { return r[0] === r[1] ? String(r[0]) : (r[0] + "-" + r[1]); }).join(",");
}

function summarizeVlanSpecCompact_(spec, maxLen) {
  var s = clean_(spec);
  var limit = maxLen || 90;
  if (!s || s.length <= limit) return s;
  var parts = s.split(",").filter(Boolean);
  var head = [];
  var len = 0;
  var idx = 0;
  for (; idx < parts.length; idx++) {
    var p = parts[idx];
    var nextLen = len + (head.length ? 1 : 0) + p.length;
    if (nextLen > Math.max(40, limit - 16) && head.length >= 2) break;
    head.push(p);
    len = nextLen;
  }
  var remCount = 0;
  for (var j = idx; j < parts.length; j++) {
    var rm = parts[j].match(/^(\d+)-(\d+)$/);
    remCount += rm ? (parseInt(rm[2], 10) - parseInt(rm[1], 10) + 1) : 1;
  }
  if (!remCount) return head.join(",");
  return head.join(",") + " (+" + remCount + " VLAN)";
}

function parseJunosHierarchicalConfig_(lines, state) {
  var nonJunosLines = [];
  var junosChunks = [];
  var promptHost = "";

  var blockStartRe = /^\s*(?:(?:inactive|protect|replace):\s*)?(?:system|chassis|interfaces|vlans|protocols|routing-options|forwarding-options|policy-options|firewall|security|snmp|groups|event-options|switch-options|(?:et|xe|ge)-\d+\/\d+\/\d+(?::\d+)?|ae\d+|irb|vme|em\d+|lo0|v\d+)\b.*\{/i;
  var inBlock = false;
  var depth = 0;
  var curChunk = [];

  var countUnquotedBraces = function(str) {
    var opens = 0;
    var closes = 0;
    var inQ = false;
    var esc = false;
    for (var i = 0; i < str.length; i++) {
      var c = str.charAt(i);
      if (inQ) {
        if (esc) { esc = false; continue; }
        if (c === "\\") { esc = true; continue; }
        if (c === "\"") inQ = false;
        continue;
      }
      if (c === "#" && (i === 0 || /\s/.test(str.charAt(i - 1)) && str.charAt(i + 1) === "#")) break;
      if (c === "\"") { inQ = true; continue; }
      if (c === "{") opens++;
      else if (c === "}") closes++;
    }
    return { opens: opens, closes: closes };
  };

  for (var li = 0; li < lines.length; li++) {
    var rawLine = lines[li];
    var trimmed = clean_(rawLine);
    if (!inBlock) {
      var prM = trimmed.match(/^[a-z0-9._-]+@([A-Za-z0-9._-]+)>\s*show\b/i);
      if (prM && !promptHost) promptHost = clean_(prM[1]);
      if (blockStartRe.test(rawLine)) {
        var b0 = countUnquotedBraces(rawLine);
        if (b0.opens > 0) {
          inBlock = true;
          depth = b0.opens - b0.closes;
          curChunk = [isSensitiveConfigLine_(rawLine) && b0.opens === 0 && b0.closes === 0 ? "" : rawLine];
          if (depth <= 0) {
            junosChunks.push(curChunk.join("\n"));
            curChunk = [];
            inBlock = false;
            depth = 0;
          }
          continue;
        }
      }
      nonJunosLines.push(rawLine);
    } else {
      var b = countUnquotedBraces(rawLine);
      depth += b.opens - b.closes;
      if (isSensitiveConfigLine_(rawLine) && b.opens === 0 && b.closes === 0) {
        curChunk.push("");
      } else {
        curChunk.push(rawLine);
      }
      if (depth <= 0) {
        junosChunks.push(curChunk.join("\n"));
        curChunk = [];
        inBlock = false;
        depth = 0;
      }
    }
  }
  if (curChunk.length > 0) junosChunks.push(curChunk.join("\n"));

  if (!junosChunks.length) {
    return { usedJunos: false, nonJunosLines: lines };
  }

  state.meta.vendor = state.meta.vendor || "Juniper";
  if (!state.meta.hostname && promptHost) {
    state.meta.hostname = promptHost;
  }

  var junVlanDefs = {};
  var junIfaces = {};
  var junIfaceOrder = [];
  var junBondings = {};
  var irbIps = [];

  var ensureJunVlan = function(sym) {
    var key = clean_(sym);
    if (!junVlanDefs[key]) junVlanDefs[key] = { sym: key, description: "", vlanId: 0 };
    return junVlanDefs[key];
  };

  var ensureJunIfaceObj = function(map, orderList, ifName) {
    var key = clean_(ifName);
    if (!map[key]) {
      map[key] = {
        rawName: key,
        rootDesc: "",
        firstUnitDesc: "",
        shutdown: false,
        ether8023ad: "",
        encapsulation: "",
        hasNonZeroUnit: false,
        units: {}
      };
      if (orderList) orderList.push(key);
    }
    return map[key];
  };

  var ensureJunUnit = function(ifaceRec, unitKey) {
    var uk = clean_(unitKey);
    if (!ifaceRec.units[uk]) {
      ifaceRec.units[uk] = {
        unitKey: uk,
        description: "",
        shutdown: false,
        mode: "",
        membersTokens: [],
        vlanId: "",
        vlanIdList: "",
        hasVlanPush: false,
        inputVlanId: ""
      };
    }
    return ifaceRec.units[uk];
  };

  var unquoteJunos = function(v) {
    var s = clean_(v);
    if ((s.charAt(0) === "\"" && s.charAt(s.length - 1) === "\"") ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'")) {
      return clean_(s.slice(1, -1));
    }
    return s;
  };

  var isPhysicalJunosName = function(nm) {
    return /^(?:et|xe|ge)-\d+\/\d+\/\d+(?::\d+)?$/i.test(nm);
  };
  var isLogicalMgmtName = function(nm) {
    return /^(?:irb|em\d+|vme|me\d+|fxp\d+|lo\d+)$/i.test(nm);
  };

  var handleStatement = function(stack, stmt) {
    if (!stmt || !stack.length) return;
    if (isSensitiveConfigLine_(stmt)) return;

    // Extract clean Juniper QFX/EX hardware model from vendor-id without serial bloat
    var vidM = stmt.match(/^vendor-id\s+Juniper-([a-z0-9-]+)$/i);
    if (vidM && !state.meta.model) {
      var modRaw = clean_(vidM[1]);
      var qfxM = modRaw.match(/^((?:qfx|ex|mx|srx|ptx|acx)\d+(?:-\d+[a-z])?)/i);
      state.meta.model = (qfxM ? qfxM[1] : modRaw.replace(/-[a-z0-9]{8,}$/i, "")).toUpperCase();
    }

    var top = stack[0].name.toLowerCase();
    if (top === "system") {
      var hm = stmt.match(/^host-name\s+(.+)$/i);
      if (hm) {
        state.meta.hostname = unquoteJunos(hm[1]);
        state.meta.vendor = "Juniper";
      }
      var lm = stmt.match(/^location\s+(.+)$/i);
      if (lm && !state.meta.location) state.meta.location = unquoteJunos(lm[1]);
      return;
    }

    if (top === "vlans" && stack.length >= 2) {
      var def = ensureJunVlan(stack[1].name);
      var dm = stmt.match(/^description\s+(.+)$/i);
      if (dm) def.description = unquoteJunos(dm[1]);
      var vm = stmt.match(/^vlan-id\s+(\d+)$/i);
      if (vm) def.vlanId = parseInt(vm[1], 10);
      return;
    }

    var ifIdx = -1;
    if (top === "interfaces" && stack.length >= 2) {
      ifIdx = 1;
    } else if (isPhysicalJunosName(stack[0].name) || /^ae\d+$/i.test(stack[0].name) || isLogicalMgmtName(stack[0].name)) {
      ifIdx = 0;
    }
    if (ifIdx === -1) return;

    var ifName = clean_(stack[ifIdx].name);
    var sub = stack.slice(ifIdx + 1);

    if (/^irb$/i.test(ifName) || /^em\d+$/i.test(ifName) || /^vme$/i.test(ifName) || /^me\d+$/i.test(ifName) || /^fxp\d+$/i.test(ifName)) {
      var ipM = stmt.match(/^address\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\/\d{1,2})?$/i);
      if (ipM && ipM[1] !== "127.0.0.1" && ipM[1] !== "0.0.0.0") {
        if (/^irb$/i.test(ifName)) {
          var um = sub[0] ? sub[0].name.match(/^unit\s+(\d+)$/i) : null;
          irbIps.push({ unitNum: um ? parseInt(um[1], 10) : 9999, ip: ipM[1] });
        } else if (!state.meta.mgmtFallbackIp) {
          state.meta.mgmtFallbackIp = ipM[1];
        }
      }
      return;
    }

    if (!isPhysicalJunosName(ifName) && !/^ae\d+$/i.test(ifName)) return;

    var isAe = /^ae\d+$/i.test(ifName);
    var rec = isAe
      ? ensureJunIfaceObj(junBondings, null, normalizeBondingName_(ifName))
      : ensureJunIfaceObj(junIfaces, junIfaceOrder, ifName);

    if (sub.length === 0) {
      var rDesc = stmt.match(/^description\s+(.+)$/i);
      if (rDesc) rec.rootDesc = unquoteJunos(rDesc[1]);
      if (/^disable$/i.test(stmt)) rec.shutdown = true;
      var encM = stmt.match(/^encapsulation\s+(\S+)$/i);
      if (encM) rec.encapsulation = clean_(encM[1]).toLowerCase();
      return;
    }

    var sub0 = sub[0].name.toLowerCase();
    if (sub0 === "ether-options" || sub0 === "gigether-options") {
      var adM = stmt.match(/^802\.3ad\s+(ae\d+)$/i);
      if (adM) rec.ether8023ad = normalizeBondingName_(adM[1]);
      return;
    }

    var unitM = sub[0].name.match(/^unit\s+(\d+|\S+)$/i);
    if (!unitM) return;

    var uk = clean_(unitM[1]);
    if (uk !== "0") rec.hasNonZeroUnit = true;
    var uRec = ensureJunUnit(rec, uk);
    var tailNames = sub.slice(1).map(function(s) { return s.name.toLowerCase(); });

    if (tailNames.length === 0) {
      var uDesc = stmt.match(/^description\s+(.+)$/i);
      if (uDesc) {
        uRec.description = unquoteJunos(uDesc[1]);
        if (!rec.firstUnitDesc) rec.firstUnitDesc = uRec.description;
      }
      if (/^disable$/i.test(stmt)) {
        uRec.shutdown = true;
        if (uk === "0") rec.shutdown = true;
      }
      var uVid = stmt.match(/^vlan-id\s+(\d+)$/i);
      if (uVid) uRec.vlanId = uVid[1];
      var uVidList = stmt.match(/^vlan-id-list\s+(.+)$/i);
      if (uVidList) uRec.vlanIdList = normalizeHuaweiVlanList_(uVidList[1]);
      return;
    }

    if (tailNames.indexOf("input-vlan-map") !== -1) {
      if (/^push$/i.test(stmt)) uRec.hasVlanPush = true;
      var ivm = stmt.match(/^vlan-id\s+(\d+)$/i);
      if (ivm) uRec.inputVlanId = ivm[1];
      return;
    }

    if (tailNames.some(function(n) { return n.indexOf("ethernet-switching") !== -1; })) {
      var imM = stmt.match(/^interface-mode\s+(trunk|access)$/i);
      if (imM) uRec.mode = imM[1].toLowerCase();
      var memM = stmt.match(/^members\s+\[\s*(.*?)\s*\]$/i) || stmt.match(/^members\s+(\S+)$/i);
      if (memM) {
        var mToks = clean_(memM[1]).split(/\s+/).filter(Boolean);
        mToks.forEach(function(mt) { uRec.membersTokens.push(mt); });
      }
    }
  };

  junosChunks.forEach(function(chunk) {
    var stack = [];
    var buf = "";
    var inQ = false;
    var esc = false;
    var inBracket = false;
    var inComment = false;
    var inBlockComment = false;

    for (var i = 0; i < chunk.length; i++) {
      var ch = chunk.charAt(i);
      var nxt = chunk.charAt(i + 1);

      if (inBlockComment) {
        if (ch === "*" && nxt === "/") { inBlockComment = false; i++; }
        continue;
      }
      if (inComment) {
        if (ch === "\n") { inComment = false; buf += " "; }
        continue;
      }
      if (inQ) {
        buf += ch;
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === "\"") inQ = false;
        continue;
      }

      if (ch === "/" && nxt === "*") { inBlockComment = true; i++; continue; }
      if (ch === "#" && (!buf.trim() || (nxt === "#" && (!buf.length || /\s$/.test(buf))))) {
        inComment = true;
        continue;
      }
      if (ch === "\"") { inQ = true; buf += ch; continue; }
      if (ch === "[") { inBracket = true; buf += ch; continue; }
      if (ch === "]") { inBracket = false; buf += ch; continue; }

      if (!inBracket && ch === "{") {
        var hdrRaw = buf.replace(/\s+/g, " ").trim();
        buf = "";
        var isInact = /^inactive:\s*/i.test(hdrRaw);
        var cleanHdr = hdrRaw.replace(/^(?:inactive|protect|replace):\s*/i, "");
        var isSens = /^(?:login|root-authentication|authentication|snmp|radius-options|tacplus-options)\b/i.test(cleanHdr);
        stack.push({ name: cleanHdr, inactive: isInact, sensitive: isSens });
        if (cleanHdr.toLowerCase() === "vlans" && stack.length === 1) {
          state.meta.vendor = state.meta.vendor || "Juniper";
        }
        continue;
      }

      if (!inBracket && ch === "}") {
        var tailStmt = buf.replace(/\s+/g, " ").trim();
        buf = "";
        if (tailStmt && !stack.some(function(f) { return f.inactive || f.sensitive; })) {
          if (!/^inactive:/i.test(tailStmt)) handleStatement(stack, tailStmt);
        }
        stack.pop();
        continue;
      }

      if (ch === ";") {
        var stmtText = buf.replace(/\s+/g, " ").trim();
        buf = "";
        if (stmtText && !stack.some(function(f) { return f.inactive || f.sensitive; })) {
          if (!/^inactive:/i.test(stmtText)) handleStatement(stack, stmtText);
        }
        continue;
      }

      buf += ch;
    }
  });

  // 1. Register VLAN policies & symbolic VLAN lookup
  var symToVlanId = {};
  Object.keys(junVlanDefs).forEach(function(sym) {
    var def = junVlanDefs[sym];
    if (def.vlanId > 0) {
      symToVlanId[def.sym] = def.vlanId;
      symToVlanId[def.sym.toLowerCase()] = def.vlanId;
      if (def.vlanId > 1) {
        var resolvedVlanName = clean_(def.description) || (/^v\d+$/i.test(def.sym) ? "" : def.sym);
        if (!state.vlanMap[def.vlanId]) {
          state.vlanMap[def.vlanId] = { vlanId: def.vlanId, name: resolvedVlanName };
        } else if (resolvedVlanName && !state.vlanMap[def.vlanId].name) {
          state.vlanMap[def.vlanId].name = resolvedVlanName;
        }
      }
    }
  });

  // 2. Pick primary IRB management IP cleanly
  if (irbIps.length > 0 && !state.meta.managementIp) {
    irbIps.sort(function(a, b) { return a.unitNum - b.unitNum; });
    state.meta.managementIp = irbIps[0].ip;
  }

  // Helper to resolve mode/VLANs for a Junos interface or ae LAG
  var extractJunosVlanConfig = function(rec) {
    var unitKeys = Object.keys(rec.units || {});
    var qinqId = "";
    var explicitModes = {};
    var allVlanTokens = [];
    var hasExplicitNonDefaultVlan = false;

    unitKeys.forEach(function(uk) {
      var u = rec.units[uk];
      if (u.hasVlanPush && u.inputVlanId) {
        qinqId = u.inputVlanId;
      }
      if (u.mode) explicitModes[u.mode] = true;
      (u.membersTokens || []).forEach(function(mt) {
        if (!/^default$/i.test(mt)) hasExplicitNonDefaultVlan = true;
        allVlanTokens.push(mt);
      });
      if (u.vlanId && u.vlanId !== "1") {
        hasExplicitNonDefaultVlan = true;
        allVlanTokens.push(u.vlanId);
      }
    });

    if (qinqId) {
      return {
        switchportMode: "dot1q-tunnel",
        accessVlan: String(qinqId),
        trunkAllowedVlans: "",
        hasExplicitConfig: true
      };
    }

    var compressed = compressJunosVlanList_(allVlanTokens, symToVlanId);
    var isTrunk = !!explicitModes.trunk ||
      rec.encapsulation === "extended-vlan-bridge" ||
      (unitKeys.length > 1 && hasExplicitNonDefaultVlan) ||
      (compressed && /[,\-]/.test(compressed));

    if (isTrunk) {
      return {
        switchportMode: "trunk",
        accessVlan: "",
        trunkAllowedVlans: compressed,
        hasExplicitConfig: true
      };
    }
    if (compressed && /^\d+$/.test(compressed) && compressed !== "1") {
      return {
        switchportMode: "access",
        accessVlan: compressed,
        trunkAllowedVlans: "",
        hasExplicitConfig: true
      };
    }
    return {
      switchportMode: explicitModes.access ? "access" : "",
      accessVlan: "",
      trunkAllowedVlans: "",
      hasExplicitConfig: !!(explicitModes.access || explicitModes.trunk || hasExplicitNonDefaultVlan)
    };
  };

  // 3. Register Junos ae LAG / Bonding bundles
  Object.keys(junBondings).forEach(function(aeName) {
    var jb = junBondings[aeName];
    var po = state.ensurePo(aeName);
    if (!po) return;
    po.description = clean_(jb.rootDesc || jb.firstUnitDesc) || po.description;
    po.shutdown = !!jb.shutdown;
    var jv = extractJunosVlanConfig(jb);
    if (jv.switchportMode === "dot1q-tunnel") {
      po.mode = "QinQ";
      po.accessVlan = jv.accessVlan;
    } else if (jv.switchportMode === "trunk") {
      po.mode = "Trunk";
      if (jv.trunkAllowedVlans) po.allowedVlans = jv.trunkAllowedVlans;
    } else if (jv.accessVlan) {
      po.mode = "Access";
      po.accessVlan = jv.accessVlan;
    }
  });

  // 4. Register physical interfaces, suppressing factory-default breakout stubs (xe-0/0/N:0..3)
  junIfaceOrder.forEach(function(ifName) {
    var ji = junIfaces[ifName];
    var vCfg = extractJunosVlanConfig(ji);
    var colM = ifName.match(/^(?:et|xe|ge)-(\d+\/\d+\/\d+):(\d+)$/i);
    if (colM && (junIfaces["et-" + colM[1]] || junIfaces["ET-" + colM[1]])) {
      var hasCustomStubCfg = !!(ji.rootDesc || ji.firstUnitDesc || ji.shutdown || ji.ether8023ad || ji.encapsulation || ji.hasNonZeroUnit || vCfg.hasExplicitConfig);
      if (!hasCustomStubCfg) {
        return; // Ignore factory pre-populated xe-0/0/N:0..3 stubs when unconfigured parent et-0/0/N exists
      }
    }

    var entry = state.ensureCfgIface(ifName);
    var cfg = entry.cfg;
    cfg._fromJunosConfig = true;
    cfg.description = clean_(ji.rootDesc || ji.firstUnitDesc) || cfg.description;
    if (ji.shutdown) cfg.shutdown = true;
    if (ji.ether8023ad) {
      cfg.channelGroup = ji.ether8023ad;
      state.ensurePo(ji.ether8023ad);
    }
    if (vCfg.switchportMode) cfg.switchportMode = vCfg.switchportMode;
    if (vCfg.accessVlan) cfg.accessVlan = vCfg.accessVlan;
    if (vCfg.trunkAllowedVlans) {
      cfg.trunkAllowedVlans = cfg.trunkAllowedVlans
        ? (cfg.trunkAllowedVlans + "," + vCfg.trunkAllowedVlans)
        : vCfg.trunkAllowedVlans;
    }
    cfg._junosHasRealConfig = !!(cfg.description || cfg.channelGroup || ji.hasNonZeroUnit || vCfg.hasExplicitConfig);
  });

  return { usedJunos: true, nonJunosLines: nonJunosLines };
}

function parseSwitchCliConfig_(rawText) {
  var lines = String(rawText || "").split(/\r?\n/);
  var meta = {
    hostname: "",
    model: "",
    vendor: "",
    eosVersion: "",
    location: "",
    managementIp: "",
    mgmtFallbackIp: "",
    bondingPrefix: ""
  };

  var vlanMap = {}; // vlanId -> { vlanId, name }
  var portChannels = {}; // canonical lagName ("Po1", "Ag1", "Eth-Trunk1", "ae0", ...) -> obj
  var statusRows = {}; // portKey -> statusObj
  var configIfaces = {}; // portKey -> cfgObj
  var orderedKeys = [];
  var keySeen = {};

  var registerKey = function(k) {
    if (k && !keySeen[k]) {
      keySeen[k] = true;
      orderedKeys.push(k);
    }
  };

  var ensurePo = function(canonicalName) {
    var lag = normalizeBondingName_(canonicalName);
    if (!lag) return null;
    if (!portChannels[lag]) {
      portChannels[lag] = {
        id: lag,
        name: lag,
        description: "",
        statusName: "",
        linkStatus: "",
        speed: "",
        shutdown: false,
        mode: "Trunk",
        accessVlan: "",
        allowedVlans: "",
        nativeVlan: ""
      };
    }
    if (!meta.bondingPrefix) {
      var prefM = lag.match(/^([A-Za-z-]+?)\d/);
      if (prefM) meta.bondingPrefix = prefM[1];
    }
    return portChannels[lag];
  };

  var ensureCfgIface = function(ifRaw) {
    var cleanedRaw = clean_(ifRaw).replace(/\s+/g, "");
    var pKey = normalizeCliPortNumKey_(cleanedRaw);
    registerKey(pKey);
    if (!configIfaces[pKey]) {
      configIfaces[pKey] = {
        rawPort: cleanedRaw,
        description: "",
        shutdown: false,
        channelGroup: "",
        switchportMode: "",
        accessVlan: "",
        trunkAllowedVlans: "",
        nativeVlan: ""
      };
    }
    return { key: pKey, cfg: configIfaces[pKey] };
  };

  var junosPass = parseJunosHierarchicalConfig_(lines, {
    meta: meta,
    vlanMap: vlanMap,
    ensurePo: ensurePo,
    ensureCfgIface: ensureCfgIface
  });
  var flatLines = junosPass.nonJunosLines || lines;

  var curSection = "";
  var curVlans = [];
  var curPoName = "";
  var curIfaceKey = "";
  var curSviVlan = "";
  var curMgmt = false;

  flatLines.forEach(function(rawLine) {
    if (isSensitiveConfigLine_(rawLine)) return;
    var trimmed = clean_(rawLine);
    if (!trimmed || trimmed === "!" || trimmed === "#") {
      if (trimmed === "!" || trimmed === "#") {
        curSection = "";
        curVlans = [];
        curPoName = "";
        curIfaceKey = "";
        curSviVlan = "";
        curMgmt = false;
      }
      return;
    }

    // Device header comment: "! device: SW-DEMO-01 (DCS-7050S-52, EOS-4.9.8.1)"
    var devMatch = trimmed.match(/^!\s*device:\s*([^\s(]+)\s*\(([^,)]+)(?:,\s*([^)]+))?\)/i);
    if (devMatch) {
      meta.hostname = clean_(devMatch[1]);
      meta.model = clean_(devMatch[2]);
      meta.eosVersion = clean_(devMatch[3] || "");
      if (/DCS-|ARISTA|EOS/i.test(trimmed)) meta.vendor = "Arista";
      return;
    }

    // Hardware install line (Ruijie RGOS: "install 0 RG-S6220-48XS6QXS-H")
    var instMatch = trimmed.match(/^install\s+\d+\s+([A-Za-z0-9._+-]+)$/i);
    if (instMatch) {
      meta.model = clean_(instMatch[1]);
      if (/^RG-/i.test(meta.model) && !meta.vendor) meta.vendor = "Ruijie";
      return;
    }

    // Hostname / sysname (EOS/IOS/Ruijie/Huawei/Juniper)
    var hostMatch = trimmed.match(/^(?:hostname|sysname|set\s+system\s+host-name)\s+(\S+)/i);
    if (hostMatch && !meta.hostname) {
      meta.hostname = clean_(hostMatch[1]).replace(/;$/, "");
      if (/^sysname\b/i.test(trimmed) && !meta.vendor) meta.vendor = "Huawei";
      if (/^set\s+system\b/i.test(trimmed) && !meta.vendor) meta.vendor = "Juniper";
      return;
    }

    var locMatch = trimmed.match(/^snmp-(?:server|agent)\s+(?:location|sys-info\s+location)\s+(.+)$/i);
    if (locMatch) {
      meta.location = clean_(locMatch[1]);
      return;
    }

    // Huawei VLAN batch: "vlan batch 2 10 to 20 3907"
    var hwBatch = trimmed.match(/^vlan\s+batch\s+(.+)$/i);
    if (hwBatch) {
      if (!meta.vendor) meta.vendor = "Huawei";
      var normSpec = normalizeHuaweiVlanList_(hwBatch[1]);
      var pb = parseVlanSpec_(normSpec);
      if (pb.valid) {
        pb.vlans.forEach(function(vNum) {
          if (!vlanMap[vNum]) vlanMap[vNum] = { vlanId: vNum, name: "" };
        });
      }
      return;
    }

    // MikroTik bonding: "/interface bonding add name=bonding1 slaves=sfp-sfpplus1,sfp-sfpplus2 ..."
    var mtBond = trimmed.match(/^(?:\/interface\s+bonding\s+add|add)\s+.*name=([^\s]+).*slaves=([^\s]+)/i);
    if (mtBond && /slaves=/i.test(trimmed)) {
      if (!meta.vendor) meta.vendor = "MikroTik";
      var bName = normalizeBondingName_(mtBond[1].replace(/^["']|["']$/g, ""));
      var poMt = ensurePo(bName);
      var cmtM = trimmed.match(/comment=(?:"([^"]+)"|'([^']+)'|(\S+))/i);
      if (cmtM && poMt) poMt.description = clean_(cmtM[1] || cmtM[2] || cmtM[3]);
      mtBond[2].replace(/^["']|["']$/g, "").split(",").forEach(function(sl) {
        var slaveName = clean_(sl);
        if (!slaveName) return;
        var entry = ensureCfgIface(slaveName);
        entry.cfg.channelGroup = bName;
      });
      return;
    }

    // Juniper "set interfaces ..." one-liners
    var junSet = trimmed.match(/^set\s+interfaces\s+(\S+)\s+(.+)$/i);
    if (junSet) {
      if (!meta.vendor) meta.vendor = "Juniper";
      var jIf = clean_(junSet[1]);
      var jRest = clean_(junSet[2]);
      var isJunAe = /^ae\d+$/i.test(jIf);
      if (isJunAe) {
        var poAe = ensurePo(jIf);
        var jDesc = jRest.match(/^description\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i);
        if (jDesc && poAe) poAe.description = clean_(jDesc[1] || jDesc[2] || jDesc[3]);
        var jMode = jRest.match(/interface-mode\s+(trunk|access)/i);
        if (jMode && poAe) poAe.mode = jMode[1].toLowerCase() === "access" ? "Access" : "Trunk";
        var jMembers = jRest.match(/vlan\s+members\s+\[?\s*([^\]]+?)\s*\]?$/i);
        if (jMembers && poAe) {
          var mv = normalizeHuaweiVlanList_(jMembers[1].replace(/[^\d\s,-]/g, " "));
          if (mv) poAe.allowedVlans = poAe.allowedVlans ? (poAe.allowedVlans + "," + mv) : mv;
        }
        if (/^disable$/i.test(jRest) && poAe) poAe.shutdown = true;
      } else if (/^(?:et|xe|ge)-/i.test(jIf)) {
        var jEntry = ensureCfgIface(jIf);
        var jLag = jRest.match(/802\.3ad\s+(ae\d+)/i);
        if (jLag) {
          var aeNorm = normalizeBondingName_(jLag[1]);
          jEntry.cfg.channelGroup = aeNorm;
          ensurePo(aeNorm);
        }
        var jd2 = jRest.match(/^description\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i);
        if (jd2) jEntry.cfg.description = clean_(jd2[1] || jd2[2] || jd2[3]);
        if (/^disable$/i.test(jRest)) jEntry.cfg.shutdown = true;
        var jm2 = jRest.match(/interface-mode\s+(trunk|access)/i);
        if (jm2) jEntry.cfg.switchportMode = jm2[1].toLowerCase();
      }
      return;
    }

    // Bonding status row: "Po1  ARISTA100G  connected  trunk  full  40000  N/A"
    // or Ruijie "Ag1 ... up ..." / Huawei "Eth-Trunk1  up  up ..." / Juniper "ae0  up  up"
    var poStMatch = trimmed.match(/^((?:Po|Port-Channel|Ag|AggregatePort|Eth-Trunk|ae|BAGG|Trk|lag)\s*\d+)\s+(?:(.*?)\s+)?(connected|notconnect|disabled|errdisabled|inactive|down|up|administratively\s+down)\s*(.*)$/i);
    if (poStMatch && !/^interface\s+/i.test(trimmed)) {
      var poObjSt = ensurePo(poStMatch[1]);
      if (poObjSt) {
        var stNm = clean_(poStMatch[2] || "");
        if (stNm && !/^(up|down|trunk|access|routed|\d+)$/i.test(stNm)) {
          poObjSt.statusName = stNm;
          if (!poObjSt.description) poObjSt.description = stNm;
        }
        var poLs = clean_(poStMatch[3]).toLowerCase();
        if (poLs.indexOf("admin") !== -1 || poLs === "disabled" || poLs === "errdisabled") {
          poObjSt.linkStatus = "disabled";
          poObjSt.shutdown = true;
        } else {
          poObjSt.linkStatus = poLs;
        }
        var tailTokens = clean_(poStMatch[4]).split(/\s+/).filter(Boolean);
        // Check Huawei "Eth-Trunk1  up  down" (2nd column is protocol state)
        if (tailTokens.length && /^(up|down)$/i.test(tailTokens[0]) && (poLs === "up" || poLs === "down")) {
          if (poLs === "up" && tailTokens[0].toLowerCase() === "down") poObjSt.linkStatus = "notconnect";
        }
        var spdTok = tailTokens.find(function(t) { return /^a?-?\d+(?:G|M)?$/i.test(t) && parseInt(t.replace(/[^\d]/g, ""), 10) >= 100; });
        if (spdTok) poObjSt.speed = spdTok;
      }
      return;
    }

    // Ruijie "show interface description": "TenGigabitEthernet 0/1  up  up  RO-IX-IN"
    var descStMatch = trimmed.match(/^((?:TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|Te|TF|Fo|Hu|Gi|Fa|AggregatePort|Ag)\s*[\d\/]+)\s+(up|down|administratively\s+down|admin\s+down)\s+(up|down)(?:\s+(.*))?$/i);
    if (descStMatch && !/^interface\s+/i.test(trimmed)) {
      var dsRaw = clean_(descStMatch[1]).replace(/\s+/g, "");
      var dsPhy = clean_(descStMatch[2]).toLowerCase();
      var dsAdm = clean_(descStMatch[3]).toLowerCase();
      var dsText = clean_(descStMatch[4] || "");
      var dsLink = (dsAdm === "down" || dsPhy.indexOf("admin") !== -1) ? "disabled" : (dsPhy === "up" ? "connected" : "notconnect");
      if (/^(?:AggregatePort|Ag)\d/i.test(dsRaw)) {
        var poDs = ensurePo(dsRaw);
        if (poDs) {
          if (dsText) {
            poDs.statusName = dsText;
            if (!poDs.description) poDs.description = dsText;
          }
          poDs.linkStatus = dsLink;
          if (dsLink === "disabled") poDs.shutdown = true;
        }
      } else {
        if (/TenGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|TFGigabitEthernet|^Fo\d|^Hu\d|^TF\d/i.test(dsRaw) && !meta.vendor) {
          meta.vendor = "Ruijie";
        }
        var dsKey = normalizeCliPortNumKey_(dsRaw);
        registerKey(dsKey);
        statusRows[dsKey] = {
          rawPort: dsRaw,
          statusName: dsText,
          linkStatus: dsLink,
          vlanCol: "",
          duplex: "",
          speed: /^(?:HundredGig|Hu)/i.test(dsRaw) ? "100G" : (/^(?:FortyGig|Fo)/i.test(dsRaw) ? "40G" : (/^(?:TFGig|TF)/i.test(dsRaw) ? "25G" : (/^(?:TenGig|Te)/i.test(dsRaw) ? "10G" : "1G"))),
          opticType: ""
        };
      }
      return;
    }

    // Physical "show interfaces status" rows (Arista / Cisco / Ruijie incl. TenGigabitEthernet 0/1, FortyGigabitEthernet 0/49, Fo0/49)
    var stMatch = trimmed.match(/^((?:TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|FastEthernet|XGigabitEthernet|Ethernet|Eth|Et|Gi|Te|TF|Fa|Fo|Hu|xe-|et-|ge-|10GE|25GE|40GE|100GE|XGE)\s*[\d\/:-]+)\s+(?:(.*?)\s+)?(administratively\s+down|admin\s+down|connected|notconnect|disabled|errdisabled|inactive|down|up)\s+(in\s+(?:Po|Ag|Eth-Trunk|ae|BAGG|Trk|lag)\s*\d+|\S+)\s+(\S+)\s+(\S+)\s*(.*)$/i);
    if (stMatch && !/^interface\s+/i.test(trimmed)) {
      var pRaw = clean_(stMatch[1]).replace(/\s+/g, "");
      var pKey = normalizeCliPortNumKey_(pRaw);
      registerKey(pKey);
      var stVlanCol = clean_(stMatch[4]);
      var stLink = clean_(stMatch[3]).toLowerCase();
      if (/TenGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|TFGigabitEthernet|^Fo\d|^Hu\d|^TF\d/i.test(pRaw) && !meta.vendor) {
        meta.vendor = "Ruijie";
      }
      if (stLink.indexOf("admin") !== -1) {
        stLink = "disabled";
      }
      // Handle Huawei "display interface brief": "10GE1/0/1  up  up  0%  0%  0  0"
      if ((stLink === "up" || stLink === "down") && /^(up|down)$/i.test(stVlanCol)) {
        statusRows[pKey] = {
          rawPort: pRaw,
          statusName: clean_(stMatch[2] || ""),
          linkStatus: (stLink === "up" && stVlanCol.toLowerCase() === "up") ? "connected" : "notconnect",
          vlanCol: "",
          duplex: "",
          speed: "",
          opticType: ""
        };
      } else {
        // In Ruijie RGOS "show interfaces status", plain "down" = unplugged (notconnect); "administratively down" = disabled
        var normalizedLink = (stLink === "down" && /^(?:TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|GigabitEthernet|Te|TF|Fo|Hu|Gi)\d/i.test(pRaw))
          ? "notconnect"
          : stLink;
        statusRows[pKey] = {
          rawPort: pRaw,
          statusName: clean_(stMatch[2] || ""),
          linkStatus: normalizedLink,
          vlanCol: stVlanCol,
          duplex: clean_(stMatch[5]),
          speed: clean_(stMatch[6]),
          opticType: clean_(stMatch[7] || "")
        };
        var inLagM = stVlanCol.match(/^in\s+((?:Po|Ag|Eth-Trunk|ae|BAGG|Trk|lag)\s*\d+)$/i);
        if (inLagM) ensurePo(inLagM[1]);
      }
      return;
    }

    // Juniper "show interfaces terse" / Huawei brief short lines: "et-0/0/1  up  up" or "10GE1/0/1  up  down"
    var terseMatch = trimmed.match(/^((?:et|xe|ge)-\d+\/\d+\/\d+|(?:10GE|25GE|40GE|100GE|XGE|XGigabitEthernet|GigabitEthernet)\d+\/\d+\/\d+)\s+(up|down|admin\s+down)\s+(up|down)(?:\s+(.*))?$/i);
    if (terseMatch && !/^interface\s+/i.test(trimmed)) {
      var tRaw = clean_(terseMatch[1]);
      var tKey = normalizeCliPortNumKey_(tRaw);
      registerKey(tKey);
      var phyUp = terseMatch[2].toLowerCase() === "up";
      var protoUp = terseMatch[3].toLowerCase() === "up";
      var isAdmDown = terseMatch[2].toLowerCase().indexOf("admin") !== -1;
      statusRows[tKey] = {
        rawPort: tRaw,
        statusName: "",
        linkStatus: isAdmDown ? "disabled" : (phyUp && protoUp ? "connected" : "notconnect"),
        vlanCol: "",
        duplex: "",
        speed: "",
        opticType: ""
      };
      return;
    }

    // Top-level blocks (not indented)
    var isIndented = /^\s+/.test(rawLine);
    if (!isIndented) {
      curSection = "";
      curVlans = [];
      curPoName = "";
      curIfaceKey = "";
      curSviVlan = "";
      curMgmt = false;

      var vlanHdr = trimmed.match(/^vlan\s+(?:range\s+)?([\d,\-\s]+)$/i);
      if (vlanHdr) {
        var parsedV = parseVlanSpec_(vlanHdr[1]);
        if (parsedV.valid && parsedV.vlans.length > 0) {
          curSection = "vlan";
          curVlans = parsedV.vlans;
          parsedV.vlans.forEach(function(vNum) {
            if (!vlanMap[vNum]) vlanMap[vNum] = { vlanId: vNum, name: "" };
          });
        }
        return;
      }

      // Bonding / LAG interface header across ALL vendors:
      // Port-Channel1, Po1, AggregatePort 1, Ag1, Eth-Trunk1, Eth-Trunk 1, ae0, Bridge-Aggregation1, BAGG1, lag 1, Trk1
      var poHdr = trimmed.match(/^interface\s+((?:Port-?Channel|Po|AggregatePort|Ag|Eth-?Trunk|ae|Bridge-?Aggregation|BAGG|Trk|lag)\s*\d+)$/i);
      if (poHdr) {
        curSection = "portchannel";
        var normPo = normalizeBondingName_(poHdr[1]);
        curPoName = normPo;
        ensurePo(normPo);
        if (/AggregatePort|^Ag\d/i.test(poHdr[1]) && !meta.vendor) meta.vendor = "Ruijie";
        if (/Eth-?Trunk/i.test(poHdr[1]) && !meta.vendor) meta.vendor = "Huawei";
        if (/Bridge-?Aggregation|^BAGG/i.test(poHdr[1]) && !meta.vendor) meta.vendor = "H3C";
        if (/^ae\d/i.test(poHdr[1]) && !meta.vendor) meta.vendor = "Juniper";
        return;
      }

      var sviHdr = trimmed.match(/^interface\s+(?:Vlan|Vlanif|VLAN)\s*(\d+)$/i);
      if (sviHdr) {
        curSection = "svi";
        curSviVlan = sviHdr[1];
        return;
      }

      if (/^interface\s+(?:Management|MEth|Mgmt)\d*/i.test(trimmed)) {
        curSection = "mgmt";
        curMgmt = true;
        return;
      }

      // Physical interface header across ALL vendors (including optional space for Ruijie "TenGigabitEthernet 0/1")
      var ifHdr = trimmed.match(/^interface\s+((?:Ethernet|Eth|Et|GigabitEthernet|Gi|TenGigabitEthernet|TFGigabitEthernet|FortyGigabitEthernet|HundredGigabitEthernet|Te|TF|Fo|Hu|FastEthernet|Fa|XGigabitEthernet|XGE|10GE|25GE|40GE|100GE|xe-|et-|ge-)\s*[\d\/:-]+)$/i);
      if (ifHdr) {
        var entry = ensureCfgIface(ifHdr[1]);
        curSection = "interface";
        curIfaceKey = entry.key;
        return;
      }
      return;
    }

    // Indented sub-commands
    if (curSection === "vlan") {
      var vNameMatch = trimmed.match(/^(?:name|description)\s+(.+)$/i);
      if (vNameMatch) {
        var vName = clean_(vNameMatch[1]);
        curVlans.forEach(function(vNum) {
          if (vlanMap[vNum]) vlanMap[vNum].name = vName;
        });
      }
      return;
    }

    if (curSection === "portchannel" && curPoName) {
      var po = portChannels[curPoName];
      var poDesc = trimmed.match(/^description\s+(.+)$/i);
      if (poDesc) po.description = clean_(poDesc[1]);
      if (/^shutdown$/i.test(trimmed)) po.shutdown = true;
      if (/^(?:no|undo)\s+shutdown$/i.test(trimmed)) po.shutdown = false;
      var poAllow = trimmed.match(/^(?:switchport\s+trunk\s+allowed\s+vlan\s+(?:only\s+|add\s+)?|port\s+trunk\s+allow-pass\s+vlan\s+)(.+)$/i);
      if (poAllow) {
        var normPoV = normalizeHuaweiVlanList_(poAllow[1]);
        po.allowedVlans = po.allowedVlans ? (po.allowedVlans + "," + normPoV) : normPoV;
      }
      var poAcc = trimmed.match(/^(?:switchport\s+access\s+vlan|port\s+default\s+vlan)\s+(\d+)$/i);
      if (poAcc) po.accessVlan = poAcc[1];
      var poMode = trimmed.match(/^(?:switchport\s+mode|port\s+link-type)\s+(\S+)$/i);
      if (poMode) {
        var pm = clean_(poMode[1]).toLowerCase();
        po.mode = pm === "dot1q-tunnel" || pm === "qinq" ? "QinQ" : (pm === "access" ? "Access" : "Trunk");
      }
      var poNat = trimmed.match(/^(?:switchport\s+trunk\s+native\s+vlan|port\s+trunk\s+pvid\s+vlan)\s+(\d+)$/i);
      if (poNat) po.nativeVlan = poNat[1];
      return;
    }

    if ((curSection === "svi" || curSection === "mgmt") && /^ip\s+address\s+/i.test(trimmed)) {
      var ipM = trimmed.match(/^ip\s+address\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\/\d{1,2}|\s+\d{1,3}(?:\.\d{1,3}){3})?/i);
      if (ipM) {
        if (curSection === "svi") {
          if (!meta.managementIp || curSviVlan === "2") meta.managementIp = ipM[1];
        } else if (curMgmt && !meta.mgmtFallbackIp) {
          meta.mgmtFallbackIp = ipM[1];
        }
      }
      return;
    }

    if (curSection === "interface" && curIfaceKey) {
      var cfg = configIfaces[curIfaceKey];
      var dM = trimmed.match(/^description\s+(.+)$/i);
      if (dM) { cfg.description = clean_(dM[1]); return; }
      if (/^shutdown$/i.test(trimmed)) { cfg.shutdown = true; return; }
      if (/^(?:no|undo)\s+shutdown$/i.test(trimmed)) { cfg.shutdown = false; return; }

      // Multi-vendor LAG membership commands:
      // Arista/Cisco: "channel-group 1 mode active"
      var cgAr = trimmed.match(/^channel-group\s+(\d+)/i);
      if (cgAr) {
        cfg.channelGroup = "Po" + parseInt(cgAr[1], 10);
        ensurePo(cfg.channelGroup);
        return;
      }
      // Ruijie: "port-group 1" / "port-group 1 mode active"
      var cgRj = trimmed.match(/^port-group\s+(\d+)/i);
      if (cgRj) {
        if (!meta.vendor) meta.vendor = "Ruijie";
        cfg.channelGroup = "Ag" + parseInt(cgRj[1], 10);
        ensurePo(cfg.channelGroup);
        return;
      }
      // Huawei: "eth-trunk 1"
      var cgHw = trimmed.match(/^eth-trunk\s+(\d+)/i);
      if (cgHw) {
        if (!meta.vendor) meta.vendor = "Huawei";
        cfg.channelGroup = "Eth-Trunk" + parseInt(cgHw[1], 10);
        ensurePo(cfg.channelGroup);
        return;
      }
      // H3C Comware: "port link-aggregation group 1"
      var cgH3 = trimmed.match(/^port\s+link-aggregation\s+group\s+(\d+)/i);
      if (cgH3) {
        if (!meta.vendor) meta.vendor = "H3C";
        cfg.channelGroup = "BAGG" + parseInt(cgH3[1], 10);
        ensurePo(cfg.channelGroup);
        return;
      }
      // Aruba CX: "lag 1"
      var cgAruba = trimmed.match(/^lag\s+(\d+)$/i);
      if (cgAruba) {
        if (!meta.vendor) meta.vendor = "Aruba";
        cfg.channelGroup = "lag" + parseInt(cgAruba[1], 10);
        ensurePo(cfg.channelGroup);
        return;
      }
      // Juniper hierarchical: "802.3ad ae0;"
      var cgJun = trimmed.match(/802\.3ad\s+(ae\d+)/i);
      if (cgJun) {
        if (!meta.vendor) meta.vendor = "Juniper";
        cfg.channelGroup = normalizeBondingName_(cgJun[1]);
        ensurePo(cfg.channelGroup);
        return;
      }

      // Switchport mode / VLAN commands (Arista/Cisco/Ruijie/Huawei)
      var mM = trimmed.match(/^(?:switchport\s+mode|port\s+link-type)\s+(\S+)$/i);
      if (mM) {
        var mVal = clean_(mM[1]).toLowerCase();
        cfg.switchportMode = mVal === "qinq" ? "dot1q-tunnel" : mVal;
        return;
      }
      var accM = trimmed.match(/^(?:switchport\s+access\s+vlan|port\s+default\s+vlan)\s+(\d+)$/i);
      if (accM) { cfg.accessVlan = accM[1]; return; }
      var qinqM = trimmed.match(/^switchport\s+dot1q-tunnel\s+(?:native\s+vlan|allowed\s+vlan\s+add\s+untagged)\s+(\d+)$/i);
      if (qinqM) {
        cfg.accessVlan = cfg.accessVlan || qinqM[1];
        cfg.nativeVlan = qinqM[1];
        return;
      }
      var trkM = trimmed.match(/^(?:switchport\s+trunk\s+allowed\s+vlan\s+(?:only\s+|add\s+)?|port\s+trunk\s+allow-pass\s+vlan\s+)(.+)$/i);
      if (trkM) {
        var normTrk = normalizeHuaweiVlanList_(trkM[1]);
        cfg.trunkAllowedVlans = cfg.trunkAllowedVlans
          ? (cfg.trunkAllowedVlans + "," + normTrk)
          : normTrk;
        return;
      }
      var natM = trimmed.match(/^(?:switchport\s+trunk\s+native\s+vlan|port\s+trunk\s+pvid\s+vlan)\s+(\d+)$/i);
      if (natM) { cfg.nativeVlan = natM[1]; return; }
    }
  });

  if (!meta.managementIp && meta.mgmtFallbackIp) {
    meta.managementIp = meta.mgmtFallbackIp;
  }

  // Merge statusRows & configIfaces into unified physical port list
  var interfaces = orderedKeys.map(function(key) {
    var st = statusRows[key] || {};
    var cf = configIfaces[key] || {};
    var stInLagM = (st.vlanCol || "").match(/^in\s+((?:Po|Ag|Eth-Trunk|ae|BAGG|Trk|lag)\s*\d+)$/i);
    var cg = normalizeBondingName_(cf.channelGroup || (stInLagM ? stInLagM[1] : ""));
    var poObj = cg ? (ensurePo(cg) || null) : null;
    var linkStatus = st.linkStatus;
    if (!linkStatus) {
      if (cf.shutdown) linkStatus = "disabled";
      else if (cf._fromJunosConfig && cf._junosHasRealConfig) linkStatus = "connected";
      else linkStatus = "notconnect";
    }
    var isConnected = linkStatus === "connected" || linkStatus === "up";
    var isDown = cf.shutdown || linkStatus === "disabled" || linkStatus === "errdisabled" || linkStatus === "down";

    var vlanMode = "";
    var vlanId = "";
    var allowedVlans = "";
    var rawMode = clean_(cf.switchportMode).toLowerCase();

    if (poObj) {
      vlanMode = poObj.mode || "Trunk";
      vlanId = poObj.accessVlan || "";
      allowedVlans = poObj.allowedVlans || "";
    } else if (rawMode === "dot1q-tunnel") {
      vlanMode = "QinQ";
      vlanId = cf.accessVlan || (/^\d+$/.test(st.vlanCol || "") && st.vlanCol !== "1" ? st.vlanCol : "");
    } else if (rawMode === "trunk") {
      vlanMode = "Trunk";
      allowedVlans = cf.trunkAllowedVlans || "";
    } else if (cf.accessVlan && cf.accessVlan !== "1") {
      vlanMode = "Access";
      vlanId = cf.accessVlan;
    } else if (/^\d+$/.test(st.vlanCol || "") && st.vlanCol !== "1") {
      vlanMode = "Access";
      vlanId = st.vlanCol;
    } else if ((st.vlanCol || "").toLowerCase() === "trunk") {
      vlanMode = "Trunk";
      allowedVlans = cf.trunkAllowedVlans || "";
    }

    var rawPortName = cf.rawPort || st.rawPort || "";
    var portInfo = parseCliPortCanonicalInfo_(rawPortName);

    var ifaceObj = {
      key: key,
      rawPort: rawPortName,
      portInfo: portInfo,
      description: cf.description || st.statusName || "",
      statusName: st.statusName || "",
      linkStatus: linkStatus,
      isConnected: isConnected,
      isDown: isDown,
      opticType: st.opticType || "",
      speed: st.speed || "",
      channelGroup: cg,
      portChannel: poObj,
      vlanMode: vlanMode,
      vlanId: vlanId,
      allowedVlans: allowedVlans,
      nativeVlan: cf.nativeVlan || ""
    };
    ifaceObj.role = classifyCliPortRole_(ifaceObj);
    return ifaceObj;
  });

  // Enrich portChannels with member summaries & status
  var bondingList = Object.keys(portChannels).map(function(lagName) {
    var po = portChannels[lagName];
    var members = interfaces.filter(function(i) { return i.channelGroup === lagName; });
    var connectedMembers = members.filter(function(m) { return m.isConnected && !m.isDown; });
    var allMembersDown = members.length > 0 && members.every(function(m) { return m.isDown; });
    var isDown = !!po.shutdown || po.linkStatus === "disabled" || po.linkStatus === "errdisabled" || allMembersDown;
    var isConnected = !isDown && (po.linkStatus === "connected" || po.linkStatus === "up" || connectedMembers.length > 0);
    var desc = clean_(po.description || po.statusName);
    var role = (desc && /^BACKHAH?UL-/i.test(desc)) ? "Client" : "Uplink";
    return {
      name: lagName,
      description: desc,
      mode: po.mode || "Trunk",
      accessVlan: po.accessVlan || "",
      allowedVlans: po.allowedVlans || "",
      nativeVlan: po.nativeVlan || "",
      speed: po.speed || "",
      isConnected: isConnected,
      isDown: isDown,
      role: role,
      members: members.map(function(m) { return m.rawPort; })
    };
  }).sort(function(a, b) { return naturalPortCompare_(a.name, b.name); });

  // Enrich unnamed VLANs from interface descriptions where unambiguous
  interfaces.forEach(function(iface) {
    var vid = parseInt(iface.vlanId, 10);
    if (!isNaN(vid) && vid > 1) {
      if (!vlanMap[vid]) vlanMap[vid] = { vlanId: vid, name: "" };
      if (!vlanMap[vid].name && iface.description) {
        vlanMap[vid].name = iface.description;
      }
    }
    if (iface.allowedVlans) {
      expandDiscreteVlanSpec_(iface.allowedVlans, 32).vlans.forEach(function(v) {
        if (v > 1 && !vlanMap[v]) vlanMap[v] = { vlanId: v, name: "" };
      });
    }
  });
  bondingList.forEach(function(b) {
    if (b.allowedVlans) {
      expandDiscreteVlanSpec_(b.allowedVlans, 32).vlans.forEach(function(v) {
        if (v > 1 && !vlanMap[v]) vlanMap[v] = { vlanId: v, name: "" };
      });
    }
  });

  var vlans = Object.keys(vlanMap).map(function(k) {
    var v = vlanMap[k];
    return { vlanId: v.vlanId, name: v.name || ("VLAN-" + v.vlanId) };
  }).filter(function(v) { return v.vlanId > 1; }).sort(function(a, b) { return a.vlanId - b.vlanId; });

  return {
    meta: meta,
    vlans: vlans,
    portChannels: portChannels,
    bondingList: bondingList,
    interfaces: interfaces
  };
}

function findTargetSwitchForCliImport_(allSwitches, switchId, parsedHostname) {
  if (clean_(switchId)) {
    return allSwitches.find(function(s) { return clean_(s.SWITCH_ID) === clean_(switchId); }) || null;
  }
  var normHost = normalizeCompactKey_(parsedHostname);
  if (!normHost) return null;
  var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  var regionRe = infra.STRIP_REGION_REGEX ? new RegExp(infra.STRIP_REGION_REGEX) : /(?:JKT|BDG|SBY)$/;
  var stripRegion = normHost.replace(regionRe, "");
  var exact = allSwitches.find(function(s) {
    var h = normalizeCompactKey_(s.HOSTNAME);
    return h === normHost || (stripRegion.length >= 6 && (h === stripRegion || h.replace(regionRe, "") === stripRegion));
  });
  if (exact) return exact;
  if (infra.SECONDARY_CLI_HOST_REGEX) {
    var secRe = new RegExp(infra.SECONDARY_CLI_HOST_REGEX);
    if (secRe.test(normHost)) {
      return allSwitches.find(function(s) { return secRe.test(normalizeCompactKey_(s.HOSTNAME)); }) || null;
    }
  }
  return null;
}

function syncCliConfigToSwitchInternal_(actor, switchId, rawText, options) {
  options = options || {};
  var parsed = parseSwitchCliConfig_(rawText);
  if (!parsed.interfaces.length && !parsed.vlans.length && !parsed.bondingList.length) {
    throw new Error("Teks CLI tidak memuat output 'show interfaces status' atau blok konfigurasi interface/VLAN/Bonding yang dikenali.");
  }

  var now = new Date();
  var nowIso = now.toISOString();

  var allDcs = readObjects_(DB.DC);
  var allRacks = readObjects_(DB.RACK);
  var allSwitches = readObjects_(DB.SWITCH);
  var allPorts = readObjects_(DB.PORT);
  var allVlans = readObjects_(DB.VLAN);
  var allCustomers = readObjects_(DB.CUSTOMERS);
  var allConns = readObjects_(DB.CONNECTIONS);

  var sw = findTargetSwitchForCliImport_(allSwitches, switchId, parsed.meta.hostname);
  if (!sw) {
    throw new Error("Switch tujuan tidak ditemukan (" + (switchId || parsed.meta.hostname || "-") + "). Pilih switch dari daftar atau buat switch terlebih dahulu.");
  }

  var rack = allRacks.find(function(r) { return clean_(r.RACK_ID) === clean_(sw.RACK_ID); }) || null;
  var dc = rack ? (allDcs.find(function(d) { return clean_(d.DC_ID) === clean_(rack.DC_ID); }) || null) : null;

  // 1. Update switch metadata safely
  var swDirty = false;
  if (!clean_(sw.VENDOR) && parsed.meta.vendor) { sw.VENDOR = parsed.meta.vendor; swDirty = true; }
  if (!clean_(sw.MODEL) && parsed.meta.model) { sw.MODEL = parsed.meta.model; swDirty = true; }
  if (parsed.meta.managementIp && (!clean_(sw.MANAGEMENT_IP) || clean_(sw.MANAGEMENT_IP) !== parsed.meta.managementIp)) {
    sw.MANAGEMENT_IP = parsed.meta.managementIp;
    swDirty = true;
  }
  if (swDirty) {
    writeObject_(DB.SWITCH, sw._row, sw);
  }

  var swId = clean_(sw.SWITCH_ID);
  var detectedSpec = detectSwitchPortSpec_(sw.VENDOR || parsed.meta.vendor, sw.MODEL || parsed.meta.model, sw.HOSTNAME);
  var defaultPortRate = detectedSpec ? detectedSpec.portType : "10G SFP+";
  var defaultPrefix = detectedSpec ? detectedSpec.prefix : "Ethernet1/";

  // 2. Sync VLAN Policies (MASTER_VLAN) without expanding huge wildcard ranges (e.g. 2-3903) into thousands of iterations
  var vlanModeMap = {};
  var trunkRangeSpecs = [];
  parsed.interfaces.forEach(function(iface) {
    var vid = parseInt(iface.vlanId, 10);
    if (!isNaN(vid) && vid > 1 && iface.vlanMode) {
      if (!vlanModeMap[vid]) vlanModeMap[vid] = {};
      vlanModeMap[vid][iface.vlanMode] = true;
    }
    if (iface.allowedVlans) {
      var parsedAllowed = expandDiscreteVlanSpec_(iface.allowedVlans, 64);
      parsedAllowed.vlans.forEach(function(v) {
        if (!vlanModeMap[v]) vlanModeMap[v] = {};
        vlanModeMap[v].Trunk = true;
      });
      if (parsedAllowed.ranges.some(function(r) { return (r[1] - r[0]) > 64; })) {
        trunkRangeSpecs.push(parsedAllowed);
      }
    }
  });
  parsed.bondingList.forEach(function(b) {
    if (b.allowedVlans) {
      var parsedB = expandDiscreteVlanSpec_(b.allowedVlans, 64);
      parsedB.vlans.forEach(function(v) {
        if (!vlanModeMap[v]) vlanModeMap[v] = {};
        vlanModeMap[v].Trunk = true;
      });
      if (parsedB.ranges.some(function(r) { return (r[1] - r[0]) > 64; })) {
        trunkRangeSpecs.push(parsedB);
      }
    }
  });
  if (trunkRangeSpecs.length > 0) {
    parsed.vlans.forEach(function(v) {
      if (vlanModeMap[v.vlanId] && vlanModeMap[v.vlanId].Trunk) return;
      for (var ti = 0; ti < trunkRangeSpecs.length; ti++) {
        if (isVlanInParsedSpec_(v.vlanId, trunkRangeSpecs[ti])) {
          if (!vlanModeMap[v.vlanId]) vlanModeMap[v.vlanId] = {};
          vlanModeMap[v.vlanId].Trunk = true;
          break;
        }
      }
    });
  }

  var existingSwVlans = {};
  var maxVlanNum = 0;
  allVlans.forEach(function(v) {
    var m = clean_(v.VLAN_POLICY_ID).match(/^VLP-(\d+)$/i);
    if (m) maxVlanNum = Math.max(maxVlanNum, parseInt(m[1], 10) || 0);
    if (clean_(v.SWITCH_ID) === swId) {
      existingSwVlans[String(v.VLAN_ID)] = v;
    }
  });

  var pad4 = function(prefix, n) {
    var s = String(n);
    while (s.length < 4) s = "0" + s;
    return prefix + "-" + s;
  };

  var newVlans = [];
  var dirtyVlans = [];
  parsed.vlans.forEach(function(v) {
    var modesObj = vlanModeMap[v.vlanId] || {};
    var modeList = Object.keys(modesObj);
    var modeAllowed = modeList.length > 0 ? modeList.join(",") : "All";
    var ex = existingSwVlans[String(v.vlanId)];
    if (ex) {
      var changed = false;
      if (v.name && (!clean_(ex.VLAN_NAME) || /^VLAN-\d+$/.test(clean_(ex.VLAN_NAME)))) {
        ex.VLAN_NAME = v.name.slice(0, 56);
        changed = true;
      }
      if (modeAllowed !== "All" && clean_(ex.MODE_ALLOWED) && clean_(ex.MODE_ALLOWED) !== "All") {
        var curTokens = clean_(ex.MODE_ALLOWED).split(/[,\s\/;]+/).filter(Boolean);
        modeList.forEach(function(mt) {
          if (curTokens.indexOf(mt) === -1) {
            curTokens.push(mt);
            changed = true;
          }
        });
        if (changed) ex.MODE_ALLOWED = curTokens.join(",");
      }
      if (changed) dirtyVlans.push(ex);
    } else {
      var pol = {
        VLAN_POLICY_ID: pad4("VLP", ++maxVlanNum),
        SWITCH_ID: swId,
        VLAN_ID: v.vlanId,
        VLAN_NAME: v.name.slice(0, 56),
        MODE_ALLOWED: modeAllowed,
        STATUS: "Active"
      };
      newVlans.push(pol);
      existingSwVlans[String(v.vlanId)] = pol;
    }
  });

  if (newVlans.length > 0) appendObjectsBatch_(DB.VLAN, newVlans);
  if (dirtyVlans.length > 0) writeObjectsBatch_(DB.VLAN, dirtyVlans);

  // 3. Detect whether CLI uses QSFP cage/lane style (e.g. DCS-7060CX-32S: Et1/1..Et32/1 + Et29/2..4)
  var hasLaneBreakoutStyle = parsed.interfaces.some(function(i) {
    var m = clean_(i.rawPort).match(/^(?:Ethernet|Eth|Et)(\d{1,3})\/([1-4])$/i);
    return !!(m && parseInt(m[1], 10) >= 2);
  });
  var brokenOutCages = {};
  var cliExactNamesSet = {};
  var rjSingleChassisCount = 0;
  var stkPortCount = 0;
  parsed.interfaces.forEach(function(i) {
    var m = clean_(i.rawPort).match(/^(?:Ethernet|Eth|Et)(\d{1,3})\/([2-4])$/i);
    if (m) brokenOutCages[parseInt(m[1], 10)] = true;
    if (i.portInfo && i.portInfo.canonical) cliExactNamesSet[i.portInfo.canonical.toLowerCase()] = true;
    if (i.rawPort) cliExactNamesSet[clean_(i.rawPort).replace(/\s+/g, "").toLowerCase()] = true;
    if (i.key.indexOf("RJ:") === 0) rjSingleChassisCount++;
    if (i.key.indexOf("STK:") === 0) stkPortCount++;
  });
  var isFullRuijieSingleChassisCli = !hasLaneBreakoutStyle && stkPortCount === 0 && rjSingleChassisCount >= 8;

  var maxPortNum = 0;
  var swPorts = [];
  allPorts.forEach(function(p) {
    var m = clean_(p.PORT_ID).match(/^PRT-(\d+)$/i);
    if (m) maxPortNum = Math.max(maxPortNum, parseInt(m[1], 10) || 0);
    if (clean_(p.SWITCH_ID) === swId) swPorts.push(p);
  });

  var activeConnsOnSw = [];
  var maxConnNum = 0;
  allConns.forEach(function(cn) {
    var m = clean_(cn.INTERCONNECTION_ID).match(/^CON-(\d+)$/i);
    if (m) maxConnNum = Math.max(maxConnNum, parseInt(m[1], 10) || 0);
    if (!isTrue_(cn.IS_DELETED) && clean_(cn.SWITCH_ID) === swId) {
      activeConnsOnSw.push(cn);
    }
  });

  var newPorts = [];
  var dirtyPortsMap = {};
  var portByCliKey = {};
  var duplicatePortRowsToDelete = [];
  var duplicatePortIdsMap = {};
  var dirtyConnectionsMap = {};

  var buildKet = function(portObj, connObj) {
    return [
      dc ? clean_(dc.DC_CODE) : "",
      rack ? clean_(rack.RACK_NAME) : "",
      clean_(sw.HOSTNAME),
      portObj ? clean_(portObj.PORT_NAME) : "",
      formatVlanSummarySegment_(connObj),
      clean_(connObj.VLAN_MODE)
    ].filter(Boolean).join(" / ");
  };

  var migrateGhostPortConnections = function(ghostPort, targetPort) {
    if (!ghostPort || !targetPort || clean_(ghostPort.PORT_ID) === clean_(targetPort.PORT_ID)) return;
    var ghostPid = clean_(ghostPort.PORT_ID);
    var targetPid = clean_(targetPort.PORT_ID);
    var ghostConns = activeConnsOnSw.filter(function(cn) { return clean_(cn.PORT_ID) === ghostPid; });
    var targetConns = activeConnsOnSw.filter(function(cn) { return clean_(cn.PORT_ID) === targetPid; });

    ghostConns.forEach(function(gcn) {
      var isDupOnTarget = targetConns.some(function(tcn) {
        return clean_(tcn.CUSTOMER_ID) === clean_(gcn.CUSTOMER_ID) &&
          clean_(tcn.VLAN_ID) === clean_(gcn.VLAN_ID) &&
          clean_(tcn.ALLOWED_VLANS) === clean_(gcn.ALLOWED_VLANS);
      });
      if (isDupOnTarget) {
        gcn.IS_DELETED = true;
        gcn.UPDATED_AT = now;
        gcn.UPDATED_BY = actor;
      } else {
        gcn.PORT_ID = targetPid;
        gcn.KETERANGAN_DATA_CENTER = buildKet(targetPort, gcn);
        gcn.UPDATED_AT = now;
        gcn.UPDATED_BY = actor;
        targetConns.push(gcn);
      }
      if (gcn._row) dirtyConnectionsMap[gcn.INTERCONNECTION_ID] = gcn;
    });
  };

  parsed.interfaces.forEach(function(iface) {
    var existingPort = null;
    var cageNum = iface.portInfo ? iface.portInfo.cage : 0;
    var laneNum = iface.portInfo ? iface.portInfo.lane : 0;

    if (hasLaneBreakoutStyle) {
      // Exact lane match first (e.g. Ethernet20/1, Ethernet29/2, Ethernet33/1, Ethernet33)
      var desiredCanon = iface.portInfo && iface.portInfo.canonical ? iface.portInfo.canonical : iface.rawPort;
      var exactPort = swPorts.find(function(p) {
        if (isBondingPortRow_(p) || duplicatePortIdsMap[p.PORT_ID]) return false;
        var pn = clean_(p.PORT_NAME).replace(/\s+/g, "");
        return pn.toLowerCase() === desiredCanon.toLowerCase() || pn.toLowerCase() === iface.rawPort.toLowerCase();
      }) || null;

      // Primary lane (<cage>/1) or unslashed SFP+ cage (<cage>) may also have legacy ghost "Ethernet<cage>" or "Ethernet1/<cage>"
      var legacyMatches = [];
      if (cageNum > 0 && (laneNum === 1 || laneNum === 0)) {
        legacyMatches = swPorts.filter(function(p) {
          if (isBondingPortRow_(p) || duplicatePortIdsMap[p.PORT_ID]) return false;
          if (exactPort && clean_(p.PORT_ID) === clean_(exactPort.PORT_ID)) return false;
          var pn = clean_(p.PORT_NAME).replace(/\s+/g, "");
          if (new RegExp("^(?:Ethernet|Eth|Et)" + cageNum + "$", "i").test(pn)) return true;
          if (cageNum >= 2 && !cliExactNamesSet[pn.toLowerCase()] && new RegExp("^(?:Ethernet|Eth|Et)1\\/" + cageNum + "$", "i").test(pn)) return true;
          return false;
        });
      }

      if (exactPort) {
        existingPort = exactPort;
        legacyMatches.forEach(function(ghost) {
          migrateGhostPortConnections(ghost, exactPort);
          duplicatePortIdsMap[ghost.PORT_ID] = true;
          if (ghost._row) duplicatePortRowsToDelete.push(ghost);
        });
      } else if (legacyMatches.length > 0) {
        existingPort = legacyMatches[0];
        // Rename legacy Ethernet2 / Ethernet1/2 -> canonical Ethernet2/1 in-place keeping PORT_ID intact
        if (desiredCanon && clean_(existingPort.PORT_NAME) !== desiredCanon) {
          existingPort.PORT_NAME = desiredCanon;
        }
        for (var li = 1; li < legacyMatches.length; li++) {
          migrateGhostPortConnections(legacyMatches[li], existingPort);
          duplicatePortIdsMap[legacyMatches[li].PORT_ID] = true;
          if (legacyMatches[li]._row) duplicatePortRowsToDelete.push(legacyMatches[li]);
        }
      }
    } else {
      existingPort = swPorts.find(function(p) {
        if (isBondingPortRow_(p) || duplicatePortIdsMap[p.PORT_ID]) return false;
        return normalizeCliPortNumKey_(p.PORT_NAME) === iface.key ||
          clean_(p.PORT_NAME).toLowerCase() === iface.rawPort.toLowerCase();
      }) || null;

      // On Ruijie single-chassis switches, match & consolidate legacy CSV/template ports ("20", "0/20", "Ethernet1/20", "Gi0/20") cleanly into canonical Te0/20 or Fo0/49
      if (cageNum > 0 && /^(?:RJ:(?:te|fo|tf|hu)0\/)/i.test(iface.key)) {
        var hasExplicitSameCageDifferentTier = parsed.interfaces.some(function(other) {
          return other !== iface && other.portInfo && other.portInfo.cage === cageNum && /^(?:RJ:|STK:)/i.test(other.key);
        });
        var legacyRjMatches = swPorts.filter(function(p) {
          if (isBondingPortRow_(p) || duplicatePortIdsMap[p.PORT_ID]) return false;
          if (existingPort && clean_(p.PORT_ID) === clean_(existingPort.PORT_ID)) return false;
          var pn = clean_(p.PORT_NAME).replace(/\s+/g, "");
          if (pn === String(cageNum) || pn === ("0/" + cageNum)) return true;
          if (isFullRuijieSingleChassisCli && !hasExplicitSameCageDifferentTier) {
            return new RegExp("^(?:Ethernet|Eth|Et|GigabitEthernet|Gi|FastEthernet|Fa)(?:1\\/|0\\/)?" + cageNum + "$", "i").test(pn);
          }
          return false;
        });

        if (existingPort) {
          if (iface.portInfo && iface.portInfo.canonical && clean_(existingPort.PORT_NAME) !== iface.portInfo.canonical) {
            existingPort.PORT_NAME = iface.portInfo.canonical;
          }
          legacyRjMatches.forEach(function(ghost) {
            migrateGhostPortConnections(ghost, existingPort);
            duplicatePortIdsMap[ghost.PORT_ID] = true;
            if (ghost._row) duplicatePortRowsToDelete.push(ghost);
          });
        } else if (legacyRjMatches.length > 0) {
          // Prefer a legacy port that already holds an active customer connection so its PORT_ID & link stay untouched
          var connHolderIdx = legacyRjMatches.findIndex(function(lp) {
            return activeConnsOnSw.some(function(cn) { return !isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === clean_(lp.PORT_ID); });
          });
          if (connHolderIdx > 0) {
            var tmp = legacyRjMatches[0];
            legacyRjMatches[0] = legacyRjMatches[connHolderIdx];
            legacyRjMatches[connHolderIdx] = tmp;
          }
          existingPort = legacyRjMatches[0];
          if (iface.portInfo && iface.portInfo.canonical) {
            existingPort.PORT_NAME = iface.portInfo.canonical;
          }
          for (var rli = 1; rli < legacyRjMatches.length; rli++) {
            migrateGhostPortConnections(legacyRjMatches[rli], existingPort);
            duplicatePortIdsMap[legacyRjMatches[rli].PORT_ID] = true;
            if (legacyRjMatches[rli]._row) duplicatePortRowsToDelete.push(legacyRjMatches[rli]);
          }
        }
      }
    }

    var opStatus = iface.isDown ? "Down" : "Up";
    var role = iface.role;
    var policy = role === "Uplink"
      ? "Trunk"
      : ((iface.vlanMode === "Trunk" || iface.vlanMode === "QinQ") ? "Shared" : "Dedicated");

    var trunkSummary = iface.allowedVlans ? summarizeVlanSpecCompact_(iface.allowedVlans, 90) : "";
    var uplinkTarget = "";
    if (role === "Uplink" && iface.isConnected && !iface.isDown) {
      if (iface.portChannel) {
        var poLabel = iface.channelGroup + (iface.portChannel.description ? (" → " + iface.portChannel.description) : "");
        uplinkTarget = iface.description ? (poLabel + " (" + iface.description + ")") : poLabel;
      } else {
        var baseDescLbl = (iface.infraClass && typeof buildInfraUplinkLabel_ === "function")
          ? buildInfraUplinkLabel_(iface.infraClass, iface.description)
          : clean_(iface.description);
        uplinkTarget = [baseDescLbl, (trunkSummary ? ("Trunk " + trunkSummary) : "")].filter(Boolean).join(" · ");
      }
    }

    var noteParts = [];
    if (iface.opticType) noteParts.push(iface.opticType);
    noteParts.push(iface.isDown ? "disabled (shutdown)" : iface.linkStatus);
    if (iface.description) noteParts.push(iface.description);
    if (iface.portChannel) {
      noteParts.push(iface.channelGroup + (iface.portChannel.description ? (" " + iface.portChannel.description) : ""));
    } else if (iface.vlanMode === "QinQ" && iface.vlanId) {
      noteParts.push("dot1q-tunnel S-VLAN " + iface.vlanId);
    } else if (iface.vlanMode === "Trunk" && trunkSummary) {
      noteParts.push("Trunk " + trunkSummary);
    } else if (iface.vlanMode === "Access" && iface.vlanId) {
      noteParts.push("Access VLAN " + iface.vlanId);
    }
    var portNotes = noteParts.join(" · ");

    var resolvedRate = resolveCliPortRate_(iface, detectedSpec, cageNum, defaultPortRate, !!brokenOutCages[cageNum]);

    if (existingPort) {
      existingPort.PORT_TYPE = resolvedRate;
      existingPort.OPERATIONAL_STATUS = opStatus;
      existingPort.ASSIGNMENT_POLICY = policy;
      existingPort.PORT_ROLE = role;
      existingPort.UPLINK_TARGET = uplinkTarget;
      existingPort.BONDING_GROUP = iface.channelGroup || "";
      if (role === "Uplink" && uplinkTarget) {
        existingPort.ASSIGNMENT_STATUS = "Uplink Connected";
      } else if (clean_(existingPort.ASSIGNMENT_STATUS) === "Uplink Connected") {
        existingPort.ASSIGNMENT_STATUS = "Available";
      }
      existingPort.NOTES = portNotes;
      if (existingPort._row) dirtyPortsMap[existingPort.PORT_ID] = existingPort;
      portByCliKey[iface.key] = existingPort;
    } else {
      var numVal = iface.key.indexOf("NUM:") === 0 ? iface.key.slice(4) : "";
      var pName = hasLaneBreakoutStyle
        ? (iface.portInfo && iface.portInfo.canonical ? iface.portInfo.canonical : iface.rawPort)
        : (numVal ? (defaultPrefix + numVal) : (iface.portInfo && iface.portInfo.canonical ? iface.portInfo.canonical : iface.rawPort));
      var createdPort = {
        PORT_ID: pad4("PRT", ++maxPortNum),
        SWITCH_ID: swId,
        PORT_NAME: pName,
        PORT_TYPE: resolvedRate,
        OPERATIONAL_STATUS: opStatus,
        ASSIGNMENT_POLICY: policy,
        ASSIGNMENT_STATUS: (role === "Uplink" && uplinkTarget) ? "Uplink Connected" : "Available",
        PORT_ROLE: role,
        UPLINK_TARGET: uplinkTarget,
        NOTES: portNotes,
        BONDING_GROUP: iface.channelGroup || ""
      };
      newPorts.push(createdPort);
      swPorts.push(createdPort);
      portByCliKey[iface.key] = createdPort;
    }
  });

  // 3b. Sync Logical Bonding / LAG Rows (Po, Ag, Eth-Trunk, ae, BAGG, lag, bonding)
  var bondingSyncedCount = 0;
  parsed.bondingList.forEach(function(b) {
    var existingLag = swPorts.find(function(p) {
      return isBondingPortRow_(p) && normalizeBondingName_(p.PORT_NAME).toLowerCase() === b.name.toLowerCase();
    }) || null;

    var lagOp = b.isDown ? "Down" : "Up";
    var lagTarget = (b.role === "Uplink" && b.isConnected && !b.isDown)
      ? (b.description || (b.name + " Connected"))
      : "";
    var lagNotesParts = [];
    if (b.description) lagNotesParts.push(b.description);
    if (b.speed) lagNotesParts.push("Speed " + b.speed);
    if (b.allowedVlans) lagNotesParts.push("Trunk " + summarizeVlanSpecCompact_(b.allowedVlans, 90));
    else if (b.accessVlan) lagNotesParts.push((b.mode || "Access") + " VLAN " + b.accessVlan);
    if (b.members.length) lagNotesParts.push("Members: " + b.members.join(", "));
    var lagNotes = lagNotesParts.join(" · ");

    if (existingLag) {
      existingLag.PORT_NAME = b.name;
      existingLag.PORT_TYPE = "LAG / Bonding";
      existingLag.OPERATIONAL_STATUS = lagOp;
      existingLag.ASSIGNMENT_POLICY = b.mode === "Access" ? "Dedicated" : "Trunk";
      existingLag.PORT_ROLE = b.role;
      existingLag.UPLINK_TARGET = lagTarget;
      existingLag.NOTES = lagNotes;
      existingLag.BONDING_GROUP = b.name;
      existingLag.ASSIGNMENT_STATUS = (b.role === "Uplink" && lagTarget) ? "Uplink Connected" : (clean_(existingLag.ASSIGNMENT_STATUS) === "Uplink Connected" ? "Available" : existingLag.ASSIGNMENT_STATUS);
      if (existingLag._row) dirtyPortsMap[existingLag.PORT_ID] = existingLag;
    } else {
      var newLag = {
        PORT_ID: pad4("PRT", ++maxPortNum),
        SWITCH_ID: swId,
        PORT_NAME: b.name,
        PORT_TYPE: "LAG / Bonding",
        OPERATIONAL_STATUS: lagOp,
        ASSIGNMENT_POLICY: b.mode === "Access" ? "Dedicated" : "Trunk",
        ASSIGNMENT_STATUS: (b.role === "Uplink" && lagTarget) ? "Uplink Connected" : "Available",
        PORT_ROLE: b.role,
        UPLINK_TARGET: lagTarget,
        NOTES: lagNotes,
        BONDING_GROUP: b.name
      };
      newPorts.push(newLag);
      swPorts.push(newLag);
    }
    bondingSyncedCount++;
  });

  if (newPorts.length > 0) appendObjectsBatch_(DB.PORT, newPorts);
  var dirtyPorts = Object.keys(dirtyPortsMap).map(function(k) { return dirtyPortsMap[k]; });
  if (dirtyPorts.length > 0) writeObjectsBatch_(DB.PORT, dirtyPorts);

  // Permanently delete deduplicated ghost port rows (descending row index so row numbers never shift)
  var cleanedDuplicatesCount = 0;
  if (duplicatePortRowsToDelete.length > 0) {
    duplicatePortRowsToDelete
      .sort(function(a, b) { return b._row - a._row; })
      .forEach(function(ghost) {
        deleteRowPermanent_(DB.PORT, ghost._row);
        cleanedDuplicatesCount++;
      });
  }

  // 4. Sync Active Client/Backhaul Interconnections & Customers
  var maxCusNum = 0;
  allCustomers.forEach(function(c) {
    var m = clean_(c.CUSTOMER_ID).match(/^CUS-(\d+)$/i);
    if (m) maxCusNum = Math.max(maxCusNum, parseInt(m[1], 10) || 0);
  });

  var custPool = allCustomers.slice();
  var newCustomers = [];
  var newConnections = [];

  parsed.interfaces.forEach(function(iface) {
    if (iface.role !== "Client" || !iface.isConnected || iface.isDown) return;
    if (iface.channelGroup) return; // Client LAG handled at bonding level if needed, not duplicated per member
    if (!iface.vlanMode || (!iface.vlanId && !iface.allowedVlans)) return;
    var portObj = portByCliKey[iface.key];
    if (!portObj) return;

    var portId = clean_(portObj.PORT_ID);
    var connsOnPort = activeConnsOnSw.filter(function(cn) {
      return !isTrue_(cn.IS_DELETED) && clean_(cn.PORT_ID) === portId && clean_(cn.CONNECTION_STATUS).toLowerCase() !== "inactive";
    });

    if (connsOnPort.length > 0 && iface.vlanMode === "Trunk" && iface.allowedVlans) {
      var trunkParsed = expandDiscreteVlanSpec_(iface.allowedVlans, 64);
      var ownerCustIds = {};
      connsOnPort.forEach(function(cn) { ownerCustIds[clean_(cn.CUSTOMER_ID)] = true; });

      var portlessSiblings = activeConnsOnSw.filter(function(cn) {
        if (isTrue_(cn.IS_DELETED) || clean_(cn.PORT_ID) || !ownerCustIds[clean_(cn.CUSTOMER_ID)]) return false;
        var cnVlans = getAllVlansFromConnection_(cn);
        return cnVlans.length > 0 && cnVlans.every(function(v) { return isVlanInParsedSpec_(v, trunkParsed); });
      });

      if (portlessSiblings.length > 0 || connsOnPort.length > 1) {
        var groupConns = connsOnPort.concat(portlessSiblings);
        groupConns.forEach(function(sib) {
          var sibChanged = false;
          if (!clean_(sib.PORT_ID)) {
            sib.PORT_ID = portId;
            sibChanged = true;
          }
          if (clean_(sib.VLAN_MODE) !== "Trunk") {
            var existingSpec = clean_(sib.ALLOWED_VLANS) || clean_(sib.VLAN_ID);
            sib.VLAN_MODE = "Trunk";
            sib.VLAN_ID = "";
            sib.ALLOWED_VLANS = existingSpec;
            sibChanged = true;
          }
          if (iface.description && clean_(sib.INTERCONNECTION_NOTES).indexOf(iface.description) === -1) {
            sib.INTERCONNECTION_NOTES = [clean_(sib.INTERCONNECTION_NOTES), "CLI: " + iface.description].filter(Boolean).join(" · ");
            sibChanged = true;
          }
          if (sibChanged) {
            sib.KETERANGAN_DATA_CENTER = buildKet(portObj, sib);
            sib.UPDATED_AT = now;
            sib.UPDATED_BY = actor;
            if (sib._row) dirtyConnectionsMap[sib.INTERCONNECTION_ID] = sib;
          }
        });
        return;
      }
    }

    if (connsOnPort.length === 1) {
      var exCon = connsOnPort[0];
      var expVlanId = (iface.vlanMode === "Access" || iface.vlanMode === "QinQ" || iface.vlanMode === "Hybrid") ? iface.vlanId : "";
      var expAllowed = (iface.vlanMode === "Trunk" || iface.vlanMode === "Hybrid") ? iface.allowedVlans : "";
      var expKet = buildKet(portObj, exCon);
      var needUpdate = clean_(exCon.VLAN_MODE) !== iface.vlanMode ||
        clean_(exCon.VLAN_ID) !== expVlanId ||
        clean_(exCon.ALLOWED_VLANS) !== expAllowed ||
        clean_(exCon.KETERANGAN_DATA_CENTER) !== expKet ||
        (iface.description && clean_(exCon.INTERCONNECTION_NOTES).indexOf(iface.description) === -1);

      if (needUpdate) {
        exCon.VLAN_MODE = iface.vlanMode;
        exCon.VLAN_ID = expVlanId;
        exCon.ALLOWED_VLANS = expAllowed;
        exCon.KETERANGAN_DATA_CENTER = buildKet(portObj, exCon);
        if (iface.description && clean_(exCon.INTERCONNECTION_NOTES).indexOf(iface.description) === -1) {
          exCon.INTERCONNECTION_NOTES = [clean_(exCon.INTERCONNECTION_NOTES), "CLI: " + iface.description].filter(Boolean).join(" · ");
        }
        exCon.UPDATED_AT = now;
        exCon.UPDATED_BY = actor;
        if (exCon._row) dirtyConnectionsMap[exCon.INTERCONNECTION_ID] = exCon;
      }
      return;
    }

    if (connsOnPort.length > 1) return;

    var primaryVlanLookup = iface.vlanId || (/^\d+$/.test(iface.allowedVlans) ? iface.allowedVlans : "");
    var vlanPol = existingSwVlans[String(primaryVlanLookup)] || null;
    var vlanNameStr = vlanPol ? vlanPol.VLAN_NAME : "";
    var derivedName = deriveClientNameFromCliPort_(iface.description, vlanNameStr);

    // HARD GUARD: JANGAN PERNAH membuat pelanggan di MASTER_PELANGGAN untuk port infrastruktur
    // (IXP/Peering, Upstream/Transit, Content/CDN, Management/OOB, Uplink/Downlink/Backbone) atau artefak CLI (mis. "Exit")!
    var postDeriveInfra = iface.infraClass || (typeof classifyNetworkPortDescription_ === "function"
      ? (classifyNetworkPortDescription_(iface.description, { vlanName: vlanNameStr, isFromSwitch: true }) ||
         classifyNetworkPortDescription_(derivedName, { vlanName: vlanNameStr, isFromSwitch: true }))
      : null);
    if (postDeriveInfra) {
      if (postDeriveInfra.category !== "CLI_ARTIFACT" && portObj) {
        portObj.PORT_ROLE = "Uplink";
        portObj.ASSIGNMENT_POLICY = "Trunk";
        portObj.UPLINK_TARGET = typeof buildInfraUplinkLabel_ === "function"
          ? buildInfraUplinkLabel_(postDeriveInfra, iface.description || derivedName)
          : (iface.description || derivedName);
        portObj.ASSIGNMENT_STATUS = "Uplink Connected";
        if (portObj._row) dirtyPortsMap[portObj.PORT_ID] = portObj;
      }
      return;
    }
    if (!derivedName) return; // Jangan cetak placeholder "Client SW-xxx Port" tanpa nama pelanggan nyata!

    var cust = findMatchingCustomerId_(derivedName, custPool);
    if (!cust) {
      var newCid = pad4("CUS", ++maxCusNum);
      var extObj = {
        PERUSAHAAN: derivedName,
        LOCALLOOP: true,
        LAYANAN: "Backhaul / Local Loop (" + iface.description + ")",
        BANDWIDTH: iface.speed || "10G",
        DATA_CENTER_POP: dc ? clean_(dc.DC_CODE) : "",
        SWITCH: clean_(sw.HOSTNAME),
        PORT: clean_(portObj.PORT_NAME),
        VLAN_MODE: iface.vlanMode,
        VLAN: iface.vlanId || iface.allowedVlans
      };
      cust = {
        CUSTOMER_ID: newCid,
        CUSTOMER_TYPE: "Local Loop",
        CUSTOMER_NAME: derivedName,
        COMPANY_NAME: derivedName,
        CUSTOMER_CATEGORY: "ISP / Operator",
        CUSTOMER_STATUS: "Active",
        CONTACT_PERSON: "",
        PHONE: "",
        ALTERNATIVE_PHONE: "",
        EMAIL: "",
        ADDRESS: "",
        CITY: "",
        PROVINCE: "",
        CUSTOMER_SOURCE: "Switch CLI Config",
        ASSIGNED_STAFF: "",
        SERVICE_TYPE: "Backhaul / Local Loop (" + iface.description + ")",
        NOTES: "Terdeteksi otomatis dari konfigurasi aktif " + sw.HOSTNAME + " (" + portObj.PORT_NAME + " · " + iface.description + "). Lengkapi data kontak.",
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
        BRANCH: dc ? inferBranchFromPop_(dc.DC_CODE) : "",
        SEGMENT: "Local Loop",
        BANDWIDTH: iface.speed || "10G",
        SITE_NAME: iface.description || portObj.PORT_NAME,
        IP_ADDRESS: "",
        SN_ONU: "",
        CONTRACT_STATUS: "Active",
        MRR_AFTER_TAX: "",
        EXTENDED_FIELDS_JSON: serializeExtendedFieldsCompact_(extObj),
        LAST_SYNCED_AT: nowIso
      };
      newCustomers.push(cust);
      custPool.push(cust);
    }

    var newConnId = pad4("CON", ++maxConnNum);
    var vlanIdVal = (iface.vlanMode === "Access" || iface.vlanMode === "QinQ" || iface.vlanMode === "Hybrid") ? iface.vlanId : "";
    var allowedVal = (iface.vlanMode === "Trunk" || iface.vlanMode === "Hybrid") ? iface.allowedVlans : "";
    var newConn = {
      INTERCONNECTION_ID: newConnId,
      CUSTOMER_ID: clean_(cust.CUSTOMER_ID),
      DATA_CENTER_ID: dc ? clean_(dc.DC_ID) : "",
      RACK_ID: rack ? clean_(rack.RACK_ID) : clean_(sw.RACK_ID),
      SWITCH_ID: swId,
      PORT_ID: portId,
      VLAN_MODE: iface.vlanMode,
      VLAN_ID: vlanIdVal,
      NATIVE_VLAN: iface.nativeVlan || "",
      ALLOWED_VLANS: allowedVal,
      KETERANGAN_DATA_CENTER: "",
      INTERCONNECTION_NOTES: [
        "CLI: " + (iface.description || portObj.PORT_NAME),
        iface.opticType ? ("Optic: " + iface.opticType) : ""
      ].filter(Boolean).join(" · "),
      CONNECTION_STATUS: "Active",
      CREATED_AT: now,
      CREATED_BY: actor,
      UPDATED_AT: now,
      UPDATED_BY: actor,
      IS_DELETED: false
    };
    newConn.KETERANGAN_DATA_CENTER = buildKet(portObj, newConn);
    newConnections.push(newConn);
    activeConnsOnSw.push(newConn);
  });

  if (newCustomers.length > 0) appendObjectsBatch_(DB.CUSTOMERS, newCustomers);
  if (newConnections.length > 0) appendObjectsBatch_(DB.CONNECTIONS, newConnections);
  var dirtyConns = Object.keys(dirtyConnectionsMap).map(function(k) { return dirtyConnectionsMap[k]; });
  if (dirtyConns.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConns);

  runBatchValidationNoLock_(actor, { skipNotifications: true });
  invalidateAllCaches_();

  var connectedCount = parsed.interfaces.filter(function(i) { return i.isConnected && !i.isDown; }).length;
  var downCount = parsed.interfaces.filter(function(i) { return i.isDown; }).length;
  var uplinkCount = parsed.interfaces.filter(function(i) { return i.role === "Uplink"; }).length;

  var msg = "Konfigurasi CLI " + sw.HOSTNAME + " berhasil disinkronkan: " +
    parsed.interfaces.length + " port fisik (" + connectedCount + " connected, " + downCount + " shutdown, " + uplinkCount + " uplink), " +
    bondingSyncedCount + " bonding/LAG, +" +
    newVlans.length + " VLAN baru (" + dirtyVlans.length + " diperbarui), +" +
    newCustomers.length + " pelanggan baru, +" + newConnections.length + " interkoneksi baru (" + dirtyConns.length + " disinkronkan)" +
    (cleanedDuplicatesCount > 0 ? (", " + cleanedDuplicatesCount + " port duplikat dibersihkan") : "") + ".";
  logAction_(actor, "IMPORT_CLI", "MASTER_SWITCH", swId, msg);

  return {
    success: true,
    switchId: swId,
    hostname: sw.HOSTNAME,
    portsCreated: newPorts.length,
    portsUpdated: dirtyPorts.length,
    cleanedDuplicates: cleanedDuplicatesCount,
    bondingSynced: bondingSyncedCount,
    connectedPorts: connectedCount,
    downPorts: downCount,
    uplinkPorts: uplinkCount,
    vlansCreated: newVlans.length,
    vlansUpdated: dirtyVlans.length,
    customersCreated: newCustomers.length,
    connectionsCreated: newConnections.length,
    connectionsUpdated: dirtyConns.length,
    message: msg
  };
}

function apiImportSwitchCliConfig(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};
  var mode = clean_(payload.mode).toLowerCase() || "text";
  return withLock_(function() {
    var infra = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
    if (mode === "seed_cli_primary") {
      var priKey = clean_(infra.PRIMARY_CLI_SETTING_KEY) || "CLI_SEED_PRIMARY_IMPORTED";
      if (!isTrue_(payload.force)) {
        var settings = getSettingsMap_();
        if (isTrue_(settings[priKey])) {
          return { success: true, skipped: true, message: "Konfigurasi CLI switch utama sudah disinkronkan sebelumnya." };
        }
      }
      var allSw = readObjects_(DB.SWITCH);
      var priHost = clean_(infra.PRIMARY_CLI_TARGET_HOST) || "SW-PRIMARY-CORE";
      var targetSw = findTargetSwitchForCliImport_(allSw, clean_(payload.switchId), priHost);
      if (!targetSw) {
        return { success: true, skipped: true, message: "Target switch CLI utama belum ada di inventaris." };
      }
      var priText = (typeof getPrimarySwitchCliSeedText_ === "function") ? getPrimarySwitchCliSeedText_() : "";
      if (!clean_(priText)) {
        return { success: true, skipped: true, message: "Dataset seed CLI lokal tidak tersedia pada lingkungan ini." };
      }
      var res = syncCliConfigToSwitchInternal_(auth.actor, clean_(targetSw.SWITCH_ID), priText, payload);
      upsertSetting_(priKey, "true", auth.actor);
      return res;
    }

    if (mode === "seed_cli_secondary") {
      var secKey = clean_(infra.SECONDARY_CLI_SETTING_KEY) || "CLI_SEED_SECONDARY_IMPORTED";
      if (!isTrue_(payload.force)) {
        var settingsRj = getSettingsMap_();
        if (isTrue_(settingsRj[secKey])) {
          return { success: true, skipped: true, message: "Konfigurasi CLI switch sekunder sudah disinkronkan sebelumnya." };
        }
      }
      var allSwRj = readObjects_(DB.SWITCH);
      var secHost = clean_(infra.SECONDARY_CLI_TARGET_HOST) || "SW-SECONDARY-AGG";
      var targetSwRj = findTargetSwitchForCliImport_(allSwRj, clean_(payload.switchId), secHost);
      if (!targetSwRj) {
        return { success: true, skipped: true, message: "Target switch CLI sekunder belum ada di inventaris." };
      }
      var secText = (typeof getSecondarySwitchCliSeedText_ === "function") ? getSecondarySwitchCliSeedText_() : "";
      if (!clean_(secText)) {
        return { success: true, skipped: true, message: "Dataset seed CLI lokal tidak tersedia pada lingkungan ini." };
      }
      var resRj = syncCliConfigToSwitchInternal_(auth.actor, clean_(targetSwRj.SWITCH_ID), secText, payload);
      upsertSetting_(secKey, "true", auth.actor);
      return resRj;
    }

    var cliText = String(payload.cliText || "");
    if (!clean_(cliText)) {
      throw new Error("Tempel output 'show interfaces status' dan/atau 'show running-config' terlebih dahulu.");
    }
    return syncCliConfigToSwitchInternal_(auth.actor, clean_(payload.switchId), cliText, payload);
  });
}
