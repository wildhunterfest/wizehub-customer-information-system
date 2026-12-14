const dgram = require('dgram');
const { execFile } = require('child_process');
const {
  encodeSnmpRequestPacket,
  decodeSnmpPduPacket
} = require('./snmpTrapCodec');

const OID_IP_NET_TO_MEDIA_PHYS = '1.3.6.1.2.1.4.22.1.2'; // ipNetToMediaPhysAddress.<ifIndex>.<a.b.c.d> -> 6-byte MAC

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
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    const o = parseInt(parts[i], 10);
    if (isNaN(o) || o < 0 || o > 255) return null;
    num = ((num << 8) | o) >>> 0;
  }
  return num >>> 0;
}

function pingSingleIpv4(ip, timeoutMs = 800) {
  return new Promise(resolve => {
    const isWin = process.platform === 'win32';
    const cmd = 'ping';
    const args = isWin
      ? ['-n', '1', '-w', String(Math.max(200, timeoutMs)), ip]
      : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ip];
    execFile(cmd, args, { timeout: timeoutMs + 1200, windowsHide: true }, err => {
      resolve(!err);
    });
  });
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

/**
 * On-Premise IPAM Live Network Scanner:
 * 1. Walks SNMP ARP tables (RFC 1213 ipNetToMediaPhysAddress) across SNMP-enabled switches/routers
 * 2. Runs bounded concurrent ICMP ping checks on subnet hosts (/24../30)
 * 3. Feeds discovered live IPs + MACs into IpamService via apiIngestIpamDiscoverySnapshot_
 */
class IpamScanner {
  constructor(runtime, opts = {}) {
    this.runtime = runtime;
    this.snmpPort = Number(opts.snmpPort || 161);
    this.snmpTimeoutMs = Number(opts.snmpTimeoutMs || 1500);
    this.pingTimeoutMs = Number(opts.pingTimeoutMs || 700);
    this.pingConcurrency = Number(opts.pingConcurrency || 24);
    this.enablePing = opts.enablePing !== false;
    this._reqId = 40000;
    this.stats = {
      lastScanAt: null,
      lastSubnetCidr: '',
      lastSummary: ''
    };
  }

  getStatus() {
    return Object.assign({ enabled: true, pingEnabled: this.enablePing }, this.stats);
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
        reject(new Error('SNMP ARP timeout'));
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

  async walkArpTableOnSwitch(sw) {
    const entries = [];
    const host = String(sw.MANAGEMENT_IP || '').trim();
    const community = String(sw.SNMP_COMMUNITY || '').trim();
    if (!host || !community) return entries;
    const verPref = String(sw.SNMP_VERSION || 'v2c').toLowerCase();
    const version = verPref === 'v1' ? 0 : 1;
    const pduType = version === 1 ? 'getbulk' : 'getnext';

    let cursor = OID_IP_NET_TO_MEDIA_PHYS;
    for (let step = 0; step < 60; step++) {
      let resp;
      try {
        const pkt = encodeSnmpRequestPacket({
          version,
          community,
          requestId: this._nextReqId(),
          pduType,
          maxRepetitions: 15,
          oids: [cursor]
        });
        resp = await this._snmpSend(host, this.snmpPort, pkt, this.snmpTimeoutMs);
      } catch (_e) {
        break;
      }
      if (!resp || resp.errorStatus !== 0 || !Array.isArray(resp.varbinds) || !resp.varbinds.length) break;
      let progressed = false;
      for (const vb of resp.varbinds) {
        if (!vb || !vb.oid || vb.endOfMibView || vb.noSuchObject) {
          progressed = false;
          break;
        }
        if (!vb.oid.startsWith(OID_IP_NET_TO_MEDIA_PHYS + '.')) {
          progressed = false;
          break;
        }
        if (vb.oid === cursor) {
          progressed = false;
          break;
        }
        cursor = vb.oid;
        progressed = true;
        // Suffix format: <ifIndex>.<a.b.c.d>
        const suffix = vb.oid.slice(OID_IP_NET_TO_MEDIA_PHYS.length + 1).split('.');
        if (suffix.length >= 5) {
          const ip = suffix.slice(-4).join('.');
          if (ipv4ToUint32(ip) !== null) {
            entries.push({
              ip,
              mac: formatMacFromVarbind(vb),
              switchId: String(sw.SWITCH_ID || ''),
              hostname: String(sw.HOSTNAME || '')
            });
          }
        }
      }
      if (!progressed) break;
    }
    return entries;
  }

  async scanSubnet(subnetId, mode = 'both', actor = 'IPAM_SCANNER') {
    const sub = await this.runtime.store.enqueue(async () => {
      const s = this.runtime.sandbox.findById_(this.runtime.sandbox.DB.IPAM_SUBNETS, 'SUBNET_ID', subnetId);
      return s && !this.runtime.sandbox.isTrue_(s.IS_DELETED) ? Object.assign({}, s) : null;
    });
    if (!sub) throw new Error('Subnet tidak ditemukan.');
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

    // 1. Walk SNMP ARP table from active SNMP-enabled switches/routers
    if (modeLow === 'both' || modeLow === 'arp') {
      const targets = this.runtime.getPollerTargets ? this.runtime.getPollerTargets() : [];
      for (const sw of targets) {
        try {
          const arpRows = await this.walkArpTableOnSwitch(sw);
          for (const row of arpRows) {
            const num = ipv4ToUint32(row.ip);
            if (num !== null && num >= startNum && num <= endNum) {
              hostMap.set(row.ip, {
                ip: row.ip,
                alive: true,
                liveStatus: 'Online',
                mac: row.mac,
                switchId: row.switchId,
                source: 'SNMP ARP'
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
        const alive = await pingSingleIpv4(ip, this.pingTimeoutMs);
        hostMap.set(ip, {
          ip,
          alive,
          liveStatus: alive ? 'Online' : 'Offline',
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

    const onlineCount = hosts.filter(h => h.alive).length;
    this.stats.lastScanAt = new Date().toISOString();
    this.stats.lastSubnetCidr = sub.CIDR;
    this.stats.lastSummary = `${sub.CIDR}: ${onlineCount} online, ${ingestRes.rogueDetected || 0} tak tercatat`;

    return Object.assign({}, ingestRes, {
      cidr: sub.CIDR,
      scannedCount: hosts.length,
      onlineCount,
      actor,
      message: `Scan ${sub.CIDR} selesai (${onlineCount} Online dari ${hosts.length} host, ${ingestRes.rogueDetected || 0} IP aktif baru terdeteksi).`
    });
  }
}

module.exports = { IpamScanner, formatMacFromVarbind };
