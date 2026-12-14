<div align="center">

<img src="assets/wizehub-logo-orange.png" alt="WizeHub Logo" width="76" />

# WIZEHUB — CUSTOMER INFORMATION SYSTEM & NOC NETWORK INVENTORY PLATFORM

*On-Premise Customer Master, Multi-Site Bundling, Data Center Visual Topology, Live Multi-Vendor SNMP NOC Monitoring & Automated Alerting*

<p>
  <img src="https://img.shields.io/badge/DEPLOYMENT-ON--PREMISE%20SERVER-EA580C?style=for-the-badge&logo=linux&logoColor=white" alt="On-Premise Server">
  <img src="https://img.shields.io/badge/BACKEND-NODE.JS%20%2B%20EXPRESS-16A34A?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js Express">
  <img src="https://img.shields.io/badge/DATABASE-MYSQL%20%2F%20MARIADB%20(18%20TABLES)-0284C7?style=for-the-badge&logo=mysql&logoColor=white" alt="MySQL">
  <img src="https://img.shields.io/badge/NOC%20MONITORING-SNMP%20v2c%2Fv1%20%2B%20TRAPS-DC2626?style=for-the-badge" alt="SNMP Monitoring">
  <img src="https://img.shields.io/badge/FRONTEND-TAILWIND%20%2B%20DARK%20MODE%20%2B%20CHART.JS-7C3AED?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Frontend">
  <img src="https://img.shields.io/badge/STATUS-LIVE%20PRODUCTION-0F766E?style=for-the-badge" alt="Live Production">
</p>

</div>

---

**WIZEHUB Customer Information System** adalah platform **On-Premise / Self-Hosted** terpadu untuk manajemen pelanggan, inventaris infrastruktur Data Center, dan pemantauan perangkat jaringan secara *real-time* bagi operasional **ISP / Network Provider & Enterprise Backhaul**. Berjalan secara *live* di atas server internal (**Node.js + Express + MySQL/MariaDB** di balik **Nginx & Supervisor**), WizeHub menyatukan database induk pelanggan multi-brand (`~80` kolom dinamis), pelacakan cabang *Bundling Multi-Site*, topologi hierarkis `Data Center → Rack → Switch → Port → VLAN` dengan katalog **32+ vendor / 85+ model switch**, mesin **SNMP Tiered Poller & UDP Trap Listener** (auto-discovery port, LAG/Bonding, traffic 64-bit, CRC/Error, optik SFP DDM/DOM, *Device Health*, serta LLDP/CDP), **Log Event & Notification Center otomatis**, *Audit SNMP*, *Data Quality Watchdog*, hingga impor/ekspor workbook `.xlsx` berstandar eksekutif.

---

## 📑 Daftar Isi

1. [Latar Belakang & Urgensi Operasional](#1-latar-belakang--urgensi-operasional)
2. [Arsitektur Server On-Premise & Alur Kerja](#2-arsitektur-server-on-premise--alur-kerja)
3. [Katalog Fitur Platform](#3-katalog-fitur-platform)
   - [Modul 1: Customer Master (~80 Kolom) & Batch Import/Export `.xlsx`](#modul-1-customer-master-80-kolom--batch-importexport-xlsx)
   - [Modul 2: Multi-Site Bundling & Rekonsiliasi Cabang](#modul-2-multi-site-bundling--rekonsiliasi-cabang)
   - [Modul 3: Inventaris Data Center, Rack, Switch, Faceplate Visual & Auto LAG/Bonding](#modul-3-inventaris-data-center-rack-switch-faceplate-visual--auto-lagbonding)
   - [Modul 4: Live SNMP NOC Monitoring, Tiered Polling & Telemetri Perangkat](#modul-4-live-snmp-noc-monitoring-tiered-polling--telemetri-perangkat)
   - [Modul 5: Log Event Otomatis, Notification Center & Audit SNMP](#modul-5-log-event-otomatis-notification-center--audit-snmp)
   - [Modul 6: Validasi VLAN & Manajemen Interkoneksi Local Loop](#modul-6-validasi-vlan--manajemen-interkoneksi-local-loop)
   - [Modul 7: Data Quality Watchdog & Executive Report Center](#modul-7-data-quality-watchdog--executive-report-center)
   - [Modul 8: Portal Login 8-Bit, RBAC 4 Peran, Dark Mode & Audit Trail](#modul-8-portal-login-8-bit-rbac-4-peran-dark-mode--audit-trail)
4. [Skema Database MySQL / MariaDB (18 Tabel)](#4-skema-database-mysql--mariadb-18-tabel)
5. [Peta Direktori & Berkas Server](#5-peta-direktori--berkas-server)
6. [Panduan Instalasi & Deployment On-Premise](#6-panduan-instalasi--deployment-on-premise)
7. [Pengujian Otomatis (Unit & Integration Suite)](#7-pengujian-otomatis-unit--integration-suite)

---

## 1. Latar Belakang & Urgensi Operasional

Dalam operasional penyedia layanan jaringan (*ISP / Telco*), data administratif pelanggan dan kondisi aktual perangkat di *Core / Distribution / Access Switch* sering tersebar di berbagai tempat dan cepat usang:

| Tantangan Operasional | Solusi On-Premise di WizeHub |
| :--- | :--- |
| Data pelanggan multi-brand, kontrak, dan interkoneksi tersebar di file terpisah serta rawan duplikasi. | **Database MySQL Terpusat** dengan `~80` kolom dinamis, validasi konflik otomatis, serta template impor/ekspor batch `.xlsx` beserta panduan pengisian wajib/opsional. |
| Dokumentasi port switch, status link, dan anggota LAG/Bonding manual cepat tertinggal dari kondisi live. | **Live SNMP Poller & Trap Listener** otomatis mendeteksi model switch, memetakan seluruh port fisik, VLAN, dan anggota LAG/Bonding dari perangkat di jaringan internal tanpa input manual. |
| Port pelanggan mati, optik SFP melemah, lonjakan error CRC, atau switch putus SNMP terlambat diketahui tim NOC. | **Telemetri NOC & Alerting Otomatis** memantau traffic 64-bit, `Rx/Tx dBm`, `CRC/Error`, `CPU/Mem/Temp`, mencatat setiap insiden ke `SNMP_TRAPS`, dan mengirim notifikasi beserta nama pelanggan terdampak ke **Notification Center** (plus opsional Telegram/Webhook). |
| Klien bundling multi-site sering tercampur statusnya (*Active / Churn / Terminate*) tanpa tautan ke induk perusahaan. | **Bundling & Site Reconciliation** menghubungkan ratusan site cabang ke pelanggan induk dan melacak status serta nilai kontrak per site. |
| Port aktif di lapangan belum tercatat di billing (*potensi unbilled*) atau port klien berstatus `Active` tetapi link fisiknya `Down`. | **Tab Audit & Log SNMP** secara otomatis menyilangkan data billing/interkoneksi dengan status SNMP aktual untuk mendeteksi anomali. |
| Akses data teknis sensitif seperti `MANAGEMENT_IP` dan SNMP community perlu dibatasi sesuai peran staf. | **Portal Login + RBAC 4 Peran** dengan *salted password hash*, masking `MANAGEMENT_IP` untuk peran non-admin, dan jejak `LOG_AKTIVITAS` penuh. |

---

## 2. Arsitektur Server On-Premise & Alur Kerja

WizeHub berjalan sepenuhnya di infrastruktur server internal (*on-premise*) tanpa ketergantungan layanan cloud eksternal. Antarmuka **Single-Page Web App (SPA)** disajikan oleh **Express (Node.js)** di balik **Nginx Reverse Proxy**, dikelola oleh **Supervisor**, terhubung ke **MySQL / MariaDB**, serta berkomunikasi langsung ke switch produksi melalui **UDP SNMP (Port 161 & 1162)**.

```mermaid
flowchart LR
    subgraph Client ["Operator Browser (SPA)"]
        UI["8-Bit Login Portal / Dashboard / Inventory / NOC SNMP / Data Quality / Reports"]
    end

    subgraph Edge ["On-Premise Linux Server"]
        NGINX["Nginx Reverse Proxy (HTTPS / HTTP)"]
        subgraph NodeApp ["Node.js + Express (Supervisor Managed)"]
            AUTH["Auth & 4-Role RBAC + Audit Trail"]
            SVC["Domain Services (Customer / Bundling / DC-Rack-Switch-Port / VLAN / XLSX)"]
            POLLER["Tiered SNMP Poller (UDP 161: Fast 60s / Slow 10m)"]
            TRAP["SNMP Trap Listener (UDP 1162)"]
            AUDIT["SNMP Audit & Notification Engine"]
        end
    end

    subgraph Network ["On-Premise Network Devices"]
        SW["Core / Dist / Access Switches (32+ Vendors, 85+ Models, SNMPv2c / v1)"]
    end

    subgraph Data ["Persistence & Outbound Alert"]
        MYSQL[("MySQL / MariaDB (18 Tables + Auto-Migration)")]
        ALERT["Notification Center + Optional Telegram / Webhook"]
    end

    UI <--> NGINX <--> AUTH --> SVC
    SVC <--> MYSQL
    POLLER <-->|SNMP GetBulk / GetNext| SW
    SW -->|SNMP Traps| TRAP
    POLLER & TRAP --> AUDIT --> MYSQL
    AUDIT --> ALERT
```

---

## 3. Katalog Fitur Platform

### Modul 1: Customer Master (~80 Kolom) & Batch Import/Export `.xlsx`
- Mengelola seluruh siklus hidup pelanggan (**Local Loop**, **Bundling**, **Dedicated / Corporate**) lengkap dengan pencegahan duplikasi (`CONFLICT` detection), riwayat perubahan tipe layanan, serta penyimpanan atribut lengkap pada `EXTENDED_FIELDS_JSON`.
- **Template Impor Batch `.xlsx` Multi-Modul:** Tim operasional dapat mengunduh form Excel siap pakai untuk **Pelanggan**, **Data Center / Inventory**, maupun **Interkoneksi Local Loop**—dilengkapi *sheet* panduan yang membedakan kolom **Wajib Diisi** dan **Opsional**.

### Modul 2: Multi-Site Bundling & Rekonsiliasi Cabang
- Mengelompokkan pelanggan induk multi-cabang (`PELANGGAN_SITES`) beserta ID eksternal, *No. FB*, detail layanan per site, IP, *SN ONU*, alamat instalasi, nilai kontrak (`PRICE_EXC_PPN`), serta status site (`Active`, `Churn`, `Terminate`).
- Mendukung impor dan rekonsiliasi massal dari CSV/Excel dengan pencocokan otomatis ke pelanggan induk (*Matched*, *Partial Churn / Terminate*, *Unmatched*).

### Modul 3: Inventaris Data Center, Rack, Switch, Faceplate Visual & Auto LAG/Bonding
- Manajemen inventaris fisik bertingkat **`Data Center → Rack → Switch → Port & VLAN Policy`** dengan tampilan *progressive disclosure* 2 tingkat dan pencarian menyeluruh (nama DC, hostname switch, port, VLAN ID, atau nama pelanggan).
- **Katalog Switch Multi-Vendor (32+ Vendor, 85+ Model):** Mengenali layout fisik dan penamaan port secara presisi untuk *Huawei*, *Arista*, *Cisco*, *Juniper*, *Ruijie*, *MikroTik*, *H3C*, *Aruba/HPE*, *Dell*, *Extreme*, *Fortinet*, *ZTE*, *FiberHome*, *BDCOM*, *Alcatel-Lucent/Nokia*, *TP-Link*, *D-Link*, *Ubiquiti*, dan lainnya—termasuk port *breakout* (`4×10G` / `4×25G`) serta port 1G / 10G / 25G / 40G / 100G / 400G.
- **6-Layer Auto-Discovery LAG / Bonding:** Mendeteksi otomatis anggota `Port-Channel (Po)`, `Eth-Trunk`, `AggregatePort (Ag)`, `ae`, `BAGG`, hingga `bonding` lewat kombinasi `ifStackStatus`, IEEE `802.3ad (dot3ad)`, Cisco `PAgP/cLag`, dan Huawei `hwTrunkMemTable` lengkap dengan kalkulasi agregasi bandwidth.
- **Relokasi & Hapus Aman:** Mendukung pemindahan Switch antar Data Center/Rack dengan sinkronisasi berjenjang pada interkoneksi terkait serta penghapusan DC / Rack / Switch dengan *Impact Guard* & audit log.

### Modul 4: Live SNMP NOC Monitoring, Tiered Polling & Telemetri Perangkat
Konfigurasi switch cukup dengan **Management IP**, **SNMP Community**, dan pilihan **Versi SNMP (`v2c` default / `v1` / `auto`)** dengan indikator koneksi langsung (*SNMP Connected / Disconnected / Menunggu Sync*):
- **Fast Polling Tier (tiap 60 detik):**
  - Status operasional port (`Up / Down / Admin Down`), kecepatan port aktual, dan deskripsi/alias port.
  - **Traffic 64-bit Live (`In/Out bps`)** dari `ifHCInOctets` / `ifHCOutOctets`.
  - **Counter & Delta Error** (`ifInErrors`, `ifOutErrors`, `ifInDiscards` / CRC).
  - **Uptime perangkat** (`sysUpTime`) dan waktu perubahan terakhir per port (`ifLastChange`).
- **Slow Polling Tier (tiap 10 menit / instan saat klik `↻ SNMP`):**
  - **Auto-Uplink Neighbor (`LLDP` & `CDP`)** untuk memetakan perangkat tetangga dan port ujung lawan secara otomatis.
  - **Optik SFP DDM/DOM (`Rx/Tx dBm`)** mendukung MIB *Huawei*, *Juniper*, *MikroTik*, serta standar `ENTITY-SENSOR-MIB`.
  - **Device Health:** pemantauan `CPU%`, `Memory%`, dan `Temperature °C`.
  - **MAC Count per Port** melalui `dot1qTpFdbPort` dan sinkronisasi VLAN aktif (`Q-BRIDGE-MIB`).
- **UDP SNMP Trap Listener (Port `1162`):** Menerima trap `linkDown` / `linkUp` secara langsung dari switch di jaringan internal dengan pemulihan otomatis `GetBulk → GetNext` untuk perangkat yang membatasi ukuran paket SNMP.

### Modul 5: Log Event Otomatis, Notification Center & Audit SNMP
- **Pencatatan Insiden & Notifikasi Otomatis (`SNMP_TRAPS` + `NOTIFICATIONS`):**
  - **Port Mati (`linkDown`)** — otomatis menyertakan **nama pelanggan terdampak** bila port terkait interkoneksi pelanggan (perubahan massal `>15` port diringkas menjadi 1 notifikasi agar tidak banjir alert).
  - **Port Pulih (`linkUp`)**, **SNMP Putus (`snmpDown`)** (terdeduplikasi per transisi status), **SNMP Pulih (`snmpUp`)**, **Switch Reboot (`switchReboot`)**, **Optik Lemah / Kritis (`opticWarn`)**, dan **Lonjakan CRC/Error (`portErrors`)**.
- **Notification Center Interaktif:** Dilengkapi filter kategori (**Semua**, **SNMP & Port**, **Data Issue**) dan navigasi klik langsung ke kartu Switch (`SW-*`), profil Pelanggan (`CUST-*`), atau halaman Log SNMP (`TRP-*`).
- **Integrasi Alert Keluar (Opsional):** Isi `SNMP_ALERT_TELEGRAM_TOKEN` + `SNMP_ALERT_TELEGRAM_CHAT_ID` atau `SNMP_ALERT_WEBHOOK_URL` pada tabel `PENGATURAN` untuk meneruskan alert kritikal secara otomatis.
- **Tab `⚡ Audit & Log SNMP`:** Tersedia di **Data Quality Center** dan tombol cepat **`📜 Log & Audit SNMP`** pada Inventory, mencakup daftar **SNMP Offline**, **Client Active tetapi Port Down**, **Port Up Belum Diinput (Potensi Unbilled)**, **Optik SFP Lemah/Kritis**, **Port Error/CRC**, serta riwayat filterable **Log Event SNMP & Port**.

### Modul 6: Validasi VLAN & Manajemen Interkoneksi Local Loop
- Mendukung mode **`Access`**, **`Trunk`**, **`Hybrid`**, dan **`QinQ`** (`S-VLAN` / `C-VLAN`) dengan validasi rentang `1–4094`, **Reserved VLAN**, kebijakan `MASTER_VLAN` switch, pencegahan konflik port *Dedicated* vs *Shared*, dan proteksi port `Uplink`.
- Dilengkapi **Local Loop Importer** berbasis CSV/XLSX untuk pemetaan interkoneksi *point-to-point* antar Data Center secara massal dan idempoten.

### Modul 7: Data Quality Watchdog & Executive Report Center
- Evaluasi aturan kelengkapan field (`VALIDATION_RULES`), deteksi duplikasi pelanggan, antrean **Needs Review**, dan log interaksi/follow-up (`INTERAKSI`).
- Dasbor analitik interaktif menggunakan **Chart.js 4.4** dan generator **Native OOXML `.xlsx`** (multi-sheet workbook lengkap dengan styling, tabel ringkasan, dan grafik native Excel) serta pusat impor/ekspor terpadu pada menu **Reports**.

### Modul 8: Portal Login 8-Bit, RBAC 4 Peran, Dark Mode & Audit Trail
- **Portal Login bertema 8-Bit** yang bersih dengan autentikasi berbasis *Salted Password Hash* dan manajemen sesi operator.
- **4 Peran RBAC:** `Super Admin`, `Admin`, `Staff`, dan `Viewer` dengan hak akses granular (termasuk penyamaran `MANAGEMENT_IP` bagi peran tanpa izin `sensitive:view_mgmt_ip`).
- **Tema Gelap & Terang (*Dark / Light Mode*)** lengkap dengan aksen warna oranye WizeHub, latar pola vektor jaringan halus, serta pencatatan penuh setiap aksi ke `LOG_AKTIVITAS`.

---

## 4. Skema Database MySQL / MariaDB (18 Tabel)

Seluruh data persisten dikelola di **MySQL / MariaDB** dan secara otomatis dimigrasi saat server dinyalakan (`AUTO_MIGRATE=true`):

| Nama Tabel | Primary Key | Fungsi & Cakupan Data |
| :--- | :--- | :--- |
| `MASTER_PELANGGAN` | `CUSTOMER_ID` | Induk pelanggan, metadata ERP, brand/cabang, status kelengkapan, `EXTENDED_FIELDS_JSON`. |
| `PELANGGAN_SITES` | `SITE_RECORD_ID` | Detail cabang bundling multi-site, No. FB, bandwidth, harga, dan status `Active/Churn/Terminate`. |
| `INTERKONEKSI` | `INTERCONNECTION_ID` | Pemetaan pelanggan ↔ DC ↔ Rack ↔ Switch ↔ Port beserta mode VLAN & status aktif. |
| `MASTER_DC` | `DC_ID` | Master Data Center / POP (`DC_CODE`, `DC_NAME`, `LOCATION`, `STATUS`). |
| `MASTER_RACK` | `RACK_ID` | Master Rack per Data Center (`DC_ID`, `RACK_NAME`, `LOCATION`, `STATUS`). |
| `MASTER_SWITCH` | `SWITCH_ID` | Master Switch per Rack (`VENDOR`, `MODEL`, `MANAGEMENT_IP`, konfigurasi SNMP, `SNMP_TELEMETRY_JSON`). |
| `MASTER_PORT` | `PORT_ID` | Daftar port fisik & baris bonding logis (`PORT_TYPE`, `PORT_ROLE`, `BONDING_GROUP`, `UPLINK_TARGET`). |
| `MASTER_VLAN` | `VLAN_POLICY_ID` | Kebijakan & katalog VLAN per switch (`VLAN_ID`, `VLAN_NAME`, `MODE_ALLOWED`). |
| `SNMP_TRAPS` | `TRAP_ID` | Riwayat event SNMP & port (`linkDown`, `linkUp`, `snmpDown`, `snmpUp`, `switchReboot`, `opticWarn`, `portErrors`). |
| `DATA_ISSUES` | `ISSUE_ID` | Hasil audit Data Quality (*MISSING / INVALID / CONFLICT*) beserta tingkat keparahan. |
| `NOTIFICATIONS` | `NOTIFICATION_ID` | Antrean notifikasi internal operator untuk alert SNMP/Port maupun temuan validasi data. |
| `VALIDATION_RULES` | `RULE_ID` | Aturan validasi dinamis per tipe pelanggan & severity. |
| `INTERAKSI` | `INTERACTION_ID` | Log komunikasi, PIC, dan agenda follow-up pelanggan. |
| `MASTER_REFERENSI` | `REF_ID` | Nilai dropdown terpusat (kategori, layanan, kota, status, dll.). |
| `LOG_AKTIVITAS` | `LOG_ID` | Audit trail setiap operasi CRUD, impor, sinkronisasi, arsip, dan penghapusan permanen. |
| `PENGATURAN` | `SETTING_KEY` | Konfigurasi runtime aplikasi (reserved VLAN, strict VLAN, alert Telegram/Webhook, dll.). |
| `USERS` | `USER_ID` | Daftar pengguna/operator, peran RBAC, izin khusus, dan hash kredensial. |
| `KV_STORE` | `STORE_KEY` | Penyimpanan metadata key-value internal & cache sesi runtime server. |

---

## 5. Peta Direktori & Berkas Server

Kode produksi server on-premise berada pada branch **`nodejs-sql`**:

```text
.
├── server.js                                  # Entrypoint Express HTTP server, RPC API, healthcheck & SNMP daemon
├── package.json                               # Manifest Node.js (>=18) & dependensi (express, mysql2, dotenv)
├── .env.example                               # Template variabel lingkungan server, MySQL & SNMP
├── assets/
│   └── wizehub-logo-orange.png                # Logo resmi tema oranye WizeHub
├── deploy/
│   ├── nginx-customer-app.conf.example        # Contoh konfigurasi Nginx reverse proxy
│   └── supervisor-customer-app.conf.example   # Contoh konfigurasi proses daemon Supervisor
├── sql/
│   └── schema.sql                             # DDL lengkap 18 tabel MySQL / MariaDB
├── scripts/
│   └── migrate.js                             # Utility migrasi skema & inisialisasi tabel MySQL
├── lib/
│   ├── mysqlStore.js                          # Connection pool MySQL2, auto-schema migration & strict type coercion
│   ├── gasRuntime.js                          # Service runtime loader & RPC dispatcher
│   ├── htmlRenderer.js                        # Renderer template SPA & asset injection
│   ├── snmpPoller.js                          # Tiered active SNMPv2c/v1 poller (traffic, CRC, optics, health, LLDP, LAG)
│   ├── snmpTrapReceiver.js                    # UDP SNMP Trap listener (port 1162)
│   └── snmpTrapCodec.js                       # Pure-JS ASN.1 BER SNMP encoder/decoder
├── src/
│   ├── backend/
│   │   ├── Config.js                          # Definisi 18 tabel, 4 role RBAC & pengaturan default
│   │   ├── AuthService.js                     # Login portal, salted hashing, manajemen sesi & RBAC guard
│   │   ├── SnmpService.js                     # Ingest telemetri SNMP, alert Port/SNMP Down, audit & outbound webhook
│   │   ├── SwitchCatalog.js                   # Database 32+ vendor & 85+ model switch beserta layout faceplate
│   │   ├── CustomerService.js                 # CRUD pelanggan, duplikasi, arsip/pulihkan & permanent delete
│   │   ├── BundlingService.js                 # Manajemen & rekonsiliasi cabang Bundling Multi-Site
│   │   ├── DataCenterService.js               # CRUD & hapus berjenjang MASTER_DC
│   │   ├── RackService.js                     # CRUD, pemindahan DC & hapus berjenjang MASTER_RACK
│   │   ├── SwitchService.js                   # CRUD, pemindahan DC/Rack & konfigurasi SNMP per switch
│   │   ├── PortService.js                     # Generator port, deteksi datasheet & CRUD Bonding/LAG
│   │   ├── VLANValidationService.js           # Validasi Access/Trunk/Hybrid/QinQ & MASTER_VLAN policy
│   │   ├── InterconnectionService.js          # Manajemen interkoneksi & evaluasi hierarki konsistensi
│   │   ├── LocalLoopImportService.js          # Importer massal Local Loop multi-POP idempoten
│   │   ├── DataCompletenessService.js         # Mesin evaluasi kelengkapan data, duplikat & backlog review
│   │   ├── ValidationService.js               # Eksekutor aturan VALIDATION_RULES dinamis
│   │   ├── NotificationService.js             # Pengelolaan Notification Center & alert
│   │   ├── ReportService.js                   # Aggregasi dashboard, inventory overview & impor/ekspor CSV
│   │   ├── ExcelExportService.js              # Pure-JS OOXML .xlsx builder (laporan & template batch import)
│   │   ├── AuditService.js                    # Pencatatan LOG_AKTIVITAS & viewer riwayat perubahan
│   │   ├── UserService.js                     # Manajemen akun operator & izin granular
│   │   ├── DataRepository.js                  # Abstraksi akses tabel, batch write & caching
│   │   └── UtilityService.js                  # Helper teks, ID generator, parser VLAN & format mata uang
│   └── frontend/
│       ├── Index.html                         # Shell SPA, 8-bit login, topbar, Notification Center & theme toggle
│       ├── Styles.html                        # Token desain Tailwind, Dark/Light mode & latar vektor jaringan
│       ├── Scripts.html                       # Controller SPA, faceplate visual switch, modal & Audit SNMP UI
│       ├── partials/                          # Komponen modal reusable & form pelanggan ~80 kolom
│       └── views/                             # View Dashboard, Customers, Bundling, Inventory, Data Quality, Reports, Settings
└── tests/
    ├── run_tests.js                           # 25 stage uji core service, UI DOM, SNMP & audit
    └── test_nodejs_mysql.js                   # 8 stage uji integrasi Express HTTP, MySQL & UDP SNMP mock switch
```

---

## 6. Panduan Instalasi & Deployment On-Premise

### Prasyarat Server
- **OS:** Ubuntu 20.04 / 22.04 / 24.04 LTS (atau distro Linux server lainnya)
- **Runtime:** Node.js `>=18` (disarankan **Node.js 20 LTS**)
- **Database:** MySQL 8.x atau MariaDB 10.6+
- **Process & Web Proxy:** `supervisor` dan `nginx`

### Instalasi Baru (*Fresh Server Setup*)

1. **Clone branch produksi on-premise (`nodejs-sql`) & instal dependensi:**
   ```bash
   git clone -b nodejs-sql https://github.com/wildhunterfest/wizehub-customer-information-system.git /var/www/CustomerApp
   cd /var/www/CustomerApp
   npm install --omit=dev
   ```

2. **Konfigurasi Environment:**
   ```bash
   cp .env.example .env
   nano .env
   ```
   Sesuaikan kredensial database (`DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`) serta parameter SNMP (`SNMP_POLL_ENABLED=true`, `SNMP_POLL_INTERVAL_SECONDS=60`, `SNMP_TRAP_PORT=1162`).

3. **Inisialisasi Database & Jalankan Layanan:**
   ```bash
   npm run db:migrate
   ```
   Salin contoh konfigurasi di `deploy/supervisor-customer-app.conf.example` ke `/etc/supervisor/conf.d/` dan `deploy/nginx-customer-app.conf.example` ke `/etc/nginx/sites-available/`, lalu aktifkan:
   ```bash
   chown -R www-data:www-data /var/www/CustomerApp
   supervisorctl reread && supervisorctl update && supervisorctl start customer-app
   nginx -t && systemctl reload nginx
   ```

4. **Verifikasi Health Check:**
   ```bash
   curl -s http://127.0.0.1:3000/health
   ```
   Endpoint `/health` menampilkan status koneksi MySQL, jumlah tabel aktif, status **SNMP Trap Listener**, dan ringkasan **SNMP Poller** terakhir.

### Update Cepat di Server Produksi
```bash
cd /var/www/CustomerApp
git pull origin nodejs-sql
npm install --omit=dev
chown -R www-data:www-data /var/www/CustomerApp
supervisorctl restart customer-app
```
> **Catatan Keamanan:** File `.env`, kredensial database, community SNMP, serta dataset internal dikecualikan melalui `.gitignore` dan tidak pernah disimpan di repositori publik.

---

## 7. Pengujian Otomatis (Unit & Integration Suite)

Seluruh modul inti, validasi antarmuka, dan protokol SNMP dapat diuji secara otomatis:

```bash
# 1. Uji 25 stage logika bisnis, UI DOM/syntax, SNMP ingest, alert & audit
node tests/run_tests.js

# 2. Uji 8 stage integrasi server Express, MySQL store, UDP Trap & Tiered SNMP Poller
node tests/test_nodejs_mysql.js
```

Cakupan pengujian meliputi:
1. Validasi sintaks JavaScript UI (`Scripts.html`), *cross-check* ID elemen DOM & endpoint RPC backend.
2. Inisialisasi otomatis 18 tabel MySQL, autentikasi portal login, RBAC 4 peran, dan masking `MANAGEMENT_IP`.
3. CRUD Pelanggan, deteksi duplikasi, aturan kelengkapan field, Multi-Site Bundling, interaksi, serta Data Quality Watchdog.
4. Generasi workbook `.xlsx` OOXML (laporan eksekutif & template batch import) beserta verifikasi struktur Zip & native charts.
5. Katalog 32+ vendor / 85+ model switch, deteksi otomatis LAG/Bonding 6-layer, relokasi & hapus berjenjang DC / Rack / Switch.
6. Simulasi UDP SNMP 2-siklus untuk *64-bit traffic*, *delta CRC/Error*, *LLDP/CDP auto-uplink*, optik SFP DDM/DOM, *Device Health*, transisi status **Port Mati / Pulih**, **SNMP Putus / Pulih**, **Switch Reboot**, serta **Audit & Log SNMP**.
