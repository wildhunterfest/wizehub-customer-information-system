/******************************************************
 * LIB/RESTAPIV1.JS
 * WizeHub CIS External Integration REST API Gateway v1
 * - Self-service DB API Keys (X-API-Key) + Bearer Session fallback
 * - Granular Scope Enforcement, IP/CIDR Allowlist & Sliding-Window Rate Limiter
 * - Strict Credential Sanitization (no SNMP communities / masked MGMT IP by default)
 * - Live OpenAPI 3.0.3 Specification at GET /api/v1/openapi.json
 ******************************************************/

function extractClientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').trim();
  const raw = xff ? xff.split(',')[0].trim() : String(req.ip || (req.socket && req.socket.remoteAddress) || '').trim();
  const cleaned = raw.replace(/^::ffff:/i, '');
  return cleaned === '::1' ? '127.0.0.1' : cleaned;
}

function buildOpenApiSpec(serverUrl) {
  const secKey = [{ ApiKeyAuth: [] }, { BearerAuth: [] }];
  const errResp = {
    401: { description: 'Unauthorized — API Key atau sesi tidak valid / kedaluwarsa' },
    403: { description: 'Forbidden — Scope tidak mencukupi atau IP sumber tidak ada pada allowlist' },
    429: { description: 'Too Many Requests — Melebihi batas rate limit per menit' }
  };
  return {
    openapi: '3.0.3',
    info: {
      title: 'WizeHub CIS — External Integration REST API',
      version: '1.3.0',
      description: 'REST API v1 terstandar untuk integrasi eksternal (NMS, ERP/Billing, Ticketing, Bot NOC, BI) guna membaca data Customer Master, Multi-Site Bundling, Data Center & Network Inventory, Local Loop Interconnections, IPAM, dan Executive KPI.'
    },
    servers: [{ url: serverUrl || '/api/v1', description: 'WizeHub CIS API v1 Base URL' }],
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'API Key yang dibuat melalui Pengaturan -> REST API & Keys (format: whk_live_...)' },
        BearerAuth: { type: 'http', scheme: 'bearer', description: 'Session token login portal WizeHub CIS' }
      }
    },
    paths: {
      '/check/all': {
        get: {
          summary: 'Pengecekan kesehatan & metrik terpadu lintas seluruh 11 section CIS + integritas 20 tabel DB',
          security: secKey,
          parameters: [
            { name: 'sections', in: 'query', schema: { type: 'string' }, description: 'Filter daftar section dipisahkan koma (kosong = seluruh 11 section)' },
            { name: 'includeData', in: 'query', schema: { type: 'boolean', default: false }, description: 'Sertakan sampel data & daftar anomali tiap section' },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 15 }, description: 'Batas jumlah item sampel per section (maks. 100)' }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/check/{section}': {
        get: {
          summary: 'Deep-check 1 section spesifik (dashboard, customers, bundling, interconnections, inventory, snmp, ipam, quality, notifications, reports, settings)',
          security: secKey,
          parameters: [
            { name: 'section', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'includeData', in: 'query', schema: { type: 'boolean', default: true } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 25 } }
          ],
          responses: Object.assign({ 200: { description: 'OK' }, 404: { description: 'Section tidak dikenali' } }, errResp)
        }
      },
      '/status': { get: { summary: 'Status API Gateway & identitas API Key aktif', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/summary': { get: { summary: 'Ringkasan KPI eksekutif CIS & IPAM (scope: reports:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/search': {
        get: {
          summary: 'Pencarian Global Lintas Domain (Pelanggan, Port Switch, MAC/SNMP, Interkoneksi, IPAM) sesuai scope RBAC (scope: customers:read)',
          security: secKey,
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string' }, description: 'Kata kunci (nama user/client, VLAN atau angka VLAN, nama/nomor port, hostname switch, MAC address, SN ONU, CIDR/IP)' },
            { name: 'mode', in: 'query', schema: { type: 'string', enum: ['auto', 'user', 'vlan', 'port'], default: 'auto' }, description: 'Fokus pencarian cerdas & rekomendasi similarity' },
            { name: 'category', in: 'query', schema: { type: 'string', enum: ['all', 'customers', 'ports', 'switches', 'connections', 'ipam'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/topology': {
        get: {
          summary: 'Peta Topologi Jaringan Otomatis (LLDP, LAG Bonding, Inter-DC, IXP/Transit/CDN, MSTP Spanning Tree & Telemetry Live) (scope: interconnections:read)',
          security: secKey,
          parameters: [
            { name: 'dcId', in: 'query', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'search', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/topology/mstp-trace': {
        get: {
          summary: 'Trace jalur Spanning Tree (MSTP) per VLAN atau Nama Pelanggan, konfirmasi FDB MAC hop-by-hop, deteksi VLAN blackhole & simulasi failover link putus (scope: interconnections:read)',
          security: secKey,
          parameters: [
            { name: 'query', in: 'query', schema: { type: 'string' }, description: 'Nomor VLAN (mis. 3910) atau nama pelanggan CIS' },
            { name: 'vlanId', in: 'query', schema: { type: 'integer' }, description: 'Nomor VLAN eksplisit (opsional jika sudah di query)' },
            { name: 'instanceId', in: 'query', schema: { type: 'integer' }, description: 'Override MSTI Instance ID (opsional, otomatis terdeteksi dari VLAN)' },
            { name: 'failedLinkId', in: 'query', schema: { type: 'string' }, description: 'Simulasi link putus (linkId dari /topology) untuk melihat jalur failover MSTP' },
            { name: 'dcId', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/topology/manual-links': {
        get: { summary: 'Daftar tautan backbone manual / Metro / DWDM pada Topology Map (scope: interconnections:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) },
        post: { summary: 'Tambah atau perbarui tautan backbone manual antar-switch / antar-DC (scope: ipam:write)', security: secKey, responses: Object.assign({ 201: { description: 'Saved' } }, errResp) }
      },
      '/topology/manual-links/{id}': {
        delete: {
          summary: 'Hapus tautan backbone manual tertentu berdasarkan ID (scope: ipam:write)',
          security: secKey,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'Deleted' } }, errResp)
        }
      },
      '/capacity': {
        get: {
          summary: 'Capacity Planning & Early Warning Engine (Port Switch, Uplink Saturation, Optik & Exhaustion IPv4 IPAM) (scope: reports:read)',
          security: secKey,
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/customers': {
        get: {
          summary: 'Daftar Master Pelanggan terpaginasi (scope: customers:read)',
          security: secKey,
          parameters: [
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'externalId', in: 'query', schema: { type: 'string' }, description: 'Pencarian persis berdasarkan ID_PELANGGAN eksternal (ideal untuk integrasi bot)' },
            { name: 'paymentScheme', in: 'query', schema: { type: 'string' }, description: 'Filter skema pembayaran: split, barter, fresh' },
            { name: 'customerType', in: 'query', schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'city', in: 'query', schema: { type: 'string' } },
            { name: 'sourceSheet', in: 'query', schema: { type: 'string' } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50 } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/customers/duplicates': {
        get: {
          summary: 'Audit klaster duplikat pelanggan & rekomendasi CUSTOMER_ID kanonik (scope: customers:read)',
          security: secKey,
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/customers/{id}': {
        get: {
          summary: 'Detail lengkap pelanggan termasuk interkoneksi, alokasi IPAM & site cabang (scope: customers:read)',
          security: secKey,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/customers/{id}/interactions': {
        get: {
          summary: 'Log interaksi & tindak lanjut pelanggan tertentu (scope: customers:read)',
          security: secKey,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/customers/{id}/payment-splits': {
        get: {
          summary: 'Skema pembayaran & komponen Split Payment (Fresh Money + Barter / Walanja) pelanggan (scope: customers:read)',
          security: secKey,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/interactions': { get: { summary: 'Daftar seluruh log interaksi pelanggan (scope: customers:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/bundling': { get: { summary: 'Ringkasan Multi-Site Bundling & rekonsiliasi cabang (scope: bundling:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/sites': {
        get: {
          summary: 'Daftar seluruh site cabang pelanggan (scope: bundling:read)',
          security: secKey,
          parameters: [
            { name: 'customerId', in: 'query', schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'search', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/inventory/overview': { get: { summary: 'Hierarki lengkap Data Center, Rack, Switch, Port, VLAN & telemetri SNMP tersanitasi (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/data-centers': { get: { summary: 'Daftar Data Center / POP (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/racks': { get: { summary: 'Daftar Rack beserta spesifikasi teknis (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/switches': { get: { summary: 'Daftar Switch & status SNMP tanpa community string (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/ports': { get: { summary: 'Query global seluruh port switch lintas perangkat (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/switches/{id}/ports': {
        get: {
          summary: 'Daftar port fisik, LAG/Bonding, VLAN & metrik SNMP per switch (scope: inventory:read)',
          security: secKey,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/inventory/vlans': { get: { summary: 'Daftar VLAN policy (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/snmp/status': { get: { summary: 'Audit konektivitas SNMP, port pelanggan aktif down, optic DDM warning & CRC error tersanitasi (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/inventory/snmp/traps': { get: { summary: 'Log event & SNMP Trap perangkat switch (scope: inventory:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/telemetry/history': {
        get: {
          summary: 'Histori time-series traffic (bps), optik SFP (Rx/Tx dBm), kesehatan switch (CPU/Mem/Suhu), & SLA Uptime 6j/24j/7h (scope: inventory:read)',
          security: secKey,
          parameters: [
            { name: 'switchId', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'portId', in: 'query', schema: { type: 'string' } },
            { name: 'range', in: 'query', schema: { type: 'string', enum: ['6h', '24h', '7d'] } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/interconnections': { get: { summary: 'Daftar interkoneksi Local Loop & VLAN (scope: interconnections:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/data-quality/issues': { get: { summary: 'Daftar isu Data Quality Watchdog (scope: reports:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/data-quality/technical-mismatches': {
        get: {
          summary: 'Audit lintas-cek ketidaksesuaian Identitas ERP vs field Layanan & Teknis (scope: reports:read)',
          security: secKey,
          parameters: [
            { name: 'confidence', in: 'query', schema: { type: 'string', enum: ['ALL', 'HIGH', 'MEDIUM', 'LOW'] } },
            { name: 'search', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/data-quality/hygiene': {
        get: {
          summary: 'Audit Master Data Hygiene (placeholder, IP+VLAN campuran, bundling 1-site, kontrak kedaluwarsa, selisih bandwidth, IPAM) (scope: reports:read)',
          security: secKey,
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/data-quality/non-customers': {
        get: {
          summary: 'Audit & klasifikasi katalog seluruh port switch infrastruktur (IXP/Peering, Upstream/Transit, Content/CDN, Management/OOB, Uplink/Backbone vs Port Pelanggan) serta deteksi non-pelanggan pada MASTER_PELANGGAN (scope: reports:read)',
          security: secKey,
          parameters: [
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'confidence', in: 'query', schema: { type: 'string', enum: ['ALL', 'HIGH', 'MEDIUM'] } },
            { name: 'search', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/notifications': { get: { summary: 'Feed Notification Center termasuk alert SNMP & Data Issues (scope: reports:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/reports/sla-monthly': {
        get: {
          summary: 'Laporan SLA Uptime 7/30/90 hari, Downtime/MTTR per switch & Watchlist Degradasi Optik SFP (scope: reports:read)',
          security: secKey,
          parameters: [
            { name: 'days', in: 'query', schema: { type: 'integer', default: 30 } },
            { name: 'dcId', in: 'query', schema: { type: 'string' } },
            { name: 'corridor', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/reports/{type}': {
        get: {
          summary: 'Dataset laporan terstruktur per domain: customers, interconnections, quality, bundling, datacenter (scope: reports:read)',
          security: secKey,
          parameters: [{ name: 'type', in: 'path', required: true, schema: { type: 'string' } }],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/audit-logs': { get: { summary: 'Audit Log aktivitas CIS (scope: reports:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/overview': { get: { summary: 'Ringkasan Administrasi tersanitasi & integritas 20 tabel database (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/users': { get: { summary: 'Daftar operator tersanitasi tanpa hash/salt password (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/sessions': { get: { summary: 'Daftar sesi login aktif lintas operator tersanitasi (IP, perangkat, waktu aktif, tanpa token mentah) (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/validation-rules': { get: { summary: 'Daftar Validation Rules kualitas data (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/references': { get: { summary: 'Daftar Master Data References (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/settings/sync-status': { get: { summary: 'Status sinkronisasi sumber entitas CIFO/SIMAYA/FORTIVA (scope: settings:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/dashboard': { get: { summary: 'Overview IPAM multi-entitas (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/prefixes': {
        get: { summary: 'Daftar hierarki prefix CIDR (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) },
        post: { summary: 'Tambah / perbarui prefix CIDR anti-overlap HTTP 409 (scope: ipam:write)', security: secKey, responses: Object.assign({ 201: { description: 'Created' }, 409: { description: 'CIDR Overlap Conflict' } }, errResp) }
      },
      '/ipam/addresses': { get: { summary: 'Daftar alokasi host IP dengan prefix length efektif (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/search': { get: { summary: 'Reverse Lookup IP/CIDR/Pelanggan/MAC/VLAN (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/prefix-analytics': { get: { summary: 'Distribusi utilisasi per Prefix Length /24 - /32 (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/slash-analytics': { get: { summary: 'Alias kompatibilitas distribusi utilisasi per Prefix Length /24 - /32 (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/availability': { get: { summary: 'Matriks ketersediaan prefix tersedia /24 - /32 (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/reconciliation': { get: { summary: 'Status rekonsiliasi entri IPAM ke Master Pelanggan CIS (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/audit': { get: { summary: 'Audit Zombie IP, Quarantine siap reclaim, Konflik IP & Prefix utilisasi >= 80% (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/smart-find': { get: { summary: 'Best-Fit Lookup kandidat prefix tersedia (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) } },
      '/ipam/provision': { post: { summary: 'Eksekusi alokasi / reservasi prefix otomatis + CLI snippet (scope: ipam:write)', security: secKey, responses: Object.assign({ 201: { description: 'Provisioned' }, 409: { description: 'Conflict' } }, errResp) } },
      '/ipam/routers': {
        get: { summary: 'Daftar Router Gateway (MikroTik/Core L3) terhubung SNMP, status koneksi, ARP & Route aktif (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'OK' } }, errResp) },
        post: { summary: 'Tambah atau perbarui Router Gateway SNMP ke IPAM (scope: ipam:write)', security: secKey, responses: Object.assign({ 201: { description: 'Saved' } }, errResp) }
      },
      '/ipam/routers/{id}': {
        delete: { summary: 'Hapus Router Gateway dari IPAM (scope: ipam:write)', security: secKey, responses: Object.assign({ 200: { description: 'Deleted' } }, errResp) }
      },
      '/ipam/routers/{id}/sync': {
        post: { summary: 'Sinkronisasi SNMP Router Gateway secara langsung (ipAddrTable, ARP, bounded Routes) (scope: ipam:write)', security: secKey, responses: Object.assign({ 200: { description: 'Synced' } }, errResp) }
      },
      '/ipam/verify-live': {
        post: { summary: 'Uji ketersediaan IP / prefix CIDR secara live menggunakan ICMP Ping + SNMP Router ARP & Route Table (scope: ipam:read)', security: secKey, responses: Object.assign({ 200: { description: 'Verified' } }, errResp) }
      },
      '/vlans': {
        get: {
          summary: 'Database VLAN per Daerah / L2 Domain (2-4094): ketersediaan, status pemakaian, client CIS, carrier trunk & booking (scope: interconnections:read)',
          security: secKey,
          parameters: [
            { name: 'domainKey', in: 'query', schema: { type: 'string' }, description: 'Region / L2 Domain key (mis. JKT, BDG, TSM, ALL, atau JKT,BDG)' },
            { name: 'dcId', in: 'query', schema: { type: 'string' } },
            { name: 'switchId', in: 'query', schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'search', in: 'query', schema: { type: 'string' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/vlans/availability': {
        get: {
          summary: 'Cek ketersediaan 1 VLAN per daerah atau cari kandidat VLAN kosong lintas daerah (?domainKey=JKT,BDG&count=5) (scope: interconnections:read)',
          security: secKey,
          parameters: [
            { name: 'domainKey', in: 'query', schema: { type: 'string' } },
            { name: 'checkVlan', in: 'query', schema: { type: 'integer' } },
            { name: 'rangeStart', in: 'query', schema: { type: 'integer' } },
            { name: 'rangeEnd', in: 'query', schema: { type: 'integer' } },
            { name: 'count', in: 'query', schema: { type: 'integer' } },
            { name: 'contiguous', in: 'query', schema: { type: 'boolean' } }
          ],
          responses: Object.assign({ 200: { description: 'OK' } }, errResp)
        }
      },
      '/vlans/bookings': {
        post: { summary: 'Booking / reservasi VLAN global sebelum instalasi di switch (auto-aktivasi real-time via SNMP) (scope: ipam:write)', security: secKey, responses: Object.assign({ 201: { description: 'Booked' }, 409: { description: 'Conflict' } }, errResp) }
      },
      '/vlans/sync': {
        post: { summary: 'Tarik pembaruan daftar & keanggotaan port VLAN terbaru dari seluruh switch SNMP (scope: ipam:write)', security: secKey, responses: Object.assign({ 200: { description: 'Synced' } }, errResp) }
      }
    }
  };
}

function mountRestApiV1(app, runtime, mapErrorStatus) {
  // In-memory sliding-window rate limiter & throttled usage tracker per API Key
  const rateBuckets = new Map();
  const pendingUsage = new Map();

  function checkAndRecordRateLimit(bucketKey, limitPerMin) {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const limit = Math.max(10, Number(limitPerMin) || 120);
    let stamps = rateBuckets.get(bucketKey);
    if (!stamps) {
      stamps = [];
      rateBuckets.set(bucketKey, stamps);
    }
    while (stamps.length && (now - stamps[0]) >= windowMs) {
      stamps.shift();
    }
    const resetSec = stamps.length ? Math.ceil((stamps[0] + windowMs - now) / 1000) : 60;
    if (stamps.length >= limit) {
      return { allowed: false, limit, remaining: 0, resetSec };
    }
    stamps.push(now);
    return { allowed: true, limit, remaining: Math.max(0, limit - stamps.length), resetSec };
  }

  async function recordApiKeyUsageThrottled(apiKeyId, clientIp) {
    if (!apiKeyId) return;
    const now = Date.now();
    let st = pendingUsage.get(apiKeyId);
    if (!st) {
      st = { count: 0, lastFlushedAt: 0 };
      pendingUsage.set(apiKeyId, st);
    }
    st.count++;
    if (st.lastFlushedAt === 0 || (now - st.lastFlushedAt) >= 15000) {
      const inc = st.count;
      st.count = 0;
      st.lastFlushedAt = now;
      try {
        await runtime.callRpc('apiTouchApiKeyUsage_', [apiKeyId, clientIp, inc]);
      } catch (_e) {}
    }
  }

  function createInternalAdminSession() {
    const sb = runtime.sandbox;
    const users = sb.readObjects_(sb.DB.USERS) || [];
    const hasPw = u => sb.clean_(u.STATUS).toLowerCase() === 'active' &&
      sb.clean_(u.PASSWORD_HASH) !== '' &&
      sb.clean_(u.PASSWORD_SALT) !== '';
    const activeAdmin =
      users.find(u => hasPw(u) && sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN) ||
      users.find(u => hasPw(u) && sb.clean_(u.ROLE) === sb.ROLES.ADMIN) ||
      users.find(u => sb.clean_(u.STATUS).toLowerCase() === 'active' && sb.clean_(u.ROLE) === sb.ROLES.SUPER_ADMIN) ||
      users.find(u => sb.clean_(u.STATUS).toLowerCase() === 'active' && sb.clean_(u.ROLE) === sb.ROLES.ADMIN);
    if (!activeAdmin) return '';
    // Buat token sesi ephemeral tanpa mencemari SESSION_REGISTRY_V1 (Daftar Sesi Aktif Operator)
    const token = 'eph_' + sb.Utilities.getUuid().replace(/-/g, '') + sb.Utilities.getUuid().replace(/-/g, '').substring(0, 8);
    const nowMs = Date.now();
    const sessionObj = {
      sessionId: 'EPH-' + token.substring(4, 12).toUpperCase(),
      userId: sb.clean_(activeAdmin.USER_ID),
      email: sb.clean_(activeAdmin.EMAIL).toLowerCase(),
      name: sb.clean_(activeAdmin.NAME),
      role: sb.clean_(activeAdmin.ROLE),
      ephemeral: true,
      ttlSeconds: 300,
      issuedAt: new Date(nowMs).toISOString(),
      touchedAt: nowMs,
      expiresAt: new Date(nowMs + 300 * 1000).toISOString()
    };
    sb.CacheService.getScriptCache().put('SESSION_' + token, JSON.stringify(sessionObj), 300);
    return token;
  }

  async function withApiV1Auth(req, res, requiredScope, handler, successStatus = 200) {
    let ephemeralToken = '';
    try {
      const clientIp = extractClientIp(req);
      const authHeader = String(req.headers.authorization || '').trim();
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : String(req.headers['x-session-token'] || '').trim();
      const rawApiKey = String(req.headers['x-api-key'] || '').trim();

      let token = '';
      let authCtx = { authMode: 'session', apiKey: null, allowMgmtIp: true };

      if (rawApiKey) {
        const envKey = String(process.env.CIS_API_KEY || process.env.IPAM_API_KEY || '').trim();
        if (envKey && rawApiKey === envKey) {
          const rl = checkAndRecordRateLimit('env:static', Number(process.env.CIS_API_RATE_LIMIT || 300));
          res.setHeader('X-RateLimit-Limit', String(rl.limit));
          res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
          res.setHeader('X-RateLimit-Reset', String(rl.resetSec));
          if (!rl.allowed) {
            return res.status(429).json({ ok: false, error: 'Rate limit terlampaui. Coba lagi dalam ' + rl.resetSec + ' detik.' });
          }
          ephemeralToken = createInternalAdminSession();
          if (!ephemeralToken) {
            return res.status(401).json({ ok: false, error: 'Tidak ada akun admin aktif untuk menjalankan API Key.' });
          }
          token = ephemeralToken;
          authCtx = {
            authMode: 'env_api_key',
            apiKey: { id: 'ENV', name: 'Environment API Key', keyPrefix: 'env', scopes: ['*'], rateLimitPerMin: rl.limit },
            allowMgmtIp: true
          };
        } else {
          // Verify database-managed API Key (hash-only, scopes, CIDR allowlist, expiry)
          const verified = await runtime.callRpc('apiAuthenticateApiKey_', [rawApiKey, requiredScope || '', clientIp]);
          const rl = checkAndRecordRateLimit('key:' + verified.apiKeyId, verified.rateLimitPerMin);
          res.setHeader('X-RateLimit-Limit', String(rl.limit));
          res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
          res.setHeader('X-RateLimit-Reset', String(rl.resetSec));
          if (!rl.allowed) {
            return res.status(429).json({ ok: false, error: 'Rate limit API Key terlampaui (' + rl.limit + ' req/menit). Coba lagi dalam ' + rl.resetSec + ' detik.' });
          }
          ephemeralToken = createInternalAdminSession();
          if (!ephemeralToken) {
            return res.status(401).json({ ok: false, error: 'Tidak ada akun admin aktif untuk menjalankan API Key.' });
          }
          token = ephemeralToken;
          authCtx = {
            authMode: 'api_key',
            apiKey: {
              id: verified.apiKeyId,
              name: verified.name,
              keyPrefix: verified.keyPrefix,
              scopes: verified.scopes,
              rateLimitPerMin: verified.rateLimitPerMin
            },
            allowMgmtIp: !!verified.allowMgmtIp
          };
          await recordApiKeyUsageThrottled(verified.apiKeyId, clientIp);
        }
      } else if (bearerToken) {
        token = bearerToken;
        authCtx = { authMode: 'session', apiKey: null, allowMgmtIp: true };
      } else {
        return res.status(401).json({
          ok: false,
          error: 'Otentikasi diperlukan. Sertakan header X-API-Key: <API_KEY> atau Authorization: Bearer <sessionToken>.'
        });
      }

      const result = await handler(token, authCtx);
      return res.status(successStatus).json({ ok: true, result });
    } catch (err) {
      const status = mapErrorStatus(err);
      return res.status(status).json({
        ok: false,
        error: String((err && err.message) || err || 'CIS REST API v1 error').replace(/^Error:\s*/i, '')
      });
    } finally {
      if (ephemeralToken) {
        try {
          runtime.sandbox.CacheService.getScriptCache().remove('SESSION_' + ephemeralToken);
        } catch (_e) {}
      }
    }
  }

  // ---- DISCOVERY & OPENAPI ----
  app.get('/api/v1/openapi.json', (req, res) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').trim();
    const baseUrl = host ? `${proto}://${host}/api/v1` : '/api/v1';
    res.json(buildOpenApiSpec(baseUrl));
  });

  app.get('/api/v1/status', (req, res) => withApiV1Auth(req, res, '', async (_token, authCtx) => ({
    app: 'WizeHub CIS External API',
    version: '1.3.0',
    authMode: authCtx.authMode,
    apiKey: authCtx.apiKey,
    timestamp: new Date().toISOString()
  })));

  // ---- FULL-SECTION UNIFIED VERIFICATION & HEALTH AUDIT ----
  app.get('/api/v1/check/all', (req, res) => withApiV1Auth(req, res, '', (token, authCtx) =>
    runtime.callRpc('apiRunFullSectionCheck_', [token, {
      sections: req.query.sections || '',
      includeData: req.query.includeData === 'true' || req.query.includeData === '1',
      limit: Math.min(100, Math.max(1, parseInt(req.query.limit || '15', 10))),
      allowedScopes: (authCtx.apiKey && Array.isArray(authCtx.apiKey.scopes)) ? authCtx.apiKey.scopes : ['*'],
      allowMgmtIp: !!authCtx.allowMgmtIp
    }])
  ));

  app.get('/api/v1/check/:section', (req, res) => withApiV1Auth(req, res, '', (token, authCtx) =>
    runtime.callRpc('apiCheckSingleSection_', [token, req.params.section, {
      includeData: req.query.includeData !== 'false' && req.query.includeData !== '0',
      limit: Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10))),
      allowedScopes: (authCtx.apiKey && Array.isArray(authCtx.apiKey.scopes)) ? authCtx.apiKey.scopes : ['*'],
      allowMgmtIp: !!authCtx.allowMgmtIp
    }])
  ));

  // ---- EXECUTIVE SUMMARY, GLOBAL SEARCH, TOPOLOGY, CAPACITY, DATA QUALITY, NOTIFICATIONS & AUDIT ----
  app.get('/api/v1/summary', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetExternalSummary_', [token])
  ));

  app.get('/api/v1/search', (req, res) => withApiV1Auth(req, res, 'customers:read', async (token, authCtx) => {
    const q = String(req.query.q || req.query.search || '').trim();
    const out = await runtime.callRpc('apiGlobalSearch', [token, q, {
      mode: req.query.mode || 'auto',
      category: req.query.category || 'all',
      limit: Math.min(25, Math.max(3, parseInt(req.query.limit || '10', 10) || 10))
    }]);
    if (!out || !Array.isArray(out.items)) return out;
    const scopes = authCtx.apiKey && Array.isArray(authCtx.apiKey.scopes) ? authCtx.apiKey.scopes : ['*'];
    const hasWild = scopes.includes('*');
    const canInv = hasWild || scopes.includes('inventory:read');
    const canConn = hasWild || scopes.includes('interconnections:read');
    const canIpam = hasWild || scopes.includes('ipam:read');
    const sb = runtime.sandbox;
    const mgmtIpSet = !authCtx.allowMgmtIp
      ? new Set((sb.readObjects_(sb.DB.SWITCH) || []).map(s => String(s.MANAGEMENT_IP || '').trim()).filter(Boolean))
      : null;

    const filteredItems = out.items.filter(it => {
      if ((it.category === 'switches' || it.category === 'ports') && !canInv) return false;
      if (it.category === 'connections' && !canConn) return false;
      if (it.category === 'ipam' && !canIpam) return false;
      if (!authCtx.allowMgmtIp && it.type === 'switch' && q && mgmtIpSet && mgmtIpSet.has(q)) {
        const titleLow = String(it.title || '').toLowerCase();
        if (!titleLow.includes(q.toLowerCase())) return false;
      }
      return true;
    }).map(it => {
      let copy = it;
      if (!authCtx.allowMgmtIp && copy.type === 'switch' && copy.subtitle) {
        copy = Object.assign({}, copy, { subtitle: String(copy.subtitle).replace(/\bIP:\s*\S+/g, 'IP: Restricted') });
      }
      if (!canInv && !canConn && copy.type === 'customer' && copy.details && copy.details.bindings) {
        copy = Object.assign({}, copy, { details: Object.assign({}, copy.details, { bindings: [] }) });
      }
      return copy;
    });

    const filteredSim = Array.isArray(out.similarity)
      ? out.similarity.filter(s => {
          if (s.kind === 'customer_fuzzy') return true;
          return canInv || canConn;
        })
      : [];

    const counts = { customers: 0, ports: 0, switches: 0, connections: 0, ipam: 0 };
    filteredItems.forEach(it => { if (counts[it.category] !== undefined) counts[it.category]++; });
    return Object.assign({}, out, { items: filteredItems, totalMatches: filteredItems.length, counts, similarity: filteredSim });
  }));

  app.get('/api/v1/topology', (req, res) => withApiV1Auth(req, res, 'interconnections:read', async (token, authCtx) => {
    const out = await runtime.callRpc('apiGetNetworkTopology', [token, {
      dcId: req.query.dcId || req.query.dataCenterId || '',
      category: req.query.category || 'ALL',
      search: req.query.search || req.query.q || ''
    }]);
    if (!authCtx.allowMgmtIp && out && Array.isArray(out.nodes)) {
      out.nodes = out.nodes.map(n => Object.assign({}, n, { managementIp: n.managementIp ? 'Restricted' : '' }));
    }
    return out;
  }));

  app.get('/api/v1/topology/mstp-trace', (req, res) => withApiV1Auth(req, res, 'interconnections:read', async (token) => {
    return runtime.callRpc('apiTraceVlanMstpPath', [token, {
      query: req.query.query || req.query.q || '',
      vlanId: req.query.vlanId || req.query.vlan || '',
      instanceId: req.query.instanceId !== undefined ? req.query.instanceId : '',
      failedLinkId: req.query.failedLinkId || '',
      dcId: req.query.dcId || req.query.dataCenterId || ''
    }]);
  }));

  app.get('/api/v1/topology/manual-links', (req, res) => withApiV1Auth(req, res, 'interconnections:read', token =>
    runtime.callRpc('apiGetTopologyManualLinks', [token])
  ));

  app.post('/api/v1/topology/manual-links', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSaveTopologyManualLink', [token, req.body || {}]), 201
  ));

  app.delete('/api/v1/topology/manual-links/:id', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiDeleteTopologyManualLink', [token, req.params.id])
  ));

  app.get('/api/v1/capacity', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetCapacityPlanning', [token, {}])
  ));

  app.get('/api/v1/data-quality/issues', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetDataIssues', [token, {
      severity: req.query.severity || '',
      status: req.query.status || '',
      customerId: req.query.customerId || '',
      search: req.query.search || req.query.q || ''
    }])
  ));

  app.get('/api/v1/data-quality/technical-mismatches', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiAuditTechnicalMismatches', [token, {
      confidence: req.query.confidence || 'ALL',
      search: req.query.search || req.query.q || ''
    }])
  ));

  app.get('/api/v1/data-quality/hygiene', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiAuditDataHygiene', [token, {}])
  ));

  app.get('/api/v1/data-quality/non-customers', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiAuditNonCustomerInfra', [token, {
      category: req.query.category || 'ALL',
      confidence: req.query.confidence || 'ALL',
      search: req.query.search || req.query.q || ''
    }])
  ));

  app.get('/api/v1/notifications', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetExternalNotifications_', [token, {
      category: req.query.category || 'all',
      unreadOnly: req.query.unreadOnly === 'true' || req.query.unreadOnly === '1',
      limit: parseInt(req.query.limit || '100', 10)
    }])
  ));

  app.get('/api/v1/reports/sla-monthly', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetSlaMonthlyReport', [token, {
      days: parseInt(req.query.days || req.query.periodDays || '30', 10) || 30,
      dcId: req.query.dcId || '',
      corridor: req.query.corridor || ''
    }])
  ));

  app.get('/api/v1/reports/:type', (req, res) => withApiV1Auth(req, res, 'reports:read', (token, authCtx) =>
    runtime.callRpc('apiGetExternalReport_', [token, req.params.type, {
      search: req.query.search || req.query.q || '',
      status: req.query.status || '',
      customerType: req.query.customerType || '',
      sourceSheet: req.query.sourceSheet || '',
      page: parseInt(req.query.page || '1', 10),
      pageSize: Math.min(500, Math.max(1, parseInt(req.query.pageSize || '100', 10))),
      allowMgmtIp: !!authCtx.allowMgmtIp
    }])
  ));

  app.get('/api/v1/audit-logs', (req, res) => withApiV1Auth(req, res, 'reports:read', token =>
    runtime.callRpc('apiGetAuditLogs', [token, {
      entityType: req.query.entityType || '',
      action: req.query.action || '',
      search: req.query.search || req.query.q || '',
      page: parseInt(req.query.page || '1', 10),
      pageSize: Math.min(200, Math.max(1, parseInt(req.query.pageSize || '50', 10)))
    }])
  ));

  // ---- ADMINISTRATION & SETTINGS (SANITIZED) ----
  app.get('/api/v1/settings/overview', (req, res) => withApiV1Auth(req, res, 'settings:read', token =>
    runtime.callRpc('apiGetExternalAdminOverview_', [token])
  ));

  app.get('/api/v1/settings/users', (req, res) => withApiV1Auth(req, res, 'settings:read', async token => {
    const ov = await runtime.callRpc('apiGetExternalAdminOverview_', [token]);
    return { total: ov.users.length, items: ov.users };
  }));

  app.get('/api/v1/settings/sessions', (req, res) => withApiV1Auth(req, res, 'settings:read', token =>
    runtime.callRpc('apiGetActiveSessions', [token, { userId: req.query.userId || '' }])
  ));

  app.get('/api/v1/settings/validation-rules', (req, res) => withApiV1Auth(req, res, 'settings:read', async token => {
    const items = await runtime.callRpc('apiGetValidationRules', [token]);
    return { total: items.length, items };
  }));

  app.get('/api/v1/settings/references', (req, res) => withApiV1Auth(req, res, 'settings:read', async token => {
    const items = await runtime.callRpc('apiGetReferences', [token, String(req.query.category || '')]);
    return { total: items.length, items };
  }));

  app.get('/api/v1/settings/sync-status', (req, res) => withApiV1Auth(req, res, 'settings:read', token =>
    runtime.callRpc('apiGetSyncStatus', [token])
  ));

  // ---- CUSTOMERS ----
  app.get('/api/v1/customers', (req, res) => withApiV1Auth(req, res, 'customers:read', token =>
    runtime.callRpc('apiGetCustomers', [token, {
      search: req.query.search || req.query.q || '',
      externalId: req.query.externalId || req.query.idPelanggan || '',
      paymentScheme: req.query.paymentScheme || '',
      splitPaymentOnly: req.query.splitPaymentOnly === 'true' || req.query.splitPaymentOnly === '1',
      customerType: req.query.customerType || '',
      customerStatus: req.query.status || req.query.customerStatus || '',
      city: req.query.city || '',
      sourceSheet: req.query.sourceSheet || '',
      completenessStatus: req.query.completeness || req.query.completenessStatus || '',
      page: parseInt(req.query.page || '1', 10),
      pageSize: Math.min(500, Math.max(1, parseInt(req.query.pageSize || '50', 10)))
    }])
  ));

  app.get('/api/v1/customers/duplicates', (req, res) => withApiV1Auth(req, res, 'customers:read', token =>
    runtime.callRpc('apiAuditCustomerDuplicates', [token])
  ));

  app.get('/api/v1/customers/:id', (req, res) => withApiV1Auth(req, res, 'customers:read', token =>
    runtime.callRpc('apiGetCustomerDetail', [token, req.params.id])
  ));

  app.get('/api/v1/customers/:id/payment-splits', (req, res) => withApiV1Auth(req, res, 'customers:read', async token => {
    const det = await runtime.callRpc('apiGetCustomerDetail', [token, req.params.id]);
    return {
      customerId: det.canonicalCustomerId || (det.customer && det.customer.CUSTOMER_ID) || req.params.id,
      resolvedFromMergedId: det.resolvedFromMergedId || '',
      companyName: det.customer ? (det.customer.COMPANY_NAME || det.customer.CUSTOMER_NAME) : '',
      paymentSummary: det.paymentSummary || null
    };
  }));

  app.get('/api/v1/customers/:id/interactions', (req, res) => withApiV1Auth(req, res, 'customers:read', token =>
    runtime.callRpc('apiGetExternalInteractions_', [token, {
      customerId: req.params.id,
      status: req.query.status || '',
      limit: parseInt(req.query.limit || '200', 10)
    }])
  ));

  app.get('/api/v1/interactions', (req, res) => withApiV1Auth(req, res, 'customers:read', token =>
    runtime.callRpc('apiGetExternalInteractions_', [token, {
      customerId: req.query.customerId || '',
      status: req.query.status || req.query.followUpStatus || '',
      search: req.query.search || req.query.q || '',
      limit: parseInt(req.query.limit || '200', 10)
    }])
  ));

  // ---- BUNDLING & SITES ----
  app.get('/api/v1/bundling', (req, res) => withApiV1Auth(req, res, 'bundling:read', token =>
    runtime.callRpc('apiGetReconciliationOverview', [token, {
      search: req.query.search || req.query.q || '',
      status: req.query.status || ''
    }])
  ));

  app.get('/api/v1/sites', (req, res) => withApiV1Auth(req, res, 'bundling:read', async token => {
    const cid = String(req.query.customerId || '').trim();
    if (cid) {
      const siteRes = await runtime.callRpc('apiGetCustomerSites', [token, cid]);
      const items = Array.isArray(siteRes) ? siteRes : ((siteRes && siteRes.sites) || []);
      return { total: items.length, siteStats: siteRes && siteRes.siteStats ? siteRes.siteStats : null, items };
    }
    const sb = runtime.sandbox;
    const allSites = (sb.readObjects_(sb.DB.SITES) || [])
      .filter(s => !sb.isTrue_(s.IS_DELETED))
      .map(s => sb.toClientObject_(s));
    const q = String(req.query.search || req.query.q || '').trim().toLowerCase();
    const st = String(req.query.status || '').trim().toLowerCase();
    const filtered = allSites.filter(s => {
      if (st && String(s.SITE_STATUS || '').toLowerCase() !== st) return false;
      if (q) {
        const hay = [s.SITE_RECORD_ID, s.CUSTOMER_ID, s.COMPANY_NAME, s.SITE_NAME, s.IP_ADDRESS, s.NO_FB, s.INSTALL_ADDRESS].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { total: filtered.length, items: filtered };
  }));

  // ---- DATA CENTER & NETWORK INVENTORY (SANITIZED) ----
  app.get('/api/v1/inventory/overview', (req, res) => withApiV1Auth(req, res, 'inventory:read', (token, authCtx) =>
    runtime.callRpc('apiGetExternalInventory_', [token, authCtx.allowMgmtIp])
  ));

  app.get('/api/v1/inventory/data-centers', (req, res) => withApiV1Auth(req, res, 'inventory:read', async (token, authCtx) => {
    const inv = await runtime.callRpc('apiGetExternalInventory_', [token, authCtx.allowMgmtIp]);
    return { total: inv.dataCenters.length, items: inv.dataCenters };
  }));

  app.get('/api/v1/inventory/racks', (req, res) => withApiV1Auth(req, res, 'inventory:read', async (token, authCtx) => {
    const inv = await runtime.callRpc('apiGetExternalInventory_', [token, authCtx.allowMgmtIp]);
    const dcId = String(req.query.dcId || '').trim();
    const st = String(req.query.status || '').trim().toLowerCase();
    const items = inv.racks.filter(r => {
      if (dcId && String(r.DC_ID || '') !== dcId) return false;
      if (st && String(r.STATUS || '').toLowerCase() !== st) return false;
      return true;
    });
    return { total: items.length, items };
  }));

  app.get('/api/v1/inventory/switches', (req, res) => withApiV1Auth(req, res, 'inventory:read', async (token, authCtx) => {
    const inv = await runtime.callRpc('apiGetExternalInventory_', [token, authCtx.allowMgmtIp]);
    const rackById = {};
    inv.racks.forEach(r => { rackById[r.RACK_ID] = r; });
    const dcId = String(req.query.dcId || '').trim();
    const rackId = String(req.query.rackId || '').trim();
    const vendor = String(req.query.vendor || '').trim().toLowerCase();
    const q = String(req.query.search || req.query.q || '').trim().toLowerCase();
    const items = inv.switches.filter(sw => {
      const rack = rackById[sw.RACK_ID];
      if (dcId && (!rack || String(rack.DC_ID || '') !== dcId)) return false;
      if (rackId && String(sw.RACK_ID || '') !== rackId) return false;
      if (vendor && !String(sw.VENDOR || '').toLowerCase().includes(vendor)) return false;
      if (q && ![sw.HOSTNAME, sw.VENDOR, sw.MODEL, sw.SWITCH_ID].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    return { total: items.length, items };
  }));

  app.get('/api/v1/inventory/ports', (req, res) => withApiV1Auth(req, res, 'inventory:read', async (token, authCtx) => {
    const inv = await runtime.callRpc('apiGetExternalInventory_', [token, authCtx.allowMgmtIp]);
    const swId = String(req.query.switchId || '').trim();
    const st = String(req.query.status || '').trim().toLowerCase();
    const role = String(req.query.role || '').trim().toLowerCase();
    const vlan = String(req.query.vlanId || '').trim();
    const isLagParam = req.query.isLag !== undefined ? (req.query.isLag === 'true' || req.query.isLag === '1') : null;
    const occParam = req.query.occupied !== undefined ? (req.query.occupied === 'true' || req.query.occupied === '1') : null;
    const q = String(req.query.search || req.query.q || '').trim().toLowerCase();
    const items = (inv.ports || []).filter(p => {
      if (swId && String(p.SWITCH_ID || '') !== swId) return false;
      if (st && String(p.OPERATIONAL_STATUS || '').toLowerCase() !== st) return false;
      if (role && String(p.PORT_ROLE || '').toLowerCase() !== role) return false;
      if (isLagParam !== null && Boolean(p.IS_BONDING) !== isLagParam) return false;
      if (occParam !== null && Boolean(p.IS_OCCUPIED) !== occParam) return false;
      if (vlan) {
        const vHay = [p.VLAN_ID, p.NATIVE_VLAN, p.ALLOWED_VLANS].join(',');
        if (!vHay.split(/[,\s]+/).includes(vlan)) return false;
      }
      if (q && ![p.PORT_NAME, p.PORT_TYPE, p.NOTES, p.CONNECTED_SUMMARY, p.SWITCH_ID].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    return { total: items.length, items };
  }));

  app.get('/api/v1/inventory/switches/:id/ports', (req, res) => withApiV1Auth(req, res, 'inventory:read', async token => {
    const includeInactive = req.query.includeInactive !== 'false';
    const items = await runtime.callRpc('apiGetPortsBySwitch', [token, req.params.id, includeInactive]);
    return { switchId: req.params.id, total: items.length, items };
  }));

  app.get('/api/v1/inventory/vlans', (req, res) => withApiV1Auth(req, res, 'inventory:read', async token => {
    const swId = String(req.query.switchId || '').trim();
    const vlanFilter = String(req.query.vlanId || '').trim();
    const list = await runtime.callRpc('apiGetAllVlanPolicies', [token, swId]);
    const items = vlanFilter ? list.filter(v => String(v.VLAN_ID || '') === vlanFilter) : list;
    return { total: items.length, items };
  }));

  app.get('/api/v1/inventory/snmp/status', (req, res) => withApiV1Auth(req, res, 'inventory:read', (token, authCtx) =>
    runtime.callRpc('apiGetExternalSnmpStatus_', [token, authCtx.allowMgmtIp, {
      switchId: req.query.switchId || '',
      category: req.query.category || 'all',
      query: req.query.search || req.query.q || ''
    }])
  ));

  app.get('/api/v1/inventory/snmp/traps', (req, res) => withApiV1Auth(req, res, 'inventory:read', token =>
    runtime.callRpc('apiGetSnmpTraps', [token, {
      switchId: req.query.switchId || '',
      category: req.query.category || 'all',
      query: req.query.search || req.query.q || '',
      limit: Math.min(300, Math.max(1, parseInt(req.query.limit || '100', 10)))
    }])
  ));

  app.get('/api/v1/telemetry/history', (req, res) => withApiV1Auth(req, res, 'inventory:read', token =>
    runtime.callRpc('apiGetTelemetryHistory', [token, {
      switchId: String(req.query.switchId || '').trim(),
      portId: String(req.query.portId || '').trim(),
      range: String(req.query.range || '24h').trim(),
      rangeHours: req.query.rangeHours ? parseInt(req.query.rangeHours, 10) : undefined
    }])
  ));

  // ---- INTERCONNECTIONS & LOCAL LOOP ----
  app.get('/api/v1/interconnections', (req, res) => withApiV1Auth(req, res, 'interconnections:read', token =>
    runtime.callRpc('apiGetInterconnections', [token, {
      customerId: req.query.customerId || '',
      dataCenterId: req.query.dcId || req.query.dataCenterId || '',
      switchId: req.query.switchId || '',
      vlanId: req.query.vlanId || '',
      status: req.query.status || '',
      search: req.query.search || req.query.q || ''
    }])
  ));

  // ---- IPAM READ & WRITE ----
  app.get('/api/v1/ipam/dashboard', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetIpamOverview', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      role: req.query.role || '',
      search: req.query.search || ''
    }])
  ));

  app.get('/api/v1/ipam/search', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiLookupIpam', [token, String(req.query.q || req.query.search || '')])
  ));

  app.get('/api/v1/ipam/prefixes', (req, res) => withApiV1Auth(req, res, 'ipam:read', async token => {
    const ov = await runtime.callRpc('apiGetIpamOverview', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      role: req.query.role || '',
      search: req.query.search || ''
    }]);
    return { summary: ov.summary, entityCounts: ov.entityCounts, prefixes: ov.subnets };
  }));

  app.get('/api/v1/ipam/addresses', (req, res) => withApiV1Auth(req, res, 'ipam:read', async token => {
    const ov = await runtime.callRpc('apiGetIpamOverview', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      dcId: req.query.dcId || '',
      search: req.query.search || req.query.q || ''
    }]);
    const cid = String(req.query.customerId || '').trim();
    const st = String(req.query.status || '').trim().toLowerCase();
    const list = (ov.addresses || []).filter(a => {
      if (cid && String(a.CUSTOMER_ID || '') !== cid) return false;
      if (st && String(a.STATUS || '').toLowerCase() !== st) return false;
      return true;
    });
    return { total: list.length, totalUnfiltered: ov.totalFilteredAddresses || list.length, addresses: list };
  }));

  app.post('/api/v1/ipam/prefixes', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSaveIpamSubnet', [token, req.body || {}]), 201
  ));

  app.delete('/api/v1/ipam/prefixes/:id', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiDeleteIpamSubnet', [token, req.params.id, req.query.force === 'true'])
  ));

  app.get('/api/v1/ipam/prefixes/:id/grid', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetIpamSubnetDetail', [token, req.params.id])
  ));

  app.post('/api/v1/ipam/prefixes/:id/split', (req, res) => withApiV1Auth(req, res, 'ipam:write', token => {
    const body = req.body || {};
    return runtime.callRpc('apiSplitIpamSubnet', [token, req.params.id, body.targetPrefixLen || body.prefixLen || 29, body]);
  }, 201));

  app.post('/api/v1/ipam/prefixes/merge', (req, res) => withApiV1Auth(req, res, 'ipam:write', token => {
    const body = req.body || {};
    return runtime.callRpc('apiMergeIpamSubnets', [token, body.subnetIdA, body.subnetIdB, body.ticketNo || '']);
  }));

  app.get('/api/v1/ipam/smart-find', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiSmartFindFreeBlocks', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      dcId: req.query.dcId || '',
      prefixLen: parseInt(req.query.prefixLen || req.query.size || '29', 10),
      limit: parseInt(req.query.limit || '5', 10)
    }])
  ));

  app.post('/api/v1/ipam/assign', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSaveIpamAddress', [token, req.body || {}]), 201
  ));

  app.post('/api/v1/ipam/addresses/:id/reclaim', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiReclaimIpamRecord', [token, Object.assign({}, req.body || {}, { recordType: 'ADDRESS', recordId: req.params.id })])
  ));

  app.post('/api/v1/ipam/prefixes/:id/reclaim', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiReclaimIpamRecord', [token, Object.assign({}, req.body || {}, { recordType: 'SUBNET', recordId: req.params.id })])
  ));

  app.get('/api/v1/ipam/addresses/:id/config-snippet', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGenerateIpamConfigSnippet', [token, {
      recordType: 'ADDRESS',
      recordId: req.params.id,
      vendor: req.query.vendor || 'mikrotik',
      interfaceName: req.query.interfaceName || '',
      vlanId: req.query.vlanId || ''
    }])
  ));

  app.get('/api/v1/ipam/prefixes/:id/config-snippet', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGenerateIpamConfigSnippet', [token, {
      recordType: 'SUBNET',
      recordId: req.params.id,
      vendor: req.query.vendor || 'mikrotik',
      interfaceName: req.query.interfaceName || '',
      vlanId: req.query.vlanId || ''
    }])
  ));

  app.get('/api/v1/ipam/audit-logs', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetIpamAuditLogs', [token, {
      search: req.query.search || req.query.q || '',
      limit: parseInt(req.query.limit || '100', 10)
    }])
  ));

  app.post('/api/v1/ipam/normalize-entities', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiNormalizeIpamEntities', [token, req.body || { createAggregates: true }])
  ));

  const handleIpamPrefixAnalytics = (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetIpamSlashAnalytics', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      vrf: req.query.vrf || '',
      dcId: req.query.dcId || '',
      prefixLen: req.query.prefixLen || req.query.slash || '',
      source: req.query.source || '',
      search: req.query.search || req.query.q || ''
    }])
  );
  app.get('/api/v1/ipam/prefix-analytics', handleIpamPrefixAnalytics);
  app.get('/api/v1/ipam/slash-analytics', handleIpamPrefixAnalytics);

  app.get('/api/v1/ipam/reconciliation', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetExternalIpamReconciliation_', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      search: req.query.search || req.query.q || '',
      limit: parseInt(req.query.limit || '100', 10)
    }])
  ));

  app.get('/api/v1/ipam/audit', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetExternalIpamAudit_', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      includeCrossEntity: req.query.includeCrossEntity === 'true' || req.query.includeCrossEntity === '1',
      regionCode: req.query.regionCode || req.query.region || '',
      limit: parseInt(req.query.limit || '100', 10)
    }])
  ));

  app.post('/api/v1/ipam/consolidate-clusters', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiConsolidateIpamHostClusters', [token, req.body || {}])
  ));

  app.get('/api/v1/ipam/availability', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiGetIpamFreeAvailability', [token, {
      ownerEntity: req.query.ownerEntity || req.query.entity || '',
      regionCode: req.query.regionCode || req.query.region || '',
      dcId: req.query.dcId || '',
      vrf: req.query.vrf || '',
      prefixLen: parseInt(req.query.prefixLen || req.query.slash || '29', 10),
      quantity: parseInt(req.query.quantity || '1', 10),
      candidateLimit: parseInt(req.query.limit || '12', 10),
      strategy: req.query.strategy || 'best-fit'
    }])
  ));

  app.post('/api/v1/ipam/provision', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiProvisionFreeIpBlocks', [token, req.body || {}]), 201
  ));

  const maskRouterObj = (rt, allowMgmtIp) => {
    if (!rt || typeof rt !== 'object') return rt;
    const copy = Object.assign({}, rt);
    delete copy.snmpCommunity;
    if (!allowMgmtIp && copy.managementIp) copy.managementIp = 'Restricted';
    return copy;
  };

  app.get('/api/v1/ipam/routers', (req, res) => withApiV1Auth(req, res, 'ipam:read', async (token, authCtx) => {
    const out = await runtime.callRpc('apiGetIpamRouters', [token]);
    const allowMgmt = !!(authCtx && authCtx.allowMgmtIp);
    if (out && Array.isArray(out.routers)) {
      out.routers = out.routers.map(r => maskRouterObj(r, allowMgmt));
    }
    return out;
  }));

  app.post('/api/v1/ipam/routers', (req, res) => withApiV1Auth(req, res, 'ipam:write', async (token, authCtx) => {
    const out = await runtime.callRpc('apiSaveIpamRouter', [token, req.body || {}]);
    const allowMgmt = !!(authCtx && authCtx.allowMgmtIp);
    if (out && out.router) {
      out.router = maskRouterObj(out.router, allowMgmt);
    }
    return out;
  }, 201));

  app.delete('/api/v1/ipam/routers/:id', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiDeleteIpamRouter', [token, req.params.id])
  ));

  app.post('/api/v1/ipam/routers/:id/sync', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSyncIpamRouterSnmp', [token, req.params.id])
  ));

  app.post('/api/v1/ipam/verify-live', (req, res) => withApiV1Auth(req, res, 'ipam:read', token =>
    runtime.callRpc('apiVerifyIpamCandidatesLive', [token, req.body || {}])
  ));

  // ---- REGIONAL / L2 DOMAIN VLAN DATABASE (2-4094) ----
  app.get('/api/v1/vlans', (req, res) => withApiV1Auth(req, res, 'interconnections:read', token =>
    runtime.callRpc('apiGetExternalVlanOverview_', [token, {
      domainKey: req.query.domainKey || req.query.domain || '',
      dcId: req.query.dcId || '',
      switchId: req.query.switchId || '',
      status: req.query.status || '',
      search: req.query.search || ''
    }])
  ));

  app.get('/api/v1/vlans/availability', (req, res) => withApiV1Auth(req, res, 'interconnections:read', token =>
    runtime.callRpc('apiCheckExternalVlanAvailability_', [token, {
      domainKey: req.query.domainKey || req.query.domain || '',
      dcId: req.query.dcId || '',
      checkVlan: req.query.checkVlan || '',
      rangeStart: req.query.rangeStart || '',
      rangeEnd: req.query.rangeEnd || '',
      count: req.query.count || '',
      contiguous: req.query.contiguous || '',
      includeIdleSwitch: req.query.includeIdleSwitch || ''
    }])
  ));

  app.post('/api/v1/vlans/bookings', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSaveVlanBooking', [token, req.body || {}])
  , 201));

  app.post('/api/v1/vlans/sync', (req, res) => withApiV1Auth(req, res, 'ipam:write', token =>
    runtime.callRpc('apiSyncVlansFromAllSwitches', [token])
  ));
}

module.exports = { mountRestApiV1, buildOpenApiSpec };
