---
description: Workspace rules, architecture map, technical guardrails, and mandatory project memory update protocol for WizeHub CIS across all AI models.
---

# WizeHub CIS — Workspace Rules & AI Continuity Guide

You are working on **WizeHub — Customer Information System (CIS)** (ISP CRM, Local Loop & Data Center Inventory, Live SNMPv1/v2c/v3 NOC Poller/Trap, IPAM + MikroTik Router Gateway, Global VLAN Database, Network Topology Map & MSTP/VLAN Tracer, External REST API v1).

> **Before exploring the codebase from scratch:** read `docs/PROJECT_MEMORY.md` first for the complete chronological history, past bug fixes, verified SNMP MIBs, business rules, and audit records.

---

## 1. Mandatory Project Memory Protocol (WAJIB)

To guarantee full continuity across chat sessions and AI model switches:

1. **Read First:** Before auditing or extending any major module (SNMP, Topology/MSTP, IPAM, VLAN DB, Data Quality, REST API v1, Auth/RBAC, Frontend Bundle), check the relevant section in `docs/PROJECT_MEMORY.md`.
2. **Update After Every Change:** Before committing any new feature, bug fix, audit, schema update, SNMP OID fix, or business rule change, **append a concise dated entry to the Chronological Log in `docs/PROJECT_MEMORY.md`** including:
   - Date, Branch(es), and concise summary of what changed and why.
   - Key files modified, new RPC/REST endpoints or DB schema/settings keys, and any gotchas/invariants discovered.
   - Verification status (test suites passed).
3. **Keep `AGENTS.md` Lean:** Never let `AGENTS.md` exceed ~18 KB (hard system limit is 24 KB). Put detailed logs, MIB tables, and historical notes in `docs/PROJECT_MEMORY.md`, and keep only active rules/guardrails/pointers here.

---

## 2. Dual-Branch Architecture & Deployment Workflow

This repository (`https://github.com/wildhunterfest/wizehub-customer-information-system.git`) uses **two active branches**:

| Branch | Purpose | Test Suite |
| :--- | :--- | :--- |
| `main` | Core domain logic (`src/backend/*.js`), UI views (`src/frontend/*.html`, `src/frontend/views/*.html`), domain tests (`tests/run_tests.js`), docs (`docs/*`). | `node tests/run_tests.js` (**39 stages**) |
| `nodejs-sql` | **Live On-Premises Production Server** (Ubuntu, `/var/www/CustomerApp`, Node.js + Express + MySQL + Supervisor `customer-app` + Nginx on `127.0.0.1:3000`). Merges `main` and adds `server.js`, `lib/*`, `scripts/*`, `tests/test_nodejs_mysql.js`. | `node tests/run_tests.js` (**39 stages**) + `node tests/test_nodejs_mysql.js` (**22 stages**) |

### Strict Git Rules
- Edit shared domain/frontend files (`src/*`, `docs/*`, `AGENTS.md`) on **`main`** first, run `node tests/run_tests.js`, commit, and `git push origin main`.
- Switch to **`nodejs-sql`**, run `git merge main --no-edit`, edit Node.js-specific files (`server.js`, `lib/*`, `scripts/*`, `tests/test_nodejs_mysql.js`) if needed, run **both** `node tests/run_tests.js` AND `node tests/test_nodejs_mysql.js`, commit, and `git push origin nodejs-sql`.
- Always leave the local working tree cleanly checked out on **`main`** (`git status -s` clean) unless the user explicitly asks to stay on `nodejs-sql`.
- **Zero New npm Dependencies Policy:** Avoid adding new third-party npm packages so production updates always remain a clean 3-line deploy:
  ```bash
  cd /var/www/CustomerApp
  git pull origin nodejs-sql
  supervisorctl restart customer-app
  ```
- **On-Premise Terminology:** Do NOT use legacy "Google Apps Script" / "Spreadsheet" labels in user-facing UI copy; this application runs live on-premises on Node.js + MySQL.

---

## 3. Core Module Map

### Shared Domain & UI (`main` + merged into `nodejs-sql`)
- **Config & Repo:** `src/backend/Config.js` (20 core `DB` tables + `HEADERS`), `src/backend/DataRepository.js`, `src/backend/UtilityService.js`, `src/backend/Code.js`.
- **Auth, RBAC & API Keys:** `AuthService.js`, `UserService.js`, `ApiKeyService.js` (hash-only keys, scopes, CIDR allowlist, `allowMgmtIp` flag).
- **CRM & Commercial:** `CustomerService.js`, `BundlingService.js` (multi-site bundling ONLY), `PaymentSchemeService.js` (Split Payment: Fresh Money + Barter/Walanja), `SheetSyncService.js` (CIFO/SIMAYA/FORTIVA), `ExcelExportService.js`.
- **Data Quality & Audits:** `ValidationService.js`, `DataCompletenessService.js`, `CustomerDeduplicationService.js`, `TechnicalAuditService.js` (ERP vs technical mismatch), `DataHygieneService.js`, `NetworkInfraClassifier.js` (IXP/Transit/CDN/OOB/Backbone non-customer classification).
- **DC Inventory, SNMP & VLAN:** `DataCenterService.js`, `RackService.js`, `SwitchService.js`, `SwitchCatalog.js` (30+ vendor port specs), `SwitchConfigImportService.js`, `PortService.js`, `VlanService.js` (regional L2 Domain VLAN DB 2–4094 + bookings), `VLANValidationService.js`, `InterconnectionService.js`, `SnmpService.js` (SNMP poll/trap ingest, anti-flapping, maintenance mute, telemetry history & MSTP storage).
- **IPAM & Operations:** `IpamService.js` (CIDR IPv4/IPv6, prefix analytics `/24`–`/32`, MikroTik Router Gateway SNMP, Live Ping + ARP/Route verification), `OperationsInsightsService.js` (Global `Ctrl+K` smart search, Topology Map 2.0 + Jakarta→Priangan Timur corridor + MSTP/VLAN tracer + failover simulator, Capacity Planning), `ReportService.js`, `NotificationService.js`, `AuditService.js`.
- **Frontend:** `src/frontend/Index.html`, `Styles.html`, `Scripts.html`, `views/{Dashboard,Customers,CustomerDetail,Bundling,Interconnections,Ipam,DataQuality,Reports,Settings}.html`.

### Node.js On-Premises Runtime (`nodejs-sql` only)
- `server.js` (Express, gzip, `/api/rpc` rate limiter, HTTP 502-safe keepAlive/headers timeouts, daily maintenance scheduler).
- `lib/mysqlStore.js` (20 tables + `KV_STORE` + `ROW_SEQ` migration), `lib/telemetryHistoryStore.js` (`SNMP_TELEMETRY_HISTORY` MySQL 30d time-series + Monthly SLA & optical degradation), `lib/liveEventBus.js` (zero-dep SSE real-time NOC & session push), `lib/gasRuntime.js` (VM sandbox bridge).
- `lib/htmlRenderer.js` (`buildSplitWebBundle` immutable hashed CSS/JS assets), `lib/restApiV1.js` (full `/api/v1/*` + OpenAPI 3.0), `lib/smtpMailer.js` (zero-dep SMTP + webhook dispatcher).
- `lib/snmpTrapCodec.js` (pure Node BER + native RFC 3412/3414/3826/7860 SNMPv3 USM MD5/SHA/SHA256 + AES-128/DES), `lib/snmpPoller.js` (tiered fast/slow UDP poller, 6-layer LAG, optical DDM, multi-vendor MSTP), `lib/snmpTrapReceiver.js` (UDP v1/v2c/v3 traps), `lib/ipamScanner.js` (ARP, MikroTik Router Gateway SNMP, live ICMP ping).
- `scripts/*.js` (CLI migration, IPAM seeder, dedup, technical mismatch audit, 3-stage hygiene fix, infra port reclassifier).

---

## 4. Non-Negotiable Technical & Business Guardrails

1. **UI Language & Visual Hygiene:**
   - Use **formal Indonesian technical terminology** (e.g., *Prefix Length* / *CIDR*, NEVER informal slang like "slash").
   - Use **clean minimalist vector icons** (`data-ui-icon` / crisp SVG badges); **NEVER add emoji/emoticon characters** to new UI controls.
   - Keep the sidebar sticky with independent scrolling (`position: sticky`).
2. **HTML/JS Bundle & Static Verification Invariants:**
   - **Stage 13 DOM ID Check (`tests/run_tests.js`):** Every static `document.getElementById('someId')` call in `Scripts.html` MUST exist verbatim as `id="someId"` in the HTML templates. For dynamically rendered SVG/DOM nodes, use `querySelector('[data-...]')` instead of `getElementById`.
   - **Split Web Bundle (`lib/htmlRenderer.js`):** `buildSplitWebBundle` MUST extract **ONLY** `<style>...</style>` blocks from `Styles.html` into `/assets/app.<hash>.css`, preserving `<script>` (Tailwind CDN, `tailwind.config`, theme init, Google Fonts, Chart.js) intact inside `<head>`. Never move `<head>` scripts into `.css`.
3. **Security, RBAC & Secret Masking:**
   - Always sanitize `MANAGEMENT_IP`, `SNMP_COMMUNITY`, `SNMP_V3_CONFIG_JSON` (auth/priv passwords), and SMTP/Webhook secrets based on role (`Super Admin`/`Admin`) or API key `allowMgmtIp` flag. Never expose raw passwords or community strings to frontend or unauthorized REST callers.
   - Read-only RPC calls must not trigger MySQL writes (session `LAST_LOGIN_AT` writes are throttled).
4. **Business Data Separation Rules:**
   - **Split Payment ≠ Bundling:** A single-site customer paying partially via cash (*Fresh Money*) and partially via barter (e.g. hotel *Walanja* voucher) MUST use **Split Payment (`PaymentSchemeService.js`)** under ONE canonical `CUSTOMER_ID`, NEVER Multi-Site Bundling (which is strictly for customers with 2+ physical sites).
   - **Non-Customer Infrastructure ≠ Customer:** Switch ports carrying IXP/Peering (`APJII`, `IIX`, `OpenIXP`), Upstream/Transit, Content/CDN (`GGC`, `Meta`, `Cloudflare`), Management/OOB, or Uplink/Downlink backbone MUST be classified as infrastructure (`NetworkInfraClassifier.js`) and MUST NOT be imported into `MASTER_PELANGGAN`.
   - **No Duplicate Customer IDs:** Preserve canonical `CUSTOMER_ID` for external bot integration; merge duplicates via lossless FK cascade (`CustomerDeduplicationService.js`).
5. **SNMP, VLAN Database & MSTP Invariants:**
   - **RFC 2863 Port Status:** Map `ifOperStatus` `3..7` (especially `6=notPresent` empty SFP cages & `7=lowerLayerDown`) to `Down`/empty, NEVER `Up`.
   - **SNMP Port Metrics Schema (`SNMP_TELEMETRY_JSON.ports[pid]`):** VLAN fields are `pvid`, `untaggedVlans`, `allowedVlans`, `taggedVlans`, `allowedVlanRanges`, `isBulkVlanAll`, `macList` (not `vlan`).
   - **VLAN Database (`VlanService.js`):** Partitioned by **Region / L2 Domain** (Jakarta, Bandung, Tasikmalaya, etc.). Exclude `VLAN ALL` / bulk transport trunks (>100 VLANs) from marking global VLANs as customer-occupied.
   - **MSTP Collection (`lib/snmpPoller.js`):** Slow-tier (`isFullTier`) ONLY so 60s fast polls stay light; fast polls must preserve previous `mstp` telemetry.
   - **Official Huawei `HUAWEI-MSTP-MIB` OIDs:** Use `.4.1.11`/`.12` (fallback `.9`/`.10`) for Region/Revision, `.4.1.19.1.*` for Instance Table (`Low/High` 256B VLAN bitmasks), and `.4.1.20.1.*` for Port Table (`hwMstpiState` `.2`, `hwMstpiPortRole` `.33`). Never read `.4.1.2` (`hwMstpMode=3`) as region name, reject VLAN bitmasks < 64 bytes, filter unconfigured empty MSTIs, and keep CIST boundary fallback in `OperationsInsightsService.js` for multi-vendor peers.
   - **Topology Corridor Order:** Default layout is **Koridor Geografis (West → East)**: `01 Jakarta Core` → `02 Bekasi & Pantura` → `03 Bandung Raya` → `04 Priangan Timur` (`classifyTopologyGeoCorridor_`), with unified 2-mode toggle (`Topologi Jaringan` + `MSTP & Trace VLAN`, default CIST 0 / auto-MSTI on VLAN trace).
