<div align="center">

# 🌐 WIZEHUB — CUSTOMER INFORMATION SYSTEM & NETWORK INVENTORY PLATFORM

*Centralized Customer Master, Two-Way ERP Sheet Sync, Multi-Site Bundling, Data Center Topology & Multi-Vendor Switch CLI Inventory*

<p>
  <img src="https://img.shields.io/badge/PLATFORM-GOOGLE%20APPS%20SCRIPT%20%7C%20WEB%20APP-2563EB?style=for-the-badge&logo=google&logoColor=white" alt="Platform">
  <img src="https://img.shields.io/badge/RUNTIME-GOOGLE%20V8%20ENGINE-16A34A?style=for-the-badge&logo=v8&logoColor=white" alt="Runtime">
  <img src="https://img.shields.io/badge/FRONTEND-TAILWIND%20CSS%20%7C%20SPA-7C3AED?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Frontend">
  <img src="https://img.shields.io/badge/ANALYTICS-CHART.JS%204.4%20%2B%20OOXML%20XLSX-E11D48?style=for-the-badge&logo=chartdotjs&logoColor=white" alt="Analytics">
  <img src="https://img.shields.io/badge/STORAGE-GOOGLE%20SHEETS%20(16%20TABLES)-0F9D58?style=for-the-badge&logo=googlesheets&logoColor=white" alt="Storage">
  <img src="https://img.shields.io/badge/VERSION-V1.3.0%20PRODUCTION-0284C7?style=for-the-badge" alt="Version">
</p>

</div>

---

**WIZEHUB Customer Information System** adalah platform manajemen pelanggan, sinkronisasi spreadsheet operasional, dan inventaris infrastruktur Data Center terpadu untuk operasional **ISP / Network Provider & Enterprise Backhaul**. Sistem ini menyatukan database induk pelanggan multi-brand (`~80` kolom dinamis), pelacakan cabang *Bundling Multi-Site*, topologi hierarkis `Data Center → Rack → Switch → Port → VLAN` beserta bonding/LAG visual, mesin parser konfigurasi CLI multi-vendor dengan penyaringan kredensial otomatis, *Data Quality Watchdog*, hingga ekspor laporan `.xlsx` berstandar eksekutif—semuanya berjalan langsung di atas **Google Apps Script (V8)** dan **Google Sheets** tanpa memerlukan server terpisah.

---

## 📑 Daftar Isi

1. [Latar Belakang & Urgensi Operasional](#1-latar-belakang--urgensi-operasional)
2. [Arsitektur Sistem & Alur Kerja Terintegrasi](#2-arsitektur-sistem--alur-kerja-terintegrasi)
3. [Katalog Rinci Seluruh Fitur Platform](#3-katalog-rinci-seluruh-fitur-platform)
   - [Modul 1: Customer Master (~80 Kolom) & Two-Way ERP Sheet Sync](#modul-1-customer-master-80-kolom--two-way-erp-sheet-sync)
   - [Modul 2: Multi-Site Bundling & Rekonsiliasi Cabang](#modul-2-multi-site-bundling--rekonsiliasi-cabang)
   - [Modul 3: Hierarki Data Center, Rack, Switch, Port & Bonding/LAG](#modul-3-hierarki-data-center-rack-switch-port--bondinglag)
   - [Modul 4: Multi-Vendor Switch CLI Parser & Credential Sanitizer](#modul-4-multi-vendor-switch-cli-parser--credential-sanitizer)
   - [Modul 5: Validasi VLAN & Manajemen Interkoneksi Local Loop](#modul-5-validasi-vlan--manajemen-interkoneksi-local-loop)
   - [Modul 6: Data Quality Watchdog, Deduplikasi & Periodic Digest](#modul-6-data-quality-watchdog-deduplikasi--periodic-digest)
   - [Modul 7: Executive Report Center & Native OOXML `.xlsx` Exporter](#modul-7-executive-report-center--native-ooxml-xlsx-exporter)
   - [Modul 8: Hybrid Operator Auth, RBAC 4 Peran & Audit Trail](#modul-8-hybrid-operator-auth-rbac-4-peran--audit-trail)
4. [Logika Validasi Teknis & Klasifikasi Otomatis](#4-logika-validasi-teknis--klasifikasi-otomatis)
5. [Spesifikasi Teknis & Skema Penyimpanan Data (16 Tabel)](#5-spesifikasi-teknis--skema-penyimpanan-data-16-tabel)
6. [Peta Direktori & Berkas Repositori](#6-peta-direktori--berkas-repositori)
7. [Panduan Instalasi, Keamanan Konfigurasi & Deployment](#7-panduan-instalasi-keamanan-konfigurasi--deployment)
8. [Pengujian Otomatis (21 Verification Stages)](#8-pengujian-otomatis-21-verification-stages)

---

## 1. Latar Belakang & Urgensi Operasional

Dalam operasional penyedia layanan jaringan (*ISP / Telco*), data teknis dan administratif kerap tersebar terpisah antara spreadsheet sales/admin, arsip kontrak cabang, dan konfigurasi aktual perangkat di *Core / Distribution Switch*:

| Tantangan Operasional | Solusi Terintegrasi di WizeHub |
| :--- | :--- |
| Sheet operasional per brand (`CIFO`, `SIMAYA`, `FORTIVA`) sulit dikonsolidasikan dan rawan *out-of-sync*. | **Two-Way Sync Engine** menyinkronkan sheet sumber berformat ~80 kolom (termasuk rumus pajak/billing) dengan `MASTER_PELANGGAN` secara dua arah maupun via trigger `onEdit`. |
| Klien bundling multi-site sering tercampur statusnya (*Active / Churn / Terminate*) tanpa tautan ke induk perusahaan. | **Bundling & Site Reconciliation** mencocokkan ratusan site cabang ke pelanggan induk, melacak status per site, dan mendukung impor CSV atau spreadsheet terpisah. |
| Dokumentasi port switch manual cepat usang dibanding kondisi aktual perangkat di Data Center. | **Multi-Vendor CLI Parser** membaca output `show interfaces status`, `running-config`, dan Juniper `show configuration` untuk memetakan status port, optic, VLAN, dan bonding (`Po/Ag/Eth-Trunk/ae`). |
| Kesalahan alokasi VLAN (*Access/Trunk/Hybrid/QinQ*), tabrakan port Dedicated, atau port Uplink terpakai klien. | **VLAN & Port Allocation Engine** memvalidasi rentang 1–4094, *Reserved VLANs*, policy per switch, dan memisahkan port *Uplink* vs *Client*. |
| Kebocoran informasi sensitif (hash password switch, community SNMP, atau Management IP bagi staf non-admin). | **Credential Sanitizer & Field-Level RBAC** memblokir penyimpanan rahasia CLI dan menyembunyikan `MANAGEMENT_IP` bagi peran tanpa hak `sensitive:view_mgmt_ip`. |

---

## 2. Arsitektur Sistem & Alur Kerja Terintegrasi

Aplikasi dibangun sebagai **Single-Page Web App (SPA)** berbasis HTML/Tailwind/Chart.js yang berkomunikasi dengan backend **Google Apps Script (V8)** melalui `google.script.run`, diproteksi oleh `LockService` dan dipercepat oleh dual-layer cache (`_EXEC_CACHE` + `CacheService` ber-TTL 300 detik).

```mermaid
flowchart LR
    subgraph Frontend ["Frontend Web App (HTML5 + Tailwind + Chart.js 4.4)"]
        UI["Dashboard / Customers / Bundling / DC & CLI / Data Quality / Reports"]
    end

    subgraph Security ["Auth & Concurrency Layer"]
        AUTH["AuthService (Passwordless + Operator Switcher + 4-Role RBAC)"]
        LOCK["withLock_ + Execution & Script Cache (300s)"]
    end

    subgraph Backend ["Domain Services (GAS V8)"]
        CUST["CustomerService & Interaction Log"]
        SYNC["SheetSyncService (2-Way + onEdit)"]
        BND["BundlingService (Multi-Site Reconciler)"]
        NET["DC / Rack / Switch / Port / VLAN Services"]
        CLI["SwitchConfigImportService (EOS / IOS / RGOS / VRP / Junos)"]
        VAL["Validation & DataCompleteness Watchdog"]
        EXP["ExcelExportService (OOXML .xlsx + Native Charts)"]
    end

    subgraph Storage ["Google Sheets Storage (16 Master & Audit Tables)"]
        DB_MASTER[("MASTER_PELANGGAN / SITES / INTERKONEKSI")]
        DB_INFRA[("MASTER_DC / RACK / SWITCH / PORT / VLAN")]
        DB_OPS[("DATA_ISSUES / LOG_AKTIVITAS / USERS / PENGATURAN")]
        ERP_SHEETS[("Brand Sheets: CIFO / SIMAYA / FORTIVA")]
    end

    UI --> AUTH --> LOCK --> Backend
    CUST & VAL & BND --> DB_MASTER
    NET & CLI --> DB_INFRA
    CLI --> DB_MASTER
    VAL & EXP --> DB_OPS
    SYNC <--> ERP_SHEETS
    SYNC <--> DB_MASTER
```

---

## 3. Katalog Rinci Seluruh Fitur Platform

### Modul 1: Customer Master (~80 Kolom) & Two-Way ERP Sheet Sync
- Mengelola siklus hidup data pelanggan tipe **Local Loop**, **Bundling**, maupun **Dedicated/Corporate** dengan pencegahan duplikasi (`CONFLICT` detection) dan konfirmasi perubahan tipe layanan yang menjaga riwayat data.
- Mendukung ~80 field ekstensi (*Identitas & ERP*, *Layanan & Teknis*, *Tanggal & Status*, *Billing & Kontrak*, *PIC & Kontak*, *Dokumen & BA*) yang disimpan terstruktur pada `EXTENDED_FIELDS_JSON`.
- **Two-Way Sync (`SheetSyncService.js`):** Menjaga keterpaduan dua arah antara tab sheet sumber **`CIFO`**, **`SIMAYA`**, **`FORTIVA`** (termasuk pelestarian rumus spreadsheet `=AO2*0.11` dan format Rupiah) dengan `MASTER_PELANGGAN`, baik secara berkala maupun real-time via trigger `onSpreadsheetEdit`.

### Modul 2: Multi-Site Bundling & Rekonsiliasi Cabang
- Mengelompokkan induk pelanggan multi-cabang (`PELANGGAN_SITES`) lengkap dengan ID eksternal, *No. FB*, layanan per site, IP, *SN ONU*, alamat instalasi, nilai kontrak (`PRICE_EXC_PPN`), serta status site (`Active`, `Churn`, `Terminate`).
- Mendukung impor/rekonsiliasi langsung dari **Google Spreadsheet eksternal**, **CSV**, maupun dataset lokal dengan pencocokan otomatis ke pelanggan induk existing (*Matched*, *Partial Churn / Terminate*, *Unmatched*).

### Modul 3: Hierarki Data Center, Rack, Switch, Port & Bonding/LAG
- Manajemen penuh inventaris fisik bertingkat **`Data Center → Rack → Switch → Port & VLAN Policy`**.
- **Tampilan Berjenjang 2 Tingkat (*Progressive Disclosure*):**
  - Level **Data Center** menampilkan ringkasan kapasitas & strip switch (`▾ Show All` / `▴ Show Less`) + fitur pencarian **Search Data Center** (cari berdasarkan nama DC, hostname switch, nama port, VLAN ID, atau nama pelanggan).
  - Level **Switch** menampilkan daftar ringkas metrik (`Ports`, `Up/Isi`, `Kosong`, `Down`, jumlah `Bonding`, jumlah `VLANs`) sebelum diperluas per perangkat melalui **`▾ Show More`**.
- **Visual Chassis Plotter & Bonding/LAG:** Otomatis mendeteksi spesifikasi port datasheet multi-vendor (*Arista DCS-7050S / DCS-7060CX*, *Ruijie RG-S6220 / S6120 / S6510 / S5750*, *Juniper QFX5200 / QFX5110 / QFX5120*, *Huawei CE6865 / S6730*, *Cisco Catalyst/Nexus*, *MikroTik CRS/CCR*) beserta penghitungan agregasi bandwidth port bonding (mis. `200G (2×100G)` atau `40G (4×10G)`).
- **Relokasi & Hapus Aman:** Mendukung pemindahan Switch ke Data Center/Rack lain dengan dropdown bertingkat (`Data Center * → Rack *` / buat Rack baru inline) dan sinkronisasi berjenjang `KETERANGAN_DATA_CENTER` pada seluruh interkoneksi terkait, serta fitur hapus DC / Rack / Switch dengan *Impact Guard* & audit log.

### Modul 4: Multi-Vendor Switch CLI Parser & Credential Sanitizer
Memungkinkan operator menempel langsung output CLI mentah di modal **`⌨ CLI`** dengan deteksi format & hostname otomatis:
- **Vendor & Format Didukung:**
  - **Arista EOS & Cisco IOS/NX-OS:** `show interfaces status` + `show running-config` (termasuk breakout 4-lane seperti `Ethernet29/1..4` serta `Port-Channel / Po`).
  - **Ruijie RGOS:** `show interfaces status` / `show interface description` + `running-config` (`Te0/`, `Fo0/`, `TF0/`, `Hu0/`, `Gi0/`, `AggregatePort / Ag`, serta pembedaan status fisik `down` vs `administratively down`).
  - **Huawei VRP:** `display interface brief` + `display current-configuration` (`Eth-Trunk`, `10GE/40GE/100GE`).
  - **Juniper Junos (QFX / EX / MX):** Mendukung baik baris datar (`set interfaces ...` + `show interfaces terse`) maupun blok hirarkis **`{ ... }` `show configuration`** (multi-line `members [ ... ]`, resolusi nama simbolik dari blok `vlans { ... }`, deteksi **`QinQ`** `encapsulation extended-vlan-bridge` + `input-vlan-map push`, member **`802.3ad ae0`**, `disable;` → status `Down`, IP manajemen dari `irb`, ekstraksi model dari `vendor-id`, serta penyaringan otomatis 128 stub breakout bawaan pabrik `xe-0/0/N:0..3`).
- **Sanitasi Ketat Kredensial:** Memblokir dan melewati seluruh baris/blok `enable secret`, `password`, `username ... secret`, `encrypted-password`, `## SECRET-DATA`, `root-authentication`, `login`, serta `snmp community` agar tidak pernah diproses ataupun tersimpan di database.

### Modul 5: Validasi VLAN & Manajemen Interkoneksi Local Loop
- Mendukung empat mode VLAN standar operasional: **`Access`**, **`Trunk`**, **`Hybrid`**, dan **`QinQ`** (`S-VLAN` / `C-VLAN`).
- Melakukan validasi otomatis terhadap rentang valid (`1–4094`), daftar **Reserved VLAN** (default `1,1002,1003,1004,1005`), kebijakan `MASTER_VLAN` switch (*Strict VLAN Policy* opsional), pencegahan pemakaian Port `Uplink` atau port berstatus `Down` oleh klien, serta deteksi konflik alokasi port *Dedicated* vs *Shared*.
- Dilengkapi **Local Loop Importer** berbasis CSV untuk memetakan interkoneksi *point-to-point* / *pass-through* antar Data Center beserta pasangan port-nya secara massal dan idempoten.

### Modul 6: Data Quality Watchdog, Deduplikasi & Periodic Digest
- Evaluasi aturan kelengkapan field (`VALIDATION_RULES`) dan integritas relasi lintas tabel (`DATA_ISSUES` dengan tingkat keparahan `High / Medium / Low`).
- Deteksi potensi duplikasi pelanggan, antrean **Needs Review**, pelacakan riwayat interaksi/follow-up (`INTERAKSI`), dan pengiriman email **Daily Data Quality Digest** terjadwal via `MailApp` ke penerima yang diatur.

### Modul 7: Executive Report Center & Native OOXML `.xlsx` Exporter
- Dasbor analitik interaktif menggunakan **Chart.js 4.4.3** (distribusi segmen, tipe layanan, status data, utilitas POP/Switch).
- Fitur impor/ekspor CSV terstruktur serta **`ExcelExportService.js`**—generator file `.xlsx` (**Pure-JS OOXML + Zip/Gzip Builder**) tanpa library eksternal yang menghasilkan multi-sheet workbook lengkap dengan styling, ringkasan tabel, dan grafik native Excel.

### Modul 8: Hybrid Operator Auth, RBAC 4 Peran & Audit Trail
- **Auto-Entry Deployer & Operator Switcher:** Memasuki aplikasi tanpa login manual berbasis identitas pemilik sesi/deployer dengan kemampuan beralih operator aktif (`Super Admin`, `Admin`, `Staff`, `Viewer`) atau verifikasi kata sandi berbasis *Salted Hash*.
- **Pembatasan Data Sensitif:** `MANAGEMENT_IP` switch otomatis disamarkan (`Restricted`) bagi peran tanpa hak `sensitive:view_mgmt_ip`, sedangkan aksi kritis mencatat jejak lengkap di `LOG_AKTIVITAS`.

---

## 4. Logika Validasi Teknis & Klasifikasi Otomatis

- **Hierarki Lokasi Koneksi (`evaluateInterconnection_`):** Memastikan relasi konsisten `DATA_CENTER_ID → RACK_ID (DC cocok) → SWITCH_ID (Rack cocok) → PORT_ID (Switch cocok & Port berstatus Up / bukan Uplink)`.
- **Penentuan Arah Port (`Client` vs `Uplink`) pada CLI:**
  - Prefix koneksi pelanggan (`BACKHAUL-*`, `LL-*`, `XCONN-*`) diklasifikasikan sebagai `Client` dan disinkronkan ke interkoneksi/pelanggan terkait.
  - Prefix backbone/peer (`TO-CORE*`, `TO-RUIJIE*`, `TO-ARISTA*`, `TO-MX*`, `TO-HUAWEI*`, `TO-QFX*`, `TO-HW-*`, `HUAWEI-*`, `ARISTA*`, `UPLINK*`, `BONDING-*`, `PO*`, `AG*`, `ETH-TRUNK*`, `RO-*`, atau port member bonding/trunk multi-VLAN tanpa deskripsi) diklasifikasikan sebagai `Uplink` sehingga aman dari pemilihan klien.
- **Klasifikasi Nama Bonding Multi-Vendor (`detectSwitchBondingSpec_`):** Memprioritaskan penamaan bonding yang sudah ada pada switch (*existing LAG*), lalu memetakan signature vendor (`Ag` untuk Ruijie, `Eth-Trunk` untuk Huawei, `ae` untuk Juniper, `BAGG` untuk H3C, `lag` untuk Aruba, `bonding` untuk MikroTik, dan `Po` untuk Arista/Cisco).

---

## 5. Spesifikasi Teknis & Skema Penyimpanan Data (16 Tabel)

Seluruh state persisten disimpan pada **16 sheet Google Sheets** yang diinisialisasi otomatis oleh `setupDatabase()`:

| Nama Sheet | Primary Key | Fungsi & Cakupan Data |
| :--- | :--- | :--- |
| `MASTER_PELANGGAN` | `CUSTOMER_ID` | Induk pelanggan, metadata ERP, brand/cabang, status kelengkapan, `EXTENDED_FIELDS_JSON`. |
| `PELANGGAN_SITES` | `SITE_RECORD_ID` | Detail cabang bundling multi-site, No. FB, bandwidth, harga, dan status `Active/Churn/Terminate`. |
| `INTERKONEKSI` | `INTERCONNECTION_ID` | Pemetaan pelanggan ↔ DC ↔ Rack ↔ Switch ↔ Port beserta mode VLAN & status aktif. |
| `MASTER_DC` | `DC_ID` | Master Data Center / POP (`DC_CODE`, `DC_NAME`, `LOCATION`, `STATUS`). |
| `MASTER_RACK` | `RACK_ID` | Master Rack per Data Center (`DC_ID`, `RACK_NAME`, `LOCATION`, `STATUS`). |
| `MASTER_SWITCH` | `SWITCH_ID` | Master Switch per Rack (`VENDOR`, `MODEL`, `MANAGEMENT_IP`, `SUPPORTS_HYBRID`). |
| `MASTER_PORT` | `PORT_ID` | Daftar port fisik & baris bonding logis (`PORT_TYPE`, `PORT_ROLE`, `BONDING_GROUP`, `UPLINK_TARGET`). |
| `MASTER_VLAN` | `VLAN_POLICY_ID` | Kebijakan VLAN per switch (`VLAN_ID`, `VLAN_NAME`, `MODE_ALLOWED`). |
| `DATA_ISSUES` | `ISSUE_ID` | Hasil audit Data Quality (*MISSING / INVALID / CONFLICT*) beserta tingkat keparahan. |
| `NOTIFICATIONS` | `NOTIFICATION_ID` | Antrean notifikasi internal operator terkait temuan validasi dan tugas. |
| `VALIDATION_RULES` | `RULE_ID` | Aturan validasi dinamis per tipe pelanggan & severity. |
| `INTERAKSI` | `INTERACTION_ID` | Log komunikasi, PIC, dan agenda follow-up pelanggan. |
| `MASTER_REFERENSI` | `REF_ID` | Nilai dropdown terpusat (kategori, layanan, kota, status, dll.). |
| `LOG_AKTIVITAS` | `LOG_ID` | Audit trail setiap operasi CRUD, impor, CLI sync, arsip, dan penghapusan permanen. |
| `PENGATURAN` | `SETTING_KEY` | Konfigurasi runtime aplikasi (digest email, sinkronisasi, reserved VLAN, strict VLAN). |
| `USERS` | `USER_ID` | Daftar operator/pengguna, peran RBAC, izin khusus, dan hash kredensial. |

---

## 6. Peta Direktori & Berkas Repositori

```text
.
├── .clasp.example.json                  # Template konfigurasi Clasp (salin menjadi .clasp.json)
├── .claspignore                         # Daftar file lokal yang dikecualikan saat clasp push
├── .gitignore                           # Aturan pengecualian file lokal, rahasia, & seed privat
├── README.md                            # Dokumentasi arsitektur & panduan repositori
├── src/
│   ├── appsscript.json                  # Manifest GAS (Runtime V8, Asia/Jakarta, Web App config)
│   ├── backend/
│   │   ├── Config.js                    # Skema 16 tabel, definisi 4 role RBAC, pengaturan default
│   │   ├── UtilityService.js            # Helper teks, ID generator, parseVlanSpec_, format Rupiah
│   │   ├── DataRepository.js            # Abstraksi SpreadsheetApp, batch write, caching & LockService
│   │   ├── AuditService.js              # Pencatatan LOG_AKTIVITAS & viewer riwayat perubahan
│   │   ├── AuthService.js               # Autentikasi hybrid, operator switcher, hashing & RBAC guard
│   │   ├── Code.js                      # Entrypoint doGet(), include(), setupDatabase(), menu & trigger
│   │   ├── CustomerService.js           # CRUD pelanggan, duplikasi, arsip/pulihkan & permanent delete
│   │   ├── DataCenterService.js         # CRUD & hapus berjenjang MASTER_DC (+ impact guard)
│   │   ├── RackService.js               # CRUD, pemindahan DC & hapus berjenjang MASTER_RACK
│   │   ├── SwitchService.js             # CRUD, pemindahan DC/Rack bertingkat & hapus MASTER_SWITCH
│   │   ├── PortService.js               # Bulk port generator, deteksi datasheet & CRUD Bonding/LAG
│   │   ├── VLANValidationService.js     # Validasi mode Access/Trunk/Hybrid/QinQ & MASTER_VLAN policy
│   │   ├── InterconnectionService.js    # Manajemen interkoneksi & evaluasi hierarki konsistensi
│   │   ├── LocalLoopImportService.js    # Parser & importer CSV Local Loop multi-POP idempoten
│   │   ├── SwitchConfigImportService.js # Multi-vendor CLI parser (EOS/IOS/RGOS/VRP/Junos) & sanitizer
│   │   ├── SheetSyncService.js          # Sinkronisasi dua arah CIFO/SIMAYA/FORTIVA & trigger onEdit
│   │   ├── BundlingService.js           # Sinkronisasi & rekonsiliasi cabang Bundling Multi-Site
│   │   ├── DataCompletenessService.js   # Mesin deteksi kelengkapan data, duplikat & backlog review
│   │   ├── ValidationService.js         # Eksekutor aturan VALIDATION_RULES dinamis
│   │   ├── NotificationService.js       # Notifikasi in-app & Daily Data Quality Email Digest
│   │   ├── ReportService.js             # Aggregasi metrik laporan & impor/ekspor CSV
│   │   ├── ExcelExportService.js        # Builder OOXML .xlsx pure-JS dengan grafik native Excel
│   │   └── UserService.js               # Manajemen operator & hak akses per user
│   └── frontend/
│       ├── Index.html                   # Shell utama SPA, sidebar navigasi & topbar operator
│       ├── Styles.html                  # Konfigurasi Tailwind CSS & token desain antarmuka
│       ├── Scripts.html                 # Controller SPA, plotter chasis switch, modal & validator UI
│       ├── partials/
│       │   ├── Components.html          # Modal reusable (Confirm, DC/Rack/Switch/Port, CLI, Bundling)
│       │   └── CustomerForm.html        # Form pelanggan ~80 kolom & input interkoneksi inline
│       └── views/
│           ├── Dashboard.html           # Ringkasan KPI, grafik Chart.js & backlog prioritas
│           ├── Customers.html           # Tabel pelanggan multi-filter & status kelengkapan
│           ├── CustomerDetail.html      # Profil 360° pelanggan, cabang, interkoneksi & interaksi
│           ├── Bundling.html            # Monitor klien bundling multi-site & kontrol rekonsiliasi
│           ├── Interconnections.html    # Peta Data Center, Rack, Switch, Port visual & list koneksi
│           ├── DataQuality.html         # Antrean temuan validasi & Needs Review queue
│           ├── Reports.html             # Ekspor workbook .xlsx, CSV import/export & log aktivitas
│           └── Settings.html            # Master Data, Aturan Validasi, User & Konfigurasi Sistem
└── tests/
    └── run_tests.js                     # Suite uji otomatis menyeluruh di Node VM sandbox
```

---

## 7. Panduan Instalasi, Keamanan Konfigurasi & Deployment

### Persiapan Awal (*Clean Clone*)

1. **Salin template Clasp:**
   ```bash
   cp .clasp.example.json .clasp.json
   ```
   Isi nilai `scriptId` di `.clasp.json` dengan ID proyek Google Apps Script milik Anda (`.clasp.json` otomatis diabaikan oleh `.gitignore`).

2. **Konfigurasi ID Spreadsheet secara Aman (Pilih salah satu):**
   - **Cara 1 — Script Properties (Disarankan untuk tim):** Di Apps Script Editor → *Project Settings → Script Properties*, tambahkan key `SPREADSHEET_ID` berisi ID Google Spreadsheet utama Anda.
   - **Cara 2 — File Override Lokal (`.gitignore`d):** Buat file `src/backend/LocalSecrets.local.js` di mesin lokal Anda:
     ```javascript
     var LOCAL_SECRET_OVERRIDES = {
       SPREADSHEET_ID: "<ID_SPREADSHEET_UTAMA_ANDA>",
       BUNDLING_SPREADSHEET_ID: "<ID_SPREADSHEET_BUNDLING_OPSIONAL>"
     };
     ```

3. **Push & Deploy ke Google Apps Script:**
   ```bash
   # Unggah seluruh modul src/ ke proyek Google Apps Script
   npx @google/clasp push -f

   # Perbarui Web App deployment aktif
   npx @google/clasp deploy -i <DEPLOYMENT_ID> -d "Rilis pembaruan WizeHub"
   ```

4. **Inisialisasi Schema:** Jalankan fungsi `setupDatabase()` sekali di Apps Script Editor (atau buka Web App yang akan memanggil `ensureDatabaseInitialized_()` otomatis) untuk membentuk seluruh 16 tabel sheet.

> **Catatan Keamanan Repositori:** Berkas `.gitignore` menjaga agar `.clasp.json`, `.clasprc.json`, `LocalSecrets.local.js`, folder `docs/`, serta dataset seed internal (`*SeedData.js`) tidak pernah terkirim ke GitHub saat melakukan `git push`.

---

## 8. Pengujian Otomatis (21 Verification Stages)

Proyek dilengkapi simulator Google Apps Script in-memory di dalam [tests/run_tests.js](tests/run_tests.js) (*MockSpreadsheet*, *MockCache*, *MockProperties*, *MailApp*, *Utilities.gzip*, dan pengecekan sintaks & ID DOM `Scripts.html` / `Components.html`):

```bash
node tests/run_tests.js
```

Cakupan 21 tahap uji otomatis meliputi:
1. Validasi sintaks JavaScript UI (`Scripts.html`), *cross-check* ID elemen HTML & nama API backend.
2. Auto-setup schema 16 sheet, Passwordless Operator Entry, Operator Switching, RBAC 4 peran, serta masking `MANAGEMENT_IP`.
3. CRUD Pelanggan, deteksi duplikat, aturan kelengkapan field, konfirmasi perubahan tipe layanan, interaksi, Data Quality issues & Daily Email Digest.
4. Sinkronisasi dua arah sheet `CIFO / SIMAYA / FORTIVA` (~80 kolom, rumus & trigger `onEdit`) dan manajemen cabang *Multi-Site Bundling*.
5. Generasi workbook `.xlsx` OOXML lengkap dengan verifikasi struktur Zip & native Excel charts.
6. *Bulk port generation*, deteksi datasheet switch multi-vendor, impor CSV Local Loop, parser CLI *Arista EOS / Cisco / Ruijie RGOS / Huawei / Juniper Junos `show configuration`*, sanitasi kredensial CLI, plotting Bonding/LAG, pemindahan Switch antar Data Center, dan hapus berjenjang **DC / Rack / Switch**.

---

## 9. Standalone Node.js + MySQL Deployment (Branch `nodejs-sql`)

Branch `nodejs-sql` menambahkan runtime **Express + MySQL (`mysql2/promise`)** di samping tetap menjaga kompatibilitas penuh dengan seluruh modul bisnis dan antarmuka WizeHub CIS (`server.js`, `lib/mysqlStore.js`, `lib/gasRuntime.js`, `lib/htmlRenderer.js`, `sql/schema.sql`, `scripts/migrate.js`).

### Instalasi di Server Ubuntu / Debian (Baremetal)

```bash
# 1. Tarik branch nodejs-sql ke direktori aplikasi
cd /var/www/wizehub-cis
git init -b nodejs-sql
git config --global --add safe.directory /var/www/wizehub-cis
git remote add origin https://github.com/wildhunterfest/wizehub-customer-information-system.git
git fetch origin
git reset --hard origin/nodejs-sql

# 2. Konfigurasi environment & install dependencies produksi
cp .env.example .env
# Edit .env: sesuaikan DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, PORT
npm install --omit=dev

# 3. Buat 17 tabel MySQL + KV_STORE & seed referensi awal
npm run db:migrate

# 4. Atur permission & jalankan via Supervisor / systemd
chown -R www-data:www-data /var/www/wizehub-cis
# Contoh unit tersedia di deploy/supervisor-customer-app.conf.example & deploy/nginx-customer-app.conf.example
```

### SNMP Trap Listener (Otomatis Update Status Port Switch)

Pada mode Node.js + MySQL, server otomatis mendengarkan **SNMPv1 & SNMPv2c Trap via UDP** (default port `1162`, bisa diubah lewat `SNMP_TRAP_PORT` di `.env`) serta endpoint webhook `POST /api/snmp/trap`:
- Jika ingin switch mengarah ke port standar UDP `162` saat proses berjalan sebagai `www-data` (non-root), aktifkan redirect firewall sekali saja di server:
  ```bash
  iptables -t nat -A PREROUTING -p udp --dport 162 -j REDIRECT --to-port 1162
  ```
- Saat switch mengirim `linkDown` / `linkUp` (berisi `ifIndex` / `ifDescr` / `ifName`), status port di `Data Center Inventory` langsung berubah **`Down`/`Up`** secara otomatis dan tersimpan di MySQL `SNMP_TRAPS`.

### Pengujian Lengkap (GAS Simulator + Node.js/MySQL Suite)

```bash
npm test
```
