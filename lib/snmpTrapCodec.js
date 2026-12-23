/**
 * Pure Node.js ASN.1/BER SNMPv1, SNMPv2c & SNMPv3 (RFC 3412/3414/3826/7860 USM)
 * Request/Response/Report/Trap Codec.
 *
 * Zero external dependencies — uses Node.js built-in `crypto`:
 * - Auth protocols: MD5 (12B), SHA-1 (12B), SHA-256 (24B per RFC 7860)
 * - Privacy protocols: AES-128-CFB (RFC 3826), DES-CBC (RFC 3414)
 */

const crypto = require('crypto');

const V1_GENERIC_NAMES = [
  'coldStart',
  'warmStart',
  'linkDown',
  'linkUp',
  'authenticationFailure',
  'egpNeighborLoss'
];

const USM_REPORT_OIDS = {
  '1.3.6.1.6.3.15.1.1.1.0': 'usmStatsUnsupportedSecLevels',
  '1.3.6.1.6.3.15.1.1.2.0': 'usmStatsNotInTimeWindows',
  '1.3.6.1.6.3.15.1.1.3.0': 'usmStatsUnknownUserNames',
  '1.3.6.1.6.3.15.1.1.4.0': 'usmStatsUnknownEngineIDs',
  '1.3.6.1.6.3.15.1.1.5.0': 'usmStatsWrongDigests',
  '1.3.6.1.6.3.15.1.1.6.0': 'usmStatsDecryptionErrors'
};

// Bounded Ku cache so 1 MB passwordToKey expansion runs once per (password, alg)
const KU_CACHE = new Map();
let privSaltCounter = Math.floor(Math.random() * 0x7fffffff);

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

function readTlv(buf, offset, baseOffset = 0) {
  if (offset >= buf.length) throw new Error('ASN.1 unexpected EOF');
  const tag = buf[offset];
  const { length, nextOffset } = readLength(buf, offset + 1);
  const endOffset = nextOffset + length;
  if (endOffset > buf.length) throw new Error('ASN.1 TLV exceeds buffer');
  const slice = buf.subarray(nextOffset, endOffset);
  const absValueStart = baseOffset + nextOffset;
  const absValueEnd = baseOffset + endOffset;

  const isConstructed = (tag & 0x20) !== 0;
  if (isConstructed) {
    const children = [];
    let pos = 0;
    while (pos < slice.length) {
      const child = readTlv(slice, pos, absValueStart);
      children.push(child);
      pos = child.relativeEnd;
    }
    return { tag, children, raw: slice, valueStart: absValueStart, valueEnd: absValueEnd, relativeEnd: endOffset };
  }

  let value = null;
  let exceptionTag = 0;
  if (tag === 0x80 || tag === 0x81 || tag === 0x82) {
    exceptionTag = tag;
    value = null;
  } else if (tag === 0x02) value = decodeSignedInt(slice);
  else if (tag === 0x04) value = decodeOctetString(slice);
  else if (tag === 0x05) value = null;
  else if (tag === 0x06) value = decodeOid(slice);
  else if (tag === 0x40 && slice.length === 4) value = Array.from(slice).join('.');
  else if (tag === 0x41 || tag === 0x42 || tag === 0x43 || tag === 0x46) value = decodeUnsignedInt(slice);
  else value = decodeOctetString(slice);

  return { tag, exceptionTag, value, raw: slice, valueStart: absValueStart, valueEnd: absValueEnd, relativeEnd: endOffset };
}

function parseVarBindList(vbSeqNode) {
  const list = [];
  if (!vbSeqNode || !Array.isArray(vbSeqNode.children)) return list;
  for (const item of vbSeqNode.children) {
    if (!item || !Array.isArray(item.children) || item.children.length < 2) continue;
    const oid = String(item.children[0].value || '');
    const valNode = item.children[1];
    const value = valNode.value === undefined || valNode.value === null ? '' : String(valNode.value);
    list.push({
      oid,
      value,
      raw: valNode.raw || null,
      tag: valNode.tag,
      endOfMibView: valNode.tag === 0x82,
      noSuchObject: valNode.tag === 0x80 || valNode.tag === 0x81
    });
  }
  return list;
}

// ---- Minimal BER Encoder ----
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
    let v = Math.trunc(n);
    while (v < -128) {
      bytes.unshift(v & 0xff);
      v >>= 8;
    }
    bytes.unshift(v & 0xff);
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

function encodeVarBindItem(vb) {
  const oidBuf = encodeOid(vb.oid);
  let valBuf;
  if (vb.type === 'oid') valBuf = encodeOid(vb.value);
  else if (vb.type === 'ipaddress') {
    const octets = String(vb.value || '0.0.0.0').split('.').map(x => parseInt(x, 10) & 255);
    valBuf = encodeTlv(0x40, Buffer.from(octets.length === 4 ? octets : [0, 0, 0, 0]));
  } else if (vb.type === 'int') valBuf = encodeInt(vb.value, 0x02);
  else if (vb.type === 'gauge' || vb.type === 'gauge32') valBuf = encodeInt(vb.value, 0x42);
  else if (vb.type === 'counter32') valBuf = encodeInt(vb.value, 0x41);
  else if (vb.type === 'timeticks') valBuf = encodeInt(vb.value, 0x43);
  else if (vb.type === 'endOfMibView') valBuf = encodeTlv(0x82, Buffer.alloc(0));
  else if (vb.type === 'noSuchObject') valBuf = encodeTlv(0x80, Buffer.alloc(0));
  else if (vb.type === 'null' || vb.value === null || vb.value === undefined) valBuf = Buffer.from([0x05, 0x00]);
  else if (Buffer.isBuffer(vb.value)) valBuf = encodeTlv(0x04, vb.value);
  else valBuf = encodeTlv(0x04, Buffer.from(String(vb.value), 'utf8'));
  return encodeTlv(0x30, Buffer.concat([oidBuf, valBuf]));
}

// =========================================================================
// SNMPv3 USM CRYPTO & CODEC (RFC 3412 / RFC 3414 / RFC 3826 / RFC 7860)
// =========================================================================

function getUsmAuthSpec(authProtocol) {
  const p = String(authProtocol || 'SHA').trim().toUpperCase();
  if (p === 'MD5') return { name: 'MD5', alg: 'md5', macLen: 12 };
  if (p === 'SHA256' || p === 'SHA-256') return { name: 'SHA256', alg: 'sha256', macLen: 24 };
  return { name: 'SHA', alg: 'sha1', macLen: 12 };
}

function passwordToMasterKey(password, authProtocol) {
  const passStr = String(password || '');
  if (!passStr) throw new Error('USM password tidak boleh kosong.');
  const spec = getUsmAuthSpec(authProtocol);
  const cacheKey = `${spec.alg}\0${passStr}`;
  const cached = KU_CACHE.get(cacheKey);
  if (cached) return cached;

  const passBuf = Buffer.from(passStr, 'utf8');
  const hash = crypto.createHash(spec.alg);
  const totalBytes = 1048576; // 1 MB per RFC 3414 Appendix A.2
  // Build a repeated ~64 KB block aligned cleanly to reduce hash.update calls
  const repeats = Math.max(1, Math.floor(65536 / passBuf.length));
  const chunkBuf = Buffer.allocUnsafe(repeats * passBuf.length);
  for (let i = 0; i < repeats; i++) {
    passBuf.copy(chunkBuf, i * passBuf.length);
  }
  let written = 0;
  while (written < totalBytes) {
    const remaining = totalBytes - written;
    if (remaining >= chunkBuf.length) {
      hash.update(chunkBuf);
      written += chunkBuf.length;
    } else {
      hash.update(chunkBuf.subarray(0, remaining));
      written += remaining;
    }
  }
  const ku = hash.digest();
  if (KU_CACHE.size >= 256) {
    const firstKey = KU_CACHE.keys().next().value;
    if (firstKey !== undefined) KU_CACHE.delete(firstKey);
  }
  KU_CACHE.set(cacheKey, ku);
  return ku;
}

function localizeUsmKey(password, engineIdBuf, authProtocol) {
  const spec = getUsmAuthSpec(authProtocol);
  const ku = passwordToMasterKey(password, spec.name);
  const eid = Buffer.isBuffer(engineIdBuf) ? engineIdBuf : Buffer.from(String(engineIdBuf || ''), 'hex');
  return crypto.createHash(spec.alg).update(ku).update(eid).update(ku).digest();
}

function normalizeEngineIdBuffer(engineId) {
  if (Buffer.isBuffer(engineId)) return engineId;
  const s = String(engineId || '').trim();
  if (!s) return Buffer.alloc(0);
  const cleaned = s.replace(/[:\s-]/g, '');
  if (/^[0-9a-f]+$/i.test(cleaned) && cleaned.length % 2 === 0) {
    return Buffer.from(cleaned, 'hex');
  }
  return Buffer.from(s, 'utf8');
}

function encryptScopedPdu(scopedPduBuf, { privProtocol, privPassword, authProtocol, engineIdBuf, engineBoots, engineTime, privParams }) {
  const proto = String(privProtocol || 'AES').trim().toUpperCase();
  const privKul = localizeUsmKey(privPassword, engineIdBuf, authProtocol);

  if (proto === 'DES') {
    const key = privKul.subarray(0, 8);
    const preIv = privKul.subarray(8, 16);
    let salt = Buffer.isBuffer(privParams) && privParams.length === 8 ? privParams : null;
    if (!salt) {
      salt = Buffer.alloc(8);
      salt.writeUInt32BE((Number(engineBoots) || 0) >>> 0, 0);
      privSaltCounter = (privSaltCounter + 1) >>> 0;
      salt.writeUInt32BE(privSaltCounter, 4);
    }
    const iv = Buffer.alloc(8);
    for (let i = 0; i < 8; i++) iv[i] = preIv[i] ^ salt[i];
    const padLen = (8 - (scopedPduBuf.length % 8)) % 8;
    const padded = padLen ? Buffer.concat([scopedPduBuf, Buffer.alloc(padLen, 0)]) : scopedPduBuf;
    try {
      const cipher = crypto.createCipheriv('des-cbc', key, iv);
      cipher.setAutoPadding(false);
      return { encrypted: Buffer.concat([cipher.update(padded), cipher.final()]), privParams: salt };
    } catch (_err) {
      throw new Error('OpenSSL server menonaktifkan cipher DES legacy — gunakan AES-128 pada SNMP v3 switch.');
    }
  }

  // RFC 3826 AES-128-CFB
  const key = privKul.subarray(0, 16);
  let salt = Buffer.isBuffer(privParams) && privParams.length === 8 ? privParams : null;
  if (!salt) {
    salt = crypto.randomBytes(8);
  }
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE((Number(engineBoots) || 0) >>> 0, 0);
  iv.writeUInt32BE((Number(engineTime) || 0) >>> 0, 4);
  salt.copy(iv, 8);
  const cipher = crypto.createCipheriv('aes-128-cfb', key, iv);
  return { encrypted: Buffer.concat([cipher.update(scopedPduBuf), cipher.final()]), privParams: salt };
}

function decryptScopedPdu(encBuf, { privProtocol, privPassword, authProtocol, engineIdBuf, engineBoots, engineTime, privParams }) {
  const proto = String(privProtocol || 'AES').trim().toUpperCase();
  const privKul = localizeUsmKey(privPassword, engineIdBuf, authProtocol);
  if (!Buffer.isBuffer(privParams) || privParams.length !== 8) {
    throw new Error('SNMP v3 decryptionError: msgPrivacyParameters tidak valid.');
  }

  if (proto === 'DES') {
    const key = privKul.subarray(0, 8);
    const preIv = privKul.subarray(8, 16);
    const iv = Buffer.alloc(8);
    for (let i = 0; i < 8; i++) iv[i] = preIv[i] ^ privParams[i];
    try {
      const decipher = crypto.createDecipheriv('des-cbc', key, iv);
      decipher.setAutoPadding(false);
      return Buffer.concat([decipher.update(encBuf), decipher.final()]);
    } catch (_err) {
      throw new Error('OpenSSL server menonaktifkan cipher DES legacy — gunakan AES-128 pada SNMP v3 switch.');
    }
  }

  // RFC 3826 AES-128-CFB
  const key = privKul.subarray(0, 16);
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE((Number(engineBoots) || 0) >>> 0, 0);
  iv.writeUInt32BE((Number(engineTime) || 0) >>> 0, 4);
  privParams.copy(iv, 8);
  const decipher = crypto.createDecipheriv('aes-128-cfb', key, iv);
  return Buffer.concat([decipher.update(encBuf), decipher.final()]);
}

function encodeSnmpV3Packet({
  msgId = 1,
  requestId = 1,
  pduType = 'getnext',
  oids = [],
  varbinds = null,
  errorStatus = 0,
  errorIndex = 0,
  nonRepeaters = 0,
  maxRepetitions = 15,
  engineId = Buffer.alloc(0),
  engineBoots = 0,
  engineTime = 0,
  username = '',
  securityLevel = 'noAuthNoPriv',
  authProtocol = 'SHA',
  authPassword = '',
  privProtocol = 'AES',
  privPassword = '',
  contextEngineId = null,
  contextName = '',
  reportable = null
}) {
  const tagMap = { get: 0xA0, getnext: 0xA1, response: 0xA2, getbulk: 0xA5, inform: 0xA6, trap: 0xA7, report: 0xA8 };
  const pduTag = tagMap[String(pduType || 'getnext').toLowerCase()] || 0xA1;
  const isResponseLike = pduTag === 0xA2 || pduTag === 0xA8 || pduTag === 0xA7;
  const secLow = String(securityLevel || 'noAuthNoPriv').toLowerCase();
  const useAuth = secLow === 'authnopriv' || secLow === 'authpriv';
  const usePriv = secLow === 'authpriv';
  const isReportable = reportable !== null ? !!reportable : !isResponseLike;

  const flagsByte = (useAuth ? 0x01 : 0x00) | (usePriv ? 0x02 : 0x00) | (isReportable ? 0x04 : 0x00);
  const engineIdBuf = normalizeEngineIdBuffer(engineId);
  const ctxEngineBuf = contextEngineId !== null ? normalizeEngineIdBuffer(contextEngineId) : engineIdBuf;
  const ctxNameBuf = Buffer.from(String(contextName || ''), 'utf8');

  const vbBufs = Array.isArray(varbinds)
    ? varbinds.map(encodeVarBindItem)
    : (Array.isArray(oids) ? oids : [oids]).filter(Boolean).map(oid => encodeVarBindItem({ oid, type: 'null', value: null }));

  const pduBody = Buffer.concat([
    encodeInt(requestId),
    encodeInt(pduTag === 0xA5 ? nonRepeaters : errorStatus),
    encodeInt(pduTag === 0xA5 ? maxRepetitions : errorIndex),
    encodeTlv(0x30, Buffer.concat(vbBufs))
  ]);
  const pduTlv = encodeTlv(pduTag, pduBody);
  const scopedPduBuf = encodeTlv(0x30, Buffer.concat([
    encodeTlv(0x04, ctxEngineBuf),
    encodeTlv(0x04, ctxNameBuf),
    pduTlv
  ]));

  let msgDataTlv = scopedPduBuf;
  let privParamsBuf = Buffer.alloc(0);
  if (usePriv) {
    const encRes = encryptScopedPdu(scopedPduBuf, {
      privProtocol,
      privPassword,
      authProtocol,
      engineIdBuf,
      engineBoots,
      engineTime
    });
    privParamsBuf = encRes.privParams;
    msgDataTlv = encodeTlv(0x04, encRes.encrypted);
  }

  const authSpec = useAuth ? getUsmAuthSpec(authProtocol) : null;
  const macLen = authSpec ? authSpec.macLen : 0;

  const verTlv = encodeInt(3);
  const globalDataTlv = encodeTlv(0x30, Buffer.concat([
    encodeInt(msgId),
    encodeInt(65507),
    encodeTlv(0x04, Buffer.from([flagsByte])),
    encodeInt(3) // USM security model
  ]));

  const engineIdTlv = encodeTlv(0x04, engineIdBuf);
  const bootsTlv = encodeInt(engineBoots);
  const timeTlv = encodeInt(engineTime);
  const userTlv = encodeTlv(0x04, Buffer.from(String(username || ''), 'utf8'));
  const authParamTlv = encodeTlv(0x04, Buffer.alloc(macLen, 0));
  const privParamTlv = encodeTlv(0x04, privParamsBuf);

  const usmBody = Buffer.concat([engineIdTlv, bootsTlv, timeTlv, userTlv, authParamTlv, privParamTlv]);
  const usmSeq = encodeTlv(0x30, usmBody);
  const secParamOctetTlv = encodeTlv(0x04, usmSeq);

  const msgBody = Buffer.concat([verTlv, globalDataTlv, secParamOctetTlv, msgDataTlv]);
  const fullPacket = encodeTlv(0x30, msgBody);

  if (useAuth) {
    const rootHeaderLen = 1 + encodeLen(msgBody.length).length;
    const secParamHeaderLen = 1 + encodeLen(usmSeq.length).length;
    const usmSeqHeaderLen = 1 + encodeLen(usmBody.length).length;
    const usmPrefixLen = engineIdTlv.length + bootsTlv.length + timeTlv.length + userTlv.length;
    const authTlvHeaderLen = 1 + encodeLen(macLen).length;
    const authMacOffset = rootHeaderLen + verTlv.length + globalDataTlv.length +
      secParamHeaderLen + usmSeqHeaderLen + usmPrefixLen + authTlvHeaderLen;
    const authKul = localizeUsmKey(authPassword, engineIdBuf, authSpec.name);
    const mac = crypto.createHmac(authSpec.alg, authKul).update(fullPacket).digest().subarray(0, macLen);
    mac.copy(fullPacket, authMacOffset);
  }

  return fullPacket;
}

function encodeSnmpV3DiscoveryPacket({ msgId = 1, requestId = 1 } = {}) {
  return encodeSnmpV3Packet({
    msgId,
    requestId,
    pduType: 'get',
    oids: [],
    engineId: Buffer.alloc(0),
    engineBoots: 0,
    engineTime: 0,
    username: '',
    securityLevel: 'noAuthNoPriv',
    reportable: true
  });
}

function peekSnmpV3Header(buf) {
  const root = readTlv(buf, 0, 0);
  if (root.tag !== 0x30 || !Array.isArray(root.children) || root.children.length < 4) {
    throw new Error('Packet SNMPv3 tidak valid.');
  }
  const versionNum = Number(root.children[0].value);
  if (versionNum !== 3) throw new Error('Bukan packet SNMPv3.');
  const gCh = (root.children[1] && root.children[1].children) || [];
  const msgId = gCh[0] ? Number(gCh[0].value) : 0;
  const flagsByte = (gCh[2] && gCh[2].raw && gCh[2].raw.length) ? gCh[2].raw[0] : 0;
  const secOctetNode = root.children[2];
  const secRaw = secOctetNode.raw || Buffer.alloc(0);
  const usmRoot = readTlv(secRaw, 0, secOctetNode.valueStart);
  const uCh = usmRoot.children || [];
  const engineIdBuf = (uCh[0] && uCh[0].raw) ? Buffer.from(uCh[0].raw) : Buffer.alloc(0);
  const engineBoots = uCh[1] ? Number(uCh[1].value) : 0;
  const engineTime = uCh[2] ? Number(uCh[2].value) : 0;
  const username = (uCh[3] && uCh[3].raw) ? uCh[3].raw.toString('utf8') : '';
  return {
    versionNum: 3,
    msgId,
    authFlag: (flagsByte & 0x01) !== 0,
    privFlag: (flagsByte & 0x02) !== 0,
    reportableFlag: (flagsByte & 0x04) !== 0,
    engineId: engineIdBuf,
    engineIdHex: engineIdBuf.toString('hex'),
    engineBoots,
    engineTime,
    username
  };
}

function decodeSnmpV3Packet(buf, v3Credentials = null) {
  const root = readTlv(buf, 0, 0);
  if (root.tag !== 0x30 || !Array.isArray(root.children) || root.children.length < 4) {
    throw new Error('Packet SNMPv3 tidak valid.');
  }
  const versionNum = Number(root.children[0].value);
  if (versionNum !== 3) throw new Error('Bukan packet SNMPv3.');

  const globalNode = root.children[1];
  const gCh = globalNode.children || [];
  const msgId = gCh[0] ? Number(gCh[0].value) : 0;
  const msgMaxSize = gCh[1] ? Number(gCh[1].value) : 65507;
  const flagsByte = (gCh[2] && gCh[2].raw && gCh[2].raw.length) ? gCh[2].raw[0] : 0;
  const authFlag = (flagsByte & 0x01) !== 0;
  const privFlag = (flagsByte & 0x02) !== 0;
  const reportableFlag = (flagsByte & 0x04) !== 0;
  const securityModel = gCh[3] ? Number(gCh[3].value) : 3;

  const secOctetNode = root.children[2];
  const secRaw = secOctetNode.raw || Buffer.alloc(0);
  const usmRoot = readTlv(secRaw, 0, secOctetNode.valueStart);
  const uCh = usmRoot.children || [];
  const engineIdBuf = (uCh[0] && uCh[0].raw) ? Buffer.from(uCh[0].raw) : Buffer.alloc(0);
  const engineBoots = uCh[1] ? Number(uCh[1].value) : 0;
  const engineTime = uCh[2] ? Number(uCh[2].value) : 0;
  const username = (uCh[3] && uCh[3].raw) ? uCh[3].raw.toString('utf8') : '';
  const authParamNode = uCh[4] || null;
  const authParamsBuf = (authParamNode && authParamNode.raw) ? Buffer.from(authParamNode.raw) : Buffer.alloc(0);
  const privParamsBuf = (uCh[5] && uCh[5].raw) ? Buffer.from(uCh[5].raw) : Buffer.alloc(0);

  // Verify HMAC authentication if authFlag is set and credentials are supplied
  let authenticated = !authFlag;
  if (authFlag && v3Credentials && v3Credentials.authPassword) {
    const authSpec = getUsmAuthSpec(v3Credentials.authProtocol);
    if (authParamsBuf.length !== authSpec.macLen) {
      throw new Error(`SNMP v3 wrongDigest: panjang HMAC tidak cocok (${authParamsBuf.length} vs ${authSpec.macLen}).`);
    }
    const zeroedCopy = Buffer.from(buf);
    zeroedCopy.fill(0, authParamNode.valueStart, authParamNode.valueEnd);
    const authKul = localizeUsmKey(v3Credentials.authPassword, engineIdBuf, authSpec.name);
    const expectedMac = crypto.createHmac(authSpec.alg, authKul).update(zeroedCopy).digest().subarray(0, authSpec.macLen);
    if (!crypto.timingSafeEqual(expectedMac, authParamsBuf)) {
      throw new Error('SNMP v3 wrongDigest: HMAC autentikasi gagal (periksa Auth Protocol / Auth Password).');
    }
    authenticated = true;
  }

  const msgDataNode = root.children[3];
  let scopedPduNode = null;
  if (privFlag) {
    if (msgDataNode.tag !== 0x04) {
      throw new Error('SNMP v3 decryptionError: encryptedPDU bukan OCTET STRING.');
    }
    if (!v3Credentials || !v3Credentials.privPassword) {
      throw new Error('SNMP v3 decryptionError: Privacy Password diperlukan untuk mendekripsi paket.');
    }
    const decrypted = decryptScopedPdu(msgDataNode.raw || Buffer.alloc(0), {
      privProtocol: v3Credentials.privProtocol,
      privPassword: v3Credentials.privPassword,
      authProtocol: v3Credentials.authProtocol,
      engineIdBuf,
      engineBoots,
      engineTime,
      privParams: privParamsBuf
    });
    try {
      scopedPduNode = readTlv(decrypted, 0, 0);
    } catch (_decErr) {
      throw new Error('SNMP v3 decryptionError: gagal mendekripsi ScopedPDU (periksa Privacy Protocol / Privacy Password).');
    }
  } else {
    scopedPduNode = msgDataNode;
  }

  if (!scopedPduNode || scopedPduNode.tag !== 0x30 || !Array.isArray(scopedPduNode.children) || scopedPduNode.children.length < 3) {
    throw new Error('SNMP v3 decryptionError: struktur ScopedPDU tidak valid.');
  }
  const sCh = scopedPduNode.children;
  const contextEngineIdBuf = (sCh[0] && sCh[0].raw) ? Buffer.from(sCh[0].raw) : Buffer.alloc(0);
  const contextName = (sCh[1] && sCh[1].raw) ? sCh[1].raw.toString('utf8') : '';
  const pdu = sCh[2];
  const pCh = pdu.children || [];
  const varbinds = pCh[3] ? parseVarBindList(pCh[3]) : [];

  const isReport = pdu.tag === 0xA8;
  let reportOid = '';
  let reportReason = '';
  if (isReport && varbinds.length) {
    reportOid = varbinds[0].oid || '';
    reportReason = USM_REPORT_OIDS[reportOid] || reportOid;
  }

  return {
    versionNum: 3,
    msgId,
    msgMaxSize,
    authFlag,
    privFlag,
    reportableFlag,
    securityModel,
    authenticated,
    engineId: engineIdBuf,
    engineIdHex: engineIdBuf.toString('hex'),
    engineBoots,
    engineTime,
    username,
    contextEngineId: contextEngineIdBuf,
    contextName,
    pduTag: pdu.tag,
    isReport,
    reportOid,
    reportReason,
    requestId: pCh[0] ? Number(pCh[0].value) : 0,
    errorStatus: pCh[1] ? Number(pCh[1].value) : 0,
    errorIndex: pCh[2] ? Number(pCh[2].value) : 0,
    varbinds
  };
}

// =========================================================================
// UNIFIED TRAP & PDU DECODERS (SNMPv1 / SNMPv2c / SNMPv3)
// =========================================================================

function decodeSnmpTrapPacket(buf, rinfo = {}, v3CredentialsResolver = null) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error('Packet SNMP terlalu pendek.');
  }
  const root = readTlv(buf, 0);
  if (root.tag !== 0x30 || !Array.isArray(root.children) || root.children.length < 3) {
    throw new Error('Root ASN.1 packet bukan SNMP MESSAGE SEQUENCE.');
  }

  const versionNum = Number(root.children[0].value);
  const sourceIp = String(rinfo.address || '').replace(/^::ffff:/, '');

  // SNMPv3 Trap-PDU (0xA7) or InformRequest-PDU (0xA6)
  if (versionNum === 3) {
    let creds = null;
    if (typeof v3CredentialsResolver === 'function') {
      let peekUser = '';
      try { peekUser = peekSnmpV3Header(buf).username; } catch (_e) {}
      creds = v3CredentialsResolver({ sourceIp, username: peekUser }) || null;
    } else if (v3CredentialsResolver && typeof v3CredentialsResolver === 'object') {
      creds = v3CredentialsResolver;
    }
    const v3 = decodeSnmpV3Packet(buf, creds);
    if (v3.pduTag !== 0xA7 && v3.pduTag !== 0xA6) {
      throw new Error(`Tipe PDU SNMPv3 bukan Trap/Inform (pduTag=0x${v3.pduTag.toString(16)})`);
    }
    let trapOid = '';
    let uptimeTicks = 0;
    for (const vb of v3.varbinds) {
      if (vb.oid === '1.3.6.1.2.1.1.3.0') uptimeTicks = Number(vb.value) || 0;
      if (vb.oid === '1.3.6.1.6.3.1.1.4.1.0') trapOid = vb.value;
    }
    return {
      version: 'v3',
      community: v3.username,
      username: v3.username,
      engineIdHex: v3.engineIdHex,
      sourceIp,
      trapOid,
      uptimeTicks,
      varbinds: v3.varbinds
    };
  }

  const community = String(root.children[1].value || '');
  const pdu = root.children[2];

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

function encodeSnmpRequestPacket({
  version = 1,
  community = 'public',
  requestId = 1,
  pduType = 'getnext',
  oids = [],
  nonRepeaters = 0,
  maxRepetitions = 15
}) {
  const tagMap = { get: 0xA0, getnext: 0xA1, getbulk: 0xA5 };
  const pduTag = tagMap[String(pduType || 'getnext').toLowerCase()] || 0xA1;
  const vbBufs = (Array.isArray(oids) ? oids : [oids])
    .filter(Boolean)
    .map(oid => encodeVarBindItem({ oid, type: 'null', value: null }));
  const pduBody = Buffer.concat([
    encodeInt(requestId),
    encodeInt(pduTag === 0xA5 ? nonRepeaters : 0),
    encodeInt(pduTag === 0xA5 ? maxRepetitions : 0),
    encodeTlv(0x30, Buffer.concat(vbBufs))
  ]);
  const msgBody = Buffer.concat([
    encodeInt(version),
    encodeTlv(0x04, Buffer.from(String(community || 'public'), 'utf8')),
    encodeTlv(pduTag, pduBody)
  ]);
  return encodeTlv(0x30, msgBody);
}

function encodeSnmpResponsePacket({
  version = 1,
  community = 'public',
  requestId = 1,
  errorStatus = 0,
  errorIndex = 0,
  varbinds = []
}) {
  const vbBufs = (varbinds || []).map(encodeVarBindItem);
  const pduBody = Buffer.concat([
    encodeInt(requestId),
    encodeInt(errorStatus),
    encodeInt(errorIndex),
    encodeTlv(0x30, Buffer.concat(vbBufs))
  ]);
  const msgBody = Buffer.concat([
    encodeInt(version),
    encodeTlv(0x04, Buffer.from(String(community || 'public'), 'utf8')),
    encodeTlv(0xA2, pduBody)
  ]);
  return encodeTlv(0x30, msgBody);
}

function decodeSnmpPduPacket(buf, v3Credentials = null) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error('Packet SNMP terlalu pendek.');
  }
  const root = readTlv(buf, 0);
  if (root.tag !== 0x30 || !Array.isArray(root.children) || root.children.length < 3) {
    throw new Error('Root ASN.1 packet bukan SNMP MESSAGE SEQUENCE.');
  }
  const versionNum = Number(root.children[0].value);
  if (versionNum === 3) {
    return decodeSnmpV3Packet(buf, v3Credentials);
  }
  const community = String(root.children[1].value || '');
  const pdu = root.children[2];
  const ch = pdu.children || [];
  return {
    versionNum,
    community,
    pduTag: pdu.tag,
    requestId: ch[0] ? Number(ch[0].value) : 0,
    errorStatus: ch[1] ? Number(ch[1].value) : 0,
    errorIndex: ch[2] ? Number(ch[2].value) : 0,
    varbinds: ch[3] ? parseVarBindList(ch[3]) : []
  };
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
  const vbBufs = allVbs.map(encodeVarBindItem);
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
  decodeSnmpPduPacket,
  encodeSnmpRequestPacket,
  encodeSnmpResponsePacket,
  encodeSnmpV2TrapPacket,
  encodeSnmpV3Packet,
  encodeSnmpV3DiscoveryPacket,
  peekSnmpV3Header,
  decodeSnmpV3Packet,
  passwordToMasterKey,
  localizeUsmKey,
  getUsmAuthSpec,
  V1_GENERIC_NAMES,
  USM_REPORT_OIDS
};
