/**
 * Direct-SQL Time-Series Telemetry History Store (MySQL).
 * Stores switch-level (PORT_ID = '') and sparse active-port samples in
 * `SNMP_TELEMETRY_HISTORY` without loading rows into MysqlStore RAM or
 * blocking the global write mutex.
 */

class TelemetryHistoryStore {
  constructor(pool, opts = {}) {
    this.pool = pool;
    this.defaultIntervalSec = Math.max(30, Number(opts.intervalSeconds || process.env.SNMP_HISTORY_INTERVAL_SECONDS || 300));
    this.defaultRetentionDays = Math.max(1, Math.min(30, Number(opts.retentionDays || process.env.SNMP_HISTORY_RETENTION_DAYS || 7)));
    this._lastRecordedBySw = new Map(); // switchId -> sampledAtMs
    this._lastPruneAtMs = 0;
  }

  async recordSnapshot(snapshot) {
    if (!this.pool || !snapshot || !snapshot.switchId) return { written: 0, skipped: true };
    const swId = String(snapshot.switchId || '').trim();
    if (!swId) return { written: 0, skipped: true };

    const tsMs = Number(snapshot.sampledAtMs || Date.now());
    const intervalMs = Math.max(30, Number(snapshot.intervalSec || this.defaultIntervalSec)) * 1000;
    const prevTs = this._lastRecordedBySw.get(swId) || 0;
    if (!snapshot.force && prevTs && (tsMs - prevTs) < intervalMs) {
      return { written: 0, skipped: true, reason: 'throttled' };
    }

    const rows = [];
    const swS = snapshot.switchSample || null;
    if (swS) {
      rows.push([
        swId,
        '',
        tsMs,
        swS.operUp !== undefined && swS.operUp !== null ? Number(swS.operUp) : 1,
        swS.inBps !== undefined && swS.inBps !== null ? Math.round(Number(swS.inBps)) : null,
        swS.outBps !== undefined && swS.outBps !== null ? Math.round(Number(swS.outBps)) : null,
        null,
        null,
        null,
        swS.cpuPct !== undefined && swS.cpuPct !== null ? Number(swS.cpuPct) : null,
        swS.memPct !== undefined && swS.memPct !== null ? Number(swS.memPct) : null,
        swS.tempC !== undefined && swS.tempC !== null ? Number(swS.tempC) : null,
        swS.upPorts !== undefined && swS.upPorts !== null ? Math.round(Number(swS.upPorts)) : null,
        swS.downPorts !== undefined && swS.downPorts !== null ? Math.round(Number(swS.downPorts)) : null
      ]);
    }

    const portSamples = Array.isArray(snapshot.portSamples) ? snapshot.portSamples : [];
    for (const ps of portSamples) {
      if (!ps || !ps.portId) continue;
      rows.push([
        swId,
        String(ps.portId).trim(),
        tsMs,
        ps.operUp !== undefined && ps.operUp !== null ? Number(ps.operUp) : null,
        ps.inBps !== undefined && ps.inBps !== null ? Math.round(Number(ps.inBps)) : null,
        ps.outBps !== undefined && ps.outBps !== null ? Math.round(Number(ps.outBps)) : null,
        ps.rxDbm !== undefined && ps.rxDbm !== null ? Number(ps.rxDbm) : null,
        ps.txDbm !== undefined && ps.txDbm !== null ? Number(ps.txDbm) : null,
        ps.errDelta !== undefined && ps.errDelta !== null ? Math.round(Number(ps.errDelta)) : 0,
        null,
        null,
        null,
        null,
        null
      ]);
    }

    if (!rows.length) return { written: 0, skipped: true };

    const cols = '`SWITCH_ID`, `PORT_ID`, `SAMPLED_AT_MS`, `OPER_UP`, `IN_BPS`, `OUT_BPS`, `RX_DBM`, `TX_DBM`, `ERR_DELTA`, `CPU_PCT`, `MEM_PCT`, `TEMP_C`, `UP_PORTS`, `DOWN_PORTS`';
    const chunkSize = 200;
    let written = 0;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const slice = rows.slice(i, i + chunkSize);
      const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
      const params = [];
      for (const r of slice) params.push(...r);
      await this.pool.query(
        `INSERT INTO \`SNMP_TELEMETRY_HISTORY\` (${cols}) VALUES ${placeholders}`,
        params
      );
      written += slice.length;
    }

    this._lastRecordedBySw.set(swId, tsMs);

    // Opportunistic periodic pruning every 6 hours
    if (!this._lastPruneAtMs || (Date.now() - this._lastPruneAtMs) > 6 * 3600 * 1000) {
      this._lastPruneAtMs = Date.now();
      this.pruneOlderThan(this.defaultRetentionDays).catch(() => {});
    }

    return { written, skipped: false };
  }

  async recordSwitchDown(switchId, sampledAtMs = Date.now()) {
    const swId = String(switchId || '').trim();
    if (!this.pool || !swId) return { written: 0 };
    return this.recordSnapshot({
      switchId: swId,
      sampledAtMs,
      force: true,
      switchSample: {
        operUp: 0,
        inBps: 0,
        outBps: 0,
        cpuPct: null,
        memPct: null,
        tempC: null,
        upPorts: 0,
        downPorts: 0
      },
      portSamples: []
    });
  }

  async queryHistory({ switchId, portId = '', sinceMs = 0 }) {
    if (!this.pool || !switchId) return [];
    const swId = String(switchId || '').trim();
    const pId = String(portId || '').trim();
    const minTs = Number(sinceMs || 0);
    const [rows] = await this.pool.query(
      'SELECT `SAMPLED_AT_MS`, `OPER_UP`, `IN_BPS`, `OUT_BPS`, `RX_DBM`, `TX_DBM`, `ERR_DELTA`, `CPU_PCT`, `MEM_PCT`, `TEMP_C`, `UP_PORTS`, `DOWN_PORTS` FROM `SNMP_TELEMETRY_HISTORY` WHERE `SWITCH_ID` = ? AND `PORT_ID` = ? AND `SAMPLED_AT_MS` >= ? ORDER BY `SAMPLED_AT_MS` ASC',
      [swId, pId, minTs]
    );
    return Array.isArray(rows) ? rows : [];
  }

  async pruneOlderThan(retentionDays = this.defaultRetentionDays) {
    if (!this.pool) return { deleted: 0 };
    const days = Math.max(1, Math.min(30, Number(retentionDays) || this.defaultRetentionDays));
    const cutoffMs = Date.now() - (days * 86400 * 1000);
    const [res] = await this.pool.query(
      'DELETE FROM `SNMP_TELEMETRY_HISTORY` WHERE `SAMPLED_AT_MS` < ?',
      [cutoffMs]
    );
    return {
      deleted: (res && typeof res.affectedRows === 'number') ? res.affectedRows : 0,
      cutoffMs,
      retentionDays: days
    };
  }
}

module.exports = { TelemetryHistoryStore };
