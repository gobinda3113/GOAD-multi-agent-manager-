// GOAD v3.0 — Cloudflare Worker entry.
// Bindings (see wrangler.toml.example):
//   DB     -> D1 database (schema.sql applied)
//   FILES  -> R2 bucket
//   ASSETS -> static assets (the /public folder)
// Secrets (wrangler secret put):
//   JWT_SECRET, WEBHOOK_SECRET, CRON_SECRET, ADMIN_PASSWORD (only for first-time seeding)
import { createApp } from '../server/core/app.js';
import { timingSafeEqualStr } from '../server/core/crypto.js';
import { json, fail, createMailer } from '../server/core/util.js';

const APP_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function withSecurityHeaders(res, request) {
  const headers = new Headers(res.headers);
  if (!headers.has('x-content-type-options')) headers.set('x-content-type-options', 'nosniff');
  if (!headers.has('x-frame-options')) headers.set('x-frame-options', 'DENY');
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  if (!headers.has('content-security-policy')) headers.set('content-security-policy', APP_CSP);
  try {
    if (request && new URL(request.url).protocol === 'https:' && !headers.has('strict-transport-security')) {
      headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }
  } catch { }
  headers.delete('access-control-allow-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function d1Adapter(env) {
  const bind = (sql, params = []) => env.DB.prepare(sql).bind(...params.map((v) => (v === undefined ? null : v)));
  return {
    async all(sql, params = []) {
      const { results } = await bind(sql, params).all();
      return results || [];
    },
    async get(sql, params = []) {
      return (await bind(sql, params).first()) || null;
    },
    async run(sql, params = []) {
      const r = await bind(sql, params).run();
      return { insertId: r.meta.last_row_id, changes: r.meta.changes };
    },
  };
}

function r2Adapter(env) {
  return {
    async put(key, bytes, mime) {
      if (bytes.byteLength > 20 * 1024 * 1024) throw new Error('File exceeds the 20 MB limit.');
      await env.FILES.put(key, bytes, { httpMetadata: { contentType: mime || 'application/octet-stream' } });
    },
    async get(key) {
      const obj = await env.FILES.get(key);
      if (!obj) return null;
      return { bytes: new Uint8Array(await obj.arrayBuffer()) };
    },
    async open(key, rangeHeader) {
      const opts = rangeHeader ? { range: new Headers({ range: rangeHeader }) } : undefined;
      const obj = await env.FILES.get(key, opts);
      if (!obj) return null;
      return { stream: obj.body, size: obj.size, range: obj.range || null };
    },
    async headSize(key) {
      const obj = await env.FILES.head(key);
      return obj ? obj.size : null;
    },
    async delete(key) { await env.FILES.delete(key); },
    async bucketUsage() {
      let bytes = 0;
      let objects = 0;
      let cursor = undefined;
      for (let i = 0; i < 10; i++) {
        const page = await env.FILES.list({ limit: 1000, cursor });
        for (const obj of page.objects || []) {
          bytes += Number(obj.size || 0);
          objects++;
        }
        if (!page.truncated || !page.cursor) break;
        cursor = page.cursor;
      }
      return { bytes, objects };
    },
    async health() { return !!env.FILES; },
  };
}

function build(env) {
  const mailer = createMailer({
    resendApiKey: env.RESEND_API_KEY,
    brevoApiKey: env.BREVO_API_KEY,
    mailtrapApiToken: env.MAILTRAP_API_TOKEN,
    emailFrom: env.EMAIL_FROM,
    devFallback: false,
  });
  const otpRoles = String(env.OTP_ROLES || 'admin').split(',').map((r) => r.trim().toLowerCase()).filter((r) => r && r !== 'agent');
  return createApp({
    db: d1Adapter(env),
    store: r2Adapter(env),
    jwtSecret: env.JWT_SECRET,
    webhookSecret: env.WEBHOOK_SECRET,
    cronSecret: env.CRON_SECRET,
    mailer,
    otpRequired: env.OTP_REQUIRED !== 'false',
    otpRoles,
    storageHardCapGb: Number(env.STORAGE_HARD_CAP_GB || 9),
    retentionDays: Number(env.RETENTION_DAYS || 2),
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cfVisitor = request.headers.get('cf-visitor') || '';
    const fwdProto = (request.headers.get('x-forwarded-proto') || '').toLowerCase();
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) &&
      (url.protocol === 'http:' || fwdProto === 'http' || cfVisitor.includes('"scheme":"http"'))
    ) {
      const httpsUrl = new URL(url.toString());
      httpsUrl.protocol = 'https:';
      return Response.redirect(httpsUrl.toString(), 308);
    }
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) {
      return withSecurityHeaders(fail('Cross-origin requests are not allowed.', 403), request);
    }
    if (env.DEBUG_ECHO === '1' && url.pathname === '/__whoami') {
      return withSecurityHeaders(new Response('worker ok', { status: 200 }), request);
    }

    // API ------------------------------------------------------------------
    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return withSecurityHeaders(fail('CORS disabled', 403), request);
      }
      if (!env.JWT_SECRET) {
        return withSecurityHeaders(fail('Server configuration error: JWT_SECRET secret is not set.', 500), request);
      }
      // One-time seeding — protected by CRON_SECRET, safe to leave deployed.
      if (url.pathname === '/api/setup/seed' && request.method === 'POST') {
        const provided = request.headers.get('x-cron-secret') || '';
        if (!env.CRON_SECRET || !(await timingSafeEqualStr(provided, env.CRON_SECRET))) {
          return withSecurityHeaders(fail('Forbidden', 403), request);
        }
        const only = url.searchParams.get('only');
        const includeDemo = env.INCLUDE_DEMO_SEED === 'true' || url.searchParams.get('demo') === '1';
        const app = build(env);
        if (only !== 'media') {
          await app.seed({ adminPassword: env.ADMIN_PASSWORD || undefined, adminEmail: env.ADMIN_EMAIL || undefined, includeDemo });
        }
        const seeded = (!includeDemo || only === 'db') ? 'admin-only' : await seedDemoMedia(env, request);
        return withSecurityHeaders(json({ ok: true, seeded }), request);
      }
      const app = build(env);
      const res = await app.handle(request, url, ctx);
      return withSecurityHeaders(res || fail('Not found', 404), request);
    }

    // App shell routes -----------------------------------------------------
    // Fetch clean extensionless asset paths ('/' and '/app') so Cloudflare
    // Static Assets returns 200 OK instead of a 307 redirect that drops the path.
    const assetFetch = (assetPath) =>
      env.ASSETS.fetch(new Request(new URL(assetPath, url), { method: 'GET', headers: request.headers }));

    if (url.pathname === '/' || url.pathname === '/login' || url.pathname === '/login/') {
      if ((request.headers.get('cookie') || '').includes('goad_session=') && env.JWT_SECRET) {
        const dest = await build(env).resolveSessionRedirect(request);
        if (dest) {
          const redir = Response.redirect(new URL(dest, url).toString(), 302);
          const h = new Headers(redir.headers);
          h.set('cache-control', 'no-store');
          return withSecurityHeaders(new Response(null, { status: 302, headers: h }), request);
        }
      }
      const loginRes = await assetFetch('/');
      const h = new Headers(loginRes.headers);
      h.set('cache-control', 'no-store');
      return withSecurityHeaders(new Response(loginRes.body, { status: loginRes.status, headers: h }), request);
    }
    if (['/admin', '/admin/settings', '/dashboard', '/settings'].includes(url.pathname.replace(/\/$/, ''))) {
      return withSecurityHeaders(await assetFetch('/app'), request);
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request), request);
  },

  // Cloudflare Cron Trigger — schedule defined in wrangler.toml (every 15 min).
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        if (!env.JWT_SECRET) return;
        const app = build(env);
        const s = await app.getSettings();
        if (!s.cron_enabled) return;
        await app.runCronJob({ force: false });
      } catch (err) {
        console.error(JSON.stringify({ message: 'cron failed', error: err && err.message ? err.message : String(err) }));
      }
    })());
  },
};

// Uploads the two reference chat attachments into R2 and writes the opening
// conversation, exactly like the local demo seed.
async function seedDemoMedia(env, request) {
  const existing = await env.DB.prepare('SELECT COUNT(*) AS c FROM files').first();
  if (Number(existing.c) > 0) return 'already-seeded';
  const origin = new URL(request.url).origin;
  const grab = async (path) => {
    const res = await env.ASSETS.fetch(new Request(origin + path));
    if (!res.ok) return null;
    return { bytes: await res.arrayBuffer() };
  };
  const video = await grab('/assets/seed/dashboard_tour.mp4');
  const audio = await grab('/assets/seed/briefing_audio.wav');
  const thumb = await grab('/assets/seed/dashboard_tour_thumb.jpg');
  const admin = await env.DB.prepare(`SELECT id FROM users WHERE role='admin' LIMIT 1`).first();
  const agent = await env.DB.prepare('SELECT * FROM agents ORDER BY id LIMIT 1').first();
  const demoUser = await env.DB.prepare(`SELECT id FROM users WHERE role='user' LIMIT 1`).first();
  if (!admin || !agent) return 'no-admin-or-agent';
  const now = new Date().toISOString();
  const put = async (src, name, mime) => {
    if (!src) return null;
    const key = `seed-${name}`;
    await env.FILES.put(key, src.bytes, { httpMetadata: { contentType: mime } });
    const r = await env.DB.prepare(
      'INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)'
    ).bind(key, name, mime, src.bytes.byteLength, agent.user_id, null, now).run();
    return r.meta.last_row_id;
  };
  const videoId = await put(video, 'dashboard_tour.mp4', 'video/mp4');
  const audioId = await put(audio, 'briefing_audio.wav', 'audio/wav');
  if (thumb) {
    await env.FILES.put('seed-dashboard_tour_thumb.jpg', thumb.bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    if (videoId) await env.DB.prepare('UPDATE files SET thumb_key = ? WHERE id = ?').bind('seed-dashboard_tour_thumb.jpg', videoId).run();
  }
  const t = (mins) => new Date(Date.now() - mins * 60000).toISOString();
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
  // Approved design baseline: real archived agent deliverables (4.8 GB of 20 GB in R2)
  if (videoId) {
    const nowIso = new Date().toISOString();
    await env.DB.prepare('INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind('archive-agent04_dataset_snapshot.tar', 'agent04_dataset_snapshot.tar', 'application/x-tar', 5046586573, agent.user_id, null, nowIso).run();
    await env.DB.prepare('INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind('archive-agent02_render_cache.zip', 'agent02_render_cache.zip', 'application/zip', 107374182, agent.user_id, null, nowIso).run();
  }
  const msg = (s, r, type, body, payload, fileId, at) =>
    env.DB.prepare('INSERT INTO messages (sender_id, receiver_id, type, body, payload, file_id, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(s, r, type, body, payload, fileId, at).run();
  await msg(agent.user_id, admin.id, 'text', 'Hello Admin, here is the dashboard tour video and the requested voice briefing.', null, null, at(12, 4));
  if (videoId) await msg(agent.user_id, admin.id, 'video', null, JSON.stringify({ fileId: videoId }), videoId, at(12, 4));
  if (audioId) await msg(agent.user_id, admin.id, 'music', null, JSON.stringify({ fileId: audioId, duration: 84 }), audioId, at(12, 4));
  await msg(admin.id, agent.user_id, 'text', 'Thanks, checking these now.', null, null, at(12, 5));
  if (videoId && audioId && demoUser) {
    await msg(admin.id, demoUser.id, 'text', 'Hello Admin, here is the dashboard tour video and the requested voice briefing.', null, null, at(12, 4));
    await msg(admin.id, demoUser.id, 'video', null, JSON.stringify({ fileId: videoId }), videoId, at(12, 4));
    await msg(admin.id, demoUser.id, 'music', null, JSON.stringify({ fileId: audioId, duration: 84 }), audioId, at(12, 4));
    await msg(demoUser.id, admin.id, 'text', 'Thanks, checking these now.', null, null, at(12, 5));
  }
  const st = (code, status, activity, ago) => env.DB.prepare(
    'UPDATE agents SET last_status = ?, last_activity = ?, last_activity_at = ?, last_check_at = ? WHERE agent_code = ?'
  ).bind(status, activity, new Date(Date.now() - ago * 60000).toISOString(), status === 'Offline' ? null : new Date(Date.now() - ago * 60000).toISOString(), code).run();
  await st('Agent 01', 'Online', 'Voice briefing delivered', 1);
  await st('Agent 02', 'Offline', 'Process complete', 60);
  await st('Agent 03', 'Active', 'Standing by…', 120);
  await st('Agent 04', 'Active', 'Data parsed', 180);
  await st('Agent 05', 'Offline', 'Task finished', 300);
  await env.DB.prepare('UPDATE agents SET access_allowed = 0, is_on = 0 WHERE agent_code IN (?, ?)').bind('Agent 02', 'Agent 05').run();
  return 'seeded';
}
