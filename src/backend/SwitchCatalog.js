/******************************************************
 * SWITCHCATALOG.JS
 * Database referensi lintas vendor switch (30+ merk,
 * IANA Private Enterprise Number / sysObjectID, pola
 * model sysDescr, konvensi interface/LAG, dan katalog
 * layout bank port untuk 80+ tipe switch enterprise,
 * carrier, ISP, dan data center).
 ******************************************************/

// Verified IANA Private Enterprise Numbers (1.3.6.1.4.1.<PEN>)
var SWITCH_VENDOR_PEN_CATALOG_ = {
  "9": "Cisco",
  "11": "HPE",
  "43": "HPE",
  "94": "Nokia",
  "171": "D-Link",
  "207": "Allied Telesis",
  "259": "Edgecore",
  "637": "Nokia",
  "674": "Dell",
  "890": "Zyxel",
  "1588": "Brocade",
  "1916": "Extreme Networks",
  "1991": "Brocade",
  "2011": "Huawei",
  "2636": "Juniper",
  "3320": "BDCOM",
  "3902": "ZTE",
  "3955": "Linksys",
  "4526": "Netgear",
  "4881": "Ruijie",
  "5651": "Maipu",
  "6027": "Dell",
  "6028": "Dell",
  "6339": "DCN",
  "6486": "Alcatel-Lucent",
  "6527": "Nokia",
  "7483": "Nokia",
  "8886": "Raisecom",
  "10002": "Ubiquiti",
  "10456": "Planet",
  "10876": "Supermicro",
  "11408": "FiberHome",
  "11863": "TP-Link",
  "12091": "FS.com",
  "12356": "Fortinet",
  "14823": "Aruba",
  "14988": "MikroTik",
  "19046": "Lenovo",
  "25506": "H3C",
  "30065": "Arista",
  "33049": "NVIDIA / Mellanox",
  "40310": "NVIDIA / Cumulus",
  "41112": "Ubiquiti",
  "47196": "Aruba",
  "52642": "FS.com"
};

var SWITCH_SYSDESCR_VENDOR_RULES_ = [
  { vendor: "Arista", pattern: /arista|\beos\b|dcs-7\d{3}/i },
  { vendor: "Huawei", pattern: /huawei|versatile routing platform|\bvrp\b|cloudengine/i },
  { vendor: "Juniper", pattern: /juniper|junos|\bqfx\d{4}|\bex\d{4}|\bacx\d{4}/i },
  { vendor: "Ruijie", pattern: /ruijie|reyee|rgos|\brg-[sn]/i },
  { vendor: "MikroTik", pattern: /mikrotik|routeros|swos|\bcrs\d{3}|\bccr\d{4}/i },
  { vendor: "Cisco", pattern: /cisco|nx-os|ios-xe|\bios\b|catalyst|nexus/i },
  { vendor: "H3C", pattern: /\bh3c\b|comware/i },
  { vendor: "Aruba", pattern: /aruba|arubaos|\bjl\d{3}a\b/i },
  { vendor: "HPE", pattern: /hewlett|procurve|flexfabric|officeconnect|\bhpe\b/i },
  { vendor: "Dell", pattern: /\bdell\b|force10|powerswitch|os10|dn[oa]s/i },
  { vendor: "ZTE", pattern: /\bzte\b|zxr10|rosng/i },
  { vendor: "BDCOM", pattern: /bdcom|baud data/i },
  { vendor: "FiberHome", pattern: /fiberhome|citrans/i },
  { vendor: "Extreme Networks", pattern: /extreme|extremexos|\bexos\b|summit\s*x\d/i },
  { vendor: "Brocade", pattern: /brocade|ruckus|foundry|fastiron|ironware|\bicx\d{4}|\bslx\d{4}|\bvdx\d{4}/i },
  { vendor: "Nokia", pattern: /nokia|timetra|\bsros\b|sr os|7210\s*sas|7250\s*ixr|7750\s*sr|7950\s*xrs/i },
  { vendor: "Alcatel-Lucent", pattern: /alcatel|omniswitch|\bos6\d{3}/i },
  { vendor: "TP-Link", pattern: /tp-?link|jetstream|omada|\btl-s[gx]\d/i },
  { vendor: "Ubiquiti", pattern: /ubiquiti|unifi|edgeswitch|\busw-|\bes-\d/i },
  { vendor: "D-Link", pattern: /d-?link|\bd[gx]s-\d{4}/i },
  { vendor: "FS.com", pattern: /\bfs\.com\b|fiberstore|\bfsos\b|\bn85[56]0|\bs58[56]0/i },
  { vendor: "NVIDIA / Cumulus", pattern: /cumulus/i },
  { vendor: "NVIDIA / Mellanox", pattern: /mellanox|nvidia|onyx|spectrum|\bmsn\d{4}/i },
  { vendor: "Fortinet", pattern: /fortinet|fortiswitch/i },
  { vendor: "Allied Telesis", pattern: /allied\s*telesis|alliedware|\bat-x\d{3}/i },
  { vendor: "Netgear", pattern: /netgear|\bm4[1235]\d{2}/i },
  { vendor: "Zyxel", pattern: /zyxel|\bx?gs\d{4}/i },
  { vendor: "Edgecore", pattern: /edgecore|accton|\bas\d{4}-|\becs\d{4}/i },
  { vendor: "Raisecom", pattern: /raisecom|\biscom\d{4}/i },
  { vendor: "Maipu", pattern: /maipu|\bsm\d{4}|\bnss\d{4}/i },
  { vendor: "DCN", pattern: /digital china|\bdcn\b/i },
  { vendor: "Planet", pattern: /\bplanet\b/i },
  { vendor: "Lenovo", pattern: /lenovo|rackswitch|cnos|enos/i },
  { vendor: "Supermicro", pattern: /supermicro/i },
  { vendor: "Linksys", pattern: /linksys/i },
  { vendor: "SONiC", pattern: /\bsonic\b/i }
];

var SWITCH_MODEL_EXTRACT_PATTERNS_ = [
  /\b(DCS-[A-Z0-9-]+|CCS-[A-Z0-9-]+)\b/i,
  /\b(RG-(?:NBS|S|N)[A-Z0-9-]+)\b/i,
  /\b((?:CE|NE)\d{2,4}[A-Z0-9-]*|ATN\s*\d{3,4}[A-Z0-9-]*)\b/i,
  /\b(N[3579]K-[A-Z0-9-]+|WS-C\S+|NCS-[A-Z0-9-]+|CBS\d{3}[A-Z0-9-]+|ME-\d{4}[A-Z0-9-]*)\b/i,
  /\b((?:QFX|EX|MX|ACX|SRX|PTX)\d{3,4}[A-Z0-9-]*)\b/i,
  /\b((?:CRS|CCR|CSS|RB)\d{3,4}[A-Z0-9+.-]*)\b/i,
  /\b(ZXR10\s+[A-Z0-9-]+|M6000-[A-Z0-9-]+)\b/i,
  /\b((?:7210\s*SAS|7250\s*IXR|7750\s*SR|7950\s*XRS)[A-Z0-9-]*|OS6\d{3}[A-Z0-9-]*)\b/i,
  /\b(AT-x\d{3}[A-Z0-9-]*|SBx\d{3,4}[A-Z0-9-]*)\b/i,
  /\b((?:ICX|VDX|SLX)\d{4}[A-Z0-9-]*|X\d{3}-G\d[A-Z0-9-]*|X\d{3}[A-Z0-9-]{2,})\b/i,
  /\b(TL-S[GX]\d{3,4}[A-Z0-9-]*|SX\d{4}[A-Z0-9-]*)\b/i,
  /\b((?:USW|ES)-[A-Z0-9-]+|US-\d{1,2}[A-Z0-9-]*)\b/i,
  /\b(D[GX]S-\d{4}[A-Z0-9-]*)\b/i,
  /\b((?:MSN|SN)\d{4}[A-Z0-9-]*)\b/i,
  /\b(FS-\d{3,4}[A-Z0-9-]*|FortiSwitch-[A-Z0-9-]+)\b/i,
  /\b(x\d{3}[A-Z0-9-]*)\b/i,
  /\b((?:AS|ECS)\d{4}[A-Z0-9-]*)\b/i,
  /\b(ISCOM\d{4}[A-Z0-9-]*|M4\d{3}[A-Z0-9-]*|XGS\d{4}[A-Z0-9-]*|GS\d{3,4}[A-Z0-9-]*|XS\d{3,4}[A-Z0-9-]*)\b/i,
  /\b(JL\d{3}A|J\d{4}A|R8[A-Z0-9]{3}A|S0[A-Z0-9]{3}A|Aruba\s+\d{4}[A-Z0-9-]*)\b/i,
  /\b(C\d{4}[A-Z0-9-]*|ASR\d+[A-Z0-9-]*|SG\d{3,4}[A-Z0-9-]*)\b/i,
  /\b(N[1-9]\d{3}[A-Z0-9-]*|S\d{4}[A-Z0-9-]{1,}|Z\d{4}[A-Z0-9-]*)\b/i
];

// Datasheet-verified hardware bank layouts for 80+ popular switch models across all major vendors
var SWITCH_MODEL_SPEC_CATALOG_ = [
  // ---- Huawei CloudEngine & Campus ----
  { match: /CE6881-?48S6CQ/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /CE6865-?48S8CQ/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28", prefix: "10GE1/0/" }, { count: 8, portType: "100G QSFP28", prefix: "10GE1/0/" }] },
  { match: /CE6863-?48S6CQ/i, prefix: "25GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /CE6810-?48S4Q/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 4, portType: "40G QSFP+" }] },
  { match: /CE6857-?48S6CQ/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /CE8850-?32CQ/i, prefix: "100GE1/0/", startNumber: 1, banks: [{ count: 32, portType: "100G QSFP28" }] },
  { match: /CE8850-?64CQ/i, prefix: "100GE1/0/", startNumber: 1, banks: [{ count: 64, portType: "100G QSFP28" }] },
  { match: /S6730-?H48X6C/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /S6730-?H24X6C/i, prefix: "10GE1/0/", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /S5735-?[LS]48T4X/i, prefix: "GE0/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper", prefix: "GE0/0/" }, { count: 4, portType: "10G SFP+", prefix: "GE0/0/" }] },
  { match: /S5735-?[LS]24T4X/i, prefix: "GE0/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper", prefix: "GE0/0/" }, { count: 4, portType: "10G SFP+", prefix: "GE0/0/" }] },
  { match: /S5735-?S24S4X/i, prefix: "GE0/0/", startNumber: 1, banks: [{ count: 24, portType: "1G SFP", prefix: "GE0/0/" }, { count: 4, portType: "10G SFP+", prefix: "GE0/0/" }] },
  { match: /S5720-?52X/i, prefix: "GE0/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /S5720-?28X/i, prefix: "GE0/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },

  // ---- Arista EOS ----
  { match: /DCS-7060PX4-32/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 32, portType: "400G QSFP-DD" }] },
  { match: /DCS-7060CX|7060CX|ARISTA.*100G/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 32, portType: "100G QSFP28" }, { count: 2, portType: "10G SFP+" }] },
  { match: /DCS-7050SX3-48YC8/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /DCS-7280SR-48C6/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /DCS-7280CR3-32P4/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 32, portType: "100G QSFP28" }, { count: 4, portType: "400G QSFP-DD" }] },
  { match: /DCS-7020SR-24C2/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+" }, { count: 2, portType: "100G QSFP28" }] },
  { match: /DCS-7010T-48/i, prefix: "Ethernet", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },

  // ---- Cisco Catalyst / Nexus / Carrier ----
  { match: /N9K-C93240YC|NEXUS\s*93240/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 12, portType: "100G QSFP28" }] },
  { match: /N9K-C93180|NEXUS\s*93180/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /N9K-C93108|NEXUS\s*93108/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 48, portType: "10G Copper" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /N9K-C9336|NEXUS\s*9336/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 36, portType: "100G QSFP28" }] },
  { match: /N3K-C3064/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 4, portType: "40G QSFP+" }] },
  { match: /N3K-C3172/i, prefix: "Ethernet1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /C9500-48Y4C/i, prefix: "TF1/0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28", prefix: "TF1/0/" }, { count: 4, portType: "100G QSFP28", prefix: "Hu1/0/" }] },
  { match: /WS-C2960X-24TS/i, prefix: "Gi1/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper", prefix: "Gi1/0/" }, { count: 4, portType: "1G SFP", prefix: "Gi1/0/" }] },
  { match: /WS-C2960X-48TD/i, prefix: "Gi1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper", prefix: "Gi1/0/" }, { count: 2, portType: "10G SFP+", prefix: "Te1/0/" }] },
  { match: /WS-C3850-48/i, prefix: "Gi1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper", prefix: "Gi1/0/" }, { count: 4, portType: "10G SFP+", prefix: "Te1/1/" }] },
  { match: /ASR-?920-24SZ/i, prefix: "Gi0/0/", startNumber: 0, banks: [{ count: 24, portType: "1G SFP", prefix: "Gi0/0/" }, { count: 4, portType: "10G SFP+", prefix: "Te0/0/" }] },
  { match: /NCS-?540-24Z8Q2C/i, prefix: "Te0/0/0/", startNumber: 0, banks: [{ count: 24, portType: "10G SFP+" }, { count: 8, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }] },

  // ---- Juniper Junos ----
  { match: /QFX5220-32CD/i, prefix: "et-0/0/", startNumber: 0, banks: [{ count: 32, portType: "400G QSFP-DD" }] },
  { match: /QFX5200|QFX5120-32C|QFX-100G/i, prefix: "et-0/0/", startNumber: 0, banks: [{ count: 32, portType: "100G QSFP28" }] },
  { match: /QFX5120-48Y/i, prefix: "xe-0/0/", startNumber: 0, banks: [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /QFX5110-48S/i, prefix: "xe-0/0/", startNumber: 0, banks: [{ count: 48, portType: "10G SFP+" }, { count: 4, portType: "100G QSFP28" }] },
  { match: /QFX5110-32Q/i, prefix: "et-0/0/", startNumber: 0, banks: [{ count: 28, portType: "40G QSFP+" }, { count: 4, portType: "100G QSFP28" }] },
  { match: /QFX5100-48S/i, prefix: "xe-0/0/", startNumber: 0, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /EX2300-24/i, prefix: "ge-0/0/", startNumber: 0, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /EX3400-48/i, prefix: "ge-0/0/", startNumber: 0, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }, { count: 2, portType: "40G QSFP+" }] },
  { match: /EX4300-48/i, prefix: "ge-0/0/", startNumber: 0, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /EX4600-40F/i, prefix: "xe-0/0/", startNumber: 0, banks: [{ count: 24, portType: "10G SFP+" }, { count: 4, portType: "40G QSFP+" }] },
  { match: /ACX5448/i, prefix: "xe-0/0/", startNumber: 0, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /\bMX204\b/i, prefix: "xe-0/1/", startNumber: 0, banks: [{ count: 8, portType: "10G SFP+" }, { count: 4, portType: "100G QSFP28" }] },

  // ---- MikroTik RouterOS ----
  { match: /CRS326-24S\+2Q\+/i, prefix: "sfp-sfpplus", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+", prefix: "sfp-sfpplus" }, { count: 2, portType: "40G QSFP+", prefix: "sfp-sfpplus" }] },
  { match: /CRS326/i, prefix: "ether", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 2, portType: "10G SFP+" }] },
  { match: /CRS328/i, prefix: "ether", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /CRS354/i, prefix: "ether", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }, { count: 2, portType: "40G QSFP+" }] },
  { match: /CRS317/i, prefix: "sfp-sfpplus", startNumber: 1, banks: [{ count: 16, portType: "10G SFP+" }] },
  { match: /CRS309/i, prefix: "sfp-sfpplus", startNumber: 1, banks: [{ count: 8, portType: "10G SFP+" }] },
  { match: /CRS312/i, prefix: "ether", startNumber: 1, banks: [{ count: 8, portType: "10G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /CRS504/i, prefix: "qsfp28-", startNumber: 1, banks: [{ count: 4, portType: "100G QSFP28" }] },
  { match: /CRS518/i, prefix: "sfp28-", startNumber: 1, banks: [{ count: 16, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }] },
  { match: /CRS520/i, prefix: "qsfp28-", startNumber: 1, banks: [{ count: 16, portType: "100G QSFP28" }, { count: 4, portType: "25G SFP28" }] },
  { match: /CCR2216/i, prefix: "sfp28-", startNumber: 1, banks: [{ count: 12, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }] },
  { match: /CCR2116/i, prefix: "ether", startNumber: 1, banks: [{ count: 12, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /CCR2004/i, prefix: "sfp-sfpplus", startNumber: 1, banks: [{ count: 12, portType: "10G SFP+" }, { count: 2, portType: "25G SFP28" }] },
  { match: /CCR1072/i, prefix: "sfp-sfpplus", startNumber: 1, banks: [{ count: 8, portType: "10G SFP+" }] },
  { match: /RB4011|RB5009/i, prefix: "ether", startNumber: 1, banks: [{ count: 9, portType: "1G Copper" }, { count: 1, portType: "10G SFP+" }] },

  // ---- Ruijie / Reyee ----
  { match: /RG-S6220-?48XS6QXS|S6220-?48XS/i, prefix: "Te0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+", prefix: "Te0/" }, { count: 6, portType: "40G QSFP+", prefix: "Fo0/" }] },
  { match: /RG-S6220-?24XS|S6220-?24/i, prefix: "Te0/", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+", prefix: "Te0/" }] },
  { match: /RG-S6120-?20XS4VS2QXS/i, prefix: "Te0/", startNumber: 1, banks: [{ count: 20, portType: "10G SFP+", prefix: "Te0/" }, { count: 4, portType: "25G SFP28", prefix: "TF0/" }, { count: 2, portType: "40G QSFP+", prefix: "Fo0/" }] },
  { match: /RG-S6510-?48VS8CQ|RG-S6520/i, prefix: "TF0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28", prefix: "TF0/" }, { count: 8, portType: "100G QSFP28", prefix: "Hu0/" }] },
  { match: /RG-S6580-?24DC8QC/i, prefix: "Hu0/", startNumber: 1, banks: [{ count: 24, portType: "100G QSFP28", prefix: "Hu0/" }, { count: 8, portType: "400G QSFP-DD", prefix: "400GE0/" }] },
  { match: /RG-S5750.*28|S5750C-28/i, prefix: "Gi0/", startNumber: 1, banks: [{ count: 24, portType: "1G SFP", prefix: "Gi0/" }, { count: 4, portType: "10G SFP+", prefix: "Te0/" }] },

  // ---- H3C / HPE / Aruba ----
  { match: /S6850-56HF/i, prefix: "Ten-GigabitEthernet1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /S6800-54QT/i, prefix: "Ten-GigabitEthernet1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /S5560X-54C/i, prefix: "GigabitEthernet1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /S5130S-28P/i, prefix: "GigabitEthernet1/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "1G SFP" }] },
  { match: /8325-48Y8C/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /8320-48P6Q/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /6300[MF]-48/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /JL253A|2930F-24G/i, prefix: "Port ", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /JL254A|2930F-48G/i, prefix: "Port ", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },

  // ---- Dell / Force10 ----
  { match: /S5248F/i, prefix: "ethernet1/1/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /S5232F/i, prefix: "ethernet1/1/", startNumber: 1, banks: [{ count: 32, portType: "100G QSFP28" }] },
  { match: /S4148F/i, prefix: "ethernet1/1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /S4048/i, prefix: "TenGigabitEthernet 1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /N3248TE/i, prefix: "ethernet1/1/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /Z9264F/i, prefix: "ethernet1/1/", startNumber: 1, banks: [{ count: 64, portType: "100G QSFP28" }] },

  // ---- ZTE / BDCOM / FiberHome ----
  { match: /ZXR10\s*5960-64/i, prefix: "xgei-0/1/0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+", prefix: "xgei-0/1/0/" }, { count: 6, portType: "100G QSFP28", prefix: "cgei-0/1/0/" }] },
  { match: /ZXR10\s*5950-56/i, prefix: "gei-0/1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper", prefix: "gei-0/1/0/" }, { count: 4, portType: "10G SFP+", prefix: "xgei-0/1/0/" }] },
  { match: /ZXR10\s*5250-28/i, prefix: "gei-0/1/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper", prefix: "gei-0/1/0/" }, { count: 4, portType: "10G SFP+", prefix: "xgei-0/1/0/" }] },
  { match: /S5600-48T6Q/i, prefix: "TGigaEthernet0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /\bS3956\b/i, prefix: "GigaEthernet0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /\bS2928/i, prefix: "GigaEthernet0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /S5800-48X6Q/i, prefix: "TenGigabitEthernet0/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },

  // ---- Extreme / Brocade / Ruckus / Nokia / Alcatel-Lucent ----
  { match: /X670-G2-48/i, prefix: "1:", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 4, portType: "40G QSFP+" }] },
  { match: /X460-G2-48/i, prefix: "1:", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /ICX7750-48/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /ICX7450-48/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /SLX9150-48Y/i, prefix: "Ethernet 0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /7210\s*SAS-Mxp/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 22, portType: "1G SFP" }, { count: 4, portType: "10G SFP+" }] },
  { match: /7250\s*IXR-e/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+" }, { count: 8, portType: "25G SFP28" }, { count: 2, portType: "100G QSFP28" }] },
  { match: /OS6900-X48C6/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /OS6860E?-48/i, prefix: "1/1/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },

  // ---- TP-Link / Ubiquiti / D-Link / FS.com / NVIDIA / Fortinet / Allied / Netgear / Zyxel / Edgecore ----
  { match: /TL-SG3428X|\bSG3428X/i, prefix: "Gi1/0/", startNumber: 1, banks: [{ count: 24, portType: "1G Copper", prefix: "Gi1/0/" }, { count: 4, portType: "10G SFP+", prefix: "Te1/0/" }] },
  { match: /TL-SG3452X|\bSG3452X/i, prefix: "Gi1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper", prefix: "Gi1/0/" }, { count: 4, portType: "10G SFP+", prefix: "Te1/0/" }] },
  { match: /TL-SX3016F|\bSX3016F/i, prefix: "Te1/0/", startNumber: 1, banks: [{ count: 16, portType: "10G SFP+" }] },
  { match: /USW-PRO-AGGREGATION/i, prefix: "Port ", startNumber: 1, banks: [{ count: 28, portType: "10G SFP+" }, { count: 4, portType: "25G SFP28" }] },
  { match: /USW-PRO-48|ES-48/i, prefix: "Port ", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /USW-PRO-24/i, prefix: "Port ", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 2, portType: "10G SFP+" }] },
  { match: /DGS-3630-52/i, prefix: "eth1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /DXS-3400-24/i, prefix: "eth1/0/", startNumber: 1, banks: [{ count: 24, portType: "10G SFP+" }] },
  { match: /S5860-20SQ/i, prefix: "Te0/", startNumber: 1, banks: [{ count: 20, portType: "10G SFP+", prefix: "Te0/" }, { count: 4, portType: "25G SFP28", prefix: "TF0/" }, { count: 2, portType: "40G QSFP+", prefix: "Fo0/" }] },
  { match: /S5850-48S6Q/i, prefix: "eth-0-", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] },
  { match: /N8560-48BC/i, prefix: "TF0/", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /MSN2700|\bSN2700\b|MSN3700|\bSN3700/i, prefix: "swp", startNumber: 1, banks: [{ count: 32, portType: "100G QSFP28" }] },
  { match: /MSN2410|\bSN2410\b/i, prefix: "swp", startNumber: 1, banks: [{ count: 48, portType: "25G SFP28" }, { count: 8, portType: "100G QSFP28" }] },
  { match: /FS-1048/i, prefix: "port", startNumber: 1, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "100G QSFP28" }] },
  { match: /FS-448/i, prefix: "port", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /x530-28/i, prefix: "port1.0.", startNumber: 1, banks: [{ count: 24, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /M4300-52/i, prefix: "1/0/", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 4, portType: "10G SFP+" }] },
  { match: /XGS2220-54/i, prefix: "Port ", startNumber: 1, banks: [{ count: 48, portType: "1G Copper" }, { count: 6, portType: "10G SFP+" }] },
  { match: /AS7726-32X/i, prefix: "Ethernet", startNumber: 0, banks: [{ count: 32, portType: "100G QSFP28" }] },
  { match: /AS5812-54X/i, prefix: "Ethernet", startNumber: 0, banks: [{ count: 48, portType: "10G SFP+" }, { count: 6, portType: "40G QSFP+" }] }
];

function detectSwitchVendorFromCatalog_(sysObjId, sysDescr, rawVendor) {
  var vendor = clean_(rawVendor);
  if (vendor) return vendor;

  var oid = clean_(sysObjId).replace(/^\.+/, "");
  var descr = clean_(sysDescr);
  var penMatch = oid.match(/^1\.3\.6\.1\.4\.1\.(\d+)\b/);
  var pen = penMatch ? penMatch[1] : "";

  // Broadcom FASTPATH (4413) & Net-SNMP (8072) are OEM-shared: check sysDescr first to identify true brand
  if (pen && pen !== "4413" && pen !== "8072" && SWITCH_VENDOR_PEN_CATALOG_[pen]) {
    return SWITCH_VENDOR_PEN_CATALOG_[pen];
  }

  if (descr) {
    for (var i = 0; i < SWITCH_SYSDESCR_VENDOR_RULES_.length; i++) {
      if (SWITCH_SYSDESCR_VENDOR_RULES_[i].pattern.test(descr)) {
        return SWITCH_SYSDESCR_VENDOR_RULES_[i].vendor;
      }
    }
  }

  if (pen === "4413") return "Ubiquiti";
  return "";
}

function extractSwitchModelFromCatalog_(sysDescr, rawModel) {
  var model = clean_(rawModel);
  if (model) return model;
  var descr = clean_(sysDescr);
  if (!descr) return "";
  for (var i = 0; i < SWITCH_MODEL_EXTRACT_PATTERNS_.length; i++) {
    var m = descr.match(SWITCH_MODEL_EXTRACT_PATTERNS_[i]);
    if (m && m[1]) {
      return m[1].replace(/[),;]+$/, "").trim();
    }
  }
  return "";
}

function lookupSwitchModelCatalog_(upperText) {
  var upper = clean_(upperText).toUpperCase();
  if (!upper) return null;
  for (var i = 0; i < SWITCH_MODEL_SPEC_CATALOG_.length; i++) {
    var entry = SWITCH_MODEL_SPEC_CATALOG_[i];
    if (entry.match.test(upper)) {
      var banks = entry.banks.map(function(b) { return Object.assign({}, b); });
      var portCount = banks.reduce(function(acc, b) { return acc + Number(b.count || 0); }, 0);
      var secondaryCount = banks.length > 1 ? (portCount - banks[0].count) : 0;
      var rateSummary = banks.map(function(b) { return b.count + "\u00d7 " + b.portType; }).join(" \u00b7 ");
      return {
        portCount: portCount,
        clientCount: portCount,
        uplinkCount: 0,
        secondaryCount: secondaryCount,
        secondaryType: banks.length > 1 ? banks[banks.length - 1].portType : banks[0].portType,
        prefix: entry.prefix || "Ethernet1/",
        startNumber: entry.startNumber !== undefined ? entry.startNumber : 1,
        portType: banks[0].portType,
        banks: banks,
        rateSummary: rateSummary,
        summary: portCount + " Port (" + rateSummary + ")"
      };
    }
  }
  return null;
}

function detectSwitchBondingFromCatalog_(upper) {
  if (/ZTE|ZXR10/.test(upper)) {
    return { prefix: "smartgroup", fullPrefix: "smartgroup", label: "smartgroup (ZTE ZXR10)", cliKind: "smartgroup", startNumber: 1, detectedFrom: "vendor" };
  }
  if (/BDCOM|BAUD DATA/.test(upper)) {
    return { prefix: "Port-aggregator", fullPrefix: "Port-aggregator", label: "Port-aggregator (BDCOM)", cliKind: "pa", startNumber: 1, detectedFrom: "vendor" };
  }
  if (/ALLIED\s*TELESIS|AT-X\d{3}|SBX\d/.test(upper)) {
    return { prefix: "sa", fullPrefix: "sa", label: "Static Aggregate / sa (Allied Telesis)", cliKind: "sa", startNumber: 1, detectedFrom: "vendor" };
  }
  if (/NOKIA|TIMETRA|7210\s*SAS|7250\s*IXR|7750\s*SR/.test(upper)) {
    return { prefix: "lag-", fullPrefix: "lag-", label: "LAG (Nokia SR OS)", cliKind: "lag", startNumber: 1, detectedFrom: "vendor" };
  }
  if (/CUMULUS|MELLANOX|NVIDIA|SN\d{4}/.test(upper)) {
    return { prefix: "bond", fullPrefix: "bond", label: "bond (NVIDIA / Cumulus)", cliKind: "bond", startNumber: 1, detectedFrom: "vendor" };
  }
  if (/BROCADE|RUCKUS|ICX\d{4}|EXTREME|X\d{3}-G\d|ALCATEL|OMNISWITCH|FORTINET|FORTISWITCH|NETGEAR|M4\d{3}|UBIQUITI|UNIFI|EDGESWITCH/.test(upper)) {
    return { prefix: "lag", fullPrefix: "lag", label: "LAG / Trunk", cliKind: "lag", startNumber: 1, detectedFrom: "vendor" };
  }
  return null;
}
