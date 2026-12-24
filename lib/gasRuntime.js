const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MysqlStore } = require('./mysqlStore');
const { TelemetryHistoryStore } = require('./telemetryHistoryStore');

function walkJsFiles(dir, baseDir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out = out.concat(walkJsFiles(full, baseDir));
    } else if (entry.name.endsWith('.js')) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function resolveBackendFiles(rootDir, opts = {}) {
  const claspPath = fs.existsSync(path.join(rootDir, '.clasp.json'))
    ? path.join(rootDir, '.clasp.json')
    : path.join(rootDir, '.clasp.example.json');
  const claspCfg = JSON.parse(fs.readFileSync(claspPath, 'utf8'));
  const srcDir = path.resolve(rootDir, claspCfg.rootDir || 'src');
  const backendDir = fs.existsSync(path.join(srcDir, 'backend')) ? path.join(srcDir, 'backend') : srcDir;
  const allJs = walkJsFiles(backendDir, rootDir);
  const pushOrder = (claspCfg.filePushOrder || []).map(p => p.replace(/\\/g, '/'));
  const ordered = [
    ...pushOrder.filter(f => allJs.includes(f)),
    ...allJs.filter(f => !pushOrder.includes(f))
  ];
  if (opts.includeLocalFiles === true) return ordered;
  return ordered.filter(f => !/(?:LocalSecrets\.local|SeedData)\.js$/i.test(f));
}

function loadConfigHeaders(rootDir) {
  const cfgPath = path.join(rootDir, 'src', 'backend', 'Config.js');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(cfgPath, 'utf8'), ctx, { filename: 'src/backend/Config.js' });
  return ctx.HEADERS || {};
}

class WizeHubRuntime {
  constructor(pool, opts = {}) {
    this.rootDir = opts.rootDir || path.resolve(__dirname, '..');
    this.schemaPath = opts.schemaPath || path.join(this.rootDir, 'sql', 'schema.sql');
    this.tableHeadersMap = loadConfigHeaders(this.rootDir);
    this.store = new MysqlStore(pool, this.tableHeadersMap, opts);
    this.telemetryHistory = new TelemetryHistoryStore(pool, opts);
    this.sandbox = null;
    this.snmpPoller = null;
    this.ipamScanner = null;
    this.eventBus = opts.eventBus || null;
    this._seenUnregisteredRouterCidrs = new Set();
  }

  setSnmpPoller(poller) {
    this.snmpPoller = poller || null;
  }

  setIpamScanner(scanner) {
    this.ipamScanner = scanner || null;
  }

  setEventBus(bus) {
    this.eventBus = bus || null;
  }

  async init(opts = {}) {
    if (opts.migrate !== false) {
      await this.store.applySchema(this.schemaPath);
    }
    await this.store.loadFromMysql();

    const globals = this.store.buildGasGlobals();
    const sandbox = Object.assign({
      console,
      Date,
      Math,
      JSON,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Error,
      setTimeout,
      clearTimeout,
      AbortController: typeof AbortController !== 'undefined' ? AbortController : undefined,
      fetch: typeof fetch === 'function' ? fetch.bind(globalThis) : undefined
    }, globals);

    vm.createContext(sandbox);
    const files = resolveBackendFiles(this.rootDir, {
      includeLocalFiles: opts.includeLocalFiles === true
    });
    for (const rel of files) {
      const code = fs.readFileSync(path.join(this.rootDir, rel), 'utf8');
      vm.runInContext(code, sandbox, { filename: rel });
    }
    this.sandbox = sandbox;

    // Seed initial defaults & ensure schema columns exist inside MySQL on first startup
    await this.store.enqueue(async () => {
      if (typeof this.sandbox.ensureDatabaseInitialized_ === 'function') {
        this.sandbox.ensureDatabaseInitialized_();
      }
      await this.store.flushDirty();
    });
  }

  isPublicApiFn(fnName) {
    return typeof fnName === 'string' &&
      /^api[A-Z][A-Za-z0-9_]*$/.test(fnName) &&
      this.sandbox &&
      typeof this.sandbox[fnName] === 'function';
  }

  async callRpc(fnName, args = []) {
    if (!this.isPublicApiFn(fnName)) {
      const err = new Error('Endpoint API tidak dikenal: ' + String(fnName || ''));
      err.statusCode = 400;
      throw err;
    }
    const safeArgs = Array.isArray(args) ? args : [];

    if (fnName === 'apiTestOutboundAlert') {
      const [sessionToken] = safeArgs;
      const ctx = await this.store.enqueue(async () => {
        const auth = this.sandbox.requireAuth_(sessionToken, 'settings:manage');
        const settings = this.sandbox.getSettingsMap_();
        return {
          actor: auth.actor,
          tgToken: this.sandbox.clean_(settings.SNMP_ALERT_TELEGRAM_TOKEN),
          tgChat: this.sandbox.clean_(settings.SNMP_ALERT_TELEGRAM_CHAT_ID),
          hookUrl: this.sandbox.clean_(settings.SNMP_ALERT_WEBHOOK_URL)
        };
      });
      if (!ctx.hookUrl && !(ctx.tgToken && ctx.tgChat)) {
        const err = new Error('Konfigurasi alert eksternal kosong. Isi Telegram Bot Token + Chat ID atau Webhook URL terlebih dahulu lalu klik Simpan Pengaturan.');
        err.statusCode = 400;
        throw err;
      }
      const title = '[WizeHub CIS] Uji Coba Alert NOC';
      const message = `Koneksi notifikasi eksternal berhasil diuji oleh ${ctx.actor} pada ${new Date().toISOString()}.`;
      const textBody = `${title}\n${message}`;
      const sentChannels = [];
      const errors = [];

      const postTarget = async (label, url, payloadObj) => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
        try {
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payloadObj),
            signal: ctrl ? ctrl.signal : undefined
          });
          if (resp.ok) {
            sentChannels.push(`${label} (HTTP ${resp.status})`);
          } else {
            const errTxt = (await resp.text().catch(() => '')).slice(0, 140);
            errors.push(`${label} HTTP ${resp.status}${errTxt ? ': ' + errTxt : ''}`);
          }
        } catch (e) {
          errors.push(`${label}: ${e && e.message ? e.message : String(e)}`);
        } finally {
          if (t) clearTimeout(t);
        }
      };

      if (ctx.tgToken && ctx.tgChat) {
        await postTarget('Telegram', `https://api.telegram.org/bot${ctx.tgToken}/sendMessage`, {
          chat_id: ctx.tgChat,
          text: textBody
        });
      }
      if (ctx.hookUrl) {
        await postTarget('Webhook', ctx.hookUrl, {
          event: 'wizehub_alert_test',
          severity: 'High',
          title,
          message,
          text: textBody,
          timestamp: new Date().toISOString()
        });
      }

      await this.store.enqueue(async () => {
        this.sandbox.logAction_(ctx.actor, 'TEST_ALERT', 'NOTIFICATION', 'OUTBOUND',
          'Uji kirim alert eksternal: ' + (sentChannels.join(', ') || errors.join('; ')));
        await this.store.flushDirty();
      });

      if (!sentChannels.length && errors.length) {
        const err = new Error('Gagal mengirim uji alert: ' + errors.join(' | '));
        err.statusCode = 400;
        throw err;
      }
      return {
        success: true,
        sentChannels,
        errors,
        message: 'Uji alert berhasil dikirim melalui: ' + sentChannels.join(', ') + (errors.length ? ` (catatan: ${errors.join('; ')})` : '.')
      };
    }

    if (fnName === 'apiSyncSwitchSnmpNow' && this.snmpPoller) {
      const [sessionToken, switchId] = safeArgs;
      const auth = await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'master:manage');
      });
      return this.snmpPoller.syncSwitchNow(switchId, auth.actor);
    }

    if (fnName === 'apiSyncVlansFromAllSwitches' && this.snmpPoller) {
      const [sessionToken] = safeArgs;
      const auth = await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'interconnection:manage');
      });
      return this.snmpPoller.syncAllSwitchesNow(auth.actor);
    }

    if (fnName === 'apiPollPortLiveTraffic' && this.snmpPoller) {
      const [sessionToken, switchId, portId] = safeArgs;
      await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'master:view');
      });
      return this.snmpPoller.pollSinglePortLive(switchId, portId);
    }

    if (fnName === 'apiGetPortActiveMacs' && this.snmpPoller) {
      const [sessionToken, switchId, portId] = safeArgs;
      await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'master:view');
      });
      return this.snmpPoller.getPortActiveMacs(switchId, portId);
    }

    if ((fnName === 'apiGetTelemetryHistory' || fnName === 'apiExportTelemetryHistoryCsv') && this.telemetryHistory) {
      const [sessionToken, payloadRaw] = safeArgs;
      const payload = (payloadRaw && typeof payloadRaw === 'object') ? payloadRaw : {};
      const queryCtx = await this.store.enqueue(async () => {
        this.sandbox.requireAuth_(sessionToken, 'master:view');
        const rangeHours = typeof this.sandbox.parseTelemetryRangeHours_ === 'function'
          ? this.sandbox.parseTelemetryRangeHours_(payload)
          : 24;
        return {
          switchId: this.sandbox.clean_(payload.switchId),
          portId: this.sandbox.clean_(payload.portId),
          sinceMs: Date.now() - (rangeHours * 3600 * 1000)
        };
      });
      let dbRows = [];
      if (queryCtx.switchId) {
        try {
          dbRows = await this.telemetryHistory.queryHistory(queryCtx);
        } catch (_histErr) {
          dbRows = [];
        }
      }
      return this.store.enqueue(async () => {
        const histRes = this.sandbox.apiGetTelemetryHistoryWithSamples_(
          sessionToken,
          payload,
          dbRows.length ? dbRows : null,
          dbRows.length ? 'mysql_history' : 'ring_buffer'
        );
        if (fnName === 'apiExportTelemetryHistoryCsv') {
          return this.sandbox.formatTelemetryHistoryCsv_(histRes);
        }
        return histRes;
      });
    }

    if ((fnName === 'apiGetSlaMonthlyReport' || fnName === 'apiExportSlaMonthlyExcel') && this.telemetryHistory) {
      const [sessionToken, filtersRaw] = safeArgs;
      const filters = (filtersRaw && typeof filtersRaw === 'object') ? filtersRaw : {};
      const perm = fnName === 'apiExportSlaMonthlyExcel' ? 'report:export' : 'interconnection:view';
      const queryMeta = await this.store.enqueue(async () => {
        this.sandbox.requireAuth_(sessionToken, perm);
        let d = parseInt(filters.days || filters.periodDays || '30', 10);
        if (isNaN(d) || d < 1) d = 30;
        if (d > 90) d = 90;
        return { days: d };
      });
      let sqlSummary = null;
      try {
        sqlSummary = await this.telemetryHistory.computeMonthlySla(queryMeta.days);
      } catch (_slaErr) {
        sqlSummary = null;
      }
      return this.store.enqueue(async () => {
        const auth = this.sandbox.requireAuth_(sessionToken, perm);
        const report = this.sandbox.buildSlaMonthlyReportInternal_(auth, filters, sqlSummary);
        if (fnName === 'apiExportSlaMonthlyExcel') {
          const outXlsx = this.sandbox.buildSlaMonthlyExcelPayload_(auth, report);
          await this.store.flushDirty();
          return outXlsx;
        }
        return report;
      });
    }

    if (fnName === 'apiTriggerIpamSubnetScan' && this.ipamScanner) {
      const [sessionToken, subnetId, mode] = safeArgs;
      const auth = await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'ipam:manage');
      });
      return this.ipamScanner.scanSubnet(subnetId, mode, auth.actor);
    }

    if (fnName === 'apiSyncIpamRouterSnmp' && this.ipamScanner) {
      const [sessionToken, routerId] = safeArgs;
      const auth = await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'ipam:manage');
      });
      return this.ipamScanner.syncRouterGateway(routerId, auth.actor);
    }

    if (fnName === 'apiVerifyIpamCandidatesLive' && this.ipamScanner) {
      const [sessionToken, payload] = safeArgs;
      const auth = await this.store.enqueue(async () => {
        return this.sandbox.requireAuth_(sessionToken, 'ipam:view');
      });
      return this.ipamScanner.verifyCandidatesLive(payload || {}, auth.actor);
    }

    return this.store.enqueue(async () => {
      const result = this.sandbox[fnName].apply(this.sandbox, safeArgs);
      await this.store.flushDirty();
      if (this.eventBus && result && typeof result === 'object') {
        try {
          if (fnName === 'apiRevokeSession' && result.revokedSessionId) {
            this.eventBus.emitSessionRevoked([result.revokedSessionId], 'admin_revoke');
          } else if ((fnName === 'apiRevokeAllUserSessions' || fnName === 'apiChangePassword') && Array.isArray(result.revokedSessionIds) && result.revokedSessionIds.length) {
            this.eventBus.emitSessionRevoked(result.revokedSessionIds, fnName);
          } else if (fnName === 'apiSaveUser' && result.revokedSessions > 0 && result.userId) {
            const reg = typeof this.sandbox.readSessionRegistry_ === 'function' ? this.sandbox.readSessionRegistry_() : {};
            const activeSet = new Set(Object.keys(reg || {}));
            this.eventBus.emitUserSessionsRevoked(result.userId, activeSet, 'user_security_update');
          } else if (fnName === 'apiSimulateSnmpTrap' && result.trap) {
            this.eventBus.broadcast('snmp_event', {
              switchId: result.switchId || result.trap.SWITCH_ID || '',
              hostname: result.trap.HOSTNAME || '',
              portName: result.trap.PORT_NAME || '',
              trapType: result.trap.TRAP_TYPE || 'linkDown',
              severity: result.trap.SEVERITY || 'Warning',
              title: 'SNMP Trap: ' + (result.trap.HOSTNAME || result.switchId || 'Switch') + (result.trap.PORT_NAME ? ' (' + result.trap.PORT_NAME + ')' : ''),
              summary: result.trap.SUMMARY || '',
              receivedAt: result.trap.RECEIVED_AT || new Date().toISOString()
            });
          } else if (fnName === 'apiIngestRouterGatewaySnapshot_' && result.success && safeArgs[0] && Array.isArray(safeArgs[0].connectedSubnets)) {
            const activeSubs = (this.sandbox.readObjects_(this.sandbox.DB.IPAM_SUBNETS) || [])
              .filter(s => !this.sandbox.isTrue_(s.IS_DELETED));
            const cidrSet = new Set(activeSubs.map(s => this.sandbox.clean_(s.CIDR)).filter(Boolean));
            const newlyDiscovered = [];
            for (const cs of safeArgs[0].connectedSubnets) {
              const c = this.sandbox.clean_(cs && cs.cidr);
              if (!c || cidrSet.has(c)) continue;
              if (!this._seenUnregisteredRouterCidrs.has(c)) {
                this._seenUnregisteredRouterCidrs.add(c);
                newlyDiscovered.push(c);
              }
            }
            if (newlyDiscovered.length > 0) {
              this.eventBus.broadcast('discovery_alert', {
                kind: 'ip',
                routerId: this.sandbox.clean_(safeArgs[0].routerId),
                newPrefixCount: newlyDiscovered.length,
                cidrs: newlyDiscovered.slice(0, 5),
                detectedAt: new Date().toISOString()
              });
            }
          }
        } catch (_sseErr) {}
      }
      if (fnName === 'apiSaveSwitch' && result && result.switchId && this.snmpPoller && this.snmpPoller.timer) {
        const swTarget = this.getPollerTargets().find(s => s.SWITCH_ID === result.switchId);
        if (swTarget) {
          setImmediate(() => {
            this.snmpPoller.syncSwitchNow(swTarget.SWITCH_ID, 'SNMP_SAVE_PROBE').catch(() => {});
          });
        }
      }
      return result;
    });
  }

  getSwitchTarget(switchId) {
    if (!this.sandbox || typeof this.sandbox.findById_ !== 'function') return null;
    const sw = this.sandbox.findById_(this.sandbox.DB.SWITCH, 'SWITCH_ID', this.sandbox.clean_(switchId));
    return sw ? Object.assign({}, sw) : null;
  }

  getPollerTargets() {
    if (!this.sandbox || typeof this.sandbox.readObjects_ !== 'function') return [];
    const list = this.sandbox.readObjects_(this.sandbox.DB.SWITCH);
    return list.filter(sw => {
      const hasIp = this.sandbox.clean_(sw.MANAGEMENT_IP) !== '';
      const ver = this.sandbox.clean_(sw.SNMP_VERSION).toLowerCase();
      let hasCred = false;
      if (ver === 'v3' || ver === '3') {
        try {
          const parsedV3 = JSON.parse(sw.SNMP_V3_CONFIG_JSON || 'null');
          hasCred = !!(parsedV3 && this.sandbox.clean_(parsedV3.username));
        } catch (_e) {
          hasCred = false;
        }
      } else {
        hasCred = this.sandbox.clean_(sw.SNMP_COMMUNITY) !== '';
      }
      const active = this.sandbox.clean_(sw.STATUS).toLowerCase() === 'active';
      const snmpOn = sw.SNMP_ENABLED === undefined || this.sandbox.clean_(sw.SNMP_ENABLED) === ''
        ? hasCred
        : this.sandbox.isTrue_(sw.SNMP_ENABLED);
      return active && snmpOn && hasIp && hasCred;
    }).map(sw => Object.assign({}, sw));
  }

  getRouterTargets(opts = {}) {
    if (!this.sandbox || typeof this.sandbox.readIpamRoutersRaw_ !== 'function') return [];
    const list = this.sandbox.readIpamRoutersRaw_();
    const rid = opts.routerId ? this.sandbox.clean_(opts.routerId) : '';
    const vrf = opts.vrf ? this.sandbox.clean_(opts.vrf).toLowerCase() : '';
    const dcId = opts.dcId ? this.sandbox.clean_(opts.dcId) : '';
    return list.filter(rt => {
      if (rid && this.sandbox.clean_(rt.routerId) !== rid) return false;
      if (opts.onlyEnabled !== false) {
        const hasIp = this.sandbox.clean_(rt.managementIp) !== '';
        const hasComm = this.sandbox.clean_(rt.snmpCommunity) !== '';
        const on = rt.snmpEnabled === undefined ? (hasIp && hasComm) : this.sandbox.isTrue_(rt.snmpEnabled);
        if (!on || !hasIp || !hasComm) return false;
      }
      if (vrf && (this.sandbox.clean_(rt.vrf) || 'Global Public').toLowerCase() !== vrf) return false;
      if (dcId && this.sandbox.clean_(rt.dcId) && this.sandbox.clean_(rt.dcId) !== dcId) return false;
      return true;
    }).map(rt => Object.assign({}, rt));
  }

  async ingestSnmpPollSnapshot(pollSnapshot, actor = 'SNMP_POLLER') {
    if (!this.sandbox || typeof this.sandbox.ingestSnmpPollSnapshotInternal_ !== 'function') {
      throw new Error('SnmpService belum termuat.');
    }
    const result = await this.store.enqueue(async () => {
      const out = this.sandbox.ingestSnmpPollSnapshotInternal_(actor, pollSnapshot);
      await this.store.flushDirty();
      return out;
    });
    if (result && result.historySnapshot && this.telemetryHistory) {
      try {
        await this.telemetryHistory.recordSnapshot(result.historySnapshot);
      } catch (_histErr) {}
    }
    if (this.eventBus && result) {
      const hasChanges = Array.isArray(result.statusChanges) && result.statusChanges.length > 0;
      if (hasChanges) {
        const anyDown = result.statusChanges.some(sc => sc.to === 'Down');
        try {
          this.eventBus.broadcast('snmp_event', {
            switchId: result.switchId || '',
            hostname: result.hostname || '',
            trapType: anyDown ? 'linkDown' : 'linkUp',
            severity: anyDown ? 'High' : 'Info',
            title: (anyDown ? 'Port Down: ' : 'Port Pulih: ') + (result.hostname || result.switchId),
            summary: result.summary || '',
            statusChanges: result.statusChanges || [],
            polledAt: result.polledAt || new Date().toISOString()
          });
        } catch (_sseErr) {}
      }
      if (Number(result.createdVlans || 0) > 0) {
        try {
          this.eventBus.broadcast('discovery_alert', {
            kind: 'vlan',
            switchId: result.switchId || '',
            hostname: result.hostname || '',
            createdVlans: Number(result.createdVlans || 0),
            detectedAt: result.polledAt || new Date().toISOString()
          });
        } catch (_sseErr) {}
      }
    }
    return result;
  }

  async recordSnmpPollFailure(switchId, errorMessage, actor = 'SNMP_POLLER') {
    if (!this.sandbox || typeof this.sandbox.recordSnmpPollFailureInternal_ !== 'function') {
      return null;
    }
    const result = await this.store.enqueue(async () => {
      const out = this.sandbox.recordSnmpPollFailureInternal_(actor, switchId, errorMessage);
      await this.store.flushDirty();
      return out;
    });
    if (result && result.statusType === 'SNMP Disconnected' && this.telemetryHistory) {
      try {
        await this.telemetryHistory.recordSwitchDown(switchId);
      } catch (_histErr) {}
    }
    if (this.eventBus && result && result.statusType && result.statusType !== 'SNMP Collector') {
      try {
        this.eventBus.broadcast('snmp_event', {
          switchId: result.switchId || switchId || '',
          trapType: 'snmpDown',
          severity: 'High',
          title: 'SNMP Putus: ' + (result.switchId || switchId),
          summary: result.summary || '',
          checkedAt: result.checkedAt || new Date().toISOString()
        });
      } catch (_sseErr) {}
    }
    return result;
  }

  async runScheduledMaintenance() {
    if (!this.sandbox || typeof this.sandbox.runScheduledDailyMaintenance_ !== 'function') {
      return null;
    }
    const result = await this.store.enqueue(async () => {
      const out = this.sandbox.runScheduledDailyMaintenance_();
      await this.store.flushDirty();
      return out;
    });
    if (this.telemetryHistory) {
      let retentionDays = 30;
      try {
        const sMap = this.sandbox.getSettingsMap_();
        retentionDays = Math.max(1, Math.min(90, parseInt(sMap.SNMP_HISTORY_RETENTION_DAYS, 10) || 30));
      } catch (_e) {}
      try {
        const pruneRes = await this.telemetryHistory.pruneOlderThan(retentionDays);
        if (result && typeof result === 'object') result.telemetryHistoryPruned = pruneRes.deleted;
      } catch (_pErr) {}
    }
    return result;
  }

  async ingestSnmpTrap(trapPayload, actor = 'SNMP_UDP') {
    if (!this.sandbox || typeof this.sandbox.ingestSnmpTrapInternal_ !== 'function') {
      throw new Error('SnmpService belum termuat.');
    }
    const result = await this.store.enqueue(async () => {
      const out = this.sandbox.ingestSnmpTrapInternal_(actor, trapPayload);
      await this.store.flushDirty();
      return out;
    });
    if (this.eventBus && result && result.trap) {
      try {
        this.eventBus.broadcast('snmp_event', {
          switchId: result.switchId || result.trap.SWITCH_ID || '',
          hostname: result.trap.HOSTNAME || '',
          portName: result.trap.PORT_NAME || '',
          trapType: result.trap.TRAP_TYPE || 'trap',
          severity: result.trap.SEVERITY || 'Info',
          title: 'SNMP Trap: ' + (result.trap.HOSTNAME || result.switchId || 'Switch') + (result.trap.PORT_NAME ? ' (' + result.trap.PORT_NAME + ')' : ''),
          summary: result.trap.SUMMARY || '',
          receivedAt: result.trap.RECEIVED_AT || new Date().toISOString()
        });
      } catch (_sseErr) {}
    }
    return result;
  }
}

module.exports = { WizeHubRuntime, loadConfigHeaders, resolveBackendFiles };
