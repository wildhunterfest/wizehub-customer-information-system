/**
 * Zero-Dependency Real-Time Server-Sent Events (SSE) Event Bus
 * Broadcasts live NOC SNMP events, traps, and targeted session revocations
 * to authenticated browser clients without requiring WebSocket/npm dependencies.
 */

class LiveEventBus {
  constructor(opts = {}) {
    this.maxClients = Math.max(10, Number(opts.maxClients || process.env.SSE_MAX_CLIENTS || 100));
    this.heartbeatMs = Math.max(5000, Number(opts.heartbeatMs || process.env.SSE_HEARTBEAT_MS || 25000));
    this.clients = new Map(); // clientId -> { id, res, userId, email, sessionId, connectedAt }
    this._nextId = 1;
    this._heartbeatTimer = null;
    this.totalEmitted = 0;
  }

  _ensureHeartbeat() {
    if (this._heartbeatTimer) return;
    this._heartbeatTimer = setInterval(() => {
      if (this.clients.size === 0) return;
      const line = `: ping ${Date.now()}\n\n`;
      for (const [id, client] of Array.from(this.clients.entries())) {
        try {
          if (client.res.writableEnded || client.res.destroyed) {
            this.clients.delete(id);
            continue;
          }
          client.res.write(line);
        } catch (_e) {
          this.clients.delete(id);
        }
      }
    }, this.heartbeatMs);
    if (typeof this._heartbeatTimer.unref === 'function') {
      this._heartbeatTimer.unref();
    }
  }

  addClient(req, res, sessionInfo = {}) {
    // Evict oldest client if at capacity
    while (this.clients.size >= this.maxClients) {
      const oldestKey = this.clients.keys().next().value;
      const oldest = this.clients.get(oldestKey);
      this.clients.delete(oldestKey);
      if (oldest && oldest.res && !oldest.res.writableEnded) {
        try { oldest.res.end(); } catch (_e) {}
      }
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const id = 'sse_' + (this._nextId++);
    const nowIso = new Date().toISOString();
    const client = {
      id,
      res,
      userId: String(sessionInfo.userId || '').trim(),
      email: String(sessionInfo.email || '').trim(),
      sessionId: String(sessionInfo.sessionId || '').trim(),
      connectedAt: nowIso
    };
    this.clients.set(id, client);
    this._ensureHeartbeat();

    const cleanup = () => {
      this.clients.delete(id);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    this._writeToClient(client, 'connected', {
      clientId: id,
      sessionId: client.sessionId,
      connectedAt: nowIso,
      serverTime: nowIso
    });
    return id;
  }

  _writeToClient(client, eventName, payload) {
    if (!client || !client.res || client.res.writableEnded || client.res.destroyed) {
      if (client) this.clients.delete(client.id);
      return false;
    }
    try {
      const safeName = String(eventName || 'message').replace(/[^A-Za-z0-9_.-]/g, '');
      const dataStr = JSON.stringify(payload || {});
      client.res.write(`event: ${safeName}\ndata: ${dataStr}\n\n`);
      return true;
    } catch (_e) {
      this.clients.delete(client.id);
      return false;
    }
  }

  broadcast(eventName, payload, filter = null) {
    let delivered = 0;
    const f = filter && typeof filter === 'object' ? filter : null;
    for (const [, client] of Array.from(this.clients.entries())) {
      if (f) {
        if (f.sessionId && client.sessionId !== String(f.sessionId)) continue;
        if (f.userId && client.userId !== String(f.userId)) continue;
      }
      if (this._writeToClient(client, eventName, payload)) {
        delivered++;
      }
    }
    if (delivered > 0) this.totalEmitted += delivered;
    return delivered;
  }

  emitSessionRevoked(sessionIds, reason = '') {
    const list = Array.isArray(sessionIds) ? sessionIds : (sessionIds ? [sessionIds] : []);
    let delivered = 0;
    const nowIso = new Date().toISOString();
    for (const rawSid of list) {
      const sid = String(rawSid || '').trim();
      if (!sid) continue;
      delivered += this.broadcast('session_revoked', {
        sessionId: sid,
        reason: String(reason || 'revoked'),
        timestamp: nowIso
      }, { sessionId: sid });
    }
    return delivered;
  }

  emitUserSessionsRevoked(userId, activeSessionIdsSet = null, reason = '') {
    const uid = String(userId || '').trim();
    if (!uid) return 0;
    let delivered = 0;
    const nowIso = new Date().toISOString();
    for (const [, client] of Array.from(this.clients.entries())) {
      if (client.userId !== uid) continue;
      if (activeSessionIdsSet && client.sessionId && activeSessionIdsSet.has(client.sessionId)) continue;
      if (this._writeToClient(client, 'session_revoked', {
        sessionId: client.sessionId,
        userId: uid,
        reason: String(reason || 'security_revoked'),
        timestamp: nowIso
      })) {
        delivered++;
      }
    }
    if (delivered > 0) this.totalEmitted += delivered;
    return delivered;
  }

  getStatus() {
    return {
      enabled: true,
      clients: this.clients.size,
      maxClients: this.maxClients,
      totalEmitted: this.totalEmitted
    };
  }

  closeAll() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    for (const [, client] of Array.from(this.clients.entries())) {
      try {
        if (client.res && !client.res.writableEnded) client.res.end();
      } catch (_e) {}
    }
    this.clients.clear();
  }
}

module.exports = { LiveEventBus };
