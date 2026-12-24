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
    this.defaultRetentionDays = Math.max(1, Math.min(90, Number(opts.retentionDays || process.env.SNMP_HISTORY_RETENTION_DAYS || 30)));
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

  async computeMonthlySla(days = 30) {
    if (!this.pool) return null;
    const periodDays = Math.max(1, Math.min(90, Number(days) || 30));
    const sinceMs = Date.now() - (periodDays * 86400 * 1000);

    const [swRows] = await this.pool.query(
      "SELECT `SWITCH_ID`, `SAMPLED_AT_MS`, `OPER_UP`, `IN_BPS`, `OUT_BPS`, `CPU_PCT`, `TEMP_C` FROM `SNMP_TELEMETRY_HISTORY` WHERE `PORT_ID` = '' AND `SAMPLED_AT_MS` >= ? ORDER BY `SWITCH_ID` ASC, `SAMPLED_AT_MS` ASC",
      [sinceMs]
    );
    const [optRows] = await this.pool.query(
      "SELECT `SWITCH_ID`, `PORT_ID`, `SAMPLED_AT_MS`, `RX_DBM` FROM `SNMP_TELEMETRY_HISTORY` WHERE `PORT_ID` <> '' AND `RX_DBM` IS NOT NULL AND `SAMPLED_AT_MS` >= ? ORDER BY `SWITCH_ID` ASC, `PORT_ID` ASC, `SAMPLED_AT_MS` ASC",
      [sinceMs]
    );

    const safeSwRows = Array.isArray(swRows) ? swRows : [];
    const safeOptRows = Array.isArray(optRows) ? optRows : [];
    if (!safeSwRows.length && !safeOptRows.length) return null;

    const bySw = new Map();
    for (const r of safeSwRows) {
      const sid = String(r.SWITCH_ID || '').trim();
      if (!sid) continue;
      let list = bySw.get(sid);
      if (!list) { list = []; bySw.set(sid, list); }
      list.push(r);
    }

    const switchStats = {};
    for (const [sid, rows] of bySw.entries()) {
      rows.sort((a, b) => Number(a.SAMPLED_AT_MS || 0) - Number(b.SAMPLED_AT_MS || 0));
      let upCount = 0;
      let outageCount = 0;
      let downtimeSeconds = 0;
      let peakInBps = 0;
      let peakOutBps = 0;
      let peakCpuPct = null;
      let peakTempC = null;
      let prevUp = 1;
      let prevTs = null;

      for (const pt of rows) {
        const ts = Number(pt.SAMPLED_AT_MS || 0);
        const isUp = Number(pt.OPER_UP) !== 0 ? 1 : 0;
        if (isUp) {
          upCount++;
        } else {
          if (prevUp === 1) outageCount++;
          const deltaSec = prevTs !== null && ts > prevTs
            ? Math.min(3600, Math.max(30, Math.round((ts - prevTs) / 1000)))
            : this.defaultIntervalSec;
          downtimeSeconds += deltaSec;
        }
        prevUp = isUp;
        prevTs = ts;

        const inB = Number(pt.IN_BPS || 0);
        const outB = Number(pt.OUT_BPS || 0);
        if (inB > peakInBps) peakInBps = inB;
        if (outB > peakOutBps) peakOutBps = outB;
        if (pt.CPU_PCT !== null && pt.CPU_PCT !== undefined && !isNaN(Number(pt.CPU_PCT))) {
          const c = Number(pt.CPU_PCT);
          if (peakCpuPct === null || c > peakCpuPct) peakCpuPct = c;
        }
        if (pt.TEMP_C !== null && pt.TEMP_C !== undefined && !isNaN(Number(pt.TEMP_C))) {
          const t = Number(pt.TEMP_C);
          if (peakTempC === null || t > peakTempC) peakTempC = t;
        }
      }

      const sampleCount = rows.length;
      const uptimePct = sampleCount ? Math.round((upCount / sampleCount) * 10000) / 100 : 100;
      switchStats[sid] = {
        sampleCount,
        uptimePct,
        outageCount,
        downtimeSeconds,
        peakInBps,
        peakOutBps,
        peakCpuPct,
        peakTempC
      };
    }

    const byOptPort = new Map();
    for (const r of safeOptRows) {
      const sid = String(r.SWITCH_ID || '').trim();
      const pid = String(r.PORT_ID || '').trim();
      const rx = Number(r.RX_DBM);
      if (!sid || !pid || isNaN(rx) || rx <= -60 || rx >= 15) continue;
      const key = sid + '::' + pid;
      let list = byOptPort.get(key);
      if (!list) { list = []; byOptPort.set(key, list); }
      list.push({ ts: Number(r.SAMPLED_AT_MS || 0), rx });
    }

    const portOpticTrends = {};
    for (const [key, arr] of byOptPort.entries()) {
      arr.sort((a, b) => a.ts - b.ts);
      const n = arr.length;
      if (!n) continue;
      if (n === 1) {
        portOpticTrends[key] = {
          sampleCount: 1,
          baselineRxDbm: Math.round(arr[0].rx * 100) / 100,
          latestRxDbm: Math.round(arr[0].rx * 100) / 100
        };
      } else {
        const k = Math.max(1, Math.min(5, Math.floor(n / 2), Math.ceil(n * 0.25)));
        const firstSlice = arr.slice(0, k);
        const lastSlice = arr.slice(n - k);
        const baseAvg = firstSlice.reduce((acc, x) => acc + x.rx, 0) / firstSlice.length;
        const lastAvg = lastSlice.reduce((acc, x) => acc + x.rx, 0) / lastSlice.length;
        portOpticTrends[key] = {
          sampleCount: n,
          baselineRxDbm: Math.round(baseAvg * 100) / 100,
          latestRxDbm: Math.round(lastAvg * 100) / 100
        };
      }
    }

    return {
      periodDays,
      sinceMs,
      switchStats,
      portOpticTrends
    };
  }

  async pruneOlderThan(retentionDays = this.defaultRetentionDays) {
    if (!this.pool) return { deleted: 0 };
    const days = Math.max(1, Math.min(90, Number(retentionDays) || this.defaultRetentionDays));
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
