const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { sendSmtpEmailFromEnv } = require('./smtpMailer');

const PERSISTENT_CACHE_PREFIXES = ['SESSION_', 'LOGIN_FAIL_', 'LOGIN_LOCK_'];

function isPersistentCacheKey(key) {
  const s = String(key || '');
  return PERSISTENT_CACHE_PREFIXES.some(p => s.startsWith(p));
}

function serializeCell(val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date) return isNaN(val.getTime()) ? '' : val.toISOString();
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  return String(val);
}

function parseSqlStatements(sqlText) {
  return String(sqlText || '')
    .split(/;\s*(?:\r?\n|$)/)
    .map(s => s.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
}

/**
 * Transactional MySQL-backed table, KV, and GAS API adapter.
 * Keeps exact row semantics for the domain services while persisting every
 * mutation atomically in MySQL via mysql2/promise.
 */
class MysqlStore {
  constructor(pool, tableHeadersMap, opts = {}) {
    this.pool = pool;
    this.tableHeadersMap = tableHeadersMap || {};
    this.tableNames = Object.keys(this.tableHeadersMap);
    this.sheets = new Map();
    this.snapshots = new Map(); // tableName -> Map(pk -> serialized row tuple including ROW_SEQ)
    this.dirtyTables = new Set();

    this.props = new Map();
    this.propSnapshot = new Map();
    this.dirtyProps = new Set();

    this.ephemeralCache = new Map();
    this.persistentCache = new Map(); // key -> { value, expiresAt }
    this.cacheSnapshot = new Map();
    this.dirtyCache = new Set();

    this.sentEmails = [];
    this.triggers = [];
    this.effectiveUserEmail = opts.effectiveUserEmail || 'system@localhost';
    this._lockQueue = Promise.resolve();
    this.columnTypes = new Map(); // UPPER_TABLE -> Map(UPPER_COL -> lowercase data_type)
  }

  async _refreshColumnMetadata() {
    let colRows = [];
    try {
      const [rows] = await this.pool.query(
        'SELECT TABLE_NAME AS TABLE_NAME, COLUMN_NAME AS COLUMN_NAME, DATA_TYPE AS DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
      );
      if (Array.isArray(rows)) colRows = rows;
    } catch (_e) {
      return colRows;
    }
    if (colRows.length > 0) {
      this.columnTypes.clear();
      for (const r of colRows) {
        const rawTable = String(r.TABLE_NAME || r.table_name || '').trim();
        const rawCol = String(r.COLUMN_NAME || r.column_name || '').trim();
        const rawType = String(r.DATA_TYPE || r.data_type || '').trim().toLowerCase();
        if (!rawTable || !rawCol) continue;
        const uTable = rawTable.toUpperCase();
        if (!this.columnTypes.has(uTable)) this.columnTypes.set(uTable, new Map());
        this.columnTypes.get(uTable).set(rawCol.toUpperCase(), rawType);
      }
    }
    return colRows;
  }

  coerceForMysqlColumn(tableName, colName, rawVal) {
    const tMap = this.columnTypes.get(String(tableName || '').toUpperCase());
    const dt = tMap ? tMap.get(String(colName || '').toUpperCase()) : '';
    if (!dt) return rawVal;

    const isBlank = rawVal === '' || rawVal === null || rawVal === undefined;
    if (dt === 'datetime' || dt === 'timestamp') {
      if (isBlank) return null;
      const str = String(rawVal).trim();
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) return str;
      const d = new Date(str);
      if (isNaN(d.getTime())) return null;
      return d.toISOString().slice(0, 19).replace('T', ' ');
    }
    if (dt === 'date') {
      if (isBlank) return null;
      const str = String(rawVal).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
      const d = new Date(str);
      if (isNaN(d.getTime())) return null;
      return d.toISOString().slice(0, 10);
    }
    if (dt === 'tinyint' || dt === 'bit' || dt === 'boolean') {
      if (isBlank) return null;
      const low = String(rawVal).trim().toLowerCase();
      if (low === 'true' || low === 'yes' || low === 'ya' || low === '1') return 1;
      if (low === 'false' || low === 'no' || low === 'tidak' || low === '0') return 0;
      const n = Number(rawVal);
      return isNaN(n) ? null : n;
    }
    if (dt === 'int' || dt === 'integer' || dt === 'bigint' || dt === 'smallint' || dt === 'mediumint' || dt === 'decimal' || dt === 'numeric' || dt === 'float' || dt === 'double') {
      if (isBlank) return null;
      const n = Number(rawVal);
      return isNaN(n) ? null : n;
    }
    if (dt === 'json') {
      if (isBlank) return null;
      const str = String(rawVal);
      try {
        JSON.parse(str);
        return str;
      } catch (_e) {
        return JSON.stringify(str);
      }
    }
    return rawVal;
  }

  async applySchema(schemaSqlPath) {
    const rawSql = fs.readFileSync(schemaSqlPath, 'utf8');
    const stmts = parseSqlStatements(rawSql);
    for (const stmt of stmts) {
      await this.pool.query(stmt);
    }

    // Safely migrate missing columns (including ROW_SEQ and newer fields like SNMP_* / RACK_*) on existing MySQL tables
    const colRows = await this._refreshColumnMetadata();
    if (colRows.length > 0) {
      const addColIfMissing = async (tName, colName, colDef) => {
        const uTable = tName.toUpperCase();
        const tMap = this.columnTypes.get(uTable);
        if (!tMap || tMap.has(colName.toUpperCase())) return;
        try {
          await this.pool.query(`ALTER TABLE \`${tName}\` ADD COLUMN \`${colName}\` ${colDef}`);
          const baseType = String(colDef).trim().split(/[\s(]/)[0].toLowerCase();
          tMap.set(colName.toUpperCase(), baseType);
        } catch (err) {
          if (err && (err.code === 'ER_DUP_FIELDNAME' || err.errno === 1060)) {
            tMap.set(colName.toUpperCase(), '');
            return;
          }
          throw err;
        }
      };

      for (const tName of this.tableNames) {
        if (!this.columnTypes.has(tName.toUpperCase())) continue;
        for (const col of (this.tableHeadersMap[tName] || [])) {
          const colType = /_JSON$|^SUMMARY$|^NOTES$/.test(col) ? 'LONGTEXT NULL' : 'TEXT NULL';
          await addColIfMissing(tName, col, colType);
        }
        await addColIfMissing(tName, 'ROW_SEQ', 'INT NOT NULL DEFAULT 0');
      }

      // Ensure KV_STORE also has required columns if an older KV_STORE existed
      await addColIfMissing('KV_STORE', 'KV_GROUP', "VARCHAR(32) NOT NULL DEFAULT 'PROP'");
      await addColIfMissing('KV_STORE', 'KV_VALUE', 'LONGTEXT NULL');
      await addColIfMissing('KV_STORE', 'EXPIRES_AT', 'BIGINT NULL');
      await addColIfMissing('KV_STORE', 'UPDATED_AT', 'VARCHAR(64) NULL');
    }
  }

  _createSheetObject(name) {
    const store = this;
    const sheet = {
      name,
      _rows: [],
      _formulas: [],
      _frozenRows: 0,
      getName() { return this.name; },
      getLastRow() { return this._rows.length; },
      getLastColumn() {
        let max = 0;
        this._rows.forEach(r => { if (r && r.length > max) max = r.length; });
        return max;
      },
      getRange(r, c, nr = 1, nc = 1) {
        return store._createRange(this, r, c, nr, nc);
      },
      getDataRange() {
        return store._createRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
      },
      setFrozenRows(n) { this._frozenRows = n; },
      deleteRow(rowNum) {
        const idx = rowNum - 1;
        if (idx >= 0 && idx < this._rows.length) {
          this._rows.splice(idx, 1);
          this._formulas.splice(idx, 1);
          if (rowNum >= 2) store.dirtyTables.add(this.name);
        }
      }
    };
    return sheet;
  }

  _createRange(sheet, r1, c1, numRows, numCols) {
    const store = this;
    return {
      getSheet: () => sheet,
      getRow: () => r1,
      getLastRow: () => r1 + numRows - 1,
      getColumn: () => c1,
      getLastColumn: () => c1 + numCols - 1,
      getValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const rowArr = sheet._rows[r1 - 1 + r] || [];
          const slice = [];
          for (let c = 0; c < numCols; c++) {
            slice.push(rowArr[c1 - 1 + c] !== undefined ? rowArr[c1 - 1 + c] : '');
          }
          out.push(slice);
        }
        return out;
      },
      getFormulas() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const fArr = sheet._formulas[r1 - 1 + r] || [];
          const slice = [];
          for (let c = 0; c < numCols; c++) {
            slice.push(fArr[c1 - 1 + c] || '');
          }
          out.push(slice);
        }
        return out;
      },
      setValues(vals) {
        for (let r = 0; r < vals.length; r++) {
          const idx = r1 - 1 + r;
          if (!sheet._rows[idx]) sheet._rows[idx] = [];
          if (!sheet._formulas[idx]) sheet._formulas[idx] = [];
          for (let c = 0; c < vals[r].length; c++) {
            const val = vals[r][c];
            if (typeof val === 'string' && val.startsWith('=')) {
              sheet._formulas[idx][c1 - 1 + c] = val;
            } else {
              sheet._formulas[idx][c1 - 1 + c] = '';
              sheet._rows[idx][c1 - 1 + c] = val;
            }
          }
        }
        if (r1 + vals.length - 1 >= 2) {
          store.dirtyTables.add(sheet.name);
        }
        return this;
      },
      setFontWeight() { return this; },
      setBackground() { return this; },
      setFontColor() { return this; }
    };
  }

  async loadFromMysql() {
    this.sheets.clear();
    this.snapshots.clear();
    this.dirtyTables.clear();
    if (!this.columnTypes.size) {
      await this._refreshColumnMetadata();
    }

    for (const tableName of this.tableNames) {
      const headers = this.tableHeadersMap[tableName];
      const sheet = this._createSheetObject(tableName);
      const colList = headers.map(h => `\`${h}\``).join(', ');
      const [rows] = await this.pool.query(
        `SELECT ${colList}, \`ROW_SEQ\` FROM \`${tableName}\` ORDER BY \`ROW_SEQ\` ASC`
      );
      sheet._rows = [headers.slice()];
      const snap = new Map();
      rows.forEach((dbRow, idx) => {
        const rowArr = headers.map(h => (dbRow[h] !== undefined && dbRow[h] !== null ? dbRow[h] : ''));
        sheet._rows.push(rowArr);
        const pk = String(rowArr[0] || '').trim();
        if (pk) {
          snap.set(pk, {
            rowArr: rowArr.map(serializeCell),
            seq: dbRow.ROW_SEQ != null ? Number(dbRow.ROW_SEQ) : idx + 1
          });
        }
      });
      this.sheets.set(tableName, sheet);
      this.snapshots.set(tableName, snap);
    }

    this.props.clear();
    this.propSnapshot.clear();
    this.dirtyProps.clear();

    this.persistentCache.clear();
    this.cacheSnapshot.clear();
    this.dirtyCache.clear();

    const now = Date.now();
    const [kvRows] = await this.pool.query(
      'SELECT `KV_KEY`, `KV_GROUP`, `KV_VALUE`, `EXPIRES_AT` FROM `KV_STORE`'
    );
    for (const kv of kvRows) {
      const key = String(kv.KV_KEY || '');
      const grp = String(kv.KV_GROUP || 'PROP');
      if (grp === 'PROP') {
        const val = kv.KV_VALUE !== undefined && kv.KV_VALUE !== null ? String(kv.KV_VALUE) : '';
        this.props.set(key, val);
        this.propSnapshot.set(key, val);
      } else if (grp === 'CACHE') {
        const exp = kv.EXPIRES_AT !== null && kv.EXPIRES_AT !== undefined ? Number(kv.EXPIRES_AT) : null;
        if (exp && exp <= now) continue;
        const val = kv.KV_VALUE !== undefined && kv.KV_VALUE !== null ? String(kv.KV_VALUE) : '';
        this.persistentCache.set(key, { value: val, expiresAt: exp });
        this.cacheSnapshot.set(key, { value: val, expiresAt: exp });
      }
    }
  }

  _restoreSnapshots() {
    for (const tableName of this.dirtyTables) {
      const headers = this.tableHeadersMap[tableName];
      const snap = this.snapshots.get(tableName) || new Map();
      const sheet = this.sheets.get(tableName) || this._createSheetObject(tableName);
      const restored = [headers.slice()];
      const ordered = Array.from(snap.values()).sort((a, b) => a.seq - b.seq);
      ordered.forEach(entry => restored.push(entry.rowArr.slice()));
      sheet._rows = restored;
      this.sheets.set(tableName, sheet);
    }
    for (const k of this.dirtyProps) {
      if (this.propSnapshot.has(k)) this.props.set(k, this.propSnapshot.get(k));
      else this.props.delete(k);
    }
    for (const k of this.dirtyCache) {
      if (this.cacheSnapshot.has(k)) this.persistentCache.set(k, Object.assign({}, this.cacheSnapshot.get(k)));
      else this.persistentCache.delete(k);
    }
    this.dirtyTables.clear();
    this.dirtyProps.clear();
    this.dirtyCache.clear();
  }

  async flushDirty() {
    if (!this.dirtyTables.size && !this.dirtyProps.size && !this.dirtyCache.size) {
      return;
    }

    const conn = await this.pool.getConnection();
    const pendingSnapUpdates = [];

    try {
      await conn.beginTransaction();

      for (const tableName of this.dirtyTables) {
        const headers = this.tableHeadersMap[tableName];
        if (!headers || !headers.length) continue;
        const pkCol = headers[0];
        const sheet = this.sheets.get(tableName);
        const rows = sheet ? sheet._rows.slice(1) : [];
        const prevSnap = this.snapshots.get(tableName) || new Map();
        const nextSnap = new Map();
        const toUpsert = [];

        rows.forEach((rowArr, idx) => {
          const normArr = headers.map((_, ci) => serializeCell(rowArr ? rowArr[ci] : ''));
          const pk = String(normArr[0] || '').trim();
          if (!pk) return;
          const seq = idx + 1;
          nextSnap.set(pk, { rowArr: normArr, seq });

          const prev = prevSnap.get(pk);
          const changed = !prev || prev.seq !== seq || prev.rowArr.some((v, i) => v !== normArr[i]);
          if (changed) {
            toUpsert.push(normArr.concat([seq]));
          }
        });

        const deletedPks = [];
        for (const oldPk of prevSnap.keys()) {
          if (!nextSnap.has(oldPk)) deletedPks.push(oldPk);
        }

        if (deletedPks.length) {
          for (let i = 0; i < deletedPks.length; i += 200) {
            const chunk = deletedPks.slice(i, i + 200);
            const placeholders = chunk.map(() => '?').join(', ');
            await conn.query(`DELETE FROM \`${tableName}\` WHERE \`${pkCol}\` IN (${placeholders})`, chunk);
          }
        }

        if (toUpsert.length) {
          const allCols = headers.concat(['ROW_SEQ']);
          const colSql = allCols.map(c => `\`${c}\``).join(', ');
          const updateSql = allCols.slice(1).map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
          const rowPlaceholder = '(' + allCols.map(() => '?').join(', ') + ')';

          for (let i = 0; i < toUpsert.length; i += 150) {
            const chunk = toUpsert.slice(i, i + 150);
            const valuesSql = chunk.map(() => rowPlaceholder).join(', ');
            const flatParams = [];
            chunk.forEach(r => r.forEach((v, ci) => flatParams.push(this.coerceForMysqlColumn(tableName, allCols[ci], v))));
            await conn.query(
              `INSERT INTO \`${tableName}\` (${colSql}) VALUES ${valuesSql} ON DUPLICATE KEY UPDATE ${updateSql}`,
              flatParams
            );
          }
        }

        pendingSnapUpdates.push([tableName, nextSnap]);
      }

      const nowIso = new Date().toISOString();
      const kvNow = this.coerceForMysqlColumn('KV_STORE', 'UPDATED_AT', nowIso);
      for (const propKey of this.dirtyProps) {
        const dbKey = 'PROP:' + propKey;
        if (this.props.has(propKey)) {
          const val = String(this.props.get(propKey));
          await conn.query(
            'INSERT INTO `KV_STORE` (`KV_KEY`, `KV_GROUP`, `KV_VALUE`, `EXPIRES_AT`, `UPDATED_AT`) VALUES (?, ?, ?, NULL, ?) ' +
            'ON DUPLICATE KEY UPDATE `KV_GROUP` = VALUES(`KV_GROUP`), `KV_VALUE` = VALUES(`KV_VALUE`), `EXPIRES_AT` = NULL, `UPDATED_AT` = VALUES(`UPDATED_AT`)',
            [dbKey, 'PROP', val, kvNow]
          );
        } else {
          await conn.query('DELETE FROM `KV_STORE` WHERE `KV_KEY` = ?', [dbKey]);
        }
      }

      for (const cacheKey of this.dirtyCache) {
        if (this.persistentCache.has(cacheKey)) {
          const entry = this.persistentCache.get(cacheKey);
          await conn.query(
            'INSERT INTO `KV_STORE` (`KV_KEY`, `KV_GROUP`, `KV_VALUE`, `EXPIRES_AT`, `UPDATED_AT`) VALUES (?, ?, ?, ?, ?) ' +
            'ON DUPLICATE KEY UPDATE `KV_GROUP` = VALUES(`KV_GROUP`), `KV_VALUE` = VALUES(`KV_VALUE`), `EXPIRES_AT` = VALUES(`EXPIRES_AT`), `UPDATED_AT` = VALUES(`UPDATED_AT`)',
            [cacheKey, 'CACHE', entry.value, this.coerceForMysqlColumn('KV_STORE', 'EXPIRES_AT', entry.expiresAt || null), kvNow]
          );
        } else {
          await conn.query('DELETE FROM `KV_STORE` WHERE `KV_KEY` = ?', [cacheKey]);
        }
      }

      await conn.commit();

      pendingSnapUpdates.forEach(([tableName, snap]) => this.snapshots.set(tableName, snap));
      for (const propKey of this.dirtyProps) {
        if (this.props.has(propKey)) this.propSnapshot.set(propKey, this.props.get(propKey));
        else this.propSnapshot.delete(propKey);
      }
      for (const cacheKey of this.dirtyCache) {
        if (this.persistentCache.has(cacheKey)) this.cacheSnapshot.set(cacheKey, Object.assign({}, this.persistentCache.get(cacheKey)));
        else this.cacheSnapshot.delete(cacheKey);
      }
      this.dirtyTables.clear();
      this.dirtyProps.clear();
      this.dirtyCache.clear();
    } catch (err) {
      try { await conn.rollback(); } catch (e) {}
      this._restoreSnapshots();
      throw err;
    } finally {
      conn.release();
    }
  }

  enqueue(fn) {
    const run = async () => fn();
    const next = this._lockQueue.then(run, run);
    this._lockQueue = next.catch(() => {});
    return next;
  }

  buildGasGlobals() {
    const store = this;
    const spreadsheet = {
      getUrl: () => 'mysql://standalone/wizehub_cis',
      getSheetByName: name => store.sheets.get(name) || null,
      insertSheet: name => {
        const s = store._createSheetObject(name);
        store.sheets.set(name, s);
        if (store.tableHeadersMap[name]) store.dirtyTables.add(name);
        return s;
      },
      getSheets: () => Array.from(store.sheets.values())
    };

    const getCacheVal = key => {
      const k = String(key || '');
      if (isPersistentCacheKey(k)) {
        const entry = store.persistentCache.get(k);
        if (!entry) return null;
        if (entry.expiresAt && entry.expiresAt <= Date.now()) {
          store.persistentCache.delete(k);
          store.dirtyCache.add(k);
          return null;
        }
        return entry.value;
      }
      return store.ephemeralCache.has(k) ? store.ephemeralCache.get(k) : null;
    };

    const putCacheVal = (key, val, ttlSeconds = 300) => {
      const k = String(key || '');
      const sVal = String(val);
      if (isPersistentCacheKey(k)) {
        const ttl = Number(ttlSeconds) > 0 ? Number(ttlSeconds) : 21600;
        store.persistentCache.set(k, { value: sVal, expiresAt: Date.now() + ttl * 1000 });
        store.dirtyCache.add(k);
      } else {
        store.ephemeralCache.set(k, sVal);
      }
    };

    const removeCacheVal = key => {
      const k = String(key || '');
      if (isPersistentCacheKey(k)) {
        store.persistentCache.delete(k);
        store.dirtyCache.add(k);
      } else {
        store.ephemeralCache.delete(k);
      }
    };

    return {
      SpreadsheetApp: {
        getActiveSpreadsheet: () => spreadsheet,
        openById: () => {
          throw new Error('Sinkronisasi langsung Google Spreadsheet eksternal tidak aktif pada mode standalone MySQL. Gunakan Upload CSV / Form Import Excel (.xlsx).');
        },
        flush: () => {}
      },
      CacheService: {
        getScriptCache: () => ({
          get: getCacheVal,
          put: putCacheVal,
          remove: removeCacheVal,
          removeAll: keys => (keys || []).forEach(removeCacheVal)
        })
      },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: k => {
            const key = String(k || '');
            return store.props.has(key) ? store.props.get(key) : null;
          },
          setProperty: (k, v) => {
            const key = String(k || '');
            store.props.set(key, String(v));
            store.dirtyProps.add(key);
          }
        })
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => true,
          releaseLock: () => {}
        })
      },
      Utilities: {
        DigestAlgorithm: { SHA_256: 'SHA_256' },
        Charset: { UTF_8: 'UTF_8' },
        getUuid: () => crypto.randomUUID(),
        computeDigest: (_alg, text) => {
          const buf = crypto.createHash('sha256').update(String(text), 'utf8').digest();
          return Array.from(buf, b => (b > 127 ? b - 256 : b));
        },
        newBlob: (data, contentType = 'application/octet-stream', name = '') => {
          const buf = Array.isArray(data)
            ? Buffer.from(data.map(b => (b < 0 ? b + 256 : b)))
            : Buffer.from(String(data || ''), 'utf8');
          return {
            getBytes: () => Array.from(buf, b => (b > 127 ? b - 256 : b)),
            getDataAsString: () => buf.toString('utf8'),
            getContentType: () => contentType,
            getName: () => name,
            _buf: buf
          };
        },
        gzip: blob => {
          const srcBuf = blob._buf || Buffer.from(blob.getBytes().map(b => (b < 0 ? b + 256 : b)));
          const gzBuf = zlib.gzipSync(srcBuf);
          return {
            getBytes: () => Array.from(gzBuf, b => (b > 127 ? b - 256 : b)),
            _buf: gzBuf
          };
        },
        base64Decode: b64 => {
          const buf = Buffer.from(String(b64 || ''), 'base64');
          return Array.from(buf, b => (b > 127 ? b - 256 : b));
        },
        unzip: blob => {
          const zipBuf = blob._buf || Buffer.from(blob.getBytes().map(b => (b < 0 ? b + 256 : b)));
          let eocdPos = -1;
          for (let p = zipBuf.length - 22; p >= Math.max(0, zipBuf.length - 1024); p--) {
            if (zipBuf.readUInt32LE(p) === 0x06054b50) { eocdPos = p; break; }
          }
          if (eocdPos === -1) throw new Error('Invalid ZIP archive');
          const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
          let pos = zipBuf.readUInt32LE(eocdPos + 16);
          const out = [];
          for (let i = 0; i < totalEntries; i++) {
            const method = zipBuf.readUInt16LE(pos + 10);
            const compSize = zipBuf.readUInt32LE(pos + 20);
            const nameLen = zipBuf.readUInt16LE(pos + 28);
            const extraLen = zipBuf.readUInt16LE(pos + 30);
            const commentLen = zipBuf.readUInt16LE(pos + 32);
            const lfhOffset = zipBuf.readUInt32LE(pos + 42);
            const fileName = zipBuf.toString('utf8', pos + 46, pos + 46 + nameLen);
            const lfhNameLen = zipBuf.readUInt16LE(lfhOffset + 26);
            const lfhExtraLen = zipBuf.readUInt16LE(lfhOffset + 28);
            const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
            const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
            const rawBuf = method === 8 ? zlib.inflateRawSync(compSlice) : compSlice;
            out.push({
              getName: () => fileName,
              getDataAsString: () => rawBuf.toString('utf8'),
              getBytes: () => Array.from(rawBuf, b => (b > 127 ? b - 256 : b)),
              _buf: rawBuf
            });
            pos += 46 + nameLen + extraLen + commentLen;
          }
          return out;
        }
      },
      Session: {
        getActiveUser: () => ({ getEmail: () => '' }),
        getEffectiveUser: () => ({ getEmail: () => store.effectiveUserEmail })
      },
      MailApp: {
        sendEmail: opts => {
          store.sentEmails.push(opts);
          if (process.env.SMTP_HOST) {
            sendSmtpEmailFromEnv(opts).catch(err => {
              console.warn('[WizeHub SMTP] Gagal mengirim email:', err && err.message ? err.message : err);
            });
          }
        }
      },
      ScriptApp: {
        getProjectTriggers: () => store.triggers.map(fn => ({ getHandlerFunction: () => fn })),
        newTrigger: fn => ({
          timeBased: () => ({
            everyDays: () => ({ atHour: () => ({ create: () => store.triggers.push(fn) }) }),
            everyMinutes: () => ({ create: () => store.triggers.push(fn) })
          }),
          forSpreadsheet: () => ({
            onEdit: () => ({ create: () => store.triggers.push(fn) })
          })
        })
      },
      HtmlService: {
        XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
        createTemplateFromFile: () => ({
          evaluate: () => ({
            setTitle() { return this; },
            setFaviconUrl() { return this; },
            setXFrameOptionsMode() { return this; },
            addMetaTag() { return this; }
          })
        }),
        createHtmlOutputFromFile: () => ({ getContent: () => '' })
      }
    };
  }
}

module.exports = { MysqlStore, serializeCell, parseSqlStatements };
