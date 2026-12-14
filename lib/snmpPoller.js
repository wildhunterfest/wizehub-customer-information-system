const dgram = require('dgram');
const {
  encodeSnmpRequestPacket,
  decodeSnmpPduPacket
} = require('./snmpTrapCodec');

const OIDS = {
  sysDescr: '1.3.6.1.2.1.1.1',
  sysObjectID: '1.3.6.1.2.1.1.2',
  sysName: '1.3.6.1.2.1.1.5',
  sysLocation: '1.3.6.1.2.1.1.6',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifType: '1.3.6.1.2.1.2.2.1.3',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifName: '1.3.6.1.2.1.31.1.1.1.1',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
  ifStackStatus: '1.3.6.1.2.1.31.1.2.1.3',
  entPhysicalMfgName: '1.3.6.1.2.1.47.1.1.1.1.12',
  entPhysicalModelName: '1.3.6.1.2.1.47.1.1.1.1.13',
  dot1dBasePortIfIndex: '1.3.6.1.2.1.17.1.4.1.2',
  dot1qVlanCurrentEgressPorts: '1.3.6.1.2.1.17.7.1.4.2.1.4',
  dot1qVlanCurrentUntaggedPorts: '1.3.6.1.2.1.17.7.1.4.2.1.5',
  dot1qVlanStaticName: '1.3.6.1.2.1.17.7.1.4.3.1.1',
  dot1qVlanStaticEgressPorts: '1.3.6.1.2.1.17.7.1.4.3.1.2',
  dot1qVlanStaticUntaggedPorts: '1.3.6.1.2.1.17.7.1.4.3.1.4',
  dot1qPvid: '1.3.6.1.2.1.17.7.1.4.5.1.1',
  dot3adAggPortListPorts: '1.2.840.10006.300.43.1.1.2.1.1',
  dot3adAggPortSelectedAggID: '1.2.840.10006.300.43.1.2.1.1.12',
  dot3adAggPortAttachedAggID: '1.2.840.10006.300.43.1.2.1.1.13',
  ciscoPagpGroupIfIndex: '1.3.6.1.4.1.9.9.98.1.1.1.1.8',
  ciscoLagPortListPorts: '1.3.6.1.4.1.9.9.225.1.4.1.1.1',
  huaweiTrunkIfIndex: '1.3.6.1.4.1.2011.5.25.41.1.3.3.1.4',
  huaweiTrunkMemStatus: '1.3.6.1.4.1.2011.5.25.41.1.4.1.1.3',
  vtpVlanName: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1',
  ciscoVmVlan: '1.3.6.1.4.1.9.9.68.1.2.2.1.2',
  ciscoTrunkVlans: '1.3.6.1.4.1.9.9.46.1.6.1.1.4',
  ciscoTrunkVlans2k: '1.3.6.1.4.1.9.9.46.1.6.1.1.17',
  ciscoTrunkVlans3k: '1.3.6.1.4.1.9.9.46.1.6.1.1.18',
  ciscoTrunkVlans4k: '1.3.6.1.4.1.9.9.46.1.6.1.1.19'
};

function decodePortListMask(rawBuf, fallbackValueStr) {
  let buf = Buffer.isBuffer(rawBuf) ? rawBuf : null;
  if (!buf && fallbackValueStr && /^[0-9a-f]{2}(?::[0-9a-f]{2})*$/i.test(String(fallbackValueStr).trim())) {
    buf = Buffer.from(String(fallbackValueStr).split(':').map(h => parseInt(h, 16)));
  }
  if (!buf || !buf.length) return [];
  const ports = [];
  for (let byteIdx = 0; byteIdx < buf.length; byteIdx++) {
    const b = buf[byteIdx];
    if (b === 0) continue;
    for (let bit = 0; bit < 8; bit++) {
      if (b & (0x80 >> bit)) {
        ports.push(String(byteIdx * 8 + bit + 1));
      }
    }
  }
  return ports;
}

function decodeCiscoVlanBitmask(rawBuf, fallbackValueStr, baseOffset = 0) {
  let buf = Buffer.isBuffer(rawBuf) ? rawBuf : null;
  if (!buf && fallbackValueStr && /^[0-9a-f]{2}(?::[0-9a-f]{2})*$/i.test(String(fallbackValueStr).trim())) {
    buf = Buffer.from(String(fallbackValueStr).split(':').map(h => parseInt(h, 16)));
  }
  if (!buf || !buf.length) return [];
  const vids = [];
  for (let byteIdx = 0; byteIdx < buf.length; byteIdx++) {
    const b = buf[byteIdx];
    if (b === 0) continue;
    for (let bit = 0; bit < 8; bit++) {
      if (b & (0x80 >> bit)) {
        const vid = baseOffset + byteIdx * 8 + bit;
        if (vid > 1 && vid < 4095 && !(vid >= 1002 && vid <= 1005)) {
          vids.push(String(vid));
        }
      }
    }
  }
  return vids;
}

function compareOidStrings(a, b) {
  const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  const min = Math.min(pa.length, pb.length);
  for (let i = 0; i < min; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return pa.length - pb.length;
}

function parseTargetHostAndPort(rawIp, defaultPort) {
  const cleaned = String(rawIp || '').split('/')[0].trim();
  const hostPortMatch = cleaned.match(/^([^:\s]+):(\d+)$/);
  if (hostPortMatch) {
    return { host: hostPortMatch[1], port: Number(hostPortMatch[2]) || defaultPort };
  }
  return { host: cleaned, port: defaultPort };
}

function sendUdpSnmpRequest(socket, host, port, packetBuf, expectedReqId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.removeListener('message', onMsg);
      socket.removeListener('error', onErr);
      reject(new Error(`SNMP timeout ke ${host}:${port} (${timeoutMs}ms)`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('message', onMsg);
      socket.removeListener('error', onErr);
    };

    const onMsg = msg => {
      if (settled) return;
      try {
        const decoded = decodeSnmpPduPacket(msg);
        if (decoded.requestId !== expectedReqId) return;
        settled = true;
        cleanup();
        resolve(decoded);
      } catch (_err) {
        // Ignore malformed packets from unrelated UDP traffic
      }
    };

    const onErr = err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    socket.on('message', onMsg);
    socket.on('error', onErr);
    socket.send(packetBuf, port, host, err => {
      if (err && !settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
  });
}

async function walkSubtree(socket, { host, port, community, baseOid, timeoutMs, nextRequestId, version = 1, maxRepetitions = 10, maxIterations = 800 }) {
  const results = [];
  let cursorOid = baseOid;
  let useGetBulk = version === 1;
  let retriedAtCursor = false;

  for (let iter = 0; iter < maxIterations; iter++) {
    const reqId = nextRequestId();
    const pkt = encodeSnmpRequestPacket({
      version,
      community,
      requestId: reqId,
      pduType: useGetBulk ? 'getbulk' : 'getnext',
      oids: [cursorOid],
      maxRepetitions
    });

    let resp;
    try {
      resp = await sendUdpSnmpRequest(socket, host, port, pkt, reqId, timeoutMs);
    } catch (err) {
      if (useGetBulk) {
        // Step down from GetBulk to GetNext at current cursor (prevents mid-walk MTU truncation!)
        useGetBulk = false;
        retriedAtCursor = true;
        continue;
      }
      if (!retriedAtCursor && results.length > 0) {
        retriedAtCursor = true;
        continue;
      }
      if (results.length === 0) throw err;
      break;
    }

    if (resp.errorStatus !== 0) {
      if (useGetBulk) {
        useGetBulk = false;
        retriedAtCursor = true;
        continue;
      }
      break;
    }
    retriedAtCursor = false;

    const vbs = resp.varbinds || [];
    if (!vbs.length) break;

    let done = false;
    let advanced = false;
    for (const vb of vbs) {
      if (!vb.oid || vb.endOfMibView || vb.noSuchObject) {
        done = true;
        break;
      }
      if (!vb.oid.startsWith(baseOid + '.')) {
        done = true;
        break;
      }
      if (compareOidStrings(vb.oid, cursorOid) <= 0) {
        done = true;
        break;
      }
      results.push({
        oid: vb.oid,
        suffix: vb.oid.slice(baseOid.length + 1),
        value: vb.value,
        raw: vb.raw || null
      });
      cursorOid = vb.oid;
      advanced = true;
    }
    if (done || !advanced) break;
  }

  return results;
}

class SnmpPoller {
  /**
   * Pure Node.js SNMPv2c Active Poller over UDP (default port 161).
   * Walks configured switches periodically to update port Up/Down status,
   * rate/speed, ifAlias descriptions, and VLAN lists in real time.
   */
  constructor(runtime, opts = {}) {
    this.runtime = runtime;
    this.port = Number(opts.port || process.env.SNMP_POLL_PORT || 161);
    this.intervalMs = Math.max(5000, Number(opts.intervalMs || (Number(process.env.SNMP_POLL_INTERVAL_SECONDS || 60) * 1000)));
    this.timeoutMs = Math.max(500, Number(opts.timeoutMs || process.env.SNMP_POLL_TIMEOUT_MS || 4000));
    this.timer = null;
    this.isPolling = false;
    this.lastPollAt = null;
    this.lastError = '';
    this.lastSummary = '';
    this._reqCounter = 1000;
  }

  _nextReqId() {
    this._reqCounter = (this._reqCounter + 1) & 0x7fffffff;
    if (this._reqCounter < 1) this._reqCounter = 1;
    return this._reqCounter;
  }

  async walkSwitch(sw) {
    if (!sw) throw new Error('Data switch tidak valid.');
    const community = String(sw.SNMP_COMMUNITY || '').trim();
    if (!community) throw new Error(`SNMP Community belum diisi pada ${sw.HOSTNAME || sw.SWITCH_ID}.`);
    const target = parseTargetHostAndPort(sw.MANAGEMENT_IP, this.port);
    if (!target.host) throw new Error(`Management IP belum diisi pada ${sw.HOSTNAME || sw.SWITCH_ID}.`);

    const socket = dgram.createSocket('udp4');
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, () => {
        socket.removeListener('error', reject);
        resolve();
      });
    });

    const configuredVer = String(sw.SNMP_VERSION || 'v2c').trim().toLowerCase();
    let snmpVersion = (configuredVer === 'v1' || configuredVer === '1') ? 0 : 1;
    const allowV1Fallback = configuredVer === 'auto';
    const walk = (baseOid, opts = {}) => walkSubtree(socket, {
      host: target.host,
      port: target.port,
      community,
      baseOid,
      timeoutMs: opts.timeoutMs || this.timeoutMs,
      nextRequestId: () => this._nextReqId(),
      version: opts.version !== undefined ? opts.version : snmpVersion
    });

    try {
      // Fail-fast reachability probe first (auto-falls back to SNMPv1 when SNMP_VERSION === 'auto')
      let sysNameRows;
      try {
        sysNameRows = await walk(OIDS.sysName);
      } catch (probeErr) {
        if (allowV1Fallback && snmpVersion === 1) {
          try {
            sysNameRows = await walk(OIDS.sysName, { version: 0, timeoutMs: Math.min(this.timeoutMs, 2000) });
            snmpVersion = 0;
          } catch (_v1Err) {
            throw probeErr;
          }
        } else {
          const verTag = snmpVersion === 0 ? 'SNMP v1' : 'SNMP v2c';
          throw new Error(String(probeErr && probeErr.message || probeErr).replace(/^SNMP\b/, verTag));
        }
      }
      const sysDescrRows = await walk(OIDS.sysDescr).catch(() => []);
      const sysObjRows = await walk(OIDS.sysObjectID).catch(() => []);
      const sysLocRows = await walk(OIDS.sysLocation).catch(() => []);
      const entMfgRows = await walk(OIDS.entPhysicalMfgName).catch(() => []);
      const entModelRows = await walk(OIDS.entPhysicalModelName).catch(() => []);
      const ifDescrRows = await walk(OIDS.ifDescr);
      const ifTypeRows = await walk(OIDS.ifType).catch(() => []);
      const ifNameRows = await walk(OIDS.ifName).catch(() => []);
      const ifOperRows = await walk(OIDS.ifOperStatus);
      const ifHighRows = await walk(OIDS.ifHighSpeed).catch(() => []);
      const ifSpeedRows = ifHighRows.length ? [] : await walk(OIDS.ifSpeed).catch(() => []);
      const ifAliasRows = await walk(OIDS.ifAlias).catch(() => []);
      const sysDescrText = sysDescrRows.length ? String(sysDescrRows[0].value || '') : '';
      const sysObjText = sysObjRows.length ? String(sysObjRows[0].value || '').replace(/^\.+/, '') : '';
      const isCiscoDevice = /^1\.3\.6\.1\.4\.1\.9\b/.test(sysObjText) || /cisco|nx-os|\bios\b/i.test(sysDescrText);
      const isHuaweiDevice = /^1\.3\.6\.1\.4\.1\.2011\b/.test(sysObjText) || /huawei|versatile routing platform|\bvrp\b/i.test(sysDescrText);

      // Always walk IF-MIB::ifStackStatus AND IEEE 802.3ad LAG tables (static + LACP + Down LAGs across all vendors)
      const ifStackRows = await walk(OIDS.ifStackStatus).catch(() => []);
      const lagSelectedRows = await walk(OIDS.dot3adAggPortSelectedAggID).catch(() => []);
      const lagAttachRows = await walk(OIDS.dot3adAggPortAttachedAggID).catch(() => []);
      const lagPortListRows = await walk(OIDS.dot3adAggPortListPorts).catch(() => []);
      const ciscoPagpRows = isCiscoDevice ? await walk(OIDS.ciscoPagpGroupIfIndex).catch(() => []) : [];
      const ciscoLagListRows = isCiscoDevice ? await walk(OIDS.ciscoLagPortListPorts).catch(() => []) : [];
      const huaweiTrunkIfRows = isHuaweiDevice ? await walk(OIDS.huaweiTrunkIfIndex).catch(() => []) : [];
      const huaweiTrunkMemRows = isHuaweiDevice ? await walk(OIDS.huaweiTrunkMemStatus).catch(() => []) : [];

      const vlanStaticRows = await walk(OIDS.dot1qVlanStaticName).catch(() => []);
      const vlanEgressRows = await walk(OIDS.dot1qVlanStaticEgressPorts).catch(() => []);
      const vlanUntaggedRows = await walk(OIDS.dot1qVlanStaticUntaggedPorts).catch(() => []);
      const vlanCurrentEgressRows = vlanEgressRows.length ? [] : await walk(OIDS.dot1qVlanCurrentEgressPorts).catch(() => []);
      const vlanCurrentUntaggedRows = vlanUntaggedRows.length ? [] : await walk(OIDS.dot1qVlanCurrentUntaggedPorts).catch(() => []);
      const vtpVlanRows = (vlanStaticRows.length && !isCiscoDevice) ? [] : await walk(OIDS.vtpVlanName).catch(() => []);
      const walkCiscoPortVlans = isCiscoDevice || (!vlanEgressRows.length && !vlanCurrentEgressRows.length && vtpVlanRows.length > 0);
      const ciscoVmVlanRows = walkCiscoPortVlans ? await walk(OIDS.ciscoVmVlan).catch(() => []) : [];
      const ciscoTrunkRows = walkCiscoPortVlans ? await walk(OIDS.ciscoTrunkVlans).catch(() => []) : [];
      const ciscoTrunk2kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans2k).catch(() => []) : [];
      const ciscoTrunk3kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans3k).catch(() => []) : [];
      const ciscoTrunk4kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans4k).catch(() => []) : [];
      const bridgePortRows = await walk(OIDS.dot1dBasePortIfIndex).catch(() => []);
      const pvidRows = await walk(OIDS.dot1qPvid).catch(() => []);

      const ifMap = new Map();
      const ensureIf = idx => {
        const key = String(idx || '').trim();
        if (!key) return null;
        if (!ifMap.has(key)) {
          ifMap.set(key, {
            ifIndex: key,
            portName: '',
            ifType: 0,
            operStatus: '',
            speedMbps: 0,
            ifAlias: '',
            pvid: '',
            bondingGroup: '',
            allowedVlanSet: new Set(),
            untaggedVlanSet: new Set()
          });
        }
        return ifMap.get(key);
      };

      for (const r of ifDescrRows) {
        const entry = ensureIf(r.suffix);
        if (entry && !entry.portName) entry.portName = String(r.value || '').trim();
      }
      for (const r of ifTypeRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.ifType = Number(r.value) || 0;
      }
      for (const r of ifNameRows) {
        const entry = ensureIf(r.suffix);
        if (entry && String(r.value || '').trim()) entry.portName = String(r.value || '').trim();
      }
      for (const r of ifOperRows) {
        const entry = ensureIf(r.suffix);
        if (entry) {
          const code = String(r.value || '').trim();
          entry.operStatus = (code === '1' || code.toLowerCase() === 'up') ? 'Up' : (code === '2' || code.toLowerCase() === 'down') ? 'Down' : '';
        }
      }
      for (const r of ifHighRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.speedMbps = Number(r.value) || entry.speedMbps;
      }
      for (const r of ifSpeedRows) {
        const entry = ensureIf(r.suffix);
        if (entry && !entry.speedMbps) {
          const bps = Number(r.value) || 0;
          // RFC 2863: 32-bit ifSpeed saturates at 4294967295 bps for >=10G ports; leave 0 so hardware cage rate is preserved
          if (bps > 0 && bps < 4294967295) entry.speedMbps = Math.round(bps / 1000000);
        }
      }
      for (const r of ifAliasRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.ifAlias = String(r.value || '').trim();
      }

      const bridgeToIf = new Map();
      for (const r of bridgePortRows) {
        bridgeToIf.set(String(r.suffix), String(r.value || '').trim());
      }

      // Universal 6-layer LAG / Bonding membership resolver (Arista, Cisco, Huawei, Juniper, Ruijie, H3C, Dell, Aruba, MikroTik, etc.)
      const isLagName = nm => {
        const s = String(nm || '').trim();
        if (!s || /\.\d+$/.test(s)) return false;
        return /^(?:Po\d|Port-?Channel|Port-?aggregator|Ag\d|AggregatePort|Eth-?Trunk|ae\d|BAGG|Bridge-?Aggregation|Trk\d|lag-?\s*\d|bonding|bond\d|smartgroup|sa\d)/i.test(s);
      };
      const isLagEntry = entry => !!(entry && entry.portName && !/\.\d+$/.test(entry.portName) && (entry.ifType === 161 || isLagName(entry.portName)));
      const isPhysicalMember = entry => {
        if (!entry || !entry.portName || isLagEntry(entry)) return false;
        if (/\.\d+$/.test(entry.portName) && !/^port\d+\.\d+\.\d+$/i.test(entry.portName)) return false;
        if (/^(?:vlan|vl\d|vlanif|irb|bvi|bdi\d|svi\d|null|nu\d*$|lo\d*$|loopback|mgmt|management|cpu)/i.test(entry.portName)) return false;
        return true;
      };
      const lagEntries = Array.from(ifMap.values()).filter(isLagEntry);
      const resolveAggEntry = rawId => {
        const id = String(rawId || '').trim();
        if (!id || id === '0') return null;
        const direct = ifMap.get(id);
        if (isLagEntry(direct)) return direct;
        const viaBridge = bridgeToIf.get(id);
        if (viaBridge) {
          const bEntry = ifMap.get(viaBridge);
          if (isLagEntry(bEntry)) return bEntry;
        }
        if (/^\d+$/.test(id)) {
          const idNum = parseInt(id, 10);
          const byNum = lagEntries.filter(e => {
            const m = String(e.portName || '').match(/(\d+)$/);
            return m && parseInt(m[1], 10) === idNum;
          });
          if (byNum.length === 1) return byNum[0];
        }
        return null;
      };
      const resolveMemberEntry = rawId => {
        const id = String(rawId || '').trim();
        if (!id || id === '0') return null;
        const direct = ifMap.get(id);
        if (isPhysicalMember(direct)) return direct;
        const viaBridge = bridgeToIf.get(id);
        if (viaBridge) {
          const bEntry = ifMap.get(viaBridge);
          if (isPhysicalMember(bEntry)) return bEntry;
        }
        return null;
      };

      // Layer 1: IF-MIB::ifStackStatus (1-hop & 2-hop stack graph; covers static LAGs, LACP & Down members)
      const higherToLowers = new Map();
      for (const r of ifStackRows) {
        const parts = String(r.suffix || '').split('.');
        if (parts.length !== 2) continue;
        const [higherIdx, lowerIdx] = parts;
        if (!higherIdx || higherIdx === '0' || !lowerIdx || lowerIdx === '0' || String(r.value) !== '1') continue;
        if (!higherToLowers.has(higherIdx)) higherToLowers.set(higherIdx, []);
        higherToLowers.get(higherIdx).push(lowerIdx);
      }
      for (const [higherIdx, lowers] of higherToLowers.entries()) {
        const aggEntry = ifMap.get(higherIdx);
        if (!isLagEntry(aggEntry)) continue;
        for (const lowerIdx of lowers) {
          const directMember = ifMap.get(lowerIdx);
          if (isPhysicalMember(directMember)) {
            directMember.bondingGroup = aggEntry.portName;
          } else {
            // Check 2-hop sub-layer stacking (e.g., Junos / Cisco virtual sub-layers under LAG)
            const subLowers = higherToLowers.get(lowerIdx) || [];
            for (const subIdx of subLowers) {
              const subMember = ifMap.get(subIdx);
              if (isPhysicalMember(subMember)) {
                subMember.bondingGroup = aggEntry.portName;
              }
            }
          }
        }
      }

      // Layer 2: IEEE 802.3ad dot3adAggPortSelectedAggID & dot3adAggPortAttachedAggID
      for (const r of [...lagSelectedRows, ...lagAttachRows]) {
        const aggIdx = String(r.value || '').trim();
        if (!aggIdx || aggIdx === '0') continue;
        const memberEntry = resolveMemberEntry(r.suffix);
        const aggEntry = resolveAggEntry(aggIdx);
        if (memberEntry && aggEntry) {
          memberEntry.bondingGroup = aggEntry.portName;
        }
      }

      // Layer 3: IEEE 802.3ad dot3adAggPortListPorts & Cisco CISCO-LAG-MIB clagAggPortListPorts
      for (const r of [...lagPortListRows, ...ciscoLagListRows]) {
        const aggEntry = resolveAggEntry(r.suffix);
        if (!aggEntry) continue;
        const bitPorts = decodePortListMask(r.raw, r.value);
        for (const bp of bitPorts) {
          const viaBridge = bridgeToIf.get(bp);
          const memberEntry = (viaBridge ? resolveMemberEntry(viaBridge) : null) || resolveMemberEntry(bp);
          if (memberEntry) {
            memberEntry.bondingGroup = aggEntry.portName;
          }
        }
      }

      // Layer 4: Cisco CISCO-PAGP-MIB pagpGroupIfIndex (Catalyst PAgP / EtherChannel)
      for (const r of ciscoPagpRows) {
        const aggIdx = String(r.value || '').trim();
        if (!aggIdx || aggIdx === '0' || aggIdx === String(r.suffix)) continue;
        const memberEntry = resolveMemberEntry(r.suffix);
        const aggEntry = resolveAggEntry(aggIdx);
        if (memberEntry && aggEntry) {
          memberEntry.bondingGroup = aggEntry.portName;
        }
      }

      // Layer 5: Huawei HUAWEI-IF-EXT-MIB hwTrunkIfIndex + hwTrunkMemTable (manual/static & LACP Eth-Trunk)
      const hwTrunkToIf = new Map();
      for (const r of huaweiTrunkIfRows) {
        hwTrunkToIf.set(String(r.suffix), String(r.value || '').trim());
      }
      for (const r of huaweiTrunkMemRows) {
        const parts = String(r.suffix || '').split('.');
        if (parts.length < 2) continue;
        const trunkIdx = parts[0];
        const memberIfIdx = parts[1];
        const aggEntry = resolveAggEntry(hwTrunkToIf.get(trunkIdx) || trunkIdx);
        const memberEntry = resolveMemberEntry(memberIfIdx);
        if (aggEntry && memberEntry) {
          memberEntry.bondingGroup = aggEntry.portName;
        }
      }

      const hasLagTelemetry = Boolean(
        ifStackRows.length || lagSelectedRows.length || lagAttachRows.length ||
        lagPortListRows.length || ciscoPagpRows.length || ciscoLagListRows.length || huaweiTrunkMemRows.length
      );
      const activeVlanIds = new Set();
      for (const r of pvidRows) {
        const mappedIf = bridgeToIf.get(String(r.suffix)) || String(r.suffix);
        const entry = ifMap.get(mappedIf);
        const vid = String(r.value || '').trim();
        if (entry && vid && vid !== '1' && vid !== '0') {
          entry.pvid = vid;
          entry.allowedVlanSet.add(vid);
          activeVlanIds.add(String(parseInt(vid, 10) || vid));
        }
      }
      for (const r of [...vlanEgressRows, ...vlanCurrentEgressRows]) {
        const suffixParts = String(r.suffix || '').split('.');
        const rawVid = suffixParts[suffixParts.length - 1];
        const vidNum = parseInt(rawVid, 10);
        const vid = String(vidNum || rawVid);
        if (!vid || vid === '1' || (vidNum >= 1002 && vidNum <= 1005)) continue;
        const bPorts = decodePortListMask(r.raw, r.value);
        if (bPorts.length > 0) activeVlanIds.add(vid);
        for (const bp of bPorts) {
          const mappedIf = bridgeToIf.get(bp) || bp;
          const entry = ifMap.get(mappedIf);
          if (entry) entry.allowedVlanSet.add(vid);
        }
      }
      for (const r of [...vlanUntaggedRows, ...vlanCurrentUntaggedRows]) {
        const suffixParts = String(r.suffix || '').split('.');
        const rawVid = suffixParts[suffixParts.length - 1];
        const vidNum = parseInt(rawVid, 10);
        const vid = String(vidNum || rawVid);
        if (!vid || vid === '1' || (vidNum >= 1002 && vidNum <= 1005)) continue;
        const bPorts = decodePortListMask(r.raw, r.value);
        for (const bp of bPorts) {
          const mappedIf = bridgeToIf.get(bp) || bp;
          const entry = ifMap.get(mappedIf);
          if (entry) entry.untaggedVlanSet.add(vid);
        }
      }

      // Cisco proprietary Access (vmVlan) & Trunk (vlanTrunkPortVlansEnabled 1k..4k) membership
      const knownVtpVids = new Set();
      for (const r of vtpVlanRows) {
        const vidNum = parseInt(String(r.suffix || '').split('.')[0], 10);
        if (vidNum > 1 && vidNum < 4095 && !(vidNum >= 1002 && vidNum <= 1005)) {
          knownVtpVids.add(String(vidNum));
        }
      }
      for (const r of ciscoVmVlanRows) {
        const entry = ifMap.get(String(r.suffix));
        const vidNum = parseInt(String(r.value || '').trim(), 10);
        if (entry && vidNum > 1 && vidNum < 4095 && !(vidNum >= 1002 && vidNum <= 1005)) {
          const vid = String(vidNum);
          entry.pvid = vid;
          entry.allowedVlanSet.add(vid);
          entry.untaggedVlanSet.add(vid);
          activeVlanIds.add(vid);
        }
      }
      const ciscoTrunkBanks = [
        { rows: ciscoTrunkRows, offset: 0 },
        { rows: ciscoTrunk2kRows, offset: 1024 },
        { rows: ciscoTrunk3kRows, offset: 2048 },
        { rows: ciscoTrunk4kRows, offset: 3072 }
      ];
      for (const bank of ciscoTrunkBanks) {
        for (const r of bank.rows) {
          const entry = ifMap.get(String(r.suffix));
          if (!entry) continue;
          let vids = decodeCiscoVlanBitmask(r.raw, r.value, bank.offset);
          if (knownVtpVids.size > 0) {
            vids = vids.filter(v => knownVtpVids.has(v));
          } else if (vids.length > 256) {
            continue;
          }
          for (const vid of vids) {
            entry.allowedVlanSet.add(vid);
            activeVlanIds.add(vid);
          }
        }
      }

      const isDefaultAutoVlanName = (vid, nm) => {
        const s = String(nm || '').trim();
        if (!s) return true;
        const idNum = String(parseInt(vid, 10) || vid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`^VLAN\\s*0*${idNum}$`, 'i').test(s);
      };
      const hasActiveVlanTelemetry = vlanEgressRows.length > 0 || vlanCurrentEgressRows.length > 0 || pvidRows.length > 0 || ciscoVmVlanRows.length > 0 || ciscoTrunkRows.length > 0;
      const shouldFilterUnusedBatchVlans = hasActiveVlanTelemetry && (vlanStaticRows.length > 100 || vtpVlanRows.length > 100);

      const vlans = [];
      const seenVids = new Set();
      for (const r of [...vlanStaticRows, ...vtpVlanRows]) {
        const rawVid = String(r.suffix).split('.')[0];
        const vidNum = parseInt(rawVid, 10);
        const vid = String(vidNum || rawVid);
        if (!vid || vid === '1' || (vidNum >= 1002 && vidNum <= 1005) || seenVids.has(vid)) continue;
        const rawName = String(r.value || '').trim();
        if (shouldFilterUnusedBatchVlans && !activeVlanIds.has(vid) && isDefaultAutoVlanName(vid, rawName)) {
          continue;
        }
        seenVids.add(vid);
        vlans.push({
          vlanId: vid,
          vlanName: rawName || `VLAN ${vid}`,
          modeAllowed: 'Trunk',
          status: 'Active'
        });
      }
      for (const vid of activeVlanIds) {
        const vidNum = parseInt(vid, 10);
        if (!vid || vid === '1' || (vidNum >= 1002 && vidNum <= 1005) || seenVids.has(vid)) continue;
        seenVids.add(vid);
        vlans.push({
          vlanId: vid,
          vlanName: `VLAN ${vid}`,
          modeAllowed: 'Trunk',
          status: 'Active'
        });
      }

      const firstNonEmpty = rows => {
        for (const r of rows || []) {
          const val = String(r.value || '').trim();
          if (val && val !== 'unknown') return val;
        }
        return '';
      };

      const portsOut = Array.from(ifMap.values())
        .filter(p => p.portName)
        .map(p => {
          const allowedArr = Array.from(p.allowedVlanSet).sort((a, b) => Number(a) - Number(b));
          let vlanMode = '';
          let vlanSummary = '';
          if (allowedArr.length > 1) {
            vlanMode = 'Trunk';
            vlanSummary = `VLAN ${allowedArr.slice(0, 8).join(',')}${allowedArr.length > 8 ? ` (+${allowedArr.length - 8})` : ''}`;
          } else if (allowedArr.length === 1) {
            vlanMode = p.untaggedVlanSet.has(allowedArr[0]) ? 'Access' : 'Trunk';
            vlanSummary = `VLAN ${allowedArr[0]}`;
          }
          return {
            ifIndex: p.ifIndex,
            portName: p.portName,
            ifType: p.ifType,
            operStatus: p.operStatus,
            speedMbps: p.speedMbps,
            ifAlias: p.ifAlias,
            pvid: p.pvid,
            bondingGroup: p.bondingGroup,
            vlanMode,
            vlanSummary
          };
        });

      return {
        switchId: sw.SWITCH_ID,
        sourceIp: target.host,
        community,
        sysName: firstNonEmpty(sysNameRows) || sw.HOSTNAME,
        sysDescr: firstNonEmpty(sysDescrRows),
        sysObjectID: firstNonEmpty(sysObjRows),
        sysLocation: firstNonEmpty(sysLocRows),
        entPhysicalMfgName: firstNonEmpty(entMfgRows),
        entPhysicalModelName: firstNonEmpty(entModelRows),
        pruneUnusedDefaultVlans: shouldFilterUnusedBatchVlans,
        hasLagTelemetry,
        ports: portsOut,
        vlans
      };
    } finally {
      try { socket.close(); } catch (_e) {}
    }
  }

  async syncSwitchNow(switchId, actor = 'SNMP_POLLER') {
    const sw = this.runtime.getSwitchTarget(switchId);
    if (!sw) throw new Error('Switch tidak ditemukan.');
    try {
      const snapshot = await this.walkSwitch(sw);
      return await this.runtime.ingestSnmpPollSnapshot(snapshot, actor);
    } catch (err) {
      await this.runtime.recordSnmpPollFailure(sw.SWITCH_ID, err && err.message ? err.message : String(err), actor).catch(() => {});
      throw err;
    }
  }

  async pollAllSwitches() {
    if (this.isPolling) return { skipped: true, reason: 'Cycle sedang berjalan' };
    this.isPolling = true;
    const targets = this.runtime.getPollerTargets();
    let okCount = 0;
    let errCount = 0;
    const errors = [];

    try {
      for (let i = 0; i < targets.length; i += 4) {
        const batch = targets.slice(i, i + 4);
        await Promise.all(batch.map(async sw => {
          try {
            const snap = await this.walkSwitch(sw);
            await this.runtime.ingestSnmpPollSnapshot(snap, 'SNMP_AUTO_POLLER');
            okCount++;
          } catch (err) {
            errCount++;
            const errMsg = err && err.message ? err.message : String(err);
            errors.push(`${sw.HOSTNAME}: ${errMsg}`);
            await this.runtime.recordSnmpPollFailure(sw.SWITCH_ID, errMsg, 'SNMP_AUTO_POLLER').catch(() => {});
          }
        }));
      }
      this.lastPollAt = new Date().toISOString();
      this.lastError = errors[0] || '';
      this.lastSummary = `${okCount} switch OK` + (errCount ? `, ${errCount} unreachable` : '');
      return { polled: targets.length, okCount, errCount, errors };
    } finally {
      this.isPolling = false;
    }
  }

  start(opts = {}) {
    if (this.timer) return;
    if (opts.pollOnStart) {
      setTimeout(() => {
        this.pollAllSwitches().catch(() => {});
      }, 2000).unref();
    }
    this.timer = setInterval(() => {
      this.pollAllSwitches().catch(() => {});
    }, this.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    return {
      enabled: !!this.timer,
      port: this.port,
      intervalSeconds: Math.round(this.intervalMs / 1000),
      isPolling: this.isPolling,
      lastPollAt: this.lastPollAt,
      lastSummary: this.lastSummary,
      lastError: this.lastError
    };
  }
}

module.exports = { SnmpPoller, parseTargetHostAndPort };
