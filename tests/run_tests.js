const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, ext, base = dir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out = out.concat(walkFiles(full, ext, base));
    } else if (entry.name.endsWith(ext)) {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

// ---- Minimal In-Memory Google Apps Script Simulator ----
function createGasSandbox() {
  const sheets = new Map();
  const scriptCache = new Map();
  const scriptProps = new Map();
  const sentEmails = [];
  const triggers = [];
  let activeUserEmail = '';

  class MockRange {
    constructor(sheet, r1, c1, numRows, numCols) {
      this.sheet = sheet;
      this.r1 = r1;
      this.c1 = c1;
      this.numRows = numRows;
      this.numCols = numCols;
    }
    getSheet() { return this.sheet; }
    getRow() { return this.r1; }
    getLastRow() { return this.r1 + this.numRows - 1; }
    getColumn() { return this.c1; }
    getLastColumn() { return this.c1 + this.numCols - 1; }
    getValues() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowArr = this.sheet._rows[this.r1 - 1 + r] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          slice.push(rowArr[this.c1 - 1 + c] !== undefined ? rowArr[this.c1 - 1 + c] : '');
        }
        out.push(slice);
      }
      return out;
    }
    getFormulas() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const fArr = this.sheet._formulas[this.r1 - 1 + r] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          slice.push(fArr[this.c1 - 1 + c] || '');
        }
        out.push(slice);
      }
      return out;
    }
    setValues(vals) {
      for (let r = 0; r < vals.length; r++) {
        const idx = this.r1 - 1 + r;
        if (!this.sheet._rows[idx]) this.sheet._rows[idx] = [];
        if (!this.sheet._formulas[idx]) this.sheet._formulas[idx] = [];
        for (let c = 0; c < vals[r].length; c++) {
          const val = vals[r][c];
          if (typeof val === 'string' && val.startsWith('=')) {
            this.sheet._formulas[idx][this.c1 - 1 + c] = val;
          } else {
            this.sheet._formulas[idx][this.c1 - 1 + c] = '';
            this.sheet._rows[idx][this.c1 - 1 + c] = val;
          }
        }
      }
      return this;
    }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontColor() { return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this._rows = [];
      this._formulas = [];
      this._frozenRows = 0;
    }
    getName() { return this.name; }
    getLastRow() { return this._rows.length; }
    getLastColumn() {
      let max = 0;
      this._rows.forEach(r => { if (r && r.length > max) max = r.length; });
      return max;
    }
    getRange(r, c, nr = 1, nc = 1) { return new MockRange(this, r, c, nr, nc); }
    getDataRange() {
      return new MockRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
    }
    setFrozenRows(n) { this._frozenRows = n; }
    deleteRow(rowNum) {
      this._rows.splice(rowNum - 1, 1);
      this._formulas.splice(rowNum - 1, 1);
    }
  }

  const mockSpreadsheet = {
    getUrl: () => 'https://docs.google.com/spreadsheets/d/mock-id/edit',
    getSheetByName: name => sheets.get(name) || null,
    insertSheet: name => {
      const s = new MockSheet(name);
      sheets.set(name, s);
      return s;
    }
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    SpreadsheetApp: {
      openById: () => mockSpreadsheet,
      getActiveSpreadsheet: () => mockSpreadsheet,
      getUi: () => ({
        createMenu: () => ({ addItem() { return this; }, addToUi() {} }),
        alert: () => {}
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => scriptCache.has(k) ? scriptCache.get(k) : null,
        put: (k, v) => scriptCache.set(k, String(v)),
        remove: k => scriptCache.delete(k),
        removeAll: ks => ks.forEach(k => scriptCache.delete(k))
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => scriptProps.has(k) ? scriptProps.get(k) : null,
        setProperty: (k, v) => scriptProps.set(k, String(v))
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
      getActiveUser: () => ({ getEmail: () => activeUserEmail }),
      getEffectiveUser: () => ({ getEmail: () => 'deployer@company.local' })
    },
    MailApp: {
      sendEmail: opts => sentEmails.push(opts)
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.map(fn => ({ getHandlerFunction: () => fn })),
      newTrigger: fn => ({
        timeBased: () => ({
          everyDays: () => ({
            atHour: () => ({
              create: () => triggers.push(fn)
            })
          }),
          everyMinutes: () => ({
            create: () => triggers.push(fn)
          })
        }),
        forSpreadsheet: () => ({
          onEdit: () => ({
            create: () => triggers.push(fn)
          })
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
    },
    _setActiveUserEmail: e => { activeUserEmail = e; },
    _getSentEmails: () => sentEmails,
    _getSheets: () => sheets,
    _getSpreadsheet: () => mockSpreadsheet
  };

  vm.createContext(sandbox);

  const claspPath = fs.existsSync(path.join(ROOT, '.clasp.json'))
    ? path.join(ROOT, '.clasp.json')
    : path.join(ROOT, '.clasp.example.json');
  const claspCfg = JSON.parse(fs.readFileSync(claspPath, 'utf8'));
  const srcDir = path.resolve(ROOT, claspCfg.rootDir || '.');
  const allJsFromRoot = walkFiles(srcDir, '.js', ROOT);
  const pushOrder = (claspCfg.filePushOrder || []).map(p => p.replace(/\\/g, '/'));
  // Exclude confidential local secret/seed files so tests run identically on clean clones with pure dummy data
  const ordered = [
    ...pushOrder.filter(f => allJsFromRoot.includes(f)),
    ...allJsFromRoot.filter(f => !pushOrder.includes(f))
  ].filter(f => !/(?:LocalSecrets\.local|SeedData)\.js$/i.test(f));

  ordered.forEach(file => {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(code, sandbox, { filename: file });
  });

  installDummyTestSeeds(sandbox);
  return sandbox;
}

function installDummyTestSeeds(sandbox) {
  const dummySeedScript = `
    var LOCAL_SECRET_OVERRIDES = {
      SPREADSHEET_ID: "MOCK_DEMO_SPREADSHEET_ID",
      BUNDLING_SPREADSHEET_ID: "MOCK_DEMO_BUNDLING_ID"
    };
    if (typeof CONFIG !== "undefined" && !CONFIG.SPREADSHEET_ID) {
      CONFIG.SPREADSHEET_ID = LOCAL_SECRET_OVERRIDES.SPREADSHEET_ID;
    }
    var BUNDLING_SEED_ROWS = [
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/001", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A1", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A1)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 1", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/002", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A2", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A2)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 2", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/003", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A3", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A3)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 3", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/004", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A4", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A4)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 4", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/005", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A5", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A5)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 5", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/006", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A6", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A6)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 6", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/007", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A7", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A7)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 7", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/008", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A8", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A8)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 8", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/009", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A9", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A9)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 9", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/010", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A10", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A10)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 10", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/011", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A11", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A11)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 11", "400000", "Active"],
      ["CIFO", "01_CF-ALPHA", "FB-DM/0126/012", "PT Demo MultiSite Alpha", "DM-AL-01", "Site Demo A12", "100 Mbps", "Localloop Metro E 100 Mbps (Site Demo A12)", "", "", "", "", "", "", "2026-01-10", "2027-01-09", "Jl. Contoh Raya No. 12", "400000", "Active"],
      ["SIMAYA", "02_SMY-RETAIL", "FB-DM/0226/001", "PT Demo Retail Bersama", "DM-RB-00", "60 Site", "100 Mbps", "Bundling Summary Row", "", "", "", "", "", "", "2026-02-01", "2027-01-31", "Jl. Simulasi Induk", "0", "Inactive"],
      ["SIMAYA", "02_SMY-RETAIL", "FB-DM/0226/002", "PT Demo Retail Bersama", "DM-RB-01", "Cabang Demo 1", "50 Mbps", "Retail Branch 1", "", "", "", "", "", "", "2026-02-01", "2027-01-31", "Jl. Simulasi 1", "1000000", "Active"],
      ["SIMAYA", "02_SMY-RETAIL", "FB-DM/0226/003", "PT Demo Retail Bersama", "DM-RB-02", "Cabang Demo 2", "50 Mbps", "Retail Branch 2", "", "", "", "", "", "", "2026-02-01", "2027-01-31", "Jl. Simulasi 2", "1000000", "Active"],
      ["SIMAYA", "02_SMY-RETAIL", "FB-DM/0226/004", "PT Demo Retail Bersama", "DM-RB-03", "Cabang Demo 3", "50 Mbps", "Retail Branch 3", "", "", "", "", "", "", "2026-02-01", "2027-01-31", "Jl. Simulasi 3", "1000000", "Active"],
      ["CIFO", "03_CF-SHARED", "FB-DM/0326/001", "PT Demo Shared Coalesce", "DM-SC-01", "Shared North", "200 Mbps", "Metro E North", "", "", "", "", "", "", "2026-03-01", "2027-02-28", "Jl. Uji Utara", "750000", "Active"],
      ["SIMAYA", "03_CF-SHARED", "FB-DM/0326/002", "PT Demo Shared Coalesce", "DM-SC-02", "Shared South", "200 Mbps", "Metro E South", "", "", "", "", "", "", "2026-03-01", "2027-02-28", "Jl. Uji Selatan", "750000", "Active"],
      ["CIFO", "04_CF-TERM", "FB-DM/0426/001", "PT Demo Archive Circuit", "DM-AC-01", "Archive Site 1", "100 Mbps", "Old Circuit 1", "", "", "", "", "", "", "2025-01-01", "2026-01-01", "Jl. Lama 1", "500000", "Terminate"],
      ["CIFO", "04_CF-TERM", "FB-DM/0426/002", "PT Demo Archive Circuit", "DM-AC-02", "Archive Site 2", "100 Mbps", "Old Circuit 2", "", "", "", "", "", "", "2025-01-01", "2026-01-01", "Jl. Lama 2", "500000", "Terminate"],
      ["CIFO", "04_CF-TERM", "FB-DM/0426/003", "PT Demo Archive Circuit", "DM-AC-03", "Archive Site 3", "100 Mbps", "Old Circuit 3", "", "", "", "", "", "", "2025-01-01", "2026-01-01", "Jl. Lama 3", "500000", "Terminate"],
      ["CIFO", "04_CF-TERM", "FB-DM/0426/004", "PT Demo Archive Circuit", "DM-AC-04", "Archive Site 4", "100 Mbps", "Old Circuit 4", "", "", "", "", "", "", "2025-01-01", "2026-01-01", "Jl. Lama 4", "500000", "Terminate"]
    ];
    function getBundlingSeedRecords_() {
      return BUNDLING_SEED_ROWS.map(function(r, idx) {
        return {
          rowIndex: idx + 1, sourceSheet: r[0], sourceTab: r[1], noFb: r[2], companyName: r[3],
          externalCustomerId: r[4], siteName: r[5], bandwidth: r[6], serviceName: r[7],
          techClientName: r[8], siteByOlt: r[9], snOnu: r[10], techService: r[11],
          ipAddress: r[12], additionalIp: r[13], startDate: r[14], endDate: r[15],
          installAddress: r[16], priceExcPpn: formatRupiah_(r[17]), siteStatus: r[18]
        };
      });
    }
    var LOCAL_LOOP_CSV_SEED_LINES = [
      'No,PERUSAHAAN,Site,Layanan,Data Center/POP,Switch,Port,Data Center pasangan,Switch pasangan,Port Switch pasangan,Vlan,Mode Vlan,Keterangan',
      '1,PT Demo Link Satu,,Localloop Metro E 300 Mbps,DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,1,-,-,-,68,QinQ,',
      '2,PT Demo Link Dua,,Localloop Metro E 1 Gbps,DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,16,-,-,-,3921,QinQ,',
      '3,PT Demo Paired Fiber,,Localloop Metro E 10 Gbps,DC-DEMO-ALPHA,SW-ARISTA-100G-DEMO,"21/1,",DC-DEMO-BETA,SW-RUIJIE-BETA-DEMO,0/33,3918,QinQ,',
      '4,PT Contoh QinQ Network,,Localloop Metro E 10 Mbps,DC-DEMO-EPSILON,SW-QFX5200-DEMO-B,et-0/0/28,DC-DEMO-GAMMA,SW-QFX5200-DEMO-01,et-0/0/24,3904,QinQ,',
      '5,PT Demo Maju Backhaul,,Localloop Metro E 10 Gbps,DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,15,-,-,-,3921,QinQ,',
      '6,PT Demo Sibling Net,Site Main,Localloop Metro E 1 Gbps (Site Main),DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,14,-,-,-,3065,QinQ,',
      ',,Site Cabang 1,Localloop Metro E 1 Gbps (Site Cabang 1),DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,,,,,3061,QinQ,',
      ',,Site Cabang 2,Localloop Metro E 2 Gbps (Site Cabang 2),DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,,,,,3060,QinQ,',
      '7,PT Demo MultiSite Alpha,,Localloop Metro E 500 Mbps,DC-DEMO-BETA,SW-RUIJIE-BETA-DEMO,12,-,-,-,"371,2105,371,2120,2121",Trunk,',
      '8,PT Demo FiberNet Sample,,Localloop Metro E 4000 Mbps,DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,9,-,-,-,3908,QinQ,',
      '9,PT Demo Trunk Link,,Localloop Metro E 1 Gbps,DC-DEMO-ALPHA,SW-ARISTA-DEMO-05,6,-,-,-,"3905",QinQ,',
      '10,PT Demo LongVlan Corp,,Localloop Metro E 1 Gbps,DC-DEMO-BETA,SW-RUIJIE-BETA-DEMO,10,-,-,-,"818,819,821,822,827,829,830,831,834,835,836,837,1400,3301,3302,3303,3304,3305,3309,3310",Trunk,',
      '11,PT Demo Access Beta,,Localloop Metro E 100 Mbps,DC-DEMO-ALPHA,SW-RUIJIE-DEMO-01,20,-,-,-,"250-251,253-260",Trunk,',
      '12,PT Demo DualVlan Tiga,,Localloop Metro E 100 Mbps,DC-DEMO-ALPHA,SW-RUIJIE-DEMO-01,24,-,-,-,"300,1500",Trunk,',
      '13,PT Demo Reserve Switch,,Localloop Metro E 100 Mbps,DC-DEMO-DELTA,SW-ARISTA-DEMO-04,3,-,-,-,510,Access,',
      '14,PT Demo Terminated Net,,Localloop Terminated,DC-DEMO-BETA,SW-RUIJIE-BETA-DEMO,8,-,-,-,990,Access,Terminated'
    ];
    function getLocalLoopSeedCsvText_() { return LOCAL_LOOP_CSV_SEED_LINES.join("\\n"); }
    function getPrimarySwitchCliSeedText_() { return ""; }
    function getSecondarySwitchCliSeedText_() { return ""; }
    function getRackMasterCatalogSeed_() {
      return {
        dataCenters: [
          {
            dcId: "DC-DEMO-ALPHA",
            dcCode: "DC-DEMO-ALPHA",
            aliases: ["Demo Alpha Facility"]
          },
          {
            dcId: "DC-DEMO-NEWCAT",
            dcCode: "DC-DEMO-NEWCAT",
            dcName: "Demo New Catalog Facility",
            location: "Jl. Simulasi Data Center No. 10, Jakarta",
            status: "Active",
            notes: "Dummy DC created via Rack Catalog Sync"
          }
        ],
        racks: [
          {
            dcId: "DC-DEMO-ALPHA",
            dcCode: "DC-DEMO-ALPHA",
            rackName: "RACK-ALPHA-MAIN",
            renameFrom: ["RACK-DC-DEMO-ALPHA-01"],
            location: "Lt. 1 Suite A",
            replaceGenericLocations: ["Main POP", "Jakarta"],
            status: "Active",
            rackType: "Closed Rack 42U",
            rackSize: "42 U / 73.5 inch (Height), 19 inch (width)",
            powerCapacity: "10 A",
            weightRack: "200 Kg",
            weightMax: "500 Kg",
            typeMmr: "Yes",
            tenant: "PT Demo Tenant Alpha",
            notes: "Dummy enriched rack"
          },
          {
            dcId: "DC-DEMO-NEWCAT",
            dcCode: "DC-DEMO-NEWCAT",
            rackName: "RACK-NEW-01",
            location: "Lt. 2 Room B",
            status: "Active",
            rackType: "Sub Rack 15U",
            rackSize: "15 U / 73.5 inch (Height), 19 inch (width)",
            powerCapacity: "4 A",
            weightRack: "200 Kg",
            weightMax: "500 Kg",
            typeMmr: "No",
            tenant: "PT Demo Tenant NewCat",
            notes: "Dummy rack in newly created DC"
          }
        ]
      };
    }
  `;
  vm.runInContext(dummySeedScript, sandbox, { filename: 'dummy_seeds.vm.js' });
}

function bootstrapSuperAdminForTest(sandbox, overrides = {}) {
  const pre = sandbox.apiGetAuthState('');
  assert.strictEqual(pre.authenticated, false, 'Fresh portal must require authentication');
  assert.strictEqual(pre.needsBootstrap, true, 'Portal without password users must require bootstrap');
  const boot = sandbox.apiBootstrapSuperAdmin({
    email: overrides.email || pre.bootstrapEmail || 'superadmin@company.local',
    name: overrides.name || pre.bootstrapName || 'Super Admin',
    password: overrides.password || 'SuperPass123!',
    confirmPassword: overrides.password || 'SuperPass123!'
  });
  assert.strictEqual(boot.authenticated, true);
  assert.ok(boot.sessionToken);
  return boot;
}

function runTests() {
  console.log('1. Checking Scripts.html JS syntax...');
  const claspPath = fs.existsSync(path.join(ROOT, '.clasp.json'))
    ? path.join(ROOT, '.clasp.json')
    : path.join(ROOT, '.clasp.example.json');
  const claspCfg = JSON.parse(fs.readFileSync(claspPath, 'utf8'));
  const srcDir = path.resolve(ROOT, claspCfg.rootDir || '.');
  const scriptsHtml = fs.readFileSync(path.join(srcDir, 'frontend', 'Scripts.html'), 'utf8');
  const scriptBody = scriptsHtml.replace(/^<script>/, '').replace(/<\/script>\s*$/, '');
  new Function(scriptBody);
  console.log('   OK: Scripts.html syntax valid.');

  console.log('2. Loading GAS backend files & verifying strict session init + Super Admin bootstrap...');
  const gas = createGasSandbox();
  // Opening the Web App on a blank spreadsheet should auto-initialize all 20 schema sheets & require bootstrap (NO auto-login bypass)
  const preAuth = gas.apiGetAuthState('');
  assert.strictEqual(gas._getSheets().size, 20, 'apiGetAuthState() should auto-create all 20 sheets');
  assert.ok(gas._getSheets().has('IPAM_SUBNETS'), 'IPAM_SUBNETS sheet must exist after auto-init');
  assert.ok(gas._getSheets().has('IPAM_ADDRESSES'), 'IPAM_ADDRESSES sheet must exist after auto-init');
  assert.ok(gas._getSheets().has('API_KEYS'), 'API_KEYS sheet must exist after auto-init');
  assert.ok(gas._getSheets().has('PENGATURAN'), 'PENGATURAN sheet must exist after auto-init');
  assert.ok(gas._getSheets().has('PELANGGAN_SITES'), 'PELANGGAN_SITES sheet must exist after auto-init');
  assert.strictEqual(preAuth.authenticated, false, 'Fresh portal must not auto-authenticate');
  assert.strictEqual(preAuth.needsBootstrap, true, 'Fresh portal must enter Super Admin setup when no password exists');
  assert.strictEqual(preAuth.sessionToken, '');
  assert.strictEqual(preAuth.user, null);

  // Unauthenticated calls AND stale passwordless legacy session tokens must be strictly rejected
  assert.throws(() => gas.apiGetCustomers('', {}), /Sesi tidak valid/);
  assert.throws(() => gas.apiGetInventoryOverview('invalid-token'), /Sesi tidak valid/);
  gas.CacheService.getScriptCache().put('SESSION_stale_legacy_token', JSON.stringify({ userId: 'USR-001', email: 'deployer@company.local', role: 'Super Admin' }), 600);
  const staleCheck = gas.apiGetAuthState('stale_legacy_token');
  assert.strictEqual(staleCheck.authenticated, false, 'Legacy passwordless session token must be invalidated when login portal is active');
  assert.strictEqual(staleCheck.needsBootstrap, true);
  assert.throws(() => gas.apiGetCustomers('stale_legacy_token', {}), /Sesi tidak valid/);

  // Weak password rejected on bootstrap
  assert.throws(() => gas.apiBootstrapSuperAdmin({ email: 'deployer@company.local', name: 'Super Admin', password: '123' }), /8 karakter/);

  // Activate Super Admin via bootstrap
  const authState = gas.apiBootstrapSuperAdmin({
    email: 'deployer@company.local',
    name: 'Super Admin',
    password: 'SuperPassword123!',
    confirmPassword: 'SuperPassword123!'
  });
  assert.strictEqual(authState.authenticated, true);
  assert.strictEqual(authState.authMethod, 'BOOTSTRAP');
  assert.strictEqual(authState.needsBootstrap, false);
  assert.strictEqual(authState.user.role, 'Super Admin');
  assert.ok(authState.sessionToken);

  // Second bootstrap attempt must fail cleanly once a passworded user exists
  assert.throws(() => gas.apiBootstrapSuperAdmin({ email: 'hacker@evil.local', password: 'EvilPassword123!' }), /sudah aktif/i);

  // Valid token preserves session via apiGetAuthState(token)
  const resumedAuth = gas.apiGetAuthState(authState.sessionToken);
  assert.strictEqual(resumedAuth.authenticated, true);
  assert.strictEqual(resumedAuth.user.email, 'deployer@company.local');

  // Calling setupDatabase() again must remain idempotent
  const dbRes = gas.setupDatabase();
  assert.strictEqual(dbRes.success, true);
  assert.strictEqual(dbRes.sheets.length, 20, 'Should report all 20 sheets');

  console.log('3. Testing Active Login Portal, Brute-Force Guard, Change Password, Logout & RBAC...');
  const superToken = authState.sessionToken;

  // Creating new user without >= 8 char password must fail
  assert.throws(() => gas.apiSaveUser(superToken, { name: 'NoPw', email: 'nopw@company.local', role: 'Staff', status: 'Active' }), /Password minimal 8 karakter/);

  // Create Admin, Staff, Viewer with passwords + Inactive account + username-style login account
  gas.apiSaveUser(superToken, { name: 'Admin Satu', email: 'admin@company.local', password: 'AdminPass123!', role: 'Admin', status: 'Active' });
  gas.apiSaveUser(superToken, { name: 'Staff Scoped', email: 'staff@company.local', password: 'StaffPass123!', role: 'Staff', status: 'Active', permissionsObj: { scope: 'assigned' } });
  gas.apiSaveUser(superToken, { name: 'Viewer Satu', email: 'viewer@company.local', password: 'ViewerPass123!', role: 'Viewer', status: 'Active' });
  gas.apiSaveUser(superToken, { name: 'Inactive User', email: 'inactive@company.local', password: 'InactivePass123!', role: 'Viewer', status: 'Inactive' });
  gas.apiSaveUser(superToken, { name: 'Demo Operator', email: 'demo.ops', password: 'demo5678!', role: 'Viewer', status: 'Active' });
  const demoOpsLogin = gas.apiLogin('demo.ops', 'demo5678!');
  assert.strictEqual(demoOpsLogin.authenticated, true);
  assert.strictEqual(demoOpsLogin.user.email, 'demo.ops');

  // Verify PASSWORD_HASH is salted hash (not plaintext) and users report HAS_PASSWORD=true
  const savedUsers = gas.apiGetUsers(superToken);
  assert.ok(savedUsers.every(u => u.HAS_PASSWORD === true));

  // Verify login rejections (wrong password, unknown user, inactive account)
  assert.throws(() => gas.apiLogin('admin@company.local', 'WrongPassword!'), /Username\/email atau password salah/);
  assert.throws(() => gas.apiLogin('unknown@company.local', 'AdminPass123!'), /Username\/email atau password salah/);
  assert.throws(() => gas.apiLogin('inactive@company.local', 'InactivePass123!'), /Inactive/);

  // Verify passwordless operator switching privilege escalation is blocked
  assert.throws(() => gas.apiSwitchOperator(superToken, 'admin@company.local'), /dinonaktifkan/i);

  // Verify legitimate logins for each RBAC role
  const adminToken = gas.apiLogin('admin@company.local', 'AdminPass123!').sessionToken;
  const staffToken = gas.apiLogin('staff@company.local', 'StaffPass123!').sessionToken;
  const viewerLoginRes = gas.apiLogin('viewer@company.local', 'ViewerPass123!');
  const viewerToken = viewerLoginRes.sessionToken;
  assert.ok(adminToken && staffToken && viewerToken);
  assert.strictEqual(viewerLoginRes.user.role, 'Viewer');

  // Verify Change Password flow
  assert.throws(() => gas.apiChangePassword(viewerToken, { currentPassword: 'Wrong', newPassword: 'ViewerNewPass123!' }), /salah/i);
  const cpRes = gas.apiChangePassword(viewerToken, { currentPassword: 'ViewerPass123!', newPassword: 'ViewerNewPass123!', confirmPassword: 'ViewerNewPass123!' });
  assert.strictEqual(cpRes.success, true);
  assert.throws(() => gas.apiLogin('viewer@company.local', 'ViewerPass123!'), /Username\/email atau password salah/);
  const viewerToken2 = gas.apiLogin('viewer@company.local', 'ViewerNewPass123!').sessionToken;
  assert.ok(viewerToken2);

  // Verify Logout invalidates session and does NOT re-issue auto-login token
  const outRes = gas.apiLogout(viewerToken2);
  assert.strictEqual(outRes.success, true);
  assert.strictEqual(outRes.authenticated, false);
  assert.strictEqual(outRes.sessionToken, '');
  assert.throws(() => gas.apiGetCustomers(viewerToken2, {}), /Sesi tidak valid/);
  const afterLogoutAuth = gas.apiGetAuthState(viewerToken2);
  assert.strictEqual(afterLogoutAuth.authenticated, false);
  assert.strictEqual(afterLogoutAuth.needsBootstrap, false);

  // RBAC checks
  assert.throws(() => gas.apiAddCustomer(viewerToken, { customerName: 'Test', customerType: 'Corporate' }), /Akses ditolak/);
  assert.throws(() => gas.apiSaveUser(adminToken, { name: 'X', email: 'x@x.com', password: 'Pass123456!', role: 'Viewer' }), /Akses ditolak/);
  assert.throws(() => gas.apiDeleteCustomer(staffToken, 'CUS-0001'), /Akses ditolak/);

  // Verify brute-force lockout after 5 wrong login attempts
  for (let fi = 0; fi < 5; fi++) {
    assert.throws(() => gas.apiLogin('brute@company.local', 'Wrong123!'), /Username\/email atau password salah/);
  }
  assert.throws(() => gas.apiLogin('brute@company.local', 'Wrong123!'), /Terlalu banyak percobaan login/);

  console.log('4. Testing Master Data & Sample Inventory + Management IP Masking...');
  gas.apiSeedSampleInventory(adminToken);
  const viewerInv = gas.apiGetInventoryOverview(viewerToken);
  assert.strictEqual(viewerInv.switches[0].MANAGEMENT_IP, 'Restricted', 'Viewer must not see Management IP');
  const adminInv = gas.apiGetInventoryOverview(adminToken);
  assert.strictEqual(adminInv.switches[0].MANAGEMENT_IP, '10.10.1.10', 'Admin should see Management IP');

  console.log('5. Testing Customer CRUD, Drafts, Duplicates & Validation...');
  // Bad email rejected
  const badEmail = gas.apiAddCustomer(adminToken, { customerName: 'PT Bad Email', customerType: 'Corporate', email: 'not-an-email' });
  assert.strictEqual(badEmail.validationFailed, true);

  // Draft allowed incomplete
  const draftRes = gas.apiAddCustomer(adminToken, { customerName: 'PT Draft Corp', customerType: 'Corporate', saveAsDraft: true });
  assert.strictEqual(draftRes.success, true);
  assert.strictEqual(draftRes.completenessStatus, 'Incomplete');

  // Complete non-local loop customer
  const corpRes = gas.apiAddCustomer(adminToken, {
    customerName: 'PT Maju Jaya',
    companyName: 'PT Maju Jaya Tbk',
    customerType: 'Corporate',
    phone: '081234567890',
    email: 'ops@majujaya.co.id',
    assignedStaff: 'staff@company.local'
  });
  assert.strictEqual(corpRes.success, true);
  assert.strictEqual(corpRes.completenessStatus, 'Complete');

  // Duplicate detection
  const dupRes = gas.apiAddCustomer(adminToken, {
    customerName: 'PT Maju Cabang',
    customerType: 'Corporate',
    phone: '081234567890'
  });
  assert.strictEqual(dupRes.requiresDuplicateConfirm, true);
  assert.strictEqual(dupRes.duplicates.length, 1);

  // Staff scope check: staff@company.local can see PT Maju Jaya (assigned), NOT PT Draft Corp
  const staffList = gas.apiGetCustomers(staffToken, {});
  assert.strictEqual(staffList.total, 1);
  assert.strictEqual(staffList.items[0].CUSTOMER_ID, corpRes.customerId);

  console.log('6. Testing Local Loop Interconnections, VLAN Rules & Port Conflicts...');
  const llCust1 = gas.apiAddCustomer(adminToken, {
    customerName: 'PT Local Loop Satu',
    customerType: 'Local Loop',
    phone: '081299990001'
  });
  // Local Loop without interconnection must be Incomplete
  assert.strictEqual(llCust1.completenessStatus, 'Incomplete');

  const llCust2 = gas.apiAddCustomer(adminToken, {
    customerName: 'PT Local Loop Dua',
    customerType: 'Local Loop',
    phone: '081299990002'
  });

  // Invalid hierarchy (DC-BETA with RCK-0001 which belongs to DC-ALPHA)
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust1.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'Access',
    vlanId: '210'
  }), /tidak berada di Data Center/);

  // Reserved VLAN 1 blocked
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust1.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'Access',
    vlanId: '1'
  }), /dicadangkan/);

  // Hybrid on SW-0003 (SUPPORTS_HYBRID = false) blocked
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust1.customerId,
    dataCenterId: 'DC-GAMMA',
    rackId: 'RCK-0003',
    switchId: 'SW-0003',
    portId: 'PRT-0004',
    vlanMode: 'Hybrid',
    vlanId: '410',
    allowedVlans: '410'
  }), /Hybrid tidak diizinkan/);

  // Valid Access connection on shared port PRT-0001 with VLAN 210
  const con1 = gas.apiAddInterconnection(adminToken, {
    customerId: llCust1.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'Access',
    vlanId: '210'
  });
  assert.strictEqual(con1.success, true);

  // Now llCust1 must be Complete and its open issue resolved!
  const ll1Detail = gas.apiGetCustomerDetail(adminToken, llCust1.customerId);
  assert.strictEqual(ll1Detail.customer.COMPLETENESS_STATUS, 'Complete');
  assert.ok(ll1Detail.interconnections[0].KETERANGAN_DATA_CENTER.includes('DC-ALPHA / RACK-A-01 / SW-ALPHA-CORE-01 / Ethernet1/24 / VLAN 210 / Access'));

  // Shared port conflict with VLAN 210 in range must be blocked
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'Trunk',
    allowedVlans: '205-215'
  }), /Konflik VLAN/);

  // Non-overlapping VLAN 211 on same shared port succeeds!
  const con2 = gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'Access',
    vlanId: '211'
  });
  assert.strictEqual(con2.success, true);

  // Dedicated port PRT-0002 accepts 1 customer and blocks 2nd
  gas.apiAddInterconnection(adminToken, {
    customerId: llCust1.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0002',
    vlanMode: 'Access',
    vlanId: '210'
  });
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0002',
    vlanMode: 'Access',
    vlanId: '211'
  }), /Dedicated/);

  // QinQ VLAN Mode tests (SW-0002 / Shared PRT-0003)
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0002',
    switchId: 'SW-0002',
    portId: 'PRT-0003',
    vlanMode: 'QinQ',
    vlanId: '',
    allowedVlans: '100'
  }), /S-VLAN.*wajib/);

  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0002',
    switchId: 'SW-0002',
    portId: 'PRT-0003',
    vlanMode: 'QinQ',
    vlanId: '310',
    allowedVlans: '5000'
  }), /C-VLAN/);

  const qinq1 = gas.apiAddInterconnection(adminToken, {
    customerId: corpRes.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0002',
    switchId: 'SW-0002',
    portId: 'PRT-0003',
    vlanMode: 'QinQ',
    vlanId: '310',
    allowedVlans: '100-110'
  });
  assert.strictEqual(qinq1.success, true);

  const qinqRows = gas.apiGetInterconnections(adminToken, { vlanMode: 'QinQ' });
  assert.strictEqual(qinqRows.length, 1);
  assert.ok(qinqRows[0].KETERANGAN_DATA_CENTER.includes('S-VLAN 310 / C-VLAN 100-110 / QinQ'));

  // Same S-VLAN 310 on shared PRT-0003 must conflict even with different C-VLAN
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0002',
    switchId: 'SW-0002',
    portId: 'PRT-0003',
    vlanMode: 'QinQ',
    vlanId: '310',
    allowedVlans: '200'
  }), /Konflik VLAN/);

  // Different S-VLAN 311 with overlapping inner C-VLAN 100-110 succeeds on same shared port
  gas.apiSaveVlanPolicy(adminToken, { switchId: 'SW-0002', vlanId: '311', vlanName: 'BETA-QINQ-311', modeAllowed: 'QinQ', status: 'Active' });
  const qinq2 = gas.apiAddInterconnection(adminToken, {
    customerId: llCust2.customerId,
    dataCenterId: 'DC-BETA',
    rackId: 'RCK-0002',
    switchId: 'SW-0002',
    portId: 'PRT-0003',
    vlanMode: 'QinQ',
    vlanId: '311',
    allowedVlans: '100-110'
  });
  assert.strictEqual(qinq2.success, true);

  // Verify VLP-0002 (Access,Trunk only on VLAN 211) blocks QinQ on VLAN 211
  assert.throws(() => gas.apiAddInterconnection(adminToken, {
    customerId: corpRes.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: 'SW-0001',
    portId: 'PRT-0001',
    vlanMode: 'QinQ',
    vlanId: '211',
    allowedVlans: '100'
  }), /hanya diizinkan untuk mode/);

  console.log('7. Testing Type Change Confirmation & History Preservation...');
  const typeChangePrompt = gas.apiUpdateCustomer(adminToken, llCust1.customerId, { customerType: 'Corporate' });
  assert.strictEqual(typeChangePrompt.requiresTypeChangeConfirm, true);
  const typeChangeOk = gas.apiUpdateCustomer(adminToken, llCust1.customerId, { customerType: 'Corporate', confirmTypeChange: true });
  assert.strictEqual(typeChangeOk.success, true);
  const afterTypeChange = gas.apiGetCustomerDetail(adminToken, llCust1.customerId);
  assert.strictEqual(afterTypeChange.interconnections.length, 2, 'Interconnection history must be preserved!');

  console.log('8. Testing Periodic Validation, Deduplication, Needs Review, Interactions, CSV Import/Export...');
  const valRun1 = gas.runPeriodicValidation();
  const notifCountAfterRun1 = gas.apiGetNotifications(adminToken, false).length;
  gas.runPeriodicValidation();
  const notifCountAfterRun2 = gas.apiGetNotifications(adminToken, false).length;
  assert.strictEqual(notifCountAfterRun2, notifCountAfterRun1, 'Notifications must be deduplicated across periodic scans');

  // Needs Review flag & resolve
  const nr = gas.apiFlagCustomerNeedsReview(adminToken, corpRes.customerId, 'Cek ulang alamat');
  assert.strictEqual(gas.apiGetCustomerDetail(adminToken, corpRes.customerId).customer.COMPLETENESS_STATUS, 'Needs Review');
  gas.apiResolveIssue(adminToken, nr.issueId, 'Alamat sudah valid');
  assert.strictEqual(gas.apiGetCustomerDetail(adminToken, corpRes.customerId).customer.COMPLETENESS_STATUS, 'Complete');

  // Interactions
  gas.apiSaveInteraction(staffToken, { customerId: corpRes.customerId, channel: 'Phone', summary: 'Follow up kontrak' });
  assert.strictEqual(gas.apiGetCustomerDetail(staffToken, corpRes.customerId).interactions.length, 1);

  // CSV Import & Export
  const csvSample = 'CUSTOMER_NAME,CUSTOMER_TYPE,PHONE,EMAIL\nPT Import Baru,Enterprise,081311112222,imp@baru.co.id\nPT Invalid Email,Corporate,0813,bad-email';
  const prev = gas.apiPreviewCustomerImport(adminToken, csvSample);
  assert.strictEqual(prev.readyCount, 1);
  assert.strictEqual(prev.invalidCount, 1);
  const comm = gas.apiCommitCustomerImport(adminToken, csvSample, true);
  assert.strictEqual(comm.importedCount, 1);
  assert.strictEqual(comm.skippedCount, 1);

  const exp = gas.apiExportReportCsv(adminToken, 'interconnections', {});
  assert.ok(exp.csvContent.includes('SW-ALPHA-CORE-01'));

  // Impact check on deactivating Data Center & cascading invalidation
  const dcImpact = gas.apiSaveDataCenter(adminToken, { dcId: 'DC-ALPHA', dcCode: 'DC-ALPHA', dcName: 'Data Center Alpha', status: 'Inactive' });
  assert.strictEqual(dcImpact.requiresConfirmation, true);
  gas.apiSaveDataCenter(adminToken, { dcId: 'DC-ALPHA', dcCode: 'DC-ALPHA', dcName: 'Data Center Alpha', status: 'Inactive', confirmImpact: true });
  assert.strictEqual(gas.apiGetCustomerDetail(adminToken, llCust2.customerId).customer.COMPLETENESS_STATUS, 'Invalid');

  // Permanent Delete by Super Admin
  assert.throws(() => gas.apiPermanentDeleteCustomer(adminToken, draftRes.customerId, 'DELETE ' + draftRes.customerId, 'Cleanup'), /Akses ditolak/);
  assert.throws(() => gas.apiPermanentDeleteCustomer(superToken, draftRes.customerId, 'WRONG', 'Cleanup'), /Konfirmasi tidak cocok/);
  const permRes = gas.apiPermanentDeleteCustomer(superToken, draftRes.customerId, 'DELETE ' + draftRes.customerId, 'Test data cleanup');
  assert.strictEqual(permRes.success, true);

  console.log('9. Testing Email Digest & Audit Logs...');
  gas.apiSaveSystemSettings(superToken, [
    { key: 'EMAIL_DIGEST_ENABLED', value: 'true' },
    { key: 'EMAIL_DIGEST_RECIPIENTS', value: 'noc@company.local' }
  ]);
  const digestRes = gas.sendDailyEmailDigest();
  assert.strictEqual(digestRes.success, true);
  assert.strictEqual(gas._getSentEmails().length, 1);

  const auditRes = gas.apiGetAuditLogs(adminToken, { page: 1, pageSize: 20 });
  assert.ok(auditRes.total > 10);

  console.log('10. Testing Multi-Sheet Two-Way Sync (CIFO, SIMAYA, FORTIVA, ~80 Cols, Formulas, onEdit)...');
  const syncGas = createGasSandbox();
  const ssSync = syncGas._getSpreadsheet();
  const cifoHeaders = [
    'ID Pelanggan', 'Nama Sales', 'Customer Care', 'Bulan', 'Tahun', 'No FB', 'Brand', 'Kode',
    'Ceklis ERP', 'Ceklis Loyalty', 'PERUSAHAAN', 'CUSTOMER ID', 'FB ERP', 'CID ERP', 'SID ERP',
    'SITE ID', 'Site ID Lama', 'Segmen', 'Segmen Tes', 'Layanan', 'Bandwidth',
    'Penyesuaian Jaringan & Billing', 'Site', 'Layanan', 'Nama by Teknis', 'Site by OLT',
    'SN ONU', 'Layanan by Teknis', 'IP Address', 'IP Address Tambahan', 'Cabang',
    'Tanggal Input', 'Tanggal Masuk', 'Tanggal Keluar', 'Tanggal sekarang', 'Jatuh Tempo',
    'Status Berlangganan', 'Tanggal Berhenti Berlangganan', 'BA Dismantle', 'Alasan Berhenti Berlangganan',
    'Harga sebelum PPN', 'Pajak', 'Harga Setelah PPN', 'Biaya Registrasi', 'Kontrak', 'Nama PIC',
    'E-Mail Pelanggan', 'Jabatan', 'No HP', 'No Telepon', 'PIC Keuangan', 'No Hp \n PIC Keuangan',
    'Email PIC Keuangan', 'PIC Teknis', 'No HP PIC Teknis', 'email PIC Teknis', 'NO KTP Pelanggan',
    'NPWP Pelanggan', 'Grade', 'Alamat \n Invoice', 'Alamat Pemasangan', 'Tahun Kontrak',
    'status kontrak', 'BAA', 'Link', 'BAI', 'BA UPGRADE / DOWNGRADE', 'PKS', 'KBI', 'FB KONTRAK',
    'OTA', 'Localloop', 'Co Location', 'compliment', 'Public area', 'Keterangan Kontrak',
    'Keterangan', 'Dokumen', 'Status Penarikan', 'Detail Perangkat'
  ];

  // Pre-seed CIFO (row 1 header, row 2 customer with formula in Pajak col 42 & dual Layanan)
  const cifoSheet = ssSync.insertSheet('CIFO');
  const cifoRow = new Array(cifoHeaders.length).fill('');
  cifoRow[0] = 'CIFO-001';
  cifoRow[1] = 'Sales Budi';
  cifoRow[6] = 'CIFO';
  cifoRow[8] = true;
  cifoRow[10] = 'PT Alpha Indo';
  cifoRow[13] = 'CID-8899';
  cifoRow[17] = 'Enterprise';
  cifoRow[19] = 'Metro-E 1G';        // Layanan (#1)
  cifoRow[20] = '100 Mbps';
  cifoRow[22] = 'Site Sudirman';
  cifoRow[23] = 'FO Dedicated';      // Layanan (#2 -> LAYANAN_SITE)
  cifoRow[26] = 'ZTEG123456';
  cifoRow[28] = '203.0.113.30';
  cifoRow[30] = 'Jakarta';
  cifoRow[32] = new Date(Date.UTC(2026, 0, 15));
  cifoRow[36] = 'Aktif';
  cifoRow[40] = 1000000;
  cifoRow[41] = 110000;              // Evaluated value from formula '=1000000*0.11'
  cifoRow[42] = 1110000;
  cifoRow[45] = 'Pak Hendra';
  cifoRow[46] = 'hendra@alpha.co.id';
  cifoRow[48] = '0812000111';
  cifoRow[51] = '0812999888';        // No Hp \n PIC Keuangan
  cifoRow[59] = 'Jl. Invoice 1';     // Alamat \n Invoice
  cifoRow[60] = 'Jl. Sudirman Kav 10';
  cifoRow[62] = 'Aktif';
  cifoRow[71] = 'Ya';                // Localloop
  cifoSheet.getRange(1, 1, 2, cifoHeaders.length).setValues([cifoHeaders, cifoRow]);
  cifoSheet._formulas[1] = new Array(cifoHeaders.length).fill('');
  cifoSheet._formulas[1][41] = '=AO2*0.11';

  // Pre-seed SIMAYA (banner row 1, header on row 2 -> tests dynamic header row detection)
  const simayaSheet = ssSync.insertSheet('SIMAYA');
  const simayaHeader = ['ID Pelanggan', 'PERUSAHAAN', 'Brand', 'Segmen', 'Layanan', 'Bandwidth', 'Cabang', 'No HP', 'E-Mail Pelanggan', 'Status Berlangganan'];
  simayaSheet.getRange(1, 1, 3, simayaHeader.length).setValues([
    ['REKAP PELANGGAN SIMAYA 2026', '', '', '', '', '', '', '', '', ''],
    simayaHeader,
    ['SIM-009', 'CV Simaya Karya', 'SIMAYA', 'Corporate', 'Dedicated 50M', '50 Mbps', 'Bandung', '0813555000', 'it@simaya.id', 'Aktif']
  ]);

  // Pre-seed FORTIVA (row 1 header, row 2 customer)
  const fortivaSheet = ssSync.insertSheet('FORTIVA');
  fortivaSheet.getRange(1, 1, 2, simayaHeader.length).setValues([
    simayaHeader,
    ['FTV-007', 'PT Fortiva Solusi', 'FORTIVA', 'ISP', 'IX + IIX', '200 Mbps', 'Surabaya', '081777888999', 'noc@fortiva.net', 'Prospect']
  ]);

  // Opening Web App on blank MASTER_PELANGGAN triggers initial schema creation + auto-sync of CIFO/SIMAYA/FORTIVA; bootstrap activates Super Admin session!
  const syncAuth = bootstrapSuperAdminForTest(syncGas);
  assert.strictEqual(syncAuth.authenticated, true);
  assert.strictEqual(syncAuth.sheetGroups.length, 6, 'apiGetAuthState/bootstrap should expose 6 field groups');
  assert.ok(syncAuth.sheetSchema.length >= 75, 'apiGetAuthState/bootstrap should expose full ~80-column schema');
  const syncToken = syncAuth.sessionToken;

  const syncStatus = syncGas.apiGetSyncStatus(syncToken);
  assert.strictEqual(syncStatus.counts.CIFO, 1);
  assert.strictEqual(syncStatus.counts.SIMAYA, 1);
  assert.strictEqual(syncStatus.counts.FORTIVA, 1);
  assert.strictEqual(syncStatus.counts.TOTAL, 3);

  // Verify source filters and deep search across sheet fields (CID ERP, IP Address, SN ONU)
  const byCifo = syncGas.apiGetCustomers(syncToken, { sourceSheet: 'CIFO', page: 1, pageSize: 20 });
  assert.strictEqual(byCifo.total, 1);
  assert.strictEqual(byCifo.items[0].CUSTOMER_TYPE, 'Local Loop');
  assert.strictEqual(byCifo.items[0].CID_ERP, undefined);
  assert.strictEqual(byCifo.items[0].IP_ADDRESS, '203.0.113.30');

  const deepSearch = syncGas.apiGetCustomers(syncToken, { search: 'CID-8899', page: 1, pageSize: 20 });
  assert.strictEqual(deepSearch.total, 1, 'Search must match CID ERP inside EXTENDED_FIELDS_JSON');

  // Verify duplicate Layanan column #1 vs #2 disambiguation + wrapped header values + Rupiah currency formatting
  const cifoCustId = byCifo.items[0].CUSTOMER_ID;
  const cifoDetail = syncGas.apiGetCustomerDetail(syncToken, cifoCustId);
  assert.strictEqual(cifoDetail.extendedFields.LAYANAN, 'Metro-E 1G');
  assert.strictEqual(cifoDetail.extendedFields.LAYANAN_SITE, 'FO Dedicated');
  assert.strictEqual(cifoDetail.extendedFields.NO_HP_PIC_KEUANGAN, '0812999888');
  assert.strictEqual(cifoDetail.extendedFields.ALAMAT_INVOICE, 'Jl. Invoice 1');
  assert.strictEqual(cifoDetail.extendedFields.TANGGAL_MASUK, '2026-01-15');
  assert.strictEqual(cifoDetail.extendedFields.HARGA_SEBELUM_PPN, 'Rp 1.000.000');
  assert.strictEqual(cifoDetail.extendedFields.PAJAK, 'Rp 110.000');
  assert.strictEqual(cifoDetail.extendedFields.HARGA_SETELAH_PPN, 'Rp 1.110.000');
  assert.strictEqual(cifoDetail.customer.MRR_AFTER_TAX, 'Rp 1.110.000');
  assert.strictEqual(syncGas.formatRupiah_('IDR 250.000,-'), 'Rp 250.000');
  assert.strictEqual(syncGas.formatRupiah_('11%'), '11%');

  // Edit via Web App -> pushes back numeric value to CIFO while preserving formula in Pajak cell col 42!
  const updCifo = syncGas.apiUpdateCustomer(syncToken, cifoCustId, {
    customerName: 'PT Alpha Indo Tbk',
    companyName: 'PT Alpha Indo Tbk',
    customerType: 'Local Loop',
    status: 'Active',
    phone: '0812000111',
    email: 'hendra@alpha.co.id',
    serviceType: 'Metro-E 2G',
    sourceSheet: 'CIFO',
    extendedFields: Object.assign({}, cifoDetail.extendedFields, {
      LAYANAN: 'Metro-E 2G',
      LAYANAN_SITE: 'FO Dual-Home',
      BANDWIDTH: '200 Mbps',
      NO_HP_PIC_KEUANGAN: '0812999777',
      HARGA_SEBELUM_PPN: '2000000',
      BIAYA_REGISTRASI: 'IDR 250000'
    })
  });
  assert.strictEqual(updCifo.success, true);
  assert.strictEqual(cifoSheet.getRange(2, 20, 1, 1).getValues()[0][0], 'Metro-E 2G');
  assert.strictEqual(cifoSheet.getRange(2, 24, 1, 1).getValues()[0][0], 'FO Dual-Home');
  assert.strictEqual(cifoSheet.getRange(2, 21, 1, 1).getValues()[0][0], '200 Mbps');
  assert.strictEqual(cifoSheet.getRange(2, 41, 1, 1).getValues()[0][0], 2000000);
  assert.strictEqual(cifoSheet.getRange(2, 44, 1, 1).getValues()[0][0], 250000);
  assert.strictEqual(cifoSheet.getRange(2, 52, 1, 1).getValues()[0][0], '0812999777');
  assert.strictEqual(cifoSheet._formulas[1][41], '=AO2*0.11', 'Formula cell on source sheet must be preserved!');

  // Create new customer targeting FORTIVA -> appends new row to FORTIVA sheet
  const newFortiva = syncGas.apiAddCustomer(syncToken, {
    customerName: 'PT Baru Fortiva',
    companyName: 'PT Baru Fortiva',
    customerType: 'Enterprise',
    status: 'Active',
    phone: '081888111222',
    email: 'halo@barufortiva.id',
    serviceType: 'Metro-E',
    sourceSheet: 'FORTIVA',
    extendedFields: { ID_PELANGGAN: 'FTV-999', BANDWIDTH: '500 Mbps', CABANG: 'Surabaya' }
  });
  assert.strictEqual(newFortiva.success, true);
  assert.strictEqual(fortivaSheet.getLastRow(), 3, 'New FORTIVA customer should append row 3 on FORTIVA sheet');
  assert.strictEqual(fortivaSheet.getRange(3, 1, 1, 2).getValues()[0][0], 'FTV-999');

  // Direct Spreadsheet Edit -> onSpreadsheetEdit syncs SIMAYA row 3 change into MASTER_PELANGGAN
  simayaSheet.getRange(3, 6, 1, 1).setValues([['150 Mbps']]);
  syncGas.onSpreadsheetEdit({
    range: simayaSheet.getRange(3, 6, 1, 1),
    user: { getEmail: () => 'editor@company.local' }
  });
  const simayaCust = syncGas.apiGetCustomers(syncToken, { sourceSheet: 'SIMAYA', page: 1, pageSize: 10 }).items[0];
  assert.strictEqual(simayaCust.BANDWIDTH, '150 Mbps', 'onEdit on SIMAYA must sync immediately into MASTER_PELANGGAN');

  // Direct edit in MASTER_PELANGGAN -> onSpreadsheetEdit pushes back to CIFO
  const masterSheet = ssSync.getSheetByName('MASTER_PELANGGAN');
  const masterHeaders = masterSheet.getRange(1, 1, 1, masterSheet.getLastColumn()).getValues()[0];
  const bwCol = masterHeaders.indexOf('BANDWIDTH') + 1;
  const masterRows = masterSheet.getDataRange().getValues();
  const cifoMasterRowNum = masterRows.findIndex((r, idx) => idx > 0 && r[0] === cifoCustId) + 1;
  masterSheet.getRange(cifoMasterRowNum, bwCol, 1, 1).setValues([['300 Mbps']]);
  syncGas.onSpreadsheetEdit({
    range: masterSheet.getRange(cifoMasterRowNum, bwCol, 1, 1),
    user: { getEmail: () => 'admin@portal.local' }
  });
  assert.strictEqual(cifoSheet.getRange(2, 21, 1, 1).getValues()[0][0], '300 Mbps', 'Direct MASTER_PELANGGAN edit must push back to CIFO');

  // Install triggers check (includes onSpreadsheetEdit & runPeriodicSheetSync)
  const trigRes = syncGas.apiInstallScheduledTriggers(syncToken);
  assert.strictEqual(trigRes.success, true);
  assert.strictEqual(syncGas.apiGetSyncStatus(syncToken).triggersActive, true);

  // Seed sample DC/Rack/Switch/Port/VLAN on syncGas and test DC/Switch/Port/VLAN/Mode selection for non-Local Loop & synced customers
  syncGas.apiSeedSampleInventory(syncToken);
  const custOptsAll = syncGas.apiGetLocalLoopCustomerOptions(syncToken);
  assert.ok(custOptsAll.some(c => c.CUSTOMER_TYPE !== 'Local Loop'), 'Dropdown options must include non-Local Loop customers');

  // Inline interconnection on non-Local Loop create (FORTIVA Enterprise customer with Trunk VLAN)
  const ftvInline = syncGas.apiAddCustomer(syncToken, {
    customerName: 'PT Fortiva Trunk',
    companyName: 'PT Fortiva Trunk',
    customerType: 'Enterprise',
    status: 'Active',
    phone: '081888999000',
    email: 'trunk@fortiva.id',
    serviceType: 'Dedicated',
    sourceSheet: 'FORTIVA',
    extendedFields: { ID_PELANGGAN: 'FTV-TRK-01', CABANG: 'Surabaya' },
    interconnections: [{
      dataCenterId: 'DC-ALPHA',
      rackId: 'RCK-0001',
      switchId: 'SW-0001',
      portId: 'PRT-0001',
      vlanMode: 'Trunk',
      allowedVlans: '210-211',
      status: 'Active'
    }]
  });
  assert.strictEqual(ftvInline.success, true);
  assert.strictEqual(ftvInline.completenessStatus, 'Complete');
  const ftvDetail = syncGas.apiGetCustomerDetail(syncToken, ftvInline.customerId);
  assert.strictEqual(ftvDetail.interconnections.length, 1);
  assert.strictEqual(ftvDetail.interconnections[0].VLAN_MODE, 'Trunk');

  // Inline update of existing interconnection via apiUpdateCustomer (changing Trunk -> Access VLAN 210 on SIMAYA Corporate)
  const ftvConnId = ftvDetail.interconnections[0].INTERCONNECTION_ID;
  const updConnInline = syncGas.apiUpdateCustomer(syncToken, ftvInline.customerId, {
    customerName: 'PT Fortiva Trunk Updated',
    customerType: 'Enterprise',
    status: 'Active',
    phone: '081888999000',
    email: 'trunk@fortiva.id',
    sourceSheet: 'FORTIVA',
    interconnections: [{
      connectionId: ftvConnId,
      dataCenterId: 'DC-ALPHA',
      rackId: 'RCK-0001',
      switchId: 'SW-0001',
      portId: 'PRT-0001',
      vlanMode: 'Access',
      vlanId: '210',
      allowedVlans: '',
      status: 'Active'
    }]
  });
  assert.strictEqual(updConnInline.success, true);
  const bySwitchSearch = syncGas.apiGetCustomers(syncToken, { search: 'SW-ALPHA-CORE-01', page: 1, pageSize: 20 });
  assert.strictEqual(bySwitchSearch.total, 1, 'Search must match Switch hostname from active interconnection');
  assert.ok(bySwitchSearch.items[0].INTERCONNECTION_SUMMARY.includes('VLAN 210 / Access'));

  // Full-column CSV export for CIFO expands ~80 schema columns cleanly + INTERCONNECTION_SUMMARY + Rupiah currency format
  const csvCifo = syncGas.apiExportReportCsv(syncToken, 'customers', { sourceSheet: 'CIFO' });
  assert.strictEqual(csvCifo.rowCount, 1);
  assert.ok(csvCifo.csvContent.includes('INTERCONNECTION_SUMMARY'));
  assert.ok(csvCifo.csvContent.includes('CID ERP'));
  assert.ok(csvCifo.csvContent.includes('Layanan (Site)'));
  assert.ok(csvCifo.csvContent.includes('Rp 2.000.000'));
  assert.ok(csvCifo.csvContent.includes('Rp 250.000'));
  assert.ok(csvCifo.csvContent.includes('Rp 1.110.000'));
  assert.ok(csvCifo.csvContent.includes('FO Dual-Home'));
  assert.ok(csvCifo.csvContent.includes('0812999777'));

  console.log('11. Testing Multi-Site Bundling Import, DB Matching, Site CRUD, Churn/Terminate & Reconciliation...');
  // Add an existing dummy customer matching PT Demo MultiSite Alpha before reconciling
  const existingAlpha = syncGas.apiAddCustomer(syncToken, {
    customerName: 'PT Demo MultiSite Alpha',
    companyName: 'PT Demo MultiSite Alpha',
    customerType: 'Local Loop',
    status: 'Active',
    phone: '02288899900',
    email: 'noc@demo-alpha.example',
    serviceType: 'Localloop Metro E',
    sourceSheet: 'CIFO',
    ignoreDuplicateWarning: true,
    allowMissingInterconnection: true,
    saveAsDraft: true,
    extendedFields: { ID_PELANGGAN: 'DM-AL-01', NO_FB: 'FB-DM/0126/001', HARGA_SETELAH_PPN: '5328000' }
  });
  assert.strictEqual(existingAlpha.success, true);

  const bndRes1 = syncGas.apiSyncAndReconcileBundling(syncToken, { mode: 'seed', createMissingParents: true });
  assert.strictEqual(bndRes1.success, true);
  assert.strictEqual(bndRes1.totalProcessed, 22);
  assert.strictEqual(bndRes1.totalClients, 4);
  assert.strictEqual(bndRes1.inserted, 22);
  assert.ok(bndRes1.matchedCustomers >= 1, 'Existing dummy parent customer must match database');

  // Re-running seed must be idempotent (zero duplicate inserts)
  const bndRes2 = syncGas.apiSyncAndReconcileBundling(syncToken, { mode: 'seed', createMissingParents: true });
  assert.strictEqual(bndRes2.inserted, 0);

  // Inspect matched Alpha sites & site stats
  const alphaDetail = syncGas.apiGetCustomerDetail(syncToken, existingAlpha.customerId);
  assert.strictEqual(alphaDetail.siteStats.total, 12);
  assert.strictEqual(alphaDetail.siteStats.active, 12);
  assert.strictEqual(alphaDetail.sites[0].MATCH_STATUS, 'Matched');
  assert.ok(alphaDetail.sites[0].PRICE_EXC_PPN.startsWith('Rp '));

  // Verify inactive summary row + 3 active branches on PT Demo Retail Bersama
  const reconInit = syncGas.apiGetReconciliationOverview(syncToken, { clientMode: 'bundling' });
  const demoRetail = reconInit.clients.find(c => /Demo Retail Bersama/i.test(c.COMPANY_NAME));
  assert.ok(demoRetail, 'Dummy Retail client should appear in reconciliation');
  assert.strictEqual(demoRetail.SITE_TOTAL, 4);
  assert.strictEqual(demoRetail.SITE_ACTIVE, 3);
  assert.strictEqual(demoRetail.SITE_ACTIVE_MRR, 'Rp 3.000.000');

  // Add new site, change statuses (Churn / Terminate), and delete a site on Demo Alpha
  const addSiteRes = syncGas.apiSaveCustomerSite(syncToken, {
    customerId: existingAlpha.customerId,
    siteName: 'Site Tambahan Demo South',
    siteStatus: 'Active',
    noFb: 'FB-DM/1126/099',
    bandwidth: '200 Mbps',
    serviceName: 'Localloop Metro E',
    priceExcPpn: '750000'
  });
  assert.strictEqual(addSiteRes.success, true);
  assert.strictEqual(syncGas.apiGetCustomerSites(syncToken, existingAlpha.customerId).siteStats.total, 13);

  syncGas.apiUpdateSiteStatus(syncToken, alphaDetail.sites[0].SITE_RECORD_ID, 'Churn', 'Selesai masa kontrak cabang');
  syncGas.apiUpdateSiteStatus(syncToken, alphaDetail.sites[1].SITE_RECORD_ID, 'Terminate', 'Tutup cabang');

  const afterStatus = syncGas.apiGetCustomerSites(syncToken, existingAlpha.customerId);
  assert.strictEqual(afterStatus.siteStats.active, 11);
  assert.strictEqual(afterStatus.siteStats.churn, 1);
  assert.strictEqual(afterStatus.siteStats.terminate, 1);

  const reconAlpha = syncGas.apiGetReconciliationOverview(syncToken, { search: 'MultiSite Alpha', clientMode: 'bundling' });
  assert.strictEqual(reconAlpha.clients[0].RECON_STATUS, 'Partial Churn / Terminate');

  // Remove/reduce the manually added site
  const delSiteRes = syncGas.apiDeleteCustomerSite(syncToken, addSiteRes.siteRecordId);
  assert.strictEqual(delSiteRes.success, true);
  assert.strictEqual(syncGas.apiGetCustomerSites(syncToken, existingAlpha.customerId).siteStats.total, 12);

  // Add Client with optional parentCustomerId (attaches directly as a Bundling Site without creating duplicate customer)
  assert.strictEqual(syncGas.formatDateIsoLocal_('2026-01-21T17:00:00.000Z'), '2026-01-22');
  const childViaAddClient = syncGas.apiAddCustomer(syncToken, {
    parentCustomerId: existingAlpha.customerId,
    customerName: 'Cabang Demo Alpha Timur',
    customerType: 'Local Loop',
    siteName: 'Site Timur Baru',
    siteStatus: 'Active',
    serviceType: 'Localloop Metro E',
    address: 'Jl. Simulasi Timur No 88',
    extendedFields: {
      NO_FB: 'FB-DM/1126/101',
      BANDWIDTH: '150 Mbps',
      HARGA_SEBELUM_PPN: '650000',
      TANGGAL_MASUK: '2026-11-16'
    }
  });
  assert.strictEqual(childViaAddClient.success, true);
  assert.strictEqual(childViaAddClient.attachedToParent, true);
  assert.strictEqual(childViaAddClient.customerId, existingAlpha.customerId);
  assert.strictEqual(syncGas.apiGetCustomerSites(syncToken, existingAlpha.customerId).siteStats.total, 13);

  // Import extra CSV bundling tab and verify Customer List bundlingOnly filter & exports
  const extraCsv = 'No,NO FB,PERUSAHAAN,Customer Id,Site ,Bandwith,Nama Layanan,Harga Exc PPn\n1,FB/1126/888,PT Contoh MultiSite,CID-MS-1,Cabang Jakarta,100 Mbps,Metro-E,1500000\n2,FB/1126/889,PT Contoh MultiSite,CID-MS-1,Cabang Bandung,100 Mbps,Metro-E,1250000';
  const csvImpRes = syncGas.apiSyncAndReconcileBundling(syncToken, { mode: 'csv', csvText: extraCsv, sourceTab: 'CF-CONTOH-MS', sourceSheet: 'CIFO', createMissingParents: true });
  assert.strictEqual(csvImpRes.inserted, 2);
  const bndCustPage = syncGas.apiGetCustomers(syncToken, { bundlingOnly: true, page: 1, pageSize: 100 });
  assert.ok(bndCustPage.items.some(x => x.CUSTOMER_NAME === 'PT Contoh MultiSite' && x.SITE_TOTAL === 2 && x.SITE_ACTIVE_MRR === 'Rp 2.750.000'));

  const reconCsvExp = syncGas.apiExportReportCsv(syncToken, 'reconciliation', { clientMode: 'bundling' });
  // 4 dummy seed parents + 1 custom CSV import = 5 reconciled parents
  assert.ok(reconCsvExp.rowCount >= 5, 'Expected >= 5 reconciled bundling companies, got ' + reconCsvExp.rowCount);
  assert.ok(reconCsvExp.csvContent.includes('SITE_ACTIVE_MRR'));
  const siteCsvExp = syncGas.apiExportReportCsv(syncToken, 'sites', { siteStatus: 'Churn' });
  assert.strictEqual(siteCsvExp.rowCount, 1);
  assert.ok(siteCsvExp.csvContent.includes('Churn'));

  console.log('12. Testing Complete Workbook Export to Excel (.xlsx) with Native Charts & RBAC...');
  function unzipAndVerifyXlsx(base64Str) {
    const zipBuf = Buffer.from(base64Str, 'base64');
    // Locate EOCD signature 0x06054b50 near end
    let eocdPos = -1;
    for (let p = zipBuf.length - 22; p >= Math.max(0, zipBuf.length - 1024); p--) {
      if (zipBuf.readUInt32LE(p) === 0x06054b50) { eocdPos = p; break; }
    }
    assert.ok(eocdPos !== -1, 'Valid ZIP EOCD header must exist');
    const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
    const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
    let pos = cdOffset;
    const files = {};
    for (let i = 0; i < totalEntries; i++) {
      assert.strictEqual(zipBuf.readUInt32LE(pos), 0x02014b50, 'Valid Central Directory signature');
      const method = zipBuf.readUInt16LE(pos + 10);
      const expectedCrc = zipBuf.readUInt32LE(pos + 16);
      const compSize = zipBuf.readUInt32LE(pos + 20);
      const nameLen = zipBuf.readUInt16LE(pos + 28);
      const extraLen = zipBuf.readUInt16LE(pos + 30);
      const commentLen = zipBuf.readUInt16LE(pos + 32);
      const lfhOffset = zipBuf.readUInt32LE(pos + 42);
      const fileName = zipBuf.toString('utf8', pos + 46, pos + 46 + nameLen);
      assert.strictEqual(zipBuf.readUInt32LE(lfhOffset), 0x04034b50, 'Valid Local File Header signature for ' + fileName);
      const lfhNameLen = zipBuf.readUInt16LE(lfhOffset + 26);
      const lfhExtraLen = zipBuf.readUInt16LE(lfhOffset + 28);
      const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
      const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
      const rawBuf = method === 8 ? zlib.inflateRawSync(compSlice) : compSlice;
      assert.strictEqual(syncGas.crc32Uint8_(rawBuf), expectedCrc, 'CRC-32 mismatch for ' + fileName);
      files[fileName] = rawBuf.toString('utf8');
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  // Admin/Super Admin Complete Excel Export on syncGas (full multi-sheet + 211+ sites + connections + DC inventory)
  const excelRes = syncGas.apiExportCompleteExcel(syncToken);
  assert.strictEqual(excelRes.success, true);
  assert.ok(excelRes.filename.endsWith('.xlsx'));
  assert.strictEqual(excelRes.sheetCount, 10, 'Super Admin export should include all 10 worksheets including Audit Logs');
  assert.strictEqual(excelRes.chartCount, 8, 'Export should include 8 native Excel charts');
  assert.ok(excelRes.counts.customers >= 6);
  assert.ok(excelRes.counts.sites >= 22);

  const xlsxFiles = unzipAndVerifyXlsx(excelRes.base64Content);
  assert.ok(xlsxFiles['[Content_Types].xml']);
  assert.ok(xlsxFiles['_rels/.rels']);
  assert.ok(xlsxFiles['xl/workbook.xml']);
  assert.ok(xlsxFiles['xl/_rels/workbook.xml.rels']);
  assert.ok(xlsxFiles['xl/styles.xml'].includes('&quot;Rp&quot; #,##0'));
  assert.ok(xlsxFiles['xl/sharedStrings.xml']);
  assert.ok(xlsxFiles['xl/drawings/drawing1.xml']);
  assert.ok(xlsxFiles['xl/drawings/_rels/drawing1.xml.rels']);
  assert.ok(xlsxFiles['xl/worksheets/_rels/sheet1.xml.rels']);
  assert.ok(xlsxFiles['xl/worksheets/sheet1.xml'].includes('<drawing r:id="rId1"/>'));
  assert.ok(xlsxFiles['xl/worksheets/sheet1.xml'].includes('COUNTA('));
  assert.ok(xlsxFiles['xl/worksheets/sheet1.xml'].includes('SUMIF('));
  assert.ok(xlsxFiles['xl/worksheets/sheet3.xml'].includes('<f>N2-O2</f>'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Dashboard &amp; Charts"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Master Pelanggan"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Rekonsiliasi Bundling"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Site Bundling (Detail)"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Interkoneksi Local Loop"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Inventaris DC &amp; Port"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Data Quality Issues"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Interaksi Pelanggan"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Pelanggan Arsip"'));
  assert.ok(xlsxFiles['xl/workbook.xml'].includes('name="Audit Logs"'));
  assert.ok(xlsxFiles['xl/sharedStrings.xml'].includes('PT Demo Retail Bersama'));
  assert.ok(xlsxFiles['xl/sharedStrings.xml'].includes('10.10.1.10'), 'Super Admin must see Switch Management IP in Inventaris sheet');

  // Verify all 8 Chart XMLs have valid OOXML structure, matching ptCount, and invertIfNegative before dPt
  for (let ci = 1; ci <= 8; ci++) {
    const chartXml = xlsxFiles[`xl/charts/chart${ci}.xml`];
    assert.ok(chartXml && chartXml.includes('<c:chartSpace'), `Missing chart${ci}.xml`);
    if (chartXml.includes('<c:barChart>')) {
      const invPos = chartXml.indexOf('<c:invertIfNegative');
      const dptPos = chartXml.indexOf('<c:dPt>');
      if (dptPos !== -1) assert.ok(invPos !== -1 && invPos < dptPos, `Chart ${ci}: invertIfNegative must precede dPt`);
    }
    const catMatch = chartXml.match(/<c:cat><c:strRef><c:f>'Dashboard &amp; Charts'!\$A\$(\d+):\$A\$(\d+)<\/c:f><c:strCache><c:ptCount val="(\d+)"\/>/);
    assert.ok(catMatch, `Chart ${ci} must bind category range to Dashboard & Charts`);
    const rangeCount = Number(catMatch[2]) - Number(catMatch[1]) + 1;
    assert.strictEqual(rangeCount, Number(catMatch[3]), `Chart ${ci} formula row span (${rangeCount}) must match strCache ptCount (${catMatch[3]})`);
  }

  // Verify Staff RBAC inside Excel Export (no Audit Logs sheet, masked Management IP)
  syncGas.apiSaveUser(syncToken, { name: 'Staff Export', email: 'staffexp@company.local', password: 'StaffExpPass123!', role: 'Staff', status: 'Active', permissions: { scope: 'all' } });
  const staffSwitch = syncGas.apiLogin('staffexp@company.local', 'StaffExpPass123!');
  const staffExcel = syncGas.apiExportCompleteExcel(staffSwitch.sessionToken);
  assert.strictEqual(staffExcel.sheetCount, 9, 'Staff export must omit Audit Logs sheet');
  const staffFiles = unzipAndVerifyXlsx(staffExcel.base64Content);
  assert.ok(!staffFiles['xl/sharedStrings.xml'].includes('10.10.1.10'), 'Staff export must mask Switch Management IP');

  // Verify Viewer is blocked from exporting Excel
  syncGas.apiSaveUser(syncToken, { name: 'Viewer Export', email: 'viewerexp@company.local', password: 'ViewerExpPass123!', role: 'Viewer', status: 'Active' });
  const viewerSwitch = syncGas.apiLogin('viewerexp@company.local', 'ViewerExpPass123!');
  assert.throws(() => syncGas.apiExportCompleteExcel(viewerSwitch.sessionToken), /Akses ditolak|izin/i);

  // Verify empty DB export doesn't crash or emit invalid ranges
  const emptyGas = createGasSandbox();
  const emptyAuth = bootstrapSuperAdminForTest(emptyGas);
  const emptyExcel = emptyGas.apiExportCompleteExcel(emptyAuth.sessionToken);
  assert.strictEqual(emptyExcel.success, true);
  const emptyFiles = unzipAndVerifyXlsx(emptyExcel.base64Content);
  assert.ok(emptyFiles['xl/charts/chart1.xml'].includes('<c:chartSpace'));

  console.log('13. Cross-checking HTML IDs, JS handlers, and GAS API names...');
  const htmlFiles = walkFiles(srcDir, '.html');
  const jsFiles = walkFiles(srcDir, '.js');
  const allHtml = htmlFiles
    .filter(f => !f.endsWith('Scripts.html') && !f.endsWith('Styles.html'))
    .map(f => fs.readFileSync(path.join(srcDir, f), 'utf8')).join('\n');
  const allBackend = jsFiles.map(f => fs.readFileSync(path.join(srcDir, f), 'utf8')).join('\n');

  const ids = new Set([...allHtml.matchAll(/\bid=['"]([^'"]+)['"]/g)].map(m => m[1]));
  const usedIds = [...scriptsHtml.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
  const missingIds = [...new Set(usedIds)].filter(id => !ids.has(id));
  assert.deepStrictEqual(missingIds, [], 'Missing DOM IDs: ' + missingIds.join(', '));

  const jsFns = new Set([...scriptsHtml.matchAll(/(?:async\s+)?function\s+([a-zA-Z0-9_]+)\s*\(/g)].map(m => m[1]));
  const handlerCalls = [...allHtml.matchAll(/\bon(?:click|change|submit|input)=['"]([^'"]+)['"]/g)]
    .flatMap(m => [...m[1].matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)].map(x => x[1]))
    .filter(n => !['if', 'document', 'Number', 'getElementById', 'add', 'remove', 'toggle'].includes(n));
  const missingFns = [...new Set(handlerCalls)].filter(f => !jsFns.has(f));
  assert.deepStrictEqual(missingFns, [], 'Missing JS handler functions: ' + missingFns.join(', '));

  const backendFns = new Set([...allBackend.matchAll(/function\s+([a-zA-Z0-9_]+)\s*\(/g)].map(m => m[1]));
  const apiCalls = [...scriptsHtml.matchAll(/(?:apiCall|gasRawCall)\(['"]([^'"]+)['"]/g)].map(m => m[1]);
  const missingBackend = [...new Set(apiCalls)].filter(f => !backendFns.has(f));
  assert.deepStrictEqual(missingBackend, [], 'Missing Backend API functions: ' + missingBackend.join(', '));

  // Also ensure every <?!= include('Name'); ?> and createTemplateFromFile('Name') exists inside srcDir
  const includes = [...allHtml.matchAll(/include\(['"]([^'"]+)['"]\)/g)].map(m => m[1] + '.html');
  const templates = [...allBackend.matchAll(/createTemplateFromFile\(['"]([^'"]+)['"]\)/g)].map(m => m[1] + '.html');
  const missingIncludes = [...new Set([...includes, ...templates])].filter(f => !htmlFiles.includes(f));
  assert.deepStrictEqual(missingIncludes, [], 'Missing included/template HTML files: ' + missingIncludes.join(', '));

  // Verify Active Login Portal, Bootstrap Super Admin, Change Password, User Password & Logout UI bindings
  ['loginPortalForm', 'loginEmail', 'loginPassword', 'bootstrapSetupForm', 'bootEmail', 'bootPassword', 'changePasswordModal', 'uPassword', 'logoutBtn'].forEach(domId => {
    assert.ok(ids.has(domId), 'Active login portal DOM ID missing: ' + domId);
  });
  assert.ok(!allHtml.includes('Akses Tanpa Password') && !allHtml.includes('operatorSwitchModal'), 'Passwordless operator switch modal must not remain active');
  assert.ok(jsFns.has('submitLogin') && jsFns.has('submitBootstrap') && jsFns.has('submitChangePassword') && jsFns.has('logoutAction'));

  // Verify Dark Mode, Editorial Typography, Network Vector Background, Orange Logo/Favicon & Import/Export Center UI bindings
  [
    'appFavicon', 'themeToggleBtn', 'authThemeToggleBtn',
    'importCard-customers', 'importCard-localloop', 'importCard-datacenter',
    'btnDownloadImportTemplateXlsx', 'btnExportFocusedDc', 'btnExportFocusedLl', 'btnExportFocusedCust',
    'xlsxImportFileChip', 'xlsxImportFileName', 'importSelectedTitle', 'importReqSummary', 'importOptSummary', 'importSkipDupesWrap',
    'mSwIp', 'mSwSnmpCommunity'
  ].forEach(domId => {
    assert.ok(ids.has(domId), 'Import/Export Center / Theme / SNMP DOM ID missing: ' + domId);
  });
  assert.ok(!ids.has('snmpTrapModal') && !ids.has('btnOpenSnmpTraps') && !ids.has('dcSnmpStatusStrip'), 'Bulky SNMP trap modal/banner must be removed in favor of simplified NMS view');
  assert.ok(allHtml.includes('openReportSub(\'import\')') && allHtml.includes('Import &amp; Export Center'), 'Reports sidebar must expose Import & Export Center item');
  assert.ok(jsFns.has('toggleThemeMode') && jsFns.has('applyThemeMode') && jsFns.has('selectImportFormType') && jsFns.has('downloadImportTemplateXlsx') && jsFns.has('exportFocusedExcel') && jsFns.has('clearUploadedImportFile'));
  assert.ok(jsFns.has('syncSwitchSnmpAction') && jsFns.has('extractPortVlanDisplay') && jsFns.has('startDcInventoryAutoRefresh') && jsFns.has('filterSwitchPortsLive') && jsFns.has('setSwitchPortStatusFilter') && jsFns.has('setSwitchPortQuery'));
  assert.ok(fs.existsSync(path.join(ROOT, 'assets/wizehub-logo-orange.png')), 'Orange WizeHub PNG asset must exist for favicon');
  const stylesHtml = fs.readFileSync(path.join(srcDir, 'frontend/Styles.html'), 'utf8');
  assert.ok(stylesHtml.includes('Bricolage Grotesque') && stylesHtml.includes('Plus Jakarta Sans'), 'Editorial grotesque typography must be loaded in Styles.html');
  assert.ok(stylesHtml.includes('html[data-theme="dark"]') && stylesHtml.includes("localStorage.getItem('cis_theme')"), 'Dark mode theme CSS & zero-flash init must exist in Styles.html');
  assert.ok(stylesHtml.includes('--net-bg-svg') && stylesHtml.includes('import-type-card'), 'Subtle network vector background & import type selector styles must exist in Styles.html');
  assert.ok(stylesHtml.includes('Press Start 2P') && stylesHtml.includes('.pixel-cabinet') && stylesHtml.includes('.pixel-play-btn'), '8-bit pixel login portal styles must exist in Styles.html');
  const indexHtmlRaw = fs.readFileSync(path.join(srcDir, 'frontend/Index.html'), 'utf8');
  const authSection = indexHtmlRaw.slice(indexHtmlRaw.indexOf('id="authScreen"'), indexHtmlRaw.indexOf('id="appShell"'));
  assert.ok(authSection.includes('pixel-cabinet') && authSection.includes('pixel-plaque') && !authSection.includes('Portal Akses') && !authSection.includes('Customer Information System'), 'Login portal must use clean 8-bit pixel layout without removed clutter');
  assert.ok(stylesHtml.includes('position: sticky;') && stylesHtml.includes('.sidebar-nav-scroll') && stylesHtml.includes('overscroll-behavior: contain'), 'Sidebar must stay sticky with independent inner scroll');
  assert.ok(indexHtmlRaw.includes('sidebar-nav-scroll') && !indexHtmlRaw.includes('class="sidebar flex flex-col min-h-screen'), 'Sidebar aside must use viewport-locked height without outer min-h-screen scroll');
  assert.ok(jsFns.has('formatPortUptimeSeconds') && jsFns.has('computePortUptimeFromIso') && scriptsHtml.includes('data-live-uptime="1"'), 'Port preview popover must display live Port Uptime');

  // Ensure every Export Excel button uses minimalist vector icon instead of emoji and preserves SVG on loading
  assert.ok(!allHtml.includes('📊'), 'Export Excel buttons must use minimalist vector SVG instead of emoji');
  const exportExcelBtnCount = (allHtml.match(/onclick="(exportCompleteExcel|exportIpamExcelAction|exportSlaMonthlyExcelAction)\(/g) || []).length;
  assert.strictEqual(exportExcelBtnCount, 7, 'Expected 7 Export Excel buttons across Dashboard/Customers/Bundling/Reports/SLA/IPAM');
  assert.strictEqual((allHtml.match(/class="icon-excel\b/g) || []).length, exportExcelBtnCount, 'Every Export Excel button must render .icon-excel');
  assert.ok(
    scriptsHtml.includes('function applyVectorIcons()') &&
    scriptsHtml.includes('EXCEL_ICON_SVG') &&
    scriptsHtml.includes('stroke="currentColor"'),
    'Scripts.html must define minimalist currentColor vector SVG helper'
  );
  assert.ok(scriptsHtml.includes('dataset.origHtml'), 'setBtnLoading must preserve innerHTML so SVG icons survive loading state');

  console.log('14. Testing Bulk Port Generation (24 Ports), Client vs Uplink Role, Occupancy & Direct Client Port...');
  const portGas = createGasSandbox();
  const portAuth = bootstrapSuperAdminForTest(portGas);
  const pToken = portAuth.sessionToken;
  portGas.apiSeedSampleInventory(pToken);

  // Switch create with automatic 24 ports (22 Client + 2 Uplink)
  const sw5Res = portGas.apiSaveSwitch(pToken, {
    rackId: 'RCK-0001',
    hostname: 'SW-ARISTA-DEMO-05',
    vendor: 'Arista',
    model: 'DCS-7050S-52-R',
    status: 'Active',
    initialPortCount: 24,
    portPrefix: 'Ethernet1/',
    portType: '10G SFP+',
    uplinkPortCount: 2,
    uplinkTarget: 'Core Upstream DEMO-02'
  });
  assert.strictEqual(sw5Res.success, true);
  assert.strictEqual(sw5Res.portsCreated, 24);

  const sw5Ports = portGas.apiGetPortsBySwitch(pToken, sw5Res.switchId, false);
  assert.strictEqual(sw5Ports.length, 24);
  assert.strictEqual(sw5Ports[0].PORT_NAME, 'Ethernet1/1');
  assert.strictEqual(sw5Ports[1].PORT_NAME, 'Ethernet1/2', 'Natural port sorting must put Ethernet1/2 before Ethernet1/10');
  assert.strictEqual(sw5Ports[21].PORT_ROLE, 'Client');
  assert.strictEqual(sw5Ports[21].IS_OCCUPIED, false);
  assert.strictEqual(sw5Ports[22].PORT_ROLE, 'Uplink');
  assert.strictEqual(sw5Ports[22].IS_OCCUPIED, true, 'Connected Uplink must light up green (IS_OCCUPIED = true)');
  assert.strictEqual(sw5Ports[23].ASSIGNMENT_STATUS, 'Uplink Connected');

  // Bulk generate batch with spare Uplinks (no target yet -> Kosong until linked)
  const genRes = portGas.apiGenerateSwitchPorts(pToken, {
    switchId: 'SW-0001',
    portCount: 6,
    prefix: 'Gi0/',
    startNumber: 1,
    roleMode: 'Mixed',
    uplinkCount: 2,
    portType: '1G SFP',
    assignmentPolicy: 'Dedicated'
  });
  assert.strictEqual(genRes.createdCount, 6);
  assert.strictEqual(genRes.clientCreated, 4);
  assert.strictEqual(genRes.uplinkCreated, 2);

  // Assigning client interconnection directly to an Uplink port must be rejected
  const pCust = portGas.apiAddCustomer(pToken, {
    customerName: 'PT Pelanggan Port Client',
    customerType: 'Local Loop',
    phone: '081233344455'
  });
  assert.throws(() => portGas.apiAddInterconnection(pToken, {
    customerId: pCust.customerId,
    dataCenterId: 'DC-ALPHA',
    rackId: 'RCK-0001',
    switchId: sw5Res.switchId,
    portId: sw5Ports[22].PORT_ID,
    vlanMode: 'Access',
    vlanId: '210'
  }), /Uplink/);

  // Adding client interconnection by custom portName (without pre-created portId) should be atomic on failure...
  const portsBeforeFail = portGas.apiGetPortsBySwitch(pToken, 'SW-0003', false).length;
  assert.throws(() => portGas.apiAddInterconnection(pToken, {
    customerId: pCust.customerId,
    dataCenterId: 'DC-GAMMA',
    rackId: 'RCK-0003',
    switchId: 'SW-0003',
    portName: '10GE1/0/99',
    vlanMode: 'Access',
    vlanId: '1' // reserved VLAN fails
  }), /dicadangkan/);
  assert.strictEqual(portGas.apiGetPortsBySwitch(pToken, 'SW-0003', false).length, portsBeforeFail, 'Failed interconnection must not leave orphan port');

  // ...and succeed cleanly on valid client interconnection (auto-creating Client port + green IS_OCCUPIED!)
  const directPortConn = portGas.apiAddInterconnection(pToken, {
    customerId: pCust.customerId,
    dataCenterId: 'DC-GAMMA',
    rackId: 'RCK-0003',
    switchId: 'SW-0003',
    portName: '10GE1/0/99',
    vlanMode: 'Access',
    vlanId: '410'
  });
  assert.strictEqual(directPortConn.success, true);
  const sw3PortsAfter = portGas.apiGetPortsBySwitch(pToken, 'SW-0003', false);
  const createdClientPort = sw3PortsAfter.find(p => p.PORT_NAME === '10GE1/0/99');
  assert.ok(createdClientPort, 'Client interconnection must auto-register missing Client port');
  assert.strictEqual(createdClientPort.PORT_ROLE, 'Client');
  assert.strictEqual(createdClientPort.IS_OCCUPIED, true);
  assert.strictEqual(createdClientPort.ACTIVE_COUNT, 1);
  assert.strictEqual(createdClientPort.ACTIVE_ALLOCATIONS[0].customerName, 'PT Pelanggan Port Client');
  assert.ok(createdClientPort.CONNECTED_SUMMARY.includes('PT Pelanggan Port Client'));

  // Changing an occupied Client port to Uplink requires confirmation
  const portImpact = portGas.apiSavePort(pToken, {
    portId: createdClientPort.PORT_ID,
    switchId: 'SW-0003',
    portName: '10GE1/0/99',
    portType: '10G SFP+',
    operationalStatus: 'Up',
    assignmentPolicy: 'Dedicated',
    portRole: 'Uplink'
  });
  assert.strictEqual(portImpact.requiresConfirmation, true);

  // Verify Excel export includes Port Arah Client / Port Uplink classification & connected entity
  const portXlsx = unzipAndVerifyXlsx(portGas.apiExportCompleteExcel(pToken).base64Content);
  assert.ok(portXlsx['xl/sharedStrings.xml'].includes('Port Arah Client'));
  assert.ok(portXlsx['xl/sharedStrings.xml'].includes('Port Uplink'));
  assert.ok(portXlsx['xl/sharedStrings.xml'].includes('Core Upstream DEMO-02'));

  // Verify legacy MASTER_PORT missing PORT_ROLE migrates automatically on ensureDatabaseInitialized_()
  const legacyGas = createGasSandbox();
  bootstrapSuperAdminForTest(legacyGas);
  const legacyPortSheet = legacyGas._getSpreadsheet().getSheetByName('MASTER_PORT');
  const legacyHeader = legacyPortSheet.getRange(1, 1, 1, legacyPortSheet.getLastColumn()).getValues()[0];
  const roleIdx = legacyHeader.indexOf('PORT_ROLE');
  assert.ok(roleIdx !== -1);
  // Simulate old schema by truncating PORT_ROLE..NOTES headers & re-running ensureDatabaseInitialized_()
  legacyPortSheet.getRange(1, roleIdx + 1, 1, 3).setValues([['', '', '']]);
  legacyGas.ensureDatabaseInitialized_();
  const migratedHeader = legacyPortSheet.getRange(1, 1, 1, legacyPortSheet.getLastColumn()).getValues()[0];
  assert.ok(migratedHeader.includes('PORT_ROLE') && migratedHeader.includes('UPLINK_TARGET'));

  // Test Switch Type/Model Port Auto-Detection (Backend & Frontend parity + datasheet-verified banks + optional Uplink)
  const specCases = [
    ['Arista', 'DCS-7050S-52-R', '', 52, '52× 10G SFP+', 1],
    ['Arista', 'DCS-7050SX-64', '', 52, '48× 10G SFP+ · 4× 40G QSFP+', 1],
    ['Arista', 'DCS-7060CX-32S', '', 34, '32× 100G QSFP28 · 2× 10G SFP+', 1],
    ['Juniper', 'QFX5200-32C', '', 32, '32× 100G QSFP28', 0],
    ['Juniper', 'QFX5120-48Y', '', 56, '48× 25G SFP28 · 8× 100G QSFP28', 0],
    ['Cisco', 'Nexus 93180YC', '', 54, null, 1],
    ['Cisco', 'C9200L-24T-4X', '', 28, null, 1],
    ['MikroTik', 'CRS328-24P-4S+', '', 28, '24× 1G Copper · 4× 10G SFP+', 1],
    ['MikroTik', 'CRS326-24S+2Q+', '', 26, null, 1],
    ['MikroTik', 'CRS354-48G-4S+2Q+', '', 54, null, 1],
    ['MikroTik', 'CCR2216-1G-12XS-2XQ', '', 14, null, 1],
    ['Huawei', 'S5735-L24T4X', '', 28, null, 1],
    ['Huawei', 'S6730-H24X6C', '', 30, '24× 10G SFP+ · 6× 100G QSFP28', 1],
    ['Huawei', 'CE6865-48S8CQ', '', 56, null, 1],
    ['Ruijie', 'RG-S2910-24GT4XS', '', 28, null, 1],
    ['Ruijie', 'RG-S5750C-28SFP4XS', '', 28, '24× 1G SFP · 4× 10G SFP+', 1],
    ['', 'Switch 24 Port', '', 24, null, 1],
    ['', '48 Port', '', 48, null, 1]
  ];
  const rateFnMatch = scriptBody.match(/function suffixToDefaultRate\([\s\S]*?\n\}/);
  const feFnMatch = scriptBody.match(/function detectSwitchHardwareSpec\([\s\S]*?\n\}/);
  assert.ok(rateFnMatch, 'Frontend Scripts.html must define suffixToDefaultRate');
  assert.ok(feFnMatch, 'Frontend Scripts.html must define detectSwitchHardwareSpec');
  const feDetectorFn = new Function(`${rateFnMatch[0]}\n${feFnMatch[0]}\nreturn detectSwitchHardwareSpec;`)();
  specCases.forEach(([vendor, model, host, expTotal, expRateSummary, expStartNum]) => {
    const be = portGas.apiDetectSwitchPortSpec(pToken, vendor, model, host);
    const fe = feDetectorFn(vendor, model, host);
    assert.ok(be && fe, `Expected auto-detected spec for ${vendor} ${model}`);
    assert.strictEqual(be.portCount, expTotal, `Backend total ports mismatch for ${vendor} ${model}`);
    assert.strictEqual(be.uplinkCount, 0, `Backend must NOT auto-mark Uplink ports for ${vendor} ${model}`);
    assert.strictEqual(fe.uplinkCount, 0, `Frontend must NOT auto-mark Uplink ports for ${vendor} ${model}`);
    assert.strictEqual(be.startNumber, expStartNum, `Start port number mismatch for ${vendor} ${model}`);
    assert.ok(Array.isArray(be.banks) && be.banks.length >= 1, `Expected rate banks for ${vendor} ${model}`);
    assert.strictEqual(be.banks.reduce((sum, b) => sum + b.count, 0), expTotal, `Bank sum mismatch for ${vendor} ${model}`);
    if (expRateSummary) {
      assert.strictEqual(be.rateSummary, expRateSummary, `Rate summary mismatch for ${vendor} ${model}`);
    }
    assert.deepStrictEqual(
      { p: fe.portCount, u: fe.uplinkCount, s: fe.startNumber, r: fe.rateSummary, b: fe.banks },
      JSON.parse(JSON.stringify({ p: be.portCount, u: be.uplinkCount, s: be.startNumber, r: be.rateSummary, b: be.banks })),
      `Frontend/Backend spec parity for ${vendor} ${model}`
    );
  });

  // Creating Switch with autoDetectPorts: true keeps all ports Client (Uplink optional) with per-bank default rates
  const swMtRes = portGas.apiSaveSwitch(pToken, {
    rackId: 'RCK-0001',
    hostname: 'SW-ACCESS-MT01',
    vendor: 'MikroTik',
    model: 'CRS328-24P-4S+',
    status: 'Active',
    autoDetectPorts: true
  });
  assert.strictEqual(swMtRes.success, true);
  assert.strictEqual(swMtRes.portsCreated, 28);
  const swMtPorts = portGas.apiGetPortsBySwitch(pToken, swMtRes.switchId, false);
  assert.strictEqual(swMtPorts.length, 28);
  assert.strictEqual(swMtPorts.filter(p => p.PORT_ROLE === 'Client').length, 28);
  assert.strictEqual(swMtPorts.filter(p => p.PORT_ROLE === 'Uplink').length, 0);
  assert.strictEqual(swMtPorts.filter(p => p.PORT_TYPE === '1G Copper').length, 24);
  assert.strictEqual(swMtPorts.filter(p => p.PORT_TYPE === '10G SFP+').length, 4);

  // Creating 52-port Arista DCS-7050S-52-R with autoDetectPorts: true assigns 52x 10G SFP+ (per official datasheet), all Client
  const swAristaRes = portGas.apiSaveSwitch(pToken, {
    rackId: 'RCK-0001',
    hostname: 'SW-ARISTA-52-AUTO',
    vendor: 'Arista',
    model: 'DCS-7050S-52-R',
    status: 'Active',
    autoDetectPorts: true
  });
  assert.strictEqual(swAristaRes.success, true);
  assert.strictEqual(swAristaRes.portsCreated, 52);
  const swAristaPorts = portGas.apiGetPortsBySwitch(pToken, swAristaRes.switchId, false);
  assert.strictEqual(swAristaPorts.length, 52);
  assert.strictEqual(swAristaPorts.filter(p => p.PORT_ROLE === 'Client').length, 52);
  assert.strictEqual(swAristaPorts.filter(p => p.PORT_ROLE === 'Uplink').length, 0);
  assert.strictEqual(swAristaPorts.filter(p => p.PORT_TYPE === '10G SFP+').length, 52);

  // Creating Juniper QFX5200-32C starts port numbering at et-0/0/0 through et-0/0/31
  const swQfxRes = portGas.apiSaveSwitch(pToken, {
    rackId: 'RCK-0001',
    hostname: 'SW-QFX5200-TEST',
    vendor: 'Juniper',
    model: 'QFX5200-32C',
    status: 'Active',
    autoDetectPorts: true
  });
  const swQfxPorts = portGas.apiGetPortsBySwitch(pToken, swQfxRes.switchId, false);
  assert.strictEqual(swQfxPorts.length, 32);
  assert.strictEqual(swQfxPorts[0].PORT_NAME, 'et-0/0/0');
  assert.strictEqual(swQfxPorts[31].PORT_NAME, 'et-0/0/31');
  assert.strictEqual(swQfxPorts.filter(p => p.PORT_TYPE === '100G QSFP28').length, 32);

  const invCheck = portGas.apiGetInventoryOverview(pToken);
  const sw5Overview = invCheck.switches.find(s => s.SWITCH_ID === sw5Res.switchId);
  assert.strictEqual(sw5Overview.DETECTED_PORT_SPEC.portCount, 52);
  assert.strictEqual(sw5Overview.DETECTED_PORT_SPEC.uplinkCount, 0);
  assert.strictEqual(sw5Overview.DETECTED_PORT_SPEC.rateSummary, '52× 10G SFP+');

  console.log('15. Testing Local Loop CSV Import (Dummy Multi-POP Dataset & Idempotency)...');
  const llGas = createGasSandbox();
  const llAuth = bootstrapSuperAdminForTest(llGas);
  assert.strictEqual(llAuth.localLoopNeedsSeed, true, 'localLoopNeedsSeed should start true before import');
  const llTok = llAuth.sessionToken;

  // Pre-seed Bundling + 1 existing DC-DEMO-ALPHA / SW-ARISTA-DEMO-05 / PT Demo FiberNet Sample / Port 9 (VLAN 3908) to verify zero-duplication merge
  llGas.apiSyncAndReconcileBundling(llTok, { mode: 'seed', createMissingParents: true });
  const preDc = llGas.apiSaveDataCenter(llTok, { dcCode: 'DC-DEMO-ALPHA', dcName: 'Demo Data Center Alpha', status: 'Active' });
  const preRack = llGas.apiSaveRack(llTok, { dcId: preDc.dcId, rackName: 'RACK-DEMO-01', status: 'Active' });
  const preSw = llGas.apiSaveSwitch(llTok, {
    rackId: preRack.rackId, hostname: 'SW-ARISTA-DEMO-05', vendor: 'Arista', model: 'DCS-7050S-52-R',
    status: 'Active', initialPortCount: 52, portPrefix: 'Ethernet1/', portType: '10G SFP+'
  });
  const preFiberNet = llGas.apiAddCustomer(llTok, { customerName: 'PT Demo FiberNet Sample', customerType: 'Local Loop', saveAsDraft: true });
  const preSwPorts = llGas.apiGetPortsBySwitch(llTok, preSw.switchId, true);
  const port9 = preSwPorts.find(p => p.PORT_NAME === 'Ethernet1/9');
  assert.ok(port9);
  llGas.apiAddInterconnection(llTok, {
    customerId: preFiberNet.customerId,
    dataCenterId: preDc.dcId,
    rackId: preRack.rackId,
    switchId: preSw.switchId,
    portId: port9.PORT_ID,
    vlanMode: 'QinQ',
    vlanId: '3908'
  });

  // Execute Dummy Local Loop CSV Import
  const llRes = llGas.apiImportLocalLoopCsv(llTok, { mode: 'seed' });
  console.log('   ' + llRes.message);
  assert.strictEqual(llRes.success, true);
  assert.strictEqual(llRes.totalCompanies, 14, 'Must import all 14 distinct dummy Local Loop companies');
  assert.ok(llRes.dcsCreated >= 4, 'Should add missing POPs while reusing DC-DEMO-ALPHA');
  assert.ok(llRes.connectionsCreated >= 16, 'Should import primary + paired endpoint interconnections');
  assert.ok(llRes.vlansCreated >= 20, 'Should register VLAN policies per switch');

  const afterAuth = llGas.apiGetAuthState(llTok);
  assert.strictEqual(afterAuth.localLoopNeedsSeed, false, 'localLoopNeedsSeed must become false after import');

  const llInv = llGas.apiGetInventoryOverview(llTok);
  const dcCodes = llInv.dataCenters.map(d => d.DC_CODE);
  ['DC-DEMO-ALPHA', 'DC-DEMO-BETA', 'DC-DEMO-GAMMA', 'DC-DEMO-DELTA', 'DC-DEMO-EPSILON'].forEach(code => {
    assert.ok(dcCodes.includes(code), `Missing Data Center/POP: ${code}`);
  });
  assert.strictEqual(dcCodes.filter(c => c === 'DC-DEMO-ALPHA').length, 1, 'DC-DEMO-ALPHA must not duplicate');

  const swNames = llInv.switches.map(s => s.HOSTNAME);
  assert.strictEqual(swNames.filter(n => n === 'SW-ARISTA-DEMO-05').length, 1, 'SW-ARISTA-DEMO-05 must not duplicate');
  assert.ok(swNames.includes('SW-RUIJIE-DEMO-01'));
  assert.ok(swNames.includes('SW-RUIJIE-BETA-DEMO'));
  assert.ok(swNames.includes('SW-ARISTA-100G-DEMO'));
  assert.ok(swNames.includes('SW-QFX5200-DEMO-01'), 'Paired switch SW-QFX5200-DEMO-01 must be created');

  // Verify SW-ARISTA-100G-DEMO uses verified DCS-7060CX-32S 34-port spec (32x 100G + 2x 10G)
  const sw100g = llInv.switches.find(s => s.HOSTNAME === 'SW-ARISTA-100G-DEMO');
  const sw100gPorts = llInv.ports.filter(p => p.SWITCH_ID === sw100g.SWITCH_ID);
  assert.strictEqual(sw100gPorts.length, 34);
  assert.strictEqual(sw100gPorts.filter(p => p.PORT_TYPE === '100G QSFP28').length, 32);
  assert.strictEqual(sw100gPorts.filter(p => p.PORT_TYPE === '10G SFP+').length, 2);
  assert.ok(sw100gPorts.some(p => p.PORT_NAME === 'Ethernet21/1' && p.IS_OCCUPIED), 'Port 21/1 must be occupied by PT Demo Paired Fiber');

  // Verify SW-ARISTA-DEMO-05 keeps exact 52 ports of 10G SFP+ and Port 9 has no duplicate connection
  const swDemo5Ports = llInv.ports.filter(p => p.SWITCH_ID === preSw.switchId);
  assert.strictEqual(swDemo5Ports.length, 52);
  assert.strictEqual(swDemo5Ports.filter(p => p.PORT_TYPE === '10G SFP+').length, 52);
  const fiberNetConns = llGas.apiGetInterconnections(llTok, { search: 'FiberNet Sample' });
  assert.strictEqual(fiberNetConns.length, 1, 'Existing PT Demo FiberNet Sample Port 9 VLAN 3908 must not duplicate');

  // Verify PT Demo MultiSite Alpha matched existing bundling DB customer & deduplicated VLAN list
  const alphaLlConns = llGas.apiGetInterconnections(llTok, { search: 'MultiSite Alpha' });
  assert.strictEqual(alphaLlConns.length, 1);
  assert.strictEqual(alphaLlConns[0].VLAN_MODE, 'Trunk');
  assert.strictEqual(alphaLlConns[0].ALLOWED_VLANS, '371,2105,2120,2121');

  // Verify Paired Endpoints (PT Demo Paired Fiber & PT Contoh QinQ Network)
  const pairedConns = llGas.apiGetInterconnections(llTok, { search: 'Paired Fiber' });
  assert.strictEqual(pairedConns.length, 2, 'Paired Fiber should have Endpoint A + Endpoint B');
  const qinqPairConns = llGas.apiGetInterconnections(llTok, { search: 'Contoh QinQ' });
  assert.strictEqual(qinqPairConns.length, 2, 'Contoh QinQ should have Endpoint A (et-0/0/28) + Endpoint B (et-0/0/24)');

  // Verify Terminated client PT Demo Terminated Net has Inactive status and 1 Terminated site
  const termRes = llGas.apiGetCustomers(llTok, { search: 'Terminated Net' });
  assert.strictEqual(termRes.items.length, 1);
  assert.strictEqual(termRes.items[0].CUSTOMER_STATUS, 'Inactive');
  assert.strictEqual(termRes.items[0].SITE_TERMINATE, 1);

  // Verify shifted 14-column CSV, trailing note ("belum di tambahkan"), continuation-row VLAN/DC/Switch/Port inheritance, and re-import idempotency
  const inhBox = createGasSandbox();
  const inhTok = bootstrapSuperAdminForTest(inhBox).sessionToken;
  const shiftedCsv = [
    'No,PERUSAHAAN,Site,Layanan,Data Center/POP,Switch,Data Center pasangan,Switch pasangan,Port Switch pasangan,Vlan,Mode Vlan,Port,Keterangan,',
    '1,PT Demo Inherit Corp,Site Induk,Localloop Metro E 100 Mbps (Site Induk),DC-DEMO-ZETA,SW-RUIJIE-ZETA,-,-,-,2891,Trunk,4,,',
    ',,Site Ekspansi,Localloop Metro E 50 Mbps (Site Ekspansi),,,,,,2892,,,,belum di tambahkan',
    '2,PT Demo SameSwitch Corp,Cabang A,Localloop Metro E 500 Mbps (Cabang A),DC-DEMO-ZETA,SW-RUIJIE-ZETA,-,-,-,1922,Trunk,2,,',
    ',,Cabang B,Localloop Metro E 500 Mbps (Cabang B),DC-DEMO-ZETA,SW-RUIJIE-ZETA,,,,1921,,,,'
  ].join('\n');
  const inhRes1 = inhBox.apiImportLocalLoopCsv(inhTok, { mode: 'csv', csvText: shiftedCsv });
  assert.strictEqual(inhRes1.connectionsCreated, 4, 'Must register primary AND inherited continuation-row VLANs (2891, 2892, 1922, 1921)');
  const inhInv = inhBox.apiGetInventoryOverview(inhTok);
  const zetaSw = inhInv.switches.find(s => s.HOSTNAME === 'SW-RUIJIE-ZETA');
  assert.ok(inhInv.vlans.some(v => v.SWITCH_ID === zetaSw.SWITCH_ID && v.VLAN_ID === 2892), 'Continuation VLAN 2892 must register in MASTER_VLAN');
  const inhConns = inhBox.apiGetInterconnections(inhTok, {});
  const c2892 = inhConns.find(c => (c.ALLOWED_VLANS || c.VLAN_ID) === '2892');
  const c1921 = inhConns.find(c => (c.ALLOWED_VLANS || c.VLAN_ID) === '1921');
  assert.ok(c2892 && c2892.PORT_NAME === 'Te0/4' && c2892.VLAN_MODE === 'Trunk' && c2892.CONNECTION_STATUS === 'Active', 'Inherited row 2892 must bind to Te0/4 Trunk & stay Active');
  assert.ok(c2892.INTERCONNECTION_NOTES.includes('belum di tambahkan'), 'Trailing remark must be saved in notes');
  assert.ok(c1921 && c1921.PORT_NAME === 'Te0/2' && c1921.VLAN_MODE === 'Trunk', 'Same-switch row 1921 must inherit Te0/2');
  const inhReRes = inhBox.apiImportLocalLoopCsv(inhTok, { mode: 'csv', csvText: shiftedCsv });
  assert.strictEqual(inhReRes.connectionsCreated, 0, 'Re-importing shifted CSV must remain 100% idempotent');

  // Verify apiSyncSwitchPortsSpec corrects legacy mismatched port rates on DCS-7050S-52-R
  const p52 = swDemo5Ports.find(p => p.PORT_NAME === 'Ethernet1/52');
  llGas.apiSavePort(llTok, { portId: p52.PORT_ID, switchId: preSw.switchId, portName: 'Ethernet1/52', portType: '40G QSFP+', operationalStatus: 'Up', assignmentPolicy: 'Shared', portRole: 'Client' });
  const syncSpecRes = llGas.apiSyncSwitchPortsSpec(llTok, preSw.switchId);
  assert.strictEqual(syncSpecRes.updatedCount, 1);
  assert.strictEqual(llGas.apiGetPortsBySwitch(llTok, preSw.switchId, true).find(p => p.PORT_ID === p52.PORT_ID).PORT_TYPE, '10G SFP+');

  // Verify frontend getChassisPortNumber handles breakout labels (Ethernet20/1 -> 20/1) vs slot-1 ports (Ethernet1/24 -> 24)
  const chassisNumMatch = scriptBody.match(/function getChassisPortNumber\([\s\S]*?\n\}/);
  assert.ok(chassisNumMatch);
  const chassisNumFn = new Function('function shortPortLabel(s){return String(s||"");}\n' + chassisNumMatch[0] + '\nreturn getChassisPortNumber;')();
  assert.strictEqual(chassisNumFn('Ethernet20/1', 0), '20/1');
  assert.strictEqual(chassisNumFn('Ethernet1/24', 0), '24');
  assert.strictEqual(chassisNumFn('et-0/0/31', 0), '31');
  assert.strictEqual(chassisNumFn('Te0/14', 0), '14');
  assert.strictEqual(chassisNumFn('0/33', 0), '33');

  // Adding a brand new ad-hoc VLAN 3995 on SW-ARISTA-DEMO-05 remains allowed when STRICT_VLAN_POLICY defaults false
  const adhocCust = llGas.apiAddCustomer(llTok, { customerName: 'PT Adhoc Test', customerType: 'Local Loop', phone: '081200001234', saveAsDraft: true });
  const adhocCon = llGas.apiAddInterconnection(llTok, {
    customerId: adhocCust.customerId,
    dataCenterId: preDc.dcId,
    rackId: preRack.rackId,
    switchId: preSw.switchId,
    portId: swDemo5Ports.find(p => p.PORT_NAME === 'Ethernet1/25').PORT_ID,
    vlanMode: 'QinQ',
    vlanId: '3995'
  });
  assert.strictEqual(adhocCon.success, true);
  llGas.apiDeleteInterconnection(llTok, adhocCon.connectionId);
  llGas.apiDeleteCustomer(llTok, adhocCust.customerId);

  // Verify Idempotency on second run with force: true
  const llRes2 = llGas.apiImportLocalLoopCsv(llTok, { mode: 'seed', force: true });
  assert.strictEqual(llRes2.dcsCreated, 0);
  assert.strictEqual(llRes2.switchesCreated, 0);
  assert.strictEqual(llRes2.portsCreated, 0);
  assert.strictEqual(llRes2.customersCreated, 0);
  assert.strictEqual(llRes2.sitesCreated, 0);
  assert.strictEqual(llRes2.connectionsCreated, 0);

  // Verify UI collapsible text & Switch VLAN Policies Show All / Show Less + Search Data Center helpers
  const expTextFnMatch = scriptBody.match(/function renderExpandableTextHtml\([\s\S]*?\n\}/);
  const swVlanFnMatch = scriptBody.match(/function renderSwitchVlanPoliciesHtml\([\s\S]*?\n\}/);
  const dcSearchFnMatch = scriptBody.match(/function switchMatchesSearchQuery\([\s\S]*?\n\}/);
  assert.ok(expTextFnMatch && swVlanFnMatch && dcSearchFnMatch, 'Expandable & DC search helpers must exist in Scripts.html');
  const expTextFn = new Function('function escapeHtml(s){return String(s||"");}\n' + expTextFnMatch[0] + '\nreturn renderExpandableTextHtml;')();
  const longVlanStr = '910,3301,3302,3303,3304,3305,3309,3310,3313,3314,3317,3320';
  const collapsedTextHtml = expTextFn(longVlanStr, 25);
  assert.ok(collapsedTextHtml.includes('Show all') && collapsedTextHtml.includes('data-full="' + longVlanStr + '"'));
  assert.strictEqual(expTextFn('VLAN 60', 25).includes('Show all'), false);

  const renderVlanPanelFn = new Function('state', 'function escapeHtml(s){return String(s||"");}\n' + swVlanFnMatch[0] + '\nreturn renderSwitchVlanPoliciesHtml;');
  const mockState = { expandedSwitchVlans: {}, switchVlanQuery: {} };
  const swRuijie = llInv.switches.find(s => s.HOSTNAME === 'SW-RUIJIE-BETA-DEMO');
  const sampleVlans = llInv.vlans.filter(v => v.SWITCH_ID === swRuijie.SWITCH_ID);
  assert.ok(sampleVlans.length >= 20, 'SW-RUIJIE-BETA-DEMO should have 20+ VLAN policies');
  const vCollapsed = renderVlanPanelFn(mockState)({ SWITCH_ID: sampleVlans[0].SWITCH_ID }, sampleVlans, true);
  assert.strictEqual(vCollapsed.includes('▾ Show All'), false, 'Header must not duplicate Show All when bottom pill already has it');
  assert.ok(vCollapsed.includes('+' + (sampleVlans.length - 5) + ' more · Show all'), 'Collapsed panel must limit visible pills to 5');
  mockState.expandedSwitchVlans[sampleVlans[0].SWITCH_ID] = true;
  const vExpanded = renderVlanPanelFn(mockState)({ SWITCH_ID: sampleVlans[0].SWITCH_ID }, sampleVlans, true);
  assert.ok(vExpanded.includes('▴ Show Less') && vExpanded.includes('Filter VLAN ID'), 'Expanded panel must show Show Less toggle + search box');

  const swMatchFn = new Function(dcSearchFnMatch[0] + '\nreturn switchMatchesSearchQuery;')();
  const ruijiePorts = llInv.ports.filter(p => p.SWITCH_ID === swRuijie.SWITCH_ID);
  assert.strictEqual(swMatchFn(swRuijie, ruijiePorts, sampleVlans, 'paired'), true, 'DC Search must find switch by customer/VLAN/port');
  assert.strictEqual(swMatchFn(swRuijie, ruijiePorts, sampleVlans, 'te0/10'), true, 'DC Search must find switch by port name');
  assert.strictEqual(swMatchFn(swRuijie, ruijiePorts, sampleVlans, '3918'), true, 'DC Search must find switch by VLAN ID');
  assert.strictEqual(swMatchFn(swRuijie, ruijiePorts, sampleVlans, 'nonexistent-xyz'), false);

  // Verify Data Center Show All / Show Less + Switch Show More / Show Less card rendering
  const stripFnMatch = scriptBody.match(/function renderCollapsedDcSwitchesStripHtml\([\s\S]*?\n\}/);
  const dcCardFnMatch = scriptBody.match(/function renderDcCardHtml\([\s\S]*?\n\}/);
  assert.ok(stripFnMatch && dcCardFnMatch, 'DC card helpers must exist in Scripts.html');
  const dcCardFactory = new Function(
    'escapeHtml', 'serviceStatusBadge', 'isTruthy', 'isPortDownStatus', 'renderSwitchPortsPanelHtml', 'renderSwitchVlanPoliciesHtml',
    stripFnMatch[0] + '\n' + dcCardFnMatch[0] + '\nreturn renderDcCardHtml;'
  )(
    s => String(s || ''),
    s => String(s || ''),
    v => !!v,
    () => false,
    (sw, ps) => '<div class="mock-ports">' + ps.length + '</div>',
    () => '<div class="mock-vlans"></div>'
  );
  const alphaDcId = preDc.dcId;
  const dcEntry = {
    dc: llInv.dataCenters.find(d => d.DC_ID === alphaDcId),
    racks: llInv.racks.filter(r => r.DC_ID === alphaDcId).map(r => ({
      rack: r,
      switches: llInv.switches.filter(s => s.RACK_ID === r.RACK_ID)
    }))
  };
  const firstAlphaSwId = dcEntry.racks.flatMap(r => r.switches)[0].SWITCH_ID;
  const dcCollapsedHtml = dcCardFactory(dcEntry, llInv.ports, llInv.vlans, true, false, { expandedDataCenters: {}, expandedSwitches: {} });
  assert.ok(dcCollapsedHtml.includes('▾ Show All') && !dcCollapsedHtml.includes('mock-ports'), 'Collapsed DC must show Show All button and compact switch strip without full port grid');
  const dcExpandedHtml = dcCardFactory(dcEntry, llInv.ports, llInv.vlans, true, false, { expandedDataCenters: { [alphaDcId]: true }, expandedSwitches: {} });
  assert.ok(dcExpandedHtml.includes('▴ Show Less') && dcExpandedHtml.includes('▾ Show More') && !dcExpandedHtml.includes('mock-ports'), 'Expanded DC must show Switch list with Show More first without immediately rendering port/VLAN grids');
  const dcSwitchExpandedHtml = dcCardFactory(dcEntry, llInv.ports, llInv.vlans, true, false, { expandedDataCenters: { [alphaDcId]: true }, expandedSwitches: { [firstAlphaSwId]: true } });
  assert.ok(dcSwitchExpandedHtml.includes('▴ Show Less') && dcSwitchExpandedHtml.includes('mock-ports'), 'Expanded Switch (Show More clicked) must render switch port grid and VLAN policies');
  assert.ok(scriptBody.includes('function toggleSwitchExpand(') && scriptBody.includes('function openDcSwitchFromStrip('), 'Switch expand toggle helpers must exist in Scripts.html');

  console.log('16. Testing Arista EOS 52-Port CLI Config Parser, Credential Sanitizer, Sync & Idempotency...');
  // Verify sensitive lines (secrets, passwords, SNMP community) are never parsed or stored
  const sensitiveSample = [
    '! device: SW-ARISTA-DEMO-05 (DCS-7050S-52, EOS-4.9.8.1)',
    'enable secret 5 $1$FAKEHASH$secret123',
    'username admin secret 5 $1$FAKEADMIN$secret456',
    'snmp-server community SECRET-RO-COMM ro',
    'snmp-server location Demo Hall Rack 01',
    'vlan 2',
    '   name MGMT',
    'interface Vlan2',
    '   ip address 10.199.0.45/24'
  ].join('\n');
  const parsedSanitized = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_(sensitiveSample)));
  assert.strictEqual(parsedSanitized.meta.hostname, 'SW-ARISTA-DEMO-05');
  assert.strictEqual(parsedSanitized.meta.model, 'DCS-7050S-52');
  assert.strictEqual(parsedSanitized.meta.managementIp, '10.199.0.45');
  assert.strictEqual(JSON.stringify(parsedSanitized).includes('FAKEHASH'), false);
  assert.strictEqual(JSON.stringify(parsedSanitized).includes('SECRET-RO-COMM'), false);

  // When optional production seed is excluded, seed mode gracefully returns skipped
  const seedCoreSkip = llGas.apiImportSwitchCliConfig(llTok, { mode: 'seed_cli_primary' });
  assert.strictEqual(seedCoreSkip.skipped, true);

  // Build synthetic 52-port Arista EOS CLI output (100% dummy descriptions & IPs)
  const aristaDemoLines = [
    '! device: SW-ARISTA-DEMO-05 (DCS-7050S-52, EOS-4.9.8.1)',
    'Port      Name              Status       Vlan        Duplex  Speed Type',
    'Et1       BACKHAUL-DEMO-1   connected    68            full    10G 10GBASE-LR',
    'Et2       BACKHAUL-DEMO-2   connected    59            full    10G 10GBASE-LR',
    'Et6       BACKHAUL-DEMO-TRK connected    trunk         full    10G 10GBASE-LR',
    'Et9       BACKHAUL-FIBERNET connected    3908          full    10G 10GBASE-LR',
    'Et14      BACKHAUL-SIBLING  connected    trunk         full    10G 10GBASE-LR',
    'Et15      BACKHAUL-MAJU     connected    3917          full    10G 10GBASE-LR',
    'Et16      BACKHAUL-MEDIA    connected    3921          full    10G 10GBASE-LR',
    'Et18      BACKHAUL-DEMO-18  connected    60            full    10G 10GBASE-LR',
    'Et33      DEMO-STANDBY-XE0  notconnect   trunk         full    10G Not Present',
    'Et34      DEMO-STANDBY-XE1  notconnect   trunk         full    10G Not Present'
  ];
  for (let p = 1; p <= 52; p++) {
    if ([1, 2, 6, 9, 14, 15, 16, 18, 33, 34, 40, 41, 45, 47, 48, 49, 50, 51, 52].includes(p)) continue;
    aristaDemoLines.push(`Et${p}                        notconnect   1             full    10G Not Present`);
  }
  aristaDemoLines.push('Et40      BONDING-EDGE-1    connected    in Po2        full    10G 10GBASE-LR');
  aristaDemoLines.push('Et41      BONDING-EDGE-2    connected    in Po2        full    10G 10GBASE-LR');
  aristaDemoLines.push('Et45      UPLINK-CORE-01    connected    trunk         full    10G 10GBASE-LR');
  aristaDemoLines.push('Et47      DEMO-SHUT-PORT    disabled     1             full    10G Not Present');
  aristaDemoLines.push('Et48      UPLINK-CORE-02    connected    trunk         full    10G 10GBASE-LR');
  for (let p = 49; p <= 52; p++) aristaDemoLines.push(`Et${p}      ARISTA100G-LAG    connected    in Po1        full    10G 10GBASE-LR`);
  aristaDemoLines.push('Po1       UPLINK-LAG-40G    connected    trunk         full  40000 N/A');
  aristaDemoLines.push('Po2       UPLINK-LAG-20G    connected    trunk         full  20000 N/A');
  aristaDemoLines.push(
    'vlan 2\n   name MGMT',
    'vlan 59\n   name BACKHAUL-DEMO-2',
    'vlan 60\n   name BACKHAUL-DEMO-18',
    'vlan 68\n   name BACKHAUL-DEMO-1',
    'vlan 3060-3065\n   name DEMO-SIBLING-SET',
    'vlan 3905\n   name DEMO-TRUNK-3905',
    'vlan 3908\n   name PT_DEMO_FIBERNET',
    'vlan 3917\n   name BACKHAUL-MAJU',
    'vlan 3921\n   name BACKHAUL-MEDIA',
    'interface Port-Channel1\n   description UPLINK-CORE-40G\n   switchport mode trunk\n   switchport trunk allowed vlan 2,59,60,68,3905,3908,3917,3921',
    'interface Port-Channel2\n   description UPLINK-DIST-20G\n   switchport mode trunk\n   switchport trunk allowed vlan 2,3060-3065',
    'interface Ethernet1\n   description BACKHAUL-DEMO-1\n   switchport dot1q-tunnel native vlan 68\n   switchport mode dot1q-tunnel',
    'interface Ethernet2\n   description BACKHAUL-DEMO-2\n   switchport dot1q-tunnel native vlan 59\n   switchport mode dot1q-tunnel',
    'interface Ethernet6\n   description BACKHAUL-DEMO-TRK\n   switchport trunk allowed vlan 3905\n   switchport mode trunk',
    'interface Ethernet9\n   description BACKHAUL-FIBERNET\n   switchport dot1q-tunnel native vlan 3908\n   switchport mode dot1q-tunnel',
    'interface Ethernet14\n   description BACKHAUL-SIBLING\n   switchport trunk allowed vlan 3060,3061,3065\n   switchport mode trunk',
    'interface Ethernet15\n   description BACKHAUL-MAJU\n   switchport dot1q-tunnel native vlan 3917\n   switchport mode dot1q-tunnel',
    'interface Ethernet16\n   description BACKHAUL-MEDIA\n   switchport dot1q-tunnel native vlan 3921\n   switchport mode dot1q-tunnel',
    'interface Ethernet18\n   description BACKHAUL-DEMO-18\n   switchport dot1q-tunnel native vlan 60\n   switchport mode dot1q-tunnel',
    'interface Ethernet33\n   description DEMO-STANDBY-XE0\n   switchport mode trunk',
    'interface Ethernet34\n   description DEMO-STANDBY-XE1\n   switchport mode trunk',
    'interface Ethernet40\n   description BONDING-EDGE-1\n   channel-group 2 mode active',
    'interface Ethernet41\n   description BONDING-EDGE-2\n   channel-group 2 mode active',
    'interface Ethernet45\n   description UPLINK-CORE-01\n   switchport mode trunk',
    'interface Ethernet47\n   description DEMO-SHUT-PORT\n   shutdown',
    'interface Ethernet48\n   description UPLINK-CORE-02\n   switchport mode trunk',
    'interface Ethernet49\n   description ARISTA100G-LAG\n   channel-group 1 mode active',
    'interface Ethernet50\n   description ARISTA100G-LAG\n   channel-group 1 mode active',
    'interface Ethernet51\n   description ARISTA100G-LAG\n   channel-group 1 mode active',
    'interface Ethernet52\n   description ARISTA100G-LAG\n   channel-group 1 mode active',
    'interface Vlan2\n   ip address 10.199.0.45/24'
  );

  const cliRes = llGas.apiImportSwitchCliConfig(llTok, {
    mode: 'text',
    switchId: preSw.switchId,
    cliText: aristaDemoLines.join('\n')
  });
  console.log('    ' + cliRes.message);
  assert.strictEqual(cliRes.success, true);
  assert.strictEqual(cliRes.switchId, preSw.switchId);
  assert.strictEqual(cliRes.connectedPorts, 16);
  assert.strictEqual(cliRes.downPorts, 1);

  // Verify post-sync SW-ARISTA-DEMO-05 inventory state
  const postInv = llGas.apiGetInventoryOverview(llTok);
  const postSw5 = postInv.switches.find(s => s.SWITCH_ID === preSw.switchId);
  assert.strictEqual(postSw5.MANAGEMENT_IP, '10.199.0.45');

  const postSw5AllPorts = postInv.ports.filter(p => p.SWITCH_ID === preSw.switchId);
  const postSw5Ports = postSw5AllPorts.filter(p => !p.IS_BONDING);
  const postSw5Bondings = postSw5AllPorts.filter(p => p.IS_BONDING);
  assert.strictEqual(postSw5Ports.length, 52, 'SW-ARISTA-DEMO-05 must keep exact 52 physical ports with zero duplicates');
  assert.strictEqual(postSw5Ports.filter(p => p.PORT_TYPE === '10G SFP+').length, 52);
  assert.strictEqual(postSw5Bondings.length, 2, 'SW-ARISTA-DEMO-05 must sync Po1 and Po2 logical bonding rows');
  assert.strictEqual(postSw5Bondings.map(b => b.PORT_NAME).sort().join(','), 'Po1,Po2');
  assert.strictEqual(postSw5Ports.filter(p => p.BONDING_GROUP === 'Po1').length, 4, 'Po1 must have 4 member ports (Et49-52)');
  assert.strictEqual(postSw5Ports.filter(p => p.BONDING_GROUP === 'Po2').length, 2, 'Po2 must have 2 member ports (Et40-41)');
  assert.strictEqual(postSw5.BONDING_SPEC.prefix, 'Po');
  assert.strictEqual(postSw5.BONDING_SPEC.nextSuggestedName, 'Po3');

  const downPorts = postSw5Ports.filter(p => p.OPERATIONAL_STATUS === 'Down');
  assert.strictEqual(downPorts.length, 1, 'Exactly 1 shutdown port (Et47 DEMO-SHUT-PORT)');
  assert.strictEqual(downPorts[0].PORT_NAME, 'Ethernet1/47');
  assert.strictEqual(downPorts[0].IS_OCCUPIED, false);

  const occupiedPorts = postSw5Ports.filter(p => p.OPERATIONAL_STATUS !== 'Down' && p.IS_OCCUPIED);
  assert.strictEqual(occupiedPorts.length, 16);
  const p33 = postSw5Ports.find(p => p.PORT_NAME === 'Ethernet1/33');
  assert.strictEqual(p33.IS_OCCUPIED, false, 'notconnect standby uplink Et33 must remain grey (not falsely green)');
  assert.ok(p33.NOTES.includes('DEMO-STANDBY-XE0'), 'notconnect standby description preserved in port NOTES');

  // Verify VLAN policies & running-config corrections on existing interconnections
  const postSw5Vlans = postInv.vlans.filter(v => v.SWITCH_ID === preSw.switchId);
  assert.ok(postSw5Vlans.length >= 13);
  assert.ok(postSw5Vlans.some(v => Number(v.VLAN_ID) === 3917 && v.VLAN_NAME.includes('MAJU')));

  const sw5Conns = llGas.apiGetInterconnections(llTok, {}).filter(c => c.SWITCH_ID === preSw.switchId);
  const demo6Con = sw5Conns.find(c => c.PORT_NAME === 'Ethernet1/6');
  assert.strictEqual(demo6Con.VLAN_MODE, 'Trunk', 'Et6 corrected to Trunk');
  assert.strictEqual(String(demo6Con.ALLOWED_VLANS), '3905');

  const majuCon = sw5Conns.find(c => c.PORT_NAME === 'Ethernet1/15');
  assert.strictEqual(majuCon.VLAN_MODE, 'QinQ');
  assert.strictEqual(String(majuCon.VLAN_ID), '3917', 'Et15 corrected from CSV 3921 to running-config 3917');

  // Verify Et14 BACKHAUL-SIBLING bound portless siblings (3060, 3061) + main (3065) cleanly as Trunk
  const siblingConns = sw5Conns.filter(c => c.CUSTOMER_NAME.includes('Sibling Net'));
  assert.strictEqual(siblingConns.length, 3);
  assert.ok(siblingConns.every(c => c.PORT_NAME === 'Ethernet1/14' && c.VLAN_MODE === 'Trunk'), 'All 3 sibling sites must bind to Et14 as Trunk');
  assert.strictEqual(siblingConns.map(c => String(c.ALLOWED_VLANS)).sort().join(','), '3060,3061,3065');

  // Verify idempotency on second text import run
  const cliRes2 = llGas.apiImportSwitchCliConfig(llTok, { mode: 'text', switchId: preSw.switchId, cliText: aristaDemoLines.join('\n') });
  assert.strictEqual(cliRes2.portsCreated, 0);
  assert.strictEqual(cliRes2.vlansCreated, 0);
  assert.strictEqual(cliRes2.customersCreated, 0);
  assert.strictEqual(cliRes2.connectionsCreated, 0);
  assert.strictEqual(cliRes2.connectionsUpdated, 0);

  // Verify arbitrary CLI text import mode strips secrets & updates notes safely
  const customCliRes = llGas.apiImportSwitchCliConfig(llTok, {
    mode: 'text',
    switchId: preSw.switchId,
    cliText: [
      'enable secret 5 $1$NEVERSTORE$xyz',
      'snmp-server community NEVERSTORE_COMM ro',
      'interface Ethernet26',
      '   description SPARE-TEST-LINK'
    ].join('\n')
  });
  assert.strictEqual(customCliRes.success, true);
  const p26After = llGas.apiGetPortsBySwitch(llTok, preSw.switchId, true).find(p => p.PORT_NAME === 'Ethernet1/26');
  assert.ok(p26After.NOTES.includes('SPARE-TEST-LINK'));
  assert.strictEqual(p26After.NOTES.includes('NEVERSTORE'), false);

  // Verify manual CLI import button is removed from Switch card in favor of SNMP auto-discovery
  assert.ok(!dcExpandedHtml.includes('openSwitchCliImportModal') && dcExpandedHtml.includes('openMasterSwitchModal'), 'Switch card must not render manual CLI import button');

  console.log('17. Testing Multi-Vendor Bonding Auto-Detect (Po/Ag/Eth-Trunk/ae), Breakout Deduplication & Plotting...');
  // 17a. Vendor-aware bonding prefix detection
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Arista', 'DCS-7050S-52-R', 'SW-ARISTA-DEMO-04', []).prefix, 'Po');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Cisco', 'Nexus 93180YC', 'SW-N9K-DEMO-01', []).prefix, 'Po');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Ruijie', 'RG-S5750', 'SW-RUIJIE-BETA-DEMO', []).prefix, 'Ag');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Huawei', 'CE6810-48S4Q-EI', 'SW-HW-DEMO-01', []).prefix, 'Eth-Trunk');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Juniper', 'QFX5200-32C', 'SW-QFX-DEMO-01', []).prefix, 'ae');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Juniper', 'QFX5200-32C', 'SW-QFX-DEMO-01', []).nextSuggestedName, 'ae0');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('MikroTik', 'CRS328-24P-4S+', 'SW-MT-DEMO-01', []).prefix, 'bonding');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('H3C', 'S5820', 'SW-H3C-DEMO-01', []).prefix, 'BAGG');
  assert.strictEqual(llGas.detectSwitchBondingSpec_('Aruba', '8320', 'SW-ARUBA-DEMO-01', []).prefix, 'lag');

  // 17b. Multi-vendor CLI parsing (Ruijie Ag, Huawei Eth-Trunk, Juniper ae)
  const parsedRuijie = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_([
    'hostname SW-RUIJIE-BETA-DEMO',
    'interface AggregatePort 1',
    ' description UPLINK-DEMO-CORE',
    ' switchport mode trunk',
    ' switchport trunk allowed vlan 2,3918',
    '!',
    'interface TenGigabitEthernet 0/1',
    ' description LAG-CORE-1',
    ' port-group 1 mode active',
    '!',
    'interface TenGigabitEthernet 0/2',
    ' description LAG-CORE-2',
    ' port-group 1 mode active'
  ].join('\n'))));
  assert.strictEqual(parsedRuijie.bondingList.length, 1);
  assert.strictEqual(parsedRuijie.bondingList[0].name, 'Ag1');
  assert.strictEqual(parsedRuijie.interfaces.filter(i => i.channelGroup === 'Ag1').length, 2);

  const parsedHuawei = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_([
    'sysname SW-HW-DEMO-01',
    'vlan batch 2 100 to 102',
    'interface Eth-Trunk1',
    ' description UPLINK-DEMO-GAMMA',
    ' port link-type trunk',
    ' port trunk allow-pass vlan 2 100 to 102',
    '#',
    'interface 10GE1/0/1',
    ' eth-trunk 1',
    '#',
    'interface 10GE1/0/2',
    ' eth-trunk 1',
    '#',
    '10GE1/0/1  up  up',
    '10GE1/0/2  up  up',
    'Eth-Trunk1  up  up'
  ].join('\n'))));
  assert.strictEqual(parsedHuawei.bondingList.length, 1);
  assert.strictEqual(parsedHuawei.bondingList[0].name, 'Eth-Trunk1');
  assert.strictEqual(parsedHuawei.bondingList[0].isConnected, true);
  assert.ok(parsedHuawei.vlans.some(v => v.vlanId === 100) && parsedHuawei.vlans.some(v => v.vlanId === 102));

  const parsedJuniper = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_([
    'set system host-name SW-QFX-DEMO-01',
    'set interfaces et-0/0/30 ether-options 802.3ad ae0',
    'set interfaces et-0/0/31 ether-options 802.3ad ae0',
    'set interfaces ae0 description UPLINK-DEMO-DELTA',
    'et-0/0/30  up  up',
    'et-0/0/31  up  up',
    'ae0        up  up'
  ].join('\n'))));
  assert.strictEqual(parsedJuniper.bondingList.length, 1);
  assert.strictEqual(parsedJuniper.bondingList[0].name, 'ae0');
  assert.strictEqual(parsedJuniper.bondingList[0].description, 'UPLINK-DEMO-DELTA');
  assert.strictEqual(parsedJuniper.bondingList[0].isConnected, true);

  // 17c. DCS-7060CX-32S (SW-ARISTA-100G-DEMO) Breakout CLI Import + Ghost Duplicate Cleanup + Accurate Mixed Rates
  const sw100gBefore = postInv.switches.find(s => s.HOSTNAME === 'SW-ARISTA-100G-DEMO');
  // Inject a simulated legacy ghost "Ethernet1/2" to prove CLI import merges & removes ghost duplicates cleanly
  llGas.apiSavePort(llTok, {
    switchId: sw100gBefore.SWITCH_ID,
    portName: 'Ethernet1/2',
    portType: '100G QSFP28',
    operationalStatus: 'Up',
    assignmentPolicy: 'Dedicated',
    portRole: 'Client'
  });
  const arista100gCliLines = [
    '! device: SW-ARISTA-100G-DEMO (DCS-7060CX-32S, EOS-4.21)',
    'Port      Name              Status       Vlan        Duplex  Speed Type'
  ];
  for (let cage = 1; cage <= 32; cage++) {
    if (cage === 29 || cage === 31 || cage === 32) {
      for (let ln = 1; ln <= 4; ln++) {
        const isPo = cage === 31;
        arista100gCliLines.push(`Et${cage}/${ln}  ${isPo ? 'DEMO-LAG-' + ln : ''}  ${isPo ? 'connected' : 'notconnect'}  ${isPo ? 'in Po10' : '1'}  full  10G  ${isPo ? '10GBASE-LR' : 'Not Present'}`);
      }
    } else if (cage === 1) {
      arista100gCliLines.push(`Et1/1  UPLINK-CORE-100G  connected  trunk  full  100G  100GBASE-LR4`);
    } else if (cage === 21) {
      arista100gCliLines.push(`Et21/1  BACKHAUL-PAIRED  connected  3918  full  10G  10GBASE-LR`);
    } else {
      arista100gCliLines.push(`Et${cage}/1  notconnect  1  full  100G  Not Present`);
    }
  }
  arista100gCliLines.push('Et33/1  notconnect  1  full  10G  Not Present');
  arista100gCliLines.push('Et34/1  notconnect  1  full  10G  Not Present');
  arista100gCliLines.push('Po10  SW-DEMO-LAG  connected  trunk  full  40000  N/A');
  arista100gCliLines.push('interface Port-Channel10');
  arista100gCliLines.push('   description SW-DEMO-LAG');
  arista100gCliLines.push('   switchport mode trunk');
  arista100gCliLines.push('   switchport trunk allowed vlan 2,3918');
  arista100gCliLines.push('interface Ethernet21/1');
  arista100gCliLines.push('   description BACKHAUL-PAIRED');
  arista100gCliLines.push('   switchport access vlan 3918');
  arista100gCliLines.push('   switchport mode dot1q-tunnel');
  for (let ln = 1; ln <= 4; ln++) {
    arista100gCliLines.push(`interface Ethernet31/${ln}`);
    arista100gCliLines.push(`   description DEMO-LAG-${ln}`);
    arista100gCliLines.push('   channel-group 10 mode active');
  }
  arista100gCliLines.push('interface Vlan2');
  arista100gCliLines.push('   ip address 10.199.0.32/24');

  const a100Res = llGas.apiImportSwitchCliConfig(llTok, {
    mode: 'text',
    switchId: sw100gBefore.SWITCH_ID,
    cliText: arista100gCliLines.join('\n')
  });
  console.log('    ' + a100Res.message);
  assert.strictEqual(a100Res.success, true);
  assert.strictEqual(a100Res.bondingSynced, 1);
  assert.ok(a100Res.cleanedDuplicates >= 1, 'Ghost duplicate Ethernet1/2 must be cleaned up automatically');

  const sw100gAfterPorts = llGas.apiGetPortsBySwitch(llTok, sw100gBefore.SWITCH_ID, true);
  const sw100gPhys = sw100gAfterPorts.filter(p => !p.IS_BONDING);
  const sw100gLags = sw100gAfterPorts.filter(p => p.IS_BONDING);
  assert.strictEqual(sw100gPhys.length, 43, 'DCS-7060CX-32S must have exact 43 physical+breakout ports (32 cages + 9 sub-lanes + 2 SFP+), zero ghosts');
  assert.strictEqual(sw100gPhys.some(p => p.PORT_NAME === 'Ethernet1/2' || p.PORT_NAME === 'Ethernet2'), false, 'Legacy unslashed/slot-1 ghosts must not remain');
  assert.strictEqual(sw100gPhys.find(p => p.PORT_NAME === 'Ethernet1/1').PORT_TYPE, '100G QSFP28');
  assert.strictEqual(sw100gPhys.find(p => p.PORT_NAME === 'Ethernet31/1').PORT_TYPE, '10G SFP+');
  assert.strictEqual(sw100gPhys.find(p => p.PORT_NAME === 'Ethernet33/1').PORT_TYPE, '10G SFP+');
  assert.strictEqual(sw100gLags.length, 1);
  assert.strictEqual(sw100gLags[0].PORT_NAME, 'Po10');
  assert.strictEqual(sw100gPhys.filter(p => p.BONDING_GROUP === 'Po10').length, 4);

  // 17d. Bonding CRUD (apiSaveSwitchBonding / apiDeleteSwitchBonding) on Ruijie switch
  const rjPortsBefore = llGas.apiGetPortsBySwitch(llTok, swRuijie.SWITCH_ID, true).filter(p => !p.IS_BONDING);
  const m1 = rjPortsBefore[0];
  const m2 = rjPortsBefore[1];
  const saveLagRes = llGas.apiSaveSwitchBonding(llTok, {
    switchId: swRuijie.SWITCH_ID,
    bondingName: 'Ag1',
    portRole: 'Uplink',
    operationalStatus: 'Up',
    assignmentPolicy: 'Trunk',
    targetDescription: 'UPLINK-DEMO-CORE',
    memberPortIds: [m1.PORT_ID, m2.PORT_ID]
  });
  assert.strictEqual(saveLagRes.success, true);
  assert.strictEqual(saveLagRes.bondingName, 'Ag1');
  assert.strictEqual(saveLagRes.memberCount, 2);

  const rjPortsAfterAdd = llGas.apiGetPortsBySwitch(llTok, swRuijie.SWITCH_ID, true);
  assert.strictEqual(rjPortsAfterAdd.filter(p => !p.IS_BONDING && p.BONDING_GROUP === 'Ag1').length, 2);
  assert.ok(rjPortsAfterAdd.some(p => p.IS_BONDING && p.PORT_NAME === 'Ag1'));

  // Rename Ag1 -> Ag2
  const renameLagRes = llGas.apiSaveSwitchBonding(llTok, {
    portId: saveLagRes.portId,
    previousName: 'Ag1',
    switchId: swRuijie.SWITCH_ID,
    bondingName: 'Ag2',
    portRole: 'Uplink',
    operationalStatus: 'Up',
    assignmentPolicy: 'Trunk',
    targetDescription: 'UPLINK-DEMO-CORE-V2',
    memberPortIds: [m1.PORT_ID, m2.PORT_ID]
  });
  assert.strictEqual(renameLagRes.bondingName, 'Ag2');
  assert.strictEqual(llGas.apiGetPortsBySwitch(llTok, swRuijie.SWITCH_ID, true).filter(p => !p.IS_BONDING && p.BONDING_GROUP === 'Ag2').length, 2);

  // Delete / Ungroup Ag2 (physical ports preserved)
  const delLagRes = llGas.apiDeleteSwitchBonding(llTok, { portId: saveLagRes.portId, switchId: swRuijie.SWITCH_ID, bondingName: 'Ag2' });
  assert.strictEqual(delLagRes.success, true);
  assert.strictEqual(delLagRes.detachedCount, 2);
  const rjPortsAfterDel = llGas.apiGetPortsBySwitch(llTok, swRuijie.SWITCH_ID, true);
  assert.strictEqual(rjPortsAfterDel.filter(p => !p.IS_BONDING).length, rjPortsBefore.length, 'Physical ports must remain intact after ungrouping bonding');
  assert.strictEqual(rjPortsAfterDel.some(p => p.IS_BONDING && p.PORT_NAME === 'Ag2'), false);

  // 17e. Verify manual Switch CLI import modal & handlers are completely removed from frontend
  const componentsHtml = fs.readFileSync(path.join(ROOT, 'src/frontend/partials/Components.html'), 'utf8');
  assert.ok(!componentsHtml.includes('id="switchCliImportModal"') && !scriptBody.includes('openSwitchCliImportModal'), 'Manual Switch CLI import modal must be removed in favor of full SNMP auto-discovery');

  // 17f. Verify frontend renderSwitchPortsPanelHtml plots Bonding strip & physical member tags per vendor
  const renderBundleSrc = [
    'isBondingPortClient',
    'parsePortSpeedGbpsClient',
    'formatCompactBondingTag',
    'detectSwitchBondingSpecClient',
    'buildSwitchBondingGroups',
    'getChassisPortNumber',
    'buildPortJackSvg',
    'extractPortVlanDisplay',
    'renderChassisPortSlotHtml',
    'renderSwitchBondingStripHtml',
    'renderSwitchPortsPanelHtml'
  ].map(fn => {
    const m = scriptBody.match(new RegExp('function ' + fn + '\\([\\s\\S]*?\\n\\}'));
    assert.ok(m, 'Missing frontend helper: ' + fn);
    return m[0];
  }).join('\n');

  const renderPortsPanelFn = new Function(
    'state', 'escapeHtml', 'shortPortLabel', 'isPortDownStatus', 'detectSwitchHardwareSpec', 'renderPortsDetailTableHtml',
    renderBundleSrc + '\nreturn renderSwitchPortsPanelHtml;'
  )(
    { permissions: { 'master:manage': true }, switchPortViewMode: {} },
    s => String(s || ''),
    s => String(s || ''),
    st => ['inactive', 'down', 'faulty'].includes(String(st || '').toLowerCase()),
    () => null,
    () => ''
  );

  const sw5PanelHtml = renderPortsPanelFn(postSw5, postSw5AllPorts, { mode: 'inventory' });
  assert.ok(sw5PanelHtml.includes('Ports (52)'), 'Demo 52-port switch panel must display exact 52 physical ports');
  assert.ok(sw5PanelHtml.includes('Semua (52)') && sw5PanelHtml.includes('Gabung'), 'Switch port panel must expose quick NMS filter bar & Gabung split view');
  assert.ok(sw5PanelHtml.includes('PORT-CHANNEL / Po (2)'), 'Demo 52-port switch panel must plot 2 Port-Channels');
  assert.ok(sw5PanelHtml.includes('40G (4×10G)') && sw5PanelHtml.includes('20G (2×10G)'), 'Demo 52-port switch panel must compute aggregate bandwidth for Po1 & Po2');
  assert.ok(sw5PanelHtml.includes('slot-lag-c0') && sw5PanelHtml.includes('Po1') && sw5PanelHtml.includes('Po2'), 'Physical member slots must carry color-coded lag indicator without stretching layout');
  assert.ok(sw5PanelHtml.includes('openPortPreviewPopover(event,'), 'Inventory chassis port slots must open pinned screenshot-ready preview popover on click');
  assert.strictEqual(scriptBody.includes('Siap tangkapan layar'), false, 'Port preview popover must not show "Siap tangkapan layar" caption');
  assert.strictEqual(sw5PanelHtml.includes('has-lag') || sw5PanelHtml.includes('sw-slot-lag-spacer') || sw5PanelHtml.includes('Rapikan Port'), false, 'Default compact layout must not add stretched has-lag spacers or Rapikan Port button');

  // 17g. Verify Ruijie Te0/ & Fo0/ auto-detection (both specific models and generic XXS+YQXS patterns), CLI parsing & VSU stack
  const rj6220Spec = llGas.detectSwitchPortSpec_('Ruijie', 'RG-S6220-48XS6QXS', 'SW-RUIJIE-DEMO-01');
  assert.strictEqual(rj6220Spec.portCount, 54);
  assert.strictEqual(rj6220Spec.prefix, 'Te0/');
  assert.strictEqual(rj6220Spec.banks[0].prefix, 'Te0/');
  assert.strictEqual(rj6220Spec.banks[1].prefix, 'Fo0/');
  assert.strictEqual(rj6220Spec.banks[1].portType, '40G QSFP+');

  const rjGenericQxs = llGas.detectSwitchPortSpec_('Ruijie', 'RG-S6000C-48XS4QXS', 'SW-RUIJIE-02');
  assert.strictEqual(rjGenericQxs.portCount, 52);
  assert.strictEqual(rjGenericQxs.banks[0].prefix, 'Te0/');
  assert.strictEqual(rjGenericQxs.banks[0].portType, '10G SFP+');
  assert.strictEqual(rjGenericQxs.banks[1].prefix, 'Fo0/');
  assert.strictEqual(rjGenericQxs.banks[1].portType, '40G QSFP+');

  const parsedVsu = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_([
    'TenGigabitEthernet 1/0/1   CORE-SW1   up  trunk Full 10G fiber',
    'TenGigabitEthernet 2/0/1   CORE-SW2   up  trunk Full 10G fiber',
    'FortyGigabitEthernet 1/0/49 UPLINK-1  up  trunk Full 40G fiber',
    'FortyGigabitEthernet 2/0/49 UPLINK-2  up  trunk Full 40G fiber'
  ].join('\n'))));
  assert.strictEqual(parsedVsu.interfaces.length, 4, 'VSU 3-part stack ports across unit 1/0 and 2/0 plus Fo1/0/49 must not collide');

  const swRuijieDemo1 = postInv.switches.find(s => s.HOSTNAME === 'SW-RUIJIE-DEMO-01');
  assert.ok(swRuijieDemo1, 'SW-RUIJIE-DEMO-01 must exist');
  const rjDemo1PortsBefore = llGas.apiGetPortsBySwitch(llTok, swRuijieDemo1.SWITCH_ID, true);
  assert.ok(rjDemo1PortsBefore.some(p => p.PORT_NAME === 'Te0/20'), 'SW-RUIJIE-DEMO-01 CSV port 20 must automatically use Ruijie prefix Te0/20');
  assert.ok(rjDemo1PortsBefore.some(p => p.PORT_NAME === 'Te0/24'), 'SW-RUIJIE-DEMO-01 CSV port 24 must automatically use Ruijie prefix Te0/24');

  // Test Ruijie CLI with BOTH Te0/ and Fo0/ (including Fo0/1 not colliding with Te0/1!) + Ruijie down vs administratively down
  const rjCliRes = llGas.apiImportSwitchCliConfig(llTok, {
    mode: 'text',
    switchId: swRuijieDemo1.SWITCH_ID,
    cliText: [
      'hostname SW-RUIJIE-DEMO-01',
      'TenGigabitEthernet 0/1      BACKHAUL-TEST   up                    trunk Full 10G fiber',
      'TenGigabitEthernet 0/2                      down                  1     Unknown Unknown fiber',
      'TenGigabitEthernet 0/3      UNUSED-SHUT     administratively down 1     Unknown Unknown fiber',
      'FortyGigabitEthernet 0/1    UPLINK-CORE-1   up                    in Ag1 Full 40G fiber',
      'FortyGigabitEthernet 0/2    UPLINK-CORE-2   up                    in Ag1 Full 40G fiber',
      'AggregatePort 1             UPLINK-40G-LAG  up                    trunk Full 80G --',
      'interface AggregatePort 1',
      ' description UPLINK-40G-LAG',
      ' switchport mode trunk',
      ' switchport trunk allowed vlan 2,250-251',
      '!',
      'interface FortyGigabitEthernet 0/1',
      ' description UPLINK-CORE-1',
      ' port-group 1 mode active',
      '!',
      'interface FortyGigabitEthernet 0/2',
      ' description UPLINK-CORE-2',
      ' port-group 1 mode active'
    ].join('\n')
  });
  assert.strictEqual(rjCliRes.success, true);
  const rjI1PortsAfter = llGas.apiGetPortsBySwitch(llTok, swRuijieDemo1.SWITCH_ID, true);
  const rjTe1 = rjI1PortsAfter.find(p => p.PORT_NAME === 'Te0/1');
  const rjTe2 = rjI1PortsAfter.find(p => p.PORT_NAME === 'Te0/2');
  const rjTe3 = rjI1PortsAfter.find(p => p.PORT_NAME === 'Te0/3');
  const rjFo1 = rjI1PortsAfter.find(p => p.PORT_NAME === 'Fo0/1');
  const rjFo2 = rjI1PortsAfter.find(p => p.PORT_NAME === 'Fo0/2');
  assert.ok(rjTe1 && rjFo1 && rjFo2, 'Te0/1 and Fo0/1 must coexist without key collision');
  assert.strictEqual(rjTe1.PORT_TYPE, '10G SFP+');
  assert.strictEqual(rjFo1.PORT_TYPE, '40G QSFP+');
  assert.strictEqual(rjFo1.BONDING_GROUP, 'Ag1');
  assert.strictEqual(rjFo2.BONDING_GROUP, 'Ag1');
  assert.strictEqual(rjTe2.OPERATIONAL_STATUS, 'Up', 'Ruijie plain down = notconnect (grey), not red Down');
  assert.strictEqual(rjTe3.OPERATIONAL_STATUS, 'Down', 'Ruijie administratively down = red Down');

  // Verify Ruijie Fo0/ ports sort AFTER Te0/ ports (clean right-hand 40G QSFP+ bank)
  const rjPhysNames = rjI1PortsAfter.filter(p => !p.IS_BONDING).map(p => p.PORT_NAME);
  assert.ok(rjPhysNames.indexOf('Te0/24') < rjPhysNames.indexOf('Fo0/1'), 'Fo0/ (40G) must sort after Te0/ (10G)');

  const swRuijiePanelHtml = renderPortsPanelFn(swRuijie, rjPortsAfterDel, { mode: 'inventory' });
  assert.ok(swRuijiePanelHtml.includes('＋ Ag') && !swRuijiePanelHtml.includes('Belum ada port bonding'), 'Switch with 0 bondings must stay clean in default layout without empty bonding placeholder box');

  const swHuaweiMock = { SWITCH_ID: 'SW-HW', HOSTNAME: 'SW-HW-DEMO-01', VENDOR: 'Huawei', MODEL: 'CE6810-48S4Q-EI' };
  const swHuaweiPanelHtml = renderPortsPanelFn(swHuaweiMock, [], { mode: 'inventory' });
  assert.ok(swHuaweiPanelHtml.includes('Buat') || swHuaweiPanelHtml.includes('SW-HW-DEMO-01'));
  const swHuaweiWithPortHtml = renderPortsPanelFn(swHuaweiMock, [{ PORT_ID: 'P1', SWITCH_ID: 'SW-HW', PORT_NAME: '10GE1/0/1', PORT_TYPE: '10G SFP+', OPERATIONAL_STATUS: 'Up', PORT_ROLE: 'Client' }], { mode: 'inventory' });
  assert.ok(swHuaweiWithPortHtml.includes('＋ Eth-Trunk'), 'Huawei switch must auto-detect Eth-Trunk bonding button label');

  const swJuniperMock = { SWITCH_ID: 'SW-JN', HOSTNAME: 'SW-QFX-DEMO-01', VENDOR: 'Juniper', MODEL: 'QFX5200-32C' };
  const swJuniperHtml = renderPortsPanelFn(swJuniperMock, [{ PORT_ID: 'P2', SWITCH_ID: 'SW-JN', PORT_NAME: 'et-0/0/0', PORT_TYPE: '100G QSFP28', OPERATIONAL_STATUS: 'Up', PORT_ROLE: 'Client' }], { mode: 'inventory' });
  assert.ok(swJuniperHtml.includes('＋ ae'), 'Juniper switch must auto-detect ae bonding button label');

  console.log('18. Testing Ruijie RGOS 54-Port Snapshot Sync, Sanitizer, Duplicate Cleanup & Bulk Prefix Replace...');
  // 18a. Sanitizer strips Ruijie password formats
  const rjSeedSkip = llGas.apiImportSwitchCliConfig(llTok, { mode: 'seed_cli_secondary' });
  assert.strictEqual(rjSeedSkip.skipped, true);
  const parsedRjSan = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_([
    'hostname SW-RUIJIE-DEMO-01',
    'install 0 RG-S6220-48XS6QXS-H',
    'username testuser password FAKEPASS_NEVER_STORE',
    'enable password FAKEENABLE_NEVER_STORE',
    'vlan range 1,75,253-255',
    'interface TenGigabitEthernet 0/19',
    ' switchport mode dot1q-tunnel',
    ' switchport dot1q-tunnel allowed vlan add untagged 442',
    ' switchport dot1q-tunnel native vlan 442',
    'interface VLAN 2',
    ' ip address 10.199.0.51 255.255.255.0',
    'interface VLAN 2109',
    ' ip address 10.199.14.1 255.255.255.0'
  ].join('\n'))));
  assert.strictEqual(JSON.stringify(parsedRjSan).includes('FAKEPASS'), false);
  assert.strictEqual(JSON.stringify(parsedRjSan).includes('FAKEENABLE'), false);
  assert.strictEqual(parsedRjSan.meta.model, 'RG-S6220-48XS6QXS-H');
  assert.strictEqual(parsedRjSan.meta.vendor, 'Ruijie');
  assert.strictEqual(parsedRjSan.meta.managementIp, '10.199.0.51', 'Must keep VLAN 2 MGMT IP rather than overwriting with VLAN 2109');
  assert.ok(parsedRjSan.vlans.some(v => v.vlanId === 75) && parsedRjSan.vlans.some(v => v.vlanId === 254), 'vlan range must expand into MASTER_VLAN');
  const parsedIf19 = parsedRjSan.interfaces.find(i => i.rawPort === 'TenGigabitEthernet0/19');
  assert.strictEqual(parsedIf19.vlanMode, 'QinQ');
  assert.strictEqual(parsedIf19.vlanId, '442');

  // 18b. Fresh sandbox testing duplicate port boards (48 Gi0/ + 48 Ethernet1/ -> 54 consolidated Te0/ + Fo0/)
  const rjBox = createGasSandbox();
  const rjTok = bootstrapSuperAdminForTest(rjBox).sessionToken;
  rjBox.apiImportLocalLoopCsv(rjTok, { mode: 'seed' });
  const rjSwObj = rjBox.apiGetInventoryOverview(rjTok).switches.find(s => s.HOSTNAME === 'SW-RUIJIE-DEMO-01');
  rjBox.apiGenerateSwitchPorts(rjTok, { switchId: rjSwObj.SWITCH_ID, portCount: 48, prefix: 'Gi0/', startNumber: 1, portType: '10G SFP+' });
  rjBox.apiGenerateSwitchPorts(rjTok, { switchId: rjSwObj.SWITCH_ID, portCount: 48, prefix: 'Ethernet1/', startNumber: 1, portType: '10G SFP+' });
  assert.strictEqual(rjBox.apiGetPortsBySwitch(rjTok, rjSwObj.SWITCH_ID, true).length, 98, 'Simulated pre-fix duplicate count should be 98 (2+48+48)');

  const rjDemoCliLines = [
    'hostname SW-RUIJIE-DEMO-01',
    'install 0 RG-S6220-48XS6QXS-H'
  ];
  for (let i = 1; i <= 48; i++) {
    if (i <= 5) rjDemoCliLines.push(`TenGigabitEthernet 0/${i}   up   up   RO-DEMO-${i}`);
    else if (i === 20) rjDemoCliLines.push('TenGigabitEthernet 0/20  up   up   XCONN-DEMO-BETA');
    else if (i === 24) rjDemoCliLines.push('TenGigabitEthernet 0/24  up   up   BACKHAUL-DUALVLAN');
    else if (i >= 30 && i <= 39) rjDemoCliLines.push(`TenGigabitEthernet 0/${i}  up   up   RO-UPSTREAM-${i}`);
    else rjDemoCliLines.push(`TenGigabitEthernet 0/${i}  down up   `);
  }
  for (let f = 49; f <= 54; f++) {
    rjDemoCliLines.push(`FortyGigabitEthernet 0/${f}  ${f <= 52 ? 'up' : 'down'}  up  ${f === 49 ? 'TO-CORE-DEMO-100G' : (f <= 52 ? 'UPLINK-DEMO-40G-' + f : '')}`);
  }
  rjDemoCliLines.push('vlan range 1,250-260,300,1500');
  rjDemoCliLines.push('interface TenGigabitEthernet 0/20\n switchport mode trunk\n switchport trunk allowed vlan 250-251,253-260');
  rjDemoCliLines.push('interface TenGigabitEthernet 0/24\n switchport mode trunk\n switchport trunk allowed vlan 300,1500');
  rjDemoCliLines.push('interface FortyGigabitEthernet 0/49\n description TO-CORE-DEMO-100G\n switchport mode trunk');
  rjDemoCliLines.push('interface VLAN 2\n ip address 10.199.0.51 255.255.255.0');

  const rjSeedRes = rjBox.apiImportSwitchCliConfig(rjTok, {
    mode: 'text',
    switchId: rjSwObj.SWITCH_ID,
    cliText: rjDemoCliLines.join('\n')
  });
  console.log('    ' + rjSeedRes.message);
  assert.strictEqual(rjSeedRes.success, true);
  assert.strictEqual(rjSeedRes.connectedPorts, 21, 'Must detect exact 21 up/up links from show interface description');

  const rjCleanInv = rjBox.apiGetInventoryOverview(rjTok);
  const rjCleanSw = rjCleanInv.switches.find(s => s.SWITCH_ID === rjSwObj.SWITCH_ID);
  assert.strictEqual(rjCleanSw.MANAGEMENT_IP, '10.199.0.51');
  assert.strictEqual(rjCleanSw.MODEL, 'RG-S6220-48XS6QXS-H');
  assert.strictEqual(rjCleanSw.VENDOR, 'Ruijie');

  const rjCleanPorts = rjCleanInv.ports.filter(p => p.SWITCH_ID === rjSwObj.SWITCH_ID && !p.IS_BONDING);
  assert.strictEqual(rjCleanPorts.length, 54, 'Must consolidate 98 duplicate ports down to exact 54 (48 Te0/ + 6 Fo0/)');
  assert.strictEqual(rjCleanPorts.filter(p => p.PORT_TYPE === '10G SFP+' && /^Te0\//.test(p.PORT_NAME)).length, 48);
  assert.strictEqual(rjCleanPorts.filter(p => p.PORT_TYPE === '40G QSFP+' && /^Fo0\//.test(p.PORT_NAME)).length, 6);
  assert.strictEqual(rjCleanPorts.filter(p => !p.IS_OCCUPIED).length, 33, 'Exactly 33 down/up ports must stay grey/Kosong');
  assert.strictEqual(rjCleanPorts.filter(p => p.OPERATIONAL_STATUS === 'Down').length, 0);
  const fo49 = rjCleanPorts.find(p => p.PORT_NAME === 'Fo0/49');
  assert.ok(fo49 && fo49.PORT_ROLE === 'Uplink' && fo49.IS_OCCUPIED && fo49.UPLINK_TARGET.includes('TO-CORE-DEMO-100G'), 'Fo0/49 must be 40G QSFP+ Uplink');

  // Verify dummy client connections stayed bound without duplicates
  const swI1Conns = rjBox.apiGetInterconnections(rjTok, {}).filter(c => c.SWITCH_ID === rjSwObj.SWITCH_ID);
  assert.strictEqual(swI1Conns.length, 2, 'SW-RUIJIE-DEMO-01 must preserve exact 2 dummy client connections');
  const betaCon = swI1Conns.find(c => c.CUSTOMER_NAME.includes('Access Beta'));
  const duaVlanCon = swI1Conns.find(c => c.CUSTOMER_NAME.includes('DualVlan Tiga'));
  assert.ok(betaCon && betaCon.PORT_NAME === 'Te0/20' && betaCon.ALLOWED_VLANS === '250-251,253-260' && betaCon.KETERANGAN_DATA_CENTER.includes('Te0/20'));
  assert.ok(duaVlanCon && duaVlanCon.PORT_NAME === 'Te0/24' && duaVlanCon.ALLOWED_VLANS === '300,1500' && duaVlanCon.KETERANGAN_DATA_CENTER.includes('Te0/24'));

  // Verify idempotency on second run
  const rjSeedRes2 = rjBox.apiImportSwitchCliConfig(rjTok, { mode: 'text', switchId: rjSwObj.SWITCH_ID, cliText: rjDemoCliLines.join('\n') });
  assert.strictEqual(rjSeedRes2.portsCreated, 0);
  assert.strictEqual(rjSeedRes2.cleanedDuplicates, 0);
  assert.strictEqual(rjSeedRes2.connectionsCreated, 0);

  // 18c. Test Bulk Generate prefix replacement (replaceExistingSameSlot: true does NOT add a duplicate board underneath!)
  const swDemo4 = rjCleanInv.switches.find(s => s.HOSTNAME === 'SW-ARISTA-DEMO-04');
  rjBox.apiGenerateSwitchPorts(rjTok, { switchId: swDemo4.SWITCH_ID, portCount: 52, prefix: 'Ethernet1/', startNumber: 1, portType: '10G SFP+' });
  const repPrefixRes = rjBox.apiGenerateSwitchPorts(rjTok, {
    switchId: swDemo4.SWITCH_ID,
    portCount: 52,
    prefix: 'Et',
    startNumber: 1,
    portType: '10G SFP+',
    replaceExistingSameSlot: true
  });
  assert.strictEqual(repPrefixRes.success, true);
  assert.strictEqual(repPrefixRes.createdCount, 0, 'Replacing prefix on existing 52 ports must NOT create extra duplicate ports');
  const demo4PortsAfter = rjBox.apiGetPortsBySwitch(rjTok, swDemo4.SWITCH_ID, true).filter(p => !p.IS_BONDING);
  assert.strictEqual(demo4PortsAfter.length, 52, 'SW-ARISTA-DEMO-04 must remain exact 52 ports after prefix change');
  assert.strictEqual(demo4PortsAfter[0].PORT_NAME, 'Et1');

  // Verify #mPortBulkReplaceWrap exists and manual CLI import modal buttons were removed
  assert.ok(componentsHtml.includes('id="mPortBulkReplaceWrap"') && !componentsHtml.includes('id="btnSyncCliSeedSecondary"'));

  // ---- STAGE 19: Juniper QFX5200 Hierarchical show configuration CLI Auto-Paste & Sanitizer ----
  console.log('19. Testing Juniper QFX5200 Hierarchical show configuration Parser, Stub Filter & Auto-Paste...');
  const qfxSampleCli = [
    'demoops@SW-QFX5200-DEMO-01> show configuration',
    '## Last commit: 2026-11-19 05:10:25 UTC by tester',
    'system {',
    '    host-name SW-QFX5200-DEMO-01;',
    '    root-authentication {',
    '        encrypted-password "$6$FAKEHASH$SHOULDNEVERAPPEARANYWHERE12345"; ## SECRET-DATA',
    '    }',
    '    login {',
    '        user testops {',
    '            uid 2001;',
    '            class super-user;',
    '            authentication {',
    '                encrypted-password "$6$FAKEUSER$SECRETUSERHASH999"; ## SECRET-DATA',
    '            }',
    '        }',
    '    }',
    '}',
    'chassis {',
    '    aggregated-devices { ethernet { device-count 5; } }',
    '    inactive: auto-image-upgrade;',
    '}',
    'interfaces {',
    '    et-0/0/0 {',
    '        mtu 9216;',
    '        unit 0 {',
    '            description TO-RUIJIE-DEMO-40G-FO0/50;',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan {',
    '                    members [ default v1061',
    '                    v2740 v3904 ];',
    '                }',
    '                storm-control default;',
    '            }',
    '        }',
    '    }',
    '    xe-0/0/0:0 {',
    '        unit 0 { family ethernet-switching { vlan { members default; } storm-control default; } }',
    '    }',
    '    xe-0/0/0:1 {',
    '        unit 0 { family ethernet-switching { vlan { members default; } storm-control default; } }',
    '    }',
    '    et-0/0/1 {',
    '        unit 0 { family ethernet-switching { vlan { members default; } storm-control default; } }',
    '    }',
    '    et-0/0/6 {',
    '        description HUAWEI-DEMO-PEERING_100GE0/2/25;',
    '        unit 0 {',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan { members [ default v2740 ]; }',
    '            }',
    '        }',
    '    }',
    '    et-0/0/12 {',
    '        disable;',
    '        unit 0 {',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan { members [ default v150 ]; }',
    '            }',
    '        }',
    '    }',
    '    et-0/0/24 {',
    '        description BACKHAUL-DEMO-QINQ-3904;',
    '        flexible-vlan-tagging;',
    '        mtu 9216;',
    '        encapsulation extended-vlan-bridge;',
    '        unit 3904 {',
    '            vlan-id-list 2-4094;',
    '            input-vlan-map { push; vlan-id 3904; }',
    '            output-vlan-map pop;',
    '        }',
    '    }',
    '    et-0/0/25 {',
    '        description TO-HUAWEI-DEMO-1/0/8;',
    '        encapsulation extended-vlan-bridge;',
    '        unit 0 {',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan { members [ 2-3903 3905-4093 v3907 ]; }',
    '            }',
    '        }',
    '        unit 3904 { vlan-id 3904; }',
    '    }',
    '    et-0/0/26 {',
    '        flexible-vlan-tagging;',
    '        encapsulation extended-vlan-bridge;',
    '        unit 0 {',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan { members [ default v1061 v2740 ]; }',
    '            }',
    '        }',
    '        unit 3904 { vlan-id 3904; }',
    '    }',
    '    et-0/0/28 {',
    '        description TO-HUAWEI-LAG-DEMO_Port1;',
    '        ether-options { 802.3ad ae0; }',
    '    }',
    '    et-0/0/29 {',
    '        description TO-HUAWEI-LAG-DEMO_Port2;',
    '        ether-options { 802.3ad ae0; }',
    '        gigether-options { fec none; }',
    '    }',
    '    ae0 {',
    '        description BONDING-DEMO-CORE;',
    '        encapsulation extended-vlan-bridge;',
    '        unit 0 {',
    '            family ethernet-switching {',
    '                interface-mode trunk;',
    '                vlan { members [ 2-3903 3905-4093 v3907 ]; }',
    '            }',
    '        }',
    '        unit 3904 { vlan-id 3904; }',
    '    }',
    '    em1 { unit 0 { family inet { dhcp { vendor-id Juniper-qfx5200-32c-32q-WH00000001; } } } }',
    '    irb {',
    '        unit 0 { family inet { dhcp { vendor-id Juniper-qfx5200-32c-32q-WH00000001; } } }',
    '        unit 3 { family inet { address 10.199.86.50/24; } }',
    '        unit 980 { family inet { address 10.199.98.1/24; } }',
    '    }',
    '    lo0 { unit 0 { family inet { address 127.0.0.1/32; } } }',
    '}',
    'snmp {',
    '    community SECRET-SNMP-SHOULD-STRIP {',
    '        authorization read-write;',
    '    }',
    '}',
    'vlans {',
    '    default { vlan-id 1; l3-interface irb.0; }',
    '    v150 { description DEMO-VLAN-150; vlan-id 150; }',
    '    v1061 { description DEMO-VLAN-1061; vlan-id 1061; }',
    '    v2740 { description DEMO-VLAN-2740; vlan-id 2740; }',
    '    v3904 { vlan-id 3904; }',
    '    v3907 { description DEMO-VLAN-3907; vlan-id 3907; }',
    '}'
  ].join('\n');

  const qfxParsed = JSON.parse(JSON.stringify(llGas.parseSwitchCliConfig_(qfxSampleCli)));
  const qfxParsedStr = JSON.stringify(qfxParsed);
  assert.strictEqual(qfxParsedStr.includes('SHOULDNEVERAPPEAR') || qfxParsedStr.includes('SECRET-SNMP-SHOULD-STRIP') || qfxParsedStr.includes('SECRETUSERHASH'), false, 'Junos parser must strictly scrub encrypted passwords & SNMP communities');
  assert.strictEqual(qfxParsed.meta.vendor, 'Juniper');
  assert.strictEqual(qfxParsed.meta.model, 'QFX5200-32C');
  assert.strictEqual(qfxParsed.meta.hostname, 'SW-QFX5200-DEMO-01');
  assert.strictEqual(qfxParsed.meta.managementIp, '10.199.86.50', 'Must pick primary static IRB IP (irb.3)');
  assert.strictEqual(qfxParsed.bondingList.length, 1);
  assert.strictEqual(qfxParsed.bondingList[0].name, 'ae0');
  assert.strictEqual(qfxParsed.bondingList[0].description, 'BONDING-DEMO-CORE');
  assert.deepStrictEqual(qfxParsed.bondingList[0].members, ['et-0/0/28', 'et-0/0/29']);

  // Factory breakout stubs xe-0/0/0:0..1 must be filtered out; em1/irb/lo0 must not appear as physical ports
  assert.strictEqual(qfxParsed.interfaces.some(i => /^xe-0\/0\/0:/i.test(i.rawPort)), false, 'Default xe-0/0/0:x breakout stubs must be filtered out');
  assert.strictEqual(qfxParsed.interfaces.some(i => /^(?:em|irb|lo)/i.test(i.rawPort)), false, 'Mgmt/loopback interfaces must not become switch ports');

  const qIf0 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/0');
  const qIf1 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/1');
  const qIf6 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/6');
  const qIf12 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/12');
  const qIf24 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/24');
  const qIf25 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/25');
  const qIf26 = qfxParsed.interfaces.find(i => i.rawPort === 'et-0/0/26');
  assert.ok(qIf0 && qIf0.role === 'Uplink' && qIf0.isConnected && qIf0.allowedVlans === '1061,2740,3904');
  assert.ok(qIf1 && !qIf1.isConnected && !qIf1.isDown, 'Factory default et-0/0/1 must stay grey Kosong (notconnect)');
  assert.ok(qIf6 && qIf6.role === 'Uplink' && qIf6.description === 'HUAWEI-DEMO-PEERING_100GE0/2/25');
  assert.ok(qIf12 && qIf12.isDown && !qIf12.isConnected, 'Disabled Junos port et-0/0/12 must be marked Down (red)');
  assert.ok(qIf24 && qIf24.role === 'Client' && qIf24.vlanMode === 'QinQ' && qIf24.vlanId === '3904' && qIf24.isConnected);
  assert.ok(qIf25 && qIf25.role === 'Uplink' && qIf25.allowedVlans === '2-4093');
  assert.ok(qIf26 && qIf26.role === 'Uplink' && qIf26.isConnected, 'Unlabeled extended-vlan-bridge multi-VLAN trunk et-0/0/26 must be Uplink (no fake Customer)');
  assert.strictEqual(qfxParsed.vlans.some(v => v.vlanId === 3950), false, 'Wide trunk wildcard ranges (3905-4093) must not create unconfigured dummy VLAN rows');
  assert.strictEqual(qfxParsed.vlans.find(v => v.vlanId === 1061).name, 'DEMO-VLAN-1061');

  // Test full sync on SW-QFX5200-DEMO-01 in fresh sandbox seeded with dummy Local Loop CSV
  const qfxBox = createGasSandbox();
  const qfxTok = bootstrapSuperAdminForTest(qfxBox).sessionToken;
  qfxBox.apiImportLocalLoopCsv(qfxTok, { mode: 'seed' });
  const qfxRes = qfxBox.apiImportSwitchCliConfig(qfxTok, { mode: 'text', cliText: qfxSampleCli });
  console.log('    ' + qfxRes.message);
  assert.strictEqual(qfxRes.success, true);
  assert.strictEqual(qfxRes.customersCreated, 0, 'Must NOT invent fake customers for unlabeled QFX trunk ports');
  assert.strictEqual(qfxRes.bondingSynced, 1);

  const qfxInv = qfxBox.apiGetInventoryOverview(qfxTok);
  const swQfxDemo = qfxInv.switches.find(s => s.HOSTNAME === 'SW-QFX5200-DEMO-01');
  assert.strictEqual(swQfxDemo.MANAGEMENT_IP, '10.199.86.50');
  assert.strictEqual(swQfxDemo.VENDOR, 'Juniper');
  assert.strictEqual(swQfxDemo.MODEL, 'QFX5200-32C');

  const qfxPorts = qfxInv.ports.filter(p => p.SWITCH_ID === swQfxDemo.SWITCH_ID);
  assert.strictEqual(qfxPorts.filter(p => !p.IS_BONDING).length, 32, 'SW-QFX5200-DEMO-01 must keep exact 32 physical 100G ports');
  assert.ok(qfxPorts.every(p => p.IS_BONDING || p.PORT_TYPE === '100G QSFP28'), 'et-0/0/0..31 including cage 0 must all resolve to 100G QSFP28');
  const qAe0 = qfxPorts.find(p => p.IS_BONDING && p.PORT_NAME === 'ae0');
  assert.ok(qAe0 && qAe0.OPERATIONAL_STATUS === 'Up' && qAe0.UPLINK_TARGET === 'BONDING-DEMO-CORE');
  assert.strictEqual(qfxPorts.find(p => p.PORT_NAME === 'et-0/0/12').OPERATIONAL_STATUS, 'Down');
  const qDemoPanelHtml = renderPortsPanelFn(swQfxDemo, qfxPorts, { mode: 'inventory' });
  assert.ok(qDemoPanelHtml.includes('AGGREGATED ETHERNET / ae (1)') && qDemoPanelHtml.includes('200G (2×100G)'), 'SW-QFX5200-DEMO-01 panel must plot ae0 with 200G (2x100G) aggregate speed');

  // Verify PT Contoh QinQ Network stays bound to et-0/0/24 without duplicates and re-paste is idempotent
  const qfxConns = qfxBox.apiGetInterconnections(qfxTok, {}).filter(c => c.SWITCH_ID === swQfxDemo.SWITCH_ID);
  assert.strictEqual(qfxConns.length, 1);
  assert.strictEqual(qfxConns[0].PORT_NAME, 'et-0/0/24');
  assert.strictEqual(qfxConns[0].VLAN_ID, '3904');
  const qfxRes2 = qfxBox.apiImportSwitchCliConfig(qfxTok, { mode: 'text', switchId: swQfxDemo.SWITCH_ID, cliText: qfxSampleCli });
  assert.strictEqual(qfxRes2.portsCreated, 0);
  assert.strictEqual(qfxRes2.connectionsCreated, 0);

  // Verify combined show interfaces terse + show configuration live link override & frontend auto-detect hook
  const qfxTerseCombined = llGas.parseSwitchCliConfig_('et-0/0/6 up down\n' + qfxSampleCli);
  assert.strictEqual(qfxTerseCombined.interfaces.find(i => i.rawPort === 'et-0/0/6').isConnected, false, 'Live show interfaces terse up/down must override config inferred active state');
  // Verify SNMP zero-touch auto-detect hint exists and manual CLI paste hint was removed
  assert.ok(!componentsHtml.includes('id="swCliAutoDetectHint"') && componentsHtml.includes('id="mSwSnmpAutoHint"') && scriptBody.includes('function onSwitchSnmpInput('));

  // ---- STAGE 20: Move Switch Across Data Centers (DC Dropdown + Cascade Interconnections & Validation) ----
  console.log('20. Testing Switch Relocation Across Data Centers & Cascade Connection Sync...');
  assert.ok(componentsHtml.includes('id="mSwDcId"') && componentsHtml.includes('id="mSwRackId"') && componentsHtml.includes('id="mSwNewRackWrap"'), 'Edit Switch modal must provide Data Center dropdown and cascading/new Rack controls');
  assert.ok(scriptBody.includes('function onMasterSwitchDcChange(') && scriptBody.includes('function onMasterSwitchRackChange('));

  // Take SW-RUIJIE-BETA-DEMO (which has active connections) in qfxBox sandbox and move it across DCs
  const inv20 = qfxBox.apiGetInventoryOverview(qfxTok);
  const swDemoMove = inv20.switches.find(s => s.HOSTNAME === 'SW-RUIJIE-BETA-DEMO');
  const dcAlpha20 = inv20.dataCenters.find(d => d.DC_CODE === 'DC-DEMO-ALPHA');
  const alphaRacks20 = inv20.racks.filter(r => r.DC_ID === dcAlpha20.DC_ID);
  assert.ok(swDemoMove && dcAlpha20 && alphaRacks20.length > 0);
  const moveConnsBefore = qfxBox.apiGetInterconnections(qfxTok, {}).filter(c => c.SWITCH_ID === swDemoMove.SWITCH_ID);
  assert.ok(moveConnsBefore.length > 0, 'SW-RUIJIE-BETA-DEMO must have active client connections to test cascade');

  // Guard: mismatched dcId vs rackId must throw clear error
  assert.throws(() => qfxBox.apiSaveSwitch(qfxTok, {
    switchId: swDemoMove.SWITCH_ID,
    dcId: inv20.dataCenters.find(d => d.DC_CODE !== 'DC-DEMO-ALPHA').DC_ID,
    rackId: alphaRacks20[0].RACK_ID,
    hostname: swDemoMove.HOSTNAME,
    confirmImpact: true
  }), /tidak berada di Data Center/);

  // Create a brand new empty Data Center (DC-DEMO-MOVE) with 0 racks and move SW-RUIJIE-BETA-DEMO there using inline newRackName
  const newDcRes = qfxBox.apiSaveDataCenter(qfxTok, { dcCode: 'DC-DEMO-MOVE', dcName: 'Demo DC Relokasi', status: 'Active' });
  const targetEmptyDcId = newDcRes.dcId;

  // Impact confirmation must trigger BEFORE creating the inline rack
  const moveConfirm = qfxBox.apiSaveSwitch(qfxTok, {
    switchId: swDemoMove.SWITCH_ID,
    dcId: targetEmptyDcId,
    rackId: '',
    newRackName: 'RACK-DEMO-MOVE-02',
    hostname: swDemoMove.HOSTNAME,
    vendor: swDemoMove.VENDOR,
    model: swDemoMove.MODEL,
    status: 'Active',
    confirmImpact: false
  });
  assert.strictEqual(moveConfirm.requiresConfirmation, true, 'Moving switch with connections across DCs must request confirmation first');
  assert.strictEqual(qfxBox.apiGetInventoryOverview(qfxTok).racks.filter(r => r.DC_ID === targetEmptyDcId).length, 0, 'Cancelling confirmation must not leave orphan rack');

  // Execute confirmed move to DC-DEMO-MOVE / RACK-DEMO-MOVE-02
  const moveExec = qfxBox.apiSaveSwitch(qfxTok, {
    switchId: swDemoMove.SWITCH_ID,
    dcId: targetEmptyDcId,
    rackId: '',
    newRackName: 'RACK-DEMO-MOVE-02',
    hostname: swDemoMove.HOSTNAME,
    vendor: swDemoMove.VENDOR,
    model: swDemoMove.MODEL,
    status: 'Active',
    confirmImpact: true
  });
  assert.strictEqual(moveExec.success, true);
  assert.strictEqual(moveExec.dcId, targetEmptyDcId);

  const invAfterMove = qfxBox.apiGetInventoryOverview(qfxTok);
  const movedSw = invAfterMove.switches.find(s => s.SWITCH_ID === swDemoMove.SWITCH_ID);
  const createdMoveRack = invAfterMove.racks.find(r => r.RACK_ID === movedSw.RACK_ID);
  assert.ok(createdMoveRack && createdMoveRack.DC_ID === targetEmptyDcId && createdMoveRack.RACK_NAME === 'RACK-DEMO-MOVE-02');

  // Verify ALL interconnections of SW-RUIJIE-BETA-DEMO automatically updated DATA_CENTER_ID, RACK_ID, KETERANGAN_DATA_CENTER & pass validation cleanly!
  const moveConnsAfter = qfxBox.apiGetInterconnections(qfxTok, {}).filter(c => c.SWITCH_ID === swDemoMove.SWITCH_ID);
  assert.strictEqual(moveConnsAfter.length, moveConnsBefore.length);
  moveConnsAfter.forEach(c => {
    assert.strictEqual(c.DATA_CENTER_ID, targetEmptyDcId, 'Connection DATA_CENTER_ID must cascade to new DC');
    assert.strictEqual(c.RACK_ID, createdMoveRack.RACK_ID, 'Connection RACK_ID must cascade to new Rack');
    assert.ok(c.KETERANGAN_DATA_CENTER.startsWith('DC-DEMO-MOVE / RACK-DEMO-MOVE-02 / SW-RUIJIE-BETA-DEMO'), 'KETERANGAN_DATA_CENTER must reflect new DC/Rack: ' + c.KETERANGAN_DATA_CENTER);
  });

  // Ensure zero stale Data Quality INVALID rack/DC mismatch errors were introduced
  const dqAfterMove = qfxBox.apiGetDataIssues(qfxTok, {});
  const dqList = Array.isArray(dqAfterMove) ? dqAfterMove : (dqAfterMove.issues || []);
  const hierarchyIssues = dqList.filter(iss => /tidak berada di (?:Data Center|Rack) terpilih/i.test(iss.ISSUE_MESSAGE || iss.MESSAGE || ''));
  assert.strictEqual(hierarchyIssues.length, 0, 'Moving switch across DCs must leave zero Rack/DC hierarchy validation errors');

  // ---- STAGE 21: Delete Switch & Delete Data Center (Impact Check, Cascade Cleanup & RBAC) ----
  console.log('21. Testing Delete Switch, Rack & Data Center (Cascade Cleanup, RBAC & UI)...');
  assert.ok(componentsHtml.includes('id="mDcDeleteBtn"') && componentsHtml.includes('id="mSwDeleteBtn"'), 'Modals must include Delete Data Center and Delete Switch buttons');
  assert.ok(scriptBody.includes('function deleteDataCenterPrompt(') && scriptBody.includes('function deleteSwitchPrompt('));

  // Verify RBAC rejects non-manager Staff & Viewer roles from deleting DC or Switch
  qfxBox.apiSaveUser(qfxTok, { name: 'Staff Test', email: 'staff@company.local', password: 'StaffDelPass123!', role: 'Staff', status: 'Active' });
  qfxBox.apiSaveUser(qfxTok, { name: 'Viewer Test', email: 'viewer@company.local', password: 'ViewerDelPass123!', role: 'Viewer', status: 'Active' });
  const staffSwitchTok = qfxBox.apiLogin('staff@company.local', 'StaffDelPass123!').sessionToken;
  const viewerSwitchTok = qfxBox.apiLogin('viewer@company.local', 'ViewerDelPass123!').sessionToken;
  assert.throws(() => qfxBox.apiDeleteSwitch(staffSwitchTok, { switchId: swDemoMove.SWITCH_ID, confirmCascade: true }), /izin|Akses|ditolak/i);
  assert.throws(() => qfxBox.apiDeleteDataCenter(viewerSwitchTok, { dcId: targetEmptyDcId, confirmCascade: true }), /izin|Akses|ditolak/i);

  // Create a dedicated test DC + Rack + Switch (+ Ports + VLAN) + unrelated DC so cascade isolation is verified
  const delDcRes = qfxBox.apiSaveDataCenter(qfxTok, { dcCode: 'DC-TEMP-DEL', dcName: 'Temp DC To Delete', status: 'Active' });
  const keepDcRes = qfxBox.apiSaveDataCenter(qfxTok, { dcCode: 'DC-KEEP-SAFE', dcName: 'Keep Safe DC', status: 'Active' });
  const keepSwRes = qfxBox.apiSaveSwitch(qfxTok, {
    dcId: keepDcRes.dcId,
    newRackName: 'RACK-SAFE-01',
    hostname: 'SW-SAFE-KEEP',
    vendor: 'Cisco',
    model: 'Catalyst',
    initialPortCount: 4,
    status: 'Active'
  });
  const delSwRes = qfxBox.apiSaveSwitch(qfxTok, {
    dcId: delDcRes.dcId,
    newRackName: 'RACK-DEL-01',
    hostname: 'SW-TEMP-DEL',
    vendor: 'Arista',
    model: 'DCS-7050S-52-R',
    initialPortCount: 8,
    status: 'Active'
  });
  const delSwId = delSwRes.switchId;

  // Test Switch delete impact confirmation guard
  const swDelGuard = qfxBox.apiDeleteSwitch(qfxTok, { switchId: delSwId, confirmCascade: false });
  assert.strictEqual(swDelGuard.requiresConfirmation, true);
  assert.strictEqual(swDelGuard.impact.portCount, 8);
  assert.ok(qfxBox.apiGetInventoryOverview(qfxTok).switches.some(s => s.SWITCH_ID === delSwId), 'Guard must not delete switch before confirmation');

  // Execute confirmed Switch delete
  const swDelExec = qfxBox.apiDeleteSwitch(qfxTok, { switchId: delSwId, confirmCascade: true });
  assert.strictEqual(swDelExec.success, true);
  assert.strictEqual(swDelExec.deletedPorts, 8);
  const invPostSwDel = qfxBox.apiGetInventoryOverview(qfxTok);
  assert.strictEqual(invPostSwDel.switches.some(s => s.SWITCH_ID === delSwId), false, 'Deleted switch must vanish from inventory');
  assert.strictEqual(invPostSwDel.ports.filter(p => p.SWITCH_ID === delSwId).length, 0, 'Deleted switch ports must be purged');
  assert.ok(invPostSwDel.switches.some(s => s.SWITCH_ID === keepSwRes.switchId), 'Unrelated switches must stay untouched');

  // Test deleting SW-RUIJIE-BETA-DEMO (moved into DC-DEMO-MOVE in Stage 20 with active connections!) via apiDeleteDataCenter guard & cascade
  const dcDelGuard = qfxBox.apiDeleteDataCenter(qfxTok, { dcId: targetEmptyDcId, confirmCascade: false });
  assert.strictEqual(dcDelGuard.requiresConfirmation, true);
  assert.strictEqual(dcDelGuard.impact.rackCount, 1);
  assert.strictEqual(dcDelGuard.impact.switchCount, 1);
  assert.ok(dcDelGuard.impact.activeConnectionCount > 0);

  const dcDelExec = qfxBox.apiDeleteDataCenter(qfxTok, { dcId: targetEmptyDcId, confirmCascade: true });
  assert.strictEqual(dcDelExec.success, true);
  assert.strictEqual(dcDelExec.deletedDataCenters, 1);
  assert.strictEqual(dcDelExec.deletedRacks, 1);
  assert.strictEqual(dcDelExec.deletedSwitches, 1);
  assert.ok(dcDelExec.archivedConnections > 0);

  // Delete empty temp DC too (no children -> deletes directly cleanly)
  const emptyDcDel = qfxBox.apiDeleteDataCenter(qfxTok, delDcRes.dcId);
  assert.strictEqual(emptyDcDel.requiresConfirmation, true, 'Temp DC still had RACK-DEL-01');
  const emptyDcDelExec = qfxBox.apiDeleteDataCenter(qfxTok, { dcId: delDcRes.dcId, confirmCascade: true });
  assert.strictEqual(emptyDcDelExec.success, true);
  assert.strictEqual(emptyDcDelExec.deletedRacks, 1);

  const invPostDcDel = qfxBox.apiGetInventoryOverview(qfxTok);
  assert.strictEqual(invPostDcDel.dataCenters.some(d => d.DC_ID === targetEmptyDcId), false, 'Deleted DC must vanish');
  assert.strictEqual(invPostDcDel.switches.some(s => s.SWITCH_ID === swDemoMove.SWITCH_ID), false, 'Switch inside deleted DC must vanish');
  assert.strictEqual(invPostDcDel.ports.filter(p => p.SWITCH_ID === swDemoMove.SWITCH_ID).length, 0);
  assert.strictEqual(invPostDcDel.vlans.filter(v => v.SWITCH_ID === swDemoMove.SWITCH_ID).length, 0);
  assert.strictEqual(qfxBox.apiGetInterconnections(qfxTok, {}).filter(c => c.SWITCH_ID === swDemoMove.SWITCH_ID).length, 0, 'Active connections of deleted DC/Switch must be archived');
  assert.ok(invPostDcDel.switches.some(s => s.SWITCH_ID === keepSwRes.switchId) && invPostDcDel.ports.filter(p => p.SWITCH_ID === keepSwRes.switchId).length === 4, 'Other DCs, switches & ports must remain 100% intact');

  // Test Delete Rack (RBAC, guard & cascade deleting child switch + ports + keeping DC-KEEP-SAFE & empty other racks intact)
  assert.ok(componentsHtml.includes('id="mRackDeleteBtn"') && scriptBody.includes('function deleteRackPrompt('));
  assert.throws(() => qfxBox.apiDeleteRack(staffSwitchTok, { rackId: keepSwRes.rackId, confirmCascade: true }), /izin|Akses|ditolak/i);
  const keepRack2 = qfxBox.apiSaveRack(qfxTok, { dcId: keepDcRes.dcId, rackName: 'RACK-SAFE-EMPTY', status: 'Active' });
  const rackGuard = qfxBox.apiDeleteRack(qfxTok, { rackId: keepSwRes.rackId, confirmCascade: false });
  assert.strictEqual(rackGuard.requiresConfirmation, true);
  assert.strictEqual(rackGuard.impact.switchCount, 1);
  assert.strictEqual(rackGuard.impact.portCount, 4);
  const rackDelExec = qfxBox.apiDeleteRack(qfxTok, { rackId: keepSwRes.rackId, confirmCascade: true });
  assert.strictEqual(rackDelExec.success, true);
  assert.strictEqual(rackDelExec.deletedRacks, 1);
  assert.strictEqual(rackDelExec.deletedSwitches, 1);
  assert.strictEqual(rackDelExec.deletedPorts, 4);
  const invPostRackDel = qfxBox.apiGetInventoryOverview(qfxTok);
  assert.strictEqual(invPostRackDel.racks.some(r => r.RACK_ID === keepSwRes.rackId), false, 'Deleted rack must vanish');
  assert.strictEqual(invPostRackDel.switches.some(s => s.SWITCH_ID === keepSwRes.switchId), false, 'Switch inside deleted rack must vanish');
  assert.ok(invPostRackDel.dataCenters.some(d => d.DC_ID === keepDcRes.dcId) && invPostRackDel.racks.some(r => r.RACK_ID === keepRack2.rackId), 'Parent DC and sibling rack must remain untouched');

  // ---- STAGE 22: Rack Technical Specs Schema, Migration, UI Parity & Catalog Sync ----
  console.log('22. Testing Rack Technical Specs Schema, Migration & Catalog Sync (No Clients Added)...');
  assert.ok(componentsHtml.includes('id="mRackType"') && componentsHtml.includes('id="mRackPowerCapacity"') && componentsHtml.includes('id="mRackTypeMmr"') && componentsHtml.includes('id="mRackTenant"'));
  assert.ok(scriptBody.includes('function runAutoRackMasterSyncOnce('));

  // Verify legacy 5-column MASTER_RACK sheet auto-migrates non-destructively when apiGetAuthState runs
  const migBox = createGasSandbox();
  migBox.setupDatabase();
  const ssMig = migBox._getSpreadsheet();
  const migRackSheet = ssMig.getSheetByName('MASTER_RACK');
  migRackSheet._rows = [
    ['RACK_ID', 'DC_ID', 'RACK_NAME', 'LOCATION', 'STATUS'],
    ['RCK-0001', 'DC-DEMO-ALPHA', 'RACK-DC-DEMO-ALPHA-01', 'Main POP', 'Active']
  ];
  const migDcSheet = ssMig.getSheetByName('MASTER_DC');
  migDcSheet._rows = [
    ['DC_ID', 'DC_CODE', 'DC_NAME', 'LOCATION', 'STATUS', 'NOTES'],
    ['DC-DEMO-ALPHA', 'DC-DEMO-ALPHA', 'Demo Alpha Facility', 'Jakarta', 'Active', '']
  ];
  const preMigCheck = migBox.apiGetAuthState('');
  assert.strictEqual(preMigCheck.needsBootstrap, true);
  const preMigAuth = migBox.apiBootstrapSuperAdmin({ email: 'migadmin@company.local', name: 'Mig Super', password: 'MigPass123!' });
  assert.strictEqual(preMigAuth.rackMasterNeedsSync, true, 'authState should report rackMasterNeedsSync=true before sync');
  const migratedHdrs = migRackSheet.getRange(1, 1, 1, migRackSheet.getLastColumn()).getValues()[0];
  ['RACK_TYPE', 'RACK_SIZE', 'POWER_CAPACITY', 'WEIGHT_RACK', 'WEIGHT_MAX', 'TYPE_MMR', 'TENANT', 'NOTES'].forEach(col => {
    assert.ok(migratedHdrs.includes(col), 'Auto-migration must add column ' + col + ' to legacy MASTER_RACK sheet');
  });
  const migTok = preMigAuth.sessionToken;

  // Test apiSaveRack persists all technical spec fields & supports clearing them on edit
  const customSpecSave = migBox.apiSaveRack(migTok, {
    dcId: 'DC-DEMO-ALPHA',
    rackName: 'RACK-SPEC-TEST',
    location: 'Lt. 4',
    status: 'Active',
    rackType: 'Closed Rack 45U',
    rackSize: '45 U / 73.5 inch',
    powerCapacity: '10 A',
    weightRack: '200 Kg',
    weightMax: '500 Kg',
    typeMmr: 'NER',
    tenant: 'PT Demo Spec Tenant',
    notes: 'Spec notes'
  });
  assert.strictEqual(customSpecSave.success, true);
  let specInv = migBox.apiGetInventoryOverview(migTok);
  let specRack = specInv.racks.find(r => r.RACK_ID === customSpecSave.rackId);
  assert.strictEqual(specRack.RACK_TYPE, 'Closed Rack 45U');
  assert.strictEqual(specRack.POWER_CAPACITY, '10 A');
  assert.strictEqual(specRack.TYPE_MMR, 'NER');
  assert.strictEqual(specRack.TENANT, 'PT Demo Spec Tenant');

  // Partial update without spec keys preserves existing specs; explicit empty string clears them
  migBox.apiSaveRack(migTok, {
    rackId: customSpecSave.rackId,
    dcId: 'DC-DEMO-ALPHA',
    rackName: 'RACK-SPEC-TEST',
    location: 'Lt. 5',
    status: 'Active'
  });
  specRack = migBox.apiGetInventoryOverview(migTok).racks.find(r => r.RACK_ID === customSpecSave.rackId);
  assert.strictEqual(specRack.LOCATION, 'Lt. 5');
  assert.strictEqual(specRack.RACK_TYPE, 'Closed Rack 45U', 'Omitted spec fields should not be accidentally wiped');

  // Create switch + customer + active connection on RCK-0001 BEFORE catalog rename sync to verify cascade
  const preRenameSw = migBox.apiSaveSwitch(migTok, {
    dcId: 'DC-DEMO-ALPHA',
    rackId: 'RCK-0001',
    hostname: 'SW-DEMO-RENAME',
    vendor: 'Arista',
    model: 'DCS-7050S-52-R',
    initialPortCount: 4,
    status: 'Active'
  });
  const preRenameCust = migBox.apiAddCustomer(migTok, {
    customerName: 'PT Demo Existing Client',
    customerType: 'Local Loop',
    phone: '08120001112',
    skipConnectionCheck: true
  });
  const preRenamePorts = migBox.apiGetInventoryOverview(migTok).ports.filter(p => p.SWITCH_ID === preRenameSw.switchId);
  migBox.apiAddInterconnection(migTok, {
    customerId: preRenameCust.customerId,
    dataCenterId: 'DC-DEMO-ALPHA',
    rackId: 'RCK-0001',
    switchId: preRenameSw.switchId,
    portId: preRenamePorts[0].PORT_ID,
    vlanMode: 'Access',
    vlanId: 210,
    connectionStatus: 'Active'
  });

  const custCountBeforeCatalogSync = migBox.apiGetCustomers(migTok, {}).length;
  const connCountBeforeCatalogSync = migBox.apiGetInterconnections(migTok, {}).length;

  // Execute Catalog Sync (creates 1 dummy DC, creates 1 dummy Rack, renames RACK-DC-DEMO-ALPHA-01 -> RACK-ALPHA-MAIN)
  const syncRes = migBox.apiSyncRackMasterCatalog(migTok, {});
  assert.strictEqual(syncRes.success, true);
  assert.strictEqual(syncRes.skipped, false);
  assert.strictEqual(syncRes.dcsCreated, 1);
  assert.strictEqual(syncRes.racksCreated, 1);
  assert.strictEqual(syncRes.racksRenamed, 1);
  assert.strictEqual(migBox.apiGetCustomers(migTok, {}).length, custCountBeforeCatalogSync, 'Rack catalog sync must NEVER add customers');
  assert.strictEqual(migBox.apiGetInterconnections(migTok, {}).length, connCountBeforeCatalogSync, 'Rack catalog sync must NEVER add interconnections');

  const postSyncInv = migBox.apiGetInventoryOverview(migTok);
  const renamedRack = postSyncInv.racks.find(r => r.RACK_ID === 'RCK-0001');
  assert.strictEqual(renamedRack.RACK_NAME, 'RACK-ALPHA-MAIN');
  assert.strictEqual(renamedRack.LOCATION, 'Lt. 1 Suite A');
  assert.strictEqual(renamedRack.POWER_CAPACITY, '10 A');
  assert.strictEqual(renamedRack.TENANT, 'PT Demo Tenant Alpha');
  const cascadedConn = migBox.apiGetInterconnections(migTok, {})[0];
  assert.ok(cascadedConn.KETERANGAN_DATA_CENTER.includes('RACK-ALPHA-MAIN'), 'Active connection description must cascade to renamed rack');
  assert.ok(postSyncInv.dataCenters.some(d => d.DC_CODE === 'DC-DEMO-NEWCAT'));
  assert.ok(postSyncInv.racks.some(r => r.RACK_NAME === 'RACK-NEW-01' && r.TYPE_MMR === 'No' && r.POWER_CAPACITY === '4 A'));

  // Repeat call must skip cleanly and authState must now show rackMasterNeedsSync=false
  assert.strictEqual(migBox.apiGetAuthState(migTok).rackMasterNeedsSync, false);
  const repeatSync = migBox.apiSyncRackMasterCatalog(migTok, {});
  assert.strictEqual(repeatSync.skipped, true);

  // Verify Excel workbook export still succeeds cleanly with expanded Rack columns
  const wbExport = migBox.apiExportCompleteExcel(migTok);
  assert.strictEqual(wbExport.success, true);
  assert.strictEqual(wbExport.sheetCount, 10);

  console.log('23. Testing Downloadable Batch Import Template (.xlsx) with Guide Sheet & Round-Trip XLSX Upload...');
  const impBox = createGasSandbox();
  const impAdmin = bootstrapSuperAdminForTest(impBox);
  const impTok = impAdmin.sessionToken;

  // 23a. Download .xlsx batch import template and verify 3-sheet OOXML structure
  const tplRes = impBox.apiDownloadCustomerImportTemplate(impTok);
  assert.strictEqual(tplRes.success, true);
  assert.ok(tplRes.filename.endsWith('.xlsx'));
  assert.strictEqual(tplRes.sheetCount, 3, 'Import template must contain 3 sheets (Panduan, Form Import, Referensi)');
  assert.strictEqual(tplRes.requiredCount, 5, 'Import template must define 5 required columns');
  assert.strictEqual(tplRes.optionalCount, 16, 'Import template must define 16 optional columns');

  const tplFiles = unzipAndVerifyXlsx(tplRes.base64Content);
  assert.ok(tplFiles['xl/workbook.xml'].includes('name="Panduan Pengisian"'), 'Must include Panduan Pengisian sheet');
  assert.ok(tplFiles['xl/workbook.xml'].includes('name="Form Import Pelanggan"'), 'Must include Form Import Pelanggan sheet');
  assert.ok(tplFiles['xl/workbook.xml'].includes('name="Referensi Nilai Valid"'), 'Must include Referensi Nilai Valid sheet');
  assert.ok(tplFiles['xl/sharedStrings.xml'].includes('HAL PENTING — KOLOM WAJIB HARUS DIISI'), 'Guide sheet must highlight required columns');
  assert.ok(tplFiles['xl/sharedStrings.xml'].includes('KOLOM OPSIONAL — BISA MENYUSUL DIISI KEMUDIAN'), 'Guide sheet must explain optional follow-up columns');
  assert.ok(tplFiles['xl/sharedStrings.xml'].includes('[CONTOH]'), 'Form sheet must contain example rows tagged [CONTOH]');
  assert.ok(tplFiles['xl/sharedStrings.xml'].includes('CUSTOMER_NAME') && tplFiles['xl/sharedStrings.xml'].includes('BANDWIDTH') && tplFiles['xl/sharedStrings.xml'].includes('IP_ADDRESS'));

  // 23b. Viewer role must be blocked from downloading batch import form
  impBox.apiSaveUser(impTok, { name: 'Viewer Imp', email: 'viewerimp@company.local', password: 'ViewerImpPass123!', role: 'Viewer', status: 'Active' });
  const viewerImpLogin = impBox.apiLogin('viewerimp@company.local', 'ViewerImpPass123!');
  assert.throws(() => impBox.apiDownloadCustomerImportTemplate(viewerImpLogin.sessionToken), /Akses ditolak|izin/i);

  // 23c. Uploading untouched template (only legend + [CONTOH] rows) must give clear guidance error
  assert.throws(
    () => impBox.apiPreviewCustomerImport(impTok, { xlsxBase64: tplRes.base64Content, fileName: tplRes.filename }),
    /Belum ada baris data pelanggan|CONTOH/i
  );

  // 23d. Round-trip .xlsx batch import with filled dummy rows + skipped legend/[CONTOH] + invalid row
  const filledFormRows = [
    ['CUSTOMER_NAME*', 'CUSTOMER_TYPE*', 'CUSTOMER_STATUS*', 'PHONE*', 'EMAIL*', 'COMPANY_NAME', 'CUSTOMER_CATEGORY', 'CONTACT_PERSON', 'ADDRESS', 'CITY', 'SERVICE_TYPE', 'BANDWIDTH', 'BRAND', 'SITE_NAME', 'IP_ADDRESS', 'NOTES'],
    ['WAJIB', 'WAJIB', 'WAJIB', 'WAJIB / ATAU EMAIL', 'WAJIB / ATAU PHONE', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL'],
    ['[CONTOH] PT Contoh Abaikan', 'Corporate', 'Active', '081200000001', 'contoh@example.test', 'PT Contoh Abaikan', 'Enterprise', 'PIC Contoh', 'Jl Contoh 1', 'Jakarta', 'Dedicated', '100 Mbps', 'CIFO', 'HQ', '198.51.100.1', 'Abaikan otomatis'],
    ['PT Batch Dummy Satu', 'Corporate', 'Active', '081299001122', 'ops@batchsatu.example', 'PT Batch Dummy Satu', 'Enterprise', 'Budi Dummy', 'Jl. Sudirman Dummy No. 1', 'Jakarta', 'Dedicated Internet', '200 Mbps', 'CIFO', 'Site Alpha', '198.51.100.10', 'Batch import test 1'],
    ['PT Batch Dummy Dua', 'ISP', 'Active', '', 'noc@batchdua.example', '', '', '', '', 'Bandung', 'Metro-E', '1 Gbps', 'SIMAYA', 'POP Beta', '198.51.100.20', 'Field opsional kosong'],
    ['', 'Corporate', 'Active', '081299009999', 'invalid@batch.example', 'Tanpa Nama', '', '', '', '', '', '', '', '', '', 'Harus invalid']
  ];
  const filledXlsxB64 = impBox.buildXlsxBase64_([
    { name: 'Panduan Pengisian', rows: [['PANDUAN'], ['Info']], colCount: 2 },
    { name: 'Form Import Pelanggan', rows: filledFormRows, colCount: 16 },
    { name: 'Referensi Nilai Valid', rows: [['KATEGORI', 'NILAI']], colCount: 2 }
  ], []);

  const prevXlsx = impBox.apiPreviewCustomerImport(impTok, { xlsxBase64: filledXlsxB64, fileName: 'batch-tim.xlsx' });
  assert.strictEqual(prevXlsx.sourceFormat, 'XLSX');
  assert.strictEqual(prevXlsx.sourceSheetName, 'Form Import Pelanggan');
  assert.strictEqual(prevXlsx.skippedTemplateRows, 2, 'Must automatically skip Row 2 WAJIB/OPSIONAL legend and Row 3 [CONTOH] sample');
  assert.strictEqual(prevXlsx.totalRows, 3);
  assert.strictEqual(prevXlsx.invalidCount, 1, 'Row without CUSTOMER_NAME must be marked INVALID');
  assert.ok(prevXlsx.readyCount + prevXlsx.warningCount === 2);

  const commitXlsx = impBox.apiCommitCustomerImport(impTok, { xlsxBase64: filledXlsxB64, fileName: 'batch-tim.xlsx' }, true);
  assert.strictEqual(commitXlsx.success, true);
  assert.strictEqual(commitXlsx.sourceFormat, 'XLSX');
  assert.strictEqual(commitXlsx.importedCount, 2);
  assert.strictEqual(commitXlsx.skippedCount, 1);

  const importedCusts = impBox.apiGetCustomers(impTok, { page: 1, pageSize: 50 }).items;
  assert.strictEqual(importedCusts.some(c => c.CUSTOMER_NAME.includes('[CONTOH]')), false, 'Sample [CONTOH] row must NEVER be imported');
  const cSatu = importedCusts.find(c => c.CUSTOMER_NAME === 'PT Batch Dummy Satu');
  const cDua = importedCusts.find(c => c.CUSTOMER_NAME === 'PT Batch Dummy Dua');
  assert.ok(cSatu && cSatu.BANDWIDTH === '200 Mbps' && cSatu.BRAND === 'CIFO' && cSatu.SITE_NAME === 'Site Alpha' && cSatu.IP_ADDRESS === '198.51.100.10');
  assert.ok(cDua && cDua.EMAIL === 'noc@batchdua.example' && cDua.CUSTOMER_SOURCE === 'Import Excel');

  console.log('24. Testing Multi-Domain XLSX Forms (Data Center & Local Loop), Round-Trip Imports & Focused Exports...');
  // 24a. Download Local Loop & Data Center .xlsx templates and verify 3-sheet guide structure + RBAC
  const llTpl = impBox.apiDownloadImportTemplate(impTok, 'localloop');
  assert.strictEqual(llTpl.success, true);
  assert.strictEqual(llTpl.sheetCount, 3);
  assert.strictEqual(llTpl.requiredCount, 6);
  assert.strictEqual(llTpl.optionalCount, 12);
  const llTplFiles = unzipAndVerifyXlsx(llTpl.base64Content);
  assert.ok(llTplFiles['xl/workbook.xml'].includes('name="Panduan Pengisian"'));
  assert.ok(llTplFiles['xl/workbook.xml'].includes('name="Form Import Local Loop"'));
  assert.ok(llTplFiles['xl/workbook.xml'].includes('name="Referensi DC &amp; Switch"'));
  assert.throws(() => impBox.apiDownloadImportTemplate(viewerImpLogin.sessionToken, 'localloop'), /Akses ditolak|izin/i);

  const dcTpl = impBox.apiDownloadImportTemplate(impTok, 'datacenter');
  assert.strictEqual(dcTpl.success, true);
  assert.strictEqual(dcTpl.sheetCount, 3);
  assert.strictEqual(dcTpl.requiredCount, 3);
  assert.strictEqual(dcTpl.optionalCount, 19);
  const dcTplFiles = unzipAndVerifyXlsx(dcTpl.base64Content);
  assert.ok(dcTplFiles['xl/workbook.xml'].includes('name="Panduan Pengisian"'));
  assert.ok(dcTplFiles['xl/workbook.xml'].includes('name="Form Import Data Center"'));
  assert.ok(dcTplFiles['xl/workbook.xml'].includes('name="Referensi DC &amp; Vendor"'));
  assert.throws(() => impBox.apiDownloadImportTemplate(viewerImpLogin.sessionToken, 'datacenter'), /Akses ditolak|izin/i);

  // 24b. Round-trip Data Center .xlsx batch import (DC + Rack specs + Switch + auto-generated Ports + Rack-only row + Invalid row)
  const dcImportXlsx = impBox.buildXlsxBase64_([
    { name: 'Panduan Pengisian', rows: [['PANDUAN']], colCount: 1 },
    {
      name: 'Form Import Data Center',
      rows: [
        ['DC_CODE', 'DC_NAME', 'RACK_NAME', 'DC_LOCATION', 'RACK_LOCATION', 'RACK_TYPE', 'POWER_CAPACITY', 'TYPE_MMR', 'TENANT', 'SWITCH_HOSTNAME', 'SWITCH_VENDOR', 'SWITCH_MODEL', 'MANAGEMENT_IP', 'INITIAL_PORT_COUNT', 'PORT_PREFIX', 'PORT_TYPE', 'UPLINK_PORT_COUNT', 'STATUS'],
        ['WAJIB', 'WAJIB', 'WAJIB', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL'],
        ['[CONTOH] DC-SKIP', 'Skip Facility', 'RACK-SKIP', 'Jakarta', 'Lt 1', 'Closed 42U', '10 A', 'No', 'Skip', '', '', '', '', '', '', '', '', 'Active'],
        ['DC-BATCH-01', 'Demo Batch Facility 01', 'RACK-B01', 'Jakarta Pusat', 'Lt. 3 Hall A', 'Closed Rack 42U', '16 A', 'MMR', 'Internal Core', 'SW-BATCH-ARISTA-01', 'Arista', 'DCS-7050S-52-R', '198.51.100.77', '8', 'Ethernet1/', '10G SFP+', '2', 'Active'],
        ['DC-BATCH-01', 'Demo Batch Facility 01', 'RACK-B02', 'Jakarta Pusat', 'Lt. 3 Hall B', 'Closed Rack 45U', '10 A', 'NER', 'Expansion', '', '', '', '', '', '', '', '', 'Active'],
        ['DC-BATCH-ERR', 'Missing Rack DC', '', 'Bandung', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Active']
      ],
      colCount: 18
    }
  ], []);

  const prevDc = impBox.apiPreviewBatchImport(impTok, 'datacenter', { xlsxBase64: dcImportXlsx, fileName: 'dc-batch.xlsx' });
  assert.strictEqual(prevDc.importType, 'datacenter');
  assert.strictEqual(prevDc.sourceFormat, 'XLSX');
  assert.strictEqual(prevDc.skippedTemplateRows, 2);
  assert.strictEqual(prevDc.totalRows, 3);
  assert.strictEqual(prevDc.readyCount, 2);
  assert.strictEqual(prevDc.invalidCount, 1);

  const commitDc = impBox.apiCommitBatchImport(impTok, 'datacenter', { xlsxBase64: dcImportXlsx, fileName: 'dc-batch.xlsx' }, true);
  assert.strictEqual(commitDc.success, true);
  assert.strictEqual(commitDc.dcsCreated, 1);
  assert.strictEqual(commitDc.racksCreated, 2);
  assert.strictEqual(commitDc.switchesCreated, 1);
  assert.strictEqual(commitDc.portsCreated, 8);
  assert.strictEqual(commitDc.skippedCount, 1);

  const postDcInv = impBox.apiGetInventoryOverview(impTok);
  assert.ok(postDcInv.racks.some(r => r.RACK_NAME === 'RACK-B01' && r.POWER_CAPACITY === '16 A' && r.TYPE_MMR === 'MMR'));
  assert.ok(postDcInv.racks.some(r => r.RACK_NAME === 'RACK-B02' && r.TYPE_MMR === 'NER'));
  const batchSw = postDcInv.switches.find(s => s.HOSTNAME === 'SW-BATCH-ARISTA-01');
  assert.ok(batchSw && batchSw.MANAGEMENT_IP === '198.51.100.77');
  const batchSwPorts = postDcInv.ports.filter(p => p.SWITCH_ID === batchSw.SWITCH_ID);
  assert.strictEqual(batchSwPorts.length, 8);
  assert.strictEqual(batchSwPorts.filter(p => p.PORT_ROLE === 'Uplink').length, 2);

  // 24c. Round-trip Local Loop .xlsx batch import (paired DC Trunk + invalid mode rejection)
  const llImportXlsx = impBox.buildXlsxBase64_([
    { name: 'Panduan Pengisian', rows: [['PANDUAN']], colCount: 1 },
    {
      name: 'Form Import Local Loop',
      rows: [
        ['CUSTOMER_NAME', 'DATA_CENTER', 'SWITCH_HOSTNAME', 'PORT_NAME', 'VLAN_MODE', 'VLAN_ID', 'SITE_NAME', 'SERVICE_NAME', 'ALLOWED_VLANS', 'PAIR_DATA_CENTER', 'PAIR_SWITCH', 'PAIR_PORT', 'BANDWIDTH', 'NOTES'],
        ['WAJIB', 'WAJIB', 'WAJIB', 'WAJIB', 'WAJIB', 'WAJIB', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL', 'OPSIONAL'],
        ['[CONTOH] PT Skip Loop', 'DC-BATCH-01', 'SW-BATCH-ARISTA-01', 'Ethernet1/1', 'Access', '3001', 'Skip', 'Local Loop', '', '', '', '', '1G', 'Skip'],
        ['PT Batch Metro Loop Dummy', 'DC-BATCH-01', 'SW-BATCH-ARISTA-01', 'Ethernet1/2', 'Trunk', '3110', 'Site Jakarta', 'Metro-E Local Loop', '3110,3111', 'DC-BATCH-02', 'SW-BATCH-PEER-02', 'Ethernet1/4', '1 Gbps', 'Batch LL P2P'],
        ['PT Invalid Mode Dummy', 'DC-BATCH-01', 'SW-BATCH-ARISTA-01', 'Ethernet1/3', 'BGP_INVALID', '3120', '', '', '', '', '', '', '', '']
      ],
      colCount: 14
    }
  ], []);

  const prevLl = impBox.apiPreviewBatchImport(impTok, 'localloop', { xlsxBase64: llImportXlsx, fileName: 'll-batch.xlsx' });
  assert.strictEqual(prevLl.importType, 'localloop');
  assert.strictEqual(prevLl.sourceFormat, 'XLSX');
  assert.strictEqual(prevLl.skippedTemplateRows, 2);
  assert.strictEqual(prevLl.totalRows, 2);
  assert.strictEqual(prevLl.readyCount, 1);
  assert.strictEqual(prevLl.invalidCount, 1);

  const commitLl = impBox.apiCommitBatchImport(impTok, 'localloop', { xlsxBase64: llImportXlsx, fileName: 'll-batch.xlsx' }, true);
  assert.strictEqual(commitLl.success, true);
  assert.strictEqual(commitLl.connectionsCreated, 2, 'Paired Local Loop row must create both A and B endpoint interconnections');
  assert.strictEqual(commitLl.skippedCount, 1);

  // 24d. Focused Excel exports (.xlsx) & Data Center CSV export + Staff Mgmt IP masking
  const expDcXlsx = impBox.apiExportFocusedExcel(impTok, 'datacenter');
  assert.strictEqual(expDcXlsx.success, true);
  assert.strictEqual(expDcXlsx.sheetCount, 2);
  const expDcFiles = unzipAndVerifyXlsx(expDcXlsx.base64Content);
  assert.ok(expDcFiles['xl/workbook.xml'].includes('name="Inventaris DC &amp; Port"'));
  assert.ok(expDcFiles['xl/sharedStrings.xml'].includes('198.51.100.77'));

  const expLlXlsx = impBox.apiExportFocusedExcel(impTok, 'localloop');
  assert.strictEqual(expLlXlsx.success, true);
  assert.strictEqual(expLlXlsx.sheetCount, 2);
  const expCustXlsx = impBox.apiExportFocusedExcel(impTok, 'customers');
  assert.strictEqual(expCustXlsx.success, true);
  assert.strictEqual(expCustXlsx.sheetCount, 3);

  const dcCsvExp = impBox.apiExportReportCsv(impTok, 'datacenter', {});
  assert.ok(dcCsvExp.rowCount >= 2 && dcCsvExp.csvContent.includes('DC-BATCH-01') && dcCsvExp.csvContent.includes('RACK-B01'));

  // Staff export of Data Center .xlsx must mask Management IP
  impBox.apiSaveUser(impTok, { name: 'Staff DC Exp', email: 'staffdc@company.local', password: 'StaffDcPass123!', role: 'Staff', status: 'Active', permissions: { scope: 'all' } });
  const staffDcLogin = impBox.apiLogin('staffdc@company.local', 'StaffDcPass123!');
  const staffDcXlsx = impBox.apiExportFocusedExcel(staffDcLogin.sessionToken, 'datacenter');
  const staffDcFiles = unzipAndVerifyXlsx(staffDcXlsx.base64Content);
  assert.ok(!staffDcFiles['xl/sharedStrings.xml'].includes('198.51.100.77'), 'Staff Data Center Excel export must mask Switch Management IP');

  console.log('25. Testing Switch SNMP Trap Info, Auto Port Status Update, ifIndex Learning & Webhook Guard...');
  // 25a. Save Switch with SNMP enabled & community secret
  const snmpBox = createGasSandbox();
  const snmpAuth = bootstrapSuperAdminForTest(snmpBox);
  const snmpTok = snmpAuth.sessionToken;
  snmpBox.apiSaveSystemSettings(snmpTok, [{ key: 'SNMP_TRAP_WEBHOOK_SECRET', value: 'SecretHook42!' }]);
  const snmpRack = snmpBox.apiSaveRack(snmpTok, { dcId: 'DC-ALPHA', rackName: 'RACK-SNMP-01', location: 'Lt. 1', status: 'Active' });
  const snmpSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA',
    rackId: snmpRack.rackId,
    hostname: 'SW-SNMP-DEMO-01',
    vendor: 'Arista',
    model: 'DCS-7050S-52-R',
    managementIp: '198.51.100.55',
    snmpEnabled: true,
    snmpVersion: 'v2c',
    snmpCommunity: 'CorpTrapComm!',
    initialPortCount: 12,
    portPrefix: 'Ethernet1/',
    status: 'Active'
  });
  assert.strictEqual(snmpSw.success, true);

  // Non-admin Staff sees masked MANAGEMENT_IP & SNMP_COMMUNITY
  snmpBox.apiSaveUser(snmpTok, { name: 'Staff SNMP', email: 'staffsnmp@company.local', password: 'StaffSnmpPass123!', role: 'Staff', status: 'Active' });
  const snmpStaff = snmpBox.apiLogin('staffsnmp@company.local', 'StaffSnmpPass123!');
  const staffInvSnmp = snmpBox.apiGetInventoryOverview(snmpStaff.sessionToken);
  const maskedSnmpSw = staffInvSnmp.switches.find(s => s.SWITCH_ID === snmpSw.switchId);
  assert.strictEqual(maskedSnmpSw.MANAGEMENT_IP, 'Restricted');
  assert.strictEqual(maskedSnmpSw.SNMP_COMMUNITY, 'Restricted');

  // 25b. Webhook authentication guard + real OID varbind trap matching by IP + normalized short port name ("Et1/5") -> auto flips Ethernet1/5 to Down + learns ifIndex=5
  assert.throws(
    () => snmpBox.apiReceiveSnmpTrapWebhook_({ sourceIp: '198.51.100.55', trapOid: '1.3.6.1.6.3.1.1.5.3' }, 'wrong-secret'),
    /secret tidak valid/i
  );

  const trapDownRes = snmpBox.apiReceiveSnmpTrapWebhook_({
    sourceIp: '198.51.100.55',
    version: 'v2c',
    community: 'CorpTrapComm!',
    trapOid: '1.3.6.1.6.3.1.1.5.3',
    varbinds: [
      { oid: '1.3.6.1.2.1.2.2.1.1.5', value: '5' },
      { oid: '1.3.6.1.2.1.2.2.1.2.5', value: 'Et1/5' },
      { oid: '1.3.6.1.2.1.31.1.1.1.18.5', value: 'CUST-METRO-PRIMARY' }
    ]
  }, 'SecretHook42!');
  assert.strictEqual(trapDownRes.success, true);
  assert.strictEqual(trapDownRes.switchMatched, true);
  assert.strictEqual(trapDownRes.portMatched, true);
  assert.strictEqual(trapDownRes.autoUpdated, true);
  assert.strictEqual(trapDownRes.prevStatus, 'Up');
  assert.strictEqual(trapDownRes.newStatus, 'Down');

  const swPortsAfterDown = snmpBox.apiGetPortsBySwitch(snmpTok, snmpSw.switchId, true);
  assert.strictEqual(swPortsAfterDown.find(p => p.PORT_NAME === 'Ethernet1/5').OPERATIONAL_STATUS, 'Down');

  // 25c. Subsequent linkUp trap containing ONLY ifIndex=5 (no portName) resolves via learned SNMP_IFINDEX_MAP_JSON -> flips Ethernet1/5 back to Up!
  const trapUpRes = snmpBox.apiReceiveSnmpTrapWebhook_({
    sourceIp: '198.51.100.55',
    version: 'v2c',
    community: 'CorpTrapComm!',
    trapOid: '1.3.6.1.6.3.1.1.5.4',
    ifIndex: '5'
  }, 'SecretHook42!');
  assert.strictEqual(trapUpRes.portMatched, true);
  assert.strictEqual(trapUpRes.autoUpdated, true);
  assert.strictEqual(trapUpRes.newStatus, 'Up');
  assert.strictEqual(snmpBox.apiGetPortsBySwitch(snmpTok, snmpSw.switchId, true).find(p => p.PORT_NAME === 'Ethernet1/5').OPERATIONAL_STATUS, 'Up');

  // 25d. Wrong community rejected cleanly, and UI Simulator works for Admin while Viewer cannot simulate
  assert.throws(
    () => snmpBox.apiReceiveSnmpTrapWebhook_({
      sourceIp: '198.51.100.55',
      community: 'WrongCommunity',
      trapOid: '1.3.6.1.6.3.1.1.5.3',
      ifIndex: '5'
    }, 'SecretHook42!'),
    /Community SNMP tidak cocok/i
  );

  const simRes = snmpBox.apiSimulateSnmpTrap(snmpTok, {
    switchId: snmpSw.switchId,
    trapType: 'coldStart'
  });
  assert.strictEqual(simRes.success, true);
  assert.strictEqual(simRes.trap.TRAP_TYPE, 'coldStart');

  const trapFeed = snmpBox.apiGetSnmpTraps(snmpStaff.sessionToken, { switchId: snmpSw.switchId });
  assert.strictEqual(trapFeed.totalCount, 3);
  assert.ok(trapFeed.traps.every(t => t.SOURCE_IP === 'Restricted' && t.COMMUNITY !== 'CorpTrapComm!'));

  snmpBox.apiSaveUser(snmpTok, { name: 'Viewer SNMP', email: 'viewersnmp@company.local', password: 'ViewerSnmpPass123!', role: 'Viewer', status: 'Active' });
  const snmpViewer = snmpBox.apiLogin('viewersnmp@company.local', 'ViewerSnmpPass123!');
  assert.throws(() => snmpBox.apiSimulateSnmpTrap(snmpViewer.sessionToken, { switchId: snmpSw.switchId, trapType: 'linkDown' }), /Akses ditolak|izin/i);
  assert.throws(() => snmpBox.apiClearSnmpTraps(snmpViewer.sessionToken, snmpSw.switchId), /Akses ditolak|izin/i);

  const clearedRes = snmpBox.apiClearSnmpTraps(snmpTok, snmpSw.switchId);
  assert.strictEqual(clearedRes.deletedCount, 3);

  // 25e. Simplified SNMP Switch registration (only managementIp + snmpCommunity) & NMS Poll Snapshot ingestion
  const nmsSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA',
    rackId: snmpRack.rackId,
    hostname: 'SW-NMS-POLL-01',
    vendor: 'Ruijie',
    model: 'RG-S6220-48XS6QXS-H',
    managementIp: '198.51.100.88',
    snmpCommunity: 'public-ro',
    initialPortCount: 2,
    portPrefix: 'TenGigabitEthernet0/',
    status: 'Active'
  });
  assert.strictEqual(nmsSw.success, true);

  const pollRes = snmpBox.apiIngestSnmpPollSnapshot_({
    sourceIp: '198.51.100.88',
    community: 'public-ro',
    sysName: 'SW-NMS-POLL-01',
    ports: [
      { ifIndex: '1', portName: 'Te0/1', operStatus: 'Down', speedMbps: 10000, ifAlias: 'CUST-DEMO-01', pvid: '3010' },
      { ifIndex: '49', portName: 'FortyGigabitEthernet0/49', operStatus: 'Up', speedMbps: 40000, ifAlias: 'Uplink Core-A', allowedVlans: 'VLAN 3010, VLAN 3917' }
    ],
    vlans: [
      { vlanId: '3010', vlanName: 'VLAN-CUST-3010', modeAllowed: 'Trunk' },
      { vlanId: '3917', vlanName: 'VLAN-CORE-3917', modeAllowed: 'QinQ' }
    ]
  }, 'SecretHook42!');
  assert.strictEqual(pollRes.success, true);
  assert.strictEqual(pollRes.totalPortsPolled, 2);
  assert.strictEqual(pollRes.upCount, 1);
  assert.strictEqual(pollRes.downCount, 1);
  assert.strictEqual(pollRes.createdPorts, 1);
  assert.strictEqual(pollRes.createdVlans, 2);

  const nmsInv = snmpBox.apiGetInventoryOverview(snmpTok);
  const nmsSwObj = nmsInv.switches.find(s => s.SWITCH_ID === nmsSw.switchId);
  assert.strictEqual(nmsSwObj.LAST_TRAP_TYPE, 'SNMP Poll');
  assert.ok(nmsSwObj.LAST_TRAP_SUMMARY.includes('1 Up') && nmsSwObj.LAST_TRAP_SUMMARY.includes('1 Down'));

  const nmsPorts = nmsInv.ports.filter(p => p.SWITCH_ID === nmsSw.switchId);
  const p1 = nmsPorts.find(p => p.PORT_NAME === 'TenGigabitEthernet0/1');
  const p49 = nmsPorts.find(p => p.PORT_NAME === 'FortyGigabitEthernet0/49');
  assert.strictEqual(p1.OPERATIONAL_STATUS, 'Down');
  assert.strictEqual(p1.PORT_TYPE, '10G SFP+');
  assert.ok(p1.NOTES.includes('CUST-DEMO-01') && p1.NOTES.includes('3010'));
  assert.strictEqual(p49.OPERATIONAL_STATUS, 'Up');
  assert.strictEqual(p49.PORT_TYPE, '40G QSFP+');
  assert.strictEqual(p49.PORT_ROLE, 'Uplink');
  const nmsVlans = nmsInv.vlans.filter(v => v.SWITCH_ID === nmsSw.switchId);
  assert.ok(nmsVlans.some(v => String(v.VLAN_ID) === '3010' && /^VLP-/.test(v.VLAN_POLICY_ID)));

  // 25f. SNMP Health Indicators: pending -> connected -> disconnected -> auth_error -> GAS collector -> reset on IP edit
  assert.strictEqual(nmsSwObj.SNMP_HEALTH.state, 'connected');
  assert.strictEqual(nmsSwObj.SNMP_HEALTH.label, 'SNMP Connected');

  snmpBox.recordSnmpPollFailureInternal_('SNMP_POLLER', nmsSw.switchId, 'SNMP timeout ke 198.51.100.88:161 (2500ms)');
  let hInv = snmpBox.apiGetInventoryOverview(snmpTok);
  let hSw = hInv.switches.find(s => s.SWITCH_ID === nmsSw.switchId);
  assert.strictEqual(hSw.SNMP_HEALTH.state, 'disconnected');
  assert.strictEqual(hSw.SNMP_HEALTH.label, 'SNMP Disconnected');
  assert.ok(hSw.SNMP_HEALTH.reason.includes('timeout'));

  snmpBox.recordSnmpPollFailureInternal_('SNMP_POLLER', nmsSw.switchId, 'SNMP Community tidak cocok');
  hInv = snmpBox.apiGetInventoryOverview(snmpTok);
  hSw = hInv.switches.find(s => s.SWITCH_ID === nmsSw.switchId);
  assert.strictEqual(hSw.SNMP_HEALTH.state, 'auth_error');
  assert.strictEqual(hSw.SNMP_HEALTH.label, 'SNMP Auth Error');

  assert.throws(() => snmpBox.apiSyncSwitchSnmpNow(snmpTok, nmsSw.switchId), /Google Apps Script|Node\.js/);
  hInv = snmpBox.apiGetInventoryOverview(snmpTok);
  hSw = hInv.switches.find(s => s.SWITCH_ID === nmsSw.switchId);
  assert.strictEqual(hSw.SNMP_HEALTH.state, 'error');
  assert.ok(hSw.SNMP_HEALTH.label.includes('Collector'));

  // Updating SNMP Community resets status back to pending ("Menunggu Sync SNMP")
  snmpBox.apiSaveSwitch(snmpTok, {
    switchId: nmsSw.switchId,
    dcId: 'DC-ALPHA',
    rackId: snmpRack.rackId,
    hostname: 'SW-NMS-POLL-01',
    vendor: 'Ruijie',
    model: 'RG-S6220-48XS6QXS-H',
    managementIp: '198.51.100.88',
    snmpCommunity: 'new-comm-ro',
    status: 'Active'
  });
  hInv = snmpBox.apiGetInventoryOverview(snmpTok);
  hSw = hInv.switches.find(s => s.SWITCH_ID === nmsSw.switchId);
  assert.strictEqual(hSw.SNMP_HEALTH.state, 'pending');
  assert.strictEqual(hSw.SNMP_HEALTH.label, 'Menunggu Sync SNMP');

  // 25g. Zero-touch Switch creation (ONLY IP + SNMP Community, blank hostname/vendor/model) -> SNMP auto-detects Hostname, Vendor, Model/Type, LAG, Uplink & Down-port rates
  const ztSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA',
    rackId: snmpRack.rackId,
    managementIp: '198.51.100.123',
    snmpCommunity: 'auto-ro',
    status: 'Active'
  });
  assert.strictEqual(ztSw.success, true);
  assert.ok(ztSw.switchId);

  const ztPoll = snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: ztSw.switchId,
    sourceIp: '198.51.100.123',
    community: 'auto-ro',
    sysName: 'SW-HW-CORE-01.corp.local',
    sysObjectID: '1.3.6.1.4.1.2011.2.239.5',
    sysDescr: 'Huawei Versatile Routing Platform Software CE6810-48S4Q-EI Version 8.180',
    ports: [
      { ifIndex: '10', portName: '10GE1/0/1', ifType: 6, operStatus: 'Down', speedMbps: 0, ifAlias: 'CUST-ZERO-TOUCH', pvid: '2050', vlanMode: 'Access' },
      { ifIndex: '11', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000, ifAlias: 'Uplink Backbone Core-1', bondingGroup: 'Eth-Trunk1', allowedVlans: 'VLAN 2050, VLAN 3900', vlanMode: 'Trunk' },
      { ifIndex: '49', portName: '40GE1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 40000, ifAlias: 'Uplink Peer-IX' },
      { ifIndex: '100', portName: 'Eth-Trunk1', ifType: 161, operStatus: 'Up', speedMbps: 20000, ifAlias: 'LAG Uplink Core' }
    ],
    vlans: [
      { vlanId: '2050', vlanName: 'CUST-ZT-2050', modeAllowed: 'Access' },
      { vlanId: '3900', vlanName: 'CORE-BB-3900', modeAllowed: 'Trunk' }
    ]
  }, 'SecretHook42!');
  assert.strictEqual(ztPoll.vendor, 'Huawei');
  assert.strictEqual(ztPoll.model, 'CE6810-48S4Q-EI');
  assert.strictEqual(ztPoll.hostname, 'SW-HW-CORE-01');

  const ztInv = snmpBox.apiGetInventoryOverview(snmpTok);
  const ztSwObj = ztInv.switches.find(s => s.SWITCH_ID === ztSw.switchId);
  assert.strictEqual(ztSwObj.HOSTNAME, 'SW-HW-CORE-01');
  assert.strictEqual(ztSwObj.VENDOR, 'Huawei');
  assert.strictEqual(ztSwObj.MODEL, 'CE6810-48S4Q-EI');
  assert.strictEqual(ztSwObj.SNMP_HEALTH.state, 'connected');

  const ztPorts = ztInv.ports.filter(p => p.SWITCH_ID === ztSw.switchId);
  const ztP1 = ztPorts.find(p => p.PORT_NAME === '10GE1/0/1');
  const ztP2 = ztPorts.find(p => p.PORT_NAME === '10GE1/0/2');
  const ztLag = ztPorts.find(p => p.PORT_NAME === 'Eth-Trunk1');
  assert.strictEqual(ztP1.PORT_TYPE, '10G SFP+'); // inferred even while speedMbps === 0 (Down)!
  assert.strictEqual(ztP2.BONDING_GROUP, 'Eth-Trunk1');
  assert.strictEqual(ztP2.PORT_ROLE, 'Uplink');
  assert.strictEqual(ztLag.IS_BONDING, true);
  assert.strictEqual(ztLag.PORT_TYPE, 'LAG / Bonding');

  // 25h. Huawei CE6881-48S6CQ full walk: Down 100GE reporting 40G stays 100G QSFP28, stale placeholders pruned, empty default VLANs pruned, SNMP-live Up port renders slot-up
  const ceSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA',
    rackId: snmpRack.rackId,
    hostname: 'SW-CE6881-DEMO',
    vendor: 'Huawei',
    model: 'CE6881-48S6CQ',
    managementIp: '198.51.100.186',
    snmpCommunity: 'ce-ro',
    initialPortCount: 2,
    portPrefix: '100GE1/0/',
    startNumber: 49,
    status: 'Active'
  });
  // Seed a stale default VLAN 0002 & an active named VLAN 2815
  snmpBox.apiSaveVlanPolicy(snmpTok, { switchId: ceSw.switchId, vlanId: 2, vlanName: 'VLAN 0002', modeAllowed: 'Trunk', status: 'Active' });
  snmpBox.apiSaveVlanPolicy(snmpTok, { switchId: ceSw.switchId, vlanId: 2815, vlanName: 'CUST-TASIK', modeAllowed: 'Access', status: 'Active' });

  const cePortsSnap = [];
  for (let i = 1; i <= 12; i++) {
    cePortsSnap.push({ ifIndex: String(i), portName: '10GE1/0/' + i, ifType: 6, operStatus: i <= 4 ? 'Up' : 'Down', speedMbps: i <= 4 ? 10000 : 1000 });
  }
  for (let i = 1; i <= 6; i++) {
    cePortsSnap.push({ ifIndex: String(100 + i), portName: '100GE1/0/' + i, ifType: 6, operStatus: (i === 1 || i === 4) ? 'Up' : 'Down', speedMbps: (i === 1 || i === 4) ? 100000 : 40000 });
  }
  cePortsSnap.push({ ifIndex: '999', portName: 'NULL0', ifType: 1, operStatus: 'Up', speedMbps: 0 });

  const cePoll = snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: ceSw.switchId,
    sourceIp: '198.51.100.186',
    community: 'ce-ro',
    sysName: 'SW-CE6881-DEMO',
    pruneUnusedDefaultVlans: true,
    ports: cePortsSnap,
    vlans: [{ vlanId: '2815', vlanName: 'CUST-TASIK', modeAllowed: 'Access' }]
  }, 'SecretHook42!');
  assert.strictEqual(cePoll.upCount, 6); // 4x 10GE + 2x 100GE (excludes NULL0)
  assert.strictEqual(cePoll.downCount, 12);

  const ceInv = snmpBox.apiGetInventoryOverview(snmpTok);
  const ceSwObj = ceInv.switches.find(s => s.SWITCH_ID === ceSw.switchId);
  const cePortsNow = ceInv.ports.filter(p => p.SWITCH_ID === ceSw.switchId && !p.IS_BONDING);
  assert.strictEqual(cePortsNow.length, 18, 'Stale placeholder 100GE1/0/49..50 must be pruned cleanly');
  assert.ok(!cePortsNow.some(p => p.PORT_TYPE === '40G QSFP+'), 'Down 100GE cages reporting 40000 Mbps must stay 100G QSFP28');
  assert.ok(!cePortsNow.some(p => p.PORT_TYPE === '1G SFP'), 'Down 10GE cages reporting 1000 Mbps must stay 10G SFP+');
  const ceVlansNow = ceInv.vlans.filter(v => v.SWITCH_ID === ceSw.switchId);
  assert.strictEqual(ceVlansNow.some(v => String(v.VLAN_ID) === '2'), false, 'Unused default Huawei VLAN 0002 must be pruned');
  assert.strictEqual(ceVlansNow.some(v => String(v.VLAN_ID) === '2815'), true, 'Active VLAN 2815 must remain');

  // Verify frontend renders SNMP-live Up 100GE1/0/1 (even without IS_OCCUPIED) as green slot-up inside .sw-uplink-group
  const cePanelHtml = renderPortsPanelFn(ceSwObj, cePortsNow, { mode: 'inventory' });
  assert.ok(cePanelHtml.includes('sw-uplink-group') && cePanelHtml.includes('100G QSFP28 (100GE1/0/)'), '100GE ports must group cleanly in right high-speed section');
  assert.ok(/data-port-state="up"[^>]*data-port-search="100ge1\/0\/1\b[^>]*class="sw-slot slot-up\b/.test(cePanelHtml), 'SNMP-live Up 100GE1/0/1 must render green slot-up even when IS_OCCUPIED is false');

  // 25i. Universal multi-vendor SNMP auto-discovery & faceplate mapping (Cisco Catalyst, Arista EOS, Juniper QFX/EX, Ruijie, H3C, MikroTik)
  // 1) Cisco Catalyst C9200L-24T-4X: 1G access + 10G SFP+ uplinks, saturated 32-bit ifSpeed (4295 Mbps), Cisco reserved VLANs 1002..1005 ignored, OOB/Null0/Stack excluded
  const ciscoSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, managementIp: '198.51.100.201', snmpCommunity: 'cisco-ro', status: 'Active'
  });
  const ciscoSnapPorts = [];
  for (let i = 1; i <= 12; i++) {
    ciscoSnapPorts.push({ ifIndex: String(10100 + i), portName: 'Gi1/0/' + i, ifType: 6, operStatus: i <= 3 ? 'Up' : 'Down', speedMbps: i <= 3 ? 1000 : 0 });
  }
  for (let i = 1; i <= 4; i++) {
    // Te1/0/1 UP with saturated 32-bit ifSpeed=4295 Mbps; Te1/0/2..4 Down with 0 Mbps -> ALL must stay 10G SFP+!
    ciscoSnapPorts.push({ ifIndex: String(10200 + i), portName: 'Te1/0/' + i, ifType: 6, operStatus: i === 1 ? 'Up' : 'Down', speedMbps: i === 1 ? 4295 : 0 });
  }
  ciscoSnapPorts.push(
    { ifIndex: '1', portName: 'Vlan1', ifType: 53, operStatus: 'Up', speedMbps: 1000 },
    { ifIndex: '2', portName: 'Nu0', ifType: 1, operStatus: 'Up', speedMbps: 0 },
    { ifIndex: '3', portName: 'StackPort1', ifType: 1, operStatus: 'Up', speedMbps: 0 },
    { ifIndex: '4', portName: 'Gi1/0/1.100', ifType: 135, operStatus: 'Up', speedMbps: 1000 },
    { ifIndex: '5', portName: 'Po1', ifType: 161, operStatus: 'Up', speedMbps: 20000 }
  );
  const ciscoPoll = snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: ciscoSw.switchId, sourceIp: '198.51.100.201', community: 'cisco-ro',
    sysName: 'SW-CISCO-ACC-01.corp', sysObjectID: '1.3.6.1.4.1.9.1.2694',
    sysDescr: 'Cisco IOS Software [Amsterdam], Catalyst L3 Switch Software (CAT9K_LITE_IOSXE), C9200L-24T-4X',
    ports: ciscoSnapPorts,
    vlans: [
      { vlanId: '100', vlanName: 'MGMT-100', modeAllowed: 'Trunk' },
      { vlanId: '1002', vlanName: 'fddi-default', modeAllowed: 'Trunk' },
      { vlanId: '1005', vlanName: 'trnet-default', modeAllowed: 'Trunk' }
    ]
  }, 'SecretHook42!');
  assert.strictEqual(ciscoPoll.vendor, 'Cisco');
  assert.strictEqual(ciscoPoll.model, 'C9200L-24T-4X');
  assert.strictEqual(ciscoPoll.hostname, 'SW-CISCO-ACC-01');
  const mvInv1 = snmpBox.apiGetInventoryOverview(snmpTok);
  const ciscoPortsNow = mvInv1.ports.filter(p => p.SWITCH_ID === ciscoSw.switchId);
  const ciscoPhys = ciscoPortsNow.filter(p => !p.IS_BONDING);
  assert.strictEqual(ciscoPhys.length, 16, 'Cisco virtual/Null0/Stack/subif interfaces must be excluded');
  assert.ok(ciscoPhys.filter(p => /^Te1\/0\//.test(p.PORT_NAME)).every(p => p.PORT_TYPE === '10G SFP+'), 'Cisco Te ports with saturated 4295 Mbps or Down must stay 10G SFP+');
  const ciscoVlansNow = mvInv1.vlans.filter(v => v.SWITCH_ID === ciscoSw.switchId);
  assert.strictEqual(ciscoVlansNow.some(v => Number(v.VLAN_ID) >= 1002 && Number(v.VLAN_ID) <= 1005), false, 'Cisco reserved VLANs 1002..1005 must be skipped');
  const ciscoPanelHtml = renderPortsPanelFn(mvInv1.switches.find(s => s.SWITCH_ID === ciscoSw.switchId), ciscoPortsNow, { mode: 'inventory' });
  assert.ok(ciscoPanelHtml.includes('sw-uplink-group') && ciscoPanelHtml.includes('10G SFP+ (Te1/0/)'), '1G Cisco Catalyst must separate 10G Te1/0/ uplinks into right bay');
  // Verify natural sorting: Gi1/0/2 appears before Gi1/0/10!
  assert.ok(ciscoPanelHtml.indexOf('data-port-search="gi1/0/2 ') < ciscoPanelHtml.indexOf('data-port-search="gi1/0/10 '), 'Natural numeric sorting must place Gi1/0/2 before Gi1/0/10');

  // 2) Arista EOS DCS-7050S-64: generic Ethernet1..48 (10G) + Ethernet49/1..52/1 (40G) Down bank rate + Management1 excluded
  const aristaSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, managementIp: '198.51.100.202', snmpCommunity: 'arista-ro', status: 'Active'
  });
  const aristaSnap = [
    { ifIndex: '1000', portName: 'Management1', ifType: 6, operStatus: 'Up', speedMbps: 1000 },
    { ifIndex: '1', portName: 'Ethernet1', ifType: 6, operStatus: 'Down', speedMbps: 0 },
    { ifIndex: '2', portName: 'Ethernet2', ifType: 6, operStatus: 'Up', speedMbps: 10000 },
    { ifIndex: '10', portName: 'Ethernet10', ifType: 6, operStatus: 'Down', speedMbps: 0 },
    { ifIndex: '49', portName: 'Ethernet49/1', ifType: 6, operStatus: 'Down', speedMbps: 0 },
    { ifIndex: '50', portName: 'Ethernet50/1', ifType: 6, operStatus: 'Up', speedMbps: 40000 }
  ];
  const aristaPoll = snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: aristaSw.switchId, sourceIp: '198.51.100.202', community: 'arista-ro',
    sysName: 'SW-ARISTA-TOR-01', sysObjectID: '1.3.6.1.4.1.30065.1.3011.7050.2528',
    sysDescr: 'Arista Networks EOS version 4.24.2F running on an Arista Networks DCS-7050S-64',
    ports: aristaSnap, vlans: []
  }, 'SecretHook42!');
  assert.strictEqual(aristaPoll.vendor, 'Arista');
  assert.strictEqual(aristaPoll.model, 'DCS-7050S-64');
  const mvInv2 = snmpBox.apiGetInventoryOverview(snmpTok);
  const aristaPorts = mvInv2.ports.filter(p => p.SWITCH_ID === aristaSw.switchId);
  assert.strictEqual(aristaPorts.some(p => /Management1/i.test(p.PORT_NAME)), false, 'Arista Management1 OOB must be excluded');
  assert.strictEqual(aristaPorts.find(p => p.PORT_NAME === 'Ethernet1').PORT_TYPE, '10G SFP+', 'Arista Down Ethernet1 must inherit 10G bank rate');
  assert.strictEqual(aristaPorts.find(p => p.PORT_NAME === 'Ethernet49/1').PORT_TYPE, '40G QSFP+', 'Arista Down Ethernet49/1 must inherit 40G QSFP+ bank rate');

  // 3) Juniper QFX5120-48Y + Ruijie (spaced port name) + H3C (hyphenated) + MikroTik CRS328 (ether + sfp-sfpplus)
  const junSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, managementIp: '198.51.100.203', snmpCommunity: 'jun-ro', status: 'Active'
  });
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: junSw.switchId, sourceIp: '198.51.100.203', community: 'jun-ro',
    sysName: 'SW-JUN-QFX-01', sysObjectID: '1.3.6.1.4.1.2636.1.1.1.2.135',
    sysDescr: 'Juniper Networks, Inc. qfx5120-48y-8c Ethernet Switch, kernel JUNOS 21.4R3',
    ports: [
      { ifIndex: '1', portName: 'em0', ifType: 6, operStatus: 'Up', speedMbps: 1000 },
      { ifIndex: '2', portName: 'pfe-0/0/0', ifType: 1, operStatus: 'Up', speedMbps: 0 },
      { ifIndex: '3', portName: 'xe-0/0/0.0', ifType: 53, operStatus: 'Up', speedMbps: 10000 },
      { ifIndex: '10', portName: 'xe-0/0/0', ifType: 6, operStatus: 'Up', speedMbps: 10000 },
      { ifIndex: '58', portName: 'et-0/0/48', ifType: 6, operStatus: 'Down', speedMbps: 0 },
      { ifIndex: '90', portName: 'ae0', ifType: 161, operStatus: 'Up', speedMbps: 20000 }
    ], vlans: []
  }, 'SecretHook42!');

  const mtSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, managementIp: '198.51.100.204', snmpCommunity: 'mt-ro', status: 'Active'
  });
  const mtPortsSnap = [
    { ifIndex: '90', portName: 'bridge-local', ifType: 209, operStatus: 'Up', speedMbps: 0 },
    { ifIndex: '91', portName: 'wireguard1', ifType: 131, operStatus: 'Up', speedMbps: 0 }
  ];
  for (let i = 1; i <= 8; i++) mtPortsSnap.push({ ifIndex: String(i), portName: 'ether' + i, ifType: 6, operStatus: i <= 2 ? 'Up' : 'Down', speedMbps: i <= 2 ? 1000 : 0 });
  for (let i = 1; i <= 4; i++) mtPortsSnap.push({ ifIndex: String(20 + i), portName: 'sfp-sfpplus' + i, ifType: 6, operStatus: i === 1 ? 'Up' : 'Down', speedMbps: i === 1 ? 10000 : 0 });
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: mtSw.switchId, sourceIp: '198.51.100.204', community: 'mt-ro',
    sysName: 'SW-MT-CRS328', sysObjectID: '1.3.6.1.4.1.14988.1',
    sysDescr: 'RouterOS CRS328-24P-4S+',
    ports: mtPortsSnap, vlans: []
  }, 'SecretHook42!');

  const mvInv3 = snmpBox.apiGetInventoryOverview(snmpTok);
  const junPorts = mvInv3.ports.filter(p => p.SWITCH_ID === junSw.switchId);
  assert.strictEqual(junPorts.length, 3, 'Juniper must keep only xe-0/0/0, et-0/0/48, and ae0 (excluding em0, pfe-, subif .0)');
  assert.strictEqual(junPorts.find(p => p.PORT_NAME === 'et-0/0/48').PORT_TYPE, '100G QSFP28');
  assert.strictEqual(junPorts.find(p => p.PORT_NAME === 'ae0').IS_BONDING, true);
  assert.strictEqual(snmpBox.normalizeSnmpPortToken_('TenGigabitEthernet 0/1'), snmpBox.normalizeSnmpPortToken_('Te0/1'), 'Ruijie spaced TenGigabitEthernet 0/1 must normalize identically to Te0/1');
  assert.strictEqual(snmpBox.normalizeSnmpPortToken_('Ten-GigabitEthernet1/0/1'), snmpBox.normalizeSnmpPortToken_('Te1/0/1'), 'H3C hyphenated Ten-GigabitEthernet1/0/1 must normalize identically to Te1/0/1');

  const mtPorts = mvInv3.ports.filter(p => p.SWITCH_ID === mtSw.switchId);

  // 25k. Verify RFC 2863 ifOperStatus 6 (notPresent) / 7 (lowerLayerDown) -> Down (NEVER green Up!) + Ghost Alias Deduplication (Ethernet1/x vs Ethernetx)
  const npSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, hostname: 'SW-ARISTA-NOTPRESENT',
    vendor: 'Arista', model: 'DCS-7050S-52-R', managementIp: '198.51.100.209', snmpCommunity: 'np-ro', status: 'Active'
  });
  const npCust = snmpBox.apiAddCustomer(snmpTok, {
    customerName: 'PT Demo Arista Migrate', customerType: 'Local Loop', phone: '081200002299', skipConnectionCheck: true
  });
  // Seed legacy duplicate pair (Ethernet1/1..16 with stale Up + "Not Present", plus Ethernet1..16 already created)
  let ghostPort5Id = '';
  for (let i = 1; i <= 16; i++) {
    const gp = snmpBox.apiSavePort(snmpTok, {
      switchId: npSw.switchId, portName: 'Ethernet1/' + i, portType: '10G SFP+',
      operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client',
      notes: i >= 7 ? 'Not Present' : ''
    });
    if (i === 5) ghostPort5Id = gp.portId;
    snmpBox.apiSavePort(snmpTok, {
      switchId: npSw.switchId, portName: 'Ethernet' + i, portType: '10G SFP+',
      operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client'
    });
  }
  snmpBox.apiAddInterconnection(snmpTok, {
    customerId: npCust.customerId, dataCenterId: 'DC-ALPHA', rackId: snmpRack.rackId,
    switchId: npSw.switchId, portId: ghostPort5Id, vlanMode: 'Access', vlanId: 3921, connectionStatus: 'Active'
  });
  const npSnap = [];
  for (let i = 1; i <= 16; i++) {
    const rawCode = i <= 5 ? '1' : (i === 6 ? '2' : (i <= 14 ? '6' : '7')); // 5 Up, 1 Down, 8 notPresent, 2 lowerLayerDown
    npSnap.push({
      ifIndex: String(i),
      portName: 'Ethernet' + i,
      ifType: 6,
      operStatus: rawCode,
      rawOperStatus: rawCode,
      speedMbps: i <= 5 ? 10000 : 0,
      ifAlias: i >= 7 ? 'Not Present' : ('LINK-' + i)
    });
  }
  const notifsBeforeNp = snmpBox.apiGetNotifications(snmpTok, false).length;
  const npPoll = snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: npSw.switchId, sourceIp: '198.51.100.209', community: 'np-ro',
    sysName: 'SW-ARISTA-NOTPRESENT', sysDescr: 'Arista Networks EOS DCS-7050S-52-R',
    ports: npSnap, vlans: []
  }, 'SecretHook42!');
  assert.strictEqual(npPoll.upCount, 5, 'Exactly 5 ports are Up');
  assert.strictEqual(npPoll.downCount, 11, 'All 1 Down + 8 notPresent + 2 lowerLayerDown must count as Down (not ignored!)');

  const npInv = snmpBox.apiGetInventoryOverview(snmpTok);
  const npPorts = npInv.ports.filter(p => p.SWITCH_ID === npSw.switchId && !p.IS_BONDING);
  assert.strictEqual(npPorts.length, 16, 'All 16 duplicate ghost Ethernet1/x ports must be pruned (32 -> 16)');
  assert.strictEqual(npPorts.filter(p => p.OPERATIONAL_STATUS === 'Up').length, 5, 'ONLY 5 live Up ports may remain Up');
  assert.strictEqual(npPorts.filter(p => p.OPERATIONAL_STATUS === 'Down').length, 11, 'All notPresent (6) & lowerLayerDown (7) ports must be Down (empty gray on chassis)');
  const npPort5 = npPorts.find(p => p.PORT_NAME === 'Ethernet5');
  assert.strictEqual(npPort5.IS_OCCUPIED, true, 'Active client connection on ghost Ethernet1/5 must seamlessly migrate to live Ethernet5');
  const npPort10 = npPorts.find(p => p.PORT_NAME === 'Ethernet10');
  assert.strictEqual(npPort10.NOTES, '', 'Stale "Not Present" placeholder note must be cleared');

  // Verify frontend renders notPresent Ethernet10 as GRAY slot-empty (NOT green slot-up!)
  const npSwObj = npInv.switches.find(s => s.SWITCH_ID === npSw.switchId);
  const npPanelHtml = renderPortsPanelFn(npSwObj, npPorts, { mode: 'inventory' });
  assert.ok(/data-port-state="empty"[^>]*data-port-search="ethernet10\b[^>]*class="sw-slot slot-empty\b/.test(npPanelHtml), 'notPresent Ethernet10 must render as gray slot-empty, NEVER green slot-up');
  const notifsAfterNp = snmpBox.apiGetNotifications(snmpTok, false).slice(0, Math.max(0, snmpBox.apiGetNotifications(snmpTok, false).length - notifsBeforeNp));
  assert.strictEqual(notifsAfterNp.some(n => n.TITLE.includes('Ethernet10')), false, 'Unoccupied notPresent empty cage must NOT trigger Port Mati spam notification');
  assert.strictEqual(mtPorts.length, 12, 'MikroTik must exclude bridge-local and wireguard1');
  assert.strictEqual(mtPorts.find(p => p.PORT_NAME === 'ether1').PORT_TYPE, '1G Copper');
  assert.strictEqual(mtPorts.find(p => p.PORT_NAME === 'sfp-sfpplus2').PORT_TYPE, '10G SFP+');
  const mtPanelHtml = renderPortsPanelFn(mvInv3.switches.find(s => s.SWITCH_ID === mtSw.switchId), mtPorts, { mode: 'inventory' });
  assert.ok(mtPanelHtml.includes('sw-uplink-group') && mtPanelHtml.includes('10G SFP+ (sfp-sfpplus)'), 'MikroTik CRS328 must group sfp-sfpplus1..4 in right uplink bay');

  // 25j. SNMP Version selector (v2c default, v1, auto) & Comprehensive Multi-Vendor Switch Catalog (30+ brands)
  assert.ok(componentsHtml.includes('id="mSwSnmpVersion"') && componentsHtml.includes('value="v2c" selected') && componentsHtml.includes('value="v1"') && componentsHtml.includes('value="auto"'), 'Switch modal must expose SNMP version selector defaulting to v2c');
  assert.ok(componentsHtml.includes('id="switchVendorOptionsList"'), 'Switch modal must expose vendor catalog datalist');
  const verSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, hostname: 'SW-SNMP-VER-TEST', managementIp: '198.51.100.210', snmpCommunity: 'ver-ro', snmpVersion: 'v1', status: 'Active'
  });
  let verInv = snmpBox.apiGetInventoryOverview(snmpTok);
  assert.strictEqual(verInv.switches.find(s => s.SWITCH_ID === verSw.switchId).SNMP_VERSION, 'v1');
  snmpBox.apiSaveSwitch(snmpTok, {
    switchId: verSw.switchId, dcId: 'DC-ALPHA', rackId: snmpRack.rackId, hostname: 'SW-SNMP-VER-TEST', managementIp: '198.51.100.210', snmpCommunity: 'ver-ro', snmpVersion: 'auto', status: 'Active'
  });
  verInv = snmpBox.apiGetInventoryOverview(snmpTok);
  assert.strictEqual(verInv.switches.find(s => s.SWITCH_ID === verSw.switchId).SNMP_VERSION, 'auto');

  const catalogSamples = [
    { oid: '1.3.6.1.4.1.3902.3.100', descr: 'ZXR10 5960-64H ROSNG Switch', vendor: 'ZTE', model: 'ZXR10 5960-64H', portCount: 54 },
    { oid: '1.3.6.1.4.1.3320.1.5600', descr: 'BDCOM S5600-48T6Q Enterprise Switch', vendor: 'BDCOM', model: 'S5600-48T6Q', portCount: 54 },
    { oid: '1.3.6.1.4.1.6027.1.5.1', descr: 'Dell EMC Networking OS10 S5248F-ON', vendor: 'Dell', model: 'S5248F-ON', portCount: 54 },
    { oid: '1.3.6.1.4.1.25506.1.999', descr: 'H3C Comware Platform Software S6850-56HF', vendor: 'H3C', model: 'S6850-56HF', portCount: 56 },
    { oid: '1.3.6.1.4.1.47196.4.1.1', descr: 'Aruba JL627A Aruba 8325-48Y8C Switch', vendor: 'Aruba', model: 'JL627A', portCount: 56 },
    { oid: '1.3.6.1.4.1.1916.2.1', descr: 'ExtremeXOS (X670-G2-48x-4q) version 30.7', vendor: 'Extreme Networks', model: 'X670-G2-48x-4q', portCount: 52 },
    { oid: '1.3.6.1.4.1.1991.1.3.62', descr: 'Brocade ICX7750-48F, IronWare Version 08.0.95', vendor: 'Brocade', model: 'ICX7750-48F', portCount: 54 },
    { oid: '1.3.6.1.4.1.6527.1.6.2', descr: 'TiMOS-B-21.10.R2 Nokia 7210 SAS-Mxp', vendor: 'Nokia', model: '7210 SAS-Mxp', portCount: 26 },
    { oid: '1.3.6.1.4.1.6486.801.1.1', descr: 'Alcatel-Lucent Enterprise OS6900-X48C6 8.9.R01', vendor: 'Alcatel-Lucent', model: 'OS6900-X48C6', portCount: 54 },
    { oid: '1.3.6.1.4.1.11863.5.1', descr: 'TP-Link JetStream 24-Port TL-SG3428X', vendor: 'TP-Link', model: 'TL-SG3428X', portCount: 28 },
    { oid: '1.3.6.1.4.1.41112.1.6', descr: 'USW-Pro-48 6.5.59.14777', vendor: 'Ubiquiti', model: 'USW-Pro-48', portCount: 52 },
    { oid: '1.3.6.1.4.1.171.10.153', descr: 'D-Link DGS-3630-52TC Gigabit L3 Stackable Switch', vendor: 'D-Link', model: 'DGS-3630-52TC', portCount: 52 },
    { oid: '1.3.6.1.4.1.52642.1.1', descr: 'FS.com N8560-48BC Data Center Switch', vendor: 'FS.com', model: 'N8560-48BC', portCount: 56 },
    { oid: '1.3.6.1.4.1.33049.1.1', descr: 'Mellanox Onyx SN2700 32x100GbE Switch', vendor: 'NVIDIA / Mellanox', model: 'SN2700', portCount: 32 },
    { oid: '1.3.6.1.4.1.12356.106.1', descr: 'FortiSwitch FS-1048E v7.4.1', vendor: 'Fortinet', model: 'FS-1048E', portCount: 54 },
    { oid: '1.3.6.1.4.1.207.1.14.1', descr: 'AlliedWare Plus AT-x530-28GTXm', vendor: 'Allied Telesis', model: 'AT-x530-28GTXm', portCount: 28 },
    { oid: '1.3.6.1.4.1.4526.100.4', descr: 'NETGEAR M4300-52G ProSAFE Managed Switch', vendor: 'Netgear', model: 'M4300-52G', portCount: 52 },
    { oid: '1.3.6.1.4.1.890.1.15', descr: 'Zyxel XGS2220-54 L3 Access Switch', vendor: 'Zyxel', model: 'XGS2220-54', portCount: 54 },
    { oid: '1.3.6.1.4.1.259.10.1', descr: 'Edgecore AS7726-32X SONiC', vendor: 'Edgecore', model: 'AS7726-32X', portCount: 32 },
    { oid: '1.3.6.1.4.1.11408.11.1', descr: 'FiberHome S5800-48X6Q Switch', vendor: 'FiberHome', model: 'S5800-48X6Q', portCount: 54 }
  ];
  catalogSamples.forEach(sample => {
    const det = snmpBox.detectSwitchVendorAndModelFromSnmp_({ sysObjectID: sample.oid, sysDescr: sample.descr });
    assert.strictEqual(det.vendor, sample.vendor, 'Catalog PEN detection failed for ' + sample.vendor);
    assert.strictEqual(det.model, sample.model, 'Catalog model extraction failed for ' + sample.vendor + ': got ' + det.model);
    const hw = snmpBox.detectSwitchPortSpec_(det.vendor, det.model, sample.descr);
    assert.ok(hw && hw.portCount === sample.portCount, 'Catalog hardware spec portCount mismatch for ' + sample.vendor + ' ' + sample.model + ': got ' + (hw ? hw.portCount : 'null'));
  });
  // Verify vendor-specific physical & LAG interfaces (ZTE xgei-/cgei-/smartgroup, Allied Telesis port1.0.1, BDCOM TGigaEthernet)
  assert.strictEqual(snmpBox.isManageableSnmpInterfaceName_('port1.0.1', 6), true, 'Allied Telesis physical port1.0.1 must NOT be rejected by subinterface filter');
  assert.strictEqual(snmpBox.isManageableSnmpInterfaceName_('xgei-0/1/0/1', 6), true);
  assert.strictEqual(snmpBox.isManageableSnmpInterfaceName_('cgei-0/1/0/1', 6), true);
  assert.strictEqual(snmpBox.isManageableSnmpInterfaceName_('smartgroup1', 161), true);
  assert.strictEqual(snmpBox.inferSnmpPortTypeRate_(0, 'cgei-0/1/0/1', '', 6, null, 'Down'), '100G QSFP28');
  assert.strictEqual(snmpBox.inferSnmpPortTypeRate_(0, 'xgei-0/1/0/1', '', 6, null, 'Down'), '10G SFP+');
  assert.strictEqual(snmpBox.inferSnmpPortTypeRate_(0, 'TGigaEthernet0/1', '', 6, null, 'Down'), '10G SFP+');

  // 25k. SNMP live bonding member sync (including SNMP-live Up members without IS_OCCUPIED & stale member removal on hasLagTelemetry)
  const lagSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, managementIp: '198.51.100.220', snmpCommunity: 'lag-ro', status: 'Active'
  });
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: lagSw.switchId, sourceIp: '198.51.100.220', community: 'lag-ro',
    sysName: 'SW-ARISTA-LAG-01', sysObjectID: '1.3.6.1.4.1.30065.1.3011.7060',
    sysDescr: 'Arista Networks EOS DCS-7060CX-32S',
    hasLagTelemetry: true,
    ports: [
      { ifIndex: '1001', portName: 'Ethernet1/1', ifType: 6, operStatus: 'Up', speedMbps: 100000, bondingGroup: 'Port-Channel8' },
      { ifIndex: '2001', portName: 'Ethernet2/1', ifType: 6, operStatus: 'Up', speedMbps: 100000, bondingGroup: 'Port-Channel8' },
      { ifIndex: '3001', portName: 'Ethernet3/1', ifType: 6, operStatus: 'Down', speedMbps: 0, bondingGroup: 'Port-Channel3' },
      { ifIndex: '1000008', portName: 'Port-Channel8', ifType: 161, operStatus: 'Up', speedMbps: 200000, ifAlias: 'Uplink Peer-Core' },
      { ifIndex: '1000003', portName: 'Port-Channel3', ifType: 161, operStatus: 'Down', speedMbps: 0, ifAlias: 'Trunk Standby' }
    ], vlans: []
  }, 'SecretHook42!');
  let lagInv = snmpBox.apiGetInventoryOverview(snmpTok);
  let lagPorts = lagInv.ports.filter(p => p.SWITCH_ID === lagSw.switchId);
  assert.strictEqual(lagPorts.find(p => p.PORT_NAME === 'Ethernet1/1').BONDING_GROUP, 'Po8');
  assert.strictEqual(lagPorts.find(p => p.PORT_NAME === 'Ethernet2/1').BONDING_GROUP, 'Po8');
  assert.strictEqual(lagPorts.find(p => p.PORT_NAME === 'Ethernet3/1').BONDING_GROUP, 'Po3');
  const lagPanelHtml = renderPortsPanelFn(lagInv.switches.find(s => s.SWITCH_ID === lagSw.switchId), lagPorts, { mode: 'inventory' });
  assert.ok(lagPanelHtml.includes('200G (2×100G)') && lagPanelHtml.includes('sw-lag-member-dot up'), 'SNMP-live Up bonding members must aggregate speed and render green member dots even without manual IS_OCCUPIED');
  assert.ok(lagPanelHtml.includes('Po3') && lagPanelHtml.includes('100G') && !lagPanelHtml.includes('Belum ada member'), 'Down Port-Channel3 must still show its configured member Ethernet3/1');

  // Removing Ethernet2/1 from Port-Channel8 on live switch clears stale BONDING_GROUP cleanly
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: lagSw.switchId, sourceIp: '198.51.100.220', community: 'lag-ro',
    sysName: 'SW-ARISTA-LAG-01', hasLagTelemetry: true,
    ports: [
      { ifIndex: '1001', portName: 'Ethernet1/1', ifType: 6, operStatus: 'Up', speedMbps: 100000, bondingGroup: 'Port-Channel8' },
      { ifIndex: '2001', portName: 'Ethernet2/1', ifType: 6, operStatus: 'Up', speedMbps: 100000, bondingGroup: '' },
      { ifIndex: '1000008', portName: 'Port-Channel8', ifType: 161, operStatus: 'Up', speedMbps: 100000, ifAlias: 'Uplink Peer-Core' }
    ], vlans: []
  }, 'SecretHook42!');
  lagInv = snmpBox.apiGetInventoryOverview(snmpTok);
  lagPorts = lagInv.ports.filter(p => p.SWITCH_ID === lagSw.switchId);
  assert.strictEqual(lagPorts.find(p => p.PORT_NAME === 'Ethernet2/1').BONDING_GROUP, '', 'Removed bonding member must clear stale BONDING_GROUP when hasLagTelemetry is true');

  // 25l. Full NOC Telemetry (Traffic, Optics DDM, CRC, LLDP Auto-Uplink, Health), Port/SNMP Down Logging to Notification Center & SNMP Audit
  const nocSw = snmpBox.apiSaveSwitch(snmpTok, {
    dcId: 'DC-ALPHA', rackId: snmpRack.rackId, hostname: 'SW-NOC-AUDIT-01', vendor: 'Huawei', model: 'CE6881-48S6CQ',
    managementIp: '198.51.100.230', snmpCommunity: 'noc-ro', status: 'Active'
  });
  const nocP1 = snmpBox.apiSavePort(snmpTok, { switchId: nocSw.switchId, portName: '10GE1/0/1', portType: '10G SFP+', operationalStatus: 'Up', portRole: 'Client' });
  const nocP2 = snmpBox.apiSavePort(snmpTok, { switchId: nocSw.switchId, portName: '10GE1/0/2', portType: '10G SFP+', operationalStatus: 'Up', portRole: 'Client' });
  const nocP3 = snmpBox.apiSavePort(snmpTok, { switchId: nocSw.switchId, portName: '100GE1/0/1', portType: '100G QSFP28', operationalStatus: 'Up', portRole: 'Client' });
  const nocCust = snmpBox.apiAddCustomer(snmpTok, { customerName: 'PT NOC Alert Client', customerType: 'Local Loop', phone: '081100220033', city: 'Bandung' });
  snmpBox.apiAddInterconnection(snmpTok, {
    customerId: nocCust.customerId, dataCenterId: 'DC-ALPHA', rackId: snmpRack.rackId, switchId: nocSw.switchId, portId: nocP1.portId,
    vlanMode: 'Access', vlanId: '2815', connectionStatus: 'Active'
  });

  // Initial healthy poll with telemetry, LLDP neighbor on 100GE1/0/1, unbilled traffic on 10GE1/0/2, critical optic on 10GE1/0/1
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: nocSw.switchId, sourceIp: '198.51.100.230', community: 'noc-ro', sysName: 'SW-NOC-AUDIT-01',
    polledTier: 'full',
    telemetry: { uptimeSeconds: 86400, cpuPct: 24, memPct: 48, tempC: 41 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 10000, inBps: 1500000000, outBps: 900000000, rxDbm: -27.2, txDbm: -3.1, inErr: 120, outErr: 5, errDelta: 65, macCount: 3 },
      { ifIndex: '2', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000, inBps: 500000000, outBps: 250000000, macCount: 8, ifAlias: 'UNBILLED-CLIENT-X' },
      { ifIndex: '101', portName: '100GE1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 100000, lldpNeighbor: 'SW-CORE-JKT (100GE1/0/2)' }
    ], vlans: []
  }, 'SecretHook42!');

  const nocInv1 = snmpBox.apiGetInventoryOverview(snmpTok);
  const nocSwObj = nocInv1.switches.find(s => s.SWITCH_ID === nocSw.switchId);
  assert.strictEqual(nocSwObj.SNMP_TELEMETRY.cpuPct, 24);
  assert.strictEqual(nocSwObj.SNMP_TELEMETRY.tempC, 41);
  const nocPort3 = nocInv1.ports.find(p => p.PORT_ID === nocP3.portId);
  assert.strictEqual(nocPort3.PORT_ROLE, 'Uplink', 'LLDP neighbor on unoccupied port must auto-promote port to Uplink');
  assert.ok(nocPort3.UPLINK_TARGET.includes('SW-CORE-JKT'), 'LLDP neighbor must populate UPLINK_TARGET');

  // Next poll: customer port 10GE1/0/1 goes DOWN + switch reboot (uptime drops 86400 -> 120) -> must log & push Notification Center with Customer Name!
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: nocSw.switchId, sourceIp: '198.51.100.230', community: 'noc-ro', sysName: 'SW-NOC-AUDIT-01',
    polledTier: 'fast',
    telemetry: { uptimeSeconds: 120 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', ifType: 6, operStatus: 'Down', speedMbps: 0 },
      { ifIndex: '2', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000 }
    ], vlans: []
  }, 'SecretHook42!');

  // SNMP goes Disconnected -> logs snmpDown & notifies ONCE (second timeout must NOT duplicate notification!)
  snmpBox.recordSnmpPollFailureInternal_('SNMP_POLLER', nocSw.switchId, 'SNMP v2c timeout ke 198.51.100.230:161 (4000ms)');
  const ntfsAfterSnmpDown1 = snmpBox.apiGetNotifications(snmpTok, false);
  const snmpDownNtfs1 = ntfsAfterSnmpDown1.filter(n => n.TITLE.includes('SNMP Putus: SW-NOC-AUDIT-01'));
  assert.strictEqual(snmpDownNtfs1.length, 1, 'SNMP Disconnected transition must push 1 Notification Center alert');
  snmpBox.recordSnmpPollFailureInternal_('SNMP_POLLER', nocSw.switchId, 'SNMP v2c timeout ke 198.51.100.230:161 (4000ms)');
  const snmpDownNtfs2 = snmpBox.apiGetNotifications(snmpTok, false).filter(n => n.TITLE.includes('SNMP Putus: SW-NOC-AUDIT-01'));
  assert.strictEqual(snmpDownNtfs2.length, 1, 'Repeated SNMP timeout must NOT spam duplicate notifications');

  assert.ok(ntfsAfterSnmpDown1.some(n => n.TITLE.includes('Port Mati: SW-NOC-AUDIT-01 (10GE1/0/1)') && n.MESSAGE.includes('PT NOC Alert Client') && n.TARGET_RECORD_ID === nocCust.customerId), 'Port Down alert must include affected Customer Name and target customerId');
  assert.ok(ntfsAfterSnmpDown1.some(n => n.TITLE.includes('Switch Reboot: SW-NOC-AUDIT-01')), 'Uptime drop must alert Switch Reboot in Notification Center');
  assert.ok(ntfsAfterSnmpDown1.some(n => n.TITLE.includes('Optik Kritis: SW-NOC-AUDIT-01 (10GE1/0/1)')), 'Critical Rx -27.2 dBm must alert in Notification Center');
  assert.ok(ntfsAfterSnmpDown1.some(n => n.TITLE.includes('Error/CRC Port: SW-NOC-AUDIT-01 (10GE1/0/1)')), 'CRC error spike must alert in Notification Center');

  // Verify SNMP recovery logs snmpUp & audit returns unbilled port + down client + optic + errors + recentEvents
  snmpBox.apiIngestSnmpPollSnapshot_({
    switchId: nocSw.switchId, sourceIp: '198.51.100.230', community: 'noc-ro', sysName: 'SW-NOC-AUDIT-01',
    polledTier: 'fast',
    telemetry: { uptimeSeconds: 240 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', ifType: 6, operStatus: 'Down', speedMbps: 0 },
      { ifIndex: '2', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000 }
    ], vlans: []
  }, 'SecretHook42!');
  const ntfsAfterRec = snmpBox.apiGetNotifications(snmpTok, false);
  assert.ok(ntfsAfterRec.some(n => n.TITLE.includes('SNMP Pulih: SW-NOC-AUDIT-01')), 'SNMP recovery must alert SNMP Pulih in Notification Center');

  const snmpAuditRes = snmpBox.apiGetSnmpInventoryAudit(snmpTok, { switchId: nocSw.switchId });
  assert.ok(snmpAuditRes.unbilledPorts.some(p => p.portId === nocP2.portId), 'Audit must flag Up unoccupied client port 10GE1/0/2 as unbilled');
  assert.ok(snmpAuditRes.downActiveClients.some(p => p.portId === nocP1.portId && p.primaryCustomerId === nocCust.customerId), 'Audit must flag Active customer port 10GE1/0/1 that is Down');
  assert.ok(snmpAuditRes.opticWarnings.some(p => p.portId === nocP1.portId && p.opticStatus === 'crit'), 'Audit must list critical optic Rx port');
  assert.ok(snmpAuditRes.errorPorts.some(p => p.portId === nocP1.portId), 'Audit must list high-error port');
  assert.ok(snmpAuditRes.recentEvents.some(e => e.TRAP_TYPE === 'snmpDown') && snmpAuditRes.recentEvents.some(e => e.TRAP_TYPE === 'linkDown') && snmpAuditRes.recentEvents.some(e => e.TRAP_TYPE === 'snmpUp'), 'Recent events log must contain snmpDown, linkDown, and snmpUp');

  console.log('26. Testing IPAM (CIDR IPv4/IPv6, Visual Grid, Auto-Carve, Multi-Sheet Import, CIS Reconciler, Zombie IP & Export)...');
  const ipamBox = createGasSandbox();
  const ipamTok = bootstrapSuperAdminForTest(ipamBox).sessionToken;

  // Create CIS customers (Active + Inactive for Zombie test) + Switch Mgmt IP + Interconnection
  const ipCustA = ipamBox.apiAddCustomer(ipamTok, { customerName: 'PT Demo Nusantara Fiber', companyName: 'PT Demo Nusantara Fiber', customerType: 'Local Loop', customerStatus: 'Active', phone: '081200010001', ipAddress: '203.0.113.10', city: 'Bandung' });
  const ipCustB = ipamBox.apiAddCustomer(ipamTok, { customerName: 'PT Contoh Global Media', companyName: 'PT Contoh Global Media', customerType: 'Dedicated', customerStatus: 'Active', phone: '081200010002', city: 'Jakarta' });
  const ipCustZombie = ipamBox.apiAddCustomer(ipamTok, { customerName: 'PT Demo Mantan Klien', companyName: 'PT Demo Mantan Klien', customerType: 'Corporate', customerStatus: 'Inactive', phone: '081200010003', city: 'Surabaya' });
  const ipRack = ipamBox.apiSaveRack(ipamTok, { dcId: 'DC-ALPHA', rackName: 'RACK-IPAM-01', status: 'Active' });
  const ipSw = ipamBox.apiSaveSwitch(ipamTok, { dcId: 'DC-ALPHA', rackId: ipRack.rackId, hostname: 'SW-IPAM-CORE-01', vendor: 'Huawei', model: 'CE6881', managementIp: '10.99.1.10', status: 'Active' });
  const ipPort = ipamBox.apiSavePort(ipamTok, { switchId: ipSw.switchId, portName: '10GE1/0/1', portType: '10G SFP+', operationalStatus: 'Up', portRole: 'Client' });
  ipamBox.apiAddInterconnection(ipamTok, {
    customerId: ipCustA.customerId, dataCenterId: 'DC-ALPHA', rackId: ipRack.rackId, switchId: ipSw.switchId, portId: ipPort.portId,
    vlanMode: 'Access', vlanId: '210', connectionStatus: 'Active'
  });

  // 26a. CIDR IPv4 & IPv6 + Parent-Child Nesting + Duplicate Guard + Auto-Carve free /29
  const rootSub = ipamBox.apiSaveIpamSubnet(ipamTok, {
    cidr: '203.0.113.0/24', subnetName: 'Pool Public POP Alpha', vrf: 'Global Public', role: 'POP Pool', dcId: 'DC-ALPHA', gateway: '203.0.113.1'
  });
  assert.strictEqual(rootSub.success, true);
  assert.throws(() => ipamBox.apiSaveIpamSubnet(ipamTok, { cidr: '203.0.113.0/24', vrf: 'Global Public' }), /sudah terdaftar/);
  assert.throws(() => ipamBox.apiSaveIpamSubnet(ipamTok, { cidr: '203.0.113.0/24', vrf: 'Global Public', gateway: '198.51.100.1' }), /tidak berada di dalam subnet/);

  const v6Sub = ipamBox.apiSaveIpamSubnet(ipamTok, {
    cidr: '2001:db8:10::/48', subnetName: 'IPv6 Customer Aggregate', vrf: 'Global Public', role: 'Aggregate'
  });
  assert.strictEqual(v6Sub.cidr, '2001:db8:10::/48');

  // Carve free /29 from 203.0.113.0/24 (assign to PT Demo Nusantara Fiber via rawClientName auto-match!)
  const carved29 = ipamBox.apiCarveFreeSubnet(ipamTok, rootSub.subnetId, 29, {
    rawClientName: 'Demo Nusantara Fiber (DIA 100Mbps)', vlanId: '210'
  });
  assert.strictEqual(carved29.cidr, '203.0.113.0/29');
  assert.strictEqual(carved29.customerId, ipCustA.customerId, 'Auto-carved subnet must auto-match CIS customer PT Demo Nusantara Fiber');
  assert.strictEqual(carved29.matchStatus, 'Matched');

  // 26b. Visual IP Grid & Free Block Finder
  const subDetail = ipamBox.apiGetIpamSubnetDetail(ipamTok, rootSub.subnetId);
  assert.strictEqual(subDetail.gridMode, 'hosts');
  assert.strictEqual(subDetail.gridCells.length, 256, '/24 visual grid must have 256 cells');
  assert.strictEqual(subDetail.freeBlocks['/29'][0].cidr, '203.0.113.8/29', 'Next free /29 must skip allocated 203.0.113.0/29');
  assert.strictEqual(subDetail.freeBlocks['/30'][0].cidr, '203.0.113.8/30', 'Next free /30 must skip allocated 203.0.113.0/29');

  // 26c. Import External IP Database (CSV with Exact match, Typo/Review match, Unmatched, Zombie, Infra, Range)
  const extIpCsv = [
    'IP_PREFIX,NAMA_CLIENT,VRF,ROLE,STATUS,POP,VLAN,KETERANGAN',
    '203.0.113.16/29,Contoh Global Media,Global Public,Customer Static,Active,DC-ALPHA,211,DIA Static',
    '203.0.113.24/29,PT Demo Mantan Klien,Global Public,Customer Static,Active,DC-ALPHA,212,Blok Zombie Churn',
    '203.0.113.40,Contoh Global Medya Tbk,Global Public,Customer,Active,DC-ALPHA,211,Typo test -> Review/Match',
    '203.0.113.41,CV Pelanggan Baru Misterius,Global Public,Customer,Active,DC-ALPHA,215,Unmatched client',
    '203.0.113.42,Gateway Core Router,Global Public,Infrastructure,Reserved,DC-ALPHA,,Infra',
    '203.0.113.50-51,CV Pelanggan Baru Misterius,Global Public,Customer,Active,DC-ALPHA,215,Range expand 2 IP'
  ].join('\n');
  const prevIpam = ipamBox.apiPreviewIpamImport(ipamTok, { csvText: extIpCsv });
  assert.strictEqual(prevIpam.success, true);
  assert.strictEqual(prevIpam.subnetRows, 2);
  assert.strictEqual(prevIpam.addressRows, 5, 'Range 50-51 must expand to 2 host rows + 3 single hosts = 5');
  assert.ok(prevIpam.matchedCount >= 2, 'Exact customers must auto-match during preview');
  assert.ok(prevIpam.unmatchedCount >= 3, 'CV Pelanggan Baru Misterius (3 rows) must be Unmatched');

  const commitIpam = ipamBox.apiCommitIpamImport(ipamTok, { csvText: extIpCsv }, { autoCreateParentSubnet: true });
  assert.strictEqual(commitIpam.success, true);
  assert.strictEqual(commitIpam.subnetsInserted, 2);
  assert.strictEqual(commitIpam.addressesInserted, 5);

  // Idempotent re-import must not duplicate subnets or addresses
  const reCommitIpam = ipamBox.apiCommitIpamImport(ipamTok, { csvText: extIpCsv }, { autoCreateParentSubnet: true });
  assert.strictEqual(reCommitIpam.subnetsInserted, 0);
  assert.strictEqual(reCommitIpam.addressesInserted, 0);

  // 26d. Sync from CIS & Switch Management IPs
  const syncCisRes = ipamBox.apiSyncIpamFromCis(ipamTok);
  assert.strictEqual(syncCisRes.success, true);
  assert.strictEqual(syncCisRes.switchMgmtAdded, 1, 'Must import SW-IPAM-CORE-01 management IP 10.99.1.10');
  assert.strictEqual(syncCisRes.customerIpsAdded, 1, 'Must import PT Demo Nusantara Fiber IP 203.0.113.10');

  // 26e. Overview, Audit Zombie IP, Batch Reconciliation & Reverse Lookup with Interconnection context
  let ipamOv = ipamBox.apiGetIpamOverview(ipamTok, {});
  assert.ok(ipamOv.audit.zombies.some(z => z.ipOrCidr === '203.0.113.24/29' && z.customerId === ipCustZombie.customerId), 'Inactive customer block 203.0.113.24/29 must appear in Zombie IP Audit');
  const unmatchedRec = ipamOv.reconciliationQueue.find(r => r.rawClientName === 'CV Pelanggan Baru Misterius');
  assert.ok(unmatchedRec, 'Unmatched client must appear in reconciliationQueue');

  // Link & applyToSameRawName -> links all 3 records of CV Pelanggan Baru Misterius at once!
  const linkBatchRes = ipamBox.apiLinkIpamToCustomer(ipamTok, {
    recordType: unmatchedRec.recordType, recordId: unmatchedRec.recordId,
    customerId: ipCustB.customerId, action: 'link', applyToSameRawName: true, syncToCustomer: true
  });
  assert.strictEqual(linkBatchRes.success, true);
  assert.strictEqual(linkBatchRes.alsoLinked, 2, 'Batch link must also link the other 2 IPs sharing CV Pelanggan Baru Misterius');

  // Reverse lookup for IP inside customer's /29 returns containing subnet + customer + DC/Switch/Port/VLAN!
  const lookupRes = ipamBox.apiLookupIpam(ipamTok, '203.0.113.3');
  assert.ok(lookupRes.containingSubnets.some(s => s.CIDR === '203.0.113.0/29' && s.CUSTOMER_CONTEXT && s.CUSTOMER_CONTEXT.customerId === ipCustA.customerId && s.CUSTOMER_CONTEXT.connections.length === 1 && s.CUSTOMER_CONTEXT.connections[0].switchHostname === 'SW-IPAM-CORE-01'), 'Reverse lookup must resolve IP inside /29 to CIS customer & Switch/Port/VLAN');

  // Customer Detail must expose ipamAllocations
  const custDetWithIpam = ipamBox.apiGetCustomerDetail(ipamTok, ipCustA.customerId);
  assert.ok(custDetWithIpam.ipamAllocations && custDetWithIpam.ipamAllocations.subnets.length >= 1 && custDetWithIpam.ipamAllocations.addresses.length >= 1, 'apiGetCustomerDetail must include ipamAllocations');

  // Live Discovery ingest (updates Online + MAC & flags unrecorded active host)
  const discRes = ipamBox.apiIngestIpamDiscoverySnapshot_({
    subnetId: rootSub.subnetId,
    recordUnregistered: true,
    hosts: [
      { ip: '203.0.113.10', alive: true, mac: 'aa:bb:cc:11:22:33', source: 'SNMP ARP' },
      { ip: '203.0.113.99', alive: true, mac: 'de:ad:be:ef:00:01', source: 'SNMP ARP' }
    ]
  }, '');
  assert.strictEqual(discRes.updatedCount, 1);
  assert.strictEqual(discRes.rogueDetected, 1);
  ipamOv = ipamBox.apiGetIpamOverview(ipamTok, {});
  assert.ok(ipamOv.audit.liveAudit.some(l => l.ipAddress === '203.0.113.99' && l.macAddress === 'DE:AD:BE:EF:00:01'), 'Unrecorded live host 203.0.113.99 must appear in liveAudit');

  // IPAM Excel Template Download (.xlsx) + Round-Trip Multi-Sheet Import + Focused Excel Export (.xlsx)
  const ipamTpl = ipamBox.apiDownloadImportTemplate(ipamTok, 'ipam');
  assert.strictEqual(ipamTpl.success, true);
  assert.strictEqual(ipamTpl.sheetCount, 3);
  const ipamExp = ipamBox.apiExportFocusedExcel(ipamTok, 'ipam');
  assert.strictEqual(ipamExp.success, true);
  assert.strictEqual(ipamExp.sheetCount, 3);
  const ipamZipFiles = unzipAndVerifyXlsx(ipamExp.base64Content);
  assert.ok(ipamZipFiles['xl/workbook.xml'].includes('IPAM Subnets') && ipamZipFiles['xl/workbook.xml'].includes('IPAM Addresses'));

  // 26f. Vertical mergeCells propagation, ISP /24 & compact /24 sheet parsing, credential redaction & zero-emoticon UI
  const mergedXml = '<?xml version="1.0"?><worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Alokasi</t></is></c><c r="B1" t="inlineStr"><is><t>IP Address</t></is></c><c r="C1" t="inlineStr"><is><t>Netmask</t></is></c><c r="D1" t="inlineStr"><is><t>Keterangan</t></is></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>PT Dummy Merged</t></is></c><c r="B2" t="inlineStr"><is><t>198.51.100.1</t></is></c><c r="C2" t="inlineStr"><is><t>255.255.255.249</t></is></c><c r="D2" t="inlineStr"><is><t>Gateway</t></is></c></row>' +
    '<row r="3"><c r="B3" t="inlineStr"><is><t>198.51.100.2</t></is></c><c r="C3" t="inlineStr"><is><t>Available</t></is></c><c r="D3" t="inlineStr"><is><t>user : root pass DummySecret123</t></is></c></row>' +
    '</sheetData><mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells></worksheet>';
  const mergedGrid = ipamBox.parseXlsxSheetXmlToGrid_(mergedXml, []);
  assert.strictEqual(mergedGrid[2][0], 'PT Dummy Merged', 'Vertically merged cell A2:A3 must propagate down to row 3');

  const red1 = ipamBox.sanitizeIpamCredentialText_('user : root pass DummyPass99 / admin / TopSecret1');
  assert.strictEqual(red1.redacted, true);
  assert.ok(!red1.text.includes('DummyPass99') && !red1.text.includes('TopSecret1'), 'Plaintext passwords must be redacted');

  // Host IP with informational netmask in CSV must remain host IP (not collapse into subnet) + credential redaction
  const ispMaskCsv = [
    'Alokasi,IP Address,Netmask,Keterangan,Noted',
    'PT Demo Nusantara Fiber,198.51.100.10,255.255.255.240,Router CPE,admin / FakePass2026',
    'Pool Infra Dummy,198.51.100.16,255.255.255.240,Subnet Boundary,VLAN 310'
  ].join('\n');
  const ispMaskPrev = ipamBox.apiPreviewIpamImport(ipamTok, { csvText: ispMaskCsv });
  assert.strictEqual(ispMaskPrev.addressRows, 1, 'Host 198.51.100.10 with informational netmask must stay ADDRESS');
  assert.strictEqual(ispMaskPrev.subnetRows, 1, 'Aligned network boundary 198.51.100.16/28 must parse as SUBNET');
  assert.strictEqual(ispMaskPrev.redactedCredentials, 1, 'Plaintext password in CSV notes must be redacted');

  // Verify zero emoticon/emoji icons in Ipam.html and Index.html + minimalist SVG icons present
  const ipamHtmlSrc = fs.readFileSync(path.join(ROOT, 'src/frontend/views/Ipam.html'), 'utf8');
  const indexHtmlSrc = fs.readFileSync(path.join(ROOT, 'src/frontend/Index.html'), 'utf8');
  const emojiCheckRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u26A0\u26A1]/u;
  const componentsHtmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'partials', 'Components.html'), 'utf8');
  assert.strictEqual(emojiCheckRe.test(ipamHtmlSrc), false, 'Ipam.html must not contain emoticon/emoji icons');
  assert.strictEqual(emojiCheckRe.test(indexHtmlSrc), false, 'Index.html must not contain emoticon/emoji icons');
  assert.strictEqual(emojiCheckRe.test(componentsHtmlSrc.slice(componentsHtmlSrc.indexOf('<!-- IPAM SUBNET MODAL -->'))), false, 'IPAM modals in Components.html must not contain emoji icons');
  assert.ok(ipamHtmlSrc.includes('data-ui-icon="grid"') && ipamHtmlSrc.includes('data-ui-icon="radar"') && ipamHtmlSrc.includes('data-ui-icon="compass"'), 'Ipam.html must use minimalist vector SVG icons');

  // 26g. PRD-CIS-IPAM-001 Automated Acceptance Suite (UAT-01 through UAT-08 — strictly dummy RFC 2544/5737 IPs)
  console.log('   26g. Verifying PRD-CIS-IPAM-001 UAT-01..UAT-08 (Multi-Entity, Split/Merge 409, Auto-Quarantine, Reclaim, RBAC, Smart Find, CLI Snippets & Audit)...');
  const prdBox = createGasSandbox();
  const prdTok = bootstrapSuperAdminForTest(prdBox).sessionToken;
  const uatCust = prdBox.apiAddCustomer(prdTok, {
    customerName: 'PT Demo UAT Fiber',
    companyName: 'PT Demo UAT Fiber',
    customerType: 'Dedicated',
    customerStatus: 'Active',
    phone: '081200090001',
    city: 'Bandung'
  });

  // UAT-01: Multi-Entity Dual-Ownership + Cross-Entity Toggle + Legacy JCM Tag
  const cifo24a = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '198.18.0.0/24', subnetName: 'Pool BDG Alpha', ownerEntity: 'CIFO', regionCode: 'BDG',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-CORE-BDG-01', vlanId: '210'
  });
  const cifo24b = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '198.18.1.0/24', subnetName: 'Pool BDG Beta', ownerEntity: 'CIFO', regionCode: 'BDG',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-CORE-BDG-01'
  });
  const simaya24 = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '198.18.2.0/24', subnetName: 'Pool JKT Simaya', ownerEntity: 'SIMAYA', regionCode: 'JKT',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-CORE-JKT-01', vlanId: '320'
  });
  const fortiva24 = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '198.18.3.0/24', subnetName: 'Pool Legacy JCM', ownerEntity: 'FORTIVA', regionCode: 'SBY',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', notes: 'Migrasi JCM'
  });
  const infra24 = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '10.99.0.0/24', subnetName: 'OOB MGMT Internal', ownerEntity: 'INFRA', regionCode: 'BDG',
    vrf: 'Management / OOB', role: 'Management (MGMT)', status: 'Infrastructure'
  });
  // Cross-entity PTP: owned by CIFO, used by SIMAYA
  const crossPtp = prdBox.apiSaveIpamSubnet(prdTok, {
    cidr: '198.18.0.0/30', subnetName: 'PTP Cross-Entity Simaya', ownerEntity: 'CIFO', tenantEntity: 'SIMAYA',
    regionCode: 'BDG', vrf: 'Global Public', role: 'PTP Customer', status: 'Active', ticketNo: 'WO-CROSS-01'
  });
  assert.strictEqual(crossPtp.ownerEntity, 'CIFO');
  assert.strictEqual(crossPtp.tenantEntity, 'SIMAYA');

  const simayaStrict = prdBox.apiGetIpamOverview(prdTok, { ownerEntity: 'SIMAYA', includeCrossEntity: false });
  assert.strictEqual(simayaStrict.subnets.some(s => s.CIDR === '198.18.2.0/24'), true, 'UAT-01: SIMAYA view must show SIMAYA pool');
  assert.strictEqual(simayaStrict.subnets.some(s => s.CIDR === '198.18.0.0/30'), false, 'UAT-01: Cross-entity PTP hidden when toggle is OFF');
  const simayaCross = prdBox.apiGetIpamOverview(prdTok, { ownerEntity: 'SIMAYA', includeCrossEntity: true });
  const crossFound = simayaCross.subnets.find(s => s.CIDR === '198.18.0.0/30');
  assert.ok(crossFound && crossFound.IS_CROSS_ENTITY === true, 'UAT-01: Cross-entity PTP must appear when includeCrossEntity=true');
  const fortivaOv = prdBox.apiGetIpamOverview(prdTok, { ownerEntity: 'FORTIVA' });
  const fortivaFound = fortivaOv.subnets.find(s => s.SUBNET_ID === fortiva24.subnetId);
  assert.ok(fortivaFound && String(fortivaFound.TAGS).includes('Legacy: JCM'), 'UAT-01: FORTIVA JCM block must carry Legacy: JCM tag');

  // UAT-02: Split (/29 & RFC 3021 /31), Anti-Overlap HTTP 409, ON DELETE RESTRICT & Merge Siblings
  const split29 = prdBox.apiSplitIpamSubnet(prdTok, simaya24.subnetId, 29, { count: 2, autoGateway: true, ticketNo: 'WO-UAT-02' });
  assert.strictEqual(split29.createdCount, 2);
  assert.strictEqual(split29.subnets[0].cidr, '198.18.2.0/29');
  assert.strictEqual(split29.subnets[0].gateway, '198.18.2.1');
  assert.strictEqual(split29.subnets[1].cidr, '198.18.2.8/29');

  const split31 = prdBox.apiSplitIpamSubnet(prdTok, simaya24.subnetId, 31, { count: 1, ticketNo: 'WO-UAT-31' });
  assert.strictEqual(split31.subnets[0].usableHosts, 2, 'UAT-02: RFC 3021 /31 must report 2 usable hosts');

  // Bind first /29 to customer -> Active
  prdBox.apiSaveIpamSubnet(prdTok, {
    subnetId: split29.subnets[0].subnetId, cidr: '198.18.2.0/29', vrf: 'Global Public',
    role: 'Dedicated Client', status: 'Active', customerId: uatCust.customerId,
    gateway: '198.18.2.1', gatewayRouter: 'RT-CORE-JKT-01', gatewayInterface: 'ae0', vlanId: '320', ticketNo: 'WO-UAT-03'
  });
  // Strict Anti-Overlap HTTP 409 when trying to carve inside an allocated Dedicated Client /29
  let overlapErr = null;
  try {
    prdBox.apiSaveIpamSubnet(prdTok, { cidr: '198.18.2.0/30', vrf: 'Global Public', role: 'PTP Customer', status: 'Active' });
  } catch (e) { overlapErr = e; }
  assert.ok(overlapErr && overlapErr.statusCode === 409, 'UAT-02: Overlapping carve inside allocated /29 must throw HTTP 409 Conflict');

  // Merge blocked while sibling is Active
  let mergeBusyErr = null;
  try {
    prdBox.apiMergeIpamSubnets(prdTok, split29.subnets[0].subnetId, split29.subnets[1].subnetId, 'WO-MERGE-FAIL');
  } catch (e) { mergeBusyErr = e; }
  assert.ok(mergeBusyErr && mergeBusyErr.statusCode === 409, 'UAT-02: Merging active sibling must throw HTTP 409 Conflict');

  // ON DELETE RESTRICT blocks deleting parent with active child
  let delRestrictErr = null;
  try {
    prdBox.apiDeleteIpamSubnet(prdTok, simaya24.subnetId);
  } catch (e) { delRestrictErr = e; }
  assert.ok(delRestrictErr && delRestrictErr.statusCode === 409, 'UAT-02: ON DELETE RESTRICT must throw HTTP 409 when active child exists');

  // Merge succeeds on two empty adjacent aligned /30 siblings
  const emptySibA = prdBox.apiSaveIpamSubnet(prdTok, { cidr: '198.18.2.32/30', vrf: 'Global Public', role: 'POP Pool', status: 'Available' });
  const emptySibB = prdBox.apiSaveIpamSubnet(prdTok, { cidr: '198.18.2.36/30', vrf: 'Global Public', role: 'POP Pool', status: 'Available' });
  const sibDetail = prdBox.apiGetIpamSubnetDetail(prdTok, emptySibA.subnetId);
  assert.ok(sibDetail.mergeableSibling && sibDetail.mergeableSibling.mergedCidr === '198.18.2.32/29', 'UAT-02: Detail API must detect mergeable aligned sibling');
  const mergedRes = prdBox.apiMergeIpamSubnets(prdTok, emptySibA.subnetId, emptySibB.subnetId, 'WO-MERGE-OK');
  assert.strictEqual(mergedRes.mergedCidr, '198.18.2.32/29', 'UAT-02: Empty siblings must merge into 198.18.2.32/29');

  // UAT-03: Integrated CIS Provisioning & UAT-05 Duplicate IP Guard (HTTP 409)
  const uatAddr = prdBox.apiSaveIpamAddress(prdTok, {
    ipAddress: '198.18.2.2', subnetId: split29.subnets[0].subnetId, vrf: 'Global Public',
    assignmentType: 'Customer', status: 'Active', customerId: uatCust.customerId,
    gatewayRouter: 'RT-CORE-JKT-01', gatewayInterface: 'ae0', vlanId: '320', ticketNo: 'WO-UAT-03'
  });
  let dupAddrErr = null;
  try {
    prdBox.apiSaveIpamAddress(prdTok, { ipAddress: '198.18.2.2', vrf: 'Global Public', status: 'Active' });
  } catch (e) { dupAddrErr = e; }
  assert.ok(dupAddrErr && dupAddrErr.statusCode === 409, 'UAT-05: Duplicate IP allocation must throw HTTP 409 Conflict');

  const uatCustDetail = prdBox.apiGetCustomerDetail(prdTok, uatCust.customerId);
  assert.ok(uatCustDetail.ipamAllocations.subnets.some(s => s.CIDR === '198.18.2.0/29' && s.GATEWAY_ROUTER === 'RT-CORE-JKT-01'), 'UAT-03: Customer detail must display linked /29 and Gateway Router');
  assert.ok(uatCustDetail.ipamAllocations.addresses.some(a => a.IP_ADDRESS === '198.18.2.2'), 'UAT-03: Customer detail must display linked host IP');

  // UAT-07: Smart Find Best-Fit & Multi-Vendor Config Snippet Generator
  const smartRes = prdBox.apiSmartFindFreeBlocks(prdTok, { ownerEntity: 'CIFO', regionCode: 'BDG', prefixLen: 29, limit: 3 });
  assert.ok(smartRes.recommendations.length >= 1, 'UAT-07: Smart Find must return free /29 candidates');
  assert.strictEqual(smartRes.recommendations[0].parentCidr, '198.18.0.0/24', 'UAT-07: Best-Fit must prefer partially utilized 198.18.0.0/24 over untouched 198.18.1.0/24');

  ['mikrotik', 'juniper', 'huawei', 'cisco'].forEach(vendor => {
    const snip = prdBox.apiGenerateIpamConfigSnippet(prdTok, { recordType: 'SUBNET', recordId: split29.subnets[0].subnetId, vendor });
    assert.strictEqual(snip.success, true);
    assert.ok(snip.snippet.includes('PT Demo UAT Fiber') && snip.snippet.includes('198.18.2.1'), `UAT-07: ${vendor} snippet must include customer name & gateway IP`);
  });

  // UAT-04: Auto-Quarantine +14 Days on Customer Termination & Verified Reclaim
  const uatTermRes = prdBox.apiUpdateCustomer(prdTok, uatCust.customerId, { status: 'Terminate', ticketNo: 'TT-TERM-01' });
  assert.strictEqual(uatTermRes.success, true, 'UAT-04: apiUpdateCustomer to Terminate must succeed');
  assert.strictEqual(uatTermRes.ipamQuarantined, 2, 'UAT-04: Terminating customer must report 2 quarantined IPAM records (1 subnet + 1 host)');
  const afterTermOv = prdBox.apiGetIpamOverview(prdTok, {});
  assert.ok(afterTermOv.audit.quarantine.some(q => q.ipOrCidr === '198.18.2.0/29' && q.quarantineUntil), 'UAT-04: Terminating customer must auto-quarantine linked /29 with +14d date');
  assert.ok(afterTermOv.audit.quarantine.some(q => q.ipOrCidr === '198.18.2.2' && q.quarantineUntil), 'UAT-04: Terminating customer must auto-quarantine linked host IP');

  // Reclaim blocked without router verification
  assert.throws(() => prdBox.apiReclaimIpamRecord(prdTok, {
    recordType: 'ADDRESS', recordId: uatAddr.ipRecordId, routerVerified: false, ticketNo: 'TT-RECLAIM-01'
  }), /router sudah dihapus/i, 'UAT-04: Reclaim must require routerVerified=true');

  const reclaimAddrRes = prdBox.apiReclaimIpamRecord(prdTok, {
    recordType: 'ADDRESS', recordId: uatAddr.ipRecordId, routerVerified: true, ticketNo: 'TT-RECLAIM-01'
  });
  assert.strictEqual(reclaimAddrRes.status, 'Available');
  const reclaimSubRes = prdBox.apiReclaimIpamRecord(prdTok, {
    recordType: 'SUBNET', recordId: split29.subnets[0].subnetId, routerVerified: true, ticketNo: 'TT-RECLAIM-01'
  });
  assert.strictEqual(reclaimSubRes.status, 'Available');
  const afterReclaimOv = prdBox.apiGetIpamOverview(prdTok, {});
  assert.strictEqual(afterReclaimOv.audit.quarantine.length, 0, 'UAT-04: Quarantined items must clear after verified Reclaim');

  // UAT-06: RBAC Core/MGMT Isolation for Non-Technical Viewer Role
  prdBox.apiSaveUser(prdTok, { name: 'Sales Viewer Demo', email: 'viewer.uat@demo.local', role: 'Viewer', status: 'Active', password: 'ViewerPassword123!' });
  const viewerLogin = prdBox.apiLogin('viewer.uat@demo.local', 'ViewerPassword123!');
  const viewerTok = viewerLogin.sessionToken;
  const viewerOv = prdBox.apiGetIpamOverview(viewerTok, {});
  assert.strictEqual(viewerOv.hideCoreSegments, true, 'UAT-06: Viewer must have hideCoreSegments=true');
  assert.strictEqual(viewerOv.subnets.some(s => s.CIDR === '10.99.0.0/24'), false, 'UAT-06: Viewer must not see INFRA/MGMT segment');
  const viewerLookup = prdBox.apiLookupIpam(viewerTok, '10.99.0.0');
  assert.strictEqual((viewerLookup.containingSubnets || []).length + (viewerLookup.matchedSubnets || []).length, 0, 'UAT-06: Viewer lookup must hide MGMT/Core segments');
  assert.throws(() => prdBox.apiGetIpamSubnetDetail(viewerTok, infra24.subnetId), /Akses ditolak/i, 'UAT-06: Direct detail call on Core/MGMT subnet must reject Viewer');
  assert.throws(() => prdBox.apiSaveIpamSubnet(viewerTok, { cidr: '198.18.9.0/24' }), /akses|izin|permission/i, 'UAT-06: Viewer must not mutate IPAM');

  // UAT-08: Entity Normalizer Auto-Aggregate (/23) & Immutable Audit Trail
  const normRes = prdBox.apiNormalizeIpamEntities(prdTok, { createAggregates: true });
  assert.strictEqual(normRes.success, true);
  assert.ok(normRes.aggregatesCreated >= 1 && normRes.createdAggregateCidrs.includes('198.18.0.0/23'), 'UAT-08: Contiguous CIFO 198.18.0.0/24 + 198.18.1.0/24 must auto-group into 198.18.0.0/23 Aggregate');
  const auditLogsRes = prdBox.apiGetIpamAuditLogs(prdTok, { limit: 100 });
  const auditActions = new Set((auditLogsRes.logs || []).map(l => l.ACTION));
  ['CREATE', 'SPLIT', 'MERGE', 'QUARANTINE', 'RELEASE', 'NORMALIZE'].forEach(act => {
    assert.ok(auditActions.has(act), `UAT-08: Audit trail must contain immutable ${act} entry`);
  });
  assert.ok(auditLogsRes.logs.some(l => String(l.DESCRIPTION).includes('TT-RECLAIM-01') && String(l.DESCRIPTION).includes('diff=')), 'UAT-08: Reclaim log must record Ticket No and structured before/after diff');

  // 26h. Automatic Slash Classification (/24../32), Host-Cluster Consolidation & Multi-Slash Free IP Provisioner
  console.log('   26h. Verifying Slash Usage Classifier, Host-Cluster Consolidation & Multi-Slash Free IP Provisioner (/24../32)...');
  const clsBox = createGasSandbox();
  const clsTok = bootstrapSuperAdminForTest(clsBox).sessionToken;
  const clsCust29 = clsBox.apiAddCustomer(clsTok, { customerName: 'PT Demo Cluster Slash29', customerType: 'Dedicated', customerStatus: 'Active', phone: '081200080001' });
  const clsCust30 = clsBox.apiAddCustomer(clsTok, { customerName: 'PT Demo Cluster Slash30', customerType: 'Dedicated', customerStatus: 'Active', phone: '081200080002' });
  const clsCustNew = clsBox.apiAddCustomer(clsTok, { customerName: 'PT Demo Provisioned User', customerType: 'Dedicated', customerStatus: 'Active', phone: '081200080003' });

  const poolA = clsBox.apiSaveIpamSubnet(clsTok, {
    cidr: '198.18.20.0/24', subnetName: 'Pool Classify A', ownerEntity: 'CIFO', regionCode: 'BDG',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-PROV-01', vlanId: '501'
  });
  const poolEmpty24 = clsBox.apiSaveIpamSubnet(clsTok, {
    cidr: '198.18.21.0/24', subnetName: 'Pool Clean B', ownerEntity: 'CIFO', regionCode: 'BDG',
    vrf: 'Global Public', role: 'POP Pool', status: 'Active', gatewayRouter: 'RT-PROV-01', vlanId: '502'
  });
  // Explicit /28 subnet
  clsBox.apiSaveIpamSubnet(clsTok, {
    cidr: '198.18.20.128/28', subnetName: 'Explicit Block /28', ownerEntity: 'CIFO', regionCode: 'BDG',
    vrf: 'Global Public', role: 'Dedicated Client', status: 'Active', customerId: clsCust29.customerId
  });
  // Unwrapped contiguous host cluster -> 6 usable IPs (.9..14) inside 198.18.20.8/29!
  for (let oct = 9; oct <= 14; oct++) {
    clsBox.apiSaveIpamAddress(clsTok, {
      ipAddress: '198.18.20.' + oct, subnetId: poolA.subnetId, vrf: 'Global Public',
      assignmentType: 'Customer', status: 'Active', customerId: clsCust29.customerId
    });
  }
  // Unwrapped contiguous host cluster -> 2 usable IPs (.17..18) inside 198.18.20.16/30!
  clsBox.apiSaveIpamAddress(clsTok, {
    ipAddress: '198.18.20.17', subnetId: poolA.subnetId, vrf: 'Global Public',
    assignmentType: 'Customer', status: 'Active', customerId: clsCust30.customerId
  });
  clsBox.apiSaveIpamAddress(clsTok, {
    ipAddress: '198.18.20.18', subnetId: poolA.subnetId, vrf: 'Global Public',
    assignmentType: 'Customer', status: 'Active', customerId: clsCust30.customerId
  });
  // Standalone /32 single host IP (.50)
  clsBox.apiSaveIpamAddress(clsTok, {
    ipAddress: '198.18.20.50', subnetId: poolA.subnetId, vrf: 'Global Public',
    assignmentType: 'Customer', status: 'Active', rawClientName: 'Single Host Demo'
  });

  const slashRes = clsBox.apiGetIpamSlashAnalytics(clsTok, { ownerEntity: 'CIFO' });
  assert.strictEqual(slashRes.success, true);
  assert.ok(slashRes.items.some(i => i.cidr === '198.18.20.128/28' && i.prefixLen === 28 && i.itemType === 'SUBNET'), 'Must classify explicit /28 subnet');
  assert.ok(slashRes.items.some(i => i.cidr === '198.18.20.8/29' && i.prefixLen === 29 && i.itemType === 'CLUSTER'), 'Must auto-classify 6 contiguous hosts (.9-.14) as /29');
  assert.ok(slashRes.items.some(i => i.cidr === '198.18.20.16/30' && i.prefixLen === 30 && i.itemType === 'CLUSTER'), 'Must auto-classify 2 usable hosts (.17-.18) as /30');
  assert.ok(slashRes.items.some(i => i.cidr === '198.18.20.50/32' && i.prefixLen === 32 && i.itemType === 'HOST'), 'Must classify standalone host (.50) as /32');
  assert.strictEqual(slashRes.consolidatableCount, 2, 'Exactly 2 auto-detected host clusters (/29 and /30) must be consolidatable');

  // Verify EFFECTIVE_SLASH stamped on addresses in overview
  const clsOvBefore = clsBox.apiGetIpamOverview(clsTok, {});
  const host10 = clsOvBefore.addresses.find(a => a.IP_ADDRESS === '198.18.20.10');
  assert.strictEqual(host10.EFFECTIVE_SLASH, '/29', 'Host 198.18.20.10 must carry EFFECTIVE_SLASH=/29');

  // Promote detected host clusters into formal child subnets
  const consRes = clsBox.apiConsolidateIpamHostClusters(clsTok, { ownerEntity: 'CIFO', ticketNo: 'WO-CLASSIFY-01' });
  assert.strictEqual(consRes.createdCount, 2);
  assert.ok(consRes.cidrs.includes('198.18.20.8/29') && consRes.cidrs.includes('198.18.20.16/30'));
  const slashAfterCons = clsBox.apiGetIpamSlashAnalytics(clsTok, { ownerEntity: 'CIFO' });
  assert.strictEqual(slashAfterCons.consolidatableCount, 0, 'After consolidation, consolidatableCount must drop to 0');

  // Multi-Slash Free IP Availability Matrix (/24../32)
  const availRes = clsBox.apiGetIpamFreeAvailability(clsTok, { ownerEntity: 'CIFO', regionCode: 'BDG', prefixLen: 29, quantity: 2, strategy: 'best-fit' });
  assert.strictEqual(availRes.success, true);
  assert.strictEqual(availRes.scannedSlash24Pools, 2);
  const m24 = availRes.matrix.find(m => m.prefixLen === 24);
  const m29 = availRes.matrix.find(m => m.prefixLen === 29);
  const m30 = availRes.matrix.find(m => m.prefixLen === 30);
  const m32 = availRes.matrix.find(m => m.prefixLen === 32);
  assert.strictEqual(m24.availableBlocks, 1, 'Exactly 1 completely empty /24 pool (198.18.21.0/24) must be available');
  assert.ok(m29.availableBlocks >= 50 && m30.availableBlocks >= 100 && m32.availableBlocks >= 400, 'Matrix must report available counts across /29, /30 and /32');
  assert.strictEqual(availRes.candidates[0].parentCidr, '198.18.20.0/24', 'Best-Fit must pick partially used pool 198.18.20.0/24 first');

  // 1-Click Provision 1x /29 Active with auto-gateway + gateway host + Huawei CLI snippet
  const prov29 = clsBox.apiProvisionFreeIpBlocks(clsTok, {
    prefixLen: 29, quantity: 1, ownerEntity: 'CIFO', regionCode: 'BDG',
    customerId: clsCustNew.customerId, status: 'Active', autoGateway: true, createGatewayHost: true,
    ticketNo: 'WO-PROV-29', snippetVendor: 'huawei'
  });
  assert.strictEqual(prov29.success, true);
  assert.strictEqual(prov29.count, 1);
  assert.strictEqual(prov29.provisioned[0].recordType, 'SUBNET');
  assert.ok(prov29.provisioned[0].cidr.endsWith('/29') && prov29.provisioned[0].gateway);
  assert.ok(prov29.cliSnippet.includes('dot1q termination vid') && prov29.cliSnippet.includes('PT Demo Provisioned User'), 'Provision must return ready Huawei VRP CLI snippet');

  // Re-provisioning exact same CIDR must throw HTTP 409 Conflict
  let provDupErr = null;
  try {
    clsBox.apiProvisionFreeIpBlocks(clsTok, { prefixLen: 29, cidrs: [prov29.provisioned[0].cidr], ownerEntity: 'CIFO' });
  } catch (e) { provDupErr = e; }
  assert.ok(provDupErr && provDupErr.statusCode === 409, 'Re-provisioning occupied CIDR must throw HTTP 409 Conflict');

  // Batch Provision 2x /30 Reserved
  const prov30Batch = clsBox.apiProvisionFreeIpBlocks(clsTok, {
    prefixLen: 30, quantity: 2, ownerEntity: 'CIFO', regionCode: 'BDG',
    rawClientName: 'PT Batch Booking', status: 'Reserved', ticketNo: 'WO-PROV-30'
  });
  assert.strictEqual(prov30Batch.count, 2);
  assert.strictEqual(prov30Batch.provisioned[0].status, 'Reserved');
  assert.notStrictEqual(prov30Batch.provisioned[0].cidr, prov30Batch.provisioned[1].cidr);

  // Provision 2x /32 Single Free Host IPs (must skip .0, .255 and occupied ranges!)
  const prov32 = clsBox.apiProvisionFreeIpBlocks(clsTok, {
    prefixLen: 32, quantity: 2, ownerEntity: 'CIFO', regionCode: 'BDG',
    customerId: clsCustNew.customerId, status: 'Active', ticketNo: 'WO-PROV-32'
  });
  assert.strictEqual(prov32.count, 2);
  assert.strictEqual(prov32.provisioned[0].recordType, 'ADDRESS');
  prov32.provisioned.forEach(p => {
    assert.ok(!p.ipAddress.endsWith('.0') && !p.ipAddress.endsWith('.255'), '/32 provision must never pick network .0 or broadcast .255');
  });

  // Provision full empty /24 pool (198.18.21.0/24)
  const prov24 = clsBox.apiProvisionFreeIpBlocks(clsTok, {
    prefixLen: 24, quantity: 1, ownerEntity: 'CIFO', regionCode: 'BDG',
    customerId: clsCustNew.customerId, role: 'Broadband/PPPoE Pool', status: 'Active', ticketNo: 'WO-PROV-24'
  });
  assert.strictEqual(prov24.count, 1);
  assert.strictEqual(prov24.provisioned[0].cidr, '198.18.21.0/24');
  assert.strictEqual(prov24.provisioned[0].recordId, poolEmpty24.subnetId, 'Provisioning existing empty /24 must update that /24 pool cleanly');

  // 27. Testing External REST API Key Management, Hash-Only Storage, Scope/CIDR Guard & Inventory Sanitization
  console.log('27. Testing External Integration API Keys (Hash-Only, Scopes, CIDR Allowlist, Expiry, Revoke & Switch Sanitization)...');
  const apiBox = createGasSandbox();
  const apiTok = bootstrapSuperAdminForTest(apiBox).sessionToken;
  apiBox.apiSaveUser(apiTok, { name: 'ReadOnly Demo', email: 'ro.apikey@demo.local', role: 'Viewer', status: 'Active', password: 'ViewerPassword123!' });
  const roTok = apiBox.apiLogin('ro.apikey@demo.local', 'ViewerPassword123!').sessionToken;
  assert.throws(() => apiBox.apiGetApiKeys(roTok), /akses|izin|permission/i, 'Viewer must not list API Keys');
  assert.throws(() => apiBox.apiCreateApiKey(roTok, { name: 'Forbidden Key' }), /akses|izin|permission/i, 'Viewer must not create API Keys');

  const keyRes = apiBox.apiCreateApiKey(apiTok, {
    name: 'NMS Monitoring Pull',
    scopes: ['customers:read', 'inventory:read', 'ipam:read', 'reports:read'],
    allowedIps: '127.0.0.1, 10.99.0.0/24',
    rateLimitPerMin: 60,
    notes: 'Dummy test integration'
  });
  assert.strictEqual(keyRes.success, true);
  assert.ok(keyRes.plainKey && keyRes.plainKey.startsWith('whk_live_'), 'Plain key must use whk_live_ prefix');

  // List keys must NEVER expose hash, salt, or plaintext
  const keyList = apiBox.apiGetApiKeys(apiTok);
  const listedKey = keyList.keys.find(k => k.API_KEY_ID === keyRes.apiKeyId);
  assert.ok(listedKey && listedKey.KEY_PREFIX === keyRes.keyPrefix);
  assert.strictEqual(listedKey.KEY_HASH, undefined, 'KEY_HASH must never be returned to UI');
  assert.strictEqual(listedKey.KEY_SALT, undefined, 'KEY_SALT must never be returned to UI');

  // Verify valid key + scope + CIDR allowlist
  const authOk = apiBox.apiAuthenticateApiKey_(keyRes.plainKey, 'inventory:read', '10.99.0.42');
  assert.strictEqual(authOk.valid, true);
  assert.strictEqual(authOk.allowMgmtIp, false);
  apiBox.apiTouchApiKeyUsage_(authOk.apiKeyId, '10.99.0.42', 1);
  assert.strictEqual(apiBox.apiGetApiKeys(apiTok).keys.find(k => k.API_KEY_ID === keyRes.apiKeyId).REQUEST_COUNT, 1);

  // Verify wrong key (401), missing scope (403), disallowed IP (403)
  let errWrong = null;
  try { apiBox.apiAuthenticateApiKey_('whk_live_invalid_00000000000', 'customers:read', '127.0.0.1'); } catch (e) { errWrong = e; }
  assert.ok(errWrong && errWrong.statusCode === 401, 'Invalid API key must reject with 401');

  let errScope = null;
  try { apiBox.apiAuthenticateApiKey_(keyRes.plainKey, 'ipam:write', '127.0.0.1'); } catch (e) { errScope = e; }
  assert.ok(errScope && errScope.statusCode === 403, 'Missing scope must reject with 403');

  let errIp = null;
  try { apiBox.apiAuthenticateApiKey_(keyRes.plainKey, 'customers:read', '198.51.100.99'); } catch (e) { errIp = e; }
  assert.ok(errIp && errIp.statusCode === 403, 'IP outside CIDR allowlist must reject with 403');

  // Verify expiry (401) & revoke (401)
  const expKey = apiBox.apiCreateApiKey(apiTok, { name: 'Expired Key', expiresAt: '2020-01-01' });
  let errExp = null;
  try { apiBox.apiAuthenticateApiKey_(expKey.plainKey, 'customers:read', '127.0.0.1'); } catch (e) { errExp = e; }
  assert.ok(errExp && errExp.statusCode === 401, 'Expired API key must reject with 401');

  apiBox.apiUpdateApiKey(apiTok, keyRes.apiKeyId, { status: 'Revoked' });
  let errRev = null;
  try { apiBox.apiAuthenticateApiKey_(keyRes.plainKey, 'customers:read', '127.0.0.1'); } catch (e) { errRev = e; }
  assert.ok(errRev && errRev.statusCode === 401, 'Revoked API key must reject with 401');

  // Verify External Inventory Sanitization (NEVER leaks SNMP_COMMUNITY, masks MANAGEMENT_IP unless allowMgmtIp=true)
  const extRack = apiBox.apiSaveRack(apiTok, { dcId: 'DC-ALPHA', rackName: 'RACK-API-01', status: 'Active' });
  apiBox.apiSaveSwitch(apiTok, {
    dcId: 'DC-ALPHA', rackId: extRack.rackId, hostname: 'SW-API-TEST-01', vendor: 'Arista', model: 'DCS-7050S',
    managementIp: '10.99.9.9', snmpEnabled: true, snmpCommunity: 'DummySecretComm99', status: 'Active'
  });
  const extInvMasked = apiBox.apiGetExternalInventory_(apiTok, false);
  const extSwMasked = extInvMasked.switches.find(s => s.HOSTNAME === 'SW-API-TEST-01');
  assert.strictEqual(extSwMasked.SNMP_COMMUNITY, undefined, 'External API must strip SNMP_COMMUNITY');
  assert.strictEqual(extSwMasked.MANAGEMENT_IP, 'Restricted', 'External API must mask MANAGEMENT_IP without inventory:mgmt_ip scope');
  const extInvFull = apiBox.apiGetExternalInventory_(apiTok, true);
  const extSwFull = extInvFull.switches.find(s => s.HOSTNAME === 'SW-API-TEST-01');
  assert.strictEqual(extSwFull.SNMP_COMMUNITY, undefined, 'SNMP_COMMUNITY must stay stripped even with inventory:mgmt_ip');
  assert.strictEqual(extSwFull.MANAGEMENT_IP, '10.99.9.9', 'MANAGEMENT_IP visible when inventory:mgmt_ip scope granted');

  const extSummary = apiBox.apiGetExternalSummary_(apiTok);
  assert.ok(extSummary.generatedAt && extSummary.customers && extSummary.ipam, 'External summary must return structured KPIs');

  console.log('28. Testing Full-Section Check API (/api/v1/check/all, /check/:section, Scope Filtering & Admin/SNMP/IPAM Sanitization)...');
  assert.throws(() => apiBox.apiRunFullSectionCheck(roTok, { section: 'all' }), /akses|izin|permission/i, 'Viewer must not execute portal full-section check');

  const fullCheck = apiBox.apiRunFullSectionCheck_(apiTok, { includeData: true, allowedScopes: ['*'], allowMgmtIp: false });
  assert.strictEqual(fullCheck.summary.totalSections, 11, 'Full check must cover all 11 CIS sections');
  assert.strictEqual(fullCheck.summary.checked, 11);
  assert.strictEqual(fullCheck.summary.error, 0, 'Zero section check errors expected');
  assert.strictEqual(fullCheck.summary.databaseTablesHealthy, 20);
  assert.strictEqual(fullCheck.summary.databaseTablesExpected, 20);
  ['dashboard', 'customers', 'bundling', 'interconnections', 'inventory', 'snmp', 'ipam', 'quality', 'notifications', 'reports', 'settings'].forEach(sec => {
    assert.ok(fullCheck.sections[sec], 'Missing section in check/all: ' + sec);
    assert.notStrictEqual(fullCheck.sections[sec].status, 'ERROR', 'Section errored: ' + sec);
  });

  // Verify strict sanitization inside check/all includeData
  const invCheckSw = fullCheck.sections.inventory.data.switches.find(s => s.HOSTNAME === 'SW-API-TEST-01');
  assert.ok(invCheckSw && invCheckSw.SNMP_COMMUNITY === undefined && invCheckSw.MANAGEMENT_IP === 'Restricted', 'check/all inventory data must strip SNMP_COMMUNITY and mask MANAGEMENT_IP');
  const setCheckUsers = fullCheck.sections.settings.data.users || [];
  assert.ok(setCheckUsers.length >= 1 && setCheckUsers.every(u => u.PASSWORD_HASH === undefined && u.PASSWORD_SALT === undefined), 'check/all settings users must never expose password hash/salt');

  // Verify partial-scope check skips unauthorized sections gracefully
  const partialCheck = apiBox.apiRunFullSectionCheck_(apiTok, { allowedScopes: ['customers:read', 'ipam:read'] });
  assert.strictEqual(partialCheck.summary.checked, 2);
  assert.strictEqual(partialCheck.summary.skipped, 9);
  assert.strictEqual(partialCheck.sections.settings.status, 'SKIPPED_NO_SCOPE');
  assert.notStrictEqual(partialCheck.sections.customers.status, 'SKIPPED_NO_SCOPE');

  // Verify single-section check: valid, 403 missing scope, 404 unknown section
  const singleSnmp = apiBox.apiCheckSingleSection_(apiTok, 'snmp', { allowedScopes: ['inventory:read'], allowMgmtIp: false });
  assert.strictEqual(singleSnmp.section, 'snmp');
  assert.ok(singleSnmp.metrics && singleSnmp.metrics.switchesTotal >= 1);

  let errSecScope = null;
  try { apiBox.apiCheckSingleSection_(apiTok, 'settings', { allowedScopes: ['customers:read'] }); } catch (e) { errSecScope = e; }
  assert.ok(errSecScope && errSecScope.statusCode === 403, 'Single section check without scope must return 403');

  let errSec404 = null;
  try { apiBox.apiCheckSingleSection_(apiTok, 'nonexistent_module', { allowedScopes: ['*'] }); } catch (e) { errSec404 = e; }
  assert.ok(errSec404 && errSec404.statusCode === 404, 'Unknown section must return 404');

  // Verify dedicated external admin/report/ipam-audit/notif helpers
  const extAdm = apiBox.apiGetExternalAdminOverview_(apiTok);
  assert.strictEqual(extAdm.schema.healthyTables, 20);
  assert.ok(extAdm.users.every(u => u.PASSWORD_HASH === undefined && u.PASSWORD_SALT === undefined));
  const extRepCust = apiBox.apiGetExternalReport_(apiTok, 'customers', {});
  assert.strictEqual(extRepCust.reportType, 'customers');
  const extRepDc = apiBox.apiGetExternalReport_(apiTok, 'datacenter', { allowMgmtIp: false });
  assert.strictEqual(extRepDc.reportType, 'datacenter');
  const extIpamAudit = apiBox.apiGetExternalIpamAudit_(apiTok, {});
  assert.ok(extIpamAudit.summary && typeof extIpamAudit.summary.zombieCount === 'number');
  const extIpamRecon = apiBox.apiGetExternalIpamReconciliation_(apiTok, {});
  assert.ok(extIpamRecon.summary && typeof extIpamRecon.summary.linked === 'number');
  const extNotif = apiBox.apiGetExternalNotifications_(apiTok, {});
  assert.ok(extNotif.unreadSummary && typeof extNotif.unreadSummary.total === 'number');
  const portalCheck = apiBox.apiRunFullSectionCheck(apiTok, { section: 'all', includeData: false });
  assert.strictEqual(portalCheck.summary.totalSections, 11);

  console.log('29. Testing Customer Duplicate Audit, Split Payment Scheme (Fresh Money + Barter/Walanja), Bundling Separation & Prevention Guards...');
  const dedupBox = createGasSandbox();
  const dedupTok = bootstrapSuperAdminForTest(dedupBox).sessionToken;

  // 29a) Multi-row CIFO sheet sync with identical ID_PELANGGAN on SAME physical site (Fresh Money + Semi Barter)
  // MUST create ONLY 1 canonical CUSTOMER_ID, put 0 rows in Multi-Site Bundling, and record structured PAYMENT_SPLITS!
  const csh = dedupBox.getDatabase_().insertSheet('CIFO');
  csh.getRange(1, 1, 1, 11).setValues([[
    'ID PELANGGAN', 'PERUSAHAAN', 'CABANG', 'SEGMEN', 'LAYANAN', 'BANDWIDTH', 'NO HP', 'IP ADDRESS', 'SITE', 'HARGA SETELAH PPN', 'STATUS BERLANGGANAN'
  ]]);
  csh.getRange(2, 1, 3, 11).setValues([
    ['ID-DEMO-9001', 'PT Demo Suites Hotel', 'Bandung', 'Enterprise', 'Enterprise 100 Mbps (Fresh Money)',      '100 Mbps', '081110009001', '198.51.100.19', 'OLT DEMO', 'Rp 3.500.000', 'Active'],
    ['ID-DEMO-9001', 'PT Demo Suites Hotel', 'Bandung', 'Enterprise', 'Enterprise 100 Mbps (Fresh Money)',      '100 Mbps', '081110009001', '198.51.100.19', 'OLT DEMO', 'Rp 3.500.000', 'Active'],
    ['ID-DEMO-9001', 'PT Demo Suites Hotel', 'Bandung', 'Enterprise', 'Enterprise 100 Mbps (Semi Barter 50:50)', '100 Mbps', '081110009001', '198.51.100.19', 'OLT DEMO', 'Rp 1.110.000', 'Active']
  ]);
  const syncDedupRes = dedupBox.apiSyncSourceSheets(dedupTok);
  assert.strictEqual(syncDedupRes.totalInserted, 1, 'Multi-row CIFO sync with identical ID_PELANGGAN must create ONLY 1 CUSTOMER_ID');
  const afterSyncList = dedupBox.apiGetCustomers(dedupTok, { externalId: 'ID-DEMO-9001' });
  assert.strictEqual(afterSyncList.items.length, 1, 'Exact externalId lookup must return 1 canonical customer');
  const syncSites = dedupBox.apiGetCustomerSites(dedupTok, afterSyncList.items[0].CUSTOMER_ID);
  assert.strictEqual(syncSites.sites.length, 0, 'Same-site Split Payment must NOT create fake Multi-Site Bundling rows');
  const syncDet = dedupBox.apiGetCustomerDetail(dedupTok, afterSyncList.items[0].CUSTOMER_ID);
  assert.strictEqual(syncDet.paymentSummary.isSplitPayment, true, 'Same-site Fresh Money + Semi Barter must be classified as Split Payment');
  assert.strictEqual(syncDet.paymentSummary.freshMoneyAmount, 3500000);
  assert.strictEqual(syncDet.paymentSummary.barterAmount, 1110000);
  assert.strictEqual(syncDet.paymentSummary.totalAmount, 4610000);
  assert.ok(syncDet.paymentSummary.partnerProducts.includes('Walanja'), 'Hotel Semi Barter must auto-tag Walanja partner product');

  // 29b) Hard-guard on apiAddCustomer: NEVER allow duplicate ID_PELANGGAN even with ignoreDuplicateWarning=true
  const blockedAdd = dedupBox.apiAddCustomer(dedupTok, {
    customerName: 'PT Demo Suites Hotel Duplicate',
    companyName: 'PT Demo Suites Hotel',
    customerType: 'Enterprise',
    extendedFields: { ID_PELANGGAN: 'ID-DEMO-9001' },
    ignoreDuplicateWarning: true
  });
  assert.strictEqual(blockedAdd.success, false, 'apiAddCustomer must hard-block duplicate ID_PELANGGAN');
  assert.strictEqual(blockedAdd.duplicateExternalId, true);
  assert.strictEqual(blockedAdd.existingCustomerId, afterSyncList.items[0].CUSTOMER_ID);

  // 29c) Intra-batch CSV import duplicate ID_PELANGGAN guard
  const dupCsv = [
    'ID_PELANGGAN,CUSTOMER_NAME,COMPANY_NAME,CUSTOMER_TYPE,PHONE,STATUS',
    'ID-DEMO-7777,PT Demo Batch Unique,PT Demo Batch Unique,Corporate,08120007777,Active',
    'ID-DEMO-7777,PT Demo Batch Unique,PT Demo Batch Unique,Corporate,08120007777,Active'
  ].join('\n');
  const impDedup = dedupBox.apiCommitCustomerImport(dedupTok, { csvText: dupCsv }, false);
  assert.strictEqual(impDedup.importedCount, 1, 'Batch import must never create 2 CUSTOMER_IDs for identical ID_PELANGGAN');
  assert.strictEqual(impDedup.skippedCount, 1);

  // 29d) Historical 4-way duplicate hotel cluster + misclassified Split Payment rows inside PELANGGAN_SITES (same site/FB/ONU/IP)
  // PLUS a separate genuine 2-site Multi-Site Bundling client that MUST stay in PELANGGAN_SITES!
  const nowLegacy = new Date();
  dedupBox.appendObjectsBatch_(dedupBox.DB.CUSTOMERS, [
    { CUSTOMER_ID: 'CUS-0021', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Legacy Suites Hotel', COMPANY_NAME: 'PT Legacy Suites Hotel', CUSTOMER_STATUS: 'Active', PHONE: '08119990001', CITY: 'Bandung', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-LEG-8888', BANDWIDTH: '100 Mbps', IP_ADDRESS: '198.51.100.88', MRR_AFTER_TAX: 'Rp 3.500.000', COMPLETENESS_STATUS: 'Complete', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-LEG-8888' }) },
    { CUSTOMER_ID: 'CUS-0028', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Legacy Suites Hotel', COMPANY_NAME: 'PT Legacy Suites Hotel', CUSTOMER_STATUS: 'Active', PHONE: '08119990001', CITY: 'Bandung', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-LEG-8888', BANDWIDTH: '100 Mbps', IP_ADDRESS: '198.51.100.88', MRR_AFTER_TAX: 'Rp 3.500.000', COMPLETENESS_STATUS: 'Complete', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-LEG-8888' }) },
    { CUSTOMER_ID: 'CUS-2987', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Legacy Suites Hotel', COMPANY_NAME: 'PT Legacy Suites Hotel', CUSTOMER_STATUS: 'Active', PHONE: '08119990001', CITY: 'Bandung', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-LEG-8888', BANDWIDTH: '100 Mbps', IP_ADDRESS: '198.51.100.88', MRR_AFTER_TAX: 'Rp 3.500.000', COMPLETENESS_STATUS: 'Complete', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-LEG-8888' }) },
    { CUSTOMER_ID: 'CUS-3206', CUSTOMER_TYPE: 'Enterprise', CUSTOMER_NAME: 'PT Legacy Suites Hotel', COMPANY_NAME: 'PT Legacy Suites Hotel', CUSTOMER_STATUS: 'Active', PHONE: '08119990001', CITY: 'Bandung', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-LEG-8888', BANDWIDTH: '100 Mbps', IP_ADDRESS: '198.51.100.88', MRR_AFTER_TAX: 'Rp 1.110.000', COMPLETENESS_STATUS: 'Complete', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-LEG-8888' }) },
    // Genuine Multi-Site Bundling customer (2 physically distinct branches)
    { CUSTOMER_ID: 'CUS-3500', CUSTOMER_TYPE: 'Corporate', CUSTOMER_NAME: 'PT True MultiSite Retail', COMPANY_NAME: 'PT True MultiSite Retail', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-MULTI-3500', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: '{}' },
    // Different non-empty ID_PELANGGAN with same company name -> must go to manual reviewClusters, NEVER auto-merged!
    { CUSTOMER_ID: 'CUS-4001', CUSTOMER_TYPE: 'Corporate', CUSTOMER_NAME: 'PT Separate Branch Group', COMPANY_NAME: 'PT Separate Branch Group', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-SEP-01', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: '{}' },
    { CUSTOMER_ID: 'CUS-4002', CUSTOMER_TYPE: 'Corporate', CUSTOMER_NAME: 'PT Separate Branch Group', COMPANY_NAME: 'PT Separate Branch Group', CUSTOMER_STATUS: 'Active', SOURCE_SHEET: 'CIFO', ID_PELANGGAN: 'ID-SEP-02', IS_DELETED: false, CREATED_AT: nowLegacy, EXTENDED_FIELDS_JSON: '{}' }
  ]);
  // Attach 2 misclassified Split Payment rows on SAME physical site to CUS-0028 (exact screenshot pattern!)
  dedupBox.apiSaveCustomerSite(dedupTok, {
    customerId: 'CUS-0028', siteName: 'OLT DEMO A', noFb: 'FB/0726/011', externalCustomerId: 'ID-LEG-8888',
    serviceName: 'Enterprise 100 Mbps (Fresh Money)', bandwidth: '100 Mbps', snOnu: 'GPON000DEMO88',
    ipAddress: '198.51.100.88', installAddress: 'Jl Demo Raya No 116 Bandung', startDate: '2026-07-31', endDate: '2027-07-30',
    siteStatus: 'Active', priceExcPpn: 'Rp 3.500.000'
  });
  dedupBox.apiSaveCustomerSite(dedupTok, {
    customerId: 'CUS-0028', siteName: 'OLT DEMO A', noFb: 'FB/0726/011', externalCustomerId: 'ID-LEG-8888',
    serviceName: 'Enterprise 100 Mbps (Semi Barter 50:50)', bandwidth: '100 Mbps', snOnu: 'GPON000DEMO88',
    ipAddress: '198.51.100.88', installAddress: 'Jl Demo Raya No 116 Bandung', startDate: '2026-07-31', endDate: '2027-07-30',
    siteStatus: 'Active', priceExcPpn: 'Rp 1.110.000'
  });
  // Attach 2 genuinely distinct physical branches to CUS-3500 (MUST remain in Multi-Site Bundling!)
  dedupBox.apiSaveCustomerSite(dedupTok, {
    customerId: 'CUS-3500', siteName: 'Cabang Dago', noFb: 'FB/01', serviceName: 'Dedicated 50 Mbps',
    snOnu: 'GPON-MULTI-01', ipAddress: '198.51.100.101', installAddress: 'Jl Dago No 10 Bandung', siteStatus: 'Active', priceExcPpn: 'Rp 2.000.000'
  });
  dedupBox.apiSaveCustomerSite(dedupTok, {
    customerId: 'CUS-3500', siteName: 'Cabang Buahbatu', noFb: 'FB/02', serviceName: 'Dedicated 50 Mbps',
    snOnu: 'GPON-MULTI-02', ipAddress: '198.51.100.102', installAddress: 'Jl Buahbatu No 99 Bandung', siteStatus: 'Active', priceExcPpn: 'Rp 2.000.000'
  });
  // Attach Interaction + IPAM to CUS-2987
  dedupBox.apiSaveInteraction(dedupTok, { customerId: 'CUS-2987', interactionType: 'Support', channel: 'WhatsApp', summary: 'Follow-up link backup', followUpStatus: 'Open' });
  dedupBox.apiSaveIpamSubnet(dedupTok, { cidr: '203.0.113.0/24', ownerEntity: 'CIFO', regionCode: 'BDG', role: 'Customer', status: 'Active' });
  dedupBox.apiSaveIpamAddress(dedupTok, { ipAddress: '203.0.113.88', customerId: 'CUS-2987', status: 'Active', role: 'Customer' });

  const preAudit = dedupBox.apiAuditCustomerDuplicates(dedupTok);
  assert.strictEqual(preAudit.summary.duplicateClusters, 1, 'Should detect exactly 1 auto-mergeable duplicate cluster');
  assert.strictEqual(preAudit.summary.excessDuplicateRecords, 3, 'Should flag 3 excess duplicate CUS IDs');
  assert.strictEqual(preAudit.clusters[0].recommendedMasterId, 'CUS-0028', 'CUS-0028 must be selected as canonical master');
  assert.strictEqual(preAudit.summary.misclassifiedSplitPaymentCustomers, 1, 'Must detect CUS-0028 Split Payment rows wrongly placed in Bundling Sites');
  assert.strictEqual(preAudit.summary.misclassifiedSplitPaymentSites, 2);
  assert.strictEqual(preAudit.summary.manualReviewClusters, 1, 'Different ID_PELANGGAN pair must stay in manual reviewClusters');

  // Execute lossless cascade consolidation + split-payment reclassification
  const mergeRes = dedupBox.apiConsolidateCustomerDuplicates(dedupTok, {});
  assert.strictEqual(mergeRes.success, true);
  assert.strictEqual(mergeRes.clustersMerged, 1);
  assert.strictEqual(mergeRes.recordsMerged, 3);
  assert.strictEqual(mergeRes.splitSitesMigrated, 2, 'Both same-site Fresh Money & Semi Barter rows must be moved OUT of Bundling Sites');
  assert.strictEqual(mergeRes.remainingDuplicates, 0);
  assert.strictEqual(mergeRes.remainingSplitPaymentSites, 0);

  // Verify CUS-0028 is now 1 canonical customer with 0 Bundling Sites and full Split Payment schema!
  const masterDet = dedupBox.apiGetCustomerDetail(dedupTok, 'CUS-0028');
  assert.strictEqual(masterDet.sites.length, 0, 'Single-site Split Payment hotel must have 0 rows in Multi-Site Bundling after migration');
  assert.strictEqual(masterDet.paymentSummary.isSplitPayment, true);
  assert.strictEqual(masterDet.paymentSummary.freshMoneyAmount, 3500000);
  assert.strictEqual(masterDet.paymentSummary.barterAmount, 1110000);
  assert.strictEqual(masterDet.paymentSummary.totalAmount, 4610000);
  assert.ok(masterDet.paymentSummary.partnerProducts.includes('Walanja'), 'Hotel Semi Barter split must tag Walanja');
  assert.strictEqual(masterDet.interactions.length, 1, 'Interaction from CUS-2987 must be re-pointed to CUS-0028');
  assert.strictEqual(masterDet.ipamAllocations.addresses.length, 1, 'IPAM address from CUS-2987 must be re-pointed to CUS-0028');

  // Verify genuine Multi-Site Bundling customer CUS-3500 still keeps BOTH physical sites untouched!
  const multiDet = dedupBox.apiGetCustomerDetail(dedupTok, 'CUS-3500');
  assert.strictEqual(multiDet.sites.length, 2, 'Genuine Multi-Site Bundling customer must remain untouched in PELANGGAN_SITES');

  // Verify Split Payment filter in Customer Directory
  const splitDir = dedupBox.apiGetCustomers(dedupTok, { splitPaymentOnly: true });
  assert.ok(splitDir.items.some(x => x.CUSTOMER_ID === 'CUS-0028') && splitDir.items.every(x => x.IS_SPLIT_PAYMENT === true));

  // Verify Bot Alias Resolution: querying retired CUS-3206 resolves cleanly to canonical CUS-0028!
  const aliasDet = dedupBox.apiGetCustomerDetail(dedupTok, 'CUS-3206');
  assert.strictEqual(aliasDet.canonicalCustomerId, 'CUS-0028');
  assert.strictEqual(aliasDet.resolvedFromMergedId, 'CUS-3206');

  // 29e) Manual Split Payment CRUD (Add / Update / Delete)
  const addSpl = dedupBox.apiSaveCustomerPaymentSplit(dedupTok, {
    customerId: 'CUS-4001', method: 'Fresh Money', amount: 2000000, serviceLabel: 'Dedicated 50 Mbps (Fresh Money)', status: 'Active'
  });
  assert.strictEqual(addSpl.success, true);
  const addSpl2 = dedupBox.apiSaveCustomerPaymentSplit(dedupTok, {
    customerId: 'CUS-4001', method: 'Semi Barter', partnerProduct: 'Walanja', amount: 1000000, serviceLabel: 'Dedicated 50 Mbps (Walanja)', status: 'Active'
  });
  assert.strictEqual(addSpl2.paymentSummary.isSplitPayment, true);
  assert.strictEqual(addSpl2.paymentSummary.totalAmount, 3000000);
  const delSpl = dedupBox.apiDeleteCustomerPaymentSplit(dedupTok, 'CUS-4001', addSpl2.splitId);
  assert.strictEqual(delSpl.paymentSummary.isSplitPayment, false);
  assert.strictEqual(delSpl.paymentSummary.freshMoneyAmount, 2000000);

  // =========================================================================
  // 30. ERP vs Technical Identity Mismatch Cross-Check & Safe Clearing
  // =========================================================================
  console.log('Stage 30: ERP vs Technical Identity Mismatch Audit, Safe Clearing & Sync/Merge Guards...');
  const techBox = createGasSandbox();
  const techAuth = bootstrapSuperAdminForTest(techBox);
  const techTok = techAuth.sessionToken;

  // Seed 3 valid Bandung customers on OLT-DEMO-ALPHA so dynamic OLT region profile learns OLT-DEMO-ALPHA -> Bandung
  const seedTechCust = (id, extId, company, branch, sidErp, bw, extExtra) => {
    const ext = Object.assign({
      ID_PELANGGAN: extId,
      PERUSAHAAN: company,
      CABANG: branch,
      SID_ERP: sidErp,
      BANDWIDTH: bw,
      LAYANAN: 'Enterprise',
      LAYANAN_SITE: 'Enterprise ' + bw,
      HARGA_SETELAH_PPN: 'Rp 2.500.000'
    }, extExtra || {});
    techBox.appendObject_('MASTER_PELANGGAN', {
      CUSTOMER_ID: id,
      CUSTOMER_TYPE: 'Enterprise',
      CUSTOMER_NAME: company,
      COMPANY_NAME: company,
      CUSTOMER_CATEGORY: 'Enterprise',
      CUSTOMER_STATUS: 'Active',
      CONTACT_PERSON: 'PIC Demo',
      PHONE: '081200001111',
      EMAIL: 'demo@example.test',
      ADDRESS: 'Jl Raya ' + branch + ' No 10',
      CITY: branch,
      BRANCH: branch,
      SERVICE_TYPE: 'Enterprise',
      BANDWIDTH: bw,
      ID_PELANGGAN: extId,
      SITE_NAME: ext.SITE || ext.SITE_BY_OLT || '',
      IP_ADDRESS: ext.IP_ADDRESS || '',
      SN_ONU: ext.SN_ONU || '',
      MRR_AFTER_TAX: 'Rp 2.500.000',
      SOURCE_SHEET: 'CIFO',
      COMPLETENESS_STATUS: 'Complete',
      EXTENDED_FIELDS_JSON: JSON.stringify(ext),
      CREATED_AT: new Date(),
      CREATED_BY: 'SEED',
      IS_DELETED: false
    });
  };

  // True owner of ID-DEMO-0088 on OLT-DEMO-ALPHA (Bandung)
  seedTechCust('CUS-7001', 'ID-DEMO-0088', 'PT OtherTech Solusi', 'Bandung', 'ENT100BDG99010101-1', '100 Mbps', {
    SITE_ID_LAMA: 'LLBDG9906002 - 1',
    SITE: 'PT OtherTech Solusi - LLBDG9906002 - 1',
    NAMA_BY_TEKNIS: 'ID-DEMO-0088-LLBDG9906002-1_PT-OtherTech',
    SITE_BY_OLT: 'OLT-DEMO-ALPHA',
    SN_ONU: 'DEMOONU9901AA21',
    LAYANAN_BY_TEKNIS: 'UP-100M',
    IP_ADDRESS: 'vid 960, 198.51.100.133'
  });
  // 2 more clean Bandung customers on OLT-DEMO-ALPHA (triggers dynamic OLT->Bandung profile with >=3 valid votes)
  seedTechCust('CUS-7002', 'ID-DEMO-0901', 'PT Demo Akses Mandiri', 'Bandung', 'ENT50BDG99010102-1', '50 Mbps', {
    SITE_ID_LAMA: 'LLBDG9901001 - 1',
    SITE: 'DAM Bandung',
    NAMA_BY_TEKNIS: 'ID-DEMO-0901-LLBDG9901001_DAM',
    SITE_BY_OLT: 'OLT-DEMO-ALPHA',
    SN_ONU: 'DEMOONU111BB02',
    LAYANAN_BY_TEKNIS: 'UP-50M',
    IP_ADDRESS: '198.51.100.134'
  });
  seedTechCust('CUS-7003', 'ID-DEMO-0902', 'PT Induk Karya Sentosa', 'Bandung', 'ENT30BDG99010103-1', '30 Mbps', {
    SITE: 'Outlet Sentosa',
    NAMA_BY_TEKNIS: 'Cafe Sentosa',
    SITE_BY_OLT: 'OLT-DEMO-ALPHA',
    SN_ONU: 'DEMOONU111BB03',
    LAYANAN_BY_TEKNIS: 'UP-30M',
    IP_ADDRESS: '198.51.100.135'
  });
  // Contaminated Ciamis customer whose Layanan & Teknis accidentally carries OtherTech (Bandung) + OtherCell (Pangandaran)!
  seedTechCust('CUS-7004', 'ID-DEMO-0059', 'PT Demo Jaringan Nusantara', 'Ciamis', 'ENT50CMS99010315-3', '50 Mbps', {
    SITE_ID_LAMA: 'LLBDG9906002 - 1',
    SITE: 'Other Cell - LLPND9902011 - 3',
    NAMA_BY_TEKNIS: 'ID-DEMO-0088-LLBDG9906002-1_PT-OtherTech',
    SITE_BY_OLT: 'OLT-DEMO-ALPHA',
    SN_ONU: 'DEMOONU9901AA21',
    LAYANAN_BY_TEKNIS: 'UP-100M',
    IP_ADDRESS: 'vid 960, 198.51.100.133',
    IP_ADDRESS_TAMBAHAN: 'none',
    PENYESUAIAN_JARINGAN_BILLING: 'Done'
  });
  // Clean Ciamis customer with blank technical fields (must NEVER be flagged)
  seedTechCust('CUS-7005', 'ID-DEMO-0060', 'PT Ciamis Bersih Abadi', 'Ciamis', 'ENT50CMS99010320-1', '50 Mbps', {});

  const techAudit = techBox.apiAuditTechnicalMismatches(techTok, {});
  assert.strictEqual(techAudit.summary.highConfidence, 1, 'Exactly 1 HIGH-confidence mismatch (CUS-7004) must be detected');
  assert.ok(techAudit.summary.learnedOltRegions >= 1, 'Dynamic OLT-to-region learning must infer OLT-DEMO-ALPHA -> Bandung');
  const badItem = techAudit.items.find(x => x.customerId === 'CUS-7004');
  assert.ok(badItem, 'CUS-7004 must appear in technical mismatch audit');
  assert.strictEqual(badItem.confidence, 'HIGH');
  assert.ok(badItem.reasonCodes.includes('EMBEDDED_ID_MISMATCH'), 'Must detect embedded ID mismatch');
  assert.ok(badItem.reasonCodes.includes('EMBEDDED_COMPANY_FOREIGN_MATCH'), 'Must detect foreign company name match');
  assert.ok(badItem.reasonCodes.includes('REGION_CODE_MISMATCH'), 'Must detect region code mismatch (BDG vs CMS)');
  assert.ok(badItem.reasonCodes.includes('SITE_REGION_MISMATCH'), 'Must detect site region mismatch (PND vs CMS)');
  assert.ok(badItem.reasonCodes.includes('OLT_BRANCH_MISMATCH'), 'Must detect OLT branch mismatch dynamically');
  assert.ok(badItem.reasonCodes.includes('HARDWARE_OWNERSHIP_COLLISION'), 'Must detect shared SN ONU owned by CUS-7001');
  assert.ok(badItem.reasonCodes.includes('BANDWIDTH_MISMATCH'), 'Must detect bandwidth discrepancy (50 Mbps vs UP-100M)');
  assert.ok(badItem.fieldsToClear.includes('NAMA_BY_TEKNIS'));
  assert.ok(badItem.fieldsToClear.includes('SITE_BY_OLT'));
  assert.ok(badItem.fieldsToClear.includes('SITE'));
  assert.ok(badItem.fieldsToClear.includes('SITE_ID_LAMA'));
  assert.ok(badItem.fieldsToClear.includes('SN_ONU'));
  assert.ok(badItem.fieldsToClear.includes('IP_ADDRESS'));
  assert.ok(badItem.foreignOwners.some(o => o.customerId === 'CUS-7001'), 'Must trace foreign owner back to CUS-7001');

  // Verify zero false positives on clean true owner (CUS-7001), acronym customer (CUS-7002), and clean blank customer (CUS-7005)
  assert.ok(!techAudit.items.some(x => x.customerId === 'CUS-7001'), 'True owner CUS-7001 must NOT be flagged');
  assert.ok(!techAudit.items.some(x => x.customerId === 'CUS-7002'), 'Acronym customer CUS-7002 (DAM) must NOT be flagged');
  assert.ok(!techAudit.items.some(x => x.customerId === 'CUS-7005'), 'Blank-tech customer CUS-7005 must NOT be flagged');
  assert.ok(!techAudit.items.some(x => x.customerId === 'CUS-7003' && x.confidence === 'HIGH'), 'Same-city brand customer CUS-7003 must NEVER be HIGH');

  // Verify apiGetCustomerDetail exposes technicalAudit banner payload & full-section check reports quality alert
  const badDetail = techBox.apiGetCustomerDetail(techTok, 'CUS-7004');
  assert.ok(badDetail.technicalAudit && badDetail.technicalAudit.confidence === 'HIGH');
  const cleanDetail = techBox.apiGetCustomerDetail(techTok, 'CUS-7001');
  assert.strictEqual(cleanDetail.technicalAudit, null);

  const qualCheck = techBox.apiRunFullSectionCheck(techTok, { section: 'quality' });
  assert.strictEqual(qualCheck.metrics.technicalMismatchHigh, 1);
  assert.strictEqual(qualCheck.status, 'WARN');

  // Execute safe clearing (HIGH confidence only)
  const clearRes = techBox.apiClearMismatchedTechnicalFields(techTok, { includeMedium: false });
  assert.strictEqual(clearRes.success, true);
  assert.strictEqual(clearRes.customersCleared, 1);
  assert.strictEqual(clearRes.remainingHighConfidence, 0);

  // Verify CUS-7004 ERP identity is 100% preserved while contaminated technical fields are cleared to ""
  const afterDet = techBox.apiGetCustomerDetail(techTok, 'CUS-7004');
  assert.strictEqual(afterDet.customer.ID_PELANGGAN, 'ID-DEMO-0059');
  assert.strictEqual(afterDet.customer.COMPANY_NAME, 'PT Demo Jaringan Nusantara');
  assert.strictEqual(afterDet.customer.BRANCH, 'Ciamis');
  assert.strictEqual(afterDet.customer.BANDWIDTH, '50 Mbps');
  assert.strictEqual(afterDet.extendedFields.SID_ERP, 'ENT50CMS99010315-3');
  assert.strictEqual(afterDet.extendedFields.NAMA_BY_TEKNIS || '', '');
  assert.strictEqual(afterDet.extendedFields.SITE || '', '');
  assert.strictEqual(afterDet.extendedFields.SITE_BY_OLT || '', '');
  assert.strictEqual(afterDet.extendedFields.SN_ONU || '', '');
  assert.strictEqual(afterDet.extendedFields.LAYANAN_BY_TEKNIS || '', '');
  assert.strictEqual(afterDet.extendedFields.IP_ADDRESS || '', '');
  assert.strictEqual(afterDet.extendedFields.SITE_ID_LAMA || '', '');
  assert.strictEqual(afterDet.customer.SITE_NAME, '');
  assert.strictEqual(afterDet.customer.SN_ONU, '');
  assert.strictEqual(afterDet.customer.IP_ADDRESS, '');
  assert.strictEqual(afterDet.technicalAudit, null, 'After clearing, CUS-7004 must have 0 technical mismatch warnings');
  assert.ok(afterDet.logs.some(l => l.ACTION === 'CLEAR_TECH_MISMATCH'), 'Audit log must record previous snapshot');
  assert.ok(afterDet.issues.some(i => i.FIELD_NAME === 'LAYANAN_TEKNIS' && i.ISSUE_STATUS === 'Open'), 'Data Quality issue must be opened for follow-up');

  // Verify true owner CUS-7001 was completely untouched!
  const ownerAfter = techBox.apiGetCustomerDetail(techTok, 'CUS-7001');
  assert.strictEqual(ownerAfter.extendedFields.NAMA_BY_TEKNIS, 'ID-DEMO-0088-LLBDG9906002-1_PT-OtherTech');
  assert.strictEqual(ownerAfter.customer.SN_ONU, 'DEMOONU9901AA21');

  // Verify Dedup Guard: merging a duplicate that has foreign NAMA_BY_TEKNIS must NOT copy foreign tech fields to master!
  seedTechCust('CUS-7006', 'ID-DEMO-0059', 'PT Demo Jaringan Nusantara', 'Ciamis', 'ENT50CMS99010315-3', '50 Mbps', {
    NAMA_BY_TEKNIS: 'ID-DEMO-0088-LLBDG9906002-1_PT-OtherTech',
    SITE_BY_OLT: 'OLT-DEMO-ALPHA',
    SN_ONU: 'DEMOONU9901AA21',
    IP_ADDRESS: '198.51.100.133'
  });
  const dedupGuardRes = techBox.apiConsolidateCustomerDuplicates(techTok, {});
  assert.strictEqual(dedupGuardRes.recordsMerged, 1);
  const guardedMaster = techBox.apiGetCustomerDetail(techTok, 'CUS-7004');
  assert.strictEqual(guardedMaster.extendedFields.NAMA_BY_TEKNIS || '', '', 'Dedup merge guard must block copying foreign NAMA_BY_TEKNIS');
  assert.strictEqual(guardedMaster.customer.SN_ONU || '', '', 'Dedup merge guard must block copying foreign SN_ONU');

  // =========================================================================
  // 31. Master Data Hygiene, Auto-Normalizer & 3-Stage Comprehensive Fix
  // =========================================================================
  console.log('Stage 31: Master Data Hygiene, Format Normalizer, IPAM Enrichment & 3-Stage Comprehensive Fix...');
  const hygBox = createGasSandbox();
  const hygAuth = bootstrapSuperAdminForTest(hygBox);
  const hygTok = hygAuth.sessionToken;

  // Customer A: has placeholder "none"/"-", mixed "vid 960, 198.51.100.133, 198.51.100.134", expired contract, bandwidth mismatch, misplaced SITE_ID="Compliment"
  hygBox.appendObject_('MASTER_PELANGGAN', {
    CUSTOMER_ID: 'CUS-8101',
    CUSTOMER_TYPE: 'Enterprise',
    CUSTOMER_NAME: 'PT Contoh Jaringan Nusantara',
    COMPANY_NAME: 'PT Contoh Jaringan Nusantara',
    CUSTOMER_STATUS: 'Active',
    CONTACT_PERSON: 'PIC Hygiene',
    PHONE: '081200008101',
    EMAIL: 'hyg@example.test',
    ADDRESS: 'Jl Contoh No 1 Bandung',
    CITY: 'Bandung',
    BRANCH: 'Bandung',
    SERVICE_TYPE: 'Enterprise',
    BANDWIDTH: '50 Mbps',
    ID_PELANGGAN: 'ID-DEMO-8101',
    IP_ADDRESS: 'vid 960, 198.51.100.133, 198.51.100.134',
    SN_ONU: 'DEMOONU8101AA',
    MRR_AFTER_TAX: 'Rp 2.000.000',
    SOURCE_SHEET: 'CIFO',
    COMPLETENESS_STATUS: 'Complete',
    EXTENDED_FIELDS_JSON: JSON.stringify({
      ID_PELANGGAN: 'ID-DEMO-8101',
      PERUSAHAAN: 'PT Contoh Jaringan Nusantara',
      CABANG: 'Bandung',
      SITE_ID: 'Compliment',
      BANDWIDTH: '50 Mbps',
      LAYANAN_BY_TEKNIS: 'UP-100M',
      IP_ADDRESS: 'vid 960, 198.51.100.133, 198.51.100.134',
      IP_ADDRESS_TAMBAHAN: 'none',
      SN_ONU: 'DEMOONU8101AA',
      DETAIL_PERANGKAT: '-',
      TANGGAL_KELUAR: '2025-01-15'
    }),
    CREATED_AT: new Date(),
    CREATED_BY: 'SEED',
    IS_DELETED: false
  });

  // Customer B: stale PENYESUAIAN_JARINGAN_BILLING="Done" with NO tech data + zero price active + single-site bundling row
  hygBox.appendObject_('MASTER_PELANGGAN', {
    CUSTOMER_ID: 'CUS-8102',
    CUSTOMER_TYPE: 'Corporate',
    CUSTOMER_NAME: 'PT Satu Lokasi Sentosa',
    COMPANY_NAME: 'PT Satu Lokasi Sentosa',
    CUSTOMER_STATUS: 'Active',
    CONTACT_PERSON: 'PIC Satu',
    PHONE: '081200008102',
    ADDRESS: '',
    CITY: 'Bandung',
    BRANCH: 'Bandung',
    SERVICE_TYPE: 'Corporate',
    BANDWIDTH: '30 Mbps',
    ID_PELANGGAN: 'ID-DEMO-8102',
    MRR_AFTER_TAX: '',
    SOURCE_SHEET: 'CIFO',
    COMPLETENESS_STATUS: 'Incomplete',
    EXTENDED_FIELDS_JSON: JSON.stringify({
      ID_PELANGGAN: 'ID-DEMO-8102',
      PERUSAHAAN: 'PT Satu Lokasi Sentosa',
      CABANG: 'Bandung',
      PENYESUAIAN_JARINGAN_BILLING: 'Done',
      SN_ONU: 'N/A'
    }),
    CREATED_AT: new Date(),
    CREATED_BY: 'SEED',
    IS_DELETED: false
  });
  hygBox.apiSaveCustomerSite(hygTok, {
    customerId: 'CUS-8102', siteName: 'Kantor Tunggal', noFb: 'FB/8102', bandwidth: '30 Mbps',
    serviceName: 'Corporate 30 Mbps', installAddress: 'Jl Tunggal No 8 Bandung', siteStatus: 'Active', priceExcPpn: ''
  });

  // Customer C: genuine Multi-Site Bundling (2 sites) -> MUST NOT be touched by single-site consolidation!
  hygBox.appendObject_('MASTER_PELANGGAN', {
    CUSTOMER_ID: 'CUS-8103',
    CUSTOMER_TYPE: 'Enterprise',
    CUSTOMER_NAME: 'PT Dua Cabang Mandiri',
    COMPANY_NAME: 'PT Dua Cabang Mandiri',
    CUSTOMER_STATUS: 'Active',
    PHONE: '081200008103',
    CITY: 'Bandung',
    ID_PELANGGAN: 'ID-DEMO-8103',
    MRR_AFTER_TAX: 'Rp 4.000.000',
    SOURCE_SHEET: 'CIFO',
    EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-DEMO-8103', PERUSAHAAN: 'PT Dua Cabang Mandiri' }),
    CREATED_AT: new Date(),
    CREATED_BY: 'SEED',
    IS_DELETED: false
  });
  hygBox.apiSaveCustomerSite(hygTok, { customerId: 'CUS-8103', siteName: 'Cabang Utara', siteStatus: 'Active', priceExcPpn: 'Rp 2.000.000' });
  hygBox.apiSaveCustomerSite(hygTok, { customerId: 'CUS-8103', siteName: 'Cabang Selatan', siteStatus: 'Active', priceExcPpn: 'Rp 2.000.000' });

  // IPAM entry with 1-char typo client name ("PT Contih Jaringan Nusantara") & missing VLAN for 198.51.100.133
  hygBox.apiSaveIpamSubnet(hygTok, { cidr: '198.51.100.0/24', ownerEntity: 'CIFO', regionCode: 'BDG', role: 'Customer', status: 'Active' });
  const ipSaveHyg = hygBox.apiSaveIpamAddress(hygTok, {
    ipAddress: '198.51.100.133',
    rawClientName: 'PT Contih Jaringan Nusantara',
    status: 'Active',
    assignmentType: 'Customer Static'
  });
  assert.strictEqual(ipSaveHyg.success, true);

  // Audit before fix
  const hygAuditBefore = hygBox.apiAuditDataHygiene(hygTok, {});
  assert.ok(hygAuditBefore.summary.placeholderRecords >= 2, 'Must detect placeholder records');
  assert.strictEqual(hygAuditBefore.summary.mixedIpVlanRecords, 1, 'Must detect mixed vid + IP record');
  assert.strictEqual(hygAuditBefore.summary.staleAdjustmentDone, 1, 'Must detect stale Done adjustment with blank datek');
  assert.strictEqual(hygAuditBefore.summary.misplacedSiteIdLabels, 1, 'Must detect SITE_ID="Compliment"');
  assert.strictEqual(hygAuditBefore.summary.singleSiteBundlingRecords, 1, 'Must detect 1-site bundling record (CUS-8102 only, NOT CUS-8103)');
  assert.strictEqual(hygAuditBefore.summary.ipamNameAutoMatchCandidates, 1, 'Must detect 1-char typo match in IPAM');
  assert.strictEqual(hygAuditBefore.summary.ipamVlanDcEnrichCandidates, 1, 'Must detect VLAN 960 enrichment for IPAM address');
  assert.strictEqual(hygAuditBefore.summary.expiredActiveContracts, 1, 'Must detect expired active contract on CUS-8101');
  assert.strictEqual(hygAuditBefore.summary.bandwidthDiscrepancies, 1, 'Must detect bandwidth mismatch 50 Mbps vs UP-100M');
  assert.ok(hygAuditBefore.summary.zeroPriceActiveRecords >= 1, 'Must detect active customer with zero price (CUS-8102)');

  // Execute 3-Stage Comprehensive Fix
  const compFixRes = hygBox.apiRunComprehensiveDataFix(hygTok, {});
  assert.strictEqual(compFixRes.success, true);
  assert.strictEqual(compFixRes.hygiene.remainingAutoFixable, 0, 'All auto-fixable hygiene anomalies must drop to 0');

  // Verify CUS-8101 fixes
  const det8101 = hygBox.apiGetCustomerDetail(hygTok, 'CUS-8101');
  assert.strictEqual(det8101.customer.IP_ADDRESS, '198.51.100.133', 'Primary IP must be cleanly extracted');
  assert.strictEqual(det8101.extendedFields.IP_ADDRESS, '198.51.100.133');
  assert.strictEqual(det8101.extendedFields.IP_ADDRESS_TAMBAHAN, '198.51.100.134', 'Secondary IP moved & "none" cleared');
  assert.strictEqual(det8101.extendedFields.VLAN_ID_TEKNIS, '960', 'VLAN 960 extracted cleanly');
  assert.strictEqual(det8101.extendedFields.DETAIL_PERANGKAT || '', '', 'Placeholder "-" must be cleared');
  assert.strictEqual(det8101.extendedFields.SITE_ID || '', '', 'Misplaced SITE_ID="Compliment" must be cleared');
  assert.strictEqual(det8101.extendedFields.COMPLIMENT, true, 'COMPLIMENT flag preserved as true');
  assert.ok(det8101.issues.some(i => i.FIELD_NAME === 'CONTRACT_EXPIRED' && i.ISSUE_STATUS === 'Open'), 'Expired active contract must open DATA_ISSUES');
  assert.ok(det8101.issues.some(i => i.FIELD_NAME === 'BANDWIDTH_MISMATCH' && i.ISSUE_STATUS === 'Open'), 'Bandwidth mismatch must open DATA_ISSUES');

  // Verify CUS-8102 fixes (stale Done reset, N/A cleared, 1-site consolidated to Master, zero-price issue opened)
  const det8102 = hygBox.apiGetCustomerDetail(hygTok, 'CUS-8102');
  assert.strictEqual(det8102.extendedFields.PENYESUAIAN_JARINGAN_BILLING || '', '', 'Stale Done must be reset');
  assert.strictEqual(det8102.extendedFields.SN_ONU || '', '', 'Placeholder N/A must be cleared');
  assert.strictEqual(det8102.sites.length, 0, 'Single-site row must be consolidated out of Multi-Site Bundling');
  assert.strictEqual(det8102.customer.ADDRESS, 'Jl Tunggal No 8 Bandung', 'Address backfilled from consolidated 1-site row');
  assert.ok(det8102.issues.some(i => i.FIELD_NAME === 'ZERO_PRICE_ACTIVE' && i.ISSUE_STATUS === 'Open'), 'Zero price active must open DATA_ISSUES');

  // Verify CUS-8103 genuine multi-site bundling untouched!
  const det8103 = hygBox.apiGetCustomerDetail(hygTok, 'CUS-8103');
  assert.strictEqual(det8103.sites.length, 2, 'Genuine 2-site customer must stay intact in Multi-Site Bundling');

  // Verify IPAM typo auto-matched to CUS-8101 AND enriched with VLAN 960!
  const ipamAfter = hygBox.apiGetIpamOverview(hygTok, {});
  const addr133 = (ipamAfter.addresses || []).find(a => a.IP_ADDRESS === '198.51.100.133');
  assert.ok(addr133, 'IPAM address 198.51.100.133 must exist');
  assert.strictEqual(addr133.CUSTOMER_ID, 'CUS-8101', '1-char typo must auto-match to CUS-8101');
  assert.strictEqual(String(addr133.VLAN_ID), '960', 'VLAN 960 extracted from CIS must enrich IPAM');

  // Verify Bundling CSV parser auto-normalizes mixed IP & placeholders on ingest
  const parsedBndRows = hygBox.parseBundlingRowsFromCsvText_(
    'PERUSAHAAN,SITE,SN ONU,IP ADDRESS,IP ADDRESS TAMBAHAN\nPT Parser Demo,Site A,none,"vid 3010, 203.0.113.10, 203.0.113.11",-',
    'TAB-DEMO', 'CIFO'
  );
  assert.strictEqual(parsedBndRows[0].snOnu, '');
  assert.strictEqual(parsedBndRows[0].ipAddress, '203.0.113.10');
  assert.strictEqual(parsedBndRows[0].additionalIp, '203.0.113.11');

  // =========================================================================
  // 32. Non-Customer Infrastructure Classification (IXP, Transit, Content, Mgmt, Uplink/Downlink, CLI Artifacts)
  // =========================================================================
  console.log('Stage 32: Non-Customer Infrastructure Classification, Reclassification & Switch Import Guard...');
  const infraBox = createGasSandbox();
  const infraAuth = bootstrapSuperAdminForTest(infraBox);
  const infraTok = infraAuth.sessionToken;

  // Setup 1 DC, 1 Rack, 1 Switch
  const iDc = infraBox.apiSaveDataCenter(infraTok, { dcCode: 'DC-INFRA', dcName: 'DC Infra Test', location: 'Jakarta', status: 'Active' });
  const iRk = infraBox.apiSaveRack(infraTok, { dcId: iDc.dcId, rackName: 'RACK-INFRA-01', location: 'Row A', status: 'Active' });
  const iSw = infraBox.apiSaveSwitch(infraTok, { rackId: iRk.rackId, hostname: 'SW-DEMO-CORE-01', vendor: 'Arista', model: 'DCS-7060CX-32S', managementIp: '198.51.100.250', status: 'Active' });

  // 32a) Test Switch CLI Import Guard: infra ports & CLI artifact "Exit" must NEVER create customers in MASTER_PELANGGAN!
  const infraCli = [
    'hostname SW-DEMO-CORE-01',
    'vlan 100',
    '   name VLAN-IXP',
    'vlan 200',
    '   name VLAN-CONTENT',
    'vlan 300',
    '   name VLAN-TRANSIT',
    'vlan 400',
    '   name VLAN-MGMT',
    'vlan 500',
    '   name VLAN-CLIENT-REAL',
    'interface Ethernet1',
    '   description APJII-CIFO-100G',
    '   switchport access vlan 100',
    'interface Ethernet2',
    '   description IIX-CONTENT-CACHE',
    '   switchport access vlan 200',
    'interface Ethernet3',
    '   description TO-DEMO-IP-TRANSIT',
    '   switchport access vlan 300',
    'interface Ethernet4',
    '   description MGMT-TO-ROUTER',
    '   switchport access vlan 400',
    'interface Ethernet5',
    '   description DOWNLINK-MX204-ET0/0/0',
    '   switchport mode trunk',
    '   switchport trunk allowed vlan 100,200',
    'interface Ethernet6',
    '   description EXIT',
    '   switchport access vlan 500',
    'interface Ethernet7',
    '   description PT-PELANGGAN-NYATA',
    '   switchport access vlan 500',
    'Port       Name                      Status       Vlan       Duplex  Speed Type',
    'Et1        APJII-CIFO-100G           connected    100        full    100G  100GBASE-LR4',
    'Et2        IIX-CONTENT-CACHE         connected    200        full    100G  100GBASE-LR4',
    'Et3        TO-DEMO-IP-TRANSIT        connected    300        full    10G   10GBASE-LR',
    'Et4        MGMT-TO-ROUTER            connected    400        full    1G    1000BASE-T',
    'Et5        DOWNLINK-MX204-ET0/0/0    connected    trunk      full    100G  100GBASE-LR4',
    'Et6        EXIT                      connected    500        full    10G   10GBASE-LR',
    'Et7        PT-PELANGGAN-NYATA        connected    500        full    10G   10GBASE-LR'
  ].join('\n');

  const cliGuardRes = infraBox.apiImportSwitchCliConfig(infraTok, { mode: 'text', switchId: iSw.switchId, cliText: infraCli });
  assert.strictEqual(cliGuardRes.success, true);
  assert.strictEqual(cliGuardRes.customersCreated, 1, 'ONLY genuine client PT-PELANGGAN-NYATA must be created as customer (0 infra/Exit customers!)');

  const iPorts = infraBox.apiGetPortsBySwitch(infraTok, iSw.switchId, true);
  const pEt1 = iPorts.find(p => p.PORT_NAME === 'Ethernet1');
  const pEt2 = iPorts.find(p => p.PORT_NAME === 'Ethernet2');
  const pEt3 = iPorts.find(p => p.PORT_NAME === 'Ethernet3');
  const pEt4 = iPorts.find(p => p.PORT_NAME === 'Ethernet4');
  const pEt5 = iPorts.find(p => p.PORT_NAME === 'Ethernet5');
  assert.strictEqual(pEt1.PORT_ROLE, 'Uplink');
  assert.strictEqual(pEt1.INFRA_CATEGORY, 'IXP_PEERING');
  assert.ok(pEt1.UPLINK_TARGET.includes('[IXP / Peering]'));
  assert.strictEqual(pEt2.PORT_ROLE, 'Uplink');
  assert.strictEqual(pEt2.INFRA_CATEGORY, 'CONTENT_CDN');
  assert.strictEqual(pEt3.PORT_ROLE, 'Uplink');
  assert.strictEqual(pEt3.INFRA_CATEGORY, 'UPSTREAM_TRANSIT');
  assert.strictEqual(pEt4.PORT_ROLE, 'Uplink');
  assert.strictEqual(pEt4.INFRA_CATEGORY, 'MANAGEMENT_OOB');
  assert.strictEqual(pEt5.PORT_ROLE, 'Uplink');
  assert.strictEqual(pEt5.INFRA_CATEGORY, 'UPLINK_DOWNLINK_BACKBONE');

  // 32b) Seed legacy mistakenly-imported non-customer infra rows into MASTER_PELANGGAN + INTERKONEKSI + DATA_ISSUES
  const legacyInfraSeeds = [
    { id: 'CUS-8501', name: 'IIX Content Demo', expCat: 'CONTENT_CDN' },
    { id: 'CUS-8502', name: 'Mgmt To Mkt', expCat: 'MANAGEMENT_OOB' },
    { id: 'CUS-8503', name: 'Exit', expCat: 'CLI_ARTIFACT' },
    { id: 'CUS-8504', name: 'DC-Beta CIFO', expCat: 'UPLINK_DOWNLINK_BACKBONE' },
    { id: 'CUS-8505', name: 'NTT JKT IX', expCat: 'IXP_PEERING' },
    { id: 'CUS-8506', name: 'Downlink Mx204 Et0/0/0', expCat: 'UPLINK_DOWNLINK_BACKBONE' },
    { id: 'CUS-8507', name: 'APJII CIFO 100g', expCat: 'IXP_PEERING' },
    { id: 'CUS-8508', name: 'To Demo Ip Transit', expCat: 'UPSTREAM_TRANSIT' },
    { id: 'CUS-8509', name: 'Simaya APJII 100g', expCat: 'IXP_PEERING' }
  ];
  legacyInfraSeeds.forEach((row, idx) => {
    infraBox.appendObject_('MASTER_PELANGGAN', {
      CUSTOMER_ID: row.id,
      CUSTOMER_TYPE: 'Local Loop',
      CUSTOMER_NAME: row.name,
      COMPANY_NAME: row.name,
      CUSTOMER_STATUS: 'Active',
      CUSTOMER_SOURCE: 'Switch CLI Config',
      COMPLETENESS_STATUS: 'Incomplete',
      EXTENDED_FIELDS_JSON: JSON.stringify({ PERUSAHAAN: row.name, LOCALLOOP: true }),
      CREATED_AT: new Date(),
      CREATED_BY: 'SEED',
      IS_DELETED: false
    });
    const pSave = infraBox.apiSavePort(infraTok, {
      switchId: iSw.switchId, portName: 'Ethernet2' + idx, portType: '100G QSFP28',
      operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client'
    });
    infraBox.appendObject_('INTERKONEKSI', {
      INTERCONNECTION_ID: 'CON-850' + idx,
      CUSTOMER_ID: row.id,
      DATA_CENTER_ID: iDc.dcId,
      RACK_ID: iRk.rackId,
      SWITCH_ID: iSw.switchId,
      PORT_ID: pSave.portId,
      VLAN_MODE: 'Access',
      VLAN_ID: String(1000 + idx),
      CONNECTION_STATUS: 'Active',
      CREATED_AT: new Date(),
      CREATED_BY: 'SEED',
      IS_DELETED: false
    });
  });

  // Also seed commercial paying ERP customers whose business names contain "Content", "Hospitality Management", or "Matrix"
  // -> MUST NOT trigger false positives!
  [
    { id: 'CUS-8599', name: 'PT Media Content Nusantara', extId: 'ID-DEMO-8599', phone: '081200008599', email: 'billing@contentdemo.test' },
    { id: 'CUS-8598', name: 'PT Demo Hospitality Management', extId: 'ID-DEMO-8598', phone: '081200008598', email: 'ops@hospitalitydemo.test' },
    { id: 'CUS-8597', name: 'PT Demo Matrix Solutions', extId: 'ID-DEMO-8597', phone: '081200008597', email: 'noc@matrixdemo.test' }
  ].forEach(c => {
    infraBox.appendObject_('MASTER_PELANGGAN', {
      CUSTOMER_ID: c.id,
      CUSTOMER_TYPE: 'Enterprise',
      CUSTOMER_NAME: c.name,
      COMPANY_NAME: c.name,
      CUSTOMER_STATUS: 'Active',
      SOURCE_SHEET: 'CIFO',
      ID_PELANGGAN: c.extId,
      PHONE: c.phone,
      EMAIL: c.email,
      MRR_AFTER_TAX: 'Rp 5.500.000',
      COMPLETENESS_STATUS: 'Complete',
      EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: c.extId, PERUSAHAAN: c.name, HARGA_SETELAH_PPN: 'Rp 5.500.000' }),
      CREATED_AT: new Date(),
      CREATED_BY: 'SEED',
      IS_DELETED: false
    });
  });

  // And seed 1 paying ERP customer with a strong network keyword ("Transit") -> MUST be MEDIUM manual review, NEVER auto-archived,
  // and operator can whitelist via apiMarkCustomerAsValidClient!
  infraBox.appendObject_('MASTER_PELANGGAN', {
    CUSTOMER_ID: 'CUS-8596',
    CUSTOMER_TYPE: 'Enterprise',
    CUSTOMER_NAME: 'PT Demo Transit Nusantara',
    COMPANY_NAME: 'PT Demo Transit Nusantara',
    CUSTOMER_STATUS: 'Active',
    SOURCE_SHEET: 'CIFO',
    ID_PELANGGAN: 'ID-DEMO-8596',
    PHONE: '081200008596',
    EMAIL: 'billing@transitdemo.test',
    MRR_AFTER_TAX: 'Rp 6.000.000',
    COMPLETENESS_STATUS: 'Complete',
    EXTENDED_FIELDS_JSON: JSON.stringify({ ID_PELANGGAN: 'ID-DEMO-8596', PERUSAHAAN: 'PT Demo Transit Nusantara', HARGA_SETELAH_PPN: 'Rp 6.000.000' }),
    CREATED_AT: new Date(),
    CREATED_BY: 'SEED',
    IS_DELETED: false
  });

  // 32c) Seed 3 un-synced switch ports directly on MASTER_PORT (SNMP-like raw descriptions, no client interconnections)
  const pRawApjii = infraBox.apiSavePort(infraTok, {
    switchId: iSw.switchId, portName: 'Ethernet31', portType: '100G QSFP28',
    operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client',
    notes: 'APJII-PEERING-100G'
  });
  const pRawMgmt = infraBox.apiSavePort(infraTok, {
    switchId: iSw.switchId, portName: 'Ethernet32', portType: '1G RJ45',
    operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client',
    notes: 'MGMT-TO-MKT-1G'
  });
  const pRawUnclass = infraBox.apiSavePort(infraTok, {
    switchId: iSw.switchId, portName: 'Ethernet33', portType: '10G SFP+',
    operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client',
    notes: 'Custom Partner Link Alpha'
  });

  infraBox.apiValidateAllCustomers(infraTok);

  const infraAudit = infraBox.apiAuditNonCustomerInfra(infraTok, {});
  assert.strictEqual(infraAudit.summary.highConfidence, 9, 'All 9 switch-origin infra/artifact records must be HIGH confidence');
  assert.strictEqual(infraAudit.summary.mediumConfidence, 1, 'Only CUS-8596 (strong "Transit" keyword on ERP customer) must be MEDIUM review; Hospitality Management / Media Content / Matrix must have 0 false positives');
  assert.ok(!infraAudit.items.some(x => ['CUS-8599', 'CUS-8598', 'CUS-8597'].includes(x.customerId)), 'Business names (Media Content, Hospitality Management, Matrix) must NEVER be flagged as infra');
  assert.ok(infraAudit.items.some(x => x.customerId === 'CUS-8596' && x.confidence === 'MEDIUM'), 'CUS-8596 must appear as MEDIUM review');
  assert.ok(infraAudit.summary.switchPorts && infraAudit.summary.switchPorts.needsRoleSyncCount >= 2, 'Switch-wide port audit must detect >=2 un-synced infra ports');
  assert.ok(infraAudit.summary.switchPorts.clientPortsTotal >= 1, 'Switch-wide port audit must count genuine client ports');
  assert.ok(infraAudit.switchUnclassifiedPorts.some(p => p.portId === pRawUnclass.portId), 'Unclassified labeled port Ethernet33 must appear in switchUnclassifiedPorts');
  legacyInfraSeeds.forEach(row => {
    const hit = infraAudit.items.find(x => x.customerId === row.id);
    assert.ok(hit && hit.category === row.expCat && hit.confidence === 'HIGH', `${row.name} must classify as ${row.expCat} (got ${hit && hit.category})`);
  });

  // Reclassify HIGH confidence only
  const reclassRes = infraBox.apiReclassifyNonCustomerInfra(infraTok, { includeMedium: false });
  assert.strictEqual(reclassRes.success, true);
  assert.strictEqual(reclassRes.reclassifiedCount, 9, 'Exactly 9 HIGH-confidence non-customers must be reclassified');
  assert.strictEqual(reclassRes.remainingHighConfidence, 0);
  assert.ok(reclassRes.issuesResolved >= 9, 'Fake PHONE_OR_EMAIL issues must be resolved automatically');

  // Whitelist CUS-8596 as genuine commercial client -> must disappear from infra audit
  const wlRes = infraBox.apiMarkCustomerAsValidClient(infraTok, 'CUS-8596');
  assert.strictEqual(wlRes.success, true);
  const auditAfterWl = infraBox.apiAuditNonCustomerInfra(infraTok, {});
  assert.strictEqual(auditAfterWl.summary.totalNonCustomerInfra, 0, 'After reclassifying HIGH + whitelisting CUS-8596, 0 non-customers remain in MASTER_PELANGGAN');

  // Sync all un-synced switch ports across MASTER_PORT
  const syncPortsRes = infraBox.apiSyncAllSwitchPortClassifications(infraTok);
  assert.strictEqual(syncPortsRes.success, true);
  assert.ok(syncPortsRes.portsUpdated >= 2, 'Must sync Ethernet31 (IXP) and Ethernet32 (Management)');
  const auditAfterPortSync = infraBox.apiAuditNonCustomerInfra(infraTok, {});
  assert.strictEqual(auditAfterPortSync.summary.switchPorts.needsRoleSyncCount, 0, 'Zero switch ports should need role sync after syncAll');
  const syncedPorts = infraBox.apiGetPortsBySwitch(infraTok, iSw.switchId, true);
  const syncedEth31 = syncedPorts.find(p => p.PORT_ID === pRawApjii.portId);
  const syncedEth32 = syncedPorts.find(p => p.PORT_ID === pRawMgmt.portId);
  assert.strictEqual(syncedEth31.PORT_ROLE, 'Uplink');
  assert.strictEqual(syncedEth31.INFRA_CATEGORY, 'IXP_PEERING');
  assert.ok(syncedEth31.UPLINK_TARGET.includes('[IXP / Peering]'));
  assert.strictEqual(syncedEth32.PORT_ROLE, 'Uplink');
  assert.strictEqual(syncedEth32.INFRA_CATEGORY, 'MANAGEMENT_OOB');
  assert.ok(syncedEth32.UPLINK_TARGET.includes('[Management / OOB]'));

  // Manual per-port override: classify Ethernet33 as CONTENT_CDN, then switch to CLIENT_SERVICE
  const ovCdn = infraBox.apiSetPortInfraCategory(infraTok, pRawUnclass.portId, 'CONTENT_CDN');
  assert.strictEqual(ovCdn.success, true);
  const p33Cdn = infraBox.apiGetPortsBySwitch(infraTok, iSw.switchId, true).find(p => p.PORT_ID === pRawUnclass.portId);
  assert.strictEqual(p33Cdn.PORT_ROLE, 'Uplink');
  assert.strictEqual(p33Cdn.INFRA_CATEGORY, 'CONTENT_CDN');
  assert.ok(p33Cdn.UPLINK_TARGET.includes('[Content / CDN]'));

  const ovClient = infraBox.apiSetPortInfraCategory(infraTok, pRawUnclass.portId, 'CLIENT_SERVICE');
  assert.strictEqual(ovClient.success, true);
  const p33Client = infraBox.apiGetPortsBySwitch(infraTok, iSw.switchId, true).find(p => p.PORT_ID === pRawUnclass.portId);
  assert.strictEqual(p33Client.PORT_ROLE, 'Client');
  const auditClientPort = infraBox.apiAuditNonCustomerInfra(infraTok, { category: 'CLIENT_SERVICE' });
  assert.ok(auditClientPort.switchClientPorts.some(p => p.portId === pRawUnclass.portId), 'Explicitly overridden Client port must appear in switchClientPorts');

  // Verify commercial customers and genuine switch client PT Pelanggan Nyata remain 100% Active!
  const activeAfter = infraBox.apiGetCustomers(infraTok, { pageSize: 100 }).items;
  assert.ok(activeAfter.some(c => c.CUSTOMER_ID === 'CUS-8599'), 'Paying ERP customer CUS-8599 must NOT be archived');
  assert.ok(activeAfter.some(c => c.CUSTOMER_ID === 'CUS-8598'), 'Hospitality Management customer CUS-8598 must NOT be archived');
  assert.ok(activeAfter.some(c => c.CUSTOMER_ID === 'CUS-8596'), 'Whitelisted customer CUS-8596 must NOT be archived');
  assert.ok(activeAfter.some(c => /Pelanggan Nyata/i.test(c.CUSTOMER_NAME)), 'Genuine client PT Pelanggan Nyata must remain Active');
  assert.ok(!activeAfter.some(c => legacyInfraSeeds.some(s => s.id === c.CUSTOMER_ID)), 'All 9 infra/artifact records must be gone from active MASTER_PELANGGAN');

  // Verify reclassified ports on SW-DEMO-CORE-01 are now Uplink with categorized UPLINK_TARGET (and Exit is Available!)
  const portsAfterReclass = infraBox.apiGetPortsBySwitch(infraTok, iSw.switchId, true);
  const pApjii = portsAfterReclass.find(p => p.PORT_NAME === 'Ethernet26');
  const pExit = portsAfterReclass.find(p => p.PORT_NAME === 'Ethernet22');
  assert.strictEqual(pApjii.PORT_ROLE, 'Uplink');
  assert.ok(pApjii.UPLINK_TARGET.includes('[IXP / Peering]'), 'APJII port must be labeled [IXP / Peering]');
  assert.strictEqual(pExit.ASSIGNMENT_STATUS, 'Available', 'CLI artifact Exit port must return to Available');

  // =========================================================================
  // 33. Global Universal Search (Ctrl+K), Auto Network Topology Map & Capacity Planning
  // =========================================================================
  console.log('Stage 33: Global Search (Ctrl+K), Network Topology Map (LLDP+LAG+IXP) & Capacity Planning...');
  const opsBox = createGasSandbox();
  const opsAuth = bootstrapSuperAdminForTest(opsBox);
  const opsTok = opsAuth.sessionToken;

  // Create Staff user with assigned-only scope for RBAC verification
  opsBox.apiSaveUser(opsTok, {
    name: 'Staff Terbatas Ops', email: 'staffops@company.local', password: 'StaffOpsPass123!',
    role: 'Staff', status: 'Active', permissionsObj: { scope: 'assigned' }
  });
  const staffOpsTok = opsBox.apiLogin('staffops@company.local', 'StaffOpsPass123!').sessionToken;

  // Setup 2 DCs, 2 Switches with LLDP bidirectional LAG + IXP + Transit + Saturated Switch
  const dcOpsA = opsBox.apiSaveDataCenter(opsTok, { dcCode: 'DC-OPS-A', dcName: 'Demo Facility North', location: 'Jakarta', status: 'Active' });
  const dcOpsB = opsBox.apiSaveDataCenter(opsTok, { dcCode: 'DC-OPS-B', dcName: 'Demo Facility South', location: 'Bandung', status: 'Active' });
  const rkOpsA = opsBox.apiSaveRack(opsTok, { dcId: dcOpsA.dcId, rackName: 'RACK-OPS-A1', status: 'Active' });
  const rkOpsB = opsBox.apiSaveRack(opsTok, { dcId: dcOpsB.dcId, rackName: 'RACK-OPS-B1', status: 'Active' });

  const swOpsA = opsBox.apiSaveSwitch(opsTok, {
    dcId: dcOpsA.dcId, rackId: rkOpsA.rackId, hostname: 'SW-OPS-CORE-A', vendor: 'Huawei', model: 'CE6881-48S6CQ',
    managementIp: '198.51.100.240', snmpCommunity: 'ops-ro', status: 'Active'
  });
  const swOpsB = opsBox.apiSaveSwitch(opsTok, {
    dcId: dcOpsB.dcId, rackId: rkOpsB.rackId, hostname: 'SW-OPS-DIST-B', vendor: 'Arista', model: 'DCS-7050S-52-R',
    managementIp: '198.51.100.241', snmpCommunity: 'ops-ro', status: 'Active'
  });

  // Ingest SNMP telemetry for both switches: 2x10G LAG inter-DC (merged bidirectional), 100G APJII IXP (92% saturated!), 10G Transit, and 4/4 ports busy on SW-OPS-DIST-B
  opsBox.apiIngestSnmpPollSnapshot_({
    switchId: swOpsA.switchId, sourceIp: '198.51.100.240', community: 'ops-ro',
    sysName: 'SW-OPS-CORE-A', sysDescr: 'Huawei CE6881',
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 10000, bondingGroup: 'Eth-Trunk1', ifAlias: 'TO-OPS-DIST-B', lldpNeighbor: 'SW-OPS-DIST-B (Ethernet1)', inBps: 4200000000, outBps: 2100000000, rxDbm: -4.2, txDbm: -2.1 },
      { ifIndex: '2', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000, bondingGroup: 'Eth-Trunk1', ifAlias: 'TO-OPS-DIST-B', lldpNeighbor: 'SW-OPS-DIST-B (Ethernet2)', inBps: 3800000000, outBps: 1900000000, rxDbm: -4.5, txDbm: -2.2 },
      { ifIndex: '3', portName: '100GE1/0/1', ifType: 6, operStatus: 1, speedMbps: 100000, ifAlias: 'APJII-IX-PEERING', inBps: 88000000000, outBps: 52000000000, rxDbm: -3.1, txDbm: -2.0 },
      { ifIndex: '4', portName: '10GE1/0/4', ifType: 6, operStatus: 'Down', speedMbps: 10000, ifAlias: 'TO-NTT-IP-TRANSIT' },
      { ifIndex: '5', portName: '10GE1/0/5', ifType: 6, operStatus: 'Up', speedMbps: 10000, ifAlias: 'CUST-LINK-GAMMA', macCount: 1, macList: [{ mac: 'AA:BB:CC:11:22:33', vlan: '310' }] }
    ],
    vlans: [{ vlanId: 310, vlanName: 'VLAN-GAMMA-310' }]
  }, 'SecretHook42!');

  opsBox.apiIngestSnmpPollSnapshot_({
    switchId: swOpsB.switchId, sourceIp: '198.51.100.241', community: 'ops-ro',
    sysName: 'SW-OPS-DIST-B', sysDescr: 'Arista EOS',
    ports: [
      { ifIndex: '1', portName: 'Ethernet1', ifType: 6, operStatus: 'Up', speedMbps: 10000, bondingGroup: 'Po1', ifAlias: 'TO-OPS-CORE-A', lldpNeighbor: 'SW-OPS-CORE-A (10GE1/0/1)', inBps: 2100000000, outBps: 4200000000 },
      { ifIndex: '2', portName: 'Ethernet2', ifType: 6, operStatus: 'Up', speedMbps: 10000, bondingGroup: 'Po1', ifAlias: 'TO-OPS-CORE-A', lldpNeighbor: 'SW-OPS-CORE-A (10GE1/0/2)', inBps: 1900000000, outBps: 3800000000 },
      { ifIndex: '3', portName: 'Ethernet3', ifType: 6, operStatus: 'Up', speedMbps: 10000, ifAlias: 'CLIENT-OPS-B1' },
      { ifIndex: '4', portName: 'Ethernet4', ifType: 6, operStatus: 'Up', speedMbps: 10000, ifAlias: 'CLIENT-OPS-B2' }
    ],
    vlans: []
  }, 'SecretHook42!');

  // Seed 2 customers (1 assigned to staffops, 1 unassigned), interconnection, and nearly-full IPAM /29 pool (7/6 used -> 100% + Zombie)
  const opsCustAllowed = opsBox.apiAddCustomer(opsTok, {
    customerName: 'PT Ops Alpha Assigned', companyName: 'PT Ops Alpha Assigned',
    customerType: 'Local Loop', status: 'Active', assignedStaff: 'staffops@company.local',
    phone: '081300009901', city: 'Bandung', ipAddress: '203.0.113.10',
    extendedFields: { SN_ONU: 'DEMO-ONU-9901', IP_ADDRESS: '203.0.113.10' }, skipConnectionCheck: true
  });
  const opsCustSecret = opsBox.apiAddCustomer(opsTok, {
    customerName: 'PT Ops Beta Restricted', companyName: 'PT Ops Beta Restricted',
    customerType: 'Enterprise', status: 'Active', assignedStaff: 'other@company.local',
    phone: '081300009902', city: 'Surabaya', ipAddress: '203.0.113.20', skipConnectionCheck: true
  });
  const opsCustChurn = opsBox.apiAddCustomer(opsTok, {
    customerName: 'PT Ops Churn Zombie', companyName: 'PT Ops Churn Zombie',
    customerType: 'Enterprise', status: 'Terminated', phone: '081300009903', skipConnectionCheck: true
  });

  const swAPorts = opsBox.apiGetPortsBySwitch(opsTok, swOpsA.switchId, true);
  const pGamma = swAPorts.find(p => p.PORT_NAME === '10GE1/0/5');
  opsBox.apiAddInterconnection(opsTok, {
    customerId: opsCustAllowed.customerId, dataCenterId: dcOpsA.dcId, rackId: rkOpsA.rackId,
    switchId: swOpsA.switchId, portId: pGamma.PORT_ID, vlanMode: 'Trunk', vlanId: '310', allowedVlans: '310', connectionStatus: 'Active'
  });

  const opsSub29 = opsBox.apiSaveIpamSubnet(opsTok, {
    cidr: '203.0.113.0/29', subnetName: 'Ops Saturated /29 Pool', vrf: 'Global Public', role: 'POP Pool', dcId: dcOpsA.dcId, ownerEntity: 'CIFO'
  });
  for (let h = 1; h <= 6; h++) {
    opsBox.apiSaveIpamAddress(opsTok, {
      ipAddress: '203.0.113.' + h, subnetId: opsSub29.subnetId, vrf: 'Global Public',
      customerId: h === 6 ? opsCustChurn.customerId : opsCustAllowed.customerId,
      status: 'Active', macAddress: h === 1 ? 'DE:AD:BE:EF:99:01' : ''
    });
  }

  // 33a. Test Global Search (Customer, SN ONU, MAC Colon/Hex Normalization, VLAN, IP, Switch + RBAC Masking)
  const gsMac = opsBox.apiGlobalSearch(opsTok, 'aabbcc112233');
  assert.ok(gsMac.items.some(it => it.type === 'port' && it.portId === pGamma.PORT_ID && it.subtitle.includes('AA:BB:CC:11:22:33')), 'Global search must match normalized MAC on live switch port telemetry');

  const gsMacDotted = opsBox.apiGlobalSearch(opsTok, 'dead.beef');
  assert.ok(gsMacDotted.items.some(it => it.type === 'ipam_address' && it.queryHint === '203.0.113.1'), 'Global search must match normalized MAC in IPAM addresses');

  const gsOnu = opsBox.apiGlobalSearch(opsTok, 'DEMO-ONU-9901');
  assert.ok(gsOnu.items.some(it => it.type === 'customer' && it.customerId === opsCustAllowed.customerId), 'Global search must match SN ONU');

  const gsAdminMgmt = opsBox.apiGlobalSearch(opsTok, '198.51.100.240');
  assert.ok(gsAdminMgmt.items.some(it => it.type === 'switch' && it.switchId === swOpsA.switchId), 'Super Admin must find switch by Management IP');

  // Restricted Staff MUST NOT see unassigned PT Ops Beta Restricted or search hidden Switch Management IP!
  const gsStaffCust = opsBox.apiGlobalSearch(staffOpsTok, 'Beta Restricted');
  assert.strictEqual(gsStaffCust.items.length, 0, 'Assigned-scope Staff must NOT see customers outside scope');
  const gsStaffMgmt = opsBox.apiGlobalSearch(staffOpsTok, '198.51.100.240');
  assert.strictEqual(gsStaffMgmt.items.some(it => it.type === 'switch'), false, 'Staff without sensitive:view_mgmt_ip must NOT match switches by hidden Management IP');

  // 33b. Test Automatic Network Topology Map (Bidirectional LLDP Merge, LAG Capacity, IXP & Transit)
  const topoRes = opsBox.apiGetNetworkTopology(opsTok, {});
  assert.ok(topoRes.summary.totalDataCenters >= 2 && topoRes.dataCenters.some(d => d.dcId === dcOpsA.dcId) && topoRes.dataCenters.some(d => d.dcId === dcOpsB.dcId));
  assert.ok(topoRes.summary.totalSwitches >= 2 && topoRes.nodes.some(n => n.switchId === swOpsA.switchId) && topoRes.nodes.some(n => n.switchId === swOpsB.switchId));
  assert.strictEqual(topoRes.summary.interDcLinks, 1, 'Bidirectional Eth-Trunk1 <-> Po1 LLDP pair must merge into 1 Inter-DC backbone link');
  assert.strictEqual(topoRes.summary.ixpLinks, 1, 'Must auto-map APJII IXP peering link');
  assert.strictEqual(topoRes.summary.transitLinks, 1, 'Must auto-map NTT IP Transit link');
  assert.ok(topoRes.externalNodes.some(e => e.label === 'APJII IXP') && topoRes.externalNodes.some(e => e.label === 'NTT'), 'External nodes must include APJII IXP and NTT');

  const interDcLink = topoRes.links.find(l => l.isInterDc);
  assert.ok(interDcLink && interDcLink.bidirectional === true && interDcLink.capacityMbps === 20000, 'Merged 2x10G LAG must report 20000 Mbps capacity');
  const apjiiLink = topoRes.links.find(l => l.category === 'IXP_PEERING');
  assert.ok(apjiiLink && apjiiLink.utilizationPct === 88 && apjiiLink.health === 'crit', '100G APJII port with 88 Gbps traffic must report 88% critical utilization');
  const nttLink = topoRes.links.find(l => l.category === 'UPSTREAM_TRANSIT');
  assert.ok(nttLink && nttLink.health === 'down', 'Down NTT IP Transit port must show health=down');

  // 33c. Test Capacity Planning & Early Warnings
  const capRes = opsBox.apiGetCapacityPlanning(opsTok, {});
  assert.ok(capRes.summary.criticalAlerts >= 3, 'Must trigger CRITICAL early warnings for saturated APJII link, Down NTT link, 100% full SW-OPS-DIST-B, and 100% full /29 IPAM pool');
  assert.ok(capRes.alerts.some(a => a.domain === 'SWITCH_PORTS' && a.switchId === swOpsB.switchId), 'SW-OPS-DIST-B (4/4 ports = 100%) must trigger SWITCH_PORTS capacity alert');
  assert.ok(capRes.alerts.some(a => a.domain === 'BANDWIDTH' && a.severity === 'CRITICAL'), '88% APJII link must trigger BANDWIDTH CRITICAL alert');
  assert.ok(capRes.alerts.some(a => a.domain === 'LINK_HEALTH' && a.severity === 'CRITICAL'), 'Down NTT Transit link must trigger LINK_HEALTH CRITICAL alert');
  assert.ok(capRes.alerts.some(a => a.domain === 'IPAM_EXHAUSTION' && a.subnetId === opsSub29.subnetId), '100% utilized /29 pool must trigger IPAM_EXHAUSTION alert');
  assert.ok(capRes.alerts.some(a => a.domain === 'IPAM_RECLAIM'), 'Terminated customer IP in pool must trigger IPAM_RECLAIM Zombie notice');

  // 33d. Test Enhanced Search By User / VLAN / Port + Similarity Recommendations + Port Allocation Enrichment
  // Add an adjacent VLAN Policy (312), a spare 10G port, and a Trunk range connection (301-320) to verify similarity + range matching
  opsBox.apiSaveVlanPolicy(opsTok, { switchId: swOpsA.switchId, vlanId: '312', vlanName: 'VLAN-ADJACENT-312', modeAllowed: 'Trunk', status: 'Active' });
  const pOpsSpare = opsBox.apiSavePort(opsTok, {
    switchId: swOpsA.switchId, portName: '10GE1/0/6', portType: '10G SFP+',
    operationalStatus: 'Up', assignmentPolicy: 'Dedicated', portRole: 'Client', notes: 'SPARE-10G-READY'
  });
  opsBox.apiSaveVlanPolicy(opsTok, { switchId: swOpsB.switchId, vlanId: '301', vlanName: 'VLAN-POOL-B', modeAllowed: 'Trunk', status: 'Active' });
  const swBPortsAll = opsBox.apiGetPortsBySwitch(opsTok, swOpsB.switchId, true);
  const pB3 = swBPortsAll.find(p => p.PORT_NAME === 'Ethernet3');
  assert.ok(pB3, 'Ethernet3 on SW-OPS-DIST-B must exist');
  opsBox.apiAddInterconnection(opsTok, {
    customerId: opsCustSecret.customerId, dataCenterId: dcOpsB.dcId, rackId: rkOpsB.rackId,
    switchId: swOpsB.switchId, portId: pB3.PORT_ID, vlanMode: 'Trunk', vlanId: '315', allowedVlans: '301-320', connectionStatus: 'Active'
  });

  // Check PortService allocation enrichment for Admin vs limited Staff
  const pGammaEnrichedAdmin = opsBox.apiGetPortsBySwitch(opsTok, swOpsA.switchId, true).find(p => p.PORT_ID === pGamma.PORT_ID);
  assert.ok(pGammaEnrichedAdmin.ACTIVE_ALLOCATIONS.some(a => a.customerId === opsCustAllowed.customerId && a.vlanMode === 'Trunk' && a.allowedVlans === '310'));
  const pB3EnrichedStaff = opsBox.apiGetPortsBySwitch(staffOpsTok, swOpsB.switchId, true).find(p => p.PORT_ID === pB3.PORT_ID);
  assert.ok(pB3EnrichedStaff && pB3EnrichedStaff.ACTIVE_ALLOCATIONS.every(a => a.customerId === '' && !a.customerName.includes('Beta Restricted')), 'Staff must not see restricted customer metadata in port allocations');

  // 1) Search By User (exact + typo similarity) -> returns full Switch / Port / VLAN / Status details
  const gsUserExact = opsBox.apiGlobalSearch(opsTok, 'Ops Alpha Assigned', { mode: 'user' });
  const custItemAlpha = gsUserExact.items.find(it => it.type === 'customer' && it.customerId === opsCustAllowed.customerId);
  assert.ok(custItemAlpha && custItemAlpha.details && Array.isArray(custItemAlpha.details.bindings) && custItemAlpha.details.bindings.length >= 1);
  assert.strictEqual(custItemAlpha.details.bindings[0].switchHostname, 'SW-OPS-CORE-A');
  assert.strictEqual(custItemAlpha.details.bindings[0].portName, '10GE1/0/5');

  const gsUserFuzzy = opsBox.apiGlobalSearch(opsTok, 'Alpha Asigned', { mode: 'user' });
  assert.ok(
    gsUserFuzzy.items.some(it => it.customerId === opsCustAllowed.customerId) ||
    gsUserFuzzy.similarity.some(s => s.customerId === opsCustAllowed.customerId),
    'Typo/fuzzy query must still recover client via text similarity'
  );

  // 2) Search By VLAN inside Trunk range (315 inside "301-320") -> finds pB3 + neighbor VLANs + free VLAN candidates
  const gsVlanRange = opsBox.apiGlobalSearch(opsTok, 'vlan 315', { mode: 'vlan' });
  assert.strictEqual(gsVlanRange.intentMode, 'vlan');
  assert.ok(gsVlanRange.items.some(it => it.type === 'port' && it.portId === pB3.PORT_ID), 'VLAN search must expand Trunk ranges like 301-320');
  assert.ok(gsVlanRange.similarity.some(s => s.kind === 'vlan_neighbor'), 'VLAN search must suggest nearby configured VLANs');
  assert.ok(gsVlanRange.similarity.some(s => s.kind === 'vlan_free_candidate'), 'VLAN search must suggest closest unused VLAN candidates');

  // 3) Search By Port -> finds exact port + details + LAG siblings + cross-vendor index equivalents + spare ports
  const gsByPort = opsBox.apiGlobalSearch(opsTok, '10GE1/0/1', { mode: 'port' });
  const port1Hit = gsByPort.items.find(it => it.type === 'port' && it.details && it.details.portName === '10GE1/0/1');
  assert.ok(port1Hit && port1Hit.details.bondingGroup === 'Eth-Trunk1' && port1Hit.details.switchHostname === 'SW-OPS-CORE-A');
  assert.ok(gsByPort.items.some(it => it.type === 'port' && it.details && it.details.switchHostname === 'SW-OPS-DIST-B' && it.details.portName === 'Ethernet1'), 'Port search must surface direct LLDP peer port in results');
  assert.ok(gsByPort.similarity.some(s => s.kind === 'port_lag_member' && s.title.includes('10GE1/0/2')), 'Port search must recommend sibling LAG member');
  assert.ok(gsByPort.similarity.some(s => s.kind === 'port_spare_same_speed' && s.portId === pOpsSpare.portId), 'Port search must recommend empty spare port with matching speed');

  const gsByPort4 = opsBox.apiGlobalSearch(opsTok, '10GE1/0/4', { mode: 'port' });
  assert.ok(gsByPort4.similarity.some(s => s.kind === 'port_equivalent' && s.title.includes('SW-OPS-DIST-B') && s.title.includes('Ethernet4')), 'Port search must recommend cross-vendor index equivalent port');

  // 4) Restricted Staff searching by VLAN 315 or fuzzy Beta must NEVER leak Beta Restricted!
  const gsStaffVlan315 = opsBox.apiGlobalSearch(staffOpsTok, '315', { mode: 'vlan' });
  assert.ok(gsStaffVlan315.items.every(it => !JSON.stringify(it).includes('Beta Restricted')), 'Restricted customer must never leak inside port/connection details');
  const gsStaffFuzzyBeta = opsBox.apiGlobalSearch(staffOpsTok, 'Beta Restrik', { mode: 'user' });
  assert.ok(!gsStaffFuzzyBeta.similarity.some(s => JSON.stringify(s).includes('Beta Restricted')), 'Fuzzy similarity must strictly obey customer RBAC scope');

  // 5) Verify Port Uptime propagation through SNMP Poll Snapshot -> Inventory Overview -> Live Poll Fallback
  const expectedChangeIso = new Date(Date.now() - 7200 * 1000).toISOString();
  opsBox.apiIngestSnmpPollSnapshot_({
    switchId: swOpsA.switchId, sourceIp: '198.51.100.240', community: 'ops-ro',
    ports: [{ ifIndex: '5', portName: '10GE1/0/5', ifType: 6, operStatus: 'Up', speedMbps: 10000, lastChangeAt: expectedChangeIso }],
    vlans: [{ vlanId: 310, vlanName: 'VLAN-GAMMA-310' }]
  }, 'SecretHook42!');
  const invUptimeCheck = opsBox.apiGetInventoryOverview(opsTok);
  const pGammaInv = invUptimeCheck.ports.find(p => p.PORT_ID === pGamma.PORT_ID);
  assert.ok(pGammaInv && pGammaInv.SNMP_METRICS && pGammaInv.SNMP_METRICS.lastChangeAt === expectedChangeIso, 'Inventory port SNMP_METRICS must include lastChangeAt');
  const liveUptimeRes = opsBox.apiPollPortLiveTraffic(opsTok, swOpsA.switchId, pGamma.PORT_ID);
  assert.strictEqual(liveUptimeRes.lastChangeAt, expectedChangeIso);
  assert.ok(liveUptimeRes.portUptimeSeconds >= 7190 && liveUptimeRes.portUptimeSeconds <= 7300, 'apiPollPortLiveTraffic must compute portUptimeSeconds from lastChangeAt');

  console.log('Stage 34: Router Gateway SNMP (MikroTik) & Live Ping/Router IP Availability Verification...');
  const rtBox = createGasSandbox();
  const rtAuth = bootstrapSuperAdminForTest(rtBox);
  const rtTok = rtAuth.sessionToken;

  rtBox.apiSaveUser(rtTok, {
    name: 'IPAM Viewer Staff', email: 'ipamviewer@company.local', password: 'ViewerPass123!',
    role: 'Staff', status: 'Active',
    permissionsObj: { 'ipam:view': true, 'ipam:manage': false, 'sensitive:view_mgmt_ip': false }
  });
  const rtViewTok = rtBox.apiLogin('ipamviewer@company.local', 'ViewerPass123!').sessionToken;

  const rtDc = rtBox.apiSaveDataCenter(rtTok, { dcCode: 'DC-RT-01', dcName: 'Demo Core POP', location: 'Bandung', status: 'Active' });
  const rtParent = rtBox.apiSaveIpamSubnet(rtTok, {
    cidr: '203.0.113.0/24', subnetName: 'Public Pool Core', vrf: 'Global Public',
    role: 'POP Pool', dcId: rtDc.dcId, gateway: '203.0.113.1'
  });
  assert.strictEqual(rtParent.success, true);

  const rtChildBusy = rtBox.apiSaveIpamSubnet(rtTok, {
    cidr: '203.0.113.16/29', subnetName: 'Client Block Busy', vrf: 'Global Public',
    role: 'Customer Assignment', status: 'Active', dcId: rtDc.dcId
  });
  assert.strictEqual(rtChildBusy.success, true);

  const rtAddrBusy = rtBox.apiSaveIpamAddress(rtTok, {
    ipAddress: '203.0.113.10', vrf: 'Global Public', status: 'Assigned',
    rawClientName: 'PT Demo Link Nusantara', assignmentType: 'Customer Public'
  });
  assert.strictEqual(rtAddrBusy.success, true);

  // Validation guards for apiSaveIpamRouter
  assert.throws(() => rtBox.apiSaveIpamRouter(rtTok, { name: '', managementIp: '198.51.100.1', snmpCommunity: 'demo-ro' }), /wajib diisi/);
  assert.throws(() => rtBox.apiSaveIpamRouter(rtTok, { name: 'RT-BAD-IP', managementIp: '999.999.1.1', snmpCommunity: 'demo-ro' }), /tidak valid/);
  assert.throws(() => rtBox.apiSaveIpamRouter(rtTok, { name: 'RT-NO-COMM', managementIp: '198.51.100.2', snmpEnabled: true }), /SNMP Community/);
  assert.throws(() => rtBox.apiSaveIpamRouter(rtViewTok, { name: 'RT-UNAUTH', managementIp: '198.51.100.3', snmpCommunity: 'demo-ro' }), /Akses ditolak|Forbidden|izin/i);

  const rSaved = rtBox.apiSaveIpamRouter(rtTok, {
    name: 'RT-CORE-DEMO-01',
    vendor: 'MikroTik',
    model: 'CCR2116-12G-4S+',
    managementIp: '198.51.100.1',
    snmpVersion: 'v2c',
    snmpCommunity: 'demo-ro-secret',
    role: 'Core / Gateway',
    dcId: rtDc.dcId,
    regionCode: 'BDG',
    vrf: 'Global Public'
  });
  assert.strictEqual(rSaved.success, true);
  assert.strictEqual(rSaved.router.managementIp, '198.51.100.1');
  assert.strictEqual(rSaved.router.hasCommunity, true);
  assert.strictEqual(rSaved.router.snmpCommunity, undefined);
  assert.throws(() => rtBox.apiSaveIpamRouter(rtTok, {
    name: 'RT-CORE-DEMO-01', managementIp: '198.51.100.99', snmpCommunity: 'demo-ro'
  }), /sudah terdaftar/);

  // Ingest MikroTik Router Gateway SNMP snapshot & check ARP enrichment + connectedSubnets inIpam flags
  const rIngest = rtBox.apiIngestRouterGatewaySnapshot_({
    routerId: rSaved.routerId,
    sourceIp: '198.51.100.1',
    snmpStatus: 'connected',
    vendor: 'MikroTik',
    model: 'CCR2116-12G-4S+',
    sysName: 'RT-CORE-DEMO-01',
    sysDescr: 'RouterOS CCR2116-12G-4S+',
    softwareId: 'AB12-CD34',
    uptimeSeconds: 123456,
    interfaceIpCount: 2,
    arpCount: 1,
    routeCount: 14,
    connectedSubnets: [
      { cidr: '203.0.113.0/24', interfaceName: 'sfp-sfpplus1', gatewayIp: '203.0.113.1' },
      { cidr: '198.51.100.64/28', interfaceName: 'vlan-210', gatewayIp: '198.51.100.65' }
    ],
    arpEntries: [
      { ip: '203.0.113.10', mac: 'aa:bb:cc:44:55:66', interfaceName: 'sfp-sfpplus1' }
    ]
  }, 'SecretHook42!');
  assert.strictEqual(rIngest.success, true);
  assert.strictEqual(rIngest.updatedAddresses, 1);

  const rtOvAdmin = rtBox.apiGetIpamOverview(rtTok, { subnetId: rtParent.subnetId });
  assert.ok(rtOvAdmin.routerOptions.some(opt => opt.HOSTNAME === 'RT-CORE-DEMO-01'), 'Router Gateway must appear in IPAM routerOptions');
  const enrichedAddr = rtOvAdmin.addresses.find(a => a.IP_ADDRESS === '203.0.113.10');
  assert.ok(enrichedAddr && enrichedAddr.LIVE_STATUS === 'Online' && enrichedAddr.MAC_ADDRESS === 'AA:BB:CC:44:55:66' && enrichedAddr.GATEWAY_ROUTER === 'RT-CORE-DEMO-01');

  const rtListAdmin = rtBox.apiGetIpamRouters(rtTok);
  assert.strictEqual(rtListAdmin.summary.connected, 1);
  assert.strictEqual(rtListAdmin.summary.totalArpEntries, 1);
  assert.strictEqual(rtListAdmin.summary.totalRoutes, 14);
  assert.strictEqual(rtListAdmin.routers[0].telemetry.softwareId, 'AB12-CD34');
  assert.strictEqual(rtListAdmin.routers[0].telemetry.connectedSubnets[0].inIpam, true);
  assert.strictEqual(rtListAdmin.routers[0].telemetry.connectedSubnets[1].inIpam, false);

  const rtListViewer = rtBox.apiGetIpamRouters(rtViewTok);
  assert.strictEqual(rtListViewer.routers[0].managementIp, 'Restricted');
  assert.strictEqual(rtListViewer.routers[0].snmpCommunity, undefined);

  // Live candidate verifier (GAS DB fallback mode): /29 free vs /32 free under /24 pool vs overlapping conflicts
  const verifRes = rtBox.apiVerifyIpamCandidatesLive(rtViewTok, {
    vrf: 'Global Public',
    cidrs: ['203.0.113.24/29', '203.0.113.30/32', '203.0.113.8/29', '203.0.113.16/30']
  });
  assert.strictEqual(verifRes.success, true);
  const byCidr = {};
  verifRes.results.forEach(r => { byCidr[r.cidr] = r; });
  assert.strictEqual(byCidr['203.0.113.24/29'].verdict, 'DB_ONLY_FREE');
  assert.strictEqual(byCidr['203.0.113.24/29'].verifiedClean, true);
  assert.strictEqual(byCidr['203.0.113.30/32'].verdict, 'DB_ONLY_FREE', 'Parent /24 POP Pool must NOT trigger false conflict on /32 candidate');
  assert.strictEqual(byCidr['203.0.113.8/29'].verdict, 'DB_CONFLICT');
  assert.strictEqual(byCidr['203.0.113.16/30'].verdict, 'DB_CONFLICT', 'Overlapping active /29 child block must flag /30 conflict');

  // Cleanup delete + RBAC guard
  assert.throws(() => rtBox.apiDeleteIpamRouter(rtViewTok, rSaved.routerId), /Akses ditolak|Forbidden|izin/i);
  const delRt = rtBox.apiDeleteIpamRouter(rtTok, rSaved.routerId);
  assert.strictEqual(delRt.success, true);
  assert.strictEqual(rtBox.apiGetIpamRouters(rtTok).routers.length, 0);

  // =========================================================================
  // 35. Stale Switch Description (ifAlias) Sync Fix + Global VLAN Database (2-4094)
  // =========================================================================
  console.log('Stage 35: SNMP ifAlias Sync Regression & Global VLAN Database (2-4094) Verification...');
  const vlanBox = createGasSandbox();
  const vlanAuth = bootstrapSuperAdminForTest(vlanBox);
  const vlanTok = vlanAuth.sessionToken;

  vlanBox.apiSaveSystemSettings(vlanTok, [
    { key: 'SNMP_TRAP_WEBHOOK_SECRET', value: 'SecretHook42!' },
    { key: 'RESERVED_VLANS', value: '1,1002-1005' }
  ]);
  vlanBox.apiSaveUser(vlanTok, {
    name: 'Staff NOC VLAN', email: 'staffvlan@company.local', password: 'StaffVlanPass123!',
    role: 'Staff', status: 'Active'
  });
  vlanBox.apiSaveUser(vlanTok, {
    name: 'Viewer VLAN', email: 'viewervlan@company.local', password: 'ViewerVlanPass123!',
    role: 'Viewer', status: 'Active'
  });
  const staffVlanTok = vlanBox.apiLogin('staffvlan@company.local', 'StaffVlanPass123!').sessionToken;
  const viewVlanTok = vlanBox.apiLogin('viewervlan@company.local', 'ViewerVlanPass123!').sessionToken;

  const dcVlan = vlanBox.apiSaveDataCenter(vlanTok, { dcCode: 'DC-VLN-01', dcName: 'Jakarta POP VLAN', location: 'Jakarta', status: 'Active' });
  const rkVlan = vlanBox.apiSaveRack(vlanTok, { dcId: dcVlan.dcId, rackName: 'RACK-VLN-01', status: 'Active' });
  const swEdge = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: dcVlan.dcId, rackId: rkVlan.rackId, hostname: 'SW-VLN-EDGE-01', vendor: 'Huawei', model: 'CE6881-48S6CQ',
    managementIp: '198.51.100.210', snmpCommunity: 'vln-ro', status: 'Active'
  });
  const swUp = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: dcVlan.dcId, rackId: rkVlan.rackId, hostname: 'SW-VLN-UP-02', vendor: 'Cisco', model: 'N9K-C93180YC-FX',
    managementIp: '198.51.100.211', snmpCommunity: 'vln-ro', status: 'Active'
  });

  // 35a. Port description (ifAlias) change & clear regression on existing port
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [{
      ifIndex: '5', portName: '10GE1/0/5', ifType: 6, operStatus: 'Up', speedMbps: 10000,
      ifAlias: 'PT-LAMA-CORP', pvid: 3061, vlanMode: 'Access', vlanSummary: 'Access 3061', allowedVlans: [3061]
    }],
    vlans: [{ vlanId: 3061, vlanName: 'VLAN-LAMA' }]
  }, 'SecretHook42!');

  let invPorts = vlanBox.apiGetInventoryOverview(vlanTok).ports;
  let p5 = invPorts.find(p => p.SWITCH_ID === swEdge.switchId && p.PORT_NAME === '10GE1/0/5');
  assert.ok(p5 && p5.NOTES.includes('PT-LAMA-CORP'), 'Initial poll must store ifAlias in port NOTES');
  assert.strictEqual(p5.SNMP_METRICS.ifAlias, 'PT-LAMA-CORP');

  // Reconfigure SAME existing port with NEW ifAlias (plug/setup new client on already-populated port)
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [{
      ifIndex: '5', portName: '10GE1/0/5', ifType: 6, operStatus: 'Up', speedMbps: 10000,
      ifAlias: 'PT-BARU-MEDIA', pvid: 3062, vlanMode: 'Access', vlanSummary: 'Access 3062', allowedVlans: [3062]
    }],
    vlans: [{ vlanId: 3062, vlanName: 'VLAN-BARU' }]
  }, 'SecretHook42!');

  invPorts = vlanBox.apiGetInventoryOverview(vlanTok).ports;
  p5 = invPorts.find(p => p.SWITCH_ID === swEdge.switchId && p.PORT_NAME === '10GE1/0/5');
  assert.ok(p5.NOTES.includes('PT-BARU-MEDIA') && !p5.NOTES.includes('PT-LAMA-CORP'), 'Changed ifAlias must replace stale NOTES even on non-empty port');
  assert.strictEqual(p5.SNMP_METRICS.ifAlias, 'PT-BARU-MEDIA');
  const liveP5 = vlanBox.apiPollPortLiveTraffic(vlanTok, swEdge.switchId, p5.PORT_ID);
  assert.strictEqual(liveP5.ifAlias, 'PT-BARU-MEDIA');

  // Clear ifAlias when port becomes empty
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [{
      ifIndex: '5', portName: '10GE1/0/5', ifType: 6, operStatus: 'Down', speedMbps: 10000,
      ifAlias: '', pvid: 1, vlanMode: 'Access', vlanSummary: '', allowedVlans: []
    }],
    vlans: []
  }, 'SecretHook42!');
  invPorts = vlanBox.apiGetInventoryOverview(vlanTok).ports;
  p5 = invPorts.find(p => p.SWITCH_ID === swEdge.switchId && p.PORT_NAME === '10GE1/0/5');
  assert.ok(!p5.NOTES.includes('PT-BARU-MEDIA'), 'Cleared ifAlias must remove stale previous alias from NOTES');
  assert.strictEqual(p5.SNMP_METRICS.ifAlias, '');

  // 35b. Global VLAN Database (2-4094), Uplink carry trunk handling, conflict & zombie detection
  const cVlan1 = vlanBox.apiAddCustomer(vlanTok, {
    customerName: 'PT Pass Internet Indonesia', companyName: 'PT Pass Internet Indonesia',
    customerType: 'Local Loop', status: 'Active', phone: '081200001111', skipConnectionCheck: true
  });
  const cVlan2 = vlanBox.apiAddCustomer(vlanTok, {
    customerName: 'PT Prima Solusi Digital', companyName: 'PT Prima Solusi Digital',
    customerType: 'Enterprise', status: 'Active', phone: '081200002222', skipConnectionCheck: true
  });
  const cVlanZombie = vlanBox.apiAddCustomer(vlanTok, {
    customerName: 'PT Mantan Klien Abadi', companyName: 'PT Mantan Klien Abadi',
    customerType: 'Enterprise', status: 'Terminated', phone: '081200003333', skipConnectionCheck: true
  });

  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [
      {
        ifIndex: '1', portName: '10GE1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'PASS INTERNET INDONESIA', vlanMode: 'Trunk', vlanSummary: 'Trunk 499, 810-812',
        allowedVlans: [499, 810, 811, 812], taggedVlans: [499, 810, 811, 812], macCount: 4
      },
      {
        ifIndex: '2', portName: '10GE1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'MANTAN KLIEN ABADI', vlanMode: 'Access', pvid: 777, vlanSummary: 'Access 777', allowedVlans: [777], macCount: 1
      },
      {
        ifIndex: '3', portName: '10GE1/0/3', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'NEW-UNMAPPED-CORP', vlanMode: 'Access', pvid: 888, vlanSummary: 'Access 888', allowedVlans: [888], macCount: 2
      },
      {
        ifIndex: '4', portName: '100GE1/0/4', ifType: 6, operStatus: 'Up', speedMbps: 100000,
        ifAlias: 'TO-SW-VLN-UP-02-UPLINK', portRole: 'Uplink', vlanMode: 'Trunk', vlanSummary: 'Trunk 2-4094', allowedVlans: []
      },
      {
        ifIndex: '10', portName: '10GE1/0/10', ifType: 6, operStatus: 'Down', speedMbps: 10000,
        ifAlias: '', vlanMode: 'Access', vlanSummary: '', allowedVlans: []
      },
      {
        ifIndex: '11', portName: '10GE1/0/11', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: '', vlanMode: 'Access', vlanSummary: '', allowedVlans: []
      }
    ],
    vlans: [
      { vlanId: 499, vlanName: 'VLAN-PASS-499' },
      { vlanId: 777, vlanName: 'VLAN-MANTAN' },
      { vlanId: 888, vlanName: 'VLAN-UNMAPPED' }
    ]
  }, 'SecretHook42!');

  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swUp.switchId, sourceIp: '198.51.100.211', community: 'vln-ro',
    ports: [
      {
        ifIndex: '1', portName: 'TenGigabitEthernet1/0/1', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'PRIMA SOLUSI DIGITAL', vlanMode: 'Access', pvid: 555, vlanSummary: 'Access 555', allowedVlans: [555]
      },
      {
        ifIndex: '2', portName: 'TenGigabitEthernet1/0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'PASS INTERNET INDONESIA', vlanMode: 'Access', pvid: 555, vlanSummary: 'Access 555', allowedVlans: [555]
      }
    ],
    vlans: [
      { vlanId: 555, vlanName: 'VLAN-CONFLICT-555' },
      { vlanId: 999, vlanName: 'VLAN-IDLE-CLIENT' }
    ]
  }, 'SecretHook42!');

  const vOv = vlanBox.apiGetVlanDatabaseOverview(vlanTok, {});
  assert.strictEqual(vOv.kpis.totalPool, 4093);
  assert.ok(vOv.kpis.availableCount > 4000, 'Bulk Uplink Trunk 2-4094 must NOT exhaust available pool');

  const d811 = vlanBox.apiGetVlanDetail(vlanTok, 811);
  assert.strictEqual(d811.status, 'CLIENT_USED');
  assert.strictEqual(d811.clients[0].customerId, cVlan1.customerId);

  const d555 = vlanBox.apiGetVlanDetail(vlanTok, 555);
  assert.strictEqual(d555.status, 'CONFLICT', 'Two distinct clients using VLAN 555 on different switches must raise global CONFLICT');

  const d777 = vlanBox.apiGetVlanDetail(vlanTok, 777);
  assert.strictEqual(d777.status, 'ZOMBIE', 'Terminated customer on switch port must flag ZOMBIE VLAN');

  const d888 = vlanBox.apiGetVlanDetail(vlanTok, 888);
  assert.strictEqual(d888.status, 'UNMATCHED_SWITCH');

  const d999 = vlanBox.apiGetVlanDetail(vlanTok, 999);
  assert.strictEqual(d999.status, 'IDLE_SWITCH');

  const d1002 = vlanBox.apiGetVlanDetail(vlanTok, 1002);
  assert.strictEqual(d1002.status, 'RESERVED');

  const d300 = vlanBox.apiGetVlanDetail(vlanTok, 300);
  assert.strictEqual(d300.status, 'AVAILABLE');
  assert.strictEqual(d300.isGloballyFree, true);
  assert.ok(d300.carryUplinkCount >= 1, 'Bulk Uplink 2-4094 must still be recorded in carryUplinkCount');

  // 35c. Global Free VLAN Finder + Booking + Interconnection Guard + Real-time Auto-Activation
  const freeSingle = vlanBox.apiFindAvailableVlans(vlanTok, { rangeStart: 776, rangeEnd: 780, count: 3, contiguous: false });
  assert.strictEqual(JSON.stringify(freeSingle.candidates.slice(0, 3)), JSON.stringify([776, 778, 779]));

  assert.throws(() => vlanBox.apiSaveVlanBooking(vlanTok, { vlanSpec: '811', customerId: cVlan2.customerId }), /tidak tersedia/i);
  assert.throws(() => vlanBox.apiSaveVlanBooking(vlanTok, { vlanSpec: '1002', customerId: cVlan2.customerId }), /tidak tersedia/i);
  assert.throws(() => vlanBox.apiSaveVlanBooking(viewVlanTok, { vlanSpec: '2500', customerId: cVlan2.customerId }), /Akses ditolak|Forbidden|izin/i);

  const bkRes = vlanBox.apiSaveVlanBooking(staffVlanTok, {
    vlanSpec: '2500',
    customerId: cVlan2.customerId,
    targetSwitchId: swEdge.switchId,
    vlanMode: 'Access',
    ticketNo: 'WO-VLAN-2500',
    notes: 'Request custom client'
  });
  assert.strictEqual(bkRes.success, true);
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 2500).status, 'BOOKED');
  assert.throws(() => vlanBox.apiSaveVlanBooking(vlanTok, { vlanSpec: '2500', customerId: cVlan1.customerId }), /tidak tersedia/i);

  // Connecting ANOTHER customer with booked VLAN 2500 must be blocked
  const p11Edge = vlanBox.apiGetPortsBySwitch(vlanTok, swEdge.switchId, true).find(p => p.PORT_NAME === '10GE1/0/11');
  assert.throws(() => vlanBox.apiAddInterconnection(vlanTok, {
    customerId: cVlan1.customerId,
    dataCenterId: dcVlan.dcId,
    rackId: rkVlan.rackId,
    switchId: swEdge.switchId,
    portId: p11Edge.PORT_ID,
    vlanMode: 'Access',
    vlanId: '2500'
  }), /sedang dibooking|Booked/i);

  // Switch SNMP detects newly plugged client port carrying VLAN 2500 -> Booking auto-flips Booked -> Activated!
  const pollActivate = vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [{
      ifIndex: '10', portName: '10GE1/0/10', ifType: 6, operStatus: 'Up', speedMbps: 10000,
      ifAlias: 'PRIMA SOLUSI DIGITAL', pvid: 2500, vlanMode: 'Access', vlanSummary: 'Access 2500', allowedVlans: [2500]
    }],
    vlans: [{ vlanId: 2500, vlanName: 'VLAN-PRIMA-2500' }]
  }, 'SecretHook42!');
  assert.strictEqual(pollActivate.success, true);

  const ovAfterAct = vlanBox.apiGetVlanDatabaseOverview(vlanTok, {});
  const bkActivated = ovAfterAct.bookings.find(b => Number(b.vlanId) === 2500);
  assert.ok(bkActivated && bkActivated.status === 'Activated' && bkActivated.activatedPortName === '10GE1/0/10', 'SNMP poll must auto-activate Booked VLAN in real time');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 2500).status, 'CLIENT_USED');

  // 35d. Regional L2 Domain Partitioning (Jakarta vs Bandung vs Tasikmalaya) + Strict VLAN ALL / Default Names / Metro Transport Exclusions
  const dcBdgVlan = vlanBox.apiSaveDataCenter(vlanTok, { dcCode: 'DC-BBU-VLN', dcName: 'Neucentrix Bandung POP', location: 'Jl. Lembong, Bandung', status: 'Active' });
  const rkBdgVlan = vlanBox.apiSaveRack(vlanTok, { dcId: dcBdgVlan.dcId, rackName: 'RACK-BDG-01', status: 'Active' });
  const swBdgVlan = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: dcBdgVlan.dcId, rackId: rkBdgVlan.rackId, hostname: 'SW-BBU-BDG-01', vendor: 'Ruijie', model: 'RG-S6220',
    managementIp: '198.51.100.212', snmpCommunity: 'vln-ro', status: 'Active'
  });
  const dcTsmVlan = vlanBox.apiSaveDataCenter(vlanTok, { dcCode: 'DC-TSM-VLN', dcName: 'POP Tasikmalaya', location: 'Tasikmalaya', status: 'Active' });
  const rkTsmVlan = vlanBox.apiSaveRack(vlanTok, { dcId: dcTsmVlan.dcId, rackName: 'RACK-TSM-01', status: 'Active' });

  // Inject:
  // 1) Bandung switch using VLAN 811 for Client 2 (same VLAN 811 used in Jakarta for Client 1 -> MUST NOT conflict!)
  // 2) Port with VLAN ALL + pvid 333 -> 333 and all 2..4094 MUST stay AVAILABLE!
  // 3) Regional city trunk "Ciamis 100G" Trunk 401-478 (78 VLANs) -> MUST NOT trigger conflict or exhaust 401..478!
  // 4) Metro / carrier trunks ("Telkom Cndc", "Cyber To Metro-E", "IDC<>Cyber", "BGP-AIRDI") -> MUST NOT trigger client usage/conflict!
  // 5) Empty Down port with pvid 444 & no alias -> VLAN 444 MUST stay AVAILABLE!
  // 6) Auto-generated default VLAN names ("VLAN-16", "VLAN-101", "default") -> MUST stay AVAILABLE (NOT IDLE_SWITCH)!
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swBdgVlan.switchId, sourceIp: '198.51.100.212', community: 'vln-ro',
    ports: [
      {
        ifIndex: '1', portName: 'Te0/1', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'PRIMA SOLUSI DIGITAL', pvid: 811, vlanMode: 'Access', vlanSummary: 'Access 811', allowedVlans: [811]
      },
      {
        ifIndex: '2', portName: 'Te0/2', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'PORT-VLAN-ALL-TEST', pvid: 333, isBulkVlanAll: true, vlanMode: 'Trunk', vlanSummary: 'Trunk VLAN ALL (2-4094)', allowedVlans: [333]
      },
      {
        ifIndex: '3', portName: 'Te0/3', ifType: 6, operStatus: 'Up', speedMbps: 100000,
        ifAlias: 'Ciamis 100G', vlanMode: 'Trunk', vlanSummary: 'Trunk 401-478', allowedVlans: []
      },
      {
        ifIndex: '4', portName: 'Te0/4', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'Telkom Cndc', vlanMode: 'Trunk', vlanSummary: 'Trunk 12,13,250', allowedVlans: [12, 13, 250]
      },
      {
        ifIndex: '5', portName: 'Te0/5', ifType: 6, operStatus: 'Down', speedMbps: 10000,
        ifAlias: '', pvid: 444, vlanMode: 'Access', vlanSummary: 'Access 444', allowedVlans: [444]
      }
    ],
    vlans: [
      { vlanId: 16, vlanName: 'VLAN-16' },
      { vlanId: 101, vlanName: 'VLAN-101' },
      { vlanId: 102, vlanName: 'default' }
    ]
  }, 'SecretHook42!');

  // Same carrier trunk VLAN 250 & Ciamis 401-478 also seen on Jakarta edge switch ("Cyber To Metro-E") -> STILL NOT client conflict!
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swEdge.switchId, sourceIp: '198.51.100.210', community: 'vln-ro',
    ports: [
      {
        ifIndex: '12', portName: '10GE1/0/12', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'Cyber To Metro-E', vlanMode: 'Trunk', vlanSummary: 'Trunk 12,13,250', allowedVlans: [12, 13, 250]
      },
      {
        ifIndex: '13', portName: '10GE1/0/13', ifType: 6, operStatus: 'Up', speedMbps: 10000,
        ifAlias: 'Ciamis Link 2', vlanMode: 'Trunk', vlanSummary: 'Trunk 401-478', allowedVlans: []
      }
    ],
    vlans: [{ vlanId: 16, vlanName: 'VLAN0016' }]
  }, 'SecretHook42!');

  const allOvAfterBdg = vlanBox.apiGetVlanDatabaseOverview(vlanTok, { domainKey: 'ALL' });
  assert.ok(allOvAfterBdg.domains.some(d => d.domainKey === 'JKT') && allOvAfterBdg.domains.some(d => d.domainKey === 'BDG'), 'Must auto-partition Jakarta & Bandung regions');

  // VLAN 811 used by Client 1 in JKT + Client 2 in BDG -> NOT CONFLICT in ALL view!
  const d811All = vlanBox.apiGetVlanDetail(vlanTok, 811, { domainKey: 'ALL' });
  assert.strictEqual(d811All.status, 'CLIENT_USED', 'Same VLAN in JKT & BDG must NOT trigger false CONFLICT');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 811, { domainKey: 'JKT' }).clients[0].customerId, cVlan1.customerId);
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 811, { domainKey: 'BDG' }).clients[0].customerId, cVlan2.customerId);
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 811, { domainKey: 'TSM' }).isFreeInDomain, true, 'VLAN 811 unused in TSM must remain free for Tasikmalaya');

  // Strict checks: VLAN ALL (333), Regional Ciamis Trunk (450), Carrier Trunks (12, 250), Down empty port (444), & Default switch names (16, 101, 102) MUST ALL be AVAILABLE!
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 333, { domainKey: 'BDG' }).isFreeInDomain, true, 'VLAN ALL port + PVID 333 must NOT mark 333 used');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 450, { domainKey: 'BDG' }).isFreeInDomain, true, 'Wide Ciamis 401-478 trunk must NOT exhaust 450');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 250, { domainKey: 'ALL' }).isFreeInDomain, true, 'Telkom Cndc & Cyber To Metro carrier trunks must NOT trigger client conflict on 250');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 444, { domainKey: 'BDG' }).isFreeInDomain, true, 'Empty Down port without description must NOT lock VLAN 444');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 16, { domainKey: 'ALL' }).isFreeInDomain, true, 'Default name VLAN-16 / VLAN0016 must stay AVAILABLE');
  assert.strictEqual(vlanBox.apiGetVlanDetail(vlanTok, 101, { domainKey: 'BDG' }).isFreeInDomain, true, 'Default name VLAN-101 must stay AVAILABLE');

  // Booking VLAN 2500 (used in JKT) MUST still be allowed independently in Bandung (BDG)!
  const bkBdg2500 = vlanBox.apiSaveVlanBooking(vlanTok, {
    vlanSpec: '2500',
    domainKey: 'BDG',
    customerId: cVlan1.customerId,
    targetSwitchId: swBdgVlan.switchId
  });
  assert.strictEqual(bkBdg2500.success, true, 'Booking VLAN 2500 in Bandung must succeed even when 2500 is used in Jakarta');

  // Cross-region Metro availability check (JKT,BDG): 811 busy in JKT/BDG -> unavailable; 333 free across both!
  assert.strictEqual(vlanBox.apiCheckExternalVlanAvailability_(vlanTok, { checkVlan: '811', domainKey: 'JKT,BDG' }).available, false);
  assert.strictEqual(vlanBox.apiCheckExternalVlanAvailability_(vlanTok, { checkVlan: '333', domainKey: 'JKT,BDG' }).available, true);

  // Domain mapping override API check
  const mapSaveRes = vlanBox.apiSaveVlanDomainMapping(vlanTok, {
    mappings: [{ dcId: dcTsmVlan.dcId, domainKey: 'BDG', domainLabel: 'Bandung' }]
  });
  assert.strictEqual(mapSaveRes.success, true);

  // RBAC & External API helpers
  assert.throws(() => vlanBox.apiSyncVlansFromAllSwitches(viewVlanTok), /Akses ditolak|Forbidden|izin/i);
  const staffSyncRes = vlanBox.apiSyncVlansFromAllSwitches(staffVlanTok);
  assert.strictEqual(staffSyncRes.success, true);
  const extOv = vlanBox.apiGetExternalVlanOverview_(vlanTok, {});
  assert.ok(extOv.summary && extOv.summary.totalPool === 4093);
  assert.strictEqual(vlanBox.apiCheckExternalVlanAvailability_(vlanTok, { checkVlan: '2500', domainKey: 'JKT' }).available, false);
  assert.strictEqual(vlanBox.apiCheckExternalVlanAvailability_(vlanTok, { checkVlan: '2501', domainKey: 'JKT' }).available, true);

  // 35c. Smart VLAN categorization: Management / OOB & Server Farm must NOT trigger false CONFLICT,
  // while multi-ERP client collision remains MULTI_CLIENT and formatDateTime regression guard passes.
  vlanBox.apiIngestSnmpPollSnapshot_({
    switchId: swBdgVlan.switchId, sourceIp: '198.51.100.215', community: 'vln-ro',
    vlans: [
      { vlanId: 99, vlanName: 'VLAN-MGMT-OLT' },
      { vlanId: 200, vlanName: 'SERVER-FARM-PVE' }
    ],
    ports: [
      { ifIndex: '31', portName: 'GE0/0/31', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'SW-AKSES-A', vlanMode: 'Access', pvid: 99, untaggedVlans: [99] },
      { ifIndex: '32', portName: 'GE0/0/32', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'OLT-GARUT-01', vlanMode: 'Access', pvid: 99, untaggedVlans: [99] },
      { ifIndex: '33', portName: 'GE0/0/33', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'PROXMOX-NODE-01', vlanMode: 'Access', pvid: 200, untaggedVlans: [200] },
      { ifIndex: '34', portName: 'GE0/0/34', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'PROXMOX-NODE-02', vlanMode: 'Access', pvid: 200, untaggedVlans: [200] },
      { ifIndex: '35', portName: 'GE0/0/35', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'UNLINKED-ALPHA', vlanMode: 'Access', pvid: 612, untaggedVlans: [612] },
      { ifIndex: '36', portName: 'GE0/0/36', ifType: 6, operStatus: 'Up', speedMbps: 1000, ifAlias: 'UNLINKED-BETA', vlanMode: 'Access', pvid: 612, untaggedVlans: [612] }
    ]
  }, 'SecretHook42!');
  const d99Mgmt = vlanBox.apiGetVlanDetail(vlanTok, 99, { domainKey: 'BDG' });
  assert.strictEqual(d99Mgmt.status, 'MGMT', 'Multi-port VLAN-MGMT-OLT must classify as MGMT, NOT CONFLICT');
  const d200Farm = vlanBox.apiGetVlanDetail(vlanTok, 200, { domainKey: 'BDG' });
  assert.strictEqual(d200Farm.status, 'SERVER_FARM', 'Multi-port SERVER-FARM-PVE must classify as SERVER_FARM, NOT CONFLICT');
  const d612Unm = vlanBox.apiGetVlanDetail(vlanTok, 612, { domainKey: 'BDG' });
  assert.strictEqual(d612Unm.status, 'CONFLICT', 'Unrelated unmatched labels must remain flagged for review');
  const ovMgmtCat = vlanBox.apiGetVlanDatabaseOverview(vlanTok, { domainKey: 'BDG', category: 'MGMT' });
  assert.ok(ovMgmtCat.items.some(it => it.vlanId === 99), 'Category filter MGMT must include VLAN 99');
  const ovFarmCat = vlanBox.apiGetVlanDatabaseOverview(vlanTok, { domainKey: 'BDG', category: 'SERVER_FARM' });
  assert.ok(ovFarmCat.items.some(it => it.vlanId === 200), 'Category filter SERVER_FARM must include VLAN 200');
  const ovRealConf = vlanBox.apiGetVlanDatabaseOverview(vlanTok, { domainKey: 'ALL', category: 'MULTI_CLIENT' });
  assert.ok(ovRealConf.items.some(it => it.vlanId === 555), 'Category filter MULTI_CLIENT must include VLAN 555');
  assert.ok(!ovRealConf.items.some(it => it.vlanId === 99 || it.vlanId === 200 || it.vlanId === 612), 'MULTI_CLIENT filter must exclude MGMT/SERVER_FARM/MULTI_PORT_UNMATCHED');
  const ovUnmConf = vlanBox.apiGetVlanDatabaseOverview(vlanTok, { domainKey: 'BDG', category: 'MULTI_PORT_UNMATCHED' });
  assert.ok(ovUnmConf.items.some(it => it.vlanId === 612), 'Category filter MULTI_PORT_UNMATCHED must include VLAN 612');
  const scriptsSrcForDt = fs.readFileSync(path.join(ROOT, 'src/frontend/Scripts.html'), 'utf8');
  assert.ok(/function\s+formatDateTime\s*\(/.test(scriptsSrcForDt), 'Scripts.html must define formatDateTime() to prevent VLAN DB & Maintenance tooltip crash');

  // =========================================================================
  // 36. Platform Hardening: Session Touch Throttle, Secret Settings Masking,
  //     Anti-Flapping Cooldown, Switch Maintenance Mode, Retention & VLAN Export
  // =========================================================================
  console.log('Stage 36: Hardening (Session Throttle, Secret Settings, Anti-Flap, Maintenance Mode, Retention & VLAN CSV)...');
  // 36a. Session touch throttle must avoid rewriting SESSION_ cache on consecutive reads
  let sessionPutCalls = 0;
  const origCacheSvc = vlanBox.CacheService.getScriptCache();
  const origPut = origCacheSvc.put.bind(origCacheSvc);
  vlanBox.CacheService.getScriptCache = () => Object.assign({}, origCacheSvc, {
    put: (k, v, ttl) => {
      if (String(k).startsWith('SESSION_')) sessionPutCalls++;
      return origPut(k, v, ttl);
    }
  });
  vlanBox.apiGetDashboardData(vlanTok);
  vlanBox.apiGetDashboardData(vlanTok);
  assert.strictEqual(sessionPutCalls, 0, 'Consecutive read RPCs within 10m window must NOT rewrite SESSION_ cache');

  // 36b. Secret settings masking, internal JSON exclusion & preserveIfEmpty
  vlanBox.apiSaveSystemSettings(vlanTok, [
    { key: 'SNMP_ALERT_TELEGRAM_TOKEN', value: '123456:ABC-REAL-SECRET-TOKEN' },
    { key: 'SNMP_ALERT_TELEGRAM_CHAT_ID', value: '-10099887766' },
    { key: 'SNMP_FLAP_COOLDOWN_SECONDS', value: '300' }
  ]);
  const adminSets = vlanBox.apiGetSystemSettings(vlanTok);
  assert.ok(!adminSets.some(s => s.SETTING_KEY === 'VLAN_BOOKINGS_JSON' || s.SETTING_KEY === 'VLAN_DOMAINS_JSON'), 'Internal JSON blobs must be hidden from System Settings UI');
  const tgRowAdmin = adminSets.find(s => s.SETTING_KEY === 'SNMP_ALERT_TELEGRAM_TOKEN');
  assert.ok(tgRowAdmin && tgRowAdmin.IS_SECRET === true && tgRowAdmin.HAS_VALUE === true && tgRowAdmin.SETTING_VALUE === '', 'Secret token value must never be returned plaintext to UI');
  const viewerSets = vlanBox.apiGetSystemSettings(viewVlanTok);
  const tgRowViewer = viewerSets.find(s => s.SETTING_KEY === 'SNMP_ALERT_TELEGRAM_TOKEN');
  assert.strictEqual(tgRowViewer.SETTING_VALUE, 'Restricted');
  // Saving empty value with preserveIfEmpty=true must keep existing secret intact!
  vlanBox.apiSaveSystemSettings(vlanTok, [{ key: 'SNMP_ALERT_TELEGRAM_TOKEN', value: '', preserveIfEmpty: true }]);
  assert.strictEqual(vlanBox.getSettingsMap_().SNMP_ALERT_TELEGRAM_TOKEN, '123456:ABC-REAL-SECRET-TOKEN');
  // Explicit clear=true wipes secret cleanly
  vlanBox.apiSaveSystemSettings(vlanTok, [{ key: 'SNMP_ALERT_TELEGRAM_TOKEN', value: '', clear: true }]);
  assert.strictEqual(vlanBox.getSettingsMap_().SNMP_ALERT_TELEGRAM_TOKEN, '');

  // 36c. Per-Port Anti-Flapping Cooldown & Switch Maintenance Mode
  const swEdgeObj = vlanBox.findById_(vlanBox.DB.SWITCH, 'SWITCH_ID', swEdge.switchId);
  const p1FlapObj = vlanBox.apiGetPortsBySwitch(vlanTok, swEdge.switchId, true).find(p => p.PORT_NAME === '10GE1/0/1');
  const notifCountBeforeFlap = vlanBox.readObjects_(vlanBox.DB.NOTIFICATIONS).length;
  const rFlap1 = vlanBox.recordSnmpEventAndNotify_({
    sw: swEdgeObj, port: p1FlapObj, trapType: 'linkDown', severity: 'High',
    summary: 'Port 1 Down #1', notify: true, actor: 'TEST'
  });
  const notifAfterFlap1 = vlanBox.readObjects_(vlanBox.DB.NOTIFICATIONS).length;
  assert.ok(notifAfterFlap1 > notifCountBeforeFlap, 'First linkDown must emit notification');
  const rFlap2 = vlanBox.recordSnmpEventAndNotify_({
    sw: swEdgeObj, port: p1FlapObj, trapType: 'linkDown', severity: 'High',
    summary: 'Port 1 Down #2', notify: true, actor: 'TEST'
  });
  const notifAfterFlap2 = vlanBox.readObjects_(vlanBox.DB.NOTIFICATIONS).length;
  assert.strictEqual(notifAfterFlap2, notifAfterFlap1, 'Repeated linkDown within cooldown must suppress duplicate notification');
  assert.ok(rFlap2.SUMMARY.includes('[FLAP-MUTED #2]'));

  // Toggle Maintenance Mode on swEdge -> suppresses even NEW event type alerts + exposes MAINTENANCE in Inventory Overview
  const maintOn = vlanBox.apiToggleSwitchMaintenance(vlanTok, swEdge.switchId, 60, 'Upgrade OS');
  assert.strictEqual(maintOn.active, true);
  const invWithMaint = vlanBox.apiGetInventoryOverview(vlanTok);
  const swEdgeInv = invWithMaint.switches.find(s => s.SWITCH_ID === swEdge.switchId);
  assert.ok(swEdgeInv && swEdgeInv.MAINTENANCE && swEdgeInv.MAINTENANCE.reason === 'Upgrade OS');
  const notifBeforeMaintEv = vlanBox.readObjects_(vlanBox.DB.NOTIFICATIONS).length;
  const rMaint = vlanBox.recordSnmpEventAndNotify_({
    sw: swEdgeObj, port: p1FlapObj, trapType: 'opticWarn', severity: 'High',
    summary: 'Optic drop during upgrade', notify: true, actor: 'TEST'
  });
  assert.strictEqual(vlanBox.readObjects_(vlanBox.DB.NOTIFICATIONS).length, notifBeforeMaintEv, 'Active maintenance mode must mute notifications');
  assert.ok(rMaint.SUMMARY.includes('[MAINTENANCE]'));
  const maintOff = vlanBox.apiToggleSwitchMaintenance(vlanTok, swEdge.switchId, 0, '');
  assert.strictEqual(maintOff.active, false);

  // 36d. VLAN Database CSV Export & Scheduled Daily Maintenance helper
  const csvExp = vlanBox.apiExportVlanDatabaseCsv(vlanTok, { domainKey: 'JKT' });
  assert.strictEqual(csvExp.success, true);
  assert.ok(csvExp.fileName.includes('VLAN_Database_JKT') && csvExp.csvContent.includes('VLAN_ID,STATUS,REGION_SCOPE'));
  assert.ok(csvExp.rowCount > 0);
  const maintJobRes = vlanBox.runScheduledDailyMaintenance_();
  assert.ok(maintJobRes && maintJobRes.ranAt && maintJobRes.validation && maintJobRes.vlanBookings);

  // =========================================================================
  // 37. Paket 3: SNMPv3 Config/Masking & Time-Series Telemetry History + SLA
  // =========================================================================
  console.log('Stage 37: SNMPv3 Credentials/Masking & Time-Series Telemetry History + SLA Uptime...');
  const invFor37 = vlanBox.apiGetInventoryOverview(vlanTok);
  const rack37 = invFor37.racks[0];
  assert.ok(rack37 && rack37.RACK_ID);

  // 37a. SNMPv3 validation (short auth/priv rejected) & creation (authPriv SHA256/AES)
  assert.throws(() => {
    vlanBox.apiSaveSwitch(vlanTok, {
      dcId: rack37.DC_ID,
      rackId: rack37.RACK_ID,
      hostname: 'SW-V3-BAD',
      managementIp: '10.99.3.1',
      snmpVersion: 'v3',
      snmpV3: { username: 'nocv3', securityLevel: 'authPriv', authProtocol: 'SHA256', authPassword: 'short', privProtocol: 'AES', privPassword: 'short' }
    });
  }, /minimal 8 karakter/i);

  const swV3 = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: rack37.DC_ID,
    rackId: rack37.RACK_ID,
    hostname: 'SW-V3-CORE-01',
    vendor: 'Huawei',
    model: 'CE6881-48S6CQ',
    managementIp: '10.99.3.10',
    snmpVersion: 'v3',
    snmpV3: {
      username: 'noc_v3_admin',
      securityLevel: 'authPriv',
      authProtocol: 'SHA256',
      authPassword: 'AuthStrongPassword123!',
      privProtocol: 'AES',
      privPassword: 'PrivStrongPassword456!',
      contextName: 'ctx-core'
    },
    status: 'Active'
  });
  assert.strictEqual(swV3.success, true);

  // Strict credential masking for Super Admin, Viewer & External API
  const invV3Admin = vlanBox.apiGetInventoryOverview(vlanTok);
  const swV3Admin = invV3Admin.switches.find(s => s.SWITCH_ID === swV3.switchId);
  assert.ok(swV3Admin, 'SNMPv3 switch must exist in inventory');
  assert.strictEqual(swV3Admin.SNMP_VERSION, 'v3');
  assert.strictEqual(swV3Admin.SNMP_V3_CONFIG_JSON, undefined, 'Raw SNMP_V3_CONFIG_JSON must NEVER be returned to client');
  assert.ok(swV3Admin.SNMP_V3_SUMMARY && swV3Admin.SNMP_V3_SUMMARY.username === 'noc_v3_admin');
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.authProtocol, 'SHA256');
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.privProtocol, 'AES');
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.hasAuthPassword, true);
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.hasPrivPassword, true);
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.authPassword, undefined);
  assert.strictEqual(swV3Admin.SNMP_V3_SUMMARY.privPassword, undefined);
  assert.strictEqual(swV3Admin.SNMP_HEALTH.configured, true, 'SNMPv3 switch without community string must be marked configured');
  assert.strictEqual(swV3Admin.SNMP_HEALTH.active, true);

  const invV3Viewer = vlanBox.apiGetInventoryOverview(viewVlanTok);
  const swV3Viewer = invV3Viewer.switches.find(s => s.SWITCH_ID === swV3.switchId);
  assert.strictEqual(swV3Viewer.SNMP_V3_SUMMARY.username, 'Restricted', 'Viewer must see Restricted for SNMPv3 username');
  const extSanSw = vlanBox.apiSanitizeExternalSwitch_(swV3Admin, false);
  assert.strictEqual(extSanSw.SNMP_V3_CONFIG_JSON, undefined);
  assert.strictEqual(extSanSw.SNMP_V3_SUMMARY.username, undefined, 'External API must strip SNMPv3 username');

  // Edit SNMPv3 switch leaving passwords blank -> stored passwords must be preserved!
  vlanBox.apiSaveSwitch(vlanTok, {
    switchId: swV3.switchId,
    dcId: rack37.DC_ID,
    rackId: rack37.RACK_ID,
    hostname: 'SW-V3-CORE-01',
    vendor: 'Huawei',
    model: 'CE6881-48S6CQ',
    managementIp: '10.99.3.10',
    snmpVersion: 'v3',
    snmpV3: {
      username: 'noc_v3_admin',
      securityLevel: 'authPriv',
      authProtocol: 'SHA256',
      authPassword: '',
      privProtocol: 'AES',
      privPassword: '',
      contextName: 'ctx-core'
    },
    status: 'Active'
  });
  const rawSwV3Row = vlanBox.findById_(vlanBox.DB.SWITCH, 'SWITCH_ID', swV3.switchId);
  const parsedStoredV3 = JSON.parse(rawSwV3Row.SNMP_V3_CONFIG_JSON);
  assert.strictEqual(parsedStoredV3.authPassword, 'AuthStrongPassword123!', 'Blank authPassword on edit must preserve stored password');
  assert.strictEqual(parsedStoredV3.privPassword, 'PrivStrongPassword456!', 'Blank privPassword on edit must preserve stored password');

  // 37b. Time-Series Telemetry History, SLA Uptime % & CSV Export (Switch & Port)
  const baseTs37 = Date.now() - 3 * 3600 * 1000;
  const pollSnap1 = vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swV3.switchId,
    sampledAtMs: baseTs37,
    forceHistorySample: true,
    telemetry: { uptimeSeconds: 90000, cpuPct: 28, memPct: 45, tempC: 41 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', portType: '10G SFP+', operStatus: 'Up', ifAlias: 'CUST-HISTORY-01', inBps: 250000000, outBps: 110000000, rxDbm: -14.2, txDbm: -2.1, errDelta: 0 }
    ]
  });
  assert.ok(pollSnap1.historySnapshot && pollSnap1.historySnapshot.switchSample.inBps === 250000000);
  const v3Port1 = vlanBox.apiGetPortsBySwitch(vlanTok, swV3.switchId, true).find(p => p.PORT_NAME === '10GE1/0/1');
  assert.ok(v3Port1 && v3Port1.PORT_ID);

  vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swV3.switchId,
    sampledAtMs: baseTs37 + 3600 * 1000,
    forceHistorySample: true,
    telemetry: { uptimeSeconds: 93600, cpuPct: 52, memPct: 50, tempC: 46 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', portType: '10G SFP+', operStatus: 'Down', ifAlias: 'CUST-HISTORY-01', inBps: 0, outBps: 0, rxDbm: -27.5, txDbm: -2.2, errDelta: 12 }
    ]
  });
  vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swV3.switchId,
    sampledAtMs: baseTs37 + 2 * 3600 * 1000,
    forceHistorySample: true,
    telemetry: { uptimeSeconds: 97200, cpuPct: 35, memPct: 48, tempC: 43 },
    ports: [
      { ifIndex: '1', portName: '10GE1/0/1', portType: '10G SFP+', operStatus: 'Up', ifAlias: 'CUST-HISTORY-01', inBps: 420000000, outBps: 180000000, rxDbm: -15.0, txDbm: -2.1, errDelta: 3 }
    ]
  });

  const swHist24 = vlanBox.apiGetTelemetryHistory(vlanTok, { switchId: swV3.switchId, range: '24h' });
  assert.strictEqual(swHist24.success, true);
  assert.strictEqual(swHist24.mode, 'switch');
  assert.ok(swHist24.points.length >= 3, 'Switch history must return at least 3 recorded samples');
  assert.strictEqual(swHist24.stats.peakInBps, 420000000);
  assert.strictEqual(swHist24.stats.peakCpuPct, 52);
  assert.strictEqual(swHist24.stats.peakTempC, 46);
  assert.strictEqual(swHist24.sla.uptimePct, 100);

  const portHist7d = vlanBox.apiGetTelemetryHistory(vlanTok, { switchId: swV3.switchId, portId: v3Port1.PORT_ID, range: '7d' });
  assert.strictEqual(portHist7d.success, true);
  assert.strictEqual(portHist7d.mode, 'port');
  assert.ok(portHist7d.points.length >= 3, 'Port history must return at least 3 recorded samples');
  assert.strictEqual(portHist7d.stats.peakInBps, 420000000);
  assert.strictEqual(portHist7d.stats.minRxDbm, -27.5);
  assert.strictEqual(portHist7d.stats.totalErrDelta, 15);
  assert.ok(portHist7d.sla.uptimePct < 100 && portHist7d.sla.uptimePct >= 50, 'Port SLA uptime must reflect 1 Down out of 3 samples');
  assert.ok(portHist7d.sla.outageCount >= 1 && portHist7d.events.some(e => e.trapType === 'linkDown'), 'Port history must correlate linkDown incident events');

  const swHistCsv = vlanBox.apiExportTelemetryHistoryCsv(vlanTok, { switchId: swV3.switchId, range: '24h' });
  assert.strictEqual(swHistCsv.success, true);
  assert.ok(swHistCsv.content.includes('Timestamp_ISO,Switch,Oper_Up,Agg_In_bps') && swHistCsv.rowCount >= 3);
  const portHistCsv = vlanBox.apiExportTelemetryHistoryCsv(vlanTok, { switchId: swV3.switchId, portId: v3Port1.PORT_ID, range: '7d' });
  assert.strictEqual(portHistCsv.success, true);
  assert.ok(portHistCsv.content.includes('Timestamp_ISO,Switch,Port,Oper_Up,In_bps') && portHistCsv.rowCount >= 3);

  // =========================================================================
  // 38. MSTP Topology Discovery, VLAN Path Tracer, FDB Hops & Failover Sim
  // =========================================================================
  console.log('Stage 38: MSTP Spanning Tree Topology, VLAN Path Tracer, Pruning Audit & Failover Simulator...');
  // Build a 3-switch ring (Core Root <-> Dist-A <-> Dist-B <-> Core Root) where Dist-A <-> Dist-B is Alternate/Discarding on MSTI 1 (VLAN 3888)!
  const swRingRoot = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: rack37.DC_ID, rackId: rack37.RACK_ID, hostname: 'SW-MSTP-CORE-ROOT', vendor: 'Huawei', model: 'CE6881-48S6CQ',
    managementIp: '10.99.4.1', snmpVersion: 'v2c', snmpCommunity: 'mstp-ro', status: 'Active'
  });
  const swRingA = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: rack37.DC_ID, rackId: rack37.RACK_ID, hostname: 'SW-MSTP-DIST-A', vendor: 'Arista', model: 'DCS-7050S-52-R',
    managementIp: '10.99.4.2', snmpVersion: 'v2c', snmpCommunity: 'mstp-ro', status: 'Active'
  });
  const swRingB = vlanBox.apiSaveSwitch(vlanTok, {
    dcId: rack37.DC_ID, rackId: rack37.RACK_ID, hostname: 'SW-MSTP-DIST-B', vendor: 'Ruijie', model: 'RG-S6220-48XS6QXS',
    managementIp: '10.99.4.3', snmpVersion: 'v2c', snmpCommunity: 'mstp-ro', status: 'Active'
  });

  // Poll MSTP + LLDP + VLAN 3888 + FDB MAC on all 3 ring switches
  vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swRingRoot.switchId,
    ports: [
      { ifIndex: '1', portName: '100GE1/0/1', portType: '100G QSFP28', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-DIST-A (Ethernet1)', allowedVlans: [3888, 3889], macList: [{ mac: 'AA:BB:CC:00:00:01', vlan: '3888' }] },
      { ifIndex: '2', portName: '100GE1/0/2', portType: '100G QSFP28', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-DIST-B (Te0/1)', allowedVlans: [3888, 3889] }
    ],
    vlans: [{ vlanId: '3888', vlanName: 'CUST-MSTP-3888' }],
    mstp: {
      protocol: 'MSTP', regionName: 'CIFO-RING', revision: 2, digest: 'abcd1234',
      bridgeId: '4096:00:11:22:33:44:01', bridgePriority: 4096,
      instances: {
        '0': { instanceId: 0, isRoot: true, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 0, vlans: 'default', ports: { '1': { state: 'Forwarding', role: 'Designated', cost: 200 }, '2': { state: 'Forwarding', role: 'Designated', cost: 200 } } },
        '1': { instanceId: 1, isRoot: true, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 0, vlans: '3800-3899', bridgePriority: 4096, ports: { '1': { state: 'Forwarding', role: 'Designated', cost: 200 }, '2': { state: 'Forwarding', role: 'Designated', cost: 200 } } }
      }
    }
  });
  vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swRingA.switchId,
    ports: [
      { ifIndex: '1', portName: 'Ethernet1', portType: '10G SFP+', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-CORE-ROOT (100GE1/0/1)', allowedVlans: [3888, 3889], macList: [{ mac: 'AA:BB:CC:00:00:01', vlan: '3888' }] },
      { ifIndex: '2', portName: 'Ethernet2', portType: '10G SFP+', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-DIST-B (Te0/2)', allowedVlans: [3888, 3889] },
      { ifIndex: '10', portName: 'Ethernet10', portType: '10G SFP+', operStatus: 'Up', ifAlias: 'PT-RING-CLIENT', pvid: '3888', untaggedVlans: [3888], macList: [{ mac: 'AA:BB:CC:00:00:01', vlan: '3888' }] }
    ],
    vlans: [{ vlanId: '3888', vlanName: 'CUST-MSTP-3888' }],
    mstp: {
      protocol: 'MSTP', regionName: 'CIFO-RING', revision: 2, digest: 'abcd1234',
      bridgeId: '16384:00:11:22:33:44:02', bridgePriority: 16384,
      instances: {
        '0': { instanceId: 0, isRoot: false, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 2000, ports: { '1': { state: 'Forwarding', role: 'Root', cost: 2000 }, '2': { state: 'Forwarding', role: 'Designated', cost: 2000 } } },
        '1': { instanceId: 1, isRoot: false, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 2000, vlans: '3800-3899', bridgePriority: 16384, ports: { '1': { state: 'Forwarding', role: 'Root', cost: 2000 }, '2': { state: 'Forwarding', role: 'Designated', cost: 2000 } } }
      }
    }
  });
  vlanBox.ingestSnmpPollSnapshotInternal_('SNMP_POLLER', {
    switchId: swRingB.switchId,
    ports: [
      { ifIndex: '1', portName: 'Te0/1', portType: '10G SFP+', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-CORE-ROOT (100GE1/0/2)', allowedVlans: [3888, 3889] },
      { ifIndex: '2', portName: 'Te0/2', portType: '10G SFP+', operStatus: 'Up', lldpNeighbor: 'SW-MSTP-DIST-A (Ethernet2)', allowedVlans: [3888, 3889] }
    ],
    vlans: [{ vlanId: '3888', vlanName: 'CUST-MSTP-3888' }],
    mstp: {
      protocol: 'MSTP', regionName: 'CIFO-RING', revision: 2, digest: 'abcd1234',
      bridgeId: '32768:00:11:22:33:44:03', bridgePriority: 32768,
      instances: {
        '0': { instanceId: 0, isRoot: false, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 2000, ports: { '1': { state: 'Forwarding', role: 'Root', cost: 2000 }, '2': { state: 'Discarding', role: 'Alternate', cost: 2000 } } },
        '1': { instanceId: 1, isRoot: false, rootBridgeId: '4096:00:11:22:33:44:01', rootCost: 2000, vlans: '3800-3899', bridgePriority: 32768, ports: { '1': { state: 'Forwarding', role: 'Root', cost: 2000 }, '2': { state: 'Discarding', role: 'Alternate', cost: 2000 } } }
      }
    }
  });

  // 38a. Verify MSTP topology overview & link states
  const topo38 = vlanBox.apiGetNetworkTopology(vlanTok, {});
  assert.ok(topo38.mstpOverview && topo38.mstpOverview.stpEnabledSwitches >= 3, 'Topology must report MSTP enabled switches');
  const msti1Ov = topo38.mstpOverview.availableInstances.find(i => i.instanceId === 1);
  assert.ok(msti1Ov && msti1Ov.rootSwitchIds.includes(swRingRoot.switchId), 'MSTI 1 must identify SW-MSTP-CORE-ROOT as Root Bridge');
  assert.strictEqual(msti1Ov.forwardingLinks, 2, 'Ring must have 2 Forwarding links on MSTI 1');
  assert.strictEqual(msti1Ov.blockedLinks, 1, 'Ring must have 1 Blocked/Alternate link on MSTI 1');

  // 38b. Trace VLAN 3888 -> resolves MSTI 1, 2 active forwarding hops, 1 blocked backup link, 1 client endpoint & FDB MAC confirmation!
  const tr3888 = vlanBox.apiTraceVlanMstpPath(vlanTok, { query: '3888' });
  assert.strictEqual(tr3888.success, true);
  assert.strictEqual(tr3888.mode, 'vlan');
  assert.strictEqual(tr3888.vlanId, 3888);
  assert.strictEqual(tr3888.instanceId, 1, 'VLAN 3888 must automatically map to MSTI 1 (3800-3899)');
  assert.strictEqual(tr3888.summary.activeForwardLinks, 2);
  assert.strictEqual(tr3888.summary.blockedBackupLinks, 1);
  assert.ok(tr3888.endpoints.some(e => e.switchId === swRingA.switchId && e.portName === 'Ethernet10'), 'VLAN 3888 trace must find SNMP Access client port on SW-MSTP-DIST-A');
  assert.ok(tr3888.fdbSwitchIds.includes(swRingRoot.switchId) && tr3888.fdbSwitchIds.includes(swRingA.switchId), 'VLAN 3888 trace must confirm live FDB MAC hops');
  assert.ok(tr3888.hopSteps.length === 2, 'VLAN 3888 active tree must list 2 ordered hops from Root Bridge');

  // 38c. Simulate Link Cut on Root <-> Dist-A -> Blocked link Dist-A <-> Dist-B must become failover_reroute!
  const rootToALink = topo38.links.find(lk => lk.isInternal && ((lk.sourceId === swRingRoot.switchId && lk.targetId === swRingA.switchId) || (lk.sourceId === swRingA.switchId && lk.targetId === swRingRoot.switchId)));
  const aToBLink = topo38.links.find(lk => lk.isInternal && ((lk.sourceId === swRingA.switchId && lk.targetId === swRingB.switchId) || (lk.sourceId === swRingB.switchId && lk.targetId === swRingA.switchId)));
  assert.ok(rootToALink && aToBLink);
  const simFail = vlanBox.apiTraceVlanMstpPath(vlanTok, { query: '3888', failedLinkId: rootToALink.linkId });
  assert.strictEqual(simFail.linkStates[rootToALink.linkId].status, 'link_down');
  assert.strictEqual(simFail.linkStates[aToBLink.linkId].status, 'failover_reroute', 'Cutting Root<->Dist-A must promote blocked Dist-A<->Dist-B link to failover_reroute');
  assert.ok(simFail.audits.some(a => a.code === 'FAILOVER_READY'));

  // 38d. Verify Jakarta -> Bekasi/Pantura -> Bandung Raya -> Priangan Timur corridor classification & phantom MSTI cleanup
  const geoSamples = [
    { dc: { DC_CODE: 'CYBER', DC_NAME: 'Gedung Cyber 1' }, sw: { HOSTNAME: 'SW-RUIJIE-CYBER-I1' }, zone: 'JKT', sub: 11 },
    { dc: { DC_CODE: 'IDC', DC_NAME: 'IDC Duren Tiga' }, sw: { HOSTNAME: 'SW-HW-FO-IDC' }, zone: 'JKT', sub: 12 },
    { dc: { DC_CODE: 'DC-BKS', DC_NAME: 'POP Bekasi' }, sw: { HOSTNAME: 'SW-HEXA-ILG-BEKASI' }, zone: 'BKS_PNT', sub: 22 },
    { dc: { DC_CODE: 'DC-SBG', DC_NAME: 'POP Subang' }, sw: { HOSTNAME: 'SW-HUAWEI-SUBANG' }, zone: 'BKS_PNT', sub: 24 },
    { dc: { DC_CODE: 'BBU', DC_NAME: 'BBU APJII' }, sw: { HOSTNAME: 'SW-BBU-RUIJIE' }, zone: 'BDG', sub: 31 },
    { dc: { DC_CODE: 'MONEX', DC_NAME: 'POP Monex Bandung' }, sw: { HOSTNAME: 'SW-RUIJIE-MONEX' }, zone: 'BDG', sub: 32 },
    { dc: { DC_CODE: 'DC-SOR', DC_NAME: 'POP Soreang' }, sw: { HOSTNAME: 'SW-HUAWEI-SOREANG' }, zone: 'BDG', sub: 34 },
    { dc: { DC_CODE: 'DC-GRT', DC_NAME: 'POP Garut' }, sw: { HOSTNAME: 'SW-HUAWEI-GARUT-CIMANUK' }, zone: 'PRI_TIM', sub: 41 },
    { dc: { DC_CODE: 'POP TASIK', DC_NAME: 'Tasikmalaya' }, sw: { HOSTNAME: 'SW HUAWEI TASIK' }, zone: 'PRI_TIM', sub: 42 },
    { dc: { DC_CODE: 'DC-CMS', DC_NAME: 'POP Ciamis' }, sw: { HOSTNAME: 'SW-CIAMIS-01' }, zone: 'PRI_TIM', sub: 43 },
    { dc: { DC_CODE: 'DC-BJR', DC_NAME: 'POP Banjar' }, sw: { HOSTNAME: 'SW-BANJAR-01' }, zone: 'PRI_TIM', sub: 44 }
  ];
  let prevRank = -1;
  geoSamples.forEach(item => {
    const g = vlanBox.classifyTopologyGeoCorridor_(item.dc, item.sw);
    assert.strictEqual(g.zoneKey, item.zone, `${item.sw.HOSTNAME} must map to corridor ${item.zone}`);
    assert.strictEqual(g.subOrder, item.sub, `${item.sw.HOSTNAME} must map to subOrder ${item.sub}`);
    const rank = g.zoneOrder * 100 + g.subOrder;
    assert.ok(rank > prevRank, `Geographic order must strictly advance West -> East at ${item.sw.HOSTNAME}`);
    prevRank = rank;
  });
  const sanitizedMstp = vlanBox.normalizeIncomingMstpTelemetry_({
    regionName: '3',
    revision: 65535,
    bridgeId: '4096:00:11:22:33:44:99',
    instances: {
      '0': { instanceId: 0, isRoot: true, vlans: 'default', ports: {} },
      '17': { instanceId: 17, isRoot: true, vlans: '', ports: {} }
    }
  }, {}, []);
  assert.strictEqual(sanitizedMstp.regionName, '', 'Bare numeric region artifact ("3") must be sanitized out');
  assert.strictEqual(sanitizedMstp.revision, 0, 'Bogus revision 65535 must be sanitized to 0');
  assert.strictEqual(sanitizedMstp.instances['17'], undefined, 'Empty unconfigured MSTI 17 with 0 VLANs & 0 ports must be filtered out');

  // =========================================================================
  // 39. Session Pro, Inter-DC Auto-POP/Manual Links, Monthly SLA & Regional Alert/Bulk Ops
  // =========================================================================
  console.log('Stage 39: Session Pro (IP/Device/Remember/Revoke), Inter-DC Manual Links, Monthly SLA .xlsx, Alert Routes & Bulk Ops...');
  // 39a. Session Management Pro (Remember Me 7d, IP/UA, Active Sessions sanitized, Force Logout, Auto-Revoke on password/role change)
  const s39Box = createGasSandbox();
  const s39Boot = bootstrapSuperAdminForTest(s39Box);
  const s39AdminTok = s39Boot.sessionToken;
  s39Box.apiSaveUser(s39AdminTok, {
    name: 'Operator NOC 39', email: 'noc39@company.local', password: 'NocPass39!@#', role: 'Admin', status: 'Active'
  });
  const s39Dev1 = s39Box.apiLogin('noc39@company.local', 'NocPass39!@#', {
    rememberMe: true, clientIp: '103.50.10.22', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/126.0.0.0 Safari/537.36'
  });
  assert.strictEqual(s39Dev1.sessionMeta.rememberMe, true);
  assert.strictEqual(s39Dev1.sessionMeta.ttlSeconds, 7 * 24 * 3600);
  assert.strictEqual(s39Dev1.sessionMeta.ip, '103.50.10.22');
  assert.strictEqual(s39Dev1.sessionMeta.deviceLabel, 'Chrome · Windows');

  const s39Dev2 = s39Box.apiLogin('noc39@company.local', 'NocPass39!@#', {
    rememberMe: false, clientIp: '103.50.10.99', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1.15'
  });
  const activeAll39 = s39Box.apiGetActiveSessions(s39AdminTok, {});
  assert.ok(activeAll39.isAdminView && activeAll39.sessions.length >= 3, 'Super Admin must see all active sessions');
  assert.ok(activeAll39.sessions.every(s => !s.token), 'Active sessions payload must NEVER expose raw session tokens');
  const dev2Row = activeAll39.sessions.find(s => s.sessionId === s39Dev2.sessionMeta.sessionId);
  assert.ok(dev2Row && dev2Row.ip === '103.50.10.99' && dev2Row.deviceLabel === 'Safari · macOS');

  // Force logout device 2 -> device 2 rejected, device 1 still works
  s39Box.apiRevokeSession(s39AdminTok, s39Dev2.sessionMeta.sessionId);
  assert.strictEqual(s39Box.apiGetAuthState(s39Dev2.sessionToken).authenticated, false, 'Revoked session must fail authentication immediately');
  assert.strictEqual(s39Box.apiGetAuthState(s39Dev1.sessionToken).authenticated, true);

  // Device 3 login -> User changes own password on Dev1 -> Dev3 auto-revoked, Dev1 stays valid!
  const s39Dev3 = s39Box.apiLogin('noc39@company.local', 'NocPass39!@#', { clientIp: '10.1.1.3', userAgent: 'Firefox/128.0 Linux' });
  const cpRes39 = s39Box.apiChangePassword(s39Dev1.sessionToken, { currentPassword: 'NocPass39!@#', newPassword: 'NewNocPass39!@#', confirmPassword: 'NewNocPass39!@#' });
  assert.strictEqual(cpRes39.revokedOtherSessions, 1, 'Changing password must auto-revoke other device sessions');
  assert.strictEqual(s39Box.apiGetAuthState(s39Dev3.sessionToken).authenticated, false);
  assert.strictEqual(s39Box.apiGetAuthState(s39Dev1.sessionToken).authenticated, true);

  // Super Admin changes target user's role -> Dev1 auto-revoked!
  const noc39Uid = s39Dev1.user.userId;
  const roleChg39 = s39Box.apiSaveUser(s39AdminTok, { userId: noc39Uid, name: 'Operator NOC 39', email: 'noc39@company.local', role: 'Staff', status: 'Active' });
  assert.ok(roleChg39.revokedSessions >= 1, 'Role change must revoke existing sessions of target user');
  assert.strictEqual(s39Box.apiGetAuthState(s39Dev1.sessionToken).authenticated, false);

  // Extend own session works
  const ext39 = s39Box.apiExtendSession(s39AdminTok);
  assert.strictEqual(ext39.success, true);
  assert.ok(ext39.sessionMeta && ext39.sessionMeta.expiresAt);

  // 39b. Inter-DC Auto-POP Link Inference + Manual Backbone Link CRUD
  const dcIdc39 = s39Box.apiSaveDataCenter(s39AdminTok, { dcCode: 'IDC', dcName: 'IDC Duren Tiga', location: 'Jakarta Selatan', status: 'Active' });
  const dcTsm39 = s39Box.apiSaveDataCenter(s39AdminTok, { dcCode: 'POP-TASIK', dcName: 'POP Tasikmalaya', location: 'Tasikmalaya', status: 'Active' });
  const rkIdc39 = s39Box.apiSaveRack(s39AdminTok, { dcId: dcIdc39.dcId, rackName: 'R1-IDC', status: 'Active' });
  const rkTsm39 = s39Box.apiSaveRack(s39AdminTok, { dcId: dcTsm39.dcId, rackName: 'R1-TSM', status: 'Active' });
  const swIdc39 = s39Box.apiSaveSwitch(s39AdminTok, { dcId: dcIdc39.dcId, rackId: rkIdc39.rackId, hostname: 'SW-HW-FO-IDC', vendor: 'Huawei', model: 'CE6881', status: 'Active' });
  const swTsm39 = s39Box.apiSaveSwitch(s39AdminTok, { dcId: dcTsm39.dcId, rackId: rkTsm39.rackId, hostname: 'SW HUAWEI TASIK', vendor: 'Huawei', model: 'CE6881', status: 'Active' });
  const pIdcToTsm = s39Box.apiSavePort(s39AdminTok, {
    switchId: swIdc39.switchId, portName: '100GE1/0/1', portType: '100G QSFP28', portRole: 'Uplink',
    uplinkTarget: 'BACKBONE-TO-TASIK-METRO', operationalStatus: 'Up'
  });
  const topoAutoPop = s39Box.apiGetNetworkTopology(s39AdminTok, {});
  assert.ok(topoAutoPop.links.some(l => l.isInterDc && l.discoverySource === 'pop_inferred' &&
    ((l.sourceId === swIdc39.switchId && l.targetId === swTsm39.switchId) || (l.sourceId === swTsm39.switchId && l.targetId === swIdc39.switchId))),
    'Uplink port with BACKBONE-TO-TASIK description must auto-link to POP Tasikmalaya switch');

  const mlSave = s39Box.apiSaveTopologyManualLink(s39AdminTok, {
    sourceSwitchId: swIdc39.switchId, sourcePortId: pIdcToTsm.portId, targetSwitchId: swTsm39.switchId,
    capacityMbps: 20000, linkType: 'Metro / DWDM', carrierNotes: 'Fiberstar Metro JKT-TSM'
  });
  assert.strictEqual(mlSave.success, true);
  const topoWithManual = s39Box.apiGetNetworkTopology(s39AdminTok, {});
  assert.ok(topoWithManual.links.some(l => l.isManual && l.manualLinkId === mlSave.item.id && l.capacityLabel === '20 Gbps'));
  s39Box.apiDeleteTopologyManualLink(s39AdminTok, mlSave.item.id);
  const topoAfterDelManual = s39Box.apiGetNetworkTopology(s39AdminTok, {});
  assert.ok(!topoAfterDelManual.links.some(l => l.manualLinkId === mlSave.item.id));

  // 39c. Monthly SLA & Optical Degradation Report + 3-sheet Excel .xlsx Export
  const slaRep = vlanBox.apiGetSlaMonthlyReport(vlanTok, { days: 30, corridor: 'ALL' });
  assert.strictEqual(slaRep.success, true);
  assert.ok(slaRep.summary && slaRep.switches.length >= 1);
  const slaXlsx = vlanBox.apiExportSlaMonthlyExcel(vlanTok, { days: 30 });
  assert.strictEqual(slaXlsx.success, true);
  assert.strictEqual(slaXlsx.sheetCount, 3);
  const slaFiles = unzipAndVerifyXlsx(slaXlsx.base64Content);
  assert.ok(slaFiles['xl/workbook.xml'].includes('Ringkasan SLA Switch') && slaFiles['xl/workbook.xml'].includes('Degradasi Optik SFP'));

  // 39d. Regional Alert Routing, Bulk DC Maintenance Mute & Bulk Customer Update
  const routeSave = s39Box.apiSaveAlertRoute(s39AdminTok, {
    name: 'Grup NOC Priangan Timur', scopeType: 'corridor', scopeValue: 'PRI_TIM',
    telegramToken: 'secret-tg-token-39', telegramChatId: '-10099887766',
    webhookUrl: 'https://hooks.example.test/priangan-secret', severities: ['High', 'Warning'], enabled: true
  });
  assert.strictEqual(routeSave.success, true);
  assert.strictEqual(routeSave.item.hasTelegramToken, true);
  assert.strictEqual(routeSave.item.telegramToken, undefined, 'Sanitized alert route must NEVER expose raw Telegram token');
  const sysSettings39 = s39Box.apiGetSystemSettings(s39AdminTok);
  assert.ok(!sysSettings39.some(s => s.SETTING_KEY === 'SNMP_ALERT_ROUTES_JSON' || s.SETTING_KEY === 'TOPOLOGY_MANUAL_LINKS_JSON'), 'Internal JSON setting keys must stay hidden from generic settings list');
  const swTsmRow = s39Box.findById_(s39Box.DB.SWITCH, 'SWITCH_ID', swTsm39.switchId);
  const swIdcRow = s39Box.findById_(s39Box.DB.SWITCH, 'SWITCH_ID', swIdc39.switchId);
  const matchedTsm = s39Box.resolveMatchingAlertRoutes_(swTsmRow, 'High');
  const matchedIdc = s39Box.resolveMatchingAlertRoutes_(swIdcRow, 'High');
  assert.strictEqual(matchedTsm.length, 1, 'Priangan Timur switch must match PRI_TIM alert route');
  assert.strictEqual(matchedIdc.length, 0, 'Jakarta switch must NOT match PRI_TIM alert route');
  s39Box.apiDeleteAlertRoute(s39AdminTok, routeSave.item.id);

  const dcMuteOn = s39Box.apiBulkToggleDcMaintenance(s39AdminTok, dcTsm39.dcId, 120, 'Splicing FO Tasik');
  assert.strictEqual(dcMuteOn.active, true);
  assert.strictEqual(dcMuteOn.affectedSwitches, 1);
  assert.ok(s39Box.isSwitchInMaintenance_(swTsm39.switchId), 'Switch inside muted DC must report active maintenance');
  const dcMuteOff = s39Box.apiBulkToggleDcMaintenance(s39AdminTok, dcTsm39.dcId, 0, '');
  assert.strictEqual(dcMuteOff.active, false);
  assert.strictEqual(s39Box.isSwitchInMaintenance_(swTsm39.switchId), null);

  const cBulk1 = s39Box.apiAddCustomer(s39AdminTok, { customerName: 'PT Bulk Alpha', customerType: 'Corporate', status: 'Draft', saveAsDraft: true, phone: '08123456001' });
  const cBulk2 = s39Box.apiAddCustomer(s39AdminTok, { customerName: 'PT Bulk Beta', customerType: 'Corporate', status: 'Draft', saveAsDraft: true, phone: '08123456002' });
  assert.strictEqual(cBulk1.success, true, 'Bulk customer 1 creation must succeed');
  assert.strictEqual(cBulk2.success, true, 'Bulk customer 2 creation must succeed');
  const bulkUpd = s39Box.apiBulkUpdateCustomers(s39AdminTok, [cBulk1.customerId, cBulk2.customerId], { customerStatus: 'Active', assignedStaff: 'noc39@company.local' });
  assert.strictEqual(bulkUpd.updatedCount, 2);
  const cBulk1After = s39Box.findById_(s39Box.DB.CUSTOMERS, 'CUSTOMER_ID', cBulk1.customerId);
  assert.strictEqual(cBulk1After.CUSTOMER_STATUS, 'Active');
  assert.strictEqual(cBulk1After.ASSIGNED_STAFF, 'noc39@company.local');

  // 39e. Pending IP & VLAN Discovery Reminder Engine (Router Gateway IP + Unlinked Switch VLAN + Ignore/Restore + RBAC)
  const rtDisc = s39Box.apiSaveIpamRouter(s39AdminTok, {
    name: 'RO-DISC-TEST', vendor: 'MikroTik', managementIp: '10.99.99.1',
    snmpCommunity: 'ro-disc', dcId: dcTsm39.dcId, vrf: 'Global Public', snmpEnabled: true
  });
  assert.strictEqual(rtDisc.success, true);
  s39Box.apiIngestRouterGatewaySnapshot_({
    routerId: rtDisc.router.routerId,
    connectedSubnets: [
      { cidr: '103.56.80.104/30', ip: '103.56.80.105', prefixLen: 30 },
      { cidr: '103.56.80.108/30', ip: '103.56.80.109', prefixLen: 30 }
    ],
    interfaceIpCount: 2, arpCount: 3, routeCount: 2
  });
  const pVlan39 = s39Box.apiSavePort(s39AdminTok, {
    switchId: swTsm39.switchId, portName: '10GE1/0/16', portType: '10G SFP+',
    operationalStatus: 'Up', portRole: 'Client', notes: 'PT-CLIENT-BELUM-TERTAUT'
  });
  s39Box.updateRowById_(s39Box.DB.SWITCH, 'SWITCH_ID', swTsm39.switchId, {
    SNMP_TELEMETRY_JSON: JSON.stringify({
      polledAt: new Date().toISOString(),
      ports: {
        [pVlan39.portId]: { ifAlias: 'PT-CLIENT-BELUM-TERTAUT', pvid: 3921, untaggedVlans: [3921], allowedVlans: [3921] }
      }
    })
  });
  const disc1 = s39Box.apiGetPendingDiscoveryItems(s39AdminTok);
  assert.strictEqual(disc1.success, true);
  assert.strictEqual(disc1.reminderIntervalMs, 2 * 60 * 60 * 1000);
  assert.ok(disc1.ipItems.some(i => i.cidr === '103.56.80.104/30' && i.routerName === 'RO-DISC-TEST'), 'Unregistered router interface subnet must appear in pending discovery');
  assert.ok(disc1.vlanItems.some(v => v.vlanId === 3921 && v.switchId === swTsm39.switchId), 'Unlinked active switch VLAN must appear in pending discovery');

  // Registering 103.56.80.104/30 into IPAM automatically removes it from pending reminders
  const saveDiscSub = s39Box.apiSaveIpamSubnet(s39AdminTok, {
    cidr: '103.56.80.104/30', gateway: '103.56.80.105', gatewayRouter: 'RO-DISC-TEST',
    vrf: 'Global Public', dcId: dcTsm39.dcId, role: 'POP Pool', subnetName: 'Gateway RO-DISC-TEST', ownerEntity: 'CIFO'
  });
  assert.strictEqual(saveDiscSub.success, true);
  const disc2 = s39Box.apiGetPendingDiscoveryItems(s39AdminTok);
  assert.ok(!disc2.ipItems.some(i => i.cidr === '103.56.80.104/30'), 'Registered IPAM prefix must disappear automatically from pending discovery');
  assert.ok(disc2.ipItems.some(i => i.cidr === '103.56.80.108/30'), 'Still-unregistered prefix must remain pending');

  // Ignore & Restore + Hidden setting key guard
  const ignRes = s39Box.apiIgnoreDiscoveryItem(s39AdminTok, 'IP:103.56.80.108/30', false);
  assert.strictEqual(ignRes.ignored, true);
  const disc3 = s39Box.apiGetPendingDiscoveryItems(s39AdminTok);
  assert.ok(!disc3.ipItems.some(i => i.cidr === '103.56.80.108/30'), 'Ignored discovery item must be hidden');
  const sysAfterIgn = s39Box.apiGetSystemSettings(s39AdminTok);
  assert.ok(!sysAfterIgn.some(s => s.SETTING_KEY === 'DISCOVERY_IGNORED_JSON'), 'DISCOVERY_IGNORED_JSON must stay hidden from generic settings');
  s39Box.apiIgnoreDiscoveryItem(s39AdminTok, 'IP:103.56.80.108/30', true);
  assert.ok(s39Box.apiGetPendingDiscoveryItems(s39AdminTok).ipItems.some(i => i.cidr === '103.56.80.108/30'), 'Restored discovery item must reappear');

  console.log('ALL TESTS PASSED SUCCESSFULLY!');
}

runTests();
