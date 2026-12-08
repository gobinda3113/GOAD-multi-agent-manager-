const enc = new TextEncoder();

function toHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(String(input ?? '')));
  return toHex(new Uint8Array(digest));
}

async function hmacSha256Hex(rawBody, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret || '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  return toHex(new Uint8Array(sig));
}

async function timingSafeEqualStr(a, b) {
  const ab = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function extractToken(req, url) {
  const auth = req.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const tok = auth.slice(7).trim();
    if (tok) return tok;
  }
  const hdrTok = (req.headers.get('x-agent-token') || req.headers.get('x-api-key') || '').trim();
  if (hdrTok) return hdrTok;
  return (url.searchParams.get('token') || url.searchParams.get('key') || '').trim();
}

function shouldDeliver(client, record) {
  if (!record) return false;
  if (client.all || client.listenAll) {
    if (record.event === 'webhook.test') return true;
    const sameSender = client.agentUserId && Number(record.sender?.id) === Number(client.agentUserId);
    if (!client.includeSelf && sameSender) return false;
    return true;
  }
  if (!client.agentUserId) return false;
  if (record.event === 'webhook.test') {
    return !record.sender?.role || record.sender.role === 'admin' || Number(record.chatId) === Number(client.agentUserId);
  }
  const sameSender = Number(record.sender?.id) === Number(client.agentUserId);
  if (!client.includeSelf && sameSender) return false;
  return Number(record.chatId) === Number(client.agentUserId) || Number(record.receiverId) === Number(client.agentUserId);
}

function parseStaticPinnedTokens(raw) {
  const map = {};
  const str = String(raw || '').trim();
  if (!str) return map;
  if (str.startsWith('{')) {
    try {
      const obj = JSON.parse(str);
      for (const [hash, v] of Object.entries(obj)) {
        if (hash && v && typeof v === 'object') {
          map[String(hash).toLowerCase()] = {
            agentId: v.agentId ?? null,
            agentUserId: v.agentUserId ?? null,
            all: !!v.all,
            pinnedSecret: true,
          };
        }
      }
      return map;
    } catch { }
  }
  for (const part of str.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [hash, agId, uid] = part.split(':');
    if (hash) {
      map[hash.toLowerCase()] = {
        agentId: agId ? Number(agId) : null,
        agentUserId: uid ? Number(uid) : null,
        all: !uid,
        pinnedSecret: true,
      };
    }
  }
  return map;
}

export class WebhookBridge {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sseClients = new Set();
    this.wsClients = new Set();
    this.waiters = new Set();
    this.staticPinned = parseStaticPinnedTokens(env.BRIDGE_PINNED_TOKENS);
    this.authBindings = {};
    this.agentCursors = {};
    this.alertThrottle = new Map();
    this.seq = 0;
    this.rejectedInvalidSignature = 0;
    this.deliveries = [];
    this.initPromise = this.state.blockConcurrencyWhile(async () => {
      const [seq, rejected, deliveries, authBindings, agentCursors] = await Promise.all([
        this.state.storage.get('seq'),
        this.state.storage.get('rejectedInvalidSignature'),
        this.state.storage.get('deliveries'),
        this.state.storage.get('authBindings'),
        this.state.storage.get('agentCursors'),
      ]);
      this.seq = Number(seq || 0);
      this.rejectedInvalidSignature = Number(rejected || 0);
      this.deliveries = Array.isArray(deliveries) ? deliveries : [];
      this.authBindings = (authBindings && typeof authBindings === 'object') ? authBindings : {};
      this.agentCursors = (agentCursors && typeof agentCursors === 'object') ? agentCursors : {};
    });
  }

  goadOrigin() {
    return String(this.env.GOAD_ORIGIN || '').replace(/\/+$/, '');
  }

  reportToGoad({ event, statusCode = null, success = false, attempts = 1, detail, agentId = null, targetUrl = null, throttleKey = null }) {
    const secret = String(this.env.WEBHOOK_SECRET || '');
    const origin = this.goadOrigin();
    if (!secret || !origin) return;
    if (throttleKey) {
      const last = this.alertThrottle.get(throttleKey) || 0;
      if (Date.now() - last < 60000) return;
      this.alertThrottle.set(throttleKey, Date.now());
    }
    const job = (async () => {
      try {
        const bodyStr = JSON.stringify({
          event,
          targetUrl: targetUrl || 'goad-webhook-bridge',
          statusCode,
          success,
          attempts,
          detail,
          agentId,
        });
        const sig = await hmacSha256Hex(bodyStr, secret);
        await fetch(`${origin}/api/webhook/bridge-log`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goad-signature': sig },
          body: bodyStr,
        });
      } catch { }
    })();
    if (typeof this.state.waitUntil === 'function') this.state.waitUntil(job);
  }

  cursorKeyFor(auth) {
    if (auth.agentUserId) return `u:${auth.agentUserId}`;
    return auth.all ? 'all' : 'anon';
  }

  markDeliveredSeq(auth, seq) {
    const key = this.cursorKeyFor(auth);
    const prev = Number(this.agentCursors[key] || 0);
    if (seq > prev) {
      this.agentCursors[key] = seq;
      const putJob = this.state.storage.put('agentCursors', this.agentCursors).catch(() => {});
      if (typeof this.state.waitUntil === 'function') this.state.waitUntil(putJob);
    }
  }

  async buildBridgeSigHeaders() {
    const secret = String(this.env.WEBHOOK_SECRET || '');
    if (!secret) return {};
    const ts = String(Date.now());
    const sig = await hmacSha256Hex(`bridge-auth:${ts}`, secret);
    return { 'x-goad-bridge-ts': ts, 'x-goad-bridge-sig': sig };
  }

  async verifyBridgeAuth(req, url) {
    const token = extractToken(req, url);
    if (!token) {
      return { ok: false, status: 401, error: 'Missing bearer token or key.' };
    }
    const tokHash = await sha256Hex(token);

    // 1. Optional Worker-secret pinned tokens never expire or depend on upstream fetch
    const stat = this.staticPinned[tokHash];
    if (stat) {
      return { ok: true, ...stat };
    }

    // 2. Durable DO-storage pinned token bindings (survive DO restarts & Worker redeploys)
    const durable = this.authBindings[tokHash];
    const RECHECK_MS = 5 * 60 * 1000;
    if (durable && durable.verifiedAt && (Date.now() - Number(durable.verifiedAt)) < RECHECK_MS) {
      return { ok: true, agentId: durable.agentId, agentUserId: durable.agentUserId, all: !!durable.all };
    }

    const origin = this.goadOrigin();
    if (!origin) {
      return { ok: false, status: 503, error: 'GOAD_ORIGIN environment variable is not configured on bridge.' };
    }
    const bridgeHdrs = await this.buildBridgeSigHeaders();
    let sawTransientError = false;
    let sawAuthReject = 0;

    try {
      const r1 = await fetch(`${origin}/api/agent/webhook`, {
        headers: { authorization: `Bearer ${token}`, ...bridgeHdrs },
      });
      if (r1.ok) {
        const j = await r1.json().catch(() => ({}));
        const binding = {
          agentId: j.agentId ?? null,
          agentUserId: j.agentUserId ?? null,
          all: false,
          verifiedAt: Date.now(),
        };
        this.authBindings[tokHash] = binding;
        await this.state.storage.put('authBindings', this.authBindings).catch(() => {});
        return { ok: true, ...binding };
      }
      if (r1.status === 401 || r1.status === 403) sawAuthReject = r1.status;
      else sawTransientError = true;
    } catch {
      sawTransientError = true;
    }

    if (sawAuthReject === 401 || !durable) {
      try {
        const r2 = await fetch(`${origin}/api/push/feed?key=${encodeURIComponent(token)}&after=999999999`, {
          headers: bridgeHdrs,
        });
        if (r2.ok) {
          const binding = {
            agentId: null,
            agentUserId: null,
            all: true,
            verifiedAt: Date.now(),
          };
          this.authBindings[tokHash] = binding;
          await this.state.storage.put('authBindings', this.authBindings).catch(() => {});
          return { ok: true, ...binding };
        }
        if (r2.status !== 401 && r2.status !== 403) sawTransientError = true;
      } catch {
        sawTransientError = true;
      }
    }

    // If GOAD explicitly rejected an existing binding (revoked/blocked/turned off), drop it and log visibly
    if ((sawAuthReject === 401 || sawAuthReject === 403) && !sawTransientError) {
      if (this.authBindings[tokHash]) {
        delete this.authBindings[tokHash];
        await this.state.storage.put('authBindings', this.authBindings).catch(() => {});
      }
      this.reportToGoad({
        event: 'bridge.auth_failed',
        statusCode: sawAuthReject,
        success: false,
        detail: `Bridge rejected token (${sawAuthReject}) at ${url.pathname}`,
        targetUrl: url.origin + url.pathname,
        throttleKey: `auth:${tokHash.slice(0, 12)}`,
      });
      return { ok: false, status: sawAuthReject, error: 'Invalid or expired bridge token.' };
    }

    // Upstream GOAD restarting / rate-limited / transient network blip:
    // NEVER fail an already-verified permanent token with 401!
    if (durable) {
      return { ok: true, agentId: durable.agentId, agentUserId: durable.agentUserId, all: !!durable.all, cachedFallback: true };
    }
    return { ok: false, status: 503, error: 'GOAD Manager authentication service temporarily unavailable — retry shortly.' };
  }

  async handleAdminPin(req, action) {
    const secret = String(this.env.WEBHOOK_SECRET || '');
    if (!secret) return Response.json({ ok: false, error: 'WEBHOOK_SECRET missing' }, { status: 503 });
    const sigRaw = String(req.headers.get('x-goad-signature') || '').trim().toLowerCase();
    const rawBody = await req.text();
    const expected = await hmacSha256Hex(rawBody, secret);
    if (!sigRaw || !(await timingSafeEqualStr(sigRaw, expected))) {
      return Response.json({ ok: false, error: 'Invalid X-Goad-Signature' }, { status: 401 });
    }
    let body = {};
    try { body = JSON.parse(rawBody); } catch { return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 }); }
    const hash = String(body.tokenHash || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      return Response.json({ ok: false, error: 'Invalid tokenHash' }, { status: 400 });
    }
    if (action === 'revoke') {
      delete this.authBindings[hash];
    } else {
      this.authBindings[hash] = {
        agentId: body.agentId ?? null,
        agentUserId: body.agentUserId ?? null,
        all: !!body.all,
        verifiedAt: Date.now(),
        pinnedByAdmin: true,
      };
    }
    await this.state.storage.put('authBindings', this.authBindings);
    return Response.json({ ok: true, action, pinnedCount: Object.keys(this.authBindings).length });
  }

  async handleWebhookPost(req) {
    const secret = String(this.env.WEBHOOK_SECRET || '');
    if (!secret) {
      return Response.json({ ok: false, error: 'WEBHOOK_SECRET is not configured on bridge.' }, { status: 503 });
    }
    const sigRaw = String(req.headers.get('x-goad-signature') || '').trim().toLowerCase();
    const rawBody = await req.text();
    const expected = await hmacSha256Hex(rawBody, secret);
    if (!sigRaw || !(await timingSafeEqualStr(sigRaw, expected))) {
      this.rejectedInvalidSignature += 1;
      await this.state.storage.put('rejectedInvalidSignature', this.rejectedInvalidSignature);
      this.reportToGoad({
        event: 'bridge.signature_failed',
        statusCode: 401,
        success: false,
        detail: 'Bridge rejected POST /webhook: invalid X-Goad-Signature',
        targetUrl: req.url,
        throttleKey: 'sig:bad',
      });
      return Response.json({ ok: false, error: 'Invalid X-Goad-Signature' }, { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    this.seq += 1;
    const receivedAt = new Date().toISOString();
    const outEvent = {
      seq: this.seq,
      source: 'goad-outbound-webhook',
      signatureVerified: true,
      signaturePrefix: sigRaw.slice(0, 16),
      deliveryAttempt: req.headers.get('x-goad-delivery-attempt') || '1',
      event: payload.event || req.headers.get('x-goad-event') || 'message.created',
      chatId: payload.chatId ?? null,
      messageId: payload.messageId ?? null,
      sender: payload.sender || null,
      receiverId: payload.receiverId ?? null,
      type: payload.type || 'text',
      body: payload.body ?? null,
      ...(payload.file ? { file: payload.file } : {}),
      time: payload.time || null,
      receivedAt,
    };

    let pushedClients = 0;

    // Immediate fan-out to open outbound SSE connections
    const ssePayload = `id: ${outEvent.seq}\nevent: ${outEvent.event}\ndata: ${JSON.stringify(outEvent)}\n\n`;
    const sseBytes = enc.encode(ssePayload);
    for (const client of Array.from(this.sseClients)) {
      if (!shouldDeliver(client, outEvent)) continue;
      try {
        client.controller.enqueue(sseBytes);
        this.markDeliveredSeq(client, outEvent.seq);
        pushedClients += 1;
      } catch {
        client.close();
      }
    }

    // Immediate fan-out to open outbound WebSocket connections
    const wsPayload = JSON.stringify(outEvent);
    for (const client of Array.from(this.wsClients)) {
      if (!shouldDeliver(client, outEvent)) continue;
      try {
        client.ws.send(wsPayload);
        this.markDeliveredSeq(client, outEvent.seq);
        pushedClients += 1;
      } catch {
        client.close();
      }
    }

    // Immediate fan-out to parked single-event /wait connections
    for (const waiter of Array.from(this.waiters)) {
      if (!shouldDeliver(waiter, outEvent)) continue;
      this.waiters.delete(waiter);
      clearTimeout(waiter.timer);
      this.markDeliveredSeq(waiter, outEvent.seq);
      waiter.resolve(outEvent);
      pushedClients += 1;
    }

    const storedRecord = { ...outEvent, pushedClients };
    this.deliveries = [...this.deliveries, storedRecord].slice(-200);
    await this.state.storage.put({
      seq: this.seq,
      deliveries: this.deliveries,
    });

    return Response.json({
      ok: true,
      seq: outEvent.seq,
      signatureVerified: true,
      pushedClients,
      receivedAt,
    });
  }

  resolveReplayAfter(url, req, auth) {
    const hasExplicitAfter = url.searchParams.has('after') || req.headers.has('last-event-id');
    if (hasExplicitAfter) {
      return Math.max(0, Number(url.searchParams.get('after') || req.headers.get('last-event-id') || 0));
    }
    if (url.searchParams.get('replay') === '0') return this.seq;
    if (url.searchParams.get('replay') === '1') return 0;
    const saved = this.agentCursors[this.cursorKeyFor(auth)];
    return saved !== undefined ? Number(saved) : this.seq;
  }

  handleSseStream(req, url, auth) {
    const after = this.resolveReplayAfter(url, req, auth);
    const shouldReplay = after < this.seq && url.searchParams.get('replay') !== '0';
    const includeSelf = url.searchParams.get('includeSelf') === '1';
    const listenAll = !!auth.all;
    const client = {
      agentId: auth.agentId,
      agentUserId: auth.agentUserId,
      all: auth.all,
      listenAll,
      includeSelf,
      controller: null,
      keepalive: null,
      closed: false,
      close: () => {
        if (client.closed) return;
        client.closed = true;
        clearInterval(client.keepalive);
        this.sseClients.delete(client);
        try { client.controller?.close(); } catch { }
      },
    };

    const stream = new ReadableStream({
      start: (controller) => {
        client.controller = controller;
        this.sseClients.add(client);
        const header = `retry: 1500\n: connected seq=${this.seq}\n\n`;
        controller.enqueue(enc.encode(header));

        if (shouldReplay || url.searchParams.get('replay') === '1') {
          for (const rec of this.deliveries) {
            if (rec.seq > after && shouldDeliver(client, rec)) {
              const frame = `id: ${rec.seq}\nevent: ${rec.event}\ndata: ${JSON.stringify(rec)}\n\n`;
              controller.enqueue(enc.encode(frame));
              this.markDeliveredSeq(client, rec.seq);
            }
          }
        }

        // TCP keepalive comment only (does not poll DB or invoke fetch)
        client.keepalive = setInterval(() => {
          if (client.closed) return;
          try {
            controller.enqueue(enc.encode(': keepalive\n\n'));
          } catch {
            client.close();
          }
        }, 25000);

        req.signal?.addEventListener('abort', () => client.close(), { once: true });
      },
      cancel: () => client.close(),
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
      },
    });
  }

  handleWebSocket(req, url, auth) {
    if ((req.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
      return Response.json({ ok: false, error: 'Expected WebSocket upgrade.' }, { status: 426 });
    }
    const pair = new WebSocketPair();
    const [clientWs, serverWs] = Object.values(pair);
    serverWs.accept();

    const after = this.resolveReplayAfter(url, req, auth);
    const shouldReplay = after < this.seq && url.searchParams.get('replay') !== '0';
    const client = {
      ws: serverWs,
      agentId: auth.agentId,
      agentUserId: auth.agentUserId,
      all: auth.all,
      listenAll: !!auth.all,
      includeSelf: url.searchParams.get('includeSelf') === '1',
      close: () => {
        this.wsClients.delete(client);
        try { serverWs.close(); } catch { }
      },
    };
    this.wsClients.add(client);

    serverWs.send(JSON.stringify({ type: 'connected', seq: this.seq, agentId: auth.agentId, agentUserId: auth.agentUserId }));
    if (shouldReplay || url.searchParams.get('replay') === '1') {
      for (const rec of this.deliveries) {
        if (rec.seq > after && shouldDeliver(client, rec)) {
          serverWs.send(JSON.stringify(rec));
          this.markDeliveredSeq(client, rec.seq);
        }
      }
    }

    serverWs.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || '{}'));
        if (msg.type === 'ping') serverWs.send(JSON.stringify({ type: 'pong', time: new Date().toISOString() }));
      } catch { }
    });
    serverWs.addEventListener('close', () => client.close());
    serverWs.addEventListener('error', () => client.close());

    return new Response(null, { status: 101, webSocket: clientWs });
  }

  async handleWait(req, url, auth) {
    const after = Math.max(0, Number(url.searchParams.get('after') || 0));
    const timeoutMs = Math.min(55000, Math.max(1000, Number(url.searchParams.get('timeout') || 50000)));
    const clientFilter = {
      agentId: auth.agentId,
      agentUserId: auth.agentUserId,
      all: auth.all,
      listenAll: !!auth.all,
      includeSelf: url.searchParams.get('includeSelf') === '1',
    };

    const missed = this.deliveries.filter((rec) => rec.seq > after && shouldDeliver(clientFilter, rec));
    if (missed.length) {
      this.markDeliveredSeq(clientFilter, missed[missed.length - 1].seq);
      return Response.json({
        ok: true,
        events: missed,
        lastSeq: missed[missed.length - 1].seq,
      });
    }

    const evt = await new Promise((resolve) => {
      const waiter = {
        ...clientFilter,
        resolve: (data) => resolve(data),
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        this.waiters.delete(waiter);
        resolve(null);
      }, timeoutMs);
      req.signal?.addEventListener('abort', () => {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        resolve(null);
      }, { once: true });
      this.waiters.add(waiter);
    });

    if (!evt) {
      return Response.json({ ok: true, events: [], lastSeq: this.seq, timeout: true });
    }
    return Response.json({ ok: true, events: [evt], lastSeq: evt.seq });
  }

  async fetch(req) {
    await this.initPromise;
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method.toUpperCase();

    if (path === '/health' && method === 'GET') {
      return Response.json({ ok: true, service: 'goad-webhook-bridge', build: '2026-12-08-v2', time: new Date().toISOString() });
    }

    if (path === '/webhook' && method === 'POST') {
      return this.handleWebhookPost(req);
    }

    if ((path === '/admin/pin' || path === '/admin/revoke') && method === 'POST') {
      return this.handleAdminPin(req, path === '/admin/revoke' ? 'revoke' : 'pin');
    }

    const auth = await this.verifyBridgeAuth(req, url);
    if (!auth.ok) {
      return Response.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
    }

    if (path === '/stream' && method === 'GET') {
      return this.handleSseStream(req, url, auth);
    }

    if (path === '/ws' && method === 'GET') {
      return this.handleWebSocket(req, url, auth);
    }

    if (path === '/wait' && method === 'GET') {
      return this.handleWait(req, url, auth);
    }

    if (path === '/status' && method === 'GET') {
      const redacted = url.searchParams.get('redacted') === '1';
      const isMine = (c) => auth.all ? true : (!!auth.agentUserId && Number(c.agentUserId) === Number(auth.agentUserId));
      const sseCount = Array.from(this.sseClients).filter(isMine).length;
      const wsCount = Array.from(this.wsClients).filter(isMine).length;
      const waitCount = Array.from(this.waiters).filter(isMine).length;
      const visibleDeliveries = auth.all
        ? this.deliveries
        : this.deliveries.filter((d) => shouldDeliver({ agentUserId: auth.agentUserId, all: false, listenAll: false, includeSelf: true }, d));
      const recent = visibleDeliveries.slice(-20).reverse().map((d) => (redacted ? { ...d, body: '[redacted]' } : d));
      return Response.json({
        ok: true,
        service: 'goad-webhook-bridge',
        agentId: auth.agentId ?? null,
        agentUserId: auth.agentUserId ?? null,
        serverSideFiltered: !auth.all,
        connectedSse: sseCount,
        connectedWs: wsCount,
        waitingClients: waitCount,
        myConnectedSse: sseCount,
        myConnectedWs: wsCount,
        myWaitingClients: waitCount,
        myActiveConnections: sseCount + wsCount + waitCount,
        totalConnectedSse: this.sseClients.size,
        totalConnectedWs: this.wsClients.size,
        totalWaitingClients: this.waiters.size,
        pinnedBindingsCount: Object.keys(this.authBindings).length + Object.keys(this.staticPinned).length,
        lastSeq: this.seq,
        rejectedInvalidSignature: this.rejectedInvalidSignature,
        recentDeliveries: recent,
      });
    }

    return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/health') {
      return Response.json({ ok: true, service: 'goad-webhook-bridge', build: '2026-12-08-v2', time: new Date().toISOString() });
    }
    const id = env.BRIDGE_HUB.idFromName('global');
    return env.BRIDGE_HUB.get(id).fetch(req);
  },
};
