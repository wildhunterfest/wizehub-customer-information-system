const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MysqlStore } = require('./mysqlStore');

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
    this.sandbox = null;
    this.snmpPoller = null;
    this.ipamScanner = null;
  }

  setSnmpPoller(poller) {
    this.snmpPoller = poller || null;
  }

  setIpamScanner(scanner) {
    this.ipamScanner = scanner || null;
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
      Error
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
      const hasComm = this.sandbox.clean_(sw.SNMP_COMMUNITY) !== '';
      const active = this.sandbox.clean_(sw.STATUS).toLowerCase() === 'active';
      const snmpOn = sw.SNMP_ENABLED === undefined || this.sandbox.clean_(sw.SNMP_ENABLED) === ''
        ? hasComm
        : this.sandbox.isTrue_(sw.SNMP_ENABLED);
      return active && snmpOn && hasIp && hasComm;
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
    return this.store.enqueue(async () => {
      const result = this.sandbox.ingestSnmpPollSnapshotInternal_(actor, pollSnapshot);
      await this.store.flushDirty();
      return result;
    });
  }

  async recordSnmpPollFailure(switchId, errorMessage, actor = 'SNMP_POLLER') {
    if (!this.sandbox || typeof this.sandbox.recordSnmpPollFailureInternal_ !== 'function') {
      return null;
    }
    return this.store.enqueue(async () => {
      const result = this.sandbox.recordSnmpPollFailureInternal_(actor, switchId, errorMessage);
      await this.store.flushDirty();
      return result;
    });
  }

  async ingestSnmpTrap(trapPayload, actor = 'SNMP_UDP') {
    if (!this.sandbox || typeof this.sandbox.ingestSnmpTrapInternal_ !== 'function') {
      throw new Error('SnmpService belum termuat.');
    }
    return this.store.enqueue(async () => {
      const result = this.sandbox.ingestSnmpTrapInternal_(actor, trapPayload);
      await this.store.flushDirty();
      return result;
    });
  }
}

module.exports = { WizeHubRuntime, loadConfigHeaders, resolveBackendFiles };
