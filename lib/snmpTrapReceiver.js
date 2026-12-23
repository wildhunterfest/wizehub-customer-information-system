const dgram = require('dgram');
const { decodeSnmpTrapPacket } = require('./snmpTrapCodec');

/**
 * Non-blocking UDP SNMPv1/v2c Trap Receiver daemon for standalone Node.js servers.
 */
class SnmpTrapReceiver {
  constructor(runtime, opts = {}) {
    this.runtime = runtime;
    this.host = opts.host || '0.0.0.0';
    this.port = Number(opts.port !== undefined ? opts.port : 1162);
    this.socket = null;
    this.listening = false;
    this.boundPort = null;
    this.stats = {
      packetsReceived: 0,
      packetsProcessed: 0,
      packetsFailed: 0,
      lastPacketAt: null,
      lastError: ''
    };
  }

  start() {
    if (this.socket) return Promise.resolve({ host: this.host, port: this.boundPort });
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      this.socket = sock;

      const onStartupError = err => {
        this.listening = false;
        this.stats.lastError = err.message;
        try { sock.close(); } catch (e) {}
        this.socket = null;
        reject(err);
      };
      sock.once('error', onStartupError);

      sock.on('message', (msg, rinfo) => {
        this.stats.packetsReceived++;
        this.stats.lastPacketAt = new Date().toISOString();
        let decoded;
        try {
          const resolveV3Creds = ({ sourceIp, username }) => {
            if (!this.runtime || typeof this.runtime.getPollerTargets !== 'function') return null;
            const targets = this.runtime.getPollerTargets();
            const cleanIp = String(sourceIp || '').split(':')[0].trim();
            const cleanUser = String(username || '').trim();
            let fallback = null;
            for (const sw of targets) {
              if (String(sw.SNMP_VERSION || '').trim().toLowerCase() !== 'v3') continue;
              let cfg = null;
              try { cfg = JSON.parse(sw.SNMP_V3_CONFIG_JSON || 'null'); } catch (_e) {}
              if (!cfg || !cfg.username) continue;
              const swIp = String(sw.MANAGEMENT_IP || '').split('/')[0].split(':')[0].trim();
              if (cleanIp && swIp === cleanIp && (!cleanUser || cfg.username === cleanUser)) return cfg;
              if (cleanUser && cfg.username === cleanUser && !fallback) fallback = cfg;
            }
            return fallback;
          };
          decoded = decodeSnmpTrapPacket(msg, rinfo, resolveV3Creds);
        } catch (decodeErr) {
          this.stats.packetsFailed++;
          this.stats.lastError = decodeErr.message;
          return;
        }
        Promise.resolve()
          .then(() => this.runtime.ingestSnmpTrap(decoded))
          .then(() => {
            this.stats.packetsProcessed++;
          })
          .catch(err => {
            this.stats.packetsFailed++;
            this.stats.lastError = err.message;
          });
      });

      sock.bind(this.port, this.host, () => {
        sock.removeListener('error', onStartupError);
        sock.on('error', err => {
          this.stats.lastError = err.message;
        });
        const addr = sock.address();
        this.listening = true;
        this.boundPort = addr.port;
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  stop() {
    if (!this.socket) return Promise.resolve();
    return new Promise(resolve => {
      const s = this.socket;
      this.socket = null;
      this.listening = false;
      this.boundPort = null;
      try {
        s.close(() => resolve());
      } catch (e) {
        resolve();
      }
    });
  }

  getStatus() {
    return Object.assign({
      listening: this.listening,
      host: this.host,
      port: this.boundPort !== null ? this.boundPort : this.port
    }, this.stats);
  }
}

module.exports = { SnmpTrapReceiver };
