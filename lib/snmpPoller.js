const dgram = require('dgram');
const {
  encodeSnmpRequestPacket,
  decodeSnmpPduPacket
} = require('./snmpTrapCodec');

const OIDS = {
  sysDescr: '1.3.6.1.2.1.1.1',
  sysObjectID: '1.3.6.1.2.1.1.2',
  sysUpTime: '1.3.6.1.2.1.1.3',
  sysName: '1.3.6.1.2.1.1.5',
  sysLocation: '1.3.6.1.2.1.1.6',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifType: '1.3.6.1.2.1.2.2.1.3',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifLastChange: '1.3.6.1.2.1.2.2.1.9',
  ifInDiscards: '1.3.6.1.2.1.2.2.1.13',
  ifInErrors: '1.3.6.1.2.1.2.2.1.14',
  ifOutErrors: '1.3.6.1.2.1.2.2.1.20',
  ifName: '1.3.6.1.2.1.31.1.1.1.1',
  ifHCInOctets: '1.3.6.1.2.1.31.1.1.1.6',
  ifHCOutOctets: '1.3.6.1.2.1.31.1.1.1.10',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
  ifStackStatus: '1.3.6.1.2.1.31.1.2.1.3',
  entPhysicalDescr: '1.3.6.1.2.1.47.1.1.1.1.2',
  entPhysicalName: '1.3.6.1.2.1.47.1.1.1.1.7',
  entPhysicalMfgName: '1.3.6.1.2.1.47.1.1.1.1.12',
  entPhysicalModelName: '1.3.6.1.2.1.47.1.1.1.1.13',
  entPhySensorType: '1.3.6.1.2.1.99.1.1.1.1',
  entPhySensorScale: '1.3.6.1.2.1.99.1.1.1.2',
  entPhySensorPrecision: '1.3.6.1.2.1.99.1.1.1.3',
  entPhySensorValue: '1.3.6.1.2.1.99.1.1.1.4',
  hrProcessorLoad: '1.3.6.1.2.1.25.3.3.1.2',
  dot1dBasePortIfIndex: '1.3.6.1.2.1.17.1.4.1.2',
  dot1qTpFdbPort: '1.3.6.1.2.1.17.7.1.2.2.1.2',
  dot1qVlanCurrentEgressPorts: '1.3.6.1.2.1.17.7.1.4.2.1.4',
  dot1qVlanCurrentUntaggedPorts: '1.3.6.1.2.1.17.7.1.4.2.1.5',
  dot1qVlanStaticName: '1.3.6.1.2.1.17.7.1.4.3.1.1',
  dot1qVlanStaticEgressPorts: '1.3.6.1.2.1.17.7.1.4.3.1.2',
  dot1qVlanStaticUntaggedPorts: '1.3.6.1.2.1.17.7.1.4.3.1.4',
  dot1qPvid: '1.3.6.1.2.1.17.7.1.4.5.1.1',
  lldpLocPortId: '1.0.8802.1.1.2.1.3.7.1.3',
  lldpRemPortId: '1.0.8802.1.1.2.1.4.1.1.7',
  lldpRemSysName: '1.0.8802.1.1.2.1.4.1.1.9',
  cdpCacheDeviceId: '1.3.6.1.4.1.9.9.23.1.2.1.1.6',
  cdpCacheDevicePort: '1.3.6.1.4.1.9.9.23.1.2.1.1.7',
  dot3adAggPortListPorts: '1.2.840.10006.300.43.1.1.2.1.1',
  dot3adAggPortSelectedAggID: '1.2.840.10006.300.43.1.2.1.1.12',
  dot3adAggPortAttachedAggID: '1.2.840.10006.300.43.1.2.1.1.13',
  ciscoCpu5m: '1.3.6.1.4.1.9.9.109.1.1.1.1.8',
  ciscoPagpGroupIfIndex: '1.3.6.1.4.1.9.9.98.1.1.1.1.8',
  ciscoLagPortListPorts: '1.3.6.1.4.1.9.9.225.1.4.1.1.1',
  huaweiCpuUsage: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5',
  huaweiMemUsage: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.7',
  huaweiTemperature: '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.11',
  huaweiOptRxPower: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.8',
  huaweiOptTxPower: '1.3.6.1.4.1.2011.5.25.31.1.1.3.1.9',
  huaweiTrunkIfIndex: '1.3.6.1.4.1.2011.5.25.41.1.3.3.1.4',
  huaweiTrunkMemStatus: '1.3.6.1.4.1.2011.5.25.41.1.4.1.1.3',
  juniperDomRxPower: '1.3.6.1.4.1.2636.3.60.1.1.1.1.5',
  juniperDomTxPower: '1.3.6.1.4.1.2636.3.60.1.1.1.1.7',
  mikrotikOptRxPower: '1.3.6.1.4.1.14988.1.1.19.1.1.10',
  mikrotikOptTxPower: '1.3.6.1.4.1.14988.1.1.19.1.1.9',
  vtpVlanName: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1',
  ciscoVmVlan: '1.3.6.1.4.1.9.9.68.1.2.2.1.2',
  ciscoTrunkVlans: '1.3.6.1.4.1.9.9.46.1.6.1.1.4',
  ciscoTrunkVlans2k: '1.3.6.1.4.1.9.9.46.1.6.1.1.17',
  ciscoTrunkVlans3k: '1.3.6.1.4.1.9.9.46.1.6.1.1.18',
  ciscoTrunkVlans4k: '1.3.6.1.4.1.9.9.46.1.6.1.1.19'
};

function normalizePortMatchKey(name) {
  return String(name || '').trim().replace(/\s+/g, '')
    .replace(/^FourHundredGig(?:abit)?E(?:thernet)?|^400GE/i, '400ge')
    .replace(/^TwoHundredGig(?:abit)?E(?:thernet)?|^200GE/i, '200ge')
    .replace(/^HundredGig(?:abit)?E(?:thernet)?|^100GE/i, 'hu')
    .replace(/^FortyGig(?:abit)?E(?:thernet)?|^40GE/i, 'fo')
    .replace(/^Twenty-?FiveGig(?:abit)?E(?:thernet)?|^TFGig(?:abit)?E(?:thernet)?|^25GE/i, 'tf')
    .replace(/^Ten-?Gig(?:abit)?E(?:thernet)?|^XGigabitEthernet|^XGE|^XG(?=\d)|^10GE/i, 'te')
    .replace(/^GigabitEthernet|^GigE|^GE(?=\d)/i, 'gi')
    .replace(/^FastEthernet/i, 'fa')
    .replace(/^Ethernet/i, 'et')
    .toLowerCase();
}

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
    this.slowIntervalMs = Math.max(60000, Number(opts.slowIntervalMs || (Number(process.env.SNMP_SLOW_POLL_MINUTES || 10) * 60 * 1000)));
    this.timeoutMs = Math.max(500, Number(opts.timeoutMs || process.env.SNMP_POLL_TIMEOUT_MS || 4000));
    this.timer = null;
    this.isPolling = false;
    this.lastPollAt = null;
    this.lastError = '';
    this.lastSummary = '';
    this._reqCounter = 1000;
    this._lastSlowWalkAt = new Map(); // switchId -> timestamp ms
    this._prevCounters = new Map();   // switchId -> { ts, ports: Map(ifIndex -> { inOctets, outOctets, inErr, outErr }) }
  }

  _nextReqId() {
    this._reqCounter = (this._reqCounter + 1) & 0x7fffffff;
    if (this._reqCounter < 1) this._reqCounter = 1;
    return this._reqCounter;
  }

  async walkSwitch(sw, walkOpts = {}) {
    if (!sw) throw new Error('Data switch tidak valid.');
    const community = String(sw.SNMP_COMMUNITY || '').trim();
    if (!community) throw new Error(`SNMP Community belum diisi pada ${sw.HOSTNAME || sw.SWITCH_ID}.`);
    const target = parseTargetHostAndPort(sw.MANAGEMENT_IP, this.port);
    if (!target.host) throw new Error(`Management IP belum diisi pada ${sw.HOSTNAME || sw.SWITCH_ID}.`);

    const nowMs = Date.now();
    const lastSlowTs = this._lastSlowWalkAt.get(sw.SWITCH_ID) || 0;
    const isFullTier = !!walkOpts.forceFull || !lastSlowTs || (nowMs - lastSlowTs) >= this.slowIntervalMs;
    const polledTier = isFullTier ? 'full' : 'fast';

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
      version: opts.version !== undefined ? opts.version : snmpVersion,
      maxRepetitions: opts.maxRepetitions || 10,
      maxIterations: opts.maxIterations || 800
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
      // Fast-tier core walks (always executed every cycle: uptime, ports, status, traffic 64-bit, errors, lastChange, alias)
      const sysUpTimeRows = await walk(OIDS.sysUpTime).catch(() => []);
      const ifDescrRows = await walk(OIDS.ifDescr);
      const ifTypeRows = await walk(OIDS.ifType).catch(() => []);
      const ifNameRows = await walk(OIDS.ifName).catch(() => []);
      const ifOperRows = await walk(OIDS.ifOperStatus);
      const ifHighRows = await walk(OIDS.ifHighSpeed).catch(() => []);
      const ifSpeedRows = ifHighRows.length ? [] : await walk(OIDS.ifSpeed).catch(() => []);
      const ifLastChangeRows = await walk(OIDS.ifLastChange).catch(() => []);
      const ifHCInRows = await walk(OIDS.ifHCInOctets).catch(() => []);
      const ifHCOutRows = await walk(OIDS.ifHCOutOctets).catch(() => []);
      const ifInErrRows = await walk(OIDS.ifInErrors).catch(() => []);
      const ifOutErrRows = await walk(OIDS.ifOutErrors).catch(() => []);
      const ifInDiscRows = await walk(OIDS.ifInDiscards).catch(() => []);
      const ifAliasRows = await walk(OIDS.ifAlias).catch(() => []);

      // Slow-tier walks (executed on first poll, manual Sync, or every 10 minutes: identity, LAG, VLAN, LLDP/CDP, Optics DDM, Health, MAC count)
      const sysDescrRows = isFullTier ? await walk(OIDS.sysDescr).catch(() => []) : [];
      const sysObjRows = isFullTier ? await walk(OIDS.sysObjectID).catch(() => []) : [];
      const sysLocRows = isFullTier ? await walk(OIDS.sysLocation).catch(() => []) : [];
      const entMfgRows = isFullTier ? await walk(OIDS.entPhysicalMfgName).catch(() => []) : [];
      const entModelRows = isFullTier ? await walk(OIDS.entPhysicalModelName).catch(() => []) : [];

      const sysDescrText = sysDescrRows.length ? String(sysDescrRows[0].value || '') : `${sw.VENDOR || ''} ${sw.MODEL || ''}`;
      const sysObjText = sysObjRows.length ? String(sysObjRows[0].value || '').replace(/^\.+/, '') : '';
      const isCiscoDevice = /^1\.3\.6\.1\.4\.1\.9\b/.test(sysObjText) || /cisco|nx-os|\bios\b/i.test(sysDescrText);
      const isHuaweiDevice = /^1\.3\.6\.1\.4\.1\.2011\b/.test(sysObjText) || /huawei|versatile routing platform|\bvrp\b/i.test(sysDescrText);
      const isJuniperDevice = /^1\.3\.6\.1\.4\.1\.2636\b/.test(sysObjText) || /juniper|junos/i.test(sysDescrText);
      const isMikroTikDevice = /^1\.3\.6\.1\.4\.1\.14988\b/.test(sysObjText) || /mikrotik|routeros/i.test(sysDescrText);

      const ifStackRows = isFullTier ? await walk(OIDS.ifStackStatus).catch(() => []) : [];
      const lagSelectedRows = isFullTier ? await walk(OIDS.dot3adAggPortSelectedAggID).catch(() => []) : [];
      const lagAttachRows = isFullTier ? await walk(OIDS.dot3adAggPortAttachedAggID).catch(() => []) : [];
      const lagPortListRows = isFullTier ? await walk(OIDS.dot3adAggPortListPorts).catch(() => []) : [];
      const ciscoPagpRows = (isFullTier && isCiscoDevice) ? await walk(OIDS.ciscoPagpGroupIfIndex).catch(() => []) : [];
      const ciscoLagListRows = (isFullTier && isCiscoDevice) ? await walk(OIDS.ciscoLagPortListPorts).catch(() => []) : [];
      const huaweiTrunkIfRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiTrunkIfIndex).catch(() => []) : [];
      const huaweiTrunkMemRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiTrunkMemStatus).catch(() => []) : [];

      const vlanStaticRows = isFullTier ? await walk(OIDS.dot1qVlanStaticName).catch(() => []) : [];
      const vlanEgressRows = isFullTier ? await walk(OIDS.dot1qVlanStaticEgressPorts).catch(() => []) : [];
      const vlanUntaggedRows = isFullTier ? await walk(OIDS.dot1qVlanStaticUntaggedPorts).catch(() => []) : [];
      const vlanCurrentEgressRows = (isFullTier && !vlanEgressRows.length) ? await walk(OIDS.dot1qVlanCurrentEgressPorts).catch(() => []) : [];
      const vlanCurrentUntaggedRows = (isFullTier && !vlanUntaggedRows.length) ? await walk(OIDS.dot1qVlanCurrentUntaggedPorts).catch(() => []) : [];
      const vtpVlanRows = (isFullTier && (!vlanStaticRows.length || isCiscoDevice)) ? await walk(OIDS.vtpVlanName).catch(() => []) : [];
      const walkCiscoPortVlans = isFullTier && (isCiscoDevice || (!vlanEgressRows.length && !vlanCurrentEgressRows.length && vtpVlanRows.length > 0));
      const ciscoVmVlanRows = walkCiscoPortVlans ? await walk(OIDS.ciscoVmVlan).catch(() => []) : [];
      const ciscoTrunkRows = walkCiscoPortVlans ? await walk(OIDS.ciscoTrunkVlans).catch(() => []) : [];
      const ciscoTrunk2kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans2k).catch(() => []) : [];
      const ciscoTrunk3kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans3k).catch(() => []) : [];
      const ciscoTrunk4kRows = (walkCiscoPortVlans && ciscoTrunkRows.length) ? await walk(OIDS.ciscoTrunkVlans4k).catch(() => []) : [];
      const bridgePortRows = isFullTier ? await walk(OIDS.dot1dBasePortIfIndex).catch(() => []) : [];
      const pvidRows = isFullTier ? await walk(OIDS.dot1qPvid).catch(() => []) : [];

      // LLDP / CDP neighbor discovery, Optical DDM/DOM, Device Health & MAC count (slow tier)
      const lldpLocRows = isFullTier ? await walk(OIDS.lldpLocPortId, { maxIterations: 200 }).catch(() => []) : [];
      const lldpRemSysRows = isFullTier ? await walk(OIDS.lldpRemSysName, { maxIterations: 200 }).catch(() => []) : [];
      const lldpRemPortRows = (isFullTier && lldpRemSysRows.length) ? await walk(OIDS.lldpRemPortId, { maxIterations: 200 }).catch(() => []) : [];
      const cdpDevRows = (isFullTier && (isCiscoDevice || !lldpRemSysRows.length)) ? await walk(OIDS.cdpCacheDeviceId, { maxIterations: 120 }).catch(() => []) : [];
      const cdpPortRows = (isFullTier && cdpDevRows.length) ? await walk(OIDS.cdpCacheDevicePort, { maxIterations: 120 }).catch(() => []) : [];
      const fdbPortRows = isFullTier ? await walk(OIDS.dot1qTpFdbPort, { maxIterations: 120 }).catch(() => []) : [];

      // Device Health (CPU, Memory, Temperature) & Optical DDM/DOM
      const hwCpuRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiCpuUsage, { maxIterations: 80 }).catch(() => []) : [];
      const hwMemRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiMemUsage, { maxIterations: 80 }).catch(() => []) : [];
      const hwTempRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiTemperature, { maxIterations: 80 }).catch(() => []) : [];
      const ciscoCpuRows = (isFullTier && isCiscoDevice) ? await walk(OIDS.ciscoCpu5m, { maxIterations: 40 }).catch(() => []) : [];
      const hrCpuRows = (isFullTier && !hwCpuRows.length && !ciscoCpuRows.length) ? await walk(OIDS.hrProcessorLoad, { maxIterations: 40 }).catch(() => []) : [];

      const hwOptRxRows = (isFullTier && isHuaweiDevice) ? await walk(OIDS.huaweiOptRxPower, { maxIterations: 200 }).catch(() => []) : [];
      const hwOptTxRows = (isFullTier && hwOptRxRows.length) ? await walk(OIDS.huaweiOptTxPower, { maxIterations: 200 }).catch(() => []) : [];
      const junDomRxRows = (isFullTier && isJuniperDevice) ? await walk(OIDS.juniperDomRxPower, { maxIterations: 200 }).catch(() => []) : [];
      const junDomTxRows = (isFullTier && junDomRxRows.length) ? await walk(OIDS.juniperDomTxPower, { maxIterations: 200 }).catch(() => []) : [];
      const mtOptRxRows = (isFullTier && isMikroTikDevice) ? await walk(OIDS.mikrotikOptRxPower, { maxIterations: 120 }).catch(() => []) : [];
      const mtOptTxRows = (isFullTier && mtOptRxRows.length) ? await walk(OIDS.mikrotikOptTxPower, { maxIterations: 120 }).catch(() => []) : [];

      const needEntitySensors = isFullTier && (!junDomRxRows.length && !mtOptRxRows.length);
      const entNameRows = (needEntitySensors && (hwOptRxRows.length || !isHuaweiDevice)) ? await walk(OIDS.entPhysicalName, { maxIterations: 300 }).catch(() => []) : [];
      const entDescrRows = (needEntitySensors && !isHuaweiDevice && !entNameRows.length) ? await walk(OIDS.entPhysicalDescr, { maxIterations: 300 }).catch(() => []) : [];
      const sensorTypeRows = (needEntitySensors && !isHuaweiDevice) ? await walk(OIDS.entPhySensorType, { maxIterations: 300 }).catch(() => []) : [];
      const sensorScaleRows = (sensorTypeRows.length) ? await walk(OIDS.entPhySensorScale, { maxIterations: 300 }).catch(() => []) : [];
      const sensorPrecRows = (sensorTypeRows.length) ? await walk(OIDS.entPhySensorPrecision, { maxIterations: 300 }).catch(() => []) : [];
      const sensorValRows = (sensorTypeRows.length) ? await walk(OIDS.entPhySensorValue, { maxIterations: 300 }).catch(() => []) : [];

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
            inOctets: null,
            outOctets: null,
            inBps: null,
            outBps: null,
            inErr: null,
            outErr: null,
            inDisc: null,
            errDelta: 0,
            rxDbm: null,
            txDbm: null,
            lldpNeighbor: '',
            macCount: 0,
            lastChangeAt: '',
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

      // Compute Uptime, ifLastChange timestamps, 64-bit traffic bps deltas & CRC/error deltas
      const sysUpTimeTicks = sysUpTimeRows.length ? (Number(sysUpTimeRows[0].value) || 0) : 0;
      const uptimeSeconds = sysUpTimeTicks > 0 ? Math.floor(sysUpTimeTicks / 100) : 0;
      for (const r of ifLastChangeRows) {
        const entry = ensureIf(r.suffix);
        const lcTicks = Number(r.value) || 0;
        if (entry && sysUpTimeTicks > 0 && lcTicks > 0 && sysUpTimeTicks >= lcTicks) {
          entry.lastChangeAt = new Date(nowMs - ((sysUpTimeTicks - lcTicks) * 10)).toISOString();
        }
      }
      for (const r of ifHCInRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.inOctets = Number(r.value);
      }
      for (const r of ifHCOutRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.outOctets = Number(r.value);
      }
      for (const r of ifInErrRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.inErr = Number(r.value) || 0;
      }
      for (const r of ifOutErrRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.outErr = Number(r.value) || 0;
      }
      for (const r of ifInDiscRows) {
        const entry = ensureIf(r.suffix);
        if (entry) entry.inDisc = Number(r.value) || 0;
      }

      const prevSnap = this._prevCounters.get(sw.SWITCH_ID) || null;
      const dtSec = prevSnap ? ((nowMs - prevSnap.ts) / 1000) : 0;
      const nextCounterPorts = new Map();
      for (const [idx, entry] of ifMap.entries()) {
        const prevP = (prevSnap && prevSnap.ports) ? prevSnap.ports.get(idx) : null;
        if (prevP && dtSec >= 0.5 && dtSec <= 900) {
          if (entry.inOctets !== null && prevP.inOctets !== null && entry.inOctets >= prevP.inOctets) {
            entry.inBps = Math.round(((entry.inOctets - prevP.inOctets) * 8) / dtSec);
          }
          if (entry.outOctets !== null && prevP.outOctets !== null && entry.outOctets >= prevP.outOctets) {
            entry.outBps = Math.round(((entry.outOctets - prevP.outOctets) * 8) / dtSec);
          }
          const dInE = (entry.inErr !== null && prevP.inErr !== null && entry.inErr >= prevP.inErr) ? (entry.inErr - prevP.inErr) : 0;
          const dOutE = (entry.outErr !== null && prevP.outErr !== null && entry.outErr >= prevP.outErr) ? (entry.outErr - prevP.outErr) : 0;
          entry.errDelta = dInE + dOutE;
        }
        if (entry.inOctets !== null || entry.outOctets !== null || entry.inErr !== null || entry.outErr !== null) {
          nextCounterPorts.set(idx, {
            inOctets: entry.inOctets,
            outOctets: entry.outOctets,
            inErr: entry.inErr,
            outErr: entry.outErr
          });
        }
      }
      this._prevCounters.set(sw.SWITCH_ID, { ts: nowMs, ports: nextCounterPorts });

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

      // Lookup map by normalized port name for LLDP & Optical Entity matching
      const ifByNormName = new Map();
      for (const entry of ifMap.values()) {
        if (!entry.portName) continue;
        const nk = normalizePortMatchKey(entry.portName);
        if (nk && !ifByNormName.has(nk)) ifByNormName.set(nk, entry);
      }

      // LLDP & CDP Neighbor mapping
      const lldpLocMap = new Map();
      for (const r of lldpLocRows) {
        lldpLocMap.set(String(r.suffix), String(r.value || '').trim());
      }
      const lldpRemPortMap = new Map();
      for (const r of lldpRemPortRows) {
        lldpRemPortMap.set(String(r.suffix), String(r.value || '').trim());
      }
      for (const r of lldpRemSysRows) {
        const remSys = String(r.value || '').trim().split('.')[0];
        if (!remSys) continue;
        const parts = String(r.suffix || '').split('.');
        const localPortNum = parts.length >= 2 ? parts[1] : parts[0];
        const remPort = lldpRemPortMap.get(String(r.suffix)) || '';
        const locName = lldpLocMap.get(localPortNum) || '';
        const entry = (locName && ifByNormName.get(normalizePortMatchKey(locName))) ||
          ifMap.get(bridgeToIf.get(localPortNum) || '') ||
          ifMap.get(localPortNum);
        if (entry && !entry.lldpNeighbor) {
          entry.lldpNeighbor = remPort ? `${remSys} (${remPort})` : remSys;
        }
      }
      const cdpPortMap = new Map();
      for (const r of cdpPortRows) {
        cdpPortMap.set(String(r.suffix), String(r.value || '').trim());
      }
      for (const r of cdpDevRows) {
        const remDev = String(r.value || '').trim().split('.')[0];
        if (!remDev) continue;
        const localIf = String(r.suffix || '').split('.')[0];
        const remPort = cdpPortMap.get(String(r.suffix)) || '';
        const entry = ifMap.get(localIf);
        if (entry && !entry.lldpNeighbor) {
          entry.lldpNeighbor = remPort ? `${remDev} (${remPort})` : remDev;
        }
      }

      // Active MAC count per physical port from Q-BRIDGE dot1qTpFdbPort
      for (const r of fdbPortRows) {
        const bp = String(r.value || '').trim();
        if (!bp || bp === '0') continue;
        const mappedIf = bridgeToIf.get(bp) || bp;
        const entry = ifMap.get(mappedIf);
        if (entry && !isLagEntry(entry)) {
          entry.macCount = (entry.macCount || 0) + 1;
        }
      }

      // Optical DDM/DOM extraction across Juniper, MikroTik, Huawei & standard ENTITY-SENSOR-MIB (Arista/Cisco/Dell/Aruba/Ruijie/H3C)
      for (const r of junDomRxRows) {
        const entry = ifMap.get(String(r.suffix));
        const raw = Number(r.value);
        if (entry && !isNaN(raw) && raw > -4000 && raw < 1500 && raw !== 0) {
          entry.rxDbm = Math.round(raw) / 100;
        }
      }
      for (const r of junDomTxRows) {
        const entry = ifMap.get(String(r.suffix));
        const raw = Number(r.value);
        if (entry && !isNaN(raw) && raw > -4000 && raw < 1500 && raw !== 0) {
          entry.txDbm = Math.round(raw) / 100;
        }
      }
      for (const r of mtOptRxRows) {
        const entry = ifMap.get(String(r.suffix));
        const raw = Number(r.value);
        if (entry && !isNaN(raw) && raw > -60000 && raw < 15000 && raw !== 0) {
          entry.rxDbm = Math.round(raw / 10) / 100;
        }
      }
      for (const r of mtOptTxRows) {
        const entry = ifMap.get(String(r.suffix));
        const raw = Number(r.value);
        if (entry && !isNaN(raw) && raw > -60000 && raw < 15000 && raw !== 0) {
          entry.txDbm = Math.round(raw / 10) / 100;
        }
      }

      const entNameByIdx = new Map();
      for (const r of [...entDescrRows, ...entNameRows]) {
        const v = String(r.value || '').trim();
        if (v) entNameByIdx.set(String(r.suffix), v);
      }
      const matchEntityToPort = entText => {
        const s = String(entText || '').trim();
        if (!s) return null;
        const direct = ifByNormName.get(normalizePortMatchKey(s));
        if (direct) return direct;
        const tokM = s.match(/\b((?:400GE|200GE|100GE|40GE|25GE|10GE|GE|Hu|Fo|TF|Te|Gi|XGE|Ethernet|Eth|Et|xe-|ge-|et-|sfp-sfpplus|qsfp28|qsfpplus)[\sA-Za-z0-9/_-]*\d)\b/i);
        if (tokM) return ifByNormName.get(normalizePortMatchKey(tokM[1])) || null;
        return null;
      };
      for (const r of hwOptRxRows) {
        const raw = Number(r.value);
        if (isNaN(raw) || raw === -1 || raw <= -4000 || raw >= 1500) continue;
        const entry = matchEntityToPort(entNameByIdx.get(String(r.suffix))) || ifMap.get(String(r.suffix));
        if (entry) entry.rxDbm = Math.round(raw) / 100;
      }
      for (const r of hwOptTxRows) {
        const raw = Number(r.value);
        if (isNaN(raw) || raw === -1 || raw <= -4000 || raw >= 1500) continue;
        const entry = matchEntityToPort(entNameByIdx.get(String(r.suffix))) || ifMap.get(String(r.suffix));
        if (entry) entry.txDbm = Math.round(raw) / 100;
      }

      let tempMaxC = null;
      if (sensorTypeRows.length) {
        const scaleMap = new Map(sensorScaleRows.map(r => [String(r.suffix), Number(r.value) || 9]));
        const precMap = new Map(sensorPrecRows.map(r => [String(r.suffix), Number(r.value) || 0]));
        const valMap = new Map(sensorValRows.map(r => [String(r.suffix), Number(r.value)]));
        const scaleExp = { 1: -24, 2: -21, 3: -18, 4: -15, 5: -12, 6: -9, 7: -6, 8: -3, 9: 0, 10: 3, 11: 6, 12: 9 };
        for (const r of sensorTypeRows) {
          const idx = String(r.suffix);
          const sType = Number(r.value) || 0;
          const rawVal = valMap.get(idx);
          if (rawVal === undefined || isNaN(rawVal)) continue;
          const exp = (scaleExp[scaleMap.get(idx)] || 0) - (precMap.get(idx) || 0);
          const scaled = rawVal * Math.pow(10, exp);
          const lbl = entNameByIdx.get(idx) || '';
          if (sType === 8 && scaled > 0 && scaled < 120) {
            if (!/transceiver|dom|xcvr|optical/i.test(lbl)) {
              tempMaxC = tempMaxC === null ? Math.round(scaled) : Math.max(tempMaxC, Math.round(scaled));
            }
          } else if (sType === 6 && scaled > 0 && /rx|receive|tx|transmit/i.test(lbl)) {
            const dbm = Math.round((10 * Math.log10(scaled * 1000)) * 100) / 100;
            if (dbm > -55 && dbm < 15) {
              const pEntry = matchEntityToPort(lbl);
              if (pEntry) {
                if (/rx|receive/i.test(lbl)) pEntry.rxDbm = dbm;
                else if (/tx|transmit/i.test(lbl)) pEntry.txDbm = dbm;
              }
            }
          }
        }
      }

      // Device Health Summary (CPU%, Mem%, Temp°C)
      let cpuPct = null;
      let memPct = null;
      if (hwCpuRows.length) {
        const vals = hwCpuRows.map(r => Number(r.value)).filter(v => !isNaN(v) && v >= 0 && v <= 100);
        if (vals.length) cpuPct = Math.max(...vals);
      } else if (ciscoCpuRows.length) {
        const vals = ciscoCpuRows.map(r => Number(r.value)).filter(v => !isNaN(v) && v >= 0 && v <= 100);
        if (vals.length) cpuPct = Math.max(...vals);
      } else if (hrCpuRows.length) {
        const vals = hrCpuRows.map(r => Number(r.value)).filter(v => !isNaN(v) && v >= 0 && v <= 100);
        if (vals.length) cpuPct = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
      }
      if (hwMemRows.length) {
        const vals = hwMemRows.map(r => Number(r.value)).filter(v => !isNaN(v) && v >= 0 && v <= 100);
        if (vals.length) memPct = Math.max(...vals);
      }
      if (hwTempRows.length) {
        const vals = hwTempRows.map(r => Number(r.value)).filter(v => !isNaN(v) && v > 0 && v < 120);
        if (vals.length) tempMaxC = Math.max(...vals);
      }

      if (isFullTier) {
        this._lastSlowWalkAt.set(sw.SWITCH_ID, nowMs);
      }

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
            vlanSummary,
            inBps: p.inBps,
            outBps: p.outBps,
            inErr: p.inErr,
            outErr: p.outErr,
            inDisc: p.inDisc,
            errDelta: p.errDelta,
            rxDbm: p.rxDbm,
            txDbm: p.txDbm,
            lldpNeighbor: p.lldpNeighbor,
            macCount: isFullTier ? p.macCount : null,
            lastChangeAt: p.lastChangeAt
          };
        });

      return {
        switchId: sw.SWITCH_ID,
        sourceIp: target.host,
        community,
        polledTier,
        sysName: firstNonEmpty(sysNameRows) || sw.HOSTNAME,
        sysDescr: firstNonEmpty(sysDescrRows),
        sysObjectID: firstNonEmpty(sysObjRows),
        sysLocation: firstNonEmpty(sysLocRows),
        entPhysicalMfgName: firstNonEmpty(entMfgRows),
        entPhysicalModelName: firstNonEmpty(entModelRows),
        pruneUnusedDefaultVlans: shouldFilterUnusedBatchVlans,
        hasLagTelemetry,
        telemetry: {
          uptimeSeconds,
          cpuPct,
          memPct,
          tempC: tempMaxC
        },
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
      const snapshot = await this.walkSwitch(sw, { forceFull: true });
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
