// Local runtime: Express + SQLite (built-in node:sqlite, or better-sqlite3 fallback) + filesystem storage.
// The exact same core (server/core/app.js) runs on Cloudflare Workers with D1 + R2.
import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { fileURLToPath } from 'node:url';
import { createApp } from './core/app.js';
import { timingSafeEqualStr } from './core/crypto.js';
import { createMailer } from './core/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'goad.db');
const FILES_DIR = process.env.FILES_DIR || path.join(DATA_DIR, 'files');
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-in-production-8f3a1c';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'dev-webhook-secret';
const CRON_SECRET = process.env.CRON_SECRET || 'dev-cron-secret';

async function openDatabase(dbPath) {
  let native = null;
  try { native = await import('node:sqlite'); } catch { }
  if (native?.DatabaseSync) {
    const raw = new native.DatabaseSync(dbPath);
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const clean = (params) => params.map((v) => (v === undefined ? null : v));
    return {
      exec: (sql) => raw.exec(sql),
      prepare(sql) {
        const stmt = raw.prepare(sql);
        return {
          all: (...params) => stmt.all(...clean(params)).map((r) => ({ ...r })),
          get: (...params) => { const r = stmt.get(...clean(params)); return r ? { ...r } : undefined; },
          run: (...params) => {
            const info = stmt.run(...clean(params));
            return { lastInsertRowid: Number(info.lastInsertRowid), changes: Number(info.changes) };
          },
        };
      },
    };
  }
  const { default: BetterSqlite3 } = await import('better-sqlite3');
  const raw = new BetterSqlite3(dbPath);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  return raw;
}

fs.mkdirSync(FILES_DIR, { recursive: true });
const db = await openDatabase(DB_PATH);
db.exec(fs.readFileSync(path.join(__dirname, 'core/schema.sql'), 'utf8'));

const adapter = {
  async all(sql, params = []) {
    return db.prepare(sql).all(...params);
  },
  async get(sql, params = []) {
    return db.prepare(sql).get(...params);
  },
  async run(sql, params = []) {
    const info = db.prepare(sql).run(...params);
    return { insertId: info.lastInsertRowid, changes: info.changes };
  },
};

const KEY_RE = /^[a-z0-9._-]+$/i;
const store = {
  async put(key, bytes, mime) {
    const buf = Buffer.from(bytes);
    if (buf.byteLength > 20 * 1024 * 1024) throw new Error('File exceeds the 20 MB limit.');
    fs.mkdirSync(FILES_DIR, { recursive: true });
    fs.writeFileSync(path.join(FILES_DIR, key), buf);
  },
  async get(key) {
    // Keys recorded in D1 but kept on the remote R2 bucket only (outside the 20 MB upload
    // path — e.g. archived agent datasets) resolve against their recorded size, not disk.
    const p = path.join(FILES_DIR, key);
    if (!KEY_RE.test(key)) return null;
    if (!fs.existsSync(p)) return null;
    return { bytes: new Uint8Array(fs.readFileSync(p)) };
  },
  async meta(key) {
    if (!KEY_RE.test(key)) return null;
    const p = path.join(FILES_DIR, key);
    if (!fs.existsSync(p)) return null;
    const st = fs.statSync(p);
    return { size: st.size, mtime: st.mtime };
  },
  async delete(key) {
    try { fs.unlinkSync(path.join(FILES_DIR, key)); } catch { }
  },
  async bucketUsage() {
    if (!fs.existsSync(FILES_DIR)) return { bytes: 0, objects: 0 };
    let bytes = 0;
    let objects = 0;
    for (const name of fs.readdirSync(FILES_DIR)) {
      try {
        const st = fs.statSync(path.join(FILES_DIR, name));
        if (st.isFile()) { bytes += st.size; objects++; }
      } catch { }
    }
    return { bytes, objects };
  },
  async health() { return fs.existsSync(FILES_DIR); },
};

const mailer = createMailer({
  resendApiKey: process.env.RESEND_API_KEY,
  brevoApiKey: process.env.BREVO_API_KEY,
  mailtrapApiToken: process.env.MAILTRAP_API_TOKEN,
  emailFrom: process.env.EMAIL_FROM,
  devFallback: true,
});
const otpRequired = process.env.OTP_REQUIRED !== 'false';
const otpRoles = String(process.env.OTP_ROLES || 'admin').split(',').map((r) => r.trim().toLowerCase()).filter((r) => r && r !== 'agent');

const storageHardCapGb = Number(process.env.STORAGE_HARD_CAP_GB || 9);
const retentionDays = Number(process.env.RETENTION_DAYS || 2);

const app = createApp({
  db: adapter,
  store,
  jwtSecret: JWT_SECRET,
  webhookSecret: WEBHOOK_SECRET,
  cronSecret: CRON_SECRET,
  mailer,
  otpRequired,
  otpRoles,
  storageHardCapGb,
  retentionDays,
});

// ── Local-only dev endpoints: agent auto-check simulator (stands in for the
//    Cloudflare Cron Trigger + agent runtime in this sandbox) ─────────────
const { installDevAgentSim } = await import('./dev-agent-sim.js');

// ── bootstrap data ─────────────────────────────────────────────────────
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || undefined;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Goad@Admin!2025';
const DEFAULT_AGENT_PASSWORD = process.env.DEFAULT_AGENT_PASSWORD || 'Goad@12345';
await app.seed({ adminEmail: ADMIN_EMAIL, adminPassword: ADMIN_PASSWORD, defaultPassword: DEFAULT_AGENT_PASSWORD });
await seedDemoMedia();

async function seedDemoMedia() {
  const fileCount = await adapter.get('SELECT COUNT(*) AS c FROM files');
  if (Number(fileCount.c) > 0) return;
  const seedDir = path.join(ROOT, 'public', 'assets', 'seed');
  const admin = await adapter.get(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
  const agent1 = await adapter.get(`SELECT * FROM agents ORDER BY id LIMIT 1`);
  const user = await adapter.get(`SELECT id FROM users WHERE role = 'user' LIMIT 1`);
  if (!admin) return;
  const now = new Date().toISOString();

  // Baseline usage that mirrors the approved design (4.8 / 20 GB): two archived agent
  // deliverables already sitting in the R2 bucket. They are recorded in D1 with their real
  // byte size (exactly how a bucket inventory is computed) — no local copy is needed.
  const arch = (displayName, mime, sizeBytes, owner) => {
    const key = `archive-${displayName.replace(/[^a-z0-9.]+/gi, '_')}`;
    db.prepare('INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(key, displayName, mime, sizeBytes, owner, null, now);
  };
  if (Number(fileCount.c) === 0) {
    const owner = agent1 ? agent1.user_id : admin.id;
    arch('agent04_dataset_snapshot.tar', 'application/x-tar', 5046586573, owner); // 4.70 GB
    arch('agent02_render_cache.zip', 'application/zip', 107374182, owner);        // 0.10 GB
  }

  const addSeed = (srcName, displayName, mime, owner, thumbSrc) => {
    const p = path.join(seedDir, srcName);
    if (!fs.existsSync(p)) return null;
    const key = `seed-${srcName}`;
    fs.copyFileSync(p, path.join(FILES_DIR, key));
    let thumbKey = null;
    if (thumbSrc && fs.existsSync(path.join(seedDir, thumbSrc))) {
      thumbKey = `seed-${thumbSrc}`;
      fs.copyFileSync(path.join(seedDir, thumbSrc), path.join(FILES_DIR, thumbKey));
    }
    const size = fs.statSync(p).size;
    const info = db.prepare('INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(key, displayName, mime, size, owner, thumbKey, now);
    return { id: info.lastInsertRowid, size };
  };
  // Real H.264 MP4 (14.2 MB) and a real 01:24 WAV (3.8 MB), both served from R2-equivalent storage
  const video = addSeed('dashboard_tour.mp4', 'dashboard_tour.mp4', 'video/mp4', agent1 ? agent1.user_id : admin.id, 'dashboard_tour_thumb.jpg');
  const audio = addSeed('briefing_audio.wav', 'briefing_audio.wav', 'audio/wav', agent1 ? agent1.user_id : admin.id, null);

  db.prepare('UPDATE users SET avatar = ? WHERE role = ?').run('/assets/avatars/alex.jpg', 'user');
  const ins = db.prepare('INSERT INTO messages (sender_id, receiver_id, type, body, payload, file_id, created_at) VALUES (?,?,?,?,?,?,?)');
  const t = (mins) => new Date(Date.now() - mins * 60000).toISOString();
  // Approved design timestamps: 12:04 PM (agent) and 12:05 PM (Admin)
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };

  if (video && audio && agent1) {
    ins.run(agent1.user_id, admin.id, 'text', 'Hello Admin, here is the dashboard tour video and the requested voice briefing.', null, null, at(12,4));
    ins.run(agent1.user_id, admin.id, 'video', null, JSON.stringify({ fileId: video.id }), video.id, at(12,4));
    ins.run(agent1.user_id, admin.id, 'music', null, JSON.stringify({ fileId: audio.id, duration: 84 }), audio.id, at(12,4));
    ins.run(admin.id, agent1.user_id, 'text', 'Thanks, checking these now.', null, null, at(12,5));
  }

  // Live statuses that mirror the approved design
  const act = (code, status, activity, ago) => {
    const row = db.prepare('SELECT ag.id FROM agents ag WHERE ag.agent_code = ?').get(code);
    if (!row) return;
    const iso = new Date(Date.now() - ago * 60000).toISOString();
    db.prepare('UPDATE agents SET last_status = ?, last_activity = ?, last_activity_at = ?, last_check_at = ? WHERE id = ?')
      .run(status, activity, iso, status === 'Offline' ? null : iso, row.id);
  };
  act('Agent 01', 'Online', 'Voice briefing delivered', 1);
  act('Agent 02', 'Offline', 'Process complete', 60);
  act('Agent 03', 'Active', 'Standing by…', 120);
  act('Agent 04', 'Active', 'Data parsed', 180);
  act('Agent 05', 'Offline', 'Task finished', 300);
  db.prepare('UPDATE agents SET access_allowed = 0, is_on = 0 WHERE agent_code IN (?, ?)').run('Agent 02', 'Agent 05');

  // Same opening conversation in the demo user's chat with Admin
  if (user && video && audio) {
    const count = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE (sender_id = ? OR receiver_id = ?) AND type IN (?, ?)').get(user.id, user.id, 'video', 'music');
    if (Number(count.c) === 0) {
      ins.run(admin.id, user.id, 'text', 'Hello Admin, here is the dashboard tour video and the requested voice briefing.', null, null, at(12,4));
      ins.run(admin.id, user.id, 'video', null, JSON.stringify({ fileId: video.id }), video.id, at(12,4));
      ins.run(admin.id, user.id, 'music', null, JSON.stringify({ fileId: audio.id, duration: 84 }), audio.id, at(12,4));
      ins.run(user.id, admin.id, 'text', 'Thanks, checking these now.', null, null, at(12,5));
    }
  }
}

// ── static app ─────────────────────────────────────────────────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.express = express;
const server = express();
server.disable('x-powered-by');
app.expressServer = server;

server.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && origin !== `http://${host}` && origin !== `https://${host}`) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }
  next();
});

server.use('/api', express.json({ limit: '25mb' }), express.urlencoded({ extended: true, limit: '25mb' }), upload.any(), async (req, res) => {
  const url = new URL(req.originalUrl, `http://${req.headers.host}`);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) headers.set(k, v.join(', '));
    else if (v !== undefined) headers.set(k, v);
  }
  const contentType = String(req.headers['content-type'] || '');
  let body = null;
  let parsedForm = null;
  if (contentType.startsWith('multipart/form-data')) {
    // multer already parsed the multipart payload; hand the parsed FormData to the core
    const form = new FormData();
    for (const [k, v] of Object.entries(req.body || {})) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    for (const f of req.files || []) {
      const blob = new Blob([new Uint8Array(f.buffer)], { type: f.mimetype });
      form.append(f.fieldname, blob, f.originalname);
    }
    parsedForm = form;
    body = '{}';
    headers.set('content-type', 'application/json');
  } else if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && Object.keys(req.body).length) {
    body = JSON.stringify(req.body);
  } else if (typeof req.body === 'string' && req.body.length) {
    body = req.body;
  }
  const request = new Request(url.toString(), {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
  });
  if (parsedForm) request.__parsedForm = parsedForm;
  const response = await app.handle(request, url);
  if (!response) return res.status(404).json({ error: 'Not found' });
  res.status(response.status);
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    res.setHeader(key, value);
  });
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (cookies.length) res.setHeader('set-cookie', cookies);
  const buf = Buffer.from(await response.arrayBuffer());
  res.send(buf);
});

server.post('/__dev/cron/run', express.json(), async (req, res) => {
  const secret = String(req.headers['x-cron-secret'] || req.body?.secret || '');
  if (!(await timingSafeEqualStr(secret, CRON_SECRET))) return res.status(403).json({ error: 'Forbidden' });
  res.json(await app.runCronJob());
});

server.get(['/', '/login'], async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (String(req.headers.cookie || '').includes('goad_session=')) {
      const headers = new Headers();
      if (req.headers.cookie) headers.set('cookie', req.headers.cookie);
      const dest = await app.resolveSessionRedirect(new Request(`http://${req.headers.host}${req.originalUrl}`, { headers }));
      if (dest) return res.redirect(302, dest);
    }
  } catch { }
  next();
});
server.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'], index: 'index.html' }));
const appShell = (req, res) => res.sendFile(path.join(ROOT, 'public', 'app.html'));
server.get('/app.html', appShell);
server.get(['/admin', '/admin/settings', '/dashboard', '/settings'], appShell);
server.get('/login', (req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));
server.use((req, res) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/assets/') || req.path.startsWith('/css/') || req.path.startsWith('/js/')) {
    return res.status(404).send('Not found');
  }
  res.sendFile(path.join(ROOT, 'public', 'app.html'));
});

// ── Cron simulator: updates agent statuses on the saved interval ────────
// (Simulated check-ins and token auto-expiry run in dev-agent-sim.js.)
let lastCron = 0;
setInterval(async () => {
  try {
    const s = await app.getSettings();
    if (!s.cron_enabled) return;
    const intervalMs = Number(s.check_interval) * 60000;
    if (Date.now() - lastCron >= intervalMs) {
      lastCron = Date.now();
      const result = await app.runCronJob();
      console.log(`[cron] auto-check ran (${result.interval}m interval) — ${result.agents} agents`);
    }
  } catch (err) {
    console.error('[cron] failed:', err.message);
  }
}, 30000).unref();

installDevAgentSim({ app, adapter, server });

server.listen(PORT, '0.0.0.0', () => {
  console.log(`GOAD running → http://localhost:${PORT}`);
});
