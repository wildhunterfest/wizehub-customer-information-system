const dgram = require('dgram');
const {
  encodeSnmpRequestPacket,
  decodeSnmpPduPacket
} = require('./snmpTrapCodec');

const OIDS = {
  sysName: '1.3.6.1.2.1.1.5',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifName: '1.3.6.1.2.1.31.1.1.1.1',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
  dot1dBasePortIfIndex: '1.3.6.1.2.1.17.1.4.1.2',
  dot1qVlanStaticName: '1.3.6.1.2.1.17.7.1.4.3.1.1',
  dot1qPvid: '1.3.6.1.2.1.17.7.1.4.5.1.1',
  vtpVlanName: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.1'
};

function compareOidStrings(a, b) {
  const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  const max = Math.max(pa.length, pb.length);
  for (let i = 0; i < max; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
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

async function walkSubtree(socket, { host, port, community, baseOid, timeoutMs, nextRequestId }) {
  const results = [];
  let cursorOid = baseOid;
  let useGetBulk = true;

  for (let iter = 0; iter < 256; iter++) {
    const reqId = nextRequestId();
    const pkt = encodeSnmpRequestPacket({
      version: 1,
      community,
      requestId: reqId,
      pduType: useGetBulk ? 'getbulk' : 'getnext',
      oids: [cursorOid],
      maxRepetitions: 16
    });

    let resp;
    try {
      resp = await sendUdpSnmpRequest(socket, host, port, pkt, reqId, timeoutMs);
    } catch (err) {
      if (iter === 0) throw err;
      break;
    }

    if (resp.errorStatus !== 0) {
      if (useGetBulk && iter === 0) {
        useGetBulk = false;
        continue;
      }
      break;
    }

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
        value: vb.value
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
    this.timeoutMs = Math.max(500, Number(opts.timeoutMs || process.env.SNMP_POLL_TIMEOUT_MS || 2500));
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

    const walk = baseOid => walkSubtree(socket, {
      host: target.host,
      port: target.port,
      community,
      baseOid,
      timeoutMs: this.timeoutMs,
      nextRequestId: () => this._nextReqId()
    });

    try {
      const sysNameRows = await walk(OIDS.sysName);
      const ifDescrRows = await walk(OIDS.ifDescr);
      const ifNameRows = await walk(OIDS.ifName).catch(() => []);
      const ifOperRows = await walk(OIDS.ifOperStatus);
      const ifHighRows = await walk(OIDS.ifHighSpeed).catch(() => []);
      const ifSpeedRows = ifHighRows.length ? [] : await walk(OIDS.ifSpeed).catch(() => []);
      const ifAliasRows = await walk(OIDS.ifAlias).catch(() => []);
      const vlanStaticRows = await walk(OIDS.dot1qVlanStaticName).catch(() => []);
      const vtpVlanRows = vlanStaticRows.length ? [] : await walk(OIDS.vtpVlanName).catch(() => []);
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
            operStatus: '',
            speedMbps: 0,
            ifAlias: '',
            pvid: ''
          });
        }
        return ifMap.get(key);
      };

      for (const r of ifDescrRows) {
        const entry = ensureIf(r.suffix);
        if (entry && !entry.portName) entry.portName = String(r.value || '').trim();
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
          if (bps > 0) entry.speedMbps = Math.round(bps / 1000000);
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
      for (const r of pvidRows) {
        const mappedIf = bridgeToIf.get(String(r.suffix)) || String(r.suffix);
        const entry = ifMap.get(mappedIf);
        const vid = String(r.value || '').trim();
        if (entry && vid && vid !== '1' && vid !== '0') {
          entry.pvid = vid;
        }
      }

      const vlans = [];
      const seenVids = new Set();
      for (const r of [...vlanStaticRows, ...vtpVlanRows]) {
        const vid = String(r.suffix).split('.')[0];
        if (!vid || vid === '1' || seenVids.has(vid)) continue;
        seenVids.add(vid);
        vlans.push({
          vlanId: vid,
          vlanName: String(r.value || '').trim() || `VLAN ${vid}`,
          modeAllowed: 'Trunk',
          status: 'Active'
        });
      }

      return {
        switchId: sw.SWITCH_ID,
        sourceIp: target.host,
        community,
        sysName: sysNameRows[0] ? String(sysNameRows[0].value || '').trim() : sw.HOSTNAME,
        ports: Array.from(ifMap.values()).filter(p => p.portName),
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
