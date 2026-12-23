const net = require('net');
const tls = require('tls');
const os = require('os');

function extractEmailAddress(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/<([^>]+)>/);
  return (m ? m[1] : s).trim();
}

function parseRecipientList(toRaw) {
  return String(toRaw || '')
    .split(/[,;\s]+/)
    .map(extractEmailAddress)
    .filter(addr => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr));
}

function dotStuffBody(text) {
  return String(text || '')
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

function createLineReader(socket) {
  let buffer = '';
  const waiters = [];

  const onData = chunk => {
    buffer += chunk.toString('utf8');
    while (waiters.length > 0) {
      const idx = buffer.indexOf('\n');
      if (idx === -1) break;
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      const resolve = waiters.shift();
      resolve(line);
    }
  };
  socket.on('data', onData);

  const nextLine = () => {
    const idx = buffer.indexOf('\n');
    if (idx !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      return Promise.resolve(line);
    }
    return new Promise((resolve, reject) => {
      const onErr = err => { cleanup(); reject(err); };
      const onClose = () => { cleanup(); reject(new Error('Koneksi SMTP terputus tak terduga.')); };
      const wrapped = line => { cleanup(); resolve(line); };
      const cleanup = () => {
        socket.removeListener('error', onErr);
        socket.removeListener('close', onClose);
      };
      socket.once('error', onErr);
      socket.once('close', onClose);
      waiters.push(wrapped);
    });
  };

  return {
    readResponse: async () => {
      const lines = [];
      let code = 0;
      while (true) {
        const line = await nextLine();
        lines.push(line);
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (m) {
          code = parseInt(m[1], 10);
          if (m[2] === ' ') break;
        } else {
          break;
        }
      }
      return { code, text: lines.join('\n') };
    },
    detach: () => {
      socket.removeListener('data', onData);
    }
  };
}

/**
 * Zero-dependency lightweight SMTP client (net + tls) supporting
 * plain SMTP, STARTTLS (587), implicit TLS (465), AUTH PLAIN & AUTH LOGIN.
 */
async function sendSmtpEmail(config, mailOpts) {
  const host = String((config && config.host) || '').trim();
  if (!host) return { skipped: true, reason: 'SMTP_HOST belum dikonfigurasi.' };

  const port = Number((config && config.port) || 587);
  const secure = config && (config.secure === true || String(config.secure).toLowerCase() === 'true' || port === 465);
  const user = String((config && config.user) || '').trim();
  const pass = String((config && config.pass) || '');
  const fromHeader = String((mailOpts && mailOpts.from) || (config && config.from) || 'WizeHub CIS <noreply@localhost>').trim();
  const fromAddr = extractEmailAddress(fromHeader) || 'noreply@localhost';
  const recipients = parseRecipientList(mailOpts && mailOpts.to);
  if (!recipients.length) throw new Error('Tidak ada alamat email penerima yang valid.');

  const subject = String((mailOpts && mailOpts.subject) || '(Tanpa Subjek)').replace(/[\r\n]+/g, ' ').trim();
  const htmlBody = String((mailOpts && mailOpts.htmlBody) || '');
  const textBody = String((mailOpts && mailOpts.body) || '');
  const timeoutMs = Number((config && config.timeoutMs) || 15000);
  const ehloHost = (os.hostname() || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';

  const openSocket = () => new Promise((resolve, reject) => {
    let settled = false;
    const sock = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: config.rejectUnauthorized !== false })
      : net.connect({ host, port });
    sock.setTimeout(timeoutMs, () => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`SMTP timeout ke ${host}:${port}`));
      }
    });
    sock.once('error', err => {
      if (!settled) { settled = true; reject(err); }
    });
    sock.once(secure ? 'secureConnect' : 'connect', () => {
      if (!settled) { settled = true; resolve(sock); }
    });
  });

  let socket = await openSocket();
  let reader = createLineReader(socket);

  const sendCmd = async (cmd, expectedCodes) => {
    socket.write(cmd + '\r\n');
    const resp = await reader.readResponse();
    if (expectedCodes && !expectedCodes.includes(resp.code)) {
      throw new Error(`SMTP error (${resp.code}) saat '${cmd.split(' ')[0]}': ${resp.text}`);
    }
    return resp;
  };

  try {
    const greet = await reader.readResponse();
    if (greet.code !== 220) throw new Error(`SMTP greeting ditolak (${greet.code}): ${greet.text}`);

    let ehlo = await sendCmd(`EHLO ${ehloHost}`, [250]);

    // Upgrade via STARTTLS jika tidak menggunakan implicit TLS dan server mendukung STARTTLS
    if (!secure && /STARTTLS/i.test(ehlo.text) && config.disableStartTls !== true) {
      await sendCmd('STARTTLS', [220]);
      reader.detach();
      socket = await new Promise((resolve, reject) => {
        const tlsSock = tls.connect({
          socket,
          servername: host,
          rejectUnauthorized: config.rejectUnauthorized !== false
        });
        tlsSock.once('error', reject);
        tlsSock.once('secureConnect', () => resolve(tlsSock));
      });
      socket.setTimeout(timeoutMs);
      reader = createLineReader(socket);
      ehlo = await sendCmd(`EHLO ${ehloHost}`, [250]);
    }

    // AUTH jika SMTP_USER & SMTP_PASS diisi
    if (user && pass) {
      if (/AUTH[^\n]*PLAIN/i.test(ehlo.text)) {
        const token = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
        await sendCmd(`AUTH PLAIN ${token}`, [235]);
      } else {
        await sendCmd('AUTH LOGIN', [334]);
        await sendCmd(Buffer.from(user, 'utf8').toString('base64'), [334]);
        await sendCmd(Buffer.from(pass, 'utf8').toString('base64'), [235]);
      }
    }

    await sendCmd(`MAIL FROM:<${fromAddr}>`, [250]);
    for (const rcpt of recipients) {
      await sendCmd(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await sendCmd('DATA', [354]);

    const boundary = `----WizeHubCIS_${Date.now().toString(16)}`;
    const dateHdr = new Date().toUTCString();
    const headers = [
      `From: ${fromHeader}`,
      `To: ${recipients.join(', ')}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
      `Date: ${dateHdr}`,
      'MIME-Version: 1.0'
    ];
    let payload = '';
    if (htmlBody) {
      const plainFallback = textBody || htmlBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
      payload = [
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(plainFallback, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim(),
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(htmlBody, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim(),
        `--${boundary}--`
      ].join('\r\n');
    } else {
      headers.push('Content-Type: text/plain; charset=utf-8');
      payload = dotStuffBody(textBody);
    }

    socket.write(headers.join('\r\n') + '\r\n\r\n' + payload + '\r\n.\r\n');
    const dataResp = await reader.readResponse();
    if (dataResp.code !== 250) {
      throw new Error(`SMTP DATA ditolak (${dataResp.code}): ${dataResp.text}`);
    }
    try { await sendCmd('QUIT', [221, 250]); } catch (_e) {}
    return { success: true, sentTo: recipients, host, port };
  } finally {
    try { reader.detach(); } catch (_e) {}
    try { socket.destroy(); } catch (_e) {}
  }
}

function sendSmtpEmailFromEnv(mailOpts) {
  const host = String(process.env.SMTP_HOST || '').trim();
  if (!host) return Promise.resolve({ skipped: true, reason: 'SMTP_HOST kosong.' });
  return sendSmtpEmail({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'WizeHub CIS <noreply@localhost>',
    rejectUnauthorized: String(process.env.SMTP_TLS_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false'
  }, mailOpts);
}

module.exports = { sendSmtpEmail, sendSmtpEmailFromEnv };
