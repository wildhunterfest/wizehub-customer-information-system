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
          decoded = decodeSnmpTrapPacket(msg, rinfo);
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
