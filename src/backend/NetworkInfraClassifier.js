/******************************************************
 * NETWORKINFRACLASSIFIER.JS
 * Klasifikasi menyeluruh peran port switch & pemisahan
 * entitas infrastruktur non-pelanggan (IXP / Peering,
 * Upstream / IP Transit, Content / CDN, Uplink / Downlink /
 * Backbone, Management / OOB, Artefak CLI) vs Port Pelanggan
 * / Local Loop nyata.
 ******************************************************/

var INFRA_PORT_CATEGORIES = {
  IXP_PEERING: {
    code: "IXP_PEERING",
    label: "IXP / Peering",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-purple"
  },
  UPSTREAM_TRANSIT: {
    code: "UPSTREAM_TRANSIT",
    label: "Upstream / IP Transit",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-blue"
  },
  CONTENT_CDN: {
    code: "CONTENT_CDN",
    label: "Content / CDN",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-blue"
  },
  UPLINK_DOWNLINK_BACKBONE: {
    code: "UPLINK_DOWNLINK_BACKBONE",
    label: "Uplink / Downlink / Backbone",
    portRole: "Uplink",
    ipamRole: "PTP Link",
    badgeClass: "badge-yellow"
  },
  MANAGEMENT_OOB: {
    code: "MANAGEMENT_OOB",
    label: "Management / OOB",
    portRole: "Uplink",
    ipamRole: "Management",
    badgeClass: "badge-cyan"
  },
  SERVER_FARM: {
    code: "SERVER_FARM",
    label: "Server Farm / Internal",
    portRole: "Uplink",
    ipamRole: "Infrastructure",
    badgeClass: "badge-indigo"
  },
  CLI_ARTIFACT: {
    code: "CLI_ARTIFACT",
    label: "Artefak CLI / Non-Pelanggan",
    portRole: "Client",
    ipamRole: "Reserved",
    badgeClass: "badge-red"
  }
};

// Frasa bisnis/korporasi yang tidak boleh salah diklasifikasikan sebagai port Management/Content/Core
var BUSINESS_NAME_FALSE_POSITIVE_RE = /\b(?:HOSPITALITY|HOTEL|RESORT|PROPERTY|BUILDING|ESTATE|ASSET|EVENT|PROJECT|FACILITY|WEALTH|FUND|CAPITAL|MALL|OFFICE|RISK|APARTMENT|TOWER|PARKING|SCHOOL|EDUCATION|CLINIC|HOSPITAL|PHARMA|RETAIL|FOOD|BEVERAGE|TOUR|TRAVEL|LOGISTIC|TRADING|CONSTRUCTION|CONSULTING|CREATIVE|AGENCY|STUDIO|PRODUCTION|ENTERTAINMENT)\s+(?:MANAGEMENT|CONTENT|CORE|GROUP|SOLUTIONS?)\b/i;

function getInternalEntityTokens_() {
  var sheets = (typeof CONFIG !== "undefined" && CONFIG && Array.isArray(CONFIG.SOURCE_SHEETS))
    ? CONFIG.SOURCE_SHEETS
    : ["CIFO", "SIMAYA", "FORTIVA"];
  return sheets.map(function(s) { return clean_(s).toUpperCase(); }).filter(Boolean);
}

function parseExplicitInfraTag_(text) {
  var s = clean_(text);
  if (!s) return null;
  var mTag = s.match(/\[INFRA:\s*(IXP_PEERING|UPSTREAM_TRANSIT|CONTENT_CDN|UPLINK_DOWNLINK_BACKBONE|MANAGEMENT_OOB|SERVER_FARM|CLI_ARTIFACT|CLIENT_SERVICE)\]/i);
  if (mTag) {
    var code = mTag[1].toUpperCase();
    if (code === "CLIENT_SERVICE") return { isInfra: false, explicitClient: true, category: "CLIENT_SERVICE", label: "Port Arah Client" };
    if (INFRA_PORT_CATEGORIES[code]) {
      var meta = INFRA_PORT_CATEGORIES[code];
      return {
        isInfra: true,
        category: meta.code,
        label: meta.label,
        portRole: meta.portRole,
        ipamRole: meta.ipamRole,
        badgeClass: meta.badgeClass,
        reason: "Ditandai eksplisit sebagai " + meta.label + ".",
        confidence: "HIGH"
      };
    }
  }
  var mLbl = s.match(/^\[(IXP\s*\/\s*Peering|Upstream\s*\/\s*IP\s*Transit|Content\s*\/\s*CDN|Uplink\s*\/\s*Downlink\s*\/\s*Backbone|Management\s*\/\s*OOB|Server\s*Farm(?:\s*\/\s*Internal)?)\]/i);
  if (mLbl) {
    var low = mLbl[1].toLowerCase().replace(/\s+/g, "");
    var mapCode = low.indexOf("ixp") !== -1 ? "IXP_PEERING"
      : low.indexOf("upstream") !== -1 ? "UPSTREAM_TRANSIT"
      : low.indexOf("content") !== -1 ? "CONTENT_CDN"
      : low.indexOf("management") !== -1 ? "MANAGEMENT_OOB"
      : low.indexOf("serverfarm") !== -1 ? "SERVER_FARM"
      : "UPLINK_DOWNLINK_BACKBONE";
    var mMeta = INFRA_PORT_CATEGORIES[mapCode];
    return {
      isInfra: true,
      category: mMeta.code,
      label: mMeta.label,
      portRole: mMeta.portRole,
      ipamRole: mMeta.ipamRole,
      badgeClass: mMeta.badgeClass,
      reason: "Label port terklasifikasi sebagai " + mMeta.label + ".",
      confidence: "HIGH"
    };
  }
  return null;
}

/**
 * Klasifikasikan deskripsi port / nama entitas menjadi kategori infrastruktur
 * non-pelanggan, atau null jika merupakan kandidat pelanggan/klien normal.
 *
 * @param {string} rawNameOrDesc Nama/deskripsi port atau nama entitas
 * @param {object} [opts] { vlanName, isFromSwitch, hasCommercialErpIdentity }
 * @returns {object|null} { isInfra: true, category, label, portRole, ipamRole, reason, confidence, strongInfraSignal } | null
 */
function classifyNetworkPortDescription_(rawNameOrDesc, opts) {
  opts = opts || {};
  var text = clean_(rawNameOrDesc);
  var vlanName = clean_(opts.vlanName);
  var combined = [text, vlanName].filter(Boolean).join(" ").trim();
  if (!text) return null;

  // Cek tag manual/eksplisit [INFRA: ...] atau [IXP / Peering] terlebih dahulu
  var explicit = parseExplicitInfraTag_(text);
  if (explicit) {
    return explicit.explicitClient ? null : explicit;
  }

  var upper = text.toUpperCase();
  var combinedUpper = combined.toUpperCase();
  var isBusinessFalsePositive = BUSINESS_NAME_FALSE_POSITIVE_RE.test(text);

  function makeResult(catKey, reason, confidence, strongSignal) {
    var meta = INFRA_PORT_CATEGORIES[catKey];
    return {
      isInfra: true,
      category: meta.code,
      label: meta.label,
      portRole: meta.portRole,
      ipamRole: meta.ipamRole,
      badgeClass: meta.badgeClass,
      reason: reason,
      confidence: confidence || "HIGH",
      strongInfraSignal: strongSignal !== false
    };
  }

  // 1. CLI_ARTIFACT — kata kunci perintah CLI / placeholder port kosong yang tidak boleh jadi pelanggan
  var cliExactRe = /^(?:EXIT|END|QUIT|RETURN|SHUTDOWN|NO[\s_-]+SHUTDOWN|NO[\s_-]+ROUTER|NO[\s_-]+CUST|DISABLE|ENABLE|DESCRIPTION|INTERFACE|SWITCHPORT|VLAN|LACP|CHANNEL[\s_-]+GROUP|MTU|SPEED|DUPLEX|UNKNOWN|UNUSED|UNCONFIGURED|FREE|SPARE|RESERVED|IDLE|EMPTY|NONE|NULL|N\/A|NA|LOOPBACK|LO\d*|DUMMY|TEST|TESTING|TEMP|TEMPORARY|-+|_+|\.+)$/i;
  if (cliExactRe.test(text) || /^CLIENT\s+SW[-_\s]/i.test(text)) {
    return makeResult("CLI_ARTIFACT", "Token perintah CLI / placeholder port kosong ('" + text + "'), bukan pelanggan.", "HIGH", true);
  }

  // 2. MANAGEMENT_OOB — port manajemen jaringan, OOB, NMS, monitoring, console
  // Catatan: kata "MANAGEMENT" utuh BUKAN OOB jika merupakan nama bisnis (Hospitality/Hotel/Property/Asset Management, dll.)
  var hasStrongMgmtToken = /(?:^|[\s_\-\/])(?:MGMT|MGT|OOB|OUT[\s_-]?OF[\s_-]?BAND|IN[\s_-]?BAND|IPMI|IDRAC|ILO|BMC|CONSOLE|NMS|ZABBIX|LIBRENMS|GRAFANA|CACTI|PRTG|SYSLOG|SNMP|TACACS|RADIUS|BASTION|JUMPBOX|NETFLOW|SFLOW|PORT[\s_-]?MIRROR|V[\s_-]?MGMT|VLAN[\s_-]?MGMT|MGMT[\s_-]?VLAN)(?:$|[\s_\-\/\d])/i.test(text) ||
    (opts.isFromSwitch && /(?:^|[\s_\-\/])(?:MONITORING|MIRROR|SPAN|KVM)(?:$|[\s_\-\/\d])/i.test(text));
  var hasNetMgmtPhrase = !isBusinessFalsePositive && (
    /^(?:MANAGEMENT|MANAJEMEN)$/i.test(text) ||
    /(?:NETWORK|NET|SWITCH|SW|ROUTER|RTR|PORT|VLAN|IP|LINK|SERVER|INFRA|CORE|DIST|OLT|DC|POP|AP|MIKROTIK|MKT)[\s_-]+(?:MANAGEMENT|MANAJEMEN)\b/i.test(text) ||
    /\b(?:MANAGEMENT|MANAJEMEN)[\s_-]+(?:PORT|VLAN|IP|LINK|SWITCH|SW|ROUTER|RTR|NETWORK|NET|OOB|ACCESS|TRAFFIC|TO|OLT|AP|MIKROTIK|MKT)\b/i.test(text)
  );
  if (hasStrongMgmtToken || hasNetMgmtPhrase) {
    return makeResult("MANAGEMENT_OOB", "Teridentifikasi sebagai jalur Management / Out-of-Band / Monitoring jaringan.", "HIGH", true);
  }

  // 2b. SERVER_FARM — server farm internal, virtualisasi, storage, cluster, layanan infra DC
  // Dijaga agar nama perusahaan komersial (mis. "PT Cloud Media", "Hotel Serverindo") tidak salah terklasifikasi.
  var hasStrongServerFarmToken = /(?:^|[\s_\-\/])(?:SERVER[\s_-]?FARM|SRV[\s_-]?FARM|PROXMOX|PVE|VMWARE|ESXI|VCENTER|HYPER[\s_-]?V|XCP[\s_-]?NG|HYPERVISOR|OPENSTACK|CEPH|ISCSI|NFS|NAS|SAN|VEEAM|PBS|MINIO|KUBERNETES|K8S|DOCKER|GITLAB|JENKINS|PROMETHEUS|ELASTIC|WEB[\s_-]?SRV|APP[\s_-]?SRV|DB[\s_-]?SRV|MAIL[\s_-]?SRV|ZIMBRA|INTERNAL[\s_-]?(?:SERVER|SRV|LAN|APP|DB|NET|VLAN|INFRA)|NODE[\s_-]?\d{1,3}|VM[\s_-]?\d{1,4})(?:$|[\s_\-\/\d])/i.test(text);
  var hasSwitchServerFarmToken = (opts.isFromSwitch || !opts.hasCommercialErpIdentity) && !isBusinessFalsePositive &&
    /(?:^|[\s_\-\/])(?:SERVER|SRV|FARM|HOSTING|VPS|STORAGE|BACKUP|CLUSTER|COMPUTE|DATABASE|COLO|COLOCATION|DMZ|VOIP|PBX|CCTV|NVR|DNS|DHCP|NTP|LDAP|OFFICE[\s_-]?LAN|INTERNAL)(?:$|[\s_\-\/\d])/i.test(text);
  if (!opts.hasCommercialErpIdentity && (hasStrongServerFarmToken || hasSwitchServerFarmToken)) {
    return makeResult("SERVER_FARM", "Teridentifikasi sebagai VLAN / port Server Farm, Virtualisasi, Storage, atau Layanan Internal DC.", "HIGH", hasStrongServerFarmToken || !!opts.isFromSwitch);
  }

  // 3. CONTENT_CDN — peering konten, CDN, local cache
  var hasStrongCdnToken = /(?:^|[\s_\-\/])(?:CDN|GGC|GOOGLE[\s_-]+(?:GLOBAL[\s_-]+)?CACHE|FNA|META[\s_-]+CACHE|FACEBOOK[\s_-]+CACHE|AKAMAI|CLOUDFLARE|NETFLIX|OCA|FASTLY|CLOUDFRONT|TIKTOK[\s_-]+CACHE|BYTEDANCE[\s_-]+CACHE|ALIBABA[\s_-]+CDN|TENCENT[\s_-]+CDN|VALVE|STEAM[\s_-]+CACHE|GARENA|LOCAL[\s_-]+CACHE|OTT[\s_-]+CACHE)(?:$|[\s_\-\/])/i.test(text);
  var hasContentWithNetCtx = !isBusinessFalsePositive &&
    /(?:^|[\s_\-\/])CONTENT(?:$|[\s_\-\/])/i.test(text) &&
    (opts.isFromSwitch || /(?:IIX|APJII|IXP|IX|PEERING|PEER|CACHE|CDN|10G|40G|100G|PORT|VLAN|LINK|TO[\s_-])/i.test(text) || !opts.hasCommercialErpIdentity);
  if (hasStrongCdnToken || hasContentWithNetCtx) {
    return makeResult("CONTENT_CDN", "Teridentifikasi sebagai interkoneksi Content / CDN / Cache.", "HIGH", hasStrongCdnToken || !!opts.isFromSwitch);
  }

  // 4. IXP_PEERING — Internet Exchange publik (APJII, IIX, OpenIXP, NCIX, EPIX, SGIX, DE-CIX, pola *IX / IX-*, Peering, PNI)
  if (/(?:^|[\s_\-\/#])(?:APJII|IIX|OPEN[\s_-]?IXP|OIXP|IXP|PEERING|PEER|BGP[\s_-]+PEER|PRIVATE[\s_-]+PEERING|LOCAL[\s_-]+PEERING|NCIX|EPIX|SGIX|DE[\s_-]?CIX|AMS[\s_-]?IX|NL[\s_-]?IX|EQUINIX[\s_-]?IX|AIX[\s_-]?EXCHANGE|RO[\s_-]+I?IX[\s_-]+(?:IN|OUT)|[A-Z]{1,5}[-_\s]?IX(?![A-Z])|IX[-_\s][A-Z0-9]{2,}|IX)(?:$|[\s_\-\/\d#])/i.test(text) ||
      (opts.isFromSwitch && /(?:^|[\s_\-\/])PNI(?:$|[\s_\-\/\d])/i.test(text))) {
    // Hindari kata bahasa Inggris/perusahaan berakhiran IX biasa (mis. MATRIX, PHOENIX, HELIX, PREFIX, MIX, SIX, FIX)
    if (!/\b(?:MATRIX|PHOENIX|HELIX|PREFIX|SUFFIX|APPENDIX|CERAMIX|GENETIX|OPTIX|KINETIX|DYNAMIX|GRAPHIX|MEDIX|RADIX|REMIX|SIX|FIX|MIX|PIX|NIXON|UNIX|LINUX|POSIX)\b/i.test(text) ||
        /\b(?:APJII|IIX|OPEN[\s_-]?IXP|OIXP|IXP|PEERING|NCIX|JKT[\s_-]?IX|BDG[\s_-]?IX|SBY[\s_-]?IX|EPIX|SGIX|DE[\s_-]?CIX)\b/i.test(text)) {
      return makeResult("IXP_PEERING", "Teridentifikasi sebagai interkoneksi IXP / Peering Exchange.", "HIGH", true);
    }
  }

  // 5. UPSTREAM_TRANSIT — IP Transit, Upstream, Tier-1 global carriers, sesi BGP inter-AS
  if (/(?:^|[\s_\-\/])(?:IP[\s_-]+TRANSIT|IPT|TRANSIT|UPSTREAM|TIER[\s_-]?1|BGP[\s_-]+TRANSIT|GLOBAL[\s_-]+TRANSIT|INTL[\s_-]+TRANSIT|NTT|TELIA|ARELION|COGENT|HURRICANE|HE\.NET|PCCW|LUMEN|LEVEL3|GTT|TELIN|SINGTEL|TATA[\s_-]+COMM|ZAYO)(?:$|[\s_\-\/])/i.test(text) ||
      ((opts.isFromSwitch || !opts.hasCommercialErpIdentity) && /^BGP[-_\s]+[A-Z0-9]{2,}/i.test(text))) {
    return makeResult("UPSTREAM_TRANSIT", "Teridentifikasi sebagai jalur Upstream / IP Transit / BGP Peering.", "HIGH", true);
  }

  // 6. UPLINK_DOWNLINK_BACKBONE — Uplink, Downlink, Backbone, Core, Dist, Interlink, Transport Metro/Telkom/Cyber/IDC
  var hasStrongBackboneToken = /(?:^|[\s_\-\/])(?:UPLINK|DOWNLINK|BACKBONE|SWCORE|DISTRIBUTION|RO[\s_-]+DIST|INTERLINK|INTER[\s_-]?(?:SWITCH|DC|POP)|POP[\s_-]?TO[\s_-]?POP|DC[\s_-]?TO[\s_-]?DC|TRUNK[\s_-]+TO|LINK[\s_-]+TO|BONDING|PORT[\s_-]?CHANNEL|ETH[\s_-]?TRUNK|BAGG|LAG[\s_-]*\d+|P2P[\s_-]+BACKBONE|METRO[\s_-]+BACKBONE|METRO[-_\s]*E|DARK[-_\s]*FIBER)(?:$|[\s_\-\/\d])/i.test(text) ||
    ((opts.isFromSwitch || !opts.hasCommercialErpIdentity) && /(?:TELKOM[-_\s]+(?:CNDC|METRO)|CYBER[-_\s]+TO[\s_-]|TO[-_\s]+(?:CYBER|METRO|CNDC)|IDC\s*<>)/i.test(text));
  var hasCoreNetCtx = !isBusinessFalsePositive &&
    /(?:^|[\s_\-\/])CORE(?:$|[\s_\-\/\d])/i.test(text) &&
    (opts.isFromSwitch || /(?:SW|RTR|ROUTER|SWITCH|UPLINK|DOWNLINK|10G|40G|100G|TO[\s_-]|BB[\s_-]|DC|POP|\d{2})/i.test(text) || !opts.hasCommercialErpIdentity);
  if (hasStrongBackboneToken || hasCoreNetCtx) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Teridentifikasi sebagai jalur Uplink / Downlink / Backbone antar perangkat.", "HIGH", hasStrongBackboneToken || !!opts.isFromSwitch);
  }

  // Prefix infrastruktur standar dari deskripsi switch (TO-CORE, TO-SW, TO-RTR, TO-MX, TO-OLT, SW-, RO-, BB-, UP-, PO1, AG1, IDC-)
  if (/^(?:ARISTA|BB[-_\s]|SW[-_\s]|HUAWEI[-_\s]|RUIJIE[-_\s]|JUNIPER[-_\s]|CISCO[-_\s]|MIKROTIK[-_\s]|ARUBA[-_\s]|RO[-_\s]|UP[-_\s]|PE[-_\s]|RR[-_\s]|BRAS[-_\s]|BNG[-_\s]|OLT[-_\s]|IDC[-_\s]|PO\d+|AG\d+|AE\d+|TO[\s_-]+(?:CORE|DIST|SW|SWITCH|RTR|ROUTER|MX\d*|QFX\d*|EX\d*|NE\d*|CCR\d*|CRS\d*|ARISTA|RUIJIE|HUAWEI|CISCO|JUNIPER|MIKROTIK|MKT|ARUBA|OLT|PE|BRAS|BNG|POP|DC|IDC|GW|GATEWAY|FW|FIREWALL|RACK))/i.test(text)) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Deskripsi port menunjuk ke perangkat router/switch/DC/backbone jaringan.", "HIGH", true);
  }

  // Nama model router/switch atau nama port interface eksplisit (mis. "MX204 Et0/0/0", "MX80-xe0", "To QFX5200", "et-0/0/1")
  if (/(?:^|[\s_\-\/])(?:MX\d{2,4}|QFX\d{3,4}|EX\d{3,4}|PTX\d{3,4}|ASR\d+[A-Z0-9]*|NCS\d+|CRS\d{3,4}|CCR\d{3,4}|RB\d{3,4}|NE\d{2,4}[A-Z]?|CE\d{4}|S\d{4}[A-Z]?|DCS-\d+|N9K|N3K|C9\d{3}|BRAS|BNG)(?:$|[\s_\-\/])/i.test(text) ||
      /(?:^|[\s_\-])(?:et|xe|ge|te|gi|fa|fo|hu|eth|ethernet|10ge|25ge|40ge|100ge)-?\d+\/\d+(?:\/\d+)?(?:$|[\s_\-])/i.test(text) ||
      /(?:^|[\s_\-])(?:ARISTA|RUIJIE|HUAWEI|JUNIPER|ARUBA|MIKROTIK)[\s_-]?(?:10G|40G|100G|SW|RTR|\d)/i.test(text)) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Memuat model perangkat router/switch atau nama interface port jaringan.", "HIGH", true);
  }

  // Override custom dari LOCAL_INFRA_OVERRIDES jika ada
  var infraOv = (typeof LOCAL_INFRA_OVERRIDES !== "undefined" && LOCAL_INFRA_OVERRIDES) ? LOCAL_INFRA_OVERRIDES : {};
  if (infraOv.UPLINK_DESC_REGEX) {
    try {
      if (new RegExp(infraOv.UPLINK_DESC_REGEX, "i").test(text)) {
        return makeResult("UPLINK_DOWNLINK_BACKBONE", "Cocok dengan aturan deskripsi uplink/infrastruktur lokal.", "HIGH", true);
      }
    } catch (e) {}
  }

  // 7. Entitas internal sendiri (CIFO / SIMAYA / FORTIVA) pada port switch / non-ERP -> Inter-DC / Internal Backbone
  var internalTokens = getInternalEntityTokens_();
  var mentionsOwnEntity = internalTokens.some(function(ent) {
    var reEnt = new RegExp("(?:^|[\\s_\\-\\/])" + ent + "(?:$|[\\s_\\-\\/])", "i");
    return reEnt.test(upper);
  });
  if (mentionsOwnEntity && !opts.hasCommercialErpIdentity) {
    return makeResult("UPLINK_DOWNLINK_BACKBONE", "Memuat nama entitas internal sendiri (" + internalTokens.join("/") + ") tanpa identitas pelanggan ERP — terindikasi link Inter-DC / Internal Backbone.", "HIGH", true);
  }

  // Cek juga nama VLAN jika mengindikasikan IXP/Transit/Mgmt/Server Farm/Backbone (hanya bila opts.isFromSwitch)
  if (opts.isFromSwitch && vlanName && combinedUpper !== upper) {
    if (/(?:^|[\s_\-])(?:MGMT|MGT|OOB|SERVER|SRV|FARM|SERVERFARM|HOSTING|PROXMOX|VMWARE|ESXI|STORAGE|BACKUP|INTERNAL|DMZ|VOIP|CCTV|COLO|APJII|IIX|OPENIXP|IP[\s_-]?TRANSIT|UPSTREAM|BACKBONE|CORE)(?:$|[\s_\-\d])/i.test(vlanName)) {
      var subRes = classifyNetworkPortDescription_(vlanName, { isFromSwitch: true });
      if (subRes) {
        subRes.reason = "Nama VLAN port (" + vlanName + ") mengindikasikan " + subRes.label + ".";
        return subRes;
      }
    }
  }

  return null;
}

function buildInfraUplinkLabel_(classification, rawDesc) {
  if (!classification) return clean_(rawDesc);
  if (classification.category === "CLI_ARTIFACT") return "";
  var desc = clean_(rawDesc);
  // Bersihkan tag kategori lama jika ada agar tidak ganda
  desc = desc.replace(/^\[(?:IXP\s*\/\s*Peering|Upstream\s*\/\s*IP\s*Transit|Content\s*\/\s*CDN|Uplink\s*\/\s*Downlink\s*\/\s*Backbone|Management\s*\/\s*OOB|Server\s*Farm(?:\s*\/\s*Internal)?)\]\s*/i, "").trim();
  var tag = "[" + classification.label + "]";
  if (!desc) return tag;
  return tag + " " + desc;
}

/**
 * Deteksi apakah sebuah record di MASTER_PELANGGAN sebenarnya adalah port infrastruktur
 * / non-pelanggan (dengan anti-false-positive ketat untuk pelanggan bisnis ERP).
 */
function evaluateCustomerAsNonCustomerInfra_(cust, custConns, portsById, switchesById) {
  if (!cust || isTrue_(cust.IS_DELETED)) return null;
  var cid = clean_(cust.CUSTOMER_ID);
  var name = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);
  var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});

  // Jika operator sudah eksplisit menandai sebagai Pelanggan Valid (Whitelist), lewati!
  if (isTrue_(ext.VERIFIED_VALID_CUSTOMER) || clean_(cust.NOTES).indexOf("[VERIFIED_CUSTOMER]") !== -1) {
    return null;
  }

  var hasExtId = clean_(cust.ID_PELANGGAN || ext.ID_PELANGGAN || ext.CID_ERP || ext.SID_ERP) !== "";
  var hasFb = clean_(ext.NO_FB || ext.FB_ERP) !== "";
  var mrrNum = parseCurrencyNumber_(cust.MRR_AFTER_TAX || ext.HARGA_SETELAH_PPN || ext.HARGA_SEBELUM_PPN);
  var hasBilling = mrrNum !== null && mrrNum > 0;
  var hasContact = clean_(cust.PHONE) !== "" || clean_(cust.EMAIL) !== "";
  var srcLower = clean_(cust.CUSTOMER_SOURCE).toLowerCase();
  var isFromSwitch = srcLower.indexOf("switch") !== -1 || srcLower.indexOf("cli") !== -1 || srcLower.indexOf("snmp") !== -1 ||
    clean_(cust.NOTES).indexOf("Terdeteksi otomatis dari konfigurasi aktif") !== -1;
  var isCommercialErp = (clean_(cust.SOURCE_SHEET) !== "" && (hasExtId || hasBilling || hasFb || hasContact)) ||
    (hasExtId && hasBilling);

  var cls = classifyNetworkPortDescription_(name, {
    isFromSwitch: isFromSwitch,
    hasCommercialErpIdentity: isCommercialErp
  });

  if (!cls && isFromSwitch) {
    cls = classifyNetworkPortDescription_(clean_(cust.SITE_NAME) || clean_(cust.SERVICE_TYPE), {
      isFromSwitch: true,
      hasCommercialErpIdentity: isCommercialErp
    });
  }

  if (!cls) return null;

  // Anti-False-Positive ketat: pelanggan komersial ERP yang tidak berasal dari switch dan tidak punya sinyal infrastruktur keras
  // (mis. hanya kebetulan kata "Content" / "Core" / "Management" pada nama PT) TIDAK boleh muncul sebagai false positive!
  if (isCommercialErp && !isFromSwitch && !cls.strongInfraSignal) {
    return null;
  }
  if (isCommercialErp && !isFromSwitch && BUSINESS_NAME_FALSE_POSITIVE_RE.test(name)) {
    return null;
  }

  var confidence = "HIGH";
  var recommendedAction = "RECLASSIFY_TO_INFRA";
  if (isCommercialErp || (hasBilling && hasContact)) {
    confidence = "MEDIUM";
    recommendedAction = "MANUAL_REVIEW";
  } else if (!isFromSwitch && hasContact && cls.category !== "CLI_ARTIFACT") {
    confidence = "MEDIUM";
    recommendedAction = "MANUAL_REVIEW";
  }

  var linkedPorts = (custConns || []).map(function(cn) {
    var p = portsById[clean_(cn.PORT_ID)];
    var sw = switchesById[clean_(cn.SWITCH_ID)];
    return {
      interconnectionId: clean_(cn.INTERCONNECTION_ID),
      switchId: clean_(cn.SWITCH_ID),
      switchHostname: sw ? clean_(sw.HOSTNAME) : clean_(cn.SWITCH_ID),
      portId: clean_(cn.PORT_ID),
      portName: p ? clean_(p.PORT_NAME) : "",
      vlanDisplay: clean_(cn.VLAN_ID || cn.ALLOWED_VLANS)
    };
  });

  return {
    customerId: cid,
    customerName: name,
    customerType: clean_(cust.CUSTOMER_TYPE),
    customerSource: clean_(cust.CUSTOMER_SOURCE || cust.SOURCE_SHEET || "Manual"),
    category: cls.category,
    categoryLabel: cls.label,
    badgeClass: cls.badgeClass,
    targetPortRole: cls.portRole,
    targetUplinkLabel: buildInfraUplinkLabel_(cls, name),
    reason: cls.reason,
    confidence: confidence,
    recommendedAction: recommendedAction,
    isFromSwitch: isFromSwitch,
    hasCommercialErp: isCommercialErp,
    linkedPortCount: linkedPorts.length,
    linkedPorts: linkedPorts
  };
}

/**
 * Audit & klasifikasikan SELURUH port fisik/LAG di MASTER_PORT lintas semua Switch & DC
 * agar operator dapat melihat & membedakan seluruh port IXP/Peering, Upstream/Transit,
 * Content/CDN, Uplink/Downlink/Backbone, Management/OOB, Port Pelanggan, dan Artefak/Kosong.
 */
function auditAllSwitchPortClassificationsInternal_(options) {
  options = options || {};
  var maps = buildMasterMaps_();
  var allPorts = readObjects_(DB.PORT) || [];
  var allConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(cn) {
    return !isTrue_(cn.IS_DELETED) && clean_(cn.CONNECTION_STATUS).toLowerCase() !== "inactive";
  });
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var custById = {};
  activeCustomers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var connsByPort = {};
  allConns.forEach(function(cn) {
    var pid = clean_(cn.PORT_ID);
    if (!pid) return;
    if (!connsByPort[pid]) connsByPort[pid] = [];
    connsByPort[pid].push(cn);
  });

  // Baca telemetry LLDP dari switch bila tersedia
  var lldpBySwPort = {};
  var switchMap = maps.switchMap || {};
  var rackMap = maps.rackMap || {};
  var dcMap = maps.dcMap || {};
  Object.keys(switchMap).forEach(function(swId) {
    var sw = switchMap[swId];
    var tel = parseJsonSafe_(sw && sw.SNMP_TELEMETRY_JSON, null);
    var pm = tel && tel.portMetrics && typeof tel.portMetrics === "object" ? tel.portMetrics : {};
    Object.keys(pm).forEach(function(pid) {
      if (pm[pid] && clean_(pm[pid].lldpNeighbor)) {
        lldpBySwPort[pid] = clean_(pm[pid].lldpNeighbor);
      }
    });
  });

  var categoryFilter = clean_(options.portCategory || options.category).toUpperCase();
  var switchFilter = clean_(options.switchId);
  var searchQ = clean_(options.search).toLowerCase();
  var onlyNeedsSync = isTrue_(options.onlyNeedsSync);

  var counts = {
    totalPorts: allPorts.length,
    infraPortsTotal: 0,
    clientPortsTotal: 0,
    unclassifiedLabeledTotal: 0,
    spareOrArtifactTotal: 0,
    needsRoleSyncCount: 0,
    byCategory: {
      IXP_PEERING: 0,
      UPSTREAM_TRANSIT: 0,
      CONTENT_CDN: 0,
      UPLINK_DOWNLINK_BACKBONE: 0,
      MANAGEMENT_OOB: 0,
      CLIENT_SERVICE: 0,
      UNCLASSIFIED_LABELED: 0,
      CLI_ARTIFACT: 0,
      SPARE_UNLABELED: 0
    }
  };

  var infraPorts = [];
  var clientPorts = [];
  var unlabeledOtherPorts = [];

  allPorts.forEach(function(p) {
    var pid = clean_(p.PORT_ID);
    var swId = clean_(p.SWITCH_ID);
    var sw = switchMap[swId];
    var rack = sw ? rackMap[clean_(sw.RACK_ID)] : null;
    var dc = rack ? dcMap[clean_(rack.DC_ID)] : null;

    var curRole = normalizePortRole_(p.PORT_ROLE);
    var upTarget = clean_(p.UPLINK_TARGET);
    var notes = clean_(p.NOTES);
    var lldp = lldpBySwPort[pid] || "";
    var conns = connsByPort[pid] || [];
    var hasClientConn = conns.length > 0;
    var clientNames = conns.map(function(cn) {
      var cu = custById[clean_(cn.CUSTOMER_ID)];
      return cu ? clean_(cu.COMPANY_NAME || cu.CUSTOMER_NAME) : clean_(cn.CUSTOMER_ID);
    }).filter(Boolean);

    // Deteksi klasifikasi dari (1) tag eksplisit, (2) UPLINK_TARGET, (3) NOTES, (4) LLDP neighbor, (5) Bonding/LAG
    var rawSignalText = upTarget || notes || lldp;
    var explicitTag = parseExplicitInfraTag_(notes) || parseExplicitInfraTag_(upTarget);
    var detected = null;

    if (explicitTag && explicitTag.explicitClient) {
      detected = { category: "CLIENT_SERVICE", label: "Port Pelanggan", badgeClass: "badge-green", isInfra: false, reason: "Ditandai eksplisit sebagai Port Pelanggan." };
    } else if (explicitTag && explicitTag.isInfra) {
      detected = explicitTag;
    } else {
      var clsTarget = upTarget ? classifyNetworkPortDescription_(upTarget, { isFromSwitch: true }) : null;
      var clsNotes = (!clsTarget && notes) ? classifyNetworkPortDescription_(notes, { isFromSwitch: true }) : null;
      var clsLldp = (!clsTarget && !clsNotes && lldp) ? classifyNetworkPortDescription_(lldp, { isFromSwitch: true }) : null;
      detected = clsTarget || clsNotes || clsLldp;
    }

    var finalCat = "SPARE_UNLABELED";
    var finalLabel = "Kosong / Belum Terlabel";
    var finalBadge = "badge-gray";
    var finalReason = "";
    var isInfra = false;
    var needsRoleSync = false;
    var suggestedTarget = "";

    if (explicitTag && explicitTag.explicitClient) {
      finalCat = "CLIENT_SERVICE";
      finalLabel = "Port Pelanggan";
      finalBadge = "badge-green";
      finalReason = hasClientConn
        ? ("Ditandai eksplisit sebagai Port Pelanggan (" + clientNames.slice(0, 2).join(", ") + ").")
        : "Ditandai eksplisit sebagai Port Pelanggan.";
      counts.clientPortsTotal++;
    } else if (detected && detected.isInfra) {
      finalCat = detected.category;
      finalLabel = detected.label;
      finalBadge = detected.badgeClass;
      finalReason = detected.reason;
      if (detected.category === "CLI_ARTIFACT") {
        counts.spareOrArtifactTotal++;
      } else {
        isInfra = true;
        counts.infraPortsTotal++;
        suggestedTarget = buildInfraUplinkLabel_(detected, upTarget || notes || lldp);
        if (!hasClientConn && (curRole !== "Uplink" || !upTarget || upTarget.indexOf("[" + detected.label + "]") !== 0)) {
          needsRoleSync = true;
        }
      }
    } else if (curRole === "Uplink" || (!hasClientConn && (isBondingPortRow_(p) || lldp))) {
      finalCat = "UPLINK_DOWNLINK_BACKBONE";
      finalLabel = "Uplink / Downlink / Backbone";
      finalBadge = "badge-yellow";
      finalReason = lldp ? ("Terdeteksi perangkat tetangga via LLDP (" + lldp + ").") : (isBondingPortRow_(p) ? "Interface agregasi LAG / Bonding." : "Port berstatus Uplink.");
      isInfra = true;
      counts.infraPortsTotal++;
      suggestedTarget = buildInfraUplinkLabel_(INFRA_PORT_CATEGORIES.UPLINK_DOWNLINK_BACKBONE, upTarget || lldp || notes);
      if (!hasClientConn && curRole !== "Uplink") needsRoleSync = true;
    } else if (hasClientConn) {
      finalCat = "CLIENT_SERVICE";
      finalLabel = "Port Pelanggan";
      finalBadge = "badge-green";
      finalReason = "Tertaut ke " + conns.length + " interkoneksi pelanggan (" + clientNames.slice(0, 2).join(", ") + ").";
      counts.clientPortsTotal++;
    } else if (notes && !/^\s*(?:free|unused|spare|available|kosong|-)\s*$/i.test(notes)) {
      finalCat = "UNCLASSIFIED_LABELED";
      finalLabel = "Berlabel Lainnya";
      finalBadge = "badge-gray";
      finalReason = "Memiliki deskripsi port namun belum tertaut pelanggan & belum terklasifikasi infrastruktur.";
      counts.unclassifiedLabeledTotal++;
    } else {
      counts.spareOrArtifactTotal++;
      finalReason = "Port kosong / tersedia.";
    }

    counts.byCategory[finalCat] = (counts.byCategory[finalCat] || 0) + 1;
    if (needsRoleSync) counts.needsRoleSyncCount++;

    var entry = {
      portId: pid,
      switchId: swId,
      switchHostname: sw ? clean_(sw.HOSTNAME) : swId,
      dcCode: dc ? clean_(dc.DC_CODE) : "",
      portName: clean_(p.PORT_NAME),
      portType: clean_(p.PORT_TYPE),
      operStatus: clean_(p.OPERATIONAL_STATUS),
      currentRole: curRole,
      uplinkTarget: upTarget,
      notes: notes,
      lldpNeighbor: lldp,
      bondingGroup: clean_(p.BONDING_GROUP),
      category: finalCat,
      categoryLabel: finalLabel,
      badgeClass: finalBadge,
      isInfra: isInfra,
      hasClientConn: hasClientConn,
      clientNames: clientNames,
      needsRoleSync: needsRoleSync,
      suggestedTarget: suggestedTarget,
      reason: finalReason
    };

    if (switchFilter && swId !== switchFilter) return;
    if (onlyNeedsSync && !needsRoleSync) return;
    if (categoryFilter && categoryFilter !== "ALL" && finalCat !== categoryFilter) return;
    if (searchQ) {
      var hay = [entry.dcCode, entry.switchHostname, entry.portName, entry.uplinkTarget, entry.notes, entry.lldpNeighbor, entry.categoryLabel, clientNames.join(" ")].join(" ").toLowerCase();
      if (hay.indexOf(searchQ) === -1) return;
    }

    if (isInfra || finalCat === "CLI_ARTIFACT") infraPorts.push(entry);
    else if (finalCat === "CLIENT_SERVICE") clientPorts.push(entry);
    else if (finalCat === "UNCLASSIFIED_LABELED") unlabeledOtherPorts.push(entry);
  });

  infraPorts.sort(function(a, b) {
    if (a.needsRoleSync !== b.needsRoleSync) return a.needsRoleSync ? -1 : 1;
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return (a.switchHostname + " " + a.portName).localeCompare(b.switchHostname + " " + b.portName);
  });

  return {
    auditedAt: new Date().toISOString(),
    summary: counts,
    infraPorts: infraPorts,
    clientPorts: clientPorts.slice(0, 200),
    unclassifiedLabeledPorts: unlabeledOtherPorts.slice(0, 200)
  };
}

function auditNonCustomerInfraRecordsInternal_(options) {
  options = options || {};
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var activeConns = (readObjects_(DB.CONNECTIONS) || []).filter(function(cn) { return !isTrue_(cn.IS_DELETED); });
  var allPorts = readObjects_(DB.PORT) || [];
  var allSwitches = readObjects_(DB.SWITCH) || [];

  var portsById = {};
  allPorts.forEach(function(p) { portsById[clean_(p.PORT_ID)] = p; });
  var switchesById = {};
  allSwitches.forEach(function(s) { switchesById[clean_(s.SWITCH_ID)] = s; });

  var connsByCust = {};
  activeConns.forEach(function(cn) {
    var cid = clean_(cn.CUSTOMER_ID);
    if (!cid) return;
    if (!connsByCust[cid]) connsByCust[cid] = [];
    connsByCust[cid].push(cn);
  });

  var categoryFilter = clean_(options.category).toUpperCase();
  var confidenceFilter = clean_(options.confidence).toUpperCase();
  var searchQ = clean_(options.search).toLowerCase();

  var items = [];
  var byCategory = {
    IXP_PEERING: 0,
    UPSTREAM_TRANSIT: 0,
    CONTENT_CDN: 0,
    UPLINK_DOWNLINK_BACKBONE: 0,
    MANAGEMENT_OOB: 0,
    CLI_ARTIFACT: 0
  };
  var highCount = 0;
  var mediumCount = 0;

  activeCustomers.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    var res = evaluateCustomerAsNonCustomerInfra_(c, connsByCust[cid] || [], portsById, switchesById);
    if (!res) return;

    byCategory[res.category] = (byCategory[res.category] || 0) + 1;
    if (res.confidence === "HIGH") highCount++;
    else mediumCount++;

    if (categoryFilter && categoryFilter !== "ALL" && res.category !== categoryFilter) return;
    if (confidenceFilter && confidenceFilter !== "ALL" && res.confidence !== confidenceFilter) return;
    if (searchQ) {
      var hay = [res.customerId, res.customerName, res.categoryLabel, res.customerSource, res.reason].join(" ").toLowerCase();
      if (hay.indexOf(searchQ) === -1) return;
    }

    items.push(res);
  });

  var confRank = { HIGH: 0, MEDIUM: 1 };
  items.sort(function(a, b) {
    var cd = (confRank[a.confidence] || 9) - (confRank[b.confidence] || 9);
    if (cd !== 0) return cd;
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.customerName.localeCompare(b.customerName);
  });

  var switchPortsAudit = options.skipSwitchPorts
    ? null
    : auditAllSwitchPortClassificationsInternal_({
        category: categoryFilter,
        switchId: options.switchId,
        search: searchQ
      });

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      totalActiveCustomers: activeCustomers.length,
      totalNonCustomerInfra: highCount + mediumCount,
      highConfidence: highCount,
      mediumConfidence: mediumCount,
      byCategory: byCategory,
      switchPorts: switchPortsAudit ? switchPortsAudit.summary : null
    },
    items: items,
    switchInfraPorts: switchPortsAudit ? switchPortsAudit.infraPorts : [],
    switchClientPorts: switchPortsAudit ? switchPortsAudit.clientPorts : [],
    switchUnclassifiedPorts: switchPortsAudit ? switchPortsAudit.unclassifiedLabeledPorts : []
  };
}

/**
 * Sinkronkan klasifikasi kategori infrastruktur ke seluruh MASTER_PORT yang belum
 * diset sebagai Uplink / belum bertag [IXP / Peering], [Upstream / IP Transit], dll.
 */
function syncAllSwitchPortClassificationsNoLock_(actor) {
  var portAudit = auditAllSwitchPortClassificationsInternal_({ onlyNeedsSync: true });
  var targets = portAudit.infraPorts || [];
  if (targets.length === 0) {
    return {
      success: true,
      portsUpdated: 0,
      message: "Seluruh port infrastruktur switch sudah terklasifikasi dan tersinkron."
    };
  }

  var allPorts = readObjects_(DB.PORT) || [];
  var portById = {};
  allPorts.forEach(function(p) { portById[clean_(p.PORT_ID)] = p; });

  var dirtyPorts = [];
  targets.forEach(function(item) {
    var p = portById[item.portId];
    if (!p || item.hasClientConn) return;
    p.PORT_ROLE = "Uplink";
    p.ASSIGNMENT_POLICY = "Trunk";
    if (item.suggestedTarget) p.UPLINK_TARGET = item.suggestedTarget;
    if (clean_(p.OPERATIONAL_STATUS).toLowerCase() !== "down") {
      p.ASSIGNMENT_STATUS = "Uplink Connected";
    }
    var tag = "[INFRA: " + item.category + "]";
    var cleanedNotes = clean_(p.NOTES).replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "").trim();
    p.NOTES = cleanedNotes ? (cleanedNotes + " · " + tag) : tag;
    dirtyPorts.push(p);
  });

  if (dirtyPorts.length > 0) {
    writeObjectsBatch_(DB.PORT, dirtyPorts);
    logAction_(actor, "SYNC_PORT_CLASS", "MASTER_PORT", "BATCH",
      "Menyinkronkan klasifikasi peran infrastruktur pada " + dirtyPorts.length + " port switch.");
    invalidateAllCaches_();
  }

  return {
    success: true,
    portsUpdated: dirtyPorts.length,
    message: "Berhasil menyinkronkan klasifikasi infrastruktur pada " + dirtyPorts.length + " port switch."
  };
}

/**
 * Reklasifikasi record infrastruktur / non-pelanggan keluar dari MASTER_PELANGGAN.
 */
function reclassifyInfraCustomersNoLock_(actor, options) {
  options = options || {};
  var targetCustomerId = clean_(options.customerId);
  var includeMedium = isTrue_(options.includeMedium);

  var audit = auditNonCustomerInfraRecordsInternal_({ skipSwitchPorts: true });
  var targets = audit.items.filter(function(it) {
    if (targetCustomerId) return it.customerId === targetCustomerId;
    if (it.confidence === "HIGH") return true;
    if (includeMedium && it.confidence === "MEDIUM") return true;
    return false;
  });

  if (targets.length === 0) {
    return {
      success: true,
      reclassifiedCount: 0,
      portsUpdated: 0,
      connectionsArchived: 0,
      issuesResolved: 0,
      ipamUpdated: 0,
      remainingHighConfidence: audit.summary.highConfidence,
      message: "Tidak ada record infrastruktur non-pelanggan (High Confidence) yang perlu direklasifikasi."
    };
  }

  var now = new Date();
  var targetMap = {};
  targets.forEach(function(t) { targetMap[t.customerId] = t; });

  var allCustomers = readObjects_(DB.CUSTOMERS) || [];
  var allConns = readObjects_(DB.CONNECTIONS) || [];
  var allPorts = readObjects_(DB.PORT) || [];
  var allIssues = readObjects_(DB.ISSUES) || [];
  var allIpamAddrs = readObjects_(DB.IPAM_ADDRESSES) || [];
  var allIpamSubs = readObjects_(DB.IPAM_SUBNETS) || [];

  var portById = {};
  allPorts.forEach(function(p) { portById[clean_(p.PORT_ID)] = p; });

  var dirtyCustomers = [];
  var dirtyConns = [];
  var dirtyPortsMap = {};
  var dirtyIssues = [];
  var dirtyIpamAddrs = [];
  var dirtyIpamSubs = [];
  var details = [];

  allConns.forEach(function(cn) {
    if (isTrue_(cn.IS_DELETED)) return;
    var cid = clean_(cn.CUSTOMER_ID);
    var tMeta = targetMap[cid];
    if (!tMeta) return;

    var pid = clean_(cn.PORT_ID);
    var port = portById[pid];
    if (port) {
      if (tMeta.category === "CLI_ARTIFACT") {
        if (clean_(port.PORT_ROLE) !== "Uplink") {
          port.ASSIGNMENT_STATUS = "Available";
        }
        if (clean_(port.UPLINK_TARGET).toUpperCase() === tMeta.customerName.toUpperCase()) {
          port.UPLINK_TARGET = "";
        }
      } else {
        port.PORT_ROLE = "Uplink";
        port.ASSIGNMENT_POLICY = "Shared";
        port.UPLINK_TARGET = tMeta.targetUplinkLabel;
        port.ASSIGNMENT_STATUS = "Uplink Connected";
        var infraTag = "[INFRA: " + tMeta.category + "]";
        var curNotes = clean_(port.NOTES).replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "").trim();
        port.NOTES = curNotes ? (curNotes + " · " + infraTag) : (tMeta.customerName + " · " + infraTag);
      }
      dirtyPortsMap[pid] = port;
    }

    cn.IS_DELETED = true;
    cn.CONNECTION_STATUS = "Inactive";
    cn.INTERCONNECTION_NOTES = [
      clean_(cn.INTERCONNECTION_NOTES),
      "[RECLASSIFIED_INFRA: " + tMeta.categoryLabel + "]"
    ].filter(Boolean).join(" · ");
    cn.UPDATED_AT = now;
    cn.UPDATED_BY = actor;
    dirtyConns.push(cn);
  });

  allIpamAddrs.forEach(function(a) {
    if (isTrue_(a.IS_DELETED)) return;
    var tMeta = targetMap[clean_(a.CUSTOMER_ID)];
    if (!tMeta) return;
    var catMeta = INFRA_PORT_CATEGORIES[tMeta.category];
    a.CUSTOMER_ID = "";
    a.ASSIGNMENT_TYPE = (catMeta && catMeta.ipamRole) || "Infrastructure";
    a.MATCH_STATUS = "Infrastructure";
    a.MATCH_NOTE = "Direklasifikasi dari pelanggan non-komersial (" + tMeta.categoryLabel + ")";
    a.UPDATED_AT = now;
    a.UPDATED_BY = actor;
    dirtyIpamAddrs.push(a);
  });
  allIpamSubs.forEach(function(sb) {
    if (isTrue_(sb.IS_DELETED)) return;
    var tMeta = targetMap[clean_(sb.CUSTOMER_ID)];
    if (!tMeta) return;
    var catMeta = INFRA_PORT_CATEGORIES[tMeta.category];
    sb.CUSTOMER_ID = "";
    sb.ROLE = (catMeta && catMeta.ipamRole) || "Infrastructure";
    sb.MATCH_STATUS = "Infrastructure";
    sb.MATCH_NOTE = "Direklasifikasi dari pelanggan non-komersial (" + tMeta.categoryLabel + ")";
    sb.UPDATED_AT = now;
    sb.UPDATED_BY = actor;
    dirtyIpamSubs.push(sb);
  });

  allCustomers.forEach(function(c) {
    if (isTrue_(c.IS_DELETED)) return;
    var cid = clean_(c.CUSTOMER_ID);
    var tMeta = targetMap[cid];
    if (!tMeta) return;

    c.IS_DELETED = true;
    c.CUSTOMER_STATUS = "Reclassified";
    c.DELETED_AT = now;
    c.DELETED_BY = actor;
    c.UPDATED_AT = now;
    c.UPDATED_BY = actor;
    var tag = "[NON_CUSTOMER_INFRA: " + tMeta.category + " / " + tMeta.categoryLabel + "]";
    c.NOTES = clean_(c.NOTES) ? (clean_(c.NOTES) + " | " + tag) : tag;
    dirtyCustomers.push(c);

    details.push({
      customerId: cid,
      customerName: tMeta.customerName,
      category: tMeta.category,
      categoryLabel: tMeta.categoryLabel,
      targetUplinkLabel: tMeta.targetUplinkLabel,
      portsUpdated: tMeta.linkedPortCount
    });

    logAction_(actor, "RECLASSIFY_INFRA", "CUSTOMER", cid,
      "Mengeluarkan non-pelanggan '" + tMeta.customerName + "' dari MASTER_PELANGGAN -> " + tMeta.categoryLabel +
      (tMeta.linkedPortCount ? (" (" + tMeta.linkedPortCount + " port switch diubah ke Uplink/Infra)") : ""));
  });

  allIssues.forEach(function(iss) {
    if (clean_(iss.ISSUE_STATUS) === "Resolved") return;
    if (!targetMap[clean_(iss.CUSTOMER_ID)]) return;
    iss.ISSUE_STATUS = "Resolved";
    iss.RESOLVED_AT = now;
    dirtyIssues.push(iss);
  });

  var dirtyPorts = Object.keys(dirtyPortsMap).map(function(k) { return dirtyPortsMap[k]; });
  if (dirtyPorts.length > 0) writeObjectsBatch_(DB.PORT, dirtyPorts);
  if (dirtyConns.length > 0) writeObjectsBatch_(DB.CONNECTIONS, dirtyConns);
  if (dirtyCustomers.length > 0) writeObjectsBatch_(DB.CUSTOMERS, dirtyCustomers);
  if (dirtyIssues.length > 0) writeObjectsBatch_(DB.ISSUES, dirtyIssues);
  if (dirtyIpamAddrs.length > 0) writeObjectsBatch_(DB.IPAM_ADDRESSES, dirtyIpamAddrs);
  if (dirtyIpamSubs.length > 0) writeObjectsBatch_(DB.IPAM_SUBNETS, dirtyIpamSubs);

  if (dirtyCustomers.length > 0 && !options.skipValidation) {
    runBatchValidationNoLock_(actor, { skipNotifications: true });
  }
  invalidateAllCaches_();

  var afterAudit = auditNonCustomerInfraRecordsInternal_({ skipSwitchPorts: true });
  return {
    success: true,
    reclassifiedCount: dirtyCustomers.length,
    portsUpdated: dirtyPorts.length,
    connectionsArchived: dirtyConns.length,
    issuesResolved: dirtyIssues.length,
    ipamUpdated: dirtyIpamAddrs.length + dirtyIpamSubs.length,
    details: details,
    remainingHighConfidence: afterAudit.summary.highConfidence,
    remainingTotal: afterAudit.summary.totalNonCustomerInfra,
    message: "Reklasifikasi selesai: " + dirtyCustomers.length + " entitas non-pelanggan dikeluarkan dari MASTER_PELANGGAN, " +
      dirtyPorts.length + " port switch diperbarui ke peran Infrastruktur/Uplink, dan " + dirtyIssues.length + " issue palsu diselesaikan."
  };
}

function apiAuditNonCustomerInfra(sessionToken, filters) {
  requireAuth_(sessionToken, "customer:view");
  return auditNonCustomerInfraRecordsInternal_(filters || {});
}

function apiReclassifyNonCustomerInfra(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    return reclassifyInfraCustomersNoLock_(auth.actor, options || {});
  });
}

function apiSyncAllSwitchPortClassifications(sessionToken) {
  var auth = requireAuth_(sessionToken, "master:manage");
  return withLock_(function() {
    return syncAllSwitchPortClassificationsNoLock_(auth.actor);
  });
}

/**
 * Override manual kategori port pada MASTER_PORT (IXP_PEERING, UPSTREAM_TRANSIT, CONTENT_CDN,
 * UPLINK_DOWNLINK_BACKBONE, MANAGEMENT_OOB, atau CLIENT_SERVICE).
 */
function apiSetPortInfraCategory(sessionToken, portId, categoryCode) {
  var auth = requireAuth_(sessionToken, "master:manage");
  var pid = clean_(portId);
  var code = clean_(categoryCode).toUpperCase();
  if (!pid) throw new Error("PORT_ID wajib diisi.");
  if (code !== "CLIENT_SERVICE" && !INFRA_PORT_CATEGORIES[code]) {
    throw new Error("Kategori port tidak valid: " + code);
  }

  return withLock_(function() {
    var port = findById_(DB.PORT, "PORT_ID", pid);
    if (!port) throw new Error("Port tidak ditemukan: " + pid);
    var cleanedNotes = clean_(port.NOTES).replace(/\s*·?\s*\[INFRA:\s*[A-Z_]+\]/gi, "").trim();

    if (code === "CLIENT_SERVICE") {
      port.PORT_ROLE = "Client";
      port.UPLINK_TARGET = "";
      port.NOTES = cleanedNotes ? (cleanedNotes + " · [INFRA: CLIENT_SERVICE]") : "[INFRA: CLIENT_SERVICE]";
      if (clean_(port.ASSIGNMENT_STATUS) === "Uplink Connected") port.ASSIGNMENT_STATUS = "Available";
    } else {
      var meta = INFRA_PORT_CATEGORIES[code];
      port.PORT_ROLE = meta.portRole;
      if (meta.portRole === "Uplink") {
        port.ASSIGNMENT_POLICY = "Trunk";
        port.UPLINK_TARGET = buildInfraUplinkLabel_(meta, clean_(port.UPLINK_TARGET) || cleanedNotes);
        if (clean_(port.OPERATIONAL_STATUS).toLowerCase() !== "down") {
          port.ASSIGNMENT_STATUS = "Uplink Connected";
        }
      }
      port.NOTES = cleanedNotes ? (cleanedNotes + " · [INFRA: " + code + "]") : ("[INFRA: " + code + "]");
    }

    writeObject_(DB.PORT, port._row, port);
    logAction_(auth.actor, "SET_PORT_CATEGORY", "MASTER_PORT", pid,
      "Mengubah klasifikasi port " + clean_(port.PORT_NAME) + " -> " + code);
    invalidateAllCaches_();
    return {
      success: true,
      portId: pid,
      category: code,
      message: "Klasifikasi port " + clean_(port.PORT_NAME) + " berhasil diperbarui."
    };
  });
}

/**
 * Whitelist pelanggan sah agar tidak muncul lagi sebagai kandidat non-pelanggan
 * (misalnya perusahaan komersial yang namanya memuat kata jaringan).
 */
function apiMarkCustomerAsValidClient(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  var cid = clean_(customerId);
  if (!cid) throw new Error("CUSTOMER_ID wajib diisi.");
  return withLock_(function() {
    var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", cid);
    if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan tidak ditemukan.");
    var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});
    ext.VERIFIED_VALID_CUSTOMER = true;
    cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
    if (clean_(cust.NOTES).indexOf("[VERIFIED_CUSTOMER]") === -1) {
      cust.NOTES = clean_(cust.NOTES) ? (clean_(cust.NOTES) + " | [VERIFIED_CUSTOMER]") : "[VERIFIED_CUSTOMER]";
    }
    cust.UPDATED_AT = new Date();
    cust.UPDATED_BY = auth.actor;
    writeObject_(DB.CUSTOMERS, cust._row, cust);
    logAction_(auth.actor, "VERIFY_VALID_CUSTOMER", "CUSTOMER", cid,
      "Menandai '" + clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME) + "' sebagai Pelanggan Sah (bukan port infrastruktur).");
    invalidateAllCaches_();
    return { success: true, customerId: cid, message: "Pelanggan berhasil ditandai sebagai Pelanggan Sah." };
  });
}
