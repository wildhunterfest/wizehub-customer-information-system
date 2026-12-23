/******************************************************
 * CONFIG.JS
 * Konfigurasi global, struktur sheet, role, dan seed.
 ******************************************************/

var CONFIG = {
  SPREADSHEET_ID: "",
  APP_NAME: "WizeHub",
  APP_VERSION: "1.3.0",
  FAVICON_URL: "",
  CACHE_TTL_SECONDS: 300,
  SESSION_TTL_SECONDS: 21600,
  RESERVED_VLANS_DEFAULT: "1,1002,1003,1004,1005",
  SOURCE_SHEETS: ["CIFO", "SIMAYA", "FORTIVA"]
};

var DB = {
  USERS: "USERS",
  CUSTOMERS: "MASTER_PELANGGAN",
  SITES: "PELANGGAN_SITES",
  CONNECTIONS: "INTERKONEKSI",
  DC: "MASTER_DC",
  RACK: "MASTER_RACK",
  SWITCH: "MASTER_SWITCH",
  PORT: "MASTER_PORT",
  VLAN: "MASTER_VLAN",
  SNMP_TRAPS: "SNMP_TRAPS",
  IPAM_SUBNETS: "IPAM_SUBNETS",
  IPAM_ADDRESSES: "IPAM_ADDRESSES",
  ISSUES: "DATA_ISSUES",
  NOTIFICATIONS: "NOTIFICATIONS",
  VALIDATION_RULES: "VALIDATION_RULES",
  INTERACTIONS: "INTERAKSI",
  REFERENCES: "MASTER_REFERENSI",
  LOGS: "LOG_AKTIVITAS",
  SETTINGS: "PENGATURAN",
  API_KEYS: "API_KEYS"
};

var MASTER_CACHEABLE_SHEETS = [
  DB.DC,
  DB.RACK,
  DB.SWITCH,
  DB.PORT,
  DB.VLAN,
  DB.VALIDATION_RULES,
  DB.REFERENCES,
  DB.SETTINGS
];

var HEADERS = {
  USERS: [
    "USER_ID", "EMAIL", "NAME", "ROLE", "STATUS",
    "PASSWORD_HASH", "PASSWORD_SALT", "PERMISSIONS_JSON",
    "LAST_LOGIN_AT", "CREATED_AT", "UPDATED_AT"
  ],

  MASTER_PELANGGAN: [
    "CUSTOMER_ID", "CUSTOMER_TYPE", "CUSTOMER_NAME",
    "COMPANY_NAME", "CUSTOMER_CATEGORY", "CUSTOMER_STATUS",
    "CONTACT_PERSON", "PHONE", "ALTERNATIVE_PHONE", "EMAIL",
    "ADDRESS", "CITY", "PROVINCE", "CUSTOMER_SOURCE",
    "ASSIGNED_STAFF", "SERVICE_TYPE", "NOTES",
    "CREATED_AT", "CREATED_BY", "UPDATED_AT", "UPDATED_BY",
    "DELETED_AT", "DELETED_BY", "IS_DELETED",
    "COMPLETENESS_STATUS",
    "SOURCE_SHEET", "SOURCE_ROW", "SOURCE_KEY",
    "ID_PELANGGAN", "BRAND", "BRANCH", "SEGMENT",
    "BANDWIDTH", "SITE_NAME", "IP_ADDRESS", "SN_ONU",
    "CONTRACT_STATUS", "MRR_AFTER_TAX",
    "EXTENDED_FIELDS_JSON", "LAST_SYNCED_AT"
  ],

  INTERKONEKSI: [
    "INTERCONNECTION_ID", "CUSTOMER_ID",
    "DATA_CENTER_ID", "RACK_ID", "SWITCH_ID", "PORT_ID",
    "VLAN_MODE", "VLAN_ID", "NATIVE_VLAN", "ALLOWED_VLANS",
    "KETERANGAN_DATA_CENTER", "INTERCONNECTION_NOTES",
    "CONNECTION_STATUS", "CREATED_AT", "CREATED_BY",
    "UPDATED_AT", "UPDATED_BY", "IS_DELETED"
  ],

  MASTER_DC: [
    "DC_ID", "DC_CODE", "DC_NAME", "LOCATION", "STATUS", "NOTES"
  ],

  MASTER_RACK: [
    "RACK_ID", "DC_ID", "RACK_NAME", "LOCATION", "STATUS",
    "RACK_TYPE", "RACK_SIZE", "POWER_CAPACITY", "WEIGHT_RACK",
    "WEIGHT_MAX", "TYPE_MMR", "TENANT", "NOTES"
  ],

  MASTER_SWITCH: [
    "SWITCH_ID", "RACK_ID", "HOSTNAME", "VENDOR",
    "MODEL", "MANAGEMENT_IP", "STATUS", "SUPPORTS_HYBRID",
    "SNMP_ENABLED", "SNMP_VERSION", "SNMP_COMMUNITY",
    "LAST_TRAP_AT", "LAST_TRAP_TYPE", "LAST_TRAP_SUMMARY",
    "SNMP_IFINDEX_MAP_JSON", "SNMP_TELEMETRY_JSON",
    "SNMP_V3_CONFIG_JSON"
  ],

  MASTER_PORT: [
    "PORT_ID", "SWITCH_ID", "PORT_NAME", "PORT_TYPE",
    "OPERATIONAL_STATUS", "ASSIGNMENT_POLICY", "ASSIGNMENT_STATUS",
    "PORT_ROLE", "UPLINK_TARGET", "NOTES", "BONDING_GROUP"
  ],

  MASTER_VLAN: [
    "VLAN_POLICY_ID", "SWITCH_ID", "VLAN_ID",
    "VLAN_NAME", "MODE_ALLOWED", "STATUS"
  ],

  SNMP_TRAPS: [
    "TRAP_ID", "SWITCH_ID", "SOURCE_IP", "HOSTNAME",
    "SNMP_VERSION", "COMMUNITY", "TRAP_OID", "TRAP_TYPE",
    "SEVERITY", "PORT_ID", "PORT_NAME", "IF_INDEX",
    "PREV_PORT_STATUS", "NEW_PORT_STATUS", "AUTO_UPDATED",
    "SUMMARY", "VARBINDS_JSON", "RECEIVED_AT"
  ],

  IPAM_SUBNETS: [
    "SUBNET_ID", "PARENT_SUBNET_ID", "CIDR", "IP_VERSION",
    "NETWORK_INT", "BROADCAST_INT", "PREFIX_LEN", "SUBNET_NAME",
    "VRF", "ROLE", "STATUS", "DC_ID", "VLAN_ID", "GATEWAY",
    "CUSTOMER_ID", "RAW_CLIENT_NAME", "MATCH_STATUS", "MATCH_SCORE",
    "MATCH_NOTE", "SOURCE_LABEL", "NOTES",
    "CREATED_AT", "CREATED_BY", "UPDATED_AT", "UPDATED_BY", "IS_DELETED",
    "OWNER_ENTITY", "TENANT_ENTITY", "REGION_CODE", "GATEWAY_ROUTER",
    "GATEWAY_INTERFACE", "TICKET_NO", "QUARANTINE_UNTIL", "TAGS"
  ],

  IPAM_ADDRESSES: [
    "IP_RECORD_ID", "SUBNET_ID", "IP_ADDRESS", "IP_INT", "IP_VERSION",
    "PREFIX_LEN", "VRF", "STATUS", "ASSIGNMENT_TYPE", "HOSTNAME",
    "CUSTOMER_ID", "SITE_RECORD_ID", "INTERCONNECTION_ID", "SWITCH_ID",
    "DC_ID", "VLAN_ID", "RAW_CLIENT_NAME", "MATCH_STATUS", "MATCH_SCORE",
    "MATCH_NOTE", "MAC_ADDRESS", "LIVE_STATUS", "LAST_SEEN_AT",
    "SOURCE_LABEL", "DESCRIPTION", "NOTES",
    "CREATED_AT", "CREATED_BY", "UPDATED_AT", "UPDATED_BY", "IS_DELETED",
    "OWNER_ENTITY", "TENANT_ENTITY", "REGION_CODE", "GATEWAY_ROUTER",
    "GATEWAY_INTERFACE", "TICKET_NO", "QUARANTINE_UNTIL", "TAGS"
  ],

  DATA_ISSUES: [
    "ISSUE_ID", "CUSTOMER_ID", "INTERCONNECTION_ID",
    "ISSUE_TYPE", "FIELD_NAME", "ISSUE_DESCRIPTION",
    "SEVERITY", "ISSUE_STATUS", "ASSIGNED_TO",
    "DETECTED_AT", "RESOLVED_AT"
  ],

  NOTIFICATIONS: [
    "NOTIFICATION_ID", "USER_ID", "RELATED_ISSUE_ID",
    "TITLE", "MESSAGE", "TARGET_RECORD_ID",
    "IS_READ", "CREATED_AT"
  ],

  VALIDATION_RULES: [
    "RULE_ID", "CUSTOMER_TYPE", "FIELD_NAME",
    "REQUIRED", "VALIDATION_TYPE", "ACTIVE",
    "ERROR_MESSAGE", "SEVERITY"
  ],

  INTERAKSI: [
    "INTERACTION_ID", "CUSTOMER_ID", "INTERACTION_TYPE",
    "CHANNEL", "SUMMARY", "FOLLOW_UP_DATE",
    "FOLLOW_UP_STATUS", "PIC", "INTERNAL_NOTE",
    "CREATED_AT", "CREATED_BY", "UPDATED_AT", "IS_DELETED"
  ],

  MASTER_REFERENSI: [
    "REF_ID", "CATEGORY", "CODE", "LABEL", "SORT_ORDER", "ACTIVE"
  ],

  LOG_AKTIVITAS: [
    "LOG_ID", "ACTOR", "ACTION", "ENTITY_TYPE",
    "ENTITY_ID", "DESCRIPTION", "CREATED_AT"
  ],

  PENGATURAN: [
    "SETTING_KEY", "SETTING_VALUE", "DESCRIPTION", "UPDATED_AT", "UPDATED_BY"
  ],

  API_KEYS: [
    "API_KEY_ID", "NAME", "KEY_PREFIX", "KEY_HASH", "KEY_SALT",
    "SCOPES_JSON", "ALLOWED_IPS", "RATE_LIMIT_PER_MIN", "STATUS",
    "EXPIRES_AT", "LAST_USED_AT", "LAST_USED_IP", "REQUEST_COUNT",
    "NOTES", "CREATED_AT", "CREATED_BY", "UPDATED_AT", "UPDATED_BY", "IS_DELETED"
  ],

  PELANGGAN_SITES: [
    "SITE_RECORD_ID", "CUSTOMER_ID", "COMPANY_NAME", "SOURCE_SHEET", "SOURCE_TAB",
    "NO_FB", "EXTERNAL_CUSTOMER_ID", "SITE_NAME", "BANDWIDTH", "SERVICE_NAME",
    "TECH_CLIENT_NAME", "SITE_BY_OLT", "SN_ONU", "TECH_SERVICE", "IP_ADDRESS",
    "ADDITIONAL_IP", "START_DATE", "END_DATE", "INSTALL_ADDRESS", "PRICE_EXC_PPN",
    "SITE_STATUS", "MATCH_STATUS", "MATCH_NOTE", "STATUS_REASON", "STATUS_CHANGED_AT",
    "NOTES", "CREATED_AT", "CREATED_BY", "UPDATED_AT", "UPDATED_BY", "IS_DELETED"
  ]
};

var ROLES = {
  SUPER_ADMIN: "Super Admin",
  ADMIN: "Admin",
  STAFF: "Staff",
  VIEWER: "Viewer"
};

var ROLE_PERMISSIONS = {
  "Super Admin": {
    "customer:view": true,
    "customer:create": true,
    "customer:edit": true,
    "customer:archive": true,
    "customer:permanent_delete": true,
    "interconnection:view": true,
    "interconnection:manage": true,
    "ipam:view": true,
    "ipam:manage": true,
    "master:view": true,
    "master:manage": true,
    "issue:view": true,
    "issue:manage": true,
    "report:export": true,
    "report:import": true,
    "user:manage": true,
    "audit:view": true,
    "settings:manage": true,
    "sensitive:view_mgmt_ip": true,
    "interaction:manage": true,
    "internal_note:view": true
  },
  "Admin": {
    "customer:view": true,
    "customer:create": true,
    "customer:edit": true,
    "customer:archive": true,
    "customer:permanent_delete": false,
    "interconnection:view": true,
    "interconnection:manage": true,
    "ipam:view": true,
    "ipam:manage": true,
    "master:view": true,
    "master:manage": true,
    "issue:view": true,
    "issue:manage": true,
    "report:export": true,
    "report:import": true,
    "user:manage": false,
    "audit:view": true,
    "settings:manage": false,
    "sensitive:view_mgmt_ip": true,
    "interaction:manage": true,
    "internal_note:view": true
  },
  "Staff": {
    "customer:view": true,
    "customer:create": true,
    "customer:edit": true,
    "customer:archive": false,
    "customer:permanent_delete": false,
    "interconnection:view": true,
    "interconnection:manage": true,
    "ipam:view": true,
    "ipam:manage": true,
    "master:view": true,
    "master:manage": false,
    "issue:view": true,
    "issue:manage": true,
    "report:export": true,
    "report:import": false,
    "user:manage": false,
    "audit:view": false,
    "settings:manage": false,
    "sensitive:view_mgmt_ip": false,
    "interaction:manage": true,
    "internal_note:view": true
  },
  "Viewer": {
    "customer:view": true,
    "customer:create": false,
    "customer:edit": false,
    "customer:archive": false,
    "customer:permanent_delete": false,
    "interconnection:view": true,
    "interconnection:manage": false,
    "ipam:view": true,
    "ipam:manage": false,
    "master:view": true,
    "master:manage": false,
    "issue:view": false,
    "issue:manage": false,
    "report:export": false,
    "report:import": false,
    "user:manage": false,
    "audit:view": false,
    "settings:manage": false,
    "sensitive:view_mgmt_ip": false,
    "interaction:manage": false,
    "internal_note:view": false
  }
};

var DEFAULT_VALIDATION_RULES = [
  ["RULE-001", "ALL", "CUSTOMER_NAME", true, "REQUIRED", true, "Nama pelanggan wajib diisi.", "High"],
  ["RULE-002", "ALL", "CUSTOMER_TYPE", true, "REQUIRED", true, "Tipe pelanggan wajib dipilih.", "High"],
  ["RULE-003", "ALL", "CUSTOMER_STATUS", true, "REQUIRED", true, "Status pelanggan wajib dipilih.", "Medium"],
  ["RULE-004", "ALL", "PHONE_OR_EMAIL", true, "CONTACT_ANY", true, "Minimal satu kontak (telepon atau email) wajib diisi.", "High"],
  ["RULE-005", "ALL", "EMAIL", false, "EMAIL_FORMAT", true, "Format email tidak valid.", "Medium"],
  ["RULE-006", "ALL", "PHONE", false, "PHONE_FORMAT", true, "Format nomor telepon utama tidak valid (minimal 7 digit).", "Medium"],
  ["RULE-007", "ALL", "ALTERNATIVE_PHONE", false, "PHONE_FORMAT", true, "Format nomor telepon alternatif tidak valid.", "Low"],
  ["RULE-008", "Local Loop", "INTERCONNECTION", true, "MIN_ONE_CONNECTION", true, "Pelanggan Local Loop wajib memiliki minimal satu interkoneksi.", "High"],
  ["RULE-009", "Local Loop", "CONTACT_PERSON", false, "RECOMMENDED", false, "Contact person disarankan diisi untuk pelanggan Local Loop.", "Low"]
];

var DEFAULT_REFERENCES = [
  ["REF-CT-01", "CUSTOMER_TYPE", "Local Loop", "Local Loop", 1, true],
  ["REF-CT-02", "CUSTOMER_TYPE", "Corporate", "Corporate", 2, true],
  ["REF-CT-03", "CUSTOMER_TYPE", "Enterprise", "Enterprise", 3, true],
  ["REF-CT-04", "CUSTOMER_TYPE", "Dedicated", "Dedicated", 4, true],
  ["REF-CT-05", "CUSTOMER_TYPE", "Retail", "Retail", 5, true],
  ["REF-CT-06", "CUSTOMER_TYPE", "Other", "Other", 6, true],
  ["REF-CS-01", "CUSTOMER_STATUS", "Active", "Active", 1, true],
  ["REF-CS-02", "CUSTOMER_STATUS", "Prospect", "Prospect", 2, true],
  ["REF-CS-03", "CUSTOMER_STATUS", "Draft", "Draft", 3, true],
  ["REF-CS-04", "CUSTOMER_STATUS", "Suspended", "Suspended", 4, true],
  ["REF-CS-05", "CUSTOMER_STATUS", "Inactive", "Inactive", 5, true],
  ["REF-CAT-01", "CUSTOMER_CATEGORY", "ISP / Operator", "ISP / Operator", 1, true],
  ["REF-CAT-02", "CUSTOMER_CATEGORY", "Enterprise", "Enterprise", 2, true],
  ["REF-CAT-03", "CUSTOMER_CATEGORY", "Government", "Government", 3, true],
  ["REF-CAT-04", "CUSTOMER_CATEGORY", "Education", "Education", 4, true],
  ["REF-CAT-05", "CUSTOMER_CATEGORY", "SMB", "SMB", 5, true],
  ["REF-SRC-01", "CUSTOMER_SOURCE", "Direct Sales", "Direct Sales", 1, true],
  ["REF-SRC-02", "CUSTOMER_SOURCE", "Referral", "Referral", 2, true],
  ["REF-SRC-03", "CUSTOMER_SOURCE", "Website", "Website", 3, true],
  ["REF-SRC-04", "CUSTOMER_SOURCE", "Partner", "Partner", 4, true],
  ["REF-CH-01", "INTERACTION_CHANNEL", "Phone", "Phone", 1, true],
  ["REF-CH-02", "INTERACTION_CHANNEL", "WhatsApp", "WhatsApp", 2, true],
  ["REF-CH-03", "INTERACTION_CHANNEL", "Email", "Email", 3, true],
  ["REF-CH-04", "INTERACTION_CHANNEL", "On-site Visit", "On-site Visit", 4, true],
  ["REF-CH-05", "INTERACTION_CHANNEL", "Meeting", "Meeting", 5, true]
];

var DEFAULT_SETTINGS = [
  ["ADMIN_CAN_MANAGE_MASTER", "true", "Izinkan role Admin mengelola Master DC, Rack, Switch, Port, VLAN, dan Rules.", "", "SYSTEM"],
  ["ALLOW_HYBRID_VLAN", "true", "Izinkan konfigurasi VLAN mode Hybrid jika switch mendukung.", "", "SYSTEM"],
  ["RESERVED_VLANS", "1,1002,1003,1004,1005", "Daftar VLAN ID/range yang dicadangkan/dibatasi (dipisahkan koma).", "", "SYSTEM"],
  ["ALLOW_SHARED_TRUNK_PORT", "true", "Izinkan pemakaian bersama port berpolicy Shared/Trunk jika VLAN tidak konflik.", "", "SYSTEM"],
  ["EMAIL_DIGEST_ENABLED", "false", "Aktifkan pengiriman ringkasan harian Data Quality ke Admin/Super Admin.", "", "SYSTEM"],
  ["EMAIL_DIGEST_RECIPIENTS", "", "Email penerima tambahan untuk digest harian (dipisahkan koma).", "", "SYSTEM"],
  ["LAST_PERIODIC_VALIDATION_AT", "", "Waktu terakhir pemeriksaan validasi data berkala dijalankan.", "", "SYSTEM"],
  ["LAST_DIGEST_SENT_AT", "", "Waktu terakhir email digest harian dikirim.", "", "SYSTEM"],
  ["SOURCE_SYNC_ENABLED", "true", "Aktifkan sinkronisasi dua arah dengan sheet CIFO, SIMAYA, dan FORTIVA.", "", "SYSTEM"],
  ["LAST_SOURCE_SYNC_AT", "", "Waktu terakhir sinkronisasi sheet CIFO, SIMAYA, dan FORTIVA dijalankan.", "", "SYSTEM"],
  ["LAST_SOURCE_SYNC_SUMMARY", "", "Ringkasan hasil sinkronisasi terakhir dari sheet CIFO, SIMAYA, dan FORTIVA.", "", "SYSTEM"],
  ["BUNDLING_SPREADSHEET_ID", "", "ID Google Spreadsheet klien bundling multi-site untuk sinkronisasi langsung.", "", "SYNC"],
  ["BUNDLING_SEED_IMPORTED", "false", "Status apakah dataset bundling awal sudah diimpor & direkonsiliasi.", "", "SYSTEM"],
  ["LAST_BUNDLING_SYNC_AT", "", "Waktu terakhir sinkronisasi & rekonsiliasi data bundling multi-site dijalankan.", "", "SYSTEM"],
  ["LOCAL_LOOP_CSV_SEED_IMPORTED", "false", "Status apakah dataset CSV Local Loop awal sudah diimpor ke Master & Interkoneksi.", "", "SYSTEM"],
  ["LOCAL_LOOP_CSV_SEED_VERSION", "", "Versi skema dataset CSV Local Loop yang terakhir diterapkan.", "", "SYSTEM"],
  ["CLI_SEED_PRIMARY_IMPORTED", "false", "Status apakah snapshot CLI switch utama lokal sudah disinkronkan.", "", "SYSTEM"],
  ["CLI_SEED_SECONDARY_IMPORTED", "false", "Status apakah snapshot CLI switch sekunder lokal sudah disinkronkan.", "", "SYSTEM"],
  ["RACK_MASTER_SEED_IMPORTED", "false", "Status apakah katalog awal Master DC & Rack sudah disinkronkan.", "", "SYSTEM"],
  ["RACK_MASTER_SEED_VERSION", "", "Versi katalog Master DC & Rack yang terakhir diterapkan.", "", "SYSTEM"],
  ["STRICT_VLAN_POLICY", "false", "Jika true, switch yang memiliki policy MASTER_VLAN menolak VLAN di luar daftar preset.", "", "SYSTEM"],
  ["FAVICON_URL", "", "URL publik gambar PNG untuk ikon tab browser Google Apps Script (misal Google Drive publik berakhiran .png atau &format=png).", "", "SYSTEM"],
  ["SNMP_TRAP_ENABLED", "true", "Aktifkan pemrosesan SNMP Trap untuk memantau dan memperbarui status port switch secara otomatis.", "", "SYSTEM"],
  ["SNMP_TRAP_PORT", "1162", "Port UDP listener SNMP Trap pada server Node.js standalone (contoh: 162 atau 1162).", "", "SYSTEM"],
  ["SNMP_DEFAULT_COMMUNITY", "public", "Community string SNMP default (kosongkan jika menerima semua community internal).", "", "SYSTEM"],
  ["SNMP_AUTO_UPDATE_PORT", "true", "Otomatis memperbarui status operasional port switch (Up/Down) saat trap linkUp/linkDown diterima.", "", "SYSTEM"],
  ["SNMP_TRAP_WEBHOOK_SECRET", "", "Token rahasia opsional untuk validasi HTTP webhook /api/snmp/trap atau Google Apps Script doPost.", "", "SYSTEM"],
  ["SNMP_FLAP_COOLDOWN_SECONDS", "300", "Jeda anti-flapping (detik) per port agar port naik-turun berulang tidak membanjiri notifikasi/Telegram (0 = nonaktif).", "", "SYSTEM"],
  ["SNMP_ALERT_MIN_SEVERITY", "High", "Tingkat keparahan minimal alert eksternal Telegram/Webhook (High = kritis saja, Warning = kritis + peringatan optik/port).", "", "SYSTEM"],
  ["SNMP_ALERT_TELEGRAM_TOKEN", "", "Bot Token Telegram (dari @BotFather) untuk notifikasi gangguan NOC real-time.", "", "SYSTEM"],
  ["SNMP_ALERT_TELEGRAM_CHAT_ID", "", "Chat ID / Group ID Telegram tujuan alert NOC (contoh: -1001234567890).", "", "SYSTEM"],
  ["SNMP_ALERT_WEBHOOK_URL", "", "URL Webhook eksternal opsional (Slack, Discord, WhatsApp Gateway, atau sistem ticketing) untuk alert NOC JSON POST.", "", "SYSTEM"],
  ["SNMP_HISTORY_RETENTION_DAYS", "7", "Lama penyimpanan histori grafik traffic, optik & kesehatan switch di database (hari, 1–30).", "", "SYSTEM"],
  ["SNMP_HISTORY_INTERVAL_SECONDS", "300", "Interval pencatatan sampel histori telemetri per switch (detik, default 300 = 5 menit).", "", "SYSTEM"]
];

var SHEET_COLUMN_GROUPS = [
  "Identitas & ERP",
  "Layanan & Teknis",
  "Tanggal & Status",
  "Billing & Kontrak",
  "PIC & Kontak",
  "Dokumen & BA"
];

/**
 * Skema lengkap seluruh kolom pada sheet CIFO, SIMAYA, dan FORTIVA.
 * Digunakan seragam oleh Sync Engine (read & write-back), Customer Form, dan Customer Detail.
 */
var SHEET_COLUMNS_SCHEMA = [
  { key: "ID_PELANGGAN", header: "ID Pelanggan", group: "Identitas & ERP", type: "text" },
  { key: "NAMA_SALES", header: "Nama Sales", group: "Identitas & ERP", type: "text", coreField: "ASSIGNED_STAFF" },
  { key: "CUSTOMER_CARE", header: "Customer Care", group: "Identitas & ERP", type: "text" },
  { key: "BULAN", header: "Bulan", group: "Identitas & ERP", type: "text" },
  { key: "TAHUN", header: "Tahun", group: "Identitas & ERP", type: "text" },
  { key: "NO_FB", header: "No FB", group: "Identitas & ERP", type: "text" },
  { key: "BRAND_RAW", header: "Brand", group: "Identitas & ERP", type: "text" },
  { key: "KODE", header: "Kode", group: "Identitas & ERP", type: "text" },
  { key: "CEKLIS_ERP", header: "Ceklis ERP", group: "Identitas & ERP", type: "checkbox" },
  { key: "CEKLIS_LOYALTY", header: "Ceklis Loyalty", group: "Identitas & ERP", type: "checkbox" },
  { key: "PERUSAHAAN", header: "PERUSAHAAN", group: "Identitas & ERP", type: "text", coreField: "COMPANY_NAME" },
  { key: "EXTERNAL_CUSTOMER_ID", header: "CUSTOMER ID", group: "Identitas & ERP", type: "text" },
  { key: "FB_ERP", header: "FB ERP", group: "Identitas & ERP", type: "text" },
  { key: "CID_ERP", header: "CID ERP", group: "Identitas & ERP", type: "text" },
  { key: "SID_ERP", header: "SID ERP", group: "Identitas & ERP", type: "text" },
  { key: "SITE_ID", header: "SITE ID", group: "Identitas & ERP", type: "text" },
  { key: "SITE_ID_LAMA", header: "Site ID Lama", group: "Identitas & ERP", type: "text" },
  { key: "SEGMEN", header: "Segmen", group: "Identitas & ERP", type: "text", coreField: "CUSTOMER_CATEGORY" },
  { key: "SEGMEN_TES", header: "Segmen Tes", group: "Identitas & ERP", type: "text" },
  { key: "CABANG", header: "Cabang", group: "Identitas & ERP", type: "text", coreField: "CITY" },
  { key: "GRADE", header: "Grade", group: "Identitas & ERP", type: "text" },

  { key: "LAYANAN", header: "Layanan", occurrence: 1, group: "Layanan & Teknis", type: "text", coreField: "SERVICE_TYPE" },
  { key: "BANDWIDTH", header: "Bandwidth", group: "Layanan & Teknis", type: "text" },
  { key: "PENYESUAIAN_JARINGAN_BILLING", header: "Penyesuaian Jaringan & Billing", group: "Layanan & Teknis", type: "text" },
  { key: "SITE", header: "Site", group: "Layanan & Teknis", type: "text" },
  { key: "LAYANAN_SITE", header: "Layanan", label: "Layanan (Site)", occurrence: 2, group: "Layanan & Teknis", type: "text" },
  { key: "NAMA_BY_TEKNIS", header: "Nama by Teknis", group: "Layanan & Teknis", type: "text" },
  { key: "SITE_BY_OLT", header: "Site by OLT", group: "Layanan & Teknis", type: "text" },
  { key: "SN_ONU", header: "SN ONU", group: "Layanan & Teknis", type: "text" },
  { key: "LAYANAN_BY_TEKNIS", header: "Layanan by Teknis", group: "Layanan & Teknis", type: "text" },
  { key: "IP_ADDRESS", header: "IP Address", group: "Layanan & Teknis", type: "text" },
  { key: "IP_ADDRESS_TAMBAHAN", header: "IP Address Tambahan", group: "Layanan & Teknis", type: "text" },
  { key: "LOCALLOOP", header: "Localloop", group: "Layanan & Teknis", type: "checkbox" },
  { key: "CO_LOCATION", header: "Co Location", group: "Layanan & Teknis", type: "checkbox" },
  { key: "COMPLIMENT", header: "compliment", group: "Layanan & Teknis", type: "checkbox" },
  { key: "PUBLIC_AREA", header: "Public area", group: "Layanan & Teknis", type: "checkbox" },
  { key: "DETAIL_PERANGKAT", header: "Detail Perangkat", group: "Layanan & Teknis", type: "textarea" },

  { key: "TANGGAL_INPUT", header: "Tanggal Input", group: "Tanggal & Status", type: "date" },
  { key: "TANGGAL_MASUK", header: "Tanggal Masuk", group: "Tanggal & Status", type: "date" },
  { key: "TANGGAL_KELUAR", header: "Tanggal Keluar", group: "Tanggal & Status", type: "date" },
  { key: "TANGGAL_SEKARANG", header: "Tanggal sekarang", group: "Tanggal & Status", type: "date" },
  { key: "JATUH_TEMPO", header: "Jatuh Tempo", group: "Tanggal & Status", type: "date" },
  { key: "STATUS_BERLANGGANAN", header: "Status Berlangganan", group: "Tanggal & Status", type: "text" },
  { key: "TANGGAL_BERHENTI_BERLANGGANAN", header: "Tanggal Berhenti Berlangganan", group: "Tanggal & Status", type: "date" },
  { key: "BA_DISMANTLE", header: "BA Dismantle", group: "Tanggal & Status", type: "text" },
  { key: "ALASAN_BERHENTI_BERLANGGANAN", header: "Alasan Berhenti Berlangganan", group: "Tanggal & Status", type: "textarea" },

  { key: "HARGA_SEBELUM_PPN", header: "Harga sebelum PPN", group: "Billing & Kontrak", type: "currency" },
  { key: "PAJAK", header: "Pajak", group: "Billing & Kontrak", type: "currency" },
  { key: "HARGA_SETELAH_PPN", header: "Harga Setelah PPN", group: "Billing & Kontrak", type: "currency" },
  { key: "BIAYA_REGISTRASI", header: "Biaya Registrasi", group: "Billing & Kontrak", type: "currency" },
  { key: "KONTRAK", header: "Kontrak", group: "Billing & Kontrak", type: "text" },
  { key: "TAHUN_KONTRAK", header: "Tahun Kontrak", group: "Billing & Kontrak", type: "text" },
  { key: "STATUS_KONTRAK", header: "status kontrak", group: "Billing & Kontrak", type: "text" },

  { key: "NAMA_PIC", header: "Nama PIC", group: "PIC & Kontak", type: "text", coreField: "CONTACT_PERSON" },
  { key: "EMAIL_PELANGGAN", header: "E-Mail Pelanggan", group: "PIC & Kontak", type: "email", coreField: "EMAIL" },
  { key: "JABATAN", header: "Jabatan", group: "PIC & Kontak", type: "text" },
  { key: "NO_HP", header: "No HP", occurrence: 1, group: "PIC & Kontak", type: "text", coreField: "PHONE" },
  { key: "NO_TELEPON", header: "No Telepon", group: "PIC & Kontak", type: "text", coreField: "ALTERNATIVE_PHONE" },
  { key: "PIC_KEUANGAN", header: "PIC Keuangan", group: "PIC & Kontak", type: "text" },
  { key: "NO_HP_PIC_KEUANGAN", header: "No Hp PIC Keuangan", group: "PIC & Kontak", type: "text" },
  { key: "EMAIL_PIC_KEUANGAN", header: "Email PIC Keuangan", group: "PIC & Kontak", type: "email" },
  { key: "PIC_TEKNIS", header: "PIC Teknis", group: "PIC & Kontak", type: "text" },
  { key: "NO_HP_PIC_TEKNIS", header: "No HP PIC Teknis", group: "PIC & Kontak", type: "text" },
  { key: "EMAIL_PIC_TEKNIS", header: "email PIC Teknis", group: "PIC & Kontak", type: "email" },
  { key: "NO_KTP_PELANGGAN", header: "NO KTP Pelanggan", group: "PIC & Kontak", type: "text" },
  { key: "NPWP_PELANGGAN", header: "NPWP Pelanggan", group: "PIC & Kontak", type: "text" },
  { key: "ALAMAT_INVOICE", header: "Alamat Invoice", group: "PIC & Kontak", type: "textarea" },
  { key: "ALAMAT_PEMASANGAN", header: "Alamat Pemasangan", group: "PIC & Kontak", type: "textarea", coreField: "ADDRESS" },

  { key: "BAA", header: "BAA", group: "Dokumen & BA", type: "text" },
  { key: "LINK", header: "Link", group: "Dokumen & BA", type: "text" },
  { key: "BAI", header: "BAI", group: "Dokumen & BA", type: "text" },
  { key: "BA_UPGRADE_DOWNGRADE", header: "BA UPGRADE / DOWNGRADE", group: "Dokumen & BA", type: "text" },
  { key: "PKS", header: "PKS", group: "Dokumen & BA", type: "text" },
  { key: "KBI", header: "KBI", group: "Dokumen & BA", type: "text" },
  { key: "FB_KONTRAK", header: "FB KONTRAK", group: "Dokumen & BA", type: "text" },
  { key: "OTA", header: "OTA", group: "Dokumen & BA", type: "text" },
  { key: "DOKUMEN", header: "Dokumen", group: "Dokumen & BA", type: "text" },
  { key: "STATUS_PENARIKAN", header: "Status Penarikan", group: "Dokumen & BA", type: "text" },
  { key: "KETERANGAN_KONTRAK", header: "Keterangan Kontrak", group: "Dokumen & BA", type: "textarea" },
  { key: "KETERANGAN", header: "Keterangan", group: "Dokumen & BA", type: "textarea", coreField: "NOTES" }
];
