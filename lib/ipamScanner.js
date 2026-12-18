const dgram = require('dgram');
const { execFile } = require('child_process');
const {
  encodeSnmpRequestPacket,
  decodeSnmpPduPacket
} = require('./snmpTrapCodec');

const OID_SYS_DESCR = '1.3.6.1.2.1.1.1.0';
const OID_SYS_OBJECT_ID = '1.3.6.1.2.1.1.2.0';
const OID_SYS_UPTIME = '1.3.6.1.2.1.1.3.0';
const OID_SYS_NAME = '1.3.6.1.2.1.1.5.0';
const OID_IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
const OID_IF_NAME = '1.3.6.1.2.1.31.1.1.1.1';
const OID_IP_AD_ENT_IFINDEX = '1.3.6.1.2.1.4.20.1.2'; // ipAdEntIfIndex.<a.b.c.d> -> <ifIndex>
const OID_IP_AD_ENT_NETMASK = '1.3.6.1.2.1.4.20.1.3'; // ipAdEntNetMask.<a.b.c.d> -> <mask>
const OID_IP_NET_TO_MEDIA_PHYS = '1.3.6.1.2.1.4.22.1.2'; // ipNetToMediaPhysAddress.<ifIndex>.<a.b.c.d> -> MAC
const OID_IP_CIDR_ROUTE_NEXTHOP = '1.3.6.1.2.1.4.24.4.1.4'; // ipCidrRouteNextHop.<dest>.<mask>.<tos>.<nh>
const OID_MIKROTIK_SOFTWARE_ID = '1.3.6.1.4.1.14988.1.1.4.1.0';

function formatMacFromVarbind(vb) {
  if (!vb) return '';
  const raw = vb.raw || vb.rawBuffer;
  if (raw && Buffer.isBuffer(raw) && raw.length === 6) {
    return Array.from(raw).map(b => b.toString(16).padStart(2, '0')).join(':').toUpperCase();
  }
  const s = String(vb.value || '').trim();
  if (/^([0-9a-f]{2}[:\-]){5}[0-9a-f]{2}$/i.test(s)) return s.replace(/-/g, ':').toUpperCase();
  if (s.length === 6) {
    const bytes = Buffer.from(s, 'latin1');
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(':').toUpperCase();
  }
  return '';
}

function uint32ToIpv4(n) {
  const u = Number(n) >>> 0;
  return [(u >>> 24) & 255, (u >>> 16) & 255, (u >>> 8) & 255, u & 255].join('.');
}

function ipv4ToUint32(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(parts[i])) return null;
    const o = parseInt(parts[i], 10);
    if (isNaN(o) || o < 0 || o > 255) return null;
    num = ((num << 8) | o) >>> 0;
  }
  return num >>> 0;
}

function netmaskToPrefixLen(maskIp) {
  const num = ipv4ToUint32(maskIp);
  if (num === null) return null;
  if (num === 0) return 0;
  let prefix = 0;
  let seenZero = false;
  for (let bit = 31; bit >= 0; bit--) {
    const isOne = ((num >>> bit) & 1) === 1;
    if (isOne) {
      if (seenZero) return null;
      prefix++;
    } else {
      seenZero = true;
    }
  }
  return prefix;
}

function parseCidrV4(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const slashIdx = s.indexOf('/');
  const ipPart = slashIdx === -1 ? s : s.slice(0, slashIdx).trim();
  const pLen = slashIdx === -1 ? 32 : parseInt(s.slice(slashIdx + 1).trim(), 10);
  const ipNum = ipv4ToUint32(ipPart);
  if (ipNum === null || isNaN(pLen) || pLen < 0 || pLen > 32) return null;
  const mask = pLen === 0 ? 0 : ((0xffffffff << (32 - pLen)) >>> 0);
  const networkInt = (ipNum & mask) >>> 0;
  const hostSpan = pLen === 32 ? 0 : (Math.pow(2, 32 - pLen) - 1);
  const broadcastInt = (networkInt + hostSpan) >>> 0;
  const usableHosts = pLen >= 31 ? (pLen === 32 ? 1 : 2) : Math.max(0, hostSpan - 1);
  const firstUsableInt = pLen >= 31 ? networkInt : (networkInt + 1) >>> 0;
  const lastUsableInt = pLen >= 31 ? broadcastInt : (broadcastInt - 1) >>> 0;
  return {
    cidr: `${uint32ToIpv4(networkInt)}/${pLen}`,
    prefixLen: pLen,
    networkInt,
    broadcastInt,
    firstUsableInt,
    lastUsableInt,
    usableHosts
  };
}

function parseHostPort(rawHost, defaultPort = 161) {
  const clean = String(rawHost || '').trim();
  const idx = clean.lastIndexOf(':');
  if (idx > 0 && /^\d{1,5}$/.test(clean.slice(idx + 1))) {
    return {
      host: clean.slice(0, idx),
      port: Math.max(1, Math.min(65535, parseInt(clean.slice(idx + 1), 10)))
    };
  }
  return { host: clean, port: Number(defaultPort || 161) };
}

function pingSingleIpv4Detailed(ip, timeoutMs = 800) {
  return new Promise(resolve => {
    const isWin = process.platform === 'win32';
    const cmd = 'ping';
    const args = isWin
      ? ['-n', '1', '-w', String(Math.max(200, timeoutMs)), ip]
      : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ip];
    execFile(cmd, args, { timeout: timeoutMs + 1200, windowsHide: true }, (err, stdout) => {
      const out = String(stdout || '');
      const hasTtl = /\bTTL=\d+/i.test(out);
      const alive = !err && (hasTtl || (!isWin && /1 received/i.test(out)));
      let rttMs = null;
      const m = out.match(/\btime[=<]\s*([0-9.]+)\s*ms/i) || out.match(/\bwaktu[=<]\s*([0-9.]+)\s*ms/i);
      if (m) rttMs = Number(m[1]);
      resolve({ ip, alive, rttMs });
    });
  });
}

async function pingSingleIpv4(ip, timeoutMs = 800) {
  const res = await pingSingleIpv4Detailed(ip, timeoutMs);
  return res.alive;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function detectRouterVendorModel(sysDescr, sysObjectId, fallbackVendor = 'MikroTik', fallbackModel = '') {
  const descr = String(sysDescr || '').trim();
  const oid = String(sysObjectId || '').trim();
  let vendor = fallbackVendor || 'MikroTik';
  let model = fallbackModel || '';

  if (oid.startsWith('1.3.6.1.4.1.14988') || /\bRouterOS\b|\bMikroTik\b/i.test(descr)) {
    vendor = 'MikroTik';
    const m = descr.match(/\bRouterOS\s+([^\r\n(]+)/i);
    if (m && m[1]) model = m[1].trim();
  } else if (oid.startsWith('1.3.6.1.4.1.2011') || /\bHuawei\b|\bVRP\b|\bNE\d+/i.test(descr)) {
    vendor = 'Huawei';
  } else if (oid.startsWith('1.3.6.1.4.1.9.') || /\bCisco\b|\bIOS\b|\bNX-OS\b/i.test(descr)) {
    vendor = 'Cisco';
  } else if (oid.startsWith('1.3.6.1.4.1.2636') || /\bJuniper\b|\bJunos\b/i.test(descr)) {
    vendor = 'Juniper';
  } else if (oid.startsWith('1.3.6.1.4.1.30065') || /\bArista\b/i.test(descr)) {
    vendor = 'Arista';
  } else if (oid.startsWith('1.3.6.1.4.1.4881') || /\bRuijie\b/i.test(descr)) {
    vendor = 'Ruijie';
  }
  return { vendor, model };
}

/**
 * On-Premise IPAM Live Network & Router Gateway Scanner:
 * 1. Connects over read-only SNMP (v1/v2c/auto) to Router Gateways (MikroTik RouterOS & L3 cores)
 *    to read Interface IPs (ipAddrTable), live ARP entries (ipNetToMediaPhysAddress), and bounded Routes (ipCidrRouteTable)
 * 2. Runs SNMP ARP discovery + concurrent ICMP Ping sweep across IPAM subnets
 * 3. Verifies candidate free IPs & CIDR prefixes (/24../32) with live Ping + Router ARP + Route checks before provisioning
 */
class IpamScanner {
  constructor(runtime, opts = {}) {
    this.runtime = runtime;
    this.snmpPort = Number(opts.snmpPort || 161);
    this.snmpTimeoutMs = Number(opts.snmpTimeoutMs || 1800);
    this.pingTimeoutMs = Number(opts.pingTimeoutMs || 700);
    this.pingConcurrency = Number(opts.pingConcurrency || 24);
    this.enablePing = opts.enablePing !== false;
    this._reqId = 40000;
    this._routerCache = new Map();
    this._routerSyncTimer = null;
    this.stats = {
      lastScanAt: null,
      lastSubnetCidr: '',
      lastSummary: '',
      lastRouterSyncAt: null,
      lastRouterSyncSummary: ''
    };
  }

  getStatus() {
    return Object.assign({
      enabled: true,
      pingEnabled: this.enablePing,
      cachedRouters: this._routerCache.size
    }, this.stats);
  }

  startRouterSync({ intervalMs = 120000, syncOnStart = false } = {}) {
    this.stop();
    if (syncOnStart) {
      this.syncRouterGateway('', 'ROUTER_AUTO_SYNC').catch(() => {});
    }
    this._routerSyncTimer = setInterval(() => {
      this.syncRouterGateway('', 'ROUTER_AUTO_SYNC').catch(() => {});
    }, Math.max(15000, Number(intervalMs || 120000)));
    if (typeof this._routerSyncTimer.unref === 'function') {
      this._routerSyncTimer.unref();
    }
  }

  stop() {
    if (this._routerSyncTimer) {
      clearInterval(this._routerSyncTimer);
      this._routerSyncTimer = null;
    }
  }

  _nextReqId() {
    this._reqId = (this._reqId + 1) & 0x7fffffff;
    return this._reqId || 40001;
  }

  _snmpSend(host, port, packetBuf, timeoutMs) {
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { sock.close(); } catch (_e) {}
        const err = new Error('SNMP timeout dari ' + host + ':' + port);
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);

      sock.on('error', err => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { sock.close(); } catch (_e) {}
        reject(err);
      });

      sock.on('message', msg => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { sock.close(); } catch (_e) {}
        try {
          resolve(decodeSnmpPduPacket(msg));
        } catch (err) {
          reject(err);
        }
      });

      sock.send(packetBuf, port, host, err => {
        if (err && !done) {
          done = true;
          clearTimeout(timer);
          try { sock.close(); } catch (_e) {}
          reject(err);
        }
      });
    });
  }

  async _snmpGet(host, port, community, versionNum, oids, timeoutMs) {
    const pkt = encodeSnmpRequestPacket({
      version: versionNum,
      community,
      requestId: this._nextReqId(),
      pduType: 'get',
      oids
    });
    return this._snmpSend(host, port, pkt, timeoutMs || this.snmpTimeoutMs);
  }

  async _snmpWalk(host, port, community, versionNum, baseOid, opts = {}) {
    const maxSteps = Number(opts.maxSteps || 45);
    const maxEntries = Number(opts.maxEntries || 2000);
    const maxRepetitions = Number(opts.maxRepetitions || 15);
    const pduType = versionNum === 1 ? 'getbulk' : 'getnext';
    const timeoutMs = Number(opts.timeoutMs || this.snmpTimeoutMs);
    const rows = [];
    let cursor = baseOid;

    for (let step = 0; step < maxSteps && rows.length < maxEntries; step++) {
      let resp;
      try {
        const pkt = encodeSnmpRequestPacket({
          version: versionNum,
          community,
          requestId: this._nextReqId(),
          pduType,
          maxRepetitions,
          oids: [cursor]
        });
        resp = await this._snmpSend(host, port, pkt, timeoutMs);
      } catch (_e) {
        break;
      }
      if (!resp || resp.errorStatus !== 0 || !Array.isArray(resp.varbinds) || !resp.varbinds.length) break;

      let progressed = false;
      for (const vb of resp.varbinds) {
        if (!vb || !vb.oid || vb.endOfMibView || vb.noSuchObject || vb.noSuchInstance) {
          progressed = false;
          break;
        }
        if (!vb.oid.startsWith(baseOid + '.')) {
          progressed = false;
          break;
        }
        if (vb.oid === cursor) {
          progressed = false;
          break;
        }
        cursor = vb.oid;
        progressed = true;
        rows.push(vb);
        if (rows.length >= maxEntries) break;
      }
      if (!progressed) break;
    }
    return rows;
  }

  async _probeSystemOids(host, port, community, versionPref = 'v2c', timeoutMs = null) {
    const pref = String(versionPref || 'v2c').toLowerCase();
    const candidates = pref === 'v1' ? [0] : (pref === 'auto' ? [1, 0] : [1]);
    let lastErr = 'SNMP tidak merespons.';
    let snmpStatus = 'disconnected';

    for (const versionNum of candidates) {
      try {
        const resp = await this._snmpGet(
          host,
          port,
          community,
          versionNum,
          [OID_SYS_DESCR, OID_SYS_OBJECT_ID, OID_SYS_UPTIME, OID_SYS_NAME],
          timeoutMs || this.snmpTimeoutMs
        );
        if (!resp) continue;
        if (resp.errorStatus === 16) {
          snmpStatus = 'auth_error';
          lastErr = 'SNMP authentication / community ditolak router (authorizationError).';
          continue;
        }
        if (resp.errorStatus !== 0 || !Array.isArray(resp.varbinds) || !resp.varbinds.length) {
          lastErr = 'Router mengembalikan SNMP errorStatus=' + resp.errorStatus;
          continue;
        }
        const map = {};
        for (const vb of resp.varbinds) {
          if (vb && vb.oid && !vb.noSuchObject && !vb.noSuchInstance && vb.value !== null && vb.value !== undefined) {
            map[vb.oid] = vb.value;
          }
        }
        if (!Object.keys(map).length) {
          lastErr = 'OID System tidak tersedia pada target.';
          continue;
        }

        // Probe MikroTik License Software ID silently (non-fatal on non-MikroTik devices)
        let softwareId = '';
        try {
          const mtResp = await this._snmpGet(
            host,
            port,
            community,
            versionNum,
            [OID_MIKROTIK_SOFTWARE_ID],
            Math.min(1000, timeoutMs || this.snmpTimeoutMs)
          );
          if (mtResp && mtResp.errorStatus === 0 && mtResp.varbinds && mtResp.varbinds[0]) {
            const vb = mtResp.varbinds[0];
            if (!vb.noSuchObject && !vb.noSuchInstance && vb.value) {
              softwareId = String(vb.value).trim();
            }
          }
        } catch (_e) {}

        return { ok: true, versionNum, map, softwareId };
      } catch (err) {
        lastErr = err && err.message ? err.message : 'SNMP timeout.';
      }
    }

    return { ok: false, snmpStatus, error: lastErr };
  }

  getAllSnmpTargets() {
    const out = [];
    const seen = new Set();
    const switches = this.runtime.getPollerTargets ? this.runtime.getPollerTargets() : [];
    for (const sw of switches) {
      const key = `${String(sw.MANAGEMENT_IP || '').trim()}|${String(sw.SNMP_COMMUNITY || '').trim()}`;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: 'switch',
        id: String(sw.SWITCH_ID || ''),
        HOSTNAME: String(sw.HOSTNAME || ''),
        MANAGEMENT_IP: String(sw.MANAGEMENT_IP || ''),
        SNMP_COMMUNITY: String(sw.SNMP_COMMUNITY || ''),
        SNMP_VERSION: String(sw.SNMP_VERSION || 'v2c')
      });
    }
    const routers = this.runtime.getRouterTargets ? this.runtime.getRouterTargets({ onlyEnabled: true }) : [];
    for (const rt of routers) {
      const key = `${String(rt.managementIp || '').trim()}|${String(rt.snmpCommunity || '').trim()}`;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: 'router',
        id: String(rt.routerId || ''),
        HOSTNAME: String(rt.name || ''),
        MANAGEMENT_IP: String(rt.managementIp || ''),
        SNMP_COMMUNITY: String(rt.snmpCommunity || ''),
        SNMP_VERSION: String(rt.snmpVersion || 'v2c')
      });
    }
    return out;
  }

  async walkArpTableOnSwitch(target) {
    const entries = [];
    const rawHost = String(target.MANAGEMENT_IP || target.managementIp || '').trim();
    const community = String(target.SNMP_COMMUNITY || target.snmpCommunity || '').trim();
    if (!rawHost || !community) return entries;
    const { host, port } = parseHostPort(rawHost, this.snmpPort);
    const verPref = String(target.SNMP_VERSION || target.snmpVersion || 'v2c').toLowerCase();
    const versionNum = verPref === 'v1' ? 0 : 1;

    const vbs = await this._snmpWalk(host, port, community, versionNum, OID_IP_NET_TO_MEDIA_PHYS, {
      maxSteps: 60,
      maxEntries: 2500
    });
    for (const vb of vbs) {
      const suffix = vb.oid.slice(OID_IP_NET_TO_MEDIA_PHYS.length + 1).split('.');
      if (suffix.length >= 5) {
        const ip = suffix.slice(-4).join('.');
        if (ipv4ToUint32(ip) !== null) {
          entries.push({
            ip,
            mac: formatMacFromVarbind(vb),
            switchId: target.kind === 'router' ? '' : String(target.SWITCH_ID || target.id || ''),
            routerId: target.kind === 'router' ? String(target.id || '') : '',
            hostname: String(target.HOSTNAME || target.name || '')
          });
        }
      }
    }
    return entries;
  }

  async _collectRouterSnmpSnapshot(rt, timeoutOverrideMs = null) {
    const rawHost = String(rt.managementIp || '').trim();
    const community = String(rt.snmpCommunity || '').trim();
    if (!rawHost || !community) {
      return { ok: false, snmpStatus: 'unconfigured', error: 'IP atau SNMP community belum dikonfigurasi.' };
    }
    const { host, port } = parseHostPort(rawHost, this.snmpPort);
    const tMs = timeoutOverrideMs || this.snmpTimeoutMs;

    const probe = await this._probeSystemOids(host, port, community, rt.snmpVersion || 'v2c', tMs);
    if (!probe.ok) {
      return { ok: false, host, port, snmpStatus: probe.snmpStatus || 'disconnected', error: probe.error };
    }

    const ver = probe.versionNum;
    const sysDescr = String(probe.map[OID_SYS_DESCR] || '').trim();
    const sysObjectId = String(probe.map[OID_SYS_OBJECT_ID] || '').trim();
    const sysName = String(probe.map[OID_SYS_NAME] || rt.name || '').trim();
    const upRaw = Number(probe.map[OID_SYS_UPTIME] || 0);
    const uptimeSeconds = isFinite(upRaw) && upRaw > 0 ? Math.floor(upRaw / 100) : 0;
    const detected = detectRouterVendorModel(sysDescr, sysObjectId, rt.vendor, rt.model);

    // 1. Interface Names (ifName, fallback to ifDescr)
    const ifNameMap = {};
    let ifVbs = await this._snmpWalk(host, port, community, ver, OID_IF_NAME, { maxSteps: 20, maxEntries: 500, timeoutMs: tMs });
    if (!ifVbs.length) {
      ifVbs = await this._snmpWalk(host, port, community, ver, OID_IF_DESCR, { maxSteps: 20, maxEntries: 500, timeoutMs: tMs });
    }
    for (const vb of ifVbs) {
      const idx = vb.oid.slice(vb.oid.lastIndexOf('.') + 1);
      if (idx && vb.value) ifNameMap[idx] = String(vb.value).trim();
    }

    // 2. Gateway Interface IPs & Connected Subnets (ipAddrTable)
    const ifIdxVbs = await this._snmpWalk(host, port, community, ver, OID_IP_AD_ENT_IFINDEX, { maxSteps: 20, maxEntries: 500, timeoutMs: tMs });
    const ifMaskVbs = await this._snmpWalk(host, port, community, ver, OID_IP_AD_ENT_NETMASK, { maxSteps: 20, maxEntries: 500, timeoutMs: tMs });
    const ipIfIdx = {};
    for (const vb of ifIdxVbs) {
      const ipStr = vb.oid.slice(OID_IP_AD_ENT_IFINDEX.length + 1);
      if (ipv4ToUint32(ipStr) !== null) ipIfIdx[ipStr] = String(vb.value || '').trim();
    }
    const ipMaskMap = {};
    for (const vb of ifMaskVbs) {
      const ipStr = vb.oid.slice(OID_IP_AD_ENT_NETMASK.length + 1);
      if (ipv4ToUint32(ipStr) !== null) ipMaskMap[ipStr] = String(vb.value || '').trim();
    }

    const allIfIps = Array.from(new Set([...Object.keys(ipIfIdx), ...Object.keys(ipMaskMap)]));
    const interfaceIps = [];
    const connectedSubnetsMap = new Map();
    for (const ipStr of allIfIps) {
      const ipNum = ipv4ToUint32(ipStr);
      if (ipNum === null || ((ipNum >>> 24) & 255) === 127) continue; // skip 127.0.0.0/8 loopback
      const maskStr = ipMaskMap[ipStr] || '255.255.255.255';
      const pLen = netmaskToPrefixLen(maskStr);
      if (pLen === null) continue;
      const parsed = parseCidrV4(`${ipStr}/${pLen}`);
      if (!parsed) continue;
      const ifIndex = ipIfIdx[ipStr] || '';
      const ifaceName = ifNameMap[ifIndex] || (ifIndex ? `if#${ifIndex}` : '');
      interfaceIps.push({
        ip: ipStr,
        ipInt: ipNum,
        netmask: maskStr,
        prefixLen: pLen,
        cidr: parsed.cidr,
        networkInt: parsed.networkInt,
        broadcastInt: parsed.broadcastInt,
        ifIndex,
        interfaceName: ifaceName,
        routerId: rt.routerId,
        routerName: rt.name
      });
      if (pLen >= 16 && pLen <= 31 && !connectedSubnetsMap.has(parsed.cidr)) {
        connectedSubnetsMap.set(parsed.cidr, {
          cidr: parsed.cidr,
          ip: ipStr,
          netmask: maskStr,
          prefixLen: pLen,
          interfaceName: ifaceName,
          gatewayIp: ipStr
        });
      }
    }

    // 3. Live ARP Table (ipNetToMediaPhysAddress)
    const arpVbs = await this._snmpWalk(host, port, community, ver, OID_IP_NET_TO_MEDIA_PHYS, { maxSteps: 60, maxEntries: 2500, timeoutMs: tMs });
    const arpEntries = [];
    for (const vb of arpVbs) {
      const parts = vb.oid.slice(OID_IP_NET_TO_MEDIA_PHYS.length + 1).split('.');
      if (parts.length >= 5) {
        const ip = parts.slice(-4).join('.');
        const ipNum = ipv4ToUint32(ip);
        if (ipNum !== null && ((ipNum >>> 24) & 255) !== 127) {
          const ifIndex = parts[0] || '';
          arpEntries.push({
            ip,
            ipInt: ipNum,
            mac: formatMacFromVarbind(vb),
            ifIndex,
            interfaceName: ifNameMap[ifIndex] || '',
            routerId: rt.routerId,
            routerName: rt.name
          });
        }
      }
    }

    // 4. Bounded Active Routes (ipCidrRouteNextHop - capped at 25 bulk steps / 450 routes)
    const routeVbs = await this._snmpWalk(host, port, community, ver, OID_IP_CIDR_ROUTE_NEXTHOP, {
      maxSteps: 25,
      maxEntries: 450,
      timeoutMs: tMs
    });
    const routes = [];
    const seenRouteCidr = new Set();
    for (const vb of routeVbs) {
      const parts = vb.oid.slice(OID_IP_CIDR_ROUTE_NEXTHOP.length + 1).split('.');
      if (parts.length >= 13) {
        const destIp = parts.slice(0, 4).join('.');
        const maskIp = parts.slice(4, 8).join('.');
        const nextHop = parts.slice(9, 13).join('.');
        const pLen = netmaskToPrefixLen(maskIp);
        if (pLen === null || pLen === 0 || destIp === '0.0.0.0') continue;
        const parsed = parseCidrV4(`${destIp}/${pLen}`);
        if (!parsed || ((parsed.networkInt >>> 24) & 255) === 127) continue;
        if (seenRouteCidr.has(parsed.cidr)) continue;
        seenRouteCidr.add(parsed.cidr);
        routes.push({
          cidr: parsed.cidr,
          prefixLen: pLen,
          networkInt: parsed.networkInt,
          broadcastInt: parsed.broadcastInt,
          nextHop: String(vb.value || nextHop || ''),
          routerId: rt.routerId,
          routerName: rt.name
        });
      }
    }

    const telemetry = {
      fetchedAt: Date.now(),
      host,
      port,
      sysName,
      sysDescr,
      softwareId: probe.softwareId || '',
      vendor: detected.vendor,
      model: detected.model,
      uptimeSeconds,
      interfaceIps,
      connectedSubnets: Array.from(connectedSubnetsMap.values()),
      arpEntries,
      routes
    };
    this._routerCache.set(rt.routerId, telemetry);
    return { ok: true, snmpStatus: 'connected', telemetry };
  }

  async syncRouterGateway(routerId = '', actor = 'ROUTER_SNMP') {
    const rid = String(routerId || '').trim();
    if (!rid) {
      const targets = this.runtime.getRouterTargets ? this.runtime.getRouterTargets({ onlyEnabled: true }) : [];
      const results = [];
      let synced = 0;
      let failed = 0;
      for (const rt of targets) {
        const r = await this.syncRouterGateway(rt.routerId, actor);
        results.push(r);
        if (r && r.success) synced++;
        else failed++;
      }
      this.stats.lastRouterSyncAt = new Date().toISOString();
      this.stats.lastRouterSyncSummary = `${synced}/${targets.length} router terhubung`;
      return {
        success: true,
        total: targets.length,
        synced,
        failed,
        results,
        message: `Sync ${targets.length} Router Gateway selesai (${synced} connected, ${failed} gagal).`
      };
    }

    const rt = (this.runtime.getRouterTargets ? this.runtime.getRouterTargets({ routerId: rid, onlyEnabled: false }) : [])[0];
    if (!rt) throw new Error('Router Gateway tidak ditemukan.');
    if (rt.snmpEnabled === false) {
      return { success: false, routerId: rid, snmpStatus: 'unconfigured', message: `SNMP pada router ${rt.name} sedang dinonaktifkan.` };
    }

    const snap = await this._collectRouterSnmpSnapshot(rt);
    const secret = String(process.env.SNMP_TRAP_WEBHOOK_SECRET || '').trim();
    if (!snap.ok) {
      const failIngest = await this.runtime.callRpc('apiIngestRouterGatewaySnapshot_', [{
        routerId: rt.routerId,
        sourceIp: rt.managementIp,
        snmpStatus: snap.snmpStatus || 'disconnected',
        error: snap.error
      }, secret]);
      return Object.assign({}, failIngest, {
        success: false,
        snmpStatus: snap.snmpStatus || 'disconnected',
        error: snap.error,
        message: `Router ${rt.name} (${rt.managementIp}) gagal terhubung via SNMP: ${snap.error}`
      });
    }

    const t = snap.telemetry;
    const okIngest = await this.runtime.callRpc('apiIngestRouterGatewaySnapshot_', [{
      routerId: rt.routerId,
      sourceIp: t.host,
      snmpStatus: 'connected',
      vendor: t.vendor,
      model: t.model,
      sysName: t.sysName,
      sysDescr: t.sysDescr,
      softwareId: t.softwareId,
      uptimeSeconds: t.uptimeSeconds,
      interfaceIpCount: t.interfaceIps.length,
      arpCount: t.arpEntries.length,
      routeCount: t.routes.length,
      connectedSubnets: t.connectedSubnets,
      sampleRoutes: t.routes.slice(0, 100).map(r => ({ cidr: r.cidr, nextHop: r.nextHop })),
      arpEntries: t.arpEntries
    }, secret]);

    this.stats.lastRouterSyncAt = new Date().toISOString();
    this.stats.lastRouterSyncSummary = `${rt.name}: ${t.arpEntries.length} ARP, ${t.routes.length} Route`;

    return Object.assign({}, okIngest, {
      success: true,
      snmpStatus: 'connected',
      interfaceIpCount: t.interfaceIps.length,
      arpCount: t.arpEntries.length,
      routeCount: t.routes.length,
      softwareId: t.softwareId
    });
  }

  async verifyCandidatesLive(payload = {}, actor = 'IPAM_VERIFY') {
    const cidrs = [];
    if (payload.ipAddress) {
      const s = String(payload.ipAddress).trim();
      cidrs.push(s.includes('/') ? s : `${s}/32`);
    }
    if (Array.isArray(payload.cidrs)) {
      for (const c of payload.cidrs) {
        const s = String(c || '').trim();
        if (s && !cidrs.includes(s)) cidrs.push(s);
      }
    }
    const targets = cidrs.slice(0, 12);
    if (!targets.length) throw new Error('Minimal satu IP atau prefix CIDR harus disertakan.');

    const vrfRaw = String(payload.vrf || 'Global Public').trim();
    const vrfLow = vrfRaw.toLowerCase();
    const dcId = String(payload.dcId || '').trim();
    const explicitRouterIds = Array.isArray(payload.routerIds) ? payload.routerIds.map(x => String(x || '').trim()).filter(Boolean) : [];

    // 1. Snapshot DB subnets & addresses cleanly once
    const dbSnap = await this.runtime.store.enqueue(async () => {
      const sb = this.runtime.sandbox;
      const subnets = sb.readObjects_(sb.DB.IPAM_SUBNETS).filter(s => !sb.isTrue_(s.IS_DELETED)).map(s => Object.assign({}, s));
      const addrs = sb.readObjects_(sb.DB.IPAM_ADDRESSES).filter(a => !sb.isTrue_(a.IS_DELETED)).map(a => Object.assign({}, a));
      return { subnets, addrs, freeRe: sb.IPAM_FREE_KEYWORDS_RE_ };
    });

    // 2. Collect live Router Gateway SNMP tables (Interface IPs, ARP, bounded Routes)
    let routerTargets = this.runtime.getRouterTargets ? this.runtime.getRouterTargets({ onlyEnabled: true, vrf: vrfRaw, dcId }) : [];
    if (!routerTargets.length && this.runtime.getRouterTargets) {
      routerTargets = this.runtime.getRouterTargets({ onlyEnabled: true });
    }
    if (explicitRouterIds.length) {
      routerTargets = routerTargets.filter(r => explicitRouterIds.includes(r.routerId));
    }
    routerTargets = routerTargets.slice(0, 6);

    const liveRouterSnaps = [];
    for (const rt of routerTargets) {
      const snap = await this._collectRouterSnmpSnapshot(rt, Math.min(this.snmpTimeoutMs, 1500)).catch(() => null);
      if (snap && snap.ok && snap.telemetry) {
        liveRouterSnaps.push(snap.telemetry);
      }
    }

    // 3. Plan bounded ICMP Ping sweep across valid candidates
    const parsedTargets = targets.map(c => ({ raw: c, parsed: parseCidrV4(c) }));
    const pingIpsToRun = [];
    const seenPingIp = new Set();
    const MAX_TOTAL_PINGS = 96;
    const perCandHostList = new Map();

    for (const item of parsedTargets) {
      if (!item.parsed) continue;
      const p = item.parsed;
      const hostList = [];
      const cap = p.prefixLen >= 29 ? p.usableHosts : Math.min(p.usableHosts, 32);
      for (let n = p.firstUsableInt; n <= p.lastUsableInt && hostList.length < cap; n++) {
        const ipStr = uint32ToIpv4(n >>> 0);
        hostList.push(ipStr);
        if (!seenPingIp.has(ipStr) && pingIpsToRun.length < MAX_TOTAL_PINGS) {
          seenPingIp.add(ipStr);
          pingIpsToRun.push(ipStr);
        }
      }
      perCandHostList.set(item.raw, {
        hosts: hostList,
        sampled: p.usableHosts > hostList.length
      });
    }

    const pingResultMap = new Map();
    if (this.enablePing && pingIpsToRun.length > 0) {
      const pinged = await runPool(pingIpsToRun, this.pingConcurrency, ip => pingSingleIpv4Detailed(ip, this.pingTimeoutMs));
      for (const r of pinged) {
        if (r && r.ip) pingResultMap.set(r.ip, r);
      }
    }

    // 4. Evaluate each candidate across DB + Live Ping + Router ARP + Router Interface/Route tables
    const freeRe = dbSnap.freeRe || /^(free|available|kosong|unused|empty|unassigned|open|idle|-|none|n\/a)$/i;
    const results = parsedTargets.map(({ raw, parsed }) => {
      if (!parsed) {
        return {
          cidr: raw,
          valid: false,
          verifiedClean: false,
          verdict: 'INVALID',
          dbConflicts: ['Format CIDR IPv4 tidak valid.'],
          pingAlive: [],
          arpHits: [],
          routeHits: []
        };
      }

      const nStart = parsed.networkInt;
      const nEnd = parsed.broadcastInt;
      const dbConflicts = [];

      for (const s of dbSnap.subnets) {
        if (Number(s.IP_VERSION) !== 4) continue;
        if (vrfLow && String(s.VRF || 'Global Public').trim().toLowerCase() !== vrfLow) continue;
        const sA = Number(s.NETWORK_INT);
        const sB = Number(s.BROADCAST_INT);
        const sPref = Number(s.PREFIX_LEN);
        const sRole = String(s.ROLE || '').trim();
        const isParentPool = (sA <= nStart && sB >= nEnd && sPref < parsed.prefixLen) &&
          !String(s.CUSTOMER_ID || '').trim() &&
          (/^(aggregate|pop\s*pool|dynamic\s*pool|container)$/i.test(sRole) || sPref <= 24);
        if (sA <= nEnd && sB >= nStart && !isParentPool) {
          const st = String(s.STATUS || '').trim();
          if (!freeRe.test(st) && st !== 'Deprecated') {
            dbConflicts.push(`${s.CIDR} (${st || 'Active'})`);
          }
        }
      }
      for (const a of dbSnap.addrs) {
        if (Number(a.IP_VERSION) !== 4) continue;
        if (vrfLow && String(a.VRF || 'Global Public').trim().toLowerCase() !== vrfLow) continue;
        const aInt = Number(a.IP_INT);
        const st = String(a.STATUS || '').trim();
        if (aInt >= nStart && aInt <= nEnd && !freeRe.test(st) && st !== 'Deprecated') {
          dbConflicts.push(`${a.IP_ADDRESS} (${st || 'Assigned'})`);
        }
      }

      const pingMeta = perCandHostList.get(raw) || { hosts: [], sampled: false };
      const pingAlive = [];
      let pingCheckedCount = 0;
      for (const ip of pingMeta.hosts) {
        const pr = pingResultMap.get(ip);
        if (pr) {
          pingCheckedCount++;
          if (pr.alive) pingAlive.push({ ip: pr.ip, rttMs: pr.rttMs });
        }
      }

      const arpHits = [];
      const seenArpKey = new Set();
      const routeHits = [];
      const seenRouteKey = new Set();

      for (const tel of liveRouterSnaps) {
        for (const ar of tel.arpEntries) {
          if (ar.ipInt >= nStart && ar.ipInt <= nEnd) {
            const k = `${ar.routerName}|${ar.ip}|${ar.mac}`;
            if (!seenArpKey.has(k)) {
              seenArpKey.add(k);
              arpHits.push({ ip: ar.ip, mac: ar.mac, routerName: ar.routerName, interfaceName: ar.interfaceName });
            }
          }
        }
        for (const ifIp of tel.interfaceIps) {
          if (ifIp.ipInt >= nStart && ifIp.ipInt <= nEnd) {
            const k = `if|${ifIp.routerName}|${ifIp.ip}`;
            if (!seenRouteKey.has(k)) {
              seenRouteKey.add(k);
              routeHits.push({
                cidr: `${ifIp.ip}/32`,
                nextHop: ifIp.interfaceName || 'Router Interface',
                routerName: ifIp.routerName,
                type: 'interface'
              });
            }
          }
        }
        for (const rt of tel.routes) {
          if (rt.networkInt <= nEnd && rt.broadcastInt >= nStart && (rt.prefixLen >= parsed.prefixLen || rt.prefixLen > 24)) {
            const k = `rt|${rt.routerName}|${rt.cidr}`;
            if (!seenRouteKey.has(k)) {
              seenRouteKey.add(k);
              routeHits.push({
                cidr: rt.cidr,
                nextHop: rt.nextHop,
                routerName: rt.routerName,
                type: 'route'
              });
            }
          }
        }
      }

      const liveBusy = pingAlive.length > 0 || arpHits.length > 0 || routeHits.length > 0;
      const anyBusy = liveBusy || dbConflicts.length > 0;
      const liveProbed = liveRouterSnaps.length > 0 || pingCheckedCount > 0;

      let verdict = 'VERIFIED_FREE';
      if (liveBusy) verdict = 'IN_USE_LIVE';
      else if (dbConflicts.length > 0) verdict = 'DB_CONFLICT';
      else if (!liveProbed) verdict = 'DB_ONLY_FREE';

      return {
        cidr: parsed.cidr,
        valid: true,
        liveSupported: liveProbed,
        verifiedClean: !anyBusy,
        verdict,
        pingCheckedCount,
        pingSampled: pingMeta.sampled,
        dbConflicts: dbConflicts.slice(0, 10),
        pingAlive: pingAlive.slice(0, 15),
        arpHits: arpHits.slice(0, 15),
        routeHits: routeHits.slice(0, 15)
      };
    });

    const freeCount = results.filter(r => r.verdict === 'VERIFIED_FREE' || r.verdict === 'DB_ONLY_FREE').length;
    const conflictCount = results.filter(r => r.verdict === 'IN_USE_LIVE' || r.verdict === 'DB_CONFLICT').length;

    return {
      success: true,
      liveSupported: true,
      routersChecked: liveRouterSnaps.length,
      pingEnabled: this.enablePing,
      results,
      actor,
      message: `Uji live selesai: ${freeCount} kandidat bebas, ${conflictCount} terdeteksi dipakai (${liveRouterSnaps.length} Router SNMP${this.enablePing ? ' + ICMP Ping' : ''}).`
    };
  }

  async scanSubnet(subnetId, mode = 'both', actor = 'IPAM_SCANNER') {
    const scanCtx = await this.runtime.store.enqueue(async () => {
      const sb = this.runtime.sandbox;
      const s = sb.findById_(sb.DB.IPAM_SUBNETS, 'SUBNET_ID', subnetId);
      if (!s || sb.isTrue_(s.IS_DELETED)) return null;
      const occupiedInts = [];
      const freeRe = sb.IPAM_FREE_KEYWORDS_RE_ || /^(free|available|kosong|unused|empty|unassigned|open|idle|-|none|n\/a)$/i;
      const subVrf = String(s.VRF || 'Global Public').trim().toLowerCase();
      for (const a of sb.readObjects_(sb.DB.IPAM_ADDRESSES)) {
        if (sb.isTrue_(a.IS_DELETED) || Number(a.IP_VERSION) !== 4) continue;
        if (String(a.VRF || 'Global Public').trim().toLowerCase() !== subVrf) continue;
        const st = String(a.STATUS || '').trim();
        if (!freeRe.test(st) && st !== 'Deprecated') {
          occupiedInts.push(Number(a.IP_INT));
        }
      }
      return { sub: Object.assign({}, s), occupiedInts };
    });
    if (!scanCtx || !scanCtx.sub) throw new Error('Subnet tidak ditemukan.');
    const sub = scanCtx.sub;
    if (Number(sub.IP_VERSION) !== 4 || Number(sub.PREFIX_LEN) < 24) {
      throw new Error('Live Scan hanya mendukung subnet IPv4 ukuran /24 sampai /30.');
    }

    const startNum = Number(sub.NETWORK_INT) >>> 0;
    const endNum = Number(sub.BROADCAST_INT) >>> 0;
    const pLen = Number(sub.PREFIX_LEN);
    const firstHost = pLen <= 30 ? (startNum + 1) >>> 0 : startNum;
    const lastHost = pLen <= 30 ? (endNum - 1) >>> 0 : endNum;

    const hostMap = new Map();
    const modeLow = String(mode || 'both').toLowerCase();

    // 1. Walk SNMP ARP table across Switches AND active Router Gateways (MikroTik/L3)
    let arpCount = 0;
    if (modeLow === 'both' || modeLow === 'arp') {
      const targets = this.getAllSnmpTargets();
      for (const target of targets) {
        try {
          const arpRows = await this.walkArpTableOnSwitch(target);
          for (const row of arpRows) {
            const num = ipv4ToUint32(row.ip);
            if (num !== null && num >= startNum && num <= endNum) {
              arpCount++;
              hostMap.set(row.ip, {
                ip: row.ip,
                alive: true,
                liveStatus: 'Online',
                mac: row.mac,
                switchId: row.switchId,
                source: target.kind === 'router' ? `Router ARP (${row.hostname || 'GW'})` : 'SNMP ARP'
              });
            }
          }
        } catch (_e) {}
      }
    }

    // 2. Concurrent Ping Sweep for remaining hosts (if ping enabled)
    if (this.enablePing && (modeLow === 'both' || modeLow === 'ping')) {
      const ipsToPing = [];
      for (let n = firstHost; n <= lastHost && ipsToPing.length < 254; n++) {
        const ip = uint32ToIpv4(n >>> 0);
        if (!hostMap.has(ip)) ipsToPing.push(ip);
      }
      await runPool(ipsToPing, this.pingConcurrency, async ip => {
        const pr = await pingSingleIpv4Detailed(ip, this.pingTimeoutMs);
        hostMap.set(ip, {
          ip,
          alive: pr.alive,
          liveStatus: pr.alive ? 'Online' : 'Offline',
          mac: '',
          source: 'Ping Sweep'
        });
      });
    }

    const hosts = Array.from(hostMap.values());
    const secret = String(process.env.SNMP_TRAP_WEBHOOK_SECRET || '').trim();
    const ingestRes = await this.runtime.callRpc('apiIngestIpamDiscoverySnapshot_', [{
      subnetId: sub.SUBNET_ID,
      vrf: sub.VRF,
      recordUnregistered: true,
      hosts
    }, secret]);

    const occupiedSet = new Set(scanCtx.occupiedInts);
    const aliveIntSet = new Set();
    for (const h of hosts) {
      if (h.alive) {
        const n = ipv4ToUint32(h.ip);
        if (n !== null) aliveIntSet.add(n);
      }
    }
    let confirmedFreeCount = 0;
    for (let n = firstHost; n <= lastHost; n++) {
      if (!aliveIntSet.has(n >>> 0) && !occupiedSet.has(n >>> 0)) {
        confirmedFreeCount++;
      }
    }

    const onlineCount = hosts.filter(h => h.alive).length;
    this.stats.lastScanAt = new Date().toISOString();
    this.stats.lastSubnetCidr = sub.CIDR;
    this.stats.lastSummary = `${sub.CIDR}: ${onlineCount} online, ${confirmedFreeCount} kosong terkonfirmasi`;

    return Object.assign({}, ingestRes, {
      cidr: sub.CIDR,
      scannedCount: hosts.length,
      onlineCount,
      arpCount,
      confirmedFreeCount,
      actor,
      message: `Scan ${sub.CIDR} selesai (${onlineCount} Online, ${confirmedFreeCount} IP kosong terkonfirmasi, ${ingestRes.rogueDetected || 0} IP aktif baru terdeteksi).`
    });
  }
}

module.exports = { IpamScanner, formatMacFromVarbind, pingSingleIpv4, pingSingleIpv4Detailed };
