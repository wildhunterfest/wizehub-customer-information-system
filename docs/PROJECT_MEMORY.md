# WizeHub CIS — Project Memory, Architecture & Audit Ledger

> **Purpose:** Persistent institutional memory for **WizeHub — Customer Information System (CIS)**. Read this document before auditing, debugging, or extending the system so any engineer or AI model has complete historical context without re-reading the entire codebase from scratch.
>
> **Rule:** Every completed feature, bug fix, audit, schema update, or MIB/API change MUST be logged in **Section 6 (Chronological Change & Audit Log)** before pushing to GitHub.

---

## 1. Production Deployment & Runtime Topology

- **Repository:** `https://github.com/wildhunterfest/wizehub-customer-information-system.git`
- **Production Branch:** `nodejs-sql` (tracks `main` via clean merges + Node.js/MySQL runtime layer)
- **Live On-Premises Server:** Ubuntu Linux (`/var/www/CustomerApp`), managed by **Supervisor** (`customer-app`), listening on `http://127.0.0.1:3000` behind **Nginx** (`cust-info.winteraccess.id`).
- **Database:** Local **MySQL** with 20 core domain tables (1:1 aligned with `src/backend/Config.js` `HEADERS` + `ROW_SEQ` ordering column) + `KV_STORE` + `SNMP_TELEMETRY_HISTORY` (7-day time-series).
- **Standard Update Command (Zero New Dependencies):**
  ```bash
  cd /var/www/CustomerApp
  git pull origin nodejs-sql
  supervisorctl restart customer-app
  ```
- **Verification Commands:**
  - `main`: `node tests/run_tests.js` (38 stages)
  - `nodejs-sql`: `node tests/run_tests.js` (38 stages) + `node tests/test_nodejs_mysql.js` (21 stages)

---

## 2. Database Tables & Key Settings

### Core 20 Tables (`Config.js` `DB` & `lib/mysqlStore.js`)
1. `USERS` — Operators, PBKDF2 password hashes/salts, roles (`Super Admin`, `Admin`, `Staff`, `Viewer`), `PERMISSIONS_JSON`.
2. `MASTER_PELANGGAN` — Canonical customer directory (~80 synced ERP columns via `EXTENDED_FIELDS_JSON`, multi-entity `CIFO`/`SIMAYA`/`FORTIVA`).
3. `PELANGGAN_SITES` — Multi-site bundling branches (strictly for 2+ physical sites; Split Payment uses `PaymentSchemeService.js` instead).
4. `INTERKONEKSI` — Customer Local Loop bindings (`DC → Rack → Switch → Port → VLAN`).
5. `MASTER_DC` — Data Center / POP catalog.
6. `MASTER_RACK` — Rack catalog + physical specs (`RACK_TYPE`, `POWER_CAPACITY`, `TYPE_MMR`, `TENANT`).
7. `MASTER_SWITCH` — Switch inventory, SNMPv1/v2c/v3 config (`SNMP_VERSION`, `SNMP_COMMUNITY`, `SNMP_V3_CONFIG_JSON`), `SNMP_IFINDEX_MAP_JSON`, `SNMP_TELEMETRY_JSON` (live metrics, ports, LAG, FDB MACs, MSTP, 48-point switch ring).
8. `MASTER_PORT` — Physical & logical LAG/Bonding ports, `PORT_ROLE` (`Client` vs `Uplink`), `BONDING_GROUP`, `OPERATIONAL_STATUS`.
9. `MASTER_VLAN` — Switch VLAN policies.
10. `SNMP_TRAPS` — SNMP event/trap history (`linkDown`, `linkUp`, `coldStart`, `snmpDown`, `opticWarn`, `portErrors`, etc.; capped at 1,500 rows).
11. `IPAM_SUBNETS` — Hierarchical IPv4/IPv6 CIDR blocks (multi-entity, VRF, anti-overlap HTTP 409).
12. `IPAM_ADDRESSES` — Host/prefix IP allocations, quarantine/reclaim lifecycle, CIS customer links, ARP discovery.
13. `DATA_ISSUES` — Data Quality Watchdog issue records.
14. `NOTIFICATIONS` — Notification Center feed (SNMP alerts + Data Quality alerts).
15. `VALIDATION_RULES` — Configurable data validation rules.
16. `INTERAKSI` — Customer interaction & follow-up logs.
17. `MASTER_REFERENSI` — Master dropdown references.
18. `LOG_AKTIVITAS` — Full audit log (retained up to 90 days via daily maintenance).
19. `PENGATURAN` — Key-value application settings (including secret SMTP/Webhook configs, `SNMP_MAINTENANCE_JSON`, `VLAN_BOOKINGS_JSON`, `VLAN_DOMAIN_OVERRIDES_JSON`, `IPAM_ROUTERS_JSON`, `PAYMENT_SPLITS_JSON`).
20. `API_KEYS` — External integration keys (SHA-256 hash-only, scoped permissions, CIDR allowlist, `allowMgmtIp`, expiry, rate limit).

### Additional MySQL-Only Tables (`nodejs-sql`)
- `KV_STORE` — Persistent script properties & session/cache store.
- `SNMP_TELEMETRY_HISTORY` — 6h / 24h / 7d switch & per-port time-series metrics (bps, CPU, Mem, Temp, Rx/Tx dBm, errors, `oper_up` for SLA Uptime calculation; auto-pruned beyond retention days).

---

## 3. REST API v1 Endpoints (`lib/restApiV1.js` + `/api/v1/openapi.json`)

- **Health & Meta:** `GET /health`, `GET /api/v1/openapi.json`, `GET /api/v1/check/all`, `GET /api/v1/check/:section`
- **Search, Topology & Capacity:** `GET /api/v1/search` (`mode=auto|user|vlan|port`), `GET /api/v1/topology`, `GET /api/v1/topology/mstp-trace`, `GET /api/v1/capacity`
- **Customers & Commercial:** `GET /api/v1/customers`, `GET /api/v1/customers/duplicates`, `GET /api/v1/customers/:id`, `GET /api/v1/customers/:id/interactions`, `GET /api/v1/customers/:id/payment-splits`, `GET /api/v1/interactions`, `GET /api/v1/bundling`, `GET /api/v1/sites`
- **Inventory, SNMP & Telemetry:** `GET /api/v1/inventory/{overview,data-centers,racks,switches,ports,vlans}`, `GET /api/v1/inventory/switches/:id/ports`, `GET /api/v1/inventory/snmp/{status,traps}`, `GET /api/v1/telemetry/history`
- **Interconnections & VLAN DB:** `GET /api/v1/interconnections`, `GET /api/v1/vlans`, `GET /api/v1/vlans/availability`, `POST /api/v1/vlans/bookings`, `POST /api/v1/vlans/sync`
- **IPAM & Router Gateway:** `GET /api/v1/ipam/{dashboard,prefixes,addresses,search,prefix-analytics,slash-analytics,availability,reconciliation,audit,smart-find}`, `POST /api/v1/ipam/{prefixes,provision,verify-live}`, `GET|POST /api/v1/ipam/routers`, `DELETE /api/v1/ipam/routers/:id`, `POST /api/v1/ipam/routers/:id/sync`
- **Data Quality, Reports & Settings:** `GET /api/v1/data-quality/{issues,technical-mismatches,hygiene,non-customers}`, `GET /api/v1/notifications`, `GET /api/v1/reports/:type`, `GET /api/v1/audit-logs`, `GET /api/v1/settings/{overview,users,validation-rules,references,sync-status}`

---

## 4. Verified Multi-Vendor SNMP & MIB Architecture (`lib/snmpPoller.js`)

- **Versions:** SNMPv1, SNMPv2c (`GetBulk` with automatic mid-walk `GetNext` step-down on MTU drops), Auto fallback, and **native zero-dependency SNMPv3 USM** (`noAuthNoPriv`, `authNoPriv` MD5/SHA/SHA-256, `authPriv` AES-128-CFB/DES-CBC with RFC 3414 Engine Discovery).
- **Tiered Polling:**
  - **Fast Tier (every 60s):** `sysUpTime`, `ifDescr`, `ifType`, `ifName`, `ifOperStatus` (RFC 2863 `3..7` mapped to `Down`), `ifHighSpeed`/`ifSpeed`, `ifLastChange` (port uptime), 64-bit `ifHCInOctets`/`ifHCOutOctets`, `ifInErrors`/`ifOutErrors`/`ifInDiscards`, `ifAlias` (live description sync).
  - **Slow Tier (initial poll, manual `↻ SNMP`, or every 10 min):** Identity (`sysDescr`, `sysObjectID`, `entPhysical*`), 6-layer LAG/Bonding (`ifStackStatus` 1/2-hop, `dot3ad`, Cisco PAgP/LAG, Huawei `hwTrunk`), VLAN membership (Q-BRIDGE + Cisco VTP/VM/Trunk), LLDP/CDP neighbors, FDB MAC tables (`dot1qTpFdbPort` / `dot1dTpFdbPort`), Optical DDM/DOM (Huawei, Juniper, MikroTik, Entity-Sensor), CPU/Mem/Temp health, and **Multi-Vendor MSTP**.
- **Verified Multi-Vendor MSTP OIDs:**
  - **Universal `BRIDGE-MIB` (CIST 0):** `1.3.6.1.2.1.17.1.1` (Bridge MAC), `.17.2.2` (Priority), `.17.2.5` (DesignatedRoot), `.17.2.6` (RootCost), `.17.2.7` (RootPort), `.17.2.15.1.{3,5,8,11}` (Port State/Cost/DesgBridge). Automatically infers `Root`/`Designated`/`Alternate`/`Backup` roles.
  - **Official Huawei `HUAWEI-MSTP-MIB`:** Oper/Admin Region `.4.1.11`/`.9`, Revision `.4.1.12`/`.10`, Instance Table `.4.1.19.1.{3,4,5,6,9,10,11,12}` (256B Low/High VLAN bitmasks), Port Table `.4.1.20.1.{2,4,33}` (`hwMstpiState` `1=Disabled,2=Discarding,4=Learning,5=Forwarding`; `hwMstpiPortRole` `1=Disabled,2=Alternate,3=Backup,4=Root,5=Designated,6=Master`). **Warning:** `.4.1.2` is `hwMstpMode` (`3=mstp`), NOT region name!
  - **Standard `IEEE8021-MSTP-MIB` (Arista EOS, Juniper, Dell, Aruba, Cumulus):** `1.3.111.2.802.1.1.6.1.{2,4,7}.1.*` (note: `Vids0..3` bit 0 is **1-based** VLAN 1!).
  - **Cisco `CISCO-STP-EXTENSIONS-MIB`:** `1.3.6.1.4.1.9.9.82.1.{11,12}.*`.
  - **Ruijie `RUIJIE-MSTP-MIB`:** `1.3.6.1.4.1.4881.1.1.10.2.16.1.*` + CIST `BRIDGE-MIB` fallback.
  - **Guards:** Reject VLAN bitmasks `< 64` bytes; sanitize bare numeric region artifacts & rev `>= 65535`; skip unconfigured empty MSTIs (`instId > 0` with 0 VLANs and 0 active ports); apply per-side CIST boundary fallback in `OperationsInsightsService.js` when an MSTP switch links to a CIST-only peer.

---

## 5. Geographic Backbone Corridor Map (West → East)

Used by `classifyTopologyGeoCorridor_` (`OperationsInsightsService.js`) and Topology Map 2.0 default layout (`corridor` in `Scripts.html`):
1. **`01 · JAKARTA CORE` (`JKT`, order 10):** Cyber 1 / APJII / IIX (`11`) → IDC Duren Tiga / Area31 (`12`) → Jakarta lainnya (`13`).
2. **`02 · BEKASI & PANTURA` (`BKS_PNT`, order 20):** Bodetabek (`21`) → Bekasi / Cikarang / Hexa ILG (`22`) → Karawang / Purwakarta (`23`) → Subang (`24`) → Cirebon / Indramayu (`25`).
3. **`03 · BANDUNG RAYA` (`BDG`, order 30):** BBU APJII / BBU Neuviz (`31`) → CNDC / Neucentrix / Monex / Lembong (`32`) → Bandung Kota / Cimahi (`33`) → Soreang / Bandung Selatan / Sumedang (`34`).
4. **`04 · PRIANGAN TIMUR` (`PRI_TIM`, order 40):** Garut / Cimanuk (`41`) → Tasikmalaya / Singaparna (`42`) → Ciamis (`43`) → Banjar / Pangandaran (`44`).
5. **`05 · AREA / POP LAINNYA` (`OTHER`, order 50):** Shown only when non-empty.

---

## 6. Chronological Change & Audit Log

### 2026-12 — Production Server Migration & SNMP Multi-Vendor Foundation
- Migrated WizeHub CIS to on-premises Node.js + Express + MySQL (`/var/www/CustomerApp`, Supervisor `customer-app`, Nginx). Fixed legacy MySQL `ER_BAD_FIELD_ERROR` (`ROW_SEQ`) via automatic schema migration in `lib/mysqlStore.js`.
- Built pure-Node UDP SNMP active poller (`lib/snmpPoller.js`) & trap receiver (`lib/snmpTrapReceiver.js`): SNMP version selector (`v2c`/`v1`/`auto`), 30+ vendor `SwitchCatalog.js` port profiles, 6-layer LAG/Bonding auto-discovery, 64-bit traffic bps, optical DDM/DOM, CPU/Mem/Temp, LLDP/CDP, FDB MAC tables, and Notification Center alerts for port down / SNMP down / switch reboot / optic & CRC thresholds.
- Updated all UI terminology from legacy Google Apps Script phrasing to on-premises server terminology.

### 2026-12 — IPAM Module, Live Verification & MikroTik Router Gateway
- Implemented full **IPAM** (`IpamService.js`, `Ipam.html`, `scripts/seed-ipam.js`) aligned with `PRD_Modul_IPAM_-_Customer_Information_System_(CIS)_v1.0.pdf`: multi-entity prefixes, CIDR anti-overlap HTTP 409, split/merge, auto-quarantine/reclaim, CIS client reconciliation, Prefix Length analytics (`/24`–`/32`), Best-Fit free IP provisioner + CLI snippets, formal technical terminology (replaced all informal "slash" terms), minimalist vector icons (zero emoticons).
- Added **MikroTik Router Gateway SNMP** (`ipAddrTable`, ARP, bounded Route Table) + **Live ICMP Ping (`TTL` check)** verification (`lib/ipamScanner.js`, `/api/v1/ipam/routers`, `/api/v1/ipam/verify-live`).

### 2026-12 — External REST API v1, Chaosmos Kinetic UI & Data Quality Suite
- Added self-service **API Keys** (`ApiKeyService.js`), complete **REST API v1** (`lib/restApiV1.js`) with OpenAPI 3.0 spec & Full-Section Verification Console (`/api/v1/check/all`, `/api/v1/check/:section`).
- Added Chaosmos-inspired kinetic particle canvas across Login Portal and workspace (`FX On/Off` toggle).
- Executed comprehensive data quality & business rule upgrades:
  - **Customer Duplicate Audit** (`CustomerDeduplicationService.js`, `scripts/dedup-customers.js`): lossless FK-cascade merge & canonical `CUSTOMER_ID` alias protection.
  - **Split Payment vs Bundling Separation** (`PaymentSchemeService.js`): separated single-site split payments (Fresh Money + Barter/Walanja) from Multi-Site Bundling.
  - **ERP vs Technical Mismatch Audit** (`TechnicalAuditService.js`, `scripts/audit-technical-mismatch.js`) & **3-Stage Master Data Hygiene** (`DataHygieneService.js`, `scripts/fix-all-data-hygiene.js`).
  - **Non-Customer Infrastructure Classification** (`NetworkInfraClassifier.js`, `scripts/reclassify-infra-ports.js`): cataloged IXP/Transit/CDN/OOB/Backbone switch ports and prevented non-customers from entering `MASTER_PELANGGAN`.

### 2026-12 — Switch Port Popover UX, Global Search, Topology 1.0, Manual Book & VLAN DB
- Redesigned Switch Port Preview into a pinned, clean macOS-style card with live 2s traffic polling, live port uptime (`ifLastChange`), expandable Active MAC list (`Show more`), and VLAN `Show more` toggle; made sidebar sticky with independent scroll; fixed RFC 2863 `notPresent`/`lowerLayerDown` port status & single-slot ghost port deduplication.
- Built **Global Smart Search (`Ctrl+K`)** with User/VLAN/Port modes + similarity recommendations, **Capacity Planning** dashboard, and **WizeHub CIS Manual Book** (`docs/MANUAL_BOOK_WIZEHUB.md` + branded PDF `docs/MANUAL_BOOK_WIZEHUB.pdf`).
- Built **Global VLAN Database (2–4094)** (`VlanService.js`, `/api/v1/vlans/*`) partitioned by **Region / L2 Domain** (Jakarta, Bandung, Tasikmalaya, etc.), excluding `VLAN ALL` bulk trunks, with booking + real-time SNMP auto-activation, plus fixed live `ifAlias` port description sync and optimized VLAN/SNMP performance (38x–120x faster indexing, gzip compression).

### 2026-12-23 — Hardening, Split Static Assets, SNMPv3 USM & 7d Telemetry History (`9a18ae5`, `4779189`, `ed6844a`, `e10aee7`, `4009f7d`)
- **Hardening & Performance:** Throttled session writes, encrypted/masked secrets, anti-flapping alert cooldown, per-switch Maintenance Mode mute, daily retention pruner, VLAN CSV export, `/api/rpc` rate limiter, real outbound Webhook & zero-dep SMTP mailer (`lib/smtpMailer.js`), and split immutable `/assets/*` bundles (`lib/htmlRenderer.js`).
- **Hotfix (`ed6844a`):** Fixed `buildSplitWebBundle` in `lib/htmlRenderer.js` to extract **ONLY** `<style>...</style>` from `Styles.html`, preserving Tailwind CDN, theme script, Chart.js & Google Fonts in `<head>` (guarded by Stage 19b regression test).
- **SNMPv3 USM & Time-Series Telemetry:** Added native zero-dep RFC 3412/3414/3826/7860 SNMPv3 USM across poller/trap/UI, MySQL `SNMP_TELEMETRY_HISTORY` 6h/24h/7d charts + SLA Uptime engine + CSV export + `GET /api/v1/telemetry/history`.

### 2026-12-24 — Topology Map 2.0, Multi-Vendor MSTP Tracer & Jakarta→Priangan Timur Corridor (`32018c2`, `0e7190c`, `09c8650`, `824b01a`, `eb9d944`)
- Implemented **MSTP Spanning Tree Visualizer, VLAN Path Tracer, FDB MAC hop verification & Fiber-Cut Failover Simulator** across `SnmpService.js`, `OperationsInsightsService.js`, `lib/snmpPoller.js`, `lib/restApiV1.js` (`GET /api/v1/topology/mstp-trace`), `Interconnections.html`, `Styles.html`, `Scripts.html`.
- Added multi-vendor CIST boundary fallback (`0e7190c`) so links between MSTP switches (Huawei/Arista) and CIST-only peers (Ruijie/RSTP) accurately report `Discarding`/`Alternate` blocking state.
- Simplified UX from 3 overlapping tabs into **2 clear modes**: `Topologi Jaringan` and unified `MSTP & Trace VLAN` (defaults to CIST 0 / auto-selects MSTI when tracing a VLAN; optional MSTI filter dropdown).
- Added **Geographic Corridor Layout (`corridor`, new default)** ordering switches West → East: **Jakarta Core → Bekasi & Pantura → Bandung Raya → Priangan Timur** with horizontal Bézier edge routing and improved inter-switch matching (`sysName` + compact hostname + `ifAlias`).
- **Live Production Bug Fix (`eb9d944`):** Fixed Huawei `HUAWEI-MSTP-MIB` OIDs to official `.4.1.11`/`.12` (Oper Region/Rev), `.4.1.19.1.*` (Instance Table + 256B Low/High VLAN bitmasks), and `.4.1.20.1.*` (Port Table `.2` state / `.33` role), added 64B VLAN bitmask guard, and filtered out unconfigured empty MSTIs & bare-digit region artifacts (`"3"` / `rev 65535`).
- **Verification:** `tests/run_tests.js` **38/38 passed**; `tests/test_nodejs_mysql.js` **21/21 passed**.

### 2026-12-24 — Session Management Pro, Live SSE Push, Inter-DC Manual Links, 30d SLA & Optical Watchlist, Alert Routing & Bulk Ops (`c4ccf06`, `421be18`)
- **Goal / Context:** Full 5-package operational upgrade requested by user: enterprise session visibility/control, full Jakarta→Priangan Timur inter-DC link coverage (DWDM/Metro), instant NOC push without polling lag, monthly SLA & SFP optical degradation analytics with `.xlsx` export, and regional alert routing + bulk NOC/CRM actions.
- **Changes:**
  1. **Session Management Pro:** Persistent `SESSION_REGISTRY_V1` in `KV_STORE`, IP & parsed device/browser tracking (injected from Express `/api/rpc`), **Remember Me (7 days)** vs 6h default, expiry warning banner + `apiExtendSession`, Admin Online Users / Force Logout / Kick All (`apiGetActiveSessions`, `apiRevokeSession`, `apiRevokeAllUserSessions`), User "My Active Devices / Logout Perangkat Lain", auto-revocation on password change/reset, role change, or deactivation (`AuthService.js`, `UserService.js`, `Index.html`, `Settings.html`, `Components.html`, `Scripts.html`), plus sanitized `GET /api/v1/settings/sessions`.
  2. **Inter-DC Auto-POP & Manual Backbone Links:** Added `findInternalSwitchByPopHint_` in `OperationsInsightsService.js` (14 Jakarta/West Java POP keywords, skips external IXP/Transit/CDN) + pinned `TOPOLOGY_MANUAL_LINKS_JSON` CRUD (`apiGetTopologyManualLinks`, `apiSaveTopologyManualLink`, `apiDeleteTopologyManualLink`, REST `/api/v1/topology/manual-links`, `LLDP`/`Auto-POP`/`Manual / Metro` badges).
  3. **Real-Time NOC Live Push (Zero-Dep SSE):** Added `lib/liveEventBus.js` and `GET /api/events/stream` in `server.js` (session-authenticated, 25s heartbeat, `X-Accel-Buffering: no`, broadcasts `snmp_event` from poller/trap and targeted `session_revoked` on force logout) + frontend `EventSource` client (`LIVE SSE` indicator) and `/health` `liveSse` status.
  4. **30-Day Monthly SLA & SFP Optical Degradation Report + `.xlsx`:** Bumped default MySQL `SNMP_TELEMETRY_HISTORY` retention from 7d to **30d** (max 90d) and added `TelemetryHistoryStore.computeMonthlySla(days)` aggregating per-switch uptime %, outages, downtime/MTTR, peaks, and per-port optical baseline-vs-latest Rx dBm delta (`>= 2.0 dB` drop -> `DEGRADING`, `<= -26 dBm` -> `CRITICAL`); wired `apiGetSlaMonthlyReport`, 3-sheet `apiExportSlaMonthlyExcel`, `Reports.html` `SLA & Optik Bulanan` tab, and `GET /api/v1/reports/sla-monthly`.
  5. **Regional Alert Routing + Bulk DC Maintenance Mute + Bulk Customer Actions:** Added `SNMP_ALERT_ROUTES_JSON` per corridor/DC Telegram/Webhook routing with strict secret masking (`apiGetAlertRoutes`, `apiSaveAlertRoute`, `apiDeleteAlertRoute`), 1-click DC mute (`apiBulkToggleDcMaintenance`), and batch customer status/staff update (`apiBulkUpdateCustomers`, max 200/batch).
- **Gotchas / Invariants Added:**
  - `lib/restApiV1.js` `createInternalAdminSession()` creates an ephemeral `EPH-*` cache entry directly without touching `SESSION_REGISTRY_V1`, preventing `X-API-Key` requests from polluting Admin Online Users.
  - Always register `GET /api/v1/reports/sla-monthly` **above** `GET /api/v1/reports/:type` in `lib/restApiV1.js`.
  - Keep `TOPOLOGY_MANUAL_LINKS_JSON` and `SNMP_ALERT_ROUTES_JSON` in `INTERNAL_HIDDEN_SETTING_KEYS` (`ReportService.js`) so tokens/internal JSON never leak via `apiGetSystemSettings`.
  - `apiGetSlaMonthlyReport` uses `"interconnection:view"` (`Config.js` has no `"report:view"` permission); Stage 13 `.icon-excel` button count is now **7**.
  - **UX Rule (SNMP SSE):** Never show floating `showToast` popups for incoming background SSE `snmp_event` updates — route them silently to Notification Center (`loadNotifications()`) and debounced view refresh, and only emit poll SSE from `lib/gasRuntime.js` on actual `statusChanges` (not steady-state optic/CRC counts every 60s).
- **Verification:** `node tests/run_tests.js` (**39/39 passed**); `node tests/test_nodejs_mysql.js` (**22/22 passed**).

### 2026-12-24 — Compact 8-Bit IP & VLAN Discovery Pop-Up + 2-Hour Reminder Engine
- **Goal / Context:** User selected **Opsi A (8-Bit Pixel Cabinet)** square popup (`344px`, clean card without "Reminder 2 jam" / "Abaikan" clutter text) to alert operators when unregistered Router Gateway IP prefixes or unlinked active switch VLANs are detected, auto-dismissing in 5.5s (pause on hover), closable via `×`, clickable straight into cataloging modals, and silently reminding every **2 hours** until cataloged.
- **Changes:**
  - Added `apiGetPendingDiscoveryItems` & `apiIgnoreDiscoveryItem` (`OperationsInsightsService.js`) + hidden setting key `DISCOVERY_IGNORED_JSON` (`ReportService.js`).
  - Added compact 8-bit square popup stack (`#discoveryPopupStack` in `Index.html`, `.px-disc-*` styles in `Styles.html`, max 2 stacked cards with `+N` overflow badge, 5.5s stepped pixel countdown bar with hover-pause) that **always shows on every login or page reload** (`forceShow: true`) plus 2-hour `localStorage` background reminder loop and Notification Center pending bar (`#discoveryPendingBar`) in `Scripts.html`.
  - Wired SSE `discovery_alert` event on `nodejs-sql` (`lib/gasRuntime.js`, `lib/ipamScanner.js`) when SNMP poller discovers new VLANs (`createdVlans > 0`) or Router Gateway SNMP sync discovers unregistered subnets.
- **Verification:** `tests/run_tests.js` (**39/39 passed**); `tests/test_nodejs_mysql.js` (**22/22 passed**).

### 2027-01-01 — 2026 Customer CSV Dataset Audit & Safe MySQL Upsert Script (`nodejs-sql`)
- **Goal / Context:** Audited `Database_Pelanggan_2026_akhir_CSV.zip` (25 CSV sheets, PII untracked locally) and built a zero-dependency MySQL CLI sync tool (`scripts/sync-customers-2026.js` on `nodejs-sql`) so the operator can safely update the live production server (`/var/www/CustomerApp`).
- **Key Findings:** 3 canonical 2026 sheets (`12_CIFO 2026.csv` 1,320 rows, `10_SIMAYA 2026.csv` 630 rows, `11_FORTIVA 2026.csv` 66 rows); `01_CIFO.csv` holds 1 missing `No FB` (`FB/0526/039` Sadam), 198 lost `SITE_ID` values, and 70 boolean flag rows; `10_SIMAYA 2026.csv` had 100 corrupted formula cells (`65` `ID Pelanggan` `=AI(...)`, `35` `CUSTOMER ID` `SMY-t")`/`=AI(...)`); `12_CIFO 2026.csv` had 6 `#ERROR!` phone cells; 25 copy-paste `ID_PELANGGAN` collisions across unrelated companies (`4` CIFO, `21` SIMAYA after entity-name grouping, e.g., `20250513609` shared by Era Blu + Melvar + Langkaplancar); 10 read-only `09_OFF 2026.csv` active/suspended warnings (not auto-closed).
- **Changes (`scripts/sync-customers-2026.js` on `nodejs-sql`):** Pure-Node ZIP (`zlib`) + CSV loader (`--zip`/`--dir`, `--dry-run`/`--apply`, `--backup-dir`, `--json`), header auto-detection (handles blank leading rows in `01_CIFO.csv`), 2026 alias map (preserving `PAYMENT_METHOD`, `SWITCH_REF`, `VLAN_REF`, `MODE_VLAN_REF`, `PORT_REF`, `INTERKONEKSI_REF`, `PERIODE_KONTRAK`, `FILE_KONTRAK`, dismantle fields), formula/`#ERROR!` scrubber with existing-CIS fallback, `Off Sementara` → `Suspended` status override, entity-name compatibility guard preventing `ID_PELANGGAN` collision merges, Split Payment (`PAYMENT_SPLITS` + combined `MRR_AFTER_TAX`) & `MERGED_FROM_IDS` & `PROVINCE` & internal `NOTES` preservation, automatic timestamped JSON backup in `scratch/backups/` before writes.
- **Gotchas / Guardrails Added:**
  - `UtilityService.js` `normalizeSubscriptionStatus_` does not map `"Off Sementara"` to `"Suspended"` (it falls through to `"Active"`); `sync-customers-2026.js` explicitly maps it to `"Suspended"`.
  - Split Payment array key in `PaymentSchemeService.js` is `ext.PAYMENT_SPLITS` (not `PAYMENT_SPLITS_JSON`), and dedup alias key in `CustomerDeduplicationService.js` is `ext.MERGED_FROM_IDS`.
  - **2026 `ID_PELANGGAN` Re-numbering Discovery (`e163d12`):** `12_CIFO 2026.csv` re-numbered **453 rows** vs `01_CIFO.csv` / live `customer_app` (shifted ID ladder such as `ID20250952`→`ID20250950`→`ID20250946`→`ID20250947`), while `NO_FB` + company name stayed invariant; also **130 rows** (66 CIFO + 64 SIMAYA, incl. `=AI(...)` rows) live under `PELANGGAN_SITES.NO_FB`. Updated `sync-customers-2026.js` to match in order `NO_FB` (with Dice bigram >= 0.78 typo guard) → `SITE_ID` → `ID_PELANGGAN` (name-guarded) → `NAME`/`BASE_NAME` → `PELANGGAN_SITES.NO_FB` (attaches as secondary without overwriting parent fields).
  - **2026 `SIMAYA` Empty `COMPANY_NAME` Discovery (`20a8894`):** ~303 legacy `SIMAYA` rows in live `customer_app` had `COMPANY_NAME=''` and `ext.PERUSAHAAN=null` (because old `SheetSyncService` lacked the `'NAMA PERUSAHAAN' -> 'PERUSAHAAN'` alias), causing `CUSTOMER_NAME` to fall back to `NAMA_PIC` (e.g. `CUS-1291` `'Ivan Gumilar'` instead of `'CV Bambu Runcing Festival'`). Added `isCompatibleForExactKey` in `sync-customers-2026.js` so empty-`COMPANY_NAME` rows match cleanly on exact `NO_FB` / `SITE_ID` / `ID_PELANGGAN`+`PIC`, automatically repairing `CUSTOMER_NAME` & `COMPANY_NAME` while keeping `CONTACT_PERSON` intact and leaving cross-sheet records (e.g. `CIFO` `CUS-1213`) untouched.
  - Never commit `Database_Pelanggan_2026_akhir_CSV.zip` or `scratch/` PII backups to git.
- **Verification:** End-to-end sandbox suite (`--dry-run`, `--apply`, strict 2nd-run idempotency `0 insert / 0 update / 1,387 unchanged`, fallback & split preservation) passed; `tests/run_tests.js` (**39/39**), `tests/test_nodejs_mysql.js` (**22/22**).

### 2027-01-01 — Remove Legacy Spreadsheet Sync UI Strip & Buttons
- **Goal / Context:** Removed remaining Google Apps Script "Live Sync Spreadsheet" / "Sync Sheets" UI elements now that WizeHub CIS runs live on-premises on Node.js + MySQL (after completing the live 2026 CSV update: `1,339` → `1,355` customers, `CIFO: 829`, `SIMAYA: 414`, `FORTIVA: 45`, `Lainnya: 67`).
- **Changes:** Removed `#btnDashSyncSheets` and the `Live Sync Spreadsheet` strip from `Dashboard.html`, `#btnCustSyncSheets` from `Customers.html`, `Sync CIFO / SIMAYA / FORTIVA` button from `Settings.html`, plus `renderSyncStrip`/`openCustomersFromSheet`/`syncSheetsNow` and legacy spreadsheet copy strings from `Scripts.html`. Backend `SheetSyncService.js` (`apiGetSyncStatus` / `sheetSchema` / `apiSyncSourceSheets`) and `All Customers` entity tabs remain intact.
- **Verification:** `node tests/run_tests.js` (**39/39**), `node tests/test_nodejs_mysql.js` (**22/22**).

### 2027-01-01 — Fix `formatDateTime` Crash & Smart VLAN Categorization (`MGMT` / `SERVER_FARM`)
- **Goal / Context:** Fixed `ReferenceError: formatDateTime is not defined` crashing the VLAN Database tab (stuck on `Memuat...` with empty region bar) and switch maintenance tooltips, and categorized shared VLANs so legitimate Management/OOB and Server Farm/Internal VLANs are no longer mislabeled as `CONFLICT`.
- **Changes:**
  - `src/frontend/Scripts.html`: Added `formatDateTime(val)` delegating to `formatDate(val)`, added `#vlanCategoryBar` filter chips + `selectVlanDbCategory()`, updated KPI cards and directory badges/reasons to break down `MGMT`, `SERVER_FARM`, `INFRA`, `MULTI_CLIENT`, and `MULTI_PORT_UNMATCHED`.
  - `src/backend/NetworkInfraClassifier.js`: Added `SERVER_FARM` (`badge-indigo`, moving `ESXI|PROXMOX|VMWARE` from `MANAGEMENT_OOB`), expanded `MANAGEMENT_OOB` (`MGT`, `V-MGMT`, `VLAN-MGMT`, `INBAND`, `MANAJEMEN`), and extended switch VLAN-name hints.
  - `src/backend/VlanService.js`: Added `MGMT` & `SERVER_FARM` statuses to `VLAN_STATUS_META`, added `classifyVlanUsageForDomain` inspecting VLAN names + infra bindings + unlinked port descriptions + booking VLAN names, separated `CONFLICT` into `MULTI_CLIENT` / `BOOKING_CONFLICT` vs `MULTI_PORT_UNMATCHED`, added `categoryCounts` + `filters.category`, and added Stage 35c regression tests in `tests/run_tests.js`.
  - `src/frontend/views/Interconnections.html` & `src/frontend/Styles.html`: Added `MGMT` & `SERVER_FARM` filter options, `#vlanCategoryBar`, map legend dots, and light/dark CSS for `.badge-cyan`, `.badge-indigo`, `.st-MGMT`, `.st-SERVER_FARM`.
  - `src/backend/SnmpService.js`: Allowed periodic SNMP polls (60s fast / 10m slow) to auto-refresh stale auto-bracketed infra tags (e.g. `[Management / OOB]` → `[Server Farm / Internal]` for `PROXMOX`/`VMWARE`/`ESXI`) while preserving manual `[INFRA: ...]` and `[LLDP]` tags.
- **Verification:** `node tests/run_tests.js` (**39/39**), `node tests/test_nodejs_mysql.js` (**22/22**).

---

## 7. Entry Template for Future AI Sessions

```markdown
### YYYY-MM-DD — <Short Title> (`<main-hash>`, `<nodejs-hash>`)
- **Goal / Context:** ...
- **Changes:** ...
- **Files:** ...
- **Gotchas / Guardrails Added:** ...
- **Verification:** `node tests/run_tests.js` (X/X), `node tests/test_nodejs_mysql.js` (Y/Y).
```
