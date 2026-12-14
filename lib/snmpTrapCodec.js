/**
 * Pure Node.js ASN.1/BER SNMPv1 & SNMPv2c Trap Decoder + SNMPv2c Test Encoder.
 * Supports SEQUENCE, INTEGER, OCTET STRING, NULL, OBJECT IDENTIFIER,
 * IpAddress, Counter32, Gauge32, TimeTicks, Counter64, SNMPv1 Trap-PDU (0xA4),
 * InformRequest-PDU (0xA6), and SNMPv2-Trap-PDU (0xA7).
 */

const V1_GENERIC_NAMES = [
  'coldStart',
  'warmStart',
  'linkDown',
  'linkUp',
  'authenticationFailure',
  'egpNeighborLoss'
];

function readLength(buf, offset) {
  if (offset >= buf.length) throw new Error('ASN.1 truncated length');
  const first = buf[offset];
  if ((first & 0x80) === 0) {
    return { length: first, nextOffset: offset + 1 };
  }
  const numBytes = first & 0x7f;
  if (numBytes === 0 || numBytes > 4 || offset + 1 + numBytes > buf.length) {
    throw new Error('ASN.1 invalid indefinite or oversized length');
  }
  let len = 0;
  for (let i = 0; i < numBytes; i++) {
    len = (len << 8) | buf[offset + 1 + i];
  }
  return { length: len, nextOffset: offset + 1 + numBytes };
}

function decodeSignedInt(bytes) {
  if (!bytes.length) return 0;
  let val = (bytes[0] & 0x80) ? -1 : 0;
  for (let i = 0; i < bytes.length; i++) {
    val = (val * 256) + bytes[i];
  }
  return val;
}

function decodeUnsignedInt(bytes) {
  let val = 0;
  for (let i = 0; i < bytes.length; i++) {
    val = (val * 256) + bytes[i];
  }
  return val;
}

function decodeOid(bytes) {
  if (!bytes.length) return '';
  const first = bytes[0];
  const parts = [Math.floor(first / 40), first % 40];
  let i = 1;
  while (i < bytes.length) {
    let sub = 0;
    while (i < bytes.length) {
      const b = bytes[i++];
      sub = (sub * 128) + (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    parts.push(sub);
  }
  return parts.join('.');
}

function decodeOctetString(bytes) {
  if (!bytes.length) return '';
  let printable = true;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 9 || b === 10 || b === 13) continue;
    if (b < 32 || b > 126) {
      printable = false;
      break;
    }
  }
  if (printable) return bytes.toString('utf8');
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(':');
}

function readTlv(buf, offset) {
  if (offset >= buf.length) throw new Error('ASN.1 unexpected EOF');
  const tag = buf[offset];
  const { length, nextOffset } = readLength(buf, offset + 1);
  const endOffset = nextOffset + length;
  if (endOffset > buf.length) throw new Error('ASN.1 TLV exceeds buffer');
  const slice = buf.subarray(nextOffset, endOffset);

  const isConstructed = (tag & 0x20) !== 0;
  if (isConstructed) {
    const children = [];
    let pos = 0;
    while (pos < slice.length) {
      const child = readTlv(slice, pos);
      children.push(child);
      pos = child.relativeEnd;
    }
    return { tag, children, relativeEnd: endOffset };
  }

  let value = null;
  if (tag === 0x02) value = decodeSignedInt(slice);
  else if (tag === 0x04) value = decodeOctetString(slice);
  else if (tag === 0x05) value = null;
  else if (tag === 0x06) value = decodeOid(slice);
  else if (tag === 0x40 && slice.length === 4) value = Array.from(slice).join('.');
  else if (tag === 0x41 || tag === 0x42 || tag === 0x43 || tag === 0x46) value = decodeUnsignedInt(slice);
  else value = decodeOctetString(slice);

  return { tag, value, raw: slice, relativeEnd: endOffset };
}

function parseVarBindList(vbSeqNode) {
  const list = [];
  if (!vbSeqNode || !Array.isArray(vbSeqNode.children)) return list;
  for (const item of vbSeqNode.children) {
    if (!item || !Array.isArray(item.children) || item.children.length < 2) continue;
    const oid = String(item.children[0].value || '');
    const valNode = item.children[1];
    const value = valNode.value === undefined || valNode.value === null ? '' : String(valNode.value);
    list.push({ oid, value });
  }
  return list;
}

function decodeSnmpTrapPacket(buf, rinfo = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error('Packet SNMP terlalu pendek.');
  }
  const root = readTlv(buf, 0);
  if (root.tag !== 0x30 || !Array.isArray(root.children) || root.children.length < 3) {
    throw new Error('Root ASN.1 packet bukan SNMP MESSAGE SEQUENCE.');
  }

  const versionNum = Number(root.children[0].value);
  const community = String(root.children[1].value || '');
  const pdu = root.children[2];
  const sourceIp = String(rinfo.address || '').replace(/^::ffff:/, '');

  // SNMPv1 Trap-PDU (tag 0xA4)
  if (versionNum === 0 && pdu.tag === 0xA4) {
    const ch = pdu.children || [];
    const enterpriseOid = ch[0] ? String(ch[0].value || '') : '';
    const agentAddr = ch[1] ? String(ch[1].value || '') : '';
    const genericTrap = ch[2] ? Number(ch[2].value) : 6;
    const specificTrap = ch[3] ? Number(ch[3].value) : 0;
    const uptimeTicks = ch[4] ? Number(ch[4].value) : 0;
    const varbinds = ch[5] ? parseVarBindList(ch[5]) : [];
    const v1StdOids = [
      '1.3.6.1.6.3.1.1.5.1',
      '1.3.6.1.6.3.1.1.5.2',
      '1.3.6.1.6.3.1.1.5.3',
      '1.3.6.1.6.3.1.1.5.4',
      '1.3.6.1.6.3.1.1.5.5',
      '1.3.6.1.6.3.1.1.5.6'
    ];
    const trapOid = v1StdOids[genericTrap] || (enterpriseOid ? `${enterpriseOid}.0.${specificTrap}` : '');
    return {
      version: 'v1',
      community,
      sourceIp: sourceIp || agentAddr,
      agentAddr,
      trapOid,
      trapType: V1_GENERIC_NAMES[genericTrap] || '',
      genericTrap,
      specificTrap,
      uptimeTicks,
      varbinds
    };
  }

  // SNMPv2c SNMPv2-Trap-PDU (0xA7) or InformRequest-PDU (0xA6)
  if (versionNum === 1 && (pdu.tag === 0xA7 || pdu.tag === 0xA6)) {
    const ch = pdu.children || [];
    const varbinds = ch[3] ? parseVarBindList(ch[3]) : [];
    let trapOid = '';
    let uptimeTicks = 0;
    for (const vb of varbinds) {
      if (vb.oid === '1.3.6.1.2.1.1.3.0') uptimeTicks = Number(vb.value) || 0;
      if (vb.oid === '1.3.6.1.6.3.1.1.4.1.0') trapOid = vb.value;
    }
    return {
      version: 'v2c',
      community,
      sourceIp,
      trapOid,
      uptimeTicks,
      varbinds
    };
  }

  throw new Error(`Tipe PDU SNMP tidak didukung (version=${versionNum}, pduTag=0x${pdu.tag.toString(16)})`);
}

// ---- Minimal BER Encoder (used by tests & SNMP simulation utilities) ----
function encodeLen(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function encodeTlv(tag, payloadBuf) {
  return Buffer.concat([Buffer.from([tag]), encodeLen(payloadBuf.length), payloadBuf]);
}

function encodeInt(num, tag = 0x02) {
  let n = Number(num) || 0;
  if (n === 0) return encodeTlv(tag, Buffer.from([0]));
  const bytes = [];
  if (n > 0) {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if (bytes[0] & 0x80) bytes.unshift(0x00);
  } else {
    let abs = -n;
    while (abs > 0) {
      bytes.unshift(abs & 0xff);
      abs = Math.floor(abs / 256);
    }
  }
  return encodeTlv(tag, Buffer.from(bytes));
}

function encodeOid(oidStr) {
  const parts = String(oidStr || '').replace(/^\.+/, '').split('.').map(n => parseInt(n, 10));
  if (parts.length < 2) throw new Error('Invalid OID: ' + oidStr);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const tmp = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      tmp.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...tmp);
  }
  return encodeTlv(0x06, Buffer.from(out));
}

function encodeSnmpV2TrapPacket({
  community = 'public',
  requestId = 1,
  uptimeTicks = 12345,
  trapOid = '1.3.6.1.6.3.1.1.5.3',
  varbinds = []
}) {
  const allVbs = [
    { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: uptimeTicks },
    { oid: '1.3.6.1.6.3.1.1.4.1.0', type: 'oid', value: trapOid },
    ...varbinds
  ];
  const vbBufs = allVbs.map(vb => {
    const oidBuf = encodeOid(vb.oid);
    let valBuf;
    if (vb.type === 'oid') valBuf = encodeOid(vb.value);
    else if (vb.type === 'int') valBuf = encodeInt(vb.value, 0x02);
    else if (vb.type === 'timeticks') valBuf = encodeInt(vb.value, 0x43);
    else valBuf = encodeTlv(0x04, Buffer.from(String(vb.value || ''), 'utf8'));
    return encodeTlv(0x30, Buffer.concat([oidBuf, valBuf]));
  });
  const pduBody = Buffer.concat([
    encodeInt(requestId),
    encodeInt(0),
    encodeInt(0),
    encodeTlv(0x30, Buffer.concat(vbBufs))
  ]);
  const msgBody = Buffer.concat([
    encodeInt(1), // SNMPv2c
    encodeTlv(0x04, Buffer.from(String(community || 'public'), 'utf8')),
    encodeTlv(0xA7, pduBody) // SNMPv2-Trap-PDU
  ]);
  return encodeTlv(0x30, msgBody);
}

module.exports = {
  decodeSnmpTrapPacket,
  encodeSnmpV2TrapPacket,
  V1_GENERIC_NAMES
};
