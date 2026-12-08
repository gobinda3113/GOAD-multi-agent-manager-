// GOAD v3.0 — application core.
// Runtime-agnostic: works on Node (Express) and Cloudflare Workers (D1 + R2).
// The caller provides { db, store, jwtSecret, webhookSecret } adapters.
import { signJwt, verifyJwt, hashPassword, verifyPassword, randomToken, timingSafeEqualStr, sealSecret, unsealSecret } from './crypto.js';
import {
  json, fail, nowIso, mimeFromName, mediaKind, clip, intervalLabel, intervalShort,
  sha256Hex, seed, maskEmail, generateOtpCode, AVATARS,
} from './util.js';

const COOKIE = 'goad_session';
const TRUSTED_COOKIE = 'goad_trusted';
const AGENT_EMAIL_DOMAIN = 'goad.io';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function extOf(name = '') {
  const m = String(name).match(/\.([a-zA-Z0-9]{1,8})$/);
  return m ? m[1].toLowerCase() : '';
}

function safeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch { }
  return null;
}

function isPrivateOrBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === '0.0.0.0' || h === '::' || h === '::1' || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) {
    return true;
  }
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  const m100 = h.match(/^100\.(\d+)\./);
  if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127) return true;
  if (/^(fc|fd|fe80:)/i.test(h)) return true;
  return false;
}

function validatePushWebhookUrl(raw, appOrigin, { allowBuiltin = true } = {}) {
  const s = String(raw || '').trim();
  if (!s) return { url: '' };
  if (s.length > 500) return { error: 'Webhook URL must be under 500 characters.' };
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return { error: 'Please enter a valid webhook URL.' };
  }
  if (parsed.username || parsed.password) {
    return { error: 'Webhook URL cannot contain embedded credentials.' };
  }
  let appUrl = null;
  try { appUrl = new URL(appOrigin); } catch { }
  if (appUrl && parsed.origin === appUrl.origin) {
    if (allowBuiltin && parsed.pathname === '/api/push/feed' && (parsed.searchParams.get('key') || '').length >= 20) {
      return { url: parsed.href, builtin: true };
    }
    return { error: 'Webhook URL cannot point to this dashboard itself.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalTarget = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  const isLocalApp = appUrl && (appUrl.hostname === '127.0.0.1' || appUrl.hostname === 'localhost');
  if (parsed.protocol === 'https:') {
    if (isPrivateOrBlockedHost(host)) {
      return { error: 'Webhook URL cannot target private or internal network addresses.' };
    }
    return { url: parsed.href, builtin: false };
  }
  if (parsed.protocol === 'http:' && isLocalTarget && isLocalApp) {
    return { url: parsed.href, builtin: false };
  }
  return { error: 'Webhook URL must use https:// and a public endpoint.' };
}

async function hmacSha256Hex(rawBody, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  return Array.from(mac).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeReplyTo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return {
    id,
    senderName: String(raw.senderName || 'Message').slice(0, 80),
    type: String(raw.type || 'text').slice(0, 24),
    preview: String(raw.preview || '').slice(0, 180),
  };
}

const UNSAFE_INLINE_MIME = /(svg|html|xhtml|xml|javascript|ecmascript)/i;
const ALLOWED_UPLOAD_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif',
  'mp4', 'webm', 'mov', 'm4v',
  'mp3', 'wav', 'ogg', 'm4a', 'aac', 'weba',
  'pdf', 'txt', 'md', 'csv', 'json', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip',
]);
const IMAGE_UPLOAD_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif']);
const ALLOWED_MESSAGE_TYPES = new Set(['text', 'poll', 'checklist', 'date', 'article', 'photo', 'video', 'music', 'file']);

function startsWithBytes(bytes, sig) {
  if (!bytes || bytes.byteLength < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

function validateUploadFile({ bytes, name = '', mime = '', imagesOnly = false }) {
  const ext = extOf(name);
  if (!ext || !ALLOWED_UPLOAD_EXT.has(ext)) {
    const err = new Error('File type not allowed. Upload images, video, audio, PDF, Office docs, TXT/CSV/JSON, or ZIP.');
    err.status = 415;
    throw err;
  }
  if (imagesOnly && !IMAGE_UPLOAD_EXT.has(ext)) {
    const err = new Error('Profile photos must be PNG, JPG, GIF, WebP, or AVIF images.');
    err.status = 415;
    throw err;
  }
  const head = bytes.subarray(0, Math.min(bytes.byteLength, 256));
  // Block executable binary headers (PE/MZ, ELF, Mach-O) regardless of extension/MIME
  if (
    startsWithBytes(head, [0x4d, 0x5a]) ||
    startsWithBytes(head, [0x7f, 0x45, 0x4c, 0x46]) ||
    startsWithBytes(head, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(head, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(head, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    const err = new Error('Executable or binary files are not allowed.');
    err.status = 415;
    throw err;
  }
  const textHead = new TextDecoder('utf-8', { fatal: false }).decode(head).trimStart().toLowerCase();
  if (
    textHead.startsWith('#!') ||
    textHead.startsWith('<!doctype') ||
    textHead.startsWith('<html') ||
    textHead.startsWith('<script') ||
    textHead.startsWith('<svg') ||
    textHead.startsWith('<?php')
  ) {
    const err = new Error('Active HTML/SVG/script content is not allowed.');
    err.status = 415;
    throw err;
  }
  if (ext === 'png' && !startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47])) {
    const err = new Error('Invalid PNG image file.');
    err.status = 415;
    throw err;
  }
  if ((ext === 'jpg' || ext === 'jpeg') && !startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    const err = new Error('Invalid JPEG image file.');
    err.status = 415;
    throw err;
  }
  if (ext === 'gif' && !startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) {
    const err = new Error('Invalid GIF image file.');
    err.status = 415;
    throw err;
  }
  if (ext === 'webp' && (!startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) || !startsWithBytes(bytes.subarray(8, 12), [0x57, 0x45, 0x42, 0x50]))) {
    const err = new Error('Invalid WebP image file.');
    err.status = 415;
    throw err;
  }
  if (ext === 'pdf' && !startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    const err = new Error('Invalid PDF file.');
    err.status = 415;
    throw err;
  }
  if (UNSAFE_INLINE_MIME.test(mime)) {
    const err = new Error('Unsafe file MIME type.');
    err.status = 415;
    throw err;
  }
}

export function createApp({
  db,
  store,
  jwtSecret,
  webhookSecret,
  cronSecret,
  mailer = null,
  otpRequired = !!mailer,
  otpRoles = ['admin'],
  storageHardCapGb = 9,
  retentionDays = 2,
}) {
  if (!jwtSecret) throw new Error('JWT secret is required');

  const COOKIE_BASE = `Path=/; HttpOnly; SameSite=Lax`;
  const isHttps = (req) => {
    if ((req.headers.get('x-forwarded-proto') || '').includes('https')) return true;
    try { return new URL(req.url).protocol === 'https:'; } catch { return false; }
  };

  function cookie(value, maxAgeSec, req, name = COOKIE) {
    const secure = isHttps(req) ? '; Secure' : '';
    return `${name}=${encodeURIComponent(value)}; ${COOKIE_BASE}; Max-Age=${maxAgeSec}${secure}`;
  }
  function clearCookie(req, name = COOKIE) {
    return `${name}=; ${COOKIE_BASE}; Max-Age=0${isHttps(req) ? '; Secure' : ''}`;
  }

  async function pwVersion(hash) {
    return (await sha256Hex(String(hash || ''))).slice(0, 16);
  }

  async function hasTrustedDevice(req, user) {
    const cookies = parseCookies(req.headers.get('cookie') || '');
    const raw = cookies[TRUSTED_COOKIE];
    if (!raw) return false;
    const payload = await verifyJwt(raw, jwtSecret);
    if (!payload || payload.purpose !== 'trusted_otp') return false;
    if (Number(payload.uid) !== Number(user.id)) return false;
    return payload.pv === await pwVersion(user.password_hash);
  }

  function sessionTtlSec(settings, remember) {
    const mins = Number(settings?.session_timeout);
    if (mins === 0) return 86400 * 365;
    if (remember) return 86400 * 7;
    return Math.max(1, mins || 15) * 60;
  }

  async function getSettings() {
    return (await db.get('SELECT * FROM settings WHERE id = 1')) || {
      panel_name: 'Admin Panel', admin_email: 'admin@goad.io', cron_enabled: 1,
      check_interval: 30, session_timeout: 15, token_auto_expire: 1, storage_limit_gb: 20,
    };
  }

  let otpTableReady = false;
  async function ensureOtpTable() {
    if (otpTableReady) return;
    await db.run(
      `CREATE TABLE IF NOT EXISTS email_otps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'login',
        code_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      )`
    );
    const cols = await db.all('PRAGMA table_info(email_otps)').catch(() => []);
    if (cols.length && !cols.some((c) => c.name === 'purpose')) {
      await db.run(`ALTER TABLE email_otps ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'`).catch(() => {});
    }
    await db.run(`CREATE INDEX IF NOT EXISTS idx_email_otps_user ON email_otps(user_id, id)`);
    otpTableReady = true;
  }

  let securityTablesReady = false;
  async function ensureSecurityTables() {
    if (securityTablesReady) return;
    await db.run(`CREATE TABLE IF NOT EXISTS revoked_tokens (jti TEXT PRIMARY KEY, expires_at TEXT NOT NULL)`).catch(() => {});
    await db.run(`CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, window_start TEXT NOT NULL, locked_until TEXT)`).catch(() => {});
    await db.run(
      `CREATE TABLE IF NOT EXISTS security_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        actor_id INTEGER,
        target_id INTEGER,
        ip TEXT,
        detail TEXT,
        created_at TEXT NOT NULL
      )`
    ).catch(() => {});
    try {
      await db.get('SELECT pw_enc FROM agents LIMIT 1');
    } catch {
      await db.run('ALTER TABLE agents ADD COLUMN pw_enc TEXT').catch(() => {});
    }
    try {
      await db.get('SELECT api_token_enc FROM agents LIMIT 1');
    } catch {
      await db.run('ALTER TABLE agents ADD COLUMN api_token_enc TEXT').catch(() => {});
    }
    try {
      await db.get('SELECT push_webhook_url FROM settings LIMIT 1');
    } catch {
      await db.run('ALTER TABLE settings ADD COLUMN push_webhook_url TEXT').catch(() => {});
    }
    await db.run(
      `CREATE TABLE IF NOT EXISTS push_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        event TEXT NOT NULL DEFAULT 'message.created',
        payload_json TEXT NOT NULL,
        signature TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    ).catch(() => {});
    await db.run('CREATE INDEX IF NOT EXISTS idx_push_events_id ON push_events(id)').catch(() => {});
    try {
      await db.get('SELECT outbound_webhook_url, outbound_webhook_enabled FROM settings LIMIT 1');
    } catch {
      await db.run('ALTER TABLE settings ADD COLUMN outbound_webhook_url TEXT').catch(() => {});
      await db.run('ALTER TABLE settings ADD COLUMN outbound_webhook_enabled INTEGER NOT NULL DEFAULT 0').catch(() => {});
    }
    await db.run(
      `CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        target_url TEXT NOT NULL,
        status_code INTEGER,
        success INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 1,
        detail TEXT,
        created_at TEXT NOT NULL
      )`
    ).catch(() => {});
    try {
      await db.get('SELECT seen_at FROM messages LIMIT 1');
    } catch {
      await db.run('ALTER TABLE messages ADD COLUMN seen_at TEXT').catch(() => {});
    }
    try {
      await db.get('SELECT webhook_url, webhook_enabled FROM agents LIMIT 1');
    } catch {
      await db.run('ALTER TABLE agents ADD COLUMN webhook_url TEXT').catch(() => {});
      await db.run('ALTER TABLE agents ADD COLUMN webhook_enabled INTEGER NOT NULL DEFAULT 0').catch(() => {});
    }
    try {
      await db.get('SELECT never_expire FROM agents LIMIT 1');
    } catch {
      await db.run('ALTER TABLE agents ADD COLUMN never_expire INTEGER NOT NULL DEFAULT 0').catch(() => {});
    }
    securityTablesReady = true;
  }

  function clientIp(req) {
    const cf = req?.headers?.get('cf-connecting-ip');
    if (cf) return cf.trim().slice(0, 64);
    const xff = req?.headers?.get('x-forwarded-for');
    if (xff) return xff.split(',')[0].trim().slice(0, 64) || 'unknown';
    return 'local';
  }

  async function auditLog(event, { actorId = null, targetId = null, req = null, detail = null } = {}) {
    await ensureSecurityTables();
    const ip = req ? clientIp(req) : null;
    const cleanDetail = detail ? String(detail).slice(0, 180) : null;
    const ts = nowIso();
    console.log(JSON.stringify({ ts, audit: event, actorId, targetId, ip, detail: cleanDetail }));
    await db.run(
      'INSERT INTO security_logs (event, actor_id, target_id, ip, detail, created_at) VALUES (?,?,?,?,?,?)',
      [event, actorId, targetId, ip, cleanDetail, ts]
    ).catch(() => {});
  }

  async function isRateLocked(key) {
    await ensureSecurityTables();
    const row = await db.get('SELECT * FROM rate_limits WHERE key = ?', [key]);
    if (!row || !row.locked_until) return { locked: false, retryAfterSec: 0 };
    const remMs = new Date(row.locked_until).getTime() - Date.now();
    if (remMs > 0) return { locked: true, retryAfterSec: Math.ceil(remMs / 1000) };
    return { locked: false, retryAfterSec: 0 };
  }

  async function hitRateLimit(key, maxCount, windowSec, lockSec = windowSec) {
    await ensureSecurityTables();
    const nowMs = Date.now();
    const nowStr = new Date(nowMs).toISOString();
    const row = await db.get('SELECT * FROM rate_limits WHERE key = ?', [key]);
    if (row && row.locked_until && new Date(row.locked_until).getTime() > nowMs) {
      return { allowed: false, retryAfterSec: Math.ceil((new Date(row.locked_until).getTime() - nowMs) / 1000) };
    }
    const windowExpired = !row || (nowMs - new Date(row.window_start).getTime()) > windowSec * 1000;
    const nextCount = windowExpired ? 1 : Number(row.count || 0) + 1;
    const winStart = windowExpired ? nowStr : row.window_start;
    const lockedUntil = nextCount > maxCount ? new Date(nowMs + lockSec * 1000).toISOString() : null;
    await db.run(
      `INSERT INTO rate_limits (key, count, window_start, locked_until) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET count = excluded.count, window_start = excluded.window_start, locked_until = excluded.locked_until`,
      [key, nextCount, winStart, lockedUntil]
    );
    if (nextCount > maxCount) {
      return { allowed: false, retryAfterSec: lockSec };
    }
    return { allowed: true, remaining: Math.max(0, maxCount - nextCount) };
  }

  async function resetRateLimit(key) {
    await ensureSecurityTables();
    await db.run('DELETE FROM rate_limits WHERE key = ?', [key]).catch(() => {});
  }

  async function revokeJti(jti, expSec) {
    if (!jti) return;
    await ensureSecurityTables();
    const expIso = new Date(Math.max(Date.now() + 60000, Number(expSec || 0) * 1000)).toISOString();
    await db.run(
      `INSERT INTO revoked_tokens (jti, expires_at) VALUES (?,?) ON CONFLICT(jti) DO UPDATE SET expires_at = excluded.expires_at`,
      [String(jti), expIso]
    ).catch(() => {});
  }

  async function issueSessionJwt(user, ttl, remember) {
    return signJwt(
      {
        uid: user.id,
        role: user.role,
        remember: !!remember,
        jti: randomToken(16),
        pv: await pwVersion(user.password_hash),
      },
      jwtSecret,
      ttl
    );
  }

  async function completeLogin(user, remember, req, { grantTrusted = false, clearTrusted = false } = {}) {
    const settings = await getSettings();
    const ttl = sessionTtlSec(settings, remember);
    const token = await issueSessionJwt(user, ttl, remember);
    await db.run('UPDATE users SET last_seen = ? WHERE id = ?', [nowIso(), user.id]);
    await auditLog('login_success', { actorId: user.id, req, detail: user.role });

    let agentToken = null;
    if (user.role === 'agent') {
      const agRow = await db.get('SELECT * FROM agents WHERE user_id = ?', [user.id]);
      if (agRow) {
        const tok = await getOrMintAgentToken(user.id);
        agentToken = tok.token;
        await db.run('UPDATE agents SET last_check_at = ?, last_status = ?, last_activity = ?, last_activity_at = ? WHERE id = ?',
          [nowIso(), 'Online', 'Signed in', nowIso(), agRow.id]);
      }
    }
    const redirect = user.role === 'admin' ? '/admin' : '/dashboard';
    const res = json({ user: userDTO(user), redirect, agentToken });
    res.headers.append('set-cookie', cookie(token, ttl, req, COOKIE));
    if (grantTrusted) {
      const trustedToken = await signJwt(
        { purpose: 'trusted_otp', uid: user.id, pv: await pwVersion(user.password_hash) },
        jwtSecret,
        86400 * 30
      );
      res.headers.append('set-cookie', cookie(trustedToken, 86400 * 30, req, TRUSTED_COOKIE));
    } else if (clearTrusted) {
      res.headers.append('set-cookie', clearCookie(req, TRUSTED_COOKIE));
    }
    return res;
  }

  async function issueOtp(user, { purpose = 'login', remember = false } = {}) {
    if (!mailer) throw new Error('Email OTP sender is not configured.');
    await ensureOtpTable();
    const code = generateOtpCode();
    const codeHash = await sha256Hex(`${purpose}:${user.id}:${code}:${jwtSecret}`);
    const now = nowIso();
    const expiresAt = new Date(Date.now() + 600 * 1000).toISOString();
    await db.run('UPDATE email_otps SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL', [now, user.id, purpose]);
    const ins = await db.run(
      'INSERT INTO email_otps (user_id, email, purpose, code_hash, attempts, expires_at, created_at) VALUES (?,?,?,?,0,?,?)',
      [user.id, user.email, purpose, codeHash, expiresAt, now]
    );
    let sent;
    try {
      sent = await mailer.sendOtp({ to: user.email, name: user.name, code, purpose });
    } catch (err) {
      await db.run('DELETE FROM email_otps WHERE id = ?', [ins.insertId]).catch(() => {});
      throw err;
    }
    const challengeToken = await signJwt({ purpose, uid: user.id, otpId: ins.insertId, remember: !!remember }, jwtSecret, 600);
    return {
      otpRequired: true,
      challengeToken,
      maskedEmail: maskEmail(user.email),
      expiresInSec: 600,
      delivery: sent.delivery,
    };
  }

  async function verifyOtpRow({ payload, expectedPurpose, code }) {
    if (!payload || payload.purpose !== expectedPurpose) {
      return { error: fail('Verification expired — please start again.', 401) };
    }
    const otpRow = await db.get(
      'SELECT * FROM email_otps WHERE id = ? AND user_id = ? AND purpose = ?',
      [payload.otpId, payload.uid, expectedPurpose]
    );
    if (!otpRow || otpRow.consumed_at) {
      return { error: fail('Verification code already used or replaced. Request a new code.', 401) };
    }
    if (new Date(otpRow.expires_at) <= new Date()) {
      return { error: fail('Verification code expired. Request a new code.', 401) };
    }
    if (Number(otpRow.attempts) >= 5) {
      return { error: fail('Too many incorrect attempts. Please start again.', 429) };
    }
    const expectedHash = await sha256Hex(`${expectedPurpose}:${payload.uid}:${code}:${jwtSecret}`);
    if (!(await timingSafeEqualStr(expectedHash, otpRow.code_hash))) {
      await db.run('UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?', [otpRow.id]);
      return { error: fail('Invalid verification code.', 401) };
    }
    return { otpRow };
  }

  async function readJson(req) {
    try { return await req.json(); } catch { return {}; }
  }

  // ── Auth ────────────────────────────────────────────────────────────────
  async function authenticate(req) {
    let token = null;
    const auth = req.headers.get('authorization') || '';
    if (auth.toLowerCase().startsWith('bearer ')) token = auth.slice(7).trim();
    const cookies = parseCookies(req.headers.get('cookie') || '');
    if (!token) token = cookies[COOKIE];
    if (!token) return { error: fail('Not authenticated', 401) };
    await ensureSecurityTables();
    const payload = await verifyJwt(token, jwtSecret);
    if (!payload || !payload.jti || !payload.pv) return { error: fail('Session expired — please sign in again.', 401) };
    const revoked = await db.get('SELECT jti FROM revoked_tokens WHERE jti = ?', [String(payload.jti)]);
    if (revoked) return { error: fail('Session signed out — please sign in again.', 401) };
    const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
    if (!user) return { error: fail('Account not found', 401) };
    const currentPv = await pwVersion(user.password_hash);
    if (!(await timingSafeEqualStr(String(payload.pv), currentPv))) {
      return { error: fail('Password changed — please sign in again.', 401) };
    }
    let agent = null;
    if (user.role === 'agent') {
      agent = await db.get('SELECT * FROM agents WHERE user_id = ?', [user.id]);
      if (!agent) return { error: fail('Agent record missing', 403) };
      if (!agent.is_on) return { error: fail('Your agent is turned off by the administrator.', 403) };
      if (!agent.access_allowed) return { error: fail('Access for this agent has been blocked.', 403) };
    }
    const settings = await getSettings();
    const isPoll = req.headers.get('x-goad-poll') === '1';
    if (!isPoll && (!user.last_seen || Date.now() - new Date(user.last_seen).getTime() > 60000)) {
      await db.run('UPDATE users SET last_seen = ? WHERE id = ?', [nowIso(), user.id]).catch(() => {});
    }
    // sliding session: only extend on real user interaction (never on background polls)
    let setCookie = null;
    if (!isPoll && !auth.toLowerCase().startsWith('bearer')) {
      const timeout = sessionTtlSec(settings, !!payload.remember);
      const remaining = payload.exp - Math.floor(Date.now() / 1000);
      if (remaining < timeout / 2) {
        const fresh = await issueSessionJwt(user, timeout, !!payload.remember);
        setCookie = cookie(fresh, timeout, req);
      }
    }
    return { user, agent, setCookie, payload };
  }

  function userDTO(u) {
    return {
      id: u.id, email: u.email, name: u.name, role: u.role, avatar: u.avatar,
      emailNotifications: !!u.email_notifications, onlineStatus: !!u.online_status,
      createdAt: u.created_at,
    };
  }

  // ── Agent helpers ───────────────────────────────────────────────────────
  const AGENT_STATUS_MAP = {
    online: 'Online',
    active: 'Active',
    working: 'Working',
    testing: 'Testing',
    typing: 'Typing',
    texting: 'Typing',
    offline: 'Offline',
    seen: 'Seen',
  };
  function normalizeAgentStatus(raw, fallback = 'Online') {
    const key = String(raw || '').trim().toLowerCase();
    return AGENT_STATUS_MAP[key] || fallback;
  }

  async function markIncomingSeen({ receiverId, senderId = null, upToId = null, seenAt = nowIso() }) {
    await ensureSecurityTables();
    const params = [seenAt, Number(receiverId)];
    let sql = 'UPDATE messages SET seen_at = ? WHERE receiver_id = ? AND seen_at IS NULL';
    if (senderId) {
      sql += ' AND sender_id = ?';
      params.push(Number(senderId));
    }
    if (upToId) {
      sql += ' AND id <= ?';
      params.push(Number(upToId));
    }
    const res = await db.run(sql, params);
    return { seenAt, updated: Number(res?.changes || 0) };
  }

  function computeStatus(agent, intervalMin) {
    if (!agent.is_on || !agent.access_allowed) return 'Offline';
    if (!agent.last_check_at) return 'Offline';
    if (agent.last_status === 'Offline') return 'Offline';
    const ageMin = (Date.now() - new Date(agent.last_check_at).getTime()) / 60000;
    const activeWindow = Math.max(intervalMin, 5);
    if (ageMin <= activeWindow) {
      if (agent.last_status === 'Typing') return ageMin <= 1 ? 'Typing' : 'Online';
      if (agent.last_status === 'Working' || agent.last_status === 'Testing') {
        return ageMin <= Math.min(activeWindow, 10) ? agent.last_status : 'Online';
      }
      return 'Online';
    }
    if (ageMin <= Math.max(intervalMin * 8, 300)) return 'Active';
    return 'Offline';
  }

  async function agentDTO(a, { includePassword = false } = {}) {
    const settings = await getSettings();
    const status = computeStatus(
      { is_on: a.is_on, access_allowed: a.access_allowed, last_check_at: a.last_check_at, last_status: a.last_status },
      Number(settings.check_interval) || 30
    );
    const tokenActive = !!a.api_token_hash && (
      !!a.never_expire || !settings.token_auto_expire || !a.api_token_expires || new Date(a.api_token_expires) > new Date()
    );
    const out = {
      id: a.id,
      userId: a.user_id,
      code: a.agent_code,
      name: a.name,
      role: a.role_title,
      avatar: a.avatar,
      isOn: !!a.is_on,
      access: !!a.access_allowed,
      status,
      lastCheckAt: a.last_check_at,
      lastActivity: a.last_activity,
      lastActivityAt: a.last_activity_at,
      tokenActive,
      tokenExpires: a.never_expire || !settings.token_auto_expire ? null : a.api_token_expires,
      neverExpire: !!a.never_expire,
      email: a.email,
      lastMessage: a.last_message || null,
      lastMessageAt: a.last_message_at || null,
      webhookUrl: a.webhook_url || '',
      webhookEnabled: !!a.webhook_enabled,
      userRole: 'agent',
    };
    if (includePassword) {
      out.savedPassword = a.pw_enc ? await unsealSecret(a.pw_enc, jwtSecret) : null;
    }
    return out;
  }

  async function listAgentsDetailed({ includePassword = false } = {}) {
    const adminId = (await ensureAdminId()) || 1;
    const rows = await db.all(
      `SELECT ag.*, u.name, u.email, u.avatar,
        (SELECT body FROM messages m WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id) ORDER BY m.id DESC LIMIT 1) AS last_message,
        (SELECT created_at FROM messages m WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id) ORDER BY m.id DESC LIMIT 1) AS last_message_at
       FROM agents ag JOIN users u ON u.id = ag.user_id
       ORDER BY ag.id ASC`,
      [adminId, adminId, adminId, adminId]
    );
    return Promise.all(rows.map((r) => agentDTO(r, { includePassword })));
  }

  async function listUsersDetailed() {
    const adminId = (await ensureAdminId()) || 1;
    const s = await getSettings();
    const rawMin = Number(s.session_timeout);
    const timeoutMin = rawMin === 0 ? 15 : Math.max(1, rawMin || 15);
    const rows = await db.all(
      `SELECT u.*,
        (SELECT body FROM messages m WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id) ORDER BY m.id DESC LIMIT 1) AS last_message,
        (SELECT created_at FROM messages m WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id) ORDER BY m.id DESC LIMIT 1) AS last_message_at
       FROM users u
       WHERE u.role = 'user'
       ORDER BY COALESCE(u.last_seen, u.created_at) DESC, u.id DESC`,
      [adminId, adminId, adminId, adminId]
    );
    return rows.map((u) => {
      const seenMs = u.last_seen ? new Date(u.last_seen).getTime() : 0;
      const isOnline = !!seenMs && u.online_status !== 0 && (Date.now() - seenMs) <= timeoutMin * 60000;
      return {
        id: u.id,
        userId: u.id,
        name: u.name,
        email: u.email,
        role: 'User',
        avatar: u.avatar || '/assets/avatars/user-default.svg',
        status: isOnline ? 'Online' : 'Offline',
        lastSeen: u.last_seen,
        lastMessage: u.last_message || null,
        lastMessageAt: u.last_message_at || u.last_seen || u.created_at,
        userRole: 'user',
      };
    });
  }

  async function ensureAdminId() {
    const a = await db.get(`SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1`);
    return a && a.id;
  }

  async function insertMessage({ senderId, receiverId, type = 'text', body = null, payload = null, fileId = null }) {
    const r = await db.run(
      `INSERT INTO messages (sender_id, receiver_id, type, body, payload, file_id, created_at) VALUES (?,?,?,?,?,?,?)`,
      [senderId, receiverId, type, body, payload ? JSON.stringify(payload) : null, fileId, nowIso()]
    );
    return r.insertId;
  }

  async function messageDTO(m, viewerId) {
    let file = null;
    if (m.file_id) {
      const f = await db.get('SELECT * FROM files WHERE id = ?', [m.file_id]);
      if (f) {
        file = {
          id: f.id, name: f.name, mime: f.mime, size: f.size,
          url: `/api/files/${f.id}`, thumb: f.thumb_key ? `/api/files/${f.id}/thumb` : null,
        };
      }
    }
    let payload = null;
    if (m.payload) { try { payload = JSON.parse(m.payload); } catch { payload = null; } }
    return {
      id: m.id, senderId: m.sender_id, receiverId: m.receiver_id, type: m.type,
      body: m.body, payload, file, createdAt: m.created_at, seenAt: m.seen_at || null, mine: m.sender_id === viewerId,
    };
  }

  async function canChat(viewer, peerId) {
    if (viewer.role === 'admin') {
      const peer = await db.get('SELECT id, role FROM users WHERE id = ?', [peerId]);
      return peer && (peer.role === 'agent' || peer.role === 'user');
    }
    const adminId = await ensureAdminId();
    return Number(peerId) === Number(adminId);
  }

  async function peerDTO(peer) {
    if (!peer) return null;
    if (peer.role === 'agent') {
      const ag = await db.get('SELECT * FROM agents WHERE user_id = ?', [peer.id]);
      const settings = await getSettings();
      const status = ag ? computeStatus(ag, Number(settings.check_interval) || 30) : 'Offline';
      return {
        id: peer.id, name: peer.name, role: peer.role, title: ag ? ag.role_title : 'Agent',
        avatar: peer.avatar || '/assets/avatars/agent1.png', status, subtitle: status,
        lastActivity: ag ? ag.last_activity : null,
      };
    }
    if (peer.role === 'admin') {
      const online = peer.online_status === 0 ? 'Offline' : 'Online';
      return {
        id: peer.id,
        name: peer.name || 'Admin',
        role: 'admin',
        title: 'Administrator',
        avatar: peer.avatar || AVATARS.admin,
        status: online,
        subtitle: online,
      };
    }
    const s = await getSettings();
    const rawMin = Number(s.session_timeout);
    const timeoutMin = rawMin === 0 ? 15 : Math.max(1, rawMin || 15);
    const seenMs = peer.last_seen ? new Date(peer.last_seen).getTime() : 0;
    const isOnline = !!seenMs && peer.online_status !== 0 && (Date.now() - seenMs) <= timeoutMin * 60000;
    const uStatus = isOnline ? 'Online' : 'Offline';
    return { id: peer.id, name: peer.name, role: 'user', title: 'User', avatar: peer.avatar || '/assets/avatars/user-default.svg', status: uStatus, subtitle: uStatus };
  }

  function buildDefaultPushUrl(appOrigin) {
    const cleanOrigin = String(appOrigin || '').replace(/\/+$/, '');
    return `${cleanOrigin}/api/push/feed?key=${randomToken(24)}`;
  }

  async function ensureDefaultPushUrl(appOrigin) {
    await ensureSecurityTables();
    const s = await getSettings();
    const cur = String(s.push_webhook_url || '').trim();
    if (cur) return cur;
    if (!appOrigin) return '';
    const nextUrl = buildDefaultPushUrl(appOrigin);
    await db.run('UPDATE settings SET push_webhook_url = ? WHERE id = 1', [nextUrl]).catch(() => {});
    return nextUrl;
  }

  async function settingsPayload(opts = false, appOrigin = null) {
    const includeAdmin = typeof opts === 'boolean' ? opts : !!opts?.includeAdmin;
    const includeWebhook = typeof opts === 'boolean' ? opts : !!opts?.includeWebhook;
    const s = await getSettings();
    let pushWebhookUrl = s.push_webhook_url || '';
    if ((includeAdmin || includeWebhook) && appOrigin && !pushWebhookUrl) {
      pushWebhookUrl = await ensureDefaultPushUrl(appOrigin);
    }
    return {
      panelName: s.panel_name,
      ...(includeAdmin
        ? {
            adminEmail: s.admin_email,
          }
        : {}),
      ...(includeAdmin || includeWebhook
        ? {
            adminId: await ensureAdminId(),
            pushWebhookUrl,
            outboundWebhookUrl: s.outbound_webhook_url || '',
            outboundWebhookEnabled: !!s.outbound_webhook_enabled,
          }
        : {}),
      cronEnabled: !!s.cron_enabled,
      checkInterval: Number(s.check_interval),
      checkpoint: intervalLabel(Number(s.check_interval)),
      intervalShort: intervalShort(Number(s.check_interval)),
      sessionTimeout: Number(s.session_timeout),
      tokenAutoExpire: !!s.token_auto_expire,
      storageLimitGb: Number(s.storage_limit_gb),
    };
  }

  async function storageInfo() {
    const s = await getSettings();
    const capGb = Math.max(1, Number(storageHardCapGb) || 9);
    const limitGb = Math.min(Number(s.storage_limit_gb) || capGb, capGb);
    const realRow = await db.get(`SELECT COALESCE(SUM(size),0) AS total FROM files WHERE key NOT LIKE 'archive-%'`);
    const dbUsed = Number(realRow?.total || 0);
    const live = typeof store.bucketUsage === 'function' ? await store.bucketUsage().catch(() => null) : null;
    const usedBytes = live ? Number(live.bytes || 0) : dbUsed;
    const limit = limitGb * 1024 * 1024 * 1024;
    const remainingBytes = Math.max(0, limit - usedBytes);
    const remainingGb = Math.round((remainingBytes / (1024 ** 3)) * 100) / 100;
    let connected = true;
    try { connected = await store.health(); } catch { connected = false; }
    return {
      usedBytes,
      realUsedBytes: usedBytes,
      limitBytes: limit,
      limitGb,
      remainingBytes,
      remainingGb,
      bucketObjects: live ? live.objects : null,
      source: live ? 'r2-live' : 'db',
      hardCapGb: capGb,
      retentionDays: Math.max(1, Number(retentionDays) || 2),
      percent: Math.min(100, Math.round((usedBytes / limit) * 1000) / 10),
      connected,
      provider: 'Cloudflare R2',
      database: 'Cloudflare D1',
      cron: intervalLabel(Number(s.check_interval)),
      cronEnabled: !!s.cron_enabled,
    };
  }

  async function saveFileRecord({ bytes, name, mime, ownerId, thumbBytes, thumbMime, imagesOnly = false }) {
    validateUploadFile({ bytes, name, mime, imagesOnly });
    const capGb = Math.max(1, Number(storageHardCapGb) || 9);
    const days = Math.max(1, Number(retentionDays) || 2);
    const hardCapBytes = capGb * 1024 * 1024 * 1024;
    const realRow = await db.get(`SELECT COALESCE(SUM(size),0) AS total FROM files WHERE key NOT LIKE 'archive-%'`);
    const live = typeof store.bucketUsage === 'function' ? await store.bucketUsage().catch(() => null) : null;
    const realUsed = Math.max(Number(realRow?.total || 0), live ? Number(live.bytes || 0) : 0);
    const incoming = bytes.byteLength + (thumbBytes?.byteLength || 0);
    if (realUsed + incoming > hardCapBytes) {
      const err = new Error(`Storage hard cap reached (${capGb} GB max). Older uploads auto-delete after ${days} day(s).`);
      err.status = 413;
      throw err;
    }
    const key = `${Date.now()}-${randomToken(10)}.${extOf(name) || 'bin'}`;
    await store.put(key, bytes, mime);
    let thumbKey = null;
    if (thumbBytes && thumbBytes.byteLength) {
      thumbKey = `thumb-${key}.${extOf(name) === 'jpg' ? 'jpg' : 'jpg'}`;
      await store.put(thumbKey, thumbBytes, thumbMime || 'image/jpeg');
    }
    const r = await db.run(
      'INSERT INTO files (key, name, mime, size, owner_id, thumb_key, created_at) VALUES (?,?,?,?,?,?,?)',
      [key, name, mime, bytes.byteLength, ownerId, thumbKey, nowIso()]
    );
    return { id: r.insertId, key, name, mime, size: bytes.byteLength, thumbKey };
  }

  async function recordWebhookDelivery({ event, targetUrl, statusCode = null, success = false, attempts = 1, detail = null }) {
    await ensureSecurityTables();
    await db.run(
      'INSERT INTO webhook_deliveries (event, target_url, status_code, success, attempts, detail, created_at) VALUES (?,?,?,?,?,?,?)',
      [String(event || 'message.created'), String(targetUrl || '').slice(0, 500), statusCode, success ? 1 : 0, Number(attempts || 1), detail ? String(detail).slice(0, 180) : null, nowIso()]
    ).catch(() => {});
    await db.run('DELETE FROM webhook_deliveries WHERE id <= (SELECT MAX(id) - 50 FROM webhook_deliveries)').catch(() => {});
  }

  async function listWebhookDeliveries() {
    await ensureSecurityTables();
    const rows = await db.all('SELECT id, event, target_url, status_code, success, attempts, detail, created_at FROM webhook_deliveries ORDER BY id DESC LIMIT 20');
    return rows.map((r) => ({
      id: r.id,
      event: r.event,
      targetUrl: r.target_url,
      statusCode: r.status_code,
      success: !!r.success,
      attempts: r.attempts,
      detail: r.detail,
      createdAt: r.created_at,
    }));
  }

  async function syncBridgeToken({ action = 'pin', tokenHash, agentId = null, agentUserId = null, all = false } = {}) {
    if (!webhookSecret || !tokenHash) return;
    try {
      const s = await getSettings();
      const targets = new Set();
      if (s.outbound_webhook_enabled && s.outbound_webhook_url) targets.add(String(s.outbound_webhook_url).trim());
      if (agentId) {
        const ag = await db.get('SELECT webhook_url, webhook_enabled FROM agents WHERE id = ?', [agentId]);
        if (ag?.webhook_enabled && ag?.webhook_url) targets.add(String(ag.webhook_url).trim());
      }
      const endpoint = action === 'revoke' ? '/admin/revoke' : '/admin/pin';
      const bodyStr = JSON.stringify({ tokenHash, agentId, agentUserId, all });
      const sig = await hmacSha256Hex(bodyStr, webhookSecret);
      for (const hookUrl of targets) {
        let u;
        try { u = new URL(hookUrl); } catch { continue; }
        if (!u.pathname.endsWith('/webhook')) continue;
        const adminUrl = `${u.origin}${u.pathname.slice(0, -'/webhook'.length)}${endpoint}`;
        await fetch(adminUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goad-signature': sig },
          body: bodyStr,
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
        }).catch(() => {});
      }
    } catch { }
  }

  async function dispatchPushWebhook({ targetUrl, payloadObj, maxRetries = 3 }) {
    if (!targetUrl || !webhookSecret) {
      const errDetail = 'Missing webhook URL or WEBHOOK_SECRET';
      await recordWebhookDelivery({ event: payloadObj.event, targetUrl: targetUrl || 'not-set', statusCode: null, success: false, attempts: 0, detail: errDetail });
      return { ok: false, statusCode: null, attempts: 0, error: errDetail };
    }
    const rawBody = JSON.stringify(payloadObj);
    const sig = await hmacSha256Hex(rawBody, webhookSecret);
    const allDelays = [0, 400, 1200, 2500];
    const delaysMs = allDelays.slice(0, Math.max(1, Number(maxRetries || 0) + 1));
    let lastStatus = null;
    let lastErr = null;
    let usedAttempts = 0;
    for (let attempt = 0; attempt < delaysMs.length; attempt++) {
      if (delaysMs[attempt] > 0) {
        await new Promise((r) => setTimeout(r, delaysMs[attempt]));
      }
      usedAttempts = attempt + 1;
      try {
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'x-goad-signature': sig,
            'x-goad-event': payloadObj.event || 'message.created',
            'x-goad-delivery-attempt': String(usedAttempts),
          },
          body: rawBody,
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
        });
        lastStatus = res.status;
        if (res.ok) {
          let detail = 'Delivered';
          const resText = await res.text().catch(() => '');
          let parsed = null;
          if (resText) { try { parsed = JSON.parse(resText); } catch { } }
          if (parsed && typeof parsed.pushedClients === 'number') {
            if (parsed.pushedClients === 0) {
              detail = 'Delivered to bridge (WARNING: 0 live agent streams connected)';
              await auditLog('push_webhook_no_clients', { targetId: payloadObj.chatId, detail: `event=${payloadObj.event},bridgeClients=0` });
            } else {
              detail = `Delivered (${parsed.pushedClients} live stream${parsed.pushedClients === 1 ? '' : 's'})`;
            }
          }
          await recordWebhookDelivery({ event: payloadObj.event, targetUrl, statusCode: res.status, success: true, attempts: usedAttempts, detail });
          await auditLog('push_webhook_sent', { targetId: payloadObj.chatId, detail: `attempts=${usedAttempts},status=${res.status}` });
          return { ok: true, statusCode: res.status, attempts: usedAttempts, pushedClients: parsed?.pushedClients };
        }
        lastErr = `HTTP ${res.status}`;
      } catch (err) {
        lastErr = err && err.message ? err.message : String(err);
      }
    }
    await recordWebhookDelivery({
      event: payloadObj.event,
      targetUrl,
      statusCode: lastStatus,
      success: false,
      attempts: usedAttempts,
      detail: lastErr || `status=${lastStatus ?? 'network'}`,
    });
    await auditLog('push_webhook_failed', {
      targetId: payloadObj.chatId,
      detail: `attempts=${usedAttempts},status=${lastStatus ?? 'network'}${lastErr ? ',' + lastErr.slice(0, 60) : ''}`,
    });
    return { ok: false, statusCode: lastStatus, attempts: usedAttempts, error: lastErr || 'Delivery failed' };
  }

  async function schedulePushWebhook({ appOrigin, dto, senderUser, peerId, ctx }) {
    try {
      await ensureSecurityTables();
      const s = await getSettings();
      const chatId = senderUser.role === 'admin' ? peerId : senderUser.id;
      const payloadObj = {
        event: 'message.created',
        chatId,
        messageId: dto.id,
        sender: {
          id: senderUser.id,
          name: senderUser.name,
          email: senderUser.email,
          role: senderUser.role,
        },
        receiverId: peerId,
        type: dto.type,
        body: dto.body || null,
        ...(dto.file ? { file: { id: dto.file.id, name: dto.file.name, mime: dto.file.mime, size: dto.file.size } } : {}),
        time: dto.createdAt,
      };

      // 1. Keep existing /api/push/feed (or push_webhook_url) working identically
      const rawUrl = await ensureDefaultPushUrl(appOrigin);
      if (rawUrl) {
        const check = validatePushWebhookUrl(rawUrl, appOrigin, { allowBuiltin: true });
        if (check.url && check.builtin) {
          const rawBody = JSON.stringify(payloadObj);
          const sig = await hmacSha256Hex(rawBody, webhookSecret || jwtSecret);
          await db.run(
            'INSERT INTO push_events (chat_id, message_id, event, payload_json, signature, created_at) VALUES (?,?,?,?,?,?)',
            [chatId, dto.id, payloadObj.event, rawBody, sig, nowIso()]
          );
          await db.run('DELETE FROM push_events WHERE id <= (SELECT MAX(id) - 500 FROM push_events)').catch(() => {});
          await auditLog('push_webhook_sent', { targetId: chatId, detail: 'feed=builtin,status=200' });
        } else if (check.url && !check.builtin && webhookSecret) {
          const job = dispatchPushWebhook({ targetUrl: check.url, payloadObj }).catch(() => {});
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
        }
      }

      // 2. Direct Outbound Webhook & 3. Per-agent Direct Outbound Webhook
      const dispatched = new Set();
      if (rawUrl && !String(rawUrl).includes('/api/push/feed')) dispatched.add(String(rawUrl).trim());
      const queueOutbound = async (target, label) => {
        if (!webhookSecret) {
          await recordWebhookDelivery({ event: payloadObj.event, targetUrl: target || 'not-set', statusCode: null, success: false, attempts: 0, detail: 'Error: WEBHOOK_SECRET missing on GOAD server' });
          return;
        }
        if (!target) {
          await recordWebhookDelivery({ event: payloadObj.event, targetUrl: 'not-set', statusCode: null, success: false, attempts: 0, detail: `Error: ${label} enabled without a URL` });
          return;
        }
        const check = validatePushWebhookUrl(target, appOrigin, { allowBuiltin: false });
        if (check.error || !check.url) {
          await recordWebhookDelivery({ event: payloadObj.event, targetUrl: target, statusCode: null, success: false, attempts: 0, detail: check.error || `Invalid ${label} URL` });
          return;
        }
        if (dispatched.has(check.url)) return;
        dispatched.add(check.url);
        const job = dispatchPushWebhook({ targetUrl: check.url, payloadObj, maxRetries: 3 }).catch(async (err) => {
          await recordWebhookDelivery({ event: payloadObj.event, targetUrl: check.url, statusCode: null, success: false, attempts: 1, detail: `${label} exception: ${err?.message || err}` }).catch(() => {});
        });
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
      };
      if (s.outbound_webhook_enabled) await queueOutbound(s.outbound_webhook_url, 'Outbound Webhook');
      const agHook = await db.get('SELECT webhook_url, webhook_enabled FROM agents WHERE user_id = ?', [chatId]).catch(() => null);
      if (agHook?.webhook_enabled && agHook.webhook_url) await queueOutbound(agHook.webhook_url, 'Agent webhook');
    } catch (err) {
      await recordWebhookDelivery({
        event: 'message.created',
        targetUrl: 'outbound-scheduler',
        statusCode: null,
        success: false,
        attempts: 0,
        detail: `Scheduler error: ${err?.message || err}`,
      }).catch(() => {});
    }
  }

  // ── Router ──────────────────────────────────────────────────────────────
  async function handle(req, url, ctx = null) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method.toUpperCase();

    if (!path.startsWith('/api/')) return null;

    try {
      // ── public
      if (path === '/api/health' && method === 'GET') {
        return json({ ok: true, time: nowIso() });
      }

      if (path === '/api/auth/login' && method === 'POST') {
        const body = await readJson(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!email || !password) return fail('Email and password are required.');
        const ip = clientIp(req);
        const ipKey = `login_ip:${ip}`;
        const pairKey = `login_pair:${ip}:${email}`;
        const acctKey = `login_acct:${email}`;
        const [lockIp, lockPair, lockAcct] = await Promise.all([isRateLocked(ipKey), isRateLocked(pairKey), isRateLocked(acctKey)]);
        if (lockIp.locked || lockPair.locked || lockAcct.locked) {
          await auditLog('login_locked', { req, detail: email });
          return fail('Too many failed login attempts. Please wait 15 minutes and try again.', 429);
        }
        const user = await db.get('SELECT * FROM users WHERE lower(email) = ?', [email]);
        if (!user || !(await verifyPassword(password, user.password_hash))) {
          const [r1, r2, r3] = await Promise.all([
            hitRateLimit(ipKey, 15, 900, 900),
            hitRateLimit(pairKey, 5, 900, 900),
            hitRateLimit(acctKey, 25, 900, 900),
          ]);
          await auditLog('login_failed', { req, detail: email });
          if (!r1.allowed || !r2.allowed || !r3.allowed) {
            return fail('Too many failed login attempts. Please wait 15 minutes and try again.', 429);
          }
          return fail('Incorrect email or password.', 401);
        }
        await Promise.all([resetRateLimit(ipKey), resetRateLimit(pairKey), resetRateLimit(acctKey)]);
        if (user.role === 'agent') {
          const ag = await db.get('SELECT * FROM agents WHERE user_id = ?', [user.id]);
          if (!ag) return fail('Agent record not found.', 403);
          if (!ag.is_on) return fail('This agent is turned off by the administrator.', 403);
          if (!ag.access_allowed) return fail('Access for this agent has been blocked.', 403);
        }
        const remember = !!body.remember;
        const needsOtp = otpRequired && user.role !== 'agent' && otpRoles.includes(user.role);
        if (needsOtp) {
          if (remember && await hasTrustedDevice(req, user)) {
            return completeLogin(user, true, req, { grantTrusted: true });
          }
          try {
            return json(await issueOtp(user, { purpose: 'login', remember }));
          } catch (err) {
            return fail(err.message || 'Could not send verification code.', 503);
          }
        }
        return completeLogin(user, remember, req, { clearTrusted: !remember });
      }

      if (path === '/api/auth/verify-otp' && method === 'POST') {
        await ensureOtpTable();
        const body = await readJson(req);
        const challengeToken = String(body.challengeToken || '');
        const code = String(body.code || '').replace(/\s+/g, '');
        if (!challengeToken || !/^\d{6}$/.test(code)) return fail('Enter the 6-digit verification code.');
        const payload = await verifyJwt(challengeToken, jwtSecret);
        const check = await verifyOtpRow({ payload, expectedPurpose: 'login', code });
        if (check.error) {
          await auditLog('otp_failed', { actorId: payload?.uid || null, req });
          return check.error;
        }
        const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
        if (!user) return fail('Account not found.', 401);
        if (user.role === 'agent') {
          const ag = await db.get('SELECT * FROM agents WHERE user_id = ?', [user.id]);
          if (!ag || !ag.is_on || !ag.access_allowed) return fail('This agent is currently unavailable.', 403);
        }
        await db.run('UPDATE email_otps SET consumed_at = ? WHERE id = ?', [nowIso(), check.otpRow.id]);
        return completeLogin(user, !!payload.remember, req, { grantTrusted: !!payload.remember, clearTrusted: !payload.remember });
      }

      if (path === '/api/auth/resend-otp' && method === 'POST') {
        await ensureOtpTable();
        const body = await readJson(req);
        const payload = await verifyJwt(String(body.challengeToken || ''), jwtSecret);
        if (!payload || !['login', 'reset'].includes(payload.purpose)) {
          return fail('Session expired — please start again.', 401);
        }
        const prev = await db.get(
          'SELECT created_at FROM email_otps WHERE id = ? AND user_id = ? AND purpose = ?',
          [payload.otpId, payload.uid, payload.purpose]
        );
        if (prev && Date.now() - new Date(prev.created_at).getTime() < 30000) {
          return fail('Please wait 30 seconds before requesting a new code.', 429);
        }
        const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
        if (!user) return fail('Account not found.', 401);
        try {
          return json(await issueOtp(user, { purpose: payload.purpose, remember: !!payload.remember }));
        } catch (err) {
          return fail(err.message || 'Could not send verification code.', 503);
        }
      }

      if (path === '/api/auth/forgot-password' && method === 'POST') {
        await ensureOtpTable();
        const body = await readJson(req);
        const email = String(body.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email address.');
        const user = await db.get('SELECT * FROM users WHERE lower(email) = ?', [email]);
        if (user && user.role === 'agent') {
          return fail('Agent passwords are managed by the workspace administrator.', 403);
        }
        if (!user) {
          return json({ ok: true, maskedEmail: maskEmail(email), expiresInSec: 600, delivery: mailer?.configured ? 'email' : 'console' });
        }
        const prev = await db.get(
          'SELECT created_at FROM email_otps WHERE user_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1',
          [user.id, 'reset']
        );
        if (prev && Date.now() - new Date(prev.created_at).getTime() < 30000) {
          return fail('Please wait 30 seconds before requesting another reset code.', 429);
        }
        try {
          const out = await issueOtp(user, { purpose: 'reset' });
          return json({ ok: true, ...out });
        } catch (err) {
          return fail(err.message || 'Could not send reset code.', 503);
        }
      }

      if (path === '/api/auth/reset-password' && method === 'POST') {
        await ensureOtpTable();
        const body = await readJson(req);
        const challengeToken = String(body.challengeToken || '');
        const code = String(body.code || '').replace(/\s+/g, '');
        const next = String(body.newPassword || '');
        const confirm = String(body.confirm || '');
        if (!/^\d{6}$/.test(code)) return fail('Enter the 6-digit verification code.');
        if (next.length < 8) return fail('New password must be at least 8 characters.');
        if (next !== confirm) return fail('Passwords do not match.');
        if (!challengeToken) return fail('Verification expired — request a new reset code.', 401);
        const payload = await verifyJwt(challengeToken, jwtSecret);
        const check = await verifyOtpRow({ payload, expectedPurpose: 'reset', code });
        if (check.error) return check.error;
        const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
        if (!user || user.role === 'agent') return fail('Account cannot be reset via email.', 403);
        await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(next), user.id]);
        await db.run('UPDATE email_otps SET consumed_at = ? WHERE id = ?', [nowIso(), check.otpRow.id]);
        await auditLog('password_reset', { actorId: user.id, req });
        return json({ ok: true, email: user.email });
      }

      if (path === '/api/auth/signup' && method === 'POST') {
        const body = await readJson(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const confirm = String(body.confirm || '');
        if (name.length < 2 || name.length > 80) return fail('Please enter your full name (2-80 characters).');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) return fail('Please enter a valid email address.');
        if (password.length < 8) return fail('Password must be at least 8 characters.');
        if (password !== confirm) return fail('Passwords do not match.');
        const existing = await db.get('SELECT id FROM users WHERE lower(email) = ?', [email]);
        if (existing) return fail('An account with this email already exists.', 409);
        const hash = await hashPassword(password);
        const now = nowIso();
        const r = await db.run(
          `INSERT INTO users (email, name, password_hash, role, avatar, last_seen, created_at) VALUES (?,?,?, 'user', ?, ?, ?)`,
          [email, name, hash, '/assets/avatars/user-default.svg', now, now]
        );
        const adminId = await ensureAdminId();
        await insertMessage({
          senderId: adminId, receiverId: r.insertId, type: 'text',
          body: `Welcome to GOAD, ${name.split(' ')[0]} 👋 Your workspace is ready. Send me a message anytime.`,
        });
        const settings = await getSettings();
        const ttl = sessionTtlSec(settings, false);
        const user = await db.get('SELECT * FROM users WHERE id = ?', [r.insertId]);
        const token = await issueSessionJwt(user, ttl, false);
        await auditLog('signup', { actorId: user.id, req, detail: 'user' });
        return json({ user: userDTO(user), redirect: '/dashboard' }, 200, { 'set-cookie': cookie(token, ttl, req) });
      }

      if (path === '/api/auth/logout' && method === 'POST') {
        const authHdr = req.headers.get('authorization') || '';
        const cookies = parseCookies(req.headers.get('cookie') || '');
        const rawTok = authHdr.toLowerCase().startsWith('bearer ') ? authHdr.slice(7).trim() : cookies[COOKIE];
        if (rawTok) {
          const payload = await verifyJwt(rawTok, jwtSecret);
          if (payload?.jti) {
            await revokeJti(payload.jti, payload.exp);
            await auditLog('logout', { actorId: payload.uid, req });
          }
        }
        return json({ ok: true }, 200, { 'set-cookie': clearCookie(req) });
      }

      // ── webhooks (token / HMAC) — no session
      async function authenticateAgentApi({ allowCookie = false, rateBucket = 'checkin_agent', limitPerMin = 10 } = {}) {
        const ip = clientIp(req);
        let isTrustedBridge = false;
        const brTs = req.headers.get('x-goad-bridge-ts') || '';
        const brSig = req.headers.get('x-goad-bridge-sig') || '';
        if (webhookSecret && brTs && brSig && Math.abs(Date.now() - Number(brTs)) <= 120000) {
          const expectedBr = await hmacSha256Hex(`bridge-auth:${brTs}`, webhookSecret);
          if (await timingSafeEqualStr(brSig, expectedBr)) isTrustedBridge = true;
        }
        if (!isTrustedBridge) {
          const failLock = await isRateLocked(`checkin_fail:${ip}`);
          if (failLock.locked) return { error: fail('Too many invalid check-in attempts. Try again later.', 429) };
        }
        const auth = req.headers.get('authorization') || '';
        const xTok = !auth ? (req.headers.get('x-agent-token') || req.headers.get('x-api-key') || '').trim() : '';
        const rawBearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
        const raw = (rawBearer || xTok).replace(/^["']+|["']+$/g, '').trim();
        if (!raw) {
          if (allowCookie) {
            const sess = await authenticate(req);
            if (!sess.error && sess.user?.role === 'agent' && sess.agent) {
              return { row: { ...sess.agent, uid: sess.user.id }, via: 'cookie' };
            }
          }
          if (!isTrustedBridge) await hitRateLimit(`checkin_fail:${ip}`, 10, 900, 900);
          await auditLog('agent_token_failed', { req, detail: 'missing' });
          return { error: fail('Missing agent token.', 401) };
        }
        const hash = await sha256Hex(raw);
        const row = await db.get(
          `SELECT ag.*, u.id AS uid FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.api_token_hash = ?`, [hash]
        );
        if (!row) {
          if (!isTrustedBridge) await hitRateLimit(`checkin_fail:${ip}`, 10, 900, 900);
          await auditLog('agent_token_failed', { req, detail: 'invalid' });
          return { error: fail('Invalid agent token.', 401) };
        }
        if (!row.is_on) return { error: fail('Agent is turned off.', 403) };
        if (!row.access_allowed) return { error: fail('Access blocked for this agent.', 403) };
        const settings = await getSettings();
        if (row.api_token_expires && !row.never_expire && settings.token_auto_expire && new Date(row.api_token_expires) <= new Date()) {
          await auditLog('agent_token_failed', { targetId: row.id, req, detail: 'expired' });
          return { error: fail('Token expired. Sign in again for a fresh token.', 401) };
        }
        if (!isTrustedBridge) {
          const rl = await hitRateLimit(`${rateBucket}:${row.id}`, limitPerMin, 60, 60);
          if (!rl.allowed) return { error: fail('Agent check-in rate limit exceeded.', 429) };
        }
        return { row, via: 'token' };
      }

      if ((path === '/api/agent/checkin' || path === '/api/agent/status') && method === 'POST') {
        const isStatusOnly = path === '/api/agent/status';
        const agAuth = await authenticateAgentApi({
          allowCookie: isStatusOnly,
          rateBucket: isStatusOnly ? 'agent_status' : 'checkin_agent',
          limitPerMin: isStatusOnly ? 30 : 10,
        });
        if (agAuth.error) return agAuth.error;
        const { row, via } = agAuth;
        const settings = await getSettings();
        const body = await readJson(req);
        const requestedStatus = normalizeAgentStatus(body.status, 'Online');
        const markSeenReq = requestedStatus === 'Seen' || !!body.seen || !!body.seenMessageId || !!body.seenUpToId;
        const status = requestedStatus === 'Seen' ? 'Online' : requestedStatus;
        const defaultActivity = status === 'Working' ? 'Working' : status === 'Testing' ? 'Testing' : status === 'Typing' ? 'Typing' : status === 'Offline' ? 'Offline' : (requestedStatus === 'Seen' ? 'Seen message' : 'Auto-check complete');
        const activity = clip(body.activity || defaultActivity, 80);
        const now = nowIso();
        await db.run(
          'UPDATE agents SET last_check_at = ?, last_status = ?, last_activity = ?, last_activity_at = ? WHERE id = ?',
          [now, status, activity, now, row.id]
        );
        let seenResult = null;
        if (markSeenReq) {
          const upToId = Number(body.seenUpToId || body.seenMessageId || 0) || null;
          seenResult = await markIncomingSeen({ receiverId: row.uid, upToId, seenAt: now });
        }
        if (body.message) {
          const adminId = await ensureAdminId();
          const msgText = String(body.message).slice(0, 4000);
          const msgId = await insertMessage({ senderId: row.uid, receiverId: adminId, type: 'text', body: msgText });
          const senderUser = await db.get('SELECT * FROM users WHERE id = ?', [row.uid]);
          const mRow = await db.get('SELECT * FROM messages WHERE id = ?', [msgId]);
          if (senderUser && mRow) {
            await schedulePushWebhook({
              appOrigin: url.origin,
              dto: await messageDTO(mRow, row.uid),
              senderUser,
              peerId: adminId,
              ctx,
            });
          }
        }
        let tokenExpired = false;
        if (!isStatusOnly && via === 'token' && settings.token_auto_expire && !row.never_expire) {
          await db.run('UPDATE agents SET api_token_expires = ?, api_token_enc = NULL WHERE id = ?', [now, row.id]);
          tokenExpired = true;
        } else if (row.api_token_expires && (row.never_expire || !settings.token_auto_expire)) {
          await db.run('UPDATE agents SET api_token_expires = NULL WHERE id = ?', [row.id]).catch(() => {});
        }
        return json({
          ok: true,
          checkedAt: now,
          status,
          activity,
          tokenExpired,
          ...(seenResult ? { seenAt: seenResult.seenAt, seenCount: seenResult.updated } : {}),
        });
      }

      if (path === '/api/agent/seen' && method === 'POST') {
        const agAuth = await authenticateAgentApi({ allowCookie: true, rateBucket: 'agent_seen', limitPerMin: 30 });
        if (agAuth.error) return agAuth.error;
        const { row } = agAuth;
        const body = await readJson(req);
        const upToId = Number(body.upToId || body.messageId || 0) || null;
        const now = nowIso();
        const r = await markIncomingSeen({ receiverId: row.uid, upToId, seenAt: now });
        await db.run(
          'UPDATE agents SET last_check_at = COALESCE(last_check_at, ?), last_activity_at = ? WHERE id = ?',
          [now, now, row.id]
        ).catch(() => {});
        return json({ ok: true, seenAt: r.seenAt, updated: r.updated });
      }

      if (path === '/api/agent/webhook' && method === 'GET') {
        const agAuth = await authenticateAgentApi({ allowCookie: true, rateBucket: 'agent_webhook_read', limitPerMin: 60 });
        if (agAuth.error) return agAuth.error;
        const { row } = agAuth;
        const s = await getSettings();
        const pushFeedUrl = await ensureDefaultPushUrl(url.origin);
        return json({
          ok: true,
          agentId: row.id,
          agentUserId: row.uid,
          globalWebhook: { url: s.outbound_webhook_url || '', enabled: !!s.outbound_webhook_enabled },
          agentWebhook: { url: row.webhook_url || '', enabled: !!row.webhook_enabled },
          pushFeedUrl,
          deliveries: await listWebhookDeliveries(),
        });
      }

      if (path === '/api/agent/webhook' && ['POST', 'PUT', 'PATCH'].includes(method)) {
        const agAuth = await authenticateAgentApi({ allowCookie: true, rateBucket: 'agent_webhook_write', limitPerMin: 20 });
        if (agAuth.error) return agAuth.error;
        const { row } = agAuth;
        const body = await readJson(req);
        const rawNextUrl = body.url !== undefined ? body.url : body.outboundWebhookUrl;
        let nextUrl = row.webhook_url || '';
        let nextEnabled = row.webhook_enabled ? 1 : 0;
        if (body.enabled !== undefined) nextEnabled = body.enabled ? 1 : 0;
        else if (body.outboundWebhookEnabled !== undefined) nextEnabled = body.outboundWebhookEnabled ? 1 : 0;
        if (rawNextUrl !== undefined) {
          const trimmed = String(rawNextUrl || '').trim();
          if (trimmed) {
            const ov = validatePushWebhookUrl(trimmed, url.origin, { allowBuiltin: false });
            if (ov.error) return fail(ov.error);
            if (!webhookSecret) return fail('WEBHOOK_SECRET must be configured on the server before saving a webhook URL.');
            nextUrl = ov.url;
            if (body.enabled === undefined && body.outboundWebhookEnabled === undefined) nextEnabled = 1;
          } else {
            nextUrl = '';
            nextEnabled = 0;
          }
        }
        if (nextEnabled && !nextUrl) return fail('Please enter a valid HTTPS webhook URL before enabling Direct Push.');
        await db.run('UPDATE agents SET webhook_url = ?, webhook_enabled = ? WHERE id = ?', [nextUrl || null, nextEnabled, row.id]);
        await auditLog('agent_webhook_updated', { actorId: row.uid, targetId: row.id, req, detail: `enabled=${nextEnabled}` });
        return json({ ok: true, agentWebhook: { url: nextUrl, enabled: !!nextEnabled } });
      }

      if (path === '/api/agent/webhook/test' && method === 'POST') {
        const agAuth = await authenticateAgentApi({ allowCookie: true, rateBucket: 'agent_webhook_test', limitPerMin: 15 });
        if (agAuth.error) return agAuth.error;
        const { row } = agAuth;
        const s = await getSettings();
        const target = String(row.webhook_url || s.outbound_webhook_url || '').trim();
        if (!target) return fail('Configure a webhook URL first (POST /api/agent/webhook or Admin Settings).');
        if (!webhookSecret) return fail('WEBHOOK_SECRET must be configured on the server.');
        const check = validatePushWebhookUrl(target, url.origin, { allowBuiltin: false });
        if (check.error || !check.url) return fail(check.error || 'Invalid webhook URL.');
        const uRow = await db.get('SELECT id, name, email, role FROM users WHERE id = ?', [row.uid]);
        const adminId = await ensureAdminId();
        const testPayload = {
          event: 'webhook.test',
          chatId: row.uid,
          messageId: 0,
          sender: { id: row.uid, name: uRow?.name || row.agent_code, email: uRow?.email || '', role: 'agent' },
          receiverId: adminId || 1,
          type: 'text',
          body: `GOAD Manager Outbound Webhook test event (${uRow?.name || row.agent_code})`,
          time: nowIso(),
        };
        const t0 = Date.now();
        const result = await dispatchPushWebhook({ targetUrl: check.url, payloadObj: testPayload, maxRetries: 0 });
        return json({
          ok: result.ok,
          targetUrl: check.url,
          statusCode: result.statusCode,
          latencyMs: Date.now() - t0,
          error: result.error || null,
          deliveries: await listWebhookDeliveries(),
        }, result.ok ? 200 : 502);
      }

      if (path === '/api/agent/webhook/deliveries' && method === 'GET') {
        const agAuth = await authenticateAgentApi({ allowCookie: true, rateBucket: 'agent_webhook_read', limitPerMin: 60 });
        if (agAuth.error) return agAuth.error;
        return json({ ok: true, deliveries: await listWebhookDeliveries() });
      }

      if (path.startsWith('/api/webhook/agent/') && method === 'POST') {
        const id = Number(path.split('/').pop());
        const rawBody = await req.text();
        const sig = req.headers.get('x-goad-signature') || '';
        if (!webhookSecret) return fail('Webhooks disabled.', 403);
        const expected = await hmacSha256Hex(rawBody, webhookSecret);
        if (!(await timingSafeEqualStr(sig, expected))) return fail('Invalid signature.', 401);
        const ag = await db.get('SELECT * FROM agents WHERE id = ?', [id]);
        if (!ag) return fail('Agent not found.', 404);
        if (!ag.is_on || !ag.access_allowed) return fail('Agent unavailable.', 403);
        let body = {};
        try { body = JSON.parse(rawBody); } catch { }
        const adminId = await ensureAdminId();
        const msgId = await insertMessage({
          senderId: ag.user_id, receiverId: adminId, type: body.type || 'text',
          body: body.body || null, payload: body.payload || null,
        });
        await db.run('UPDATE agents SET last_activity = ?, last_activity_at = ? WHERE id = ?',
          [clip(body.body || 'Webhook event', 80), nowIso(), ag.id]);
        return json({ ok: true, messageId: msgId });
      }

      if (path === '/api/webhook/bridge-log' && method === 'POST') {
        const rawBody = await req.text();
        const sig = req.headers.get('x-goad-signature') || '';
        if (!webhookSecret) return fail('Webhooks disabled.', 403);
        const expected = await hmacSha256Hex(rawBody, webhookSecret);
        if (!(await timingSafeEqualStr(sig, expected))) return fail('Invalid signature.', 401);
        let body = {};
        try { body = JSON.parse(rawBody); } catch { }
        await recordWebhookDelivery({
          event: String(body.event || 'bridge.error').slice(0, 80),
          targetUrl: String(body.targetUrl || 'bridge').slice(0, 500),
          statusCode: body.statusCode === undefined ? null : Number(body.statusCode),
          success: !!body.success,
          attempts: Number(body.attempts || 1),
          detail: String(body.detail || 'Bridge reported failure').slice(0, 180),
        });
        await auditLog(body.success ? 'bridge_event' : 'bridge_failure', {
          targetId: body.agentId ? Number(body.agentId) : null,
          req,
          detail: String(body.detail || body.event || 'bridge').slice(0, 180),
        });
        return json({ ok: true });
      }

      if (path === '/api/push/feed' && method === 'GET') {
        await ensureSecurityTables();
        const auth = req.headers.get('authorization') || '';
        const bearerKey = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
        const providedKey = (url.searchParams.get('key') || bearerKey || '').trim();
        const s = await getSettings();
        let expectedKey = '';
        try {
          const u = new URL(String(s.push_webhook_url || ''));
          if (u.pathname === '/api/push/feed') expectedKey = u.searchParams.get('key') || '';
        } catch { }
        if (!providedKey || !expectedKey || !(await timingSafeEqualStr(providedKey, expectedKey))) {
          return fail('Invalid push feed key.', 401);
        }
        const after = Math.max(0, Number(url.searchParams.get('after') || req.headers.get('last-event-id') || 0));
        const wantStream = url.searchParams.get('stream') === '1' || (req.headers.get('accept') || '').includes('text/event-stream');
        const mapRow = (r) => {
          let p = {};
          try { p = JSON.parse(r.payload_json); } catch { }
          return { id: r.id, signature: r.signature, ...p };
        };
        if (wantStream) {
          const encStream = new TextEncoder();
          let cursor = after;
          let closed = false;
          const stream = new ReadableStream({
            async start(controller) {
              const sendChunk = (txt) => { if (!closed) controller.enqueue(encStream.encode(txt)); };
              sendChunk(': connected\n\n');
              const deadline = Date.now() + 20000;
              while (!closed && Date.now() < deadline && !req.signal?.aborted) {
                const rows = await db.all('SELECT * FROM push_events WHERE id > ? ORDER BY id ASC LIMIT 50', [cursor]).catch(() => []);
                for (const r of rows) {
                  cursor = r.id;
                  sendChunk(`id: ${r.id}\nevent: ${r.event}\ndata: ${JSON.stringify(mapRow(r))}\n\n`);
                }
                await new Promise((res) => setTimeout(res, 1000));
              }
              if (!closed) { closed = true; controller.close(); }
            },
            cancel() { closed = true; },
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
        const rows = await db.all('SELECT * FROM push_events WHERE id > ? ORDER BY id ASC LIMIT 100', [after]);
        const events = rows.map(mapRow);
        const lastId = events.length ? events[events.length - 1].id : after;
        return json({ ok: true, count: events.length, lastId, events });
      }

      if (path === '/api/cron/run' && method === 'POST') {
        if (!cronSecret) return fail('Cron disabled.', 403);
        const given = req.headers.get('x-cron-secret') || '';
        if (!(await timingSafeEqualStr(given, cronSecret))) return fail('Forbidden', 403);
        const result = await runCronJob();
        return json({ ok: true, ...result });
      }

      // ── authenticated from here
      const auth = await authenticate(req);
      if (auth.error) return auth.error;
      const { user } = auth;
      const withCookie = (res) => {
        if (auth.setCookie) res.headers.append('set-cookie', auth.setCookie);
        return res;
      };

      if (path === '/api/me' && method === 'GET') {
        const s = await settingsPayload({ includeAdmin: user.role === 'admin', includeWebhook: user.role === 'admin' || user.role === 'agent' }, url.origin);
        let agent = null;
        if (user.role === 'agent') {
          const row = await db.get('SELECT ag.*, u.name, u.email, u.avatar FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.user_id = ?', [user.id]);
          agent = row ? await agentDTO(row) : null;
        }
        const adminId = await ensureAdminId();
        const adminUser = adminId ? await db.get('SELECT * FROM users WHERE id = ?', [adminId]) : null;
        const adminPeer = adminUser ? await peerDTO(adminUser) : null;
        return withCookie(json({ user: userDTO(user), settings: s, agent, adminId, adminPeer }));
      }

      if (path === '/api/profile' && method === 'POST') {
        const ct = req.headers.get('content-type') || '';
        let name, email, avatarId = null;
        if (ct.includes('multipart/form-data') || req.__parsedForm instanceof FormData) {
          const form = req.__parsedForm instanceof FormData ? req.__parsedForm : await req.formData();
          name = String(form.get('name') || '').trim();
          email = String(form.get('email') || '').trim().toLowerCase();
          const file = form.get('avatar');
          if (file && typeof file !== 'string' && file.size > 0) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const saved = await saveFileRecord({
              bytes, name: file.name || 'avatar.jpg', mime: file.type || mimeFromName(file.name),
              ownerId: user.id, imagesOnly: true,
            });
            avatarId = saved.id;
          }
        } else {
          const body = await readJson(req);
          name = String(body.name || '').trim();
          email = String(body.email || '').trim().toLowerCase();
        }
        if (name.length < 2 || name.length > 80) return fail('Please enter your full name (2-80 characters).');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email address.');
        const clash = await db.get('SELECT id FROM users WHERE lower(email) = ? AND id <> ?', [email, user.id]);
        if (clash) return fail('That email address is already in use.', 409);
        if (avatarId) {
          await db.run('UPDATE users SET name = ?, email = ?, avatar = ? WHERE id = ?',
            [name, email, `/api/files/${avatarId}`, user.id]);
        } else {
          await db.run('UPDATE users SET name = ?, email = ? WHERE id = ?', [name, email, user.id]);
        }
        if (user.role === 'admin') {
          await db.run('UPDATE settings SET admin_email = ? WHERE id = 1', [email]);
        }
        const fresh = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
        return withCookie(json({ user: userDTO(fresh) }));
      }

      if (path === '/api/auth/change-password' && method === 'POST') {
        const body = await readJson(req);
        const current = String(body.current || '');
        const next = String(body.newPassword || '');
        const confirm = String(body.confirm || '');
        if (!(await verifyPassword(current, user.password_hash))) return fail('Current password is incorrect.', 403);
        if (next.length < 8) return fail('New password must be at least 8 characters.');
        if (next !== confirm) return fail('New passwords do not match.');
        await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(next), user.id]);
        if (user.role === 'agent') {
          await db.run('UPDATE agents SET pw_enc = NULL WHERE user_id = ?', [user.id]).catch(() => {});
        }
        await revokeJti(auth.payload.jti, auth.payload.exp);
        await auditLog('password_changed', { actorId: user.id, req });
        return json({ ok: true, requireRelogin: true }, 200, { 'set-cookie': clearCookie(req) });
      }

      if (path === '/api/preferences' && method === 'POST') {
        const body = await readJson(req);
        await db.run('UPDATE users SET email_notifications = ?, online_status = ? WHERE id = ?',
          [body.emailNotifications ? 1 : 0, body.onlineStatus ? 1 : 0, user.id]);
        const fresh = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
        return withCookie(json({ user: userDTO(fresh) }));
      }

      // ── storage / settings
      if (path === '/api/storage' && method === 'GET') {
        const info = await storageInfo();
        if (user.role !== 'admin') return withCookie(json({ limitGb: info.limitGb, percent: 0, cron: info.cron }));
        return withCookie(json(info));
      }

      if (path === '/api/settings' && method === 'GET') {
        if (user.role === 'user') return withCookie(json({ settings: await settingsPayload(false) }));
        if (user.role === 'agent') {
          const row = await db.get('SELECT ag.*, u.name, u.email, u.avatar FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.user_id = ?', [user.id]);
          return withCookie(json({
            settings: await settingsPayload({ includeAdmin: false, includeWebhook: true }, url.origin),
            agent: row ? await agentDTO(row) : null,
            webhookDeliveries: await listWebhookDeliveries(),
          }));
        }
        return withCookie(json({
          settings: await settingsPayload(true, url.origin),
          agents: await listAgentsDetailed({ includePassword: true }),
          users: await listUsersDetailed(),
          webhookDeliveries: await listWebhookDeliveries(),
        }));
      }

      if (path === '/api/webhook-deliveries' && method === 'GET') {
        if (user.role !== 'admin' && user.role !== 'agent') return fail('Admins and agents only.', 403);
        return withCookie(json({ deliveries: await listWebhookDeliveries() }));
      }

      if (path === '/api/settings/webhook-test' && method === 'POST') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const s = await getSettings();
        const savedUrl = String(s.outbound_webhook_url || '').trim();
        if (!savedUrl) return fail('Save an Outbound Webhook URL first before sending a test event.');
        if (!webhookSecret) return fail('WEBHOOK_SECRET must be configured on the server.');
        const check = validatePushWebhookUrl(savedUrl, url.origin, { allowBuiltin: false });
        if (check.error || !check.url) return fail(check.error || 'Invalid saved Outbound Webhook URL.');
        const adminId = await ensureAdminId();
        const testPayload = {
          event: 'webhook.test',
          chatId: adminId || user.id,
          messageId: 0,
          sender: { id: user.id, name: user.name, email: user.email, role: user.role },
          receiverId: adminId || user.id,
          type: 'text',
          body: 'GOAD Manager Outbound Webhook test event',
          time: nowIso(),
        };
        const t0 = Date.now();
        const result = await dispatchPushWebhook({ targetUrl: check.url, payloadObj: testPayload, maxRetries: 0 });
        return withCookie(json({
          ok: result.ok,
          statusCode: result.statusCode,
          latencyMs: Date.now() - t0,
          error: result.error || null,
          deliveries: await listWebhookDeliveries(),
        }, result.ok ? 200 : 502));
      }

      if (path === '/api/settings/push-url' && method === 'POST') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const nextUrl = buildDefaultPushUrl(url.origin);
        await db.run('UPDATE settings SET push_webhook_url = ? WHERE id = 1', [nextUrl]);
        await auditLog('push_url_generated', { actorId: user.id, req });
        return withCookie(json({ ok: true, pushWebhookUrl: nextUrl }));
      }

      if (path === '/api/audit-logs' && method === 'GET') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        await ensureSecurityTables();
        const logs = await db.all('SELECT id, event, actor_id, target_id, ip, detail, created_at FROM security_logs ORDER BY id DESC LIMIT 100');
        return withCookie(json({ logs }));
      }

      if (path === '/api/settings' && method === 'POST') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const body = await readJson(req);
        const before = await getSettings();
        const panelName = String(body.panelName || before.panel_name).trim() || 'Admin Panel';
        const adminEmail = String(body.adminEmail || before.admin_email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) return fail('Please enter a valid admin email.');
        const checkInterval = [15, 30, 60].includes(Number(body.checkInterval)) ? Number(body.checkInterval) : Number(before.check_interval);
        const sessionTimeout = [0, 5, 15, 30, 60].includes(Number(body.sessionTimeout)) ? Number(body.sessionTimeout) : Number(before.session_timeout);
        let pushWebhookUrl = before.push_webhook_url || '';
        if (body.pushWebhookUrl !== undefined) {
          const trimmedPush = String(body.pushWebhookUrl || '').trim();
          if (!trimmedPush) return fail('Instant message push URL is required. Click Generate for a default URL or enter your own HTTPS URL.');
          const v = validatePushWebhookUrl(trimmedPush, url.origin);
          if (v.error) return fail(v.error);
          if (!v.builtin && !webhookSecret) return fail('WEBHOOK_SECRET must be configured on the server before saving an external push webhook URL.');
          pushWebhookUrl = v.url;
        } else if (!pushWebhookUrl) {
          pushWebhookUrl = await ensureDefaultPushUrl(url.origin);
        }
        let outboundWebhookUrl = before.outbound_webhook_url || '';
        let outboundWebhookEnabled = before.outbound_webhook_enabled ? 1 : 0;
        if (body.outboundWebhookEnabled !== undefined) {
          outboundWebhookEnabled = body.outboundWebhookEnabled ? 1 : 0;
        }
        if (body.outboundWebhookUrl !== undefined) {
          const trimmedOut = String(body.outboundWebhookUrl || '').trim();
          if (trimmedOut) {
            const ov = validatePushWebhookUrl(trimmedOut, url.origin, { allowBuiltin: false });
            if (ov.error) return fail(ov.error);
            if (!webhookSecret) return fail('WEBHOOK_SECRET must be configured on the server before saving an Outbound Webhook URL.');
            outboundWebhookUrl = ov.url;
          } else {
            outboundWebhookUrl = '';
          }
        }
        if (outboundWebhookEnabled && !outboundWebhookUrl) {
          return fail('Please enter an Outbound Webhook URL before enabling Direct Push.');
        }
        const tokenAutoExpireVal = body.tokenAutoExpire ? 1 : 0;
        await db.run(
          `UPDATE settings SET panel_name = ?, admin_email = ?, cron_enabled = ?, check_interval = ?, session_timeout = ?, token_auto_expire = ?, push_webhook_url = ?, outbound_webhook_url = ?, outbound_webhook_enabled = ? WHERE id = 1`,
          [panelName, adminEmail, body.cronEnabled ? 1 : 0, checkInterval, sessionTimeout, tokenAutoExpireVal, pushWebhookUrl || null, outboundWebhookUrl || null, outboundWebhookEnabled]
        );
        if (!tokenAutoExpireVal) {
          await db.run('UPDATE agents SET api_token_expires = NULL WHERE api_token_hash IS NOT NULL').catch(() => {});
        }
        // Update admin email on admin account too
        await db.run(`UPDATE users SET email = ? WHERE role = 'admin'`, [adminEmail]);
        // Apply per-agent switches BEFORE pinning/revoking Bridge tokens
        if (Array.isArray(body.agents)) {
          for (const a of body.agents) {
            const agent = await db.get('SELECT * FROM agents WHERE id = ?', [Number(a.id)]);
            if (!agent) continue;
            const isOn = a.isOn ? 1 : 0;
            const access = a.access ? 1 : 0;
            await db.run('UPDATE agents SET is_on = ?, access_allowed = ? WHERE id = ?', [isOn, access, agent.id]);
            if (!isOn || !access) await db.run(`UPDATE agents SET last_status = 'Offline' WHERE id = ?`, [agent.id]);
          }
        }
        if (outboundWebhookEnabled && outboundWebhookUrl) {
          const syncAgents = await db.all('SELECT id, user_id, api_token_hash, is_on, access_allowed FROM agents WHERE api_token_hash IS NOT NULL').catch(() => []);
          for (const pa of syncAgents) {
            const syncJob = syncBridgeToken({ action: (pa.is_on && pa.access_allowed) ? 'pin' : 'revoke', tokenHash: pa.api_token_hash, agentId: pa.id, agentUserId: pa.user_id });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(syncJob);
          }
        }
        // Interval change → system message into every agent chat
        let notified = 0;
        if (Number(before.check_interval) !== checkInterval) {
          const adminId = await ensureAdminId();
          const agents = await db.all(`SELECT user_id FROM agents`);
          const msg = `Check interval has been changed. You will now check every ${checkInterval} minutes.`;
          for (const ag of agents) {
            await insertMessage({ senderId: adminId, receiverId: ag.user_id, type: 'system', body: msg });
            notified++;
          }
        }
        await auditLog('settings_updated', { actorId: user.id, req, detail: `interval=${checkInterval},timeout=${sessionTimeout}` });
        return withCookie(json({ ok: true, notified, settings: await settingsPayload(true, url.origin) }));
      }

      // ── agents management (admin)
      if (path === '/api/agents' && method === 'GET') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        return withCookie(json({ agents: await listAgentsDetailed({ includePassword: true }) }));
      }

      if (path === '/api/agents' && method === 'POST') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const body = await readJson(req);
        const name = String(body.name || '').trim();
        const roleTitle = String(body.role || '').trim().slice(0, 60) || 'General';
        if (name.length < 2 || name.length > 80) return fail('Please enter an agent name (2-80 characters).');
        const count = await db.get('SELECT COUNT(*) AS c FROM agents');
        const seq = Number(count.c) + 1;
        let email = String(body.email || '').trim().toLowerCase();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email address.');
        if (!email) email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'agent'}@${AGENT_EMAIL_DOMAIN}`;
        if (await db.get('SELECT id FROM users WHERE lower(email) = ?', [email])) {
          email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'agent'}${Date.now().toString().slice(-4)}@${AGENT_EMAIL_DOMAIN}`;
        }
        const password = String(body.password || randomToken(10));
        const pwEnc = await sealSecret(password, jwtSecret);
        const avatarIdx = ((seq - 1) % 5) + 1;
        const r = await db.run(
          `INSERT INTO users (email, name, password_hash, role, avatar, created_at) VALUES (?,?,?, 'agent', ?, ?)`,
          [email, name, await hashPassword(password), `/assets/avatars/agent${avatarIdx}.jpg`, nowIso()]
        );
        const neverExpireVal = body.neverExpire === undefined ? 1 : (body.neverExpire ? 1 : 0);
        await db.run(
          `INSERT INTO agents (user_id, agent_code, role_title, is_on, access_allowed, pw_enc, never_expire, last_status, last_activity, last_activity_at)
           VALUES (?,?,?,1,1,?,?,'Offline','Awaiting first check',?)`,
          [r.insertId, name, roleTitle, pwEnc, neverExpireVal, nowIso()]
        );
        const token = await mintAgentToken(r.insertId, { permanent: !!neverExpireVal, ctx });
        const row = await db.get('SELECT ag.*, u.name, u.email, u.avatar FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.user_id = ?', [r.insertId]);
        const agOut = await agentDTO(row, { includePassword: true });
        await auditLog('agent_added', { actorId: user.id, targetId: agOut.id, req, detail: name });
        return withCookie(json({ agent: agOut, credentials: { email, password, token } }, 201));
      }

      const agentMatch = path.match(/^\/api\/agents\/(\d+)(\/(token|password))?$/);
      if (agentMatch) {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const id = Number(agentMatch[1]);
        const agent = await db.get('SELECT * FROM agents WHERE id = ?', [id]);
        if (!agent) return fail('Agent not found.', 404);
        if (method === 'GET' && agentMatch[3] === 'token') {
          const out = await getOrMintAgentToken(agent.user_id, ctx);
          if (out.rotated) await auditLog('agent_token_rotated', { actorId: user.id, targetId: id, req });
          return withCookie(json({ token: out.token, rotated: out.rotated, legacyActive: out.legacyActive }));
        }
        if (method === 'POST' && agentMatch[3] === 'token') {
          const oldHash = agent.api_token_hash;
          const token = await mintAgentToken(agent.user_id, { ctx });
          if (oldHash) {
            const revJob = syncBridgeToken({ action: 'revoke', tokenHash: oldHash, agentId: id, agentUserId: agent.user_id });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(revJob);
          }
          await auditLog('agent_token_rotated', { actorId: user.id, targetId: id, req });
          return withCookie(json({ token }));
        }
        if (method === 'POST' && agentMatch[3] === 'password') {
          const body = await readJson(req);
          const nextPw = body.generate ? randomToken(10) : String(body.newPassword || '').trim();
          if (nextPw.length < 8 || nextPw.length > 128) {
            return fail('Password must be 8-128 characters.');
          }
          const pwEnc = await sealSecret(nextPw, jwtSecret);
          await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(nextPw), agent.user_id]);
          await db.run('UPDATE agents SET pw_enc = ? WHERE id = ?', [pwEnc, id]);
          await auditLog('agent_password_changed', { actorId: user.id, targetId: id, req });
          return withCookie(json({ ok: true, password: nextPw }));
        }
        if (method === 'PATCH') {
          const body = await readJson(req);
          const isOn = body.isOn === undefined ? agent.is_on : Number(body.isOn);
          const access = body.access === undefined ? agent.access_allowed : Number(body.access);
          const neverExpire = body.neverExpire === undefined ? agent.never_expire : (body.neverExpire ? 1 : 0);
          await db.run('UPDATE agents SET is_on = ?, access_allowed = ?, never_expire = ? WHERE id = ?', [isOn, access, neverExpire, id]);
          if (neverExpire && agent.api_token_hash) {
            await db.run('UPDATE agents SET api_token_expires = NULL WHERE id = ?', [id]).catch(() => {});
          }
          if (agent.api_token_hash) {
            const syncJob = syncBridgeToken({
              action: (isOn && access) ? 'pin' : 'revoke',
              tokenHash: agent.api_token_hash,
              agentId: id,
              agentUserId: agent.user_id,
            });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(syncJob);
          }
          await auditLog('agent_updated', { actorId: user.id, targetId: id, req, detail: `isOn=${isOn},access=${access},neverExpire=${neverExpire}` });
          const row = await db.get('SELECT ag.*, u.name, u.email, u.avatar FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.id = ?', [id]);
          return withCookie(json({ agent: await agentDTO(row, { includePassword: true }) }));
        }
        if (method === 'DELETE') {
          const files = await db.all('SELECT * FROM files WHERE owner_id = ?', [agent.user_id]);
          for (const f of files) {
            await store.delete(f.key).catch(() => { });
            if (f.thumb_key) await store.delete(f.thumb_key).catch(() => { });
          }
          await db.run('DELETE FROM files WHERE owner_id = ?', [agent.user_id]);
          await db.run('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?', [agent.user_id, agent.user_id]);
          await db.run('DELETE FROM agents WHERE id = ?', [id]);
          await db.run('DELETE FROM users WHERE id = ?', [agent.user_id]);
          await auditLog('agent_deleted', { actorId: user.id, targetId: id, req });
          return withCookie(json({ ok: true }));
        }
      }

      const userDelMatch = path.match(/^\/api\/users\/(\d+)$/);
      if (userDelMatch && method === 'DELETE') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        const id = Number(userDelMatch[1]);
        const target = await db.get(`SELECT * FROM users WHERE id = ? AND role = 'user'`, [id]);
        if (!target) return fail('User not found.', 404);
        const files = await db.all(
          `SELECT DISTINCT f.* FROM files f
           LEFT JOIN messages m ON m.file_id = f.id
           WHERE (f.owner_id = ? OR m.sender_id = ? OR m.receiver_id = ?)
             AND f.key NOT LIKE 'seed-%' AND f.key NOT LIKE 'archive-%'`,
          [id, id, id]
        );
        for (const f of files) {
          await store.delete(f.key).catch(() => { });
          if (f.thumb_key) await store.delete(f.thumb_key).catch(() => { });
        }
        await db.run('DELETE FROM email_otps WHERE user_id = ?', [id]).catch(() => { });
        await db.run('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?', [id, id]);
        for (const f of files) {
          await db.run('DELETE FROM files WHERE id = ?', [f.id]).catch(() => { });
        }
        await db.run(`DELETE FROM users WHERE id = ? AND role = 'user'`, [id]);
        await auditLog('user_deleted', { actorId: user.id, targetId: id, req });
        return withCookie(json({ ok: true }));
      }

      // ── people: agents + users lists for the sidebar
      if (path === '/api/people' && method === 'GET') {
        if (user.role !== 'admin') return fail('Admins only.', 403);
        return withCookie(json({ agents: await listAgentsDetailed(), users: await listUsersDetailed() }));
      }

      // ── chat
      const chatMatch = path.match(/^\/api\/chat\/(\d+)(\/send|\/read|\/seen)?$/);
      if (chatMatch) {
        const peerId = Number(chatMatch[1]);
        if (!(await canChat(user, peerId))) return fail('You cannot message this account.', 403);
        const peer = await db.get('SELECT * FROM users WHERE id = ?', [peerId]);
        if (!peer) return fail('Recipient not found.', 404);

        if (method === 'POST' && (chatMatch[2] === '/read' || chatMatch[2] === '/seen')) {
          const body = await readJson(req);
          const upToId = Number(body.upToId || body.messageId || 0) || null;
          const r = await markIncomingSeen({ receiverId: user.id, senderId: peerId, upToId });
          return withCookie(json({ ok: true, ...r }));
        }

        if (method === 'GET' && !chatMatch[2]) {
          const after = Number(url.searchParams.get('after') || 0);
          const rows = await db.all(
            `SELECT * FROM messages WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)) AND id > ? ORDER BY id ASC LIMIT 200`,
            [user.id, peerId, peerId, user.id, after]
          );
          const messages = [];
          for (const m of rows) messages.push(await messageDTO(m, user.id));
          return withCookie(json({ peer: await peerDTO(peer), messages }));
        }

        if (method === 'DELETE' && !chatMatch[2]) {
          if (user.role !== 'admin') return fail('Admins only.', 403);
          const fileRows = await db.all(
            `SELECT DISTINCT f.* FROM files f
             JOIN messages m ON m.file_id = f.id
             WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
               AND f.key NOT LIKE 'seed-%' AND f.key NOT LIKE 'archive-%'`,
            [user.id, peerId, peerId, user.id]
          );
          for (const f of fileRows) {
            await store.delete(f.key).catch(() => { });
            if (f.thumb_key) await store.delete(f.thumb_key).catch(() => { });
          }
          const delRes = await db.run(
            `DELETE FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)`,
            [user.id, peerId, peerId, user.id]
          );
          for (const f of fileRows) {
            await db.run('DELETE FROM files WHERE id = ?', [f.id]).catch(() => { });
          }
          if (peer.role === 'agent') {
            await db.run('UPDATE agents SET last_activity = ? WHERE user_id = ?', ['Conversation cleared', peerId]).catch(() => { });
          }
          await auditLog('chat_cleared', { actorId: user.id, targetId: peerId, req });
          return withCookie(json({ ok: true, deletedMessages: Number(delRes?.changes || 0), deletedFiles: fileRows.length }));
        }

        if (method === 'POST' && chatMatch[2] === '/send') {
          const verifyReplyInThread = async (cleanReply) => {
            if (!cleanReply) return null;
            const orig = await db.get(
              `SELECT id, type, body, payload, sender_id FROM messages WHERE id = ? AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))`,
              [cleanReply.id, user.id, peerId, peerId, user.id]
            );
            if (!orig) return null;
            return cleanReply;
          };
          const ct = req.headers.get('content-type') || '';
          const isMultipart = ct.includes('multipart/form-data') || req.__parsedForm instanceof FormData;
          if (isMultipart) {
            const form = req.__parsedForm instanceof FormData
              ? req.__parsedForm
              : await req.formData();
            let type = String(form.get('type') || 'file');
            if (!ALLOWED_MESSAGE_TYPES.has(type)) type = 'file';
            const bodyText = (String(form.get('body') || '').trim().slice(0, 4000)) || null;
            let payload = {};
            const payloadRaw = form.get('payload');
            if (payloadRaw) { try { payload = JSON.parse(String(payloadRaw)); } catch { payload = {}; } }
            const cleanReply = await verifyReplyInThread(sanitizeReplyTo(payload.replyTo));
            if (cleanReply) payload.replyTo = cleanReply; else delete payload.replyTo;
            const file = form.get('file');
            let messageId;
            if (file && typeof file !== 'string' && file.size > 0) {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const mime = file.type || mimeFromName(file.name);
              const thumb = form.get('thumb');
              let thumbBytes = null;
              if (thumb && typeof thumb !== 'string' && thumb.size > 0) {
                thumbBytes = new Uint8Array(await thumb.arrayBuffer());
                validateUploadFile({ bytes: thumbBytes, name: thumb.name || 'thumb.jpg', mime: thumb.type || 'image/jpeg', imagesOnly: true });
              }
              const saved = await saveFileRecord({
                bytes, name: file.name || `upload.${extOf(file.name) || 'bin'}`, mime,
                ownerId: user.id, thumbBytes, thumbMime: 'image/jpeg',
              });
              payload = { ...payload, fileId: saved.id };
              const kind = mediaKind(saved.name, mime);
              if (!['photo', 'video', 'music', 'file'].includes(type)) type = kind;
              messageId = await insertMessage({ senderId: user.id, receiverId: peerId, type, body: bodyText, payload, fileId: saved.id });
            } else {
              messageId = await insertMessage({ senderId: user.id, receiverId: peerId, type, body: bodyText, payload });
            }
            const row = await db.get('SELECT * FROM messages WHERE id = ?', [messageId]);
            const dto = await messageDTO(row, user.id);
            await schedulePushWebhook({ appOrigin: url.origin, dto, senderUser: user, peerId, ctx });
            return withCookie(json({ message: dto }, 201));
          }
          const body = await readJson(req);
          const type = String(body.type || 'text');
          if (!ALLOWED_MESSAGE_TYPES.has(type)) return fail('Invalid message type.');
          const text = body.body ? String(body.body).slice(0, 8000) : null;
          let payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : null;
          if (payload) {
            const cleanReply = await verifyReplyInThread(sanitizeReplyTo(payload.replyTo));
            if (cleanReply) payload.replyTo = cleanReply; else delete payload.replyTo;
            if (!Object.keys(payload).length) payload = null;
          }
          if (type === 'poll') {
            const q = String(payload?.question || '').trim().slice(0, 240);
            const opts = Array.isArray(payload?.options) ? payload.options.map((o) => String(o || '').trim().slice(0, 140)).filter(Boolean).slice(0, 12) : [];
            if (!q || opts.length < 2) return fail('Poll requires a question and at least two options.');
            payload = { ...(payload || {}), question: q, options: opts, votes: payload?.votes || {}, votesByUser: payload?.votesByUser || {} };
          } else if (type === 'checklist') {
            const title = String(payload?.title || 'Checklist').trim().slice(0, 160) || 'Checklist';
            const items = Array.isArray(payload?.items)
              ? payload.items.map((it) => ({ text: String(it?.text || '').trim().slice(0, 200), done: !!it?.done })).filter((it) => it.text).slice(0, 30)
              : [];
            if (!items.length) return fail('Checklist requires at least one item.');
            payload = { ...(payload || {}), title, items };
          } else if (type === 'date') {
            const title = String(payload?.title || '').trim().slice(0, 160);
            if (!title) return fail('Date card requires a title.');
            payload = {
              ...(payload || {}),
              title,
              date: String(payload?.date || '').slice(0, 24),
              time: String(payload?.time || '').slice(0, 16),
              note: String(payload?.note || '').slice(0, 1000),
            };
          } else if (type === 'article') {
            const title = String(payload?.title || '').trim().slice(0, 200);
            if (!title) return fail('Article requires a title.');
            let safeUrl = null;
            if (payload && payload.url) {
              safeUrl = safeHttpUrl(payload.url);
              if (!safeUrl) return fail('Article link must start with http:// or https://');
            }
            payload = {
              ...(payload || {}),
              kicker: String(payload?.kicker || '').slice(0, 80),
              title,
              body: String(payload?.body || '').slice(0, 4000),
              url: safeUrl || '',
            };
          }
          if (type === 'text' && !text) return fail('Message is empty.');
          const messageId = await insertMessage({
            senderId: user.id, receiverId: peerId, type, body: text, payload,
          });
          const row = await db.get('SELECT * FROM messages WHERE id = ?', [messageId]);
          const dto = await messageDTO(row, user.id);
          await schedulePushWebhook({ appOrigin: url.origin, dto, senderUser: user, peerId, ctx });
          return withCookie(json({ message: dto }, 201));
        }
      }

      const msgPatch = path.match(/^\/api\/messages\/(\d+)$/);
      if (msgPatch && method === 'PATCH') {
        const id = Number(msgPatch[1]);
        const m = (await db.get('SELECT * FROM messages WHERE id = ?', [id]));
        if (!m) return fail('Message not found.', 404);
        if (m.sender_id !== user.id && m.receiver_id !== user.id) return fail('Not allowed.', 403);
        if (!['poll', 'checklist'].includes(m.type)) return fail('This message cannot be edited.');
        const body = await readJson(req);
        let current = {};
        try { current = m.payload ? JSON.parse(m.payload) : {}; } catch { current = {}; }
        const incoming = body.payload && typeof body.payload === 'object' ? body.payload : {};
        let nextPayload = current;
        if (m.type === 'poll') {
          const opts = Array.isArray(current.options) ? current.options : [];
          const nextVotesByUser = { ...(current.votesByUser || {}) };
          if (incoming.votesByUser && Array.isArray(incoming.votesByUser[user.id])) {
            nextVotesByUser[user.id] = incoming.votesByUser[user.id].filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < opts.length).slice(0, 1);
          } else if (Array.isArray(incoming.myVotes)) {
            nextVotesByUser[user.id] = incoming.myVotes.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < opts.length).slice(0, 1);
          }
          const recomputed = {};
          for (const picks of Object.values(nextVotesByUser)) {
            for (const idx of picks) recomputed[idx] = (recomputed[idx] || 0) + 1;
          }
          nextPayload = { ...current, votes: recomputed, votesByUser: nextVotesByUser };
        } else if (m.type === 'checklist') {
          const curItems = Array.isArray(current.items) ? current.items : [];
          const incItems = Array.isArray(incoming.items) ? incoming.items : [];
          nextPayload = {
            ...current,
            items: curItems.map((it, idx) => ({ ...it, done: incItems[idx] !== undefined ? !!incItems[idx].done : !!it.done })),
          };
        }
        await db.run('UPDATE messages SET payload = ? WHERE id = ?', [JSON.stringify(nextPayload), id]);
        const fresh = await db.get('SELECT * FROM messages WHERE id = ?', [id]);
        return withCookie(json({ message: await messageDTO(fresh, user.id) }));
      }

      if (msgPatch && method === 'DELETE') {
        const id = Number(msgPatch[1]);
        const m = await db.get('SELECT * FROM messages WHERE id = ?', [id]);
        if (!m) return fail('Message not found.', 404);
        if (m.sender_id !== user.id && user.role !== 'admin') return fail('You can only delete your own messages.', 403);
        await db.run('DELETE FROM messages WHERE id = ?', [id]);
        return withCookie(json({ ok: true }));
      }

      // ── agent API token (used by the agent/webhook integration)
      if (path === '/api/me/agent-token' && method === 'GET') {
        if (user.role !== 'agent') return fail('Agents only.', 403);
        const out = await getOrMintAgentToken(user.id, ctx);
        return withCookie(json({ token: out.token, rotated: out.rotated, legacyActive: out.legacyActive }));
      }

      if (path === '/api/me/agent-token' && method === 'POST') {
        if (user.role !== 'agent') return fail('Agents only.', 403);
        const agCur = await db.get('SELECT id, api_token_hash FROM agents WHERE user_id = ?', [user.id]);
        const token = await mintAgentToken(user.id, { ctx });
        if (agCur?.api_token_hash) {
          const revJob = syncBridgeToken({ action: 'revoke', tokenHash: agCur.api_token_hash, agentId: agCur.id, agentUserId: user.id });
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(revJob);
        }
        return withCookie(json({ token }));
      }

      // ── files
      const fileMatch = path.match(/^\/api\/files\/(\d+)(\/thumb)?$/);
      if (fileMatch && method === 'GET') {
        const id = Number(fileMatch[1]);
        const f = await db.get('SELECT * FROM files WHERE id = ?', [id]);
        if (!f) return fail('File not found.', 404);
        if (user.role !== 'admin' && Number(f.owner_id) !== Number(user.id)) {
          const adminId = await ensureAdminId();
          const avatarOwner = await db.get('SELECT id, role FROM users WHERE avatar = ?', [`/api/files/${id}`]);
          const isAdminAvatar = avatarOwner && avatarOwner.role === 'admin';
          if (!isAdminAvatar) {
            const mentioned = await db.get(
              `SELECT id FROM messages WHERE file_id = ? AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)) LIMIT 1`,
              [id, user.id, adminId, adminId, user.id]
            );
            if (!mentioned) return fail('Not allowed.', 403);
          }
        }
        const wantThumb = !!fileMatch[2];
        const key = wantThumb ? f.thumb_key : f.key;
        if (!key) return fail('File not found.', 404);
        const mime = wantThumb ? 'image/jpeg' : (f.mime || 'application/octet-stream');
        const disp = (!wantThumb && UNSAFE_INLINE_MIME.test(mime)) ? 'attachment' : 'inline';
        const headers = new Headers({
          'content-type': mime,
          'cache-control': 'private, max-age=604800',
          'content-disposition': `${disp}; filename="${encodeURIComponent(f.name)}"`,
          'x-content-type-options': 'nosniff',
          'content-security-policy': 'sandbox',
          'accept-ranges': 'bytes',
        });
        const range = req.headers.get('range');

        if (typeof store.open === 'function') {
          let obj;
          try {
            obj = await store.open(key, range && !wantThumb ? range : null);
          } catch (err) {
            if (String(err && err.message).includes('10039')) {
              const total = await store.headSize?.(key);
              headers.set('content-range', `bytes */${total ?? '*'}`);
              return new Response(null, { status: 416, headers });
            }
            throw err;
          }
          if (!obj) return fail('File missing from storage.', 404);
          if (range && !wantThumb && obj.range && obj.size > 0) {
            let offset = typeof obj.range.offset === 'number' ? obj.range.offset : null;
            let length = typeof obj.range.length === 'number' ? obj.range.length : null;
            if (offset === null && typeof obj.range.suffix === 'number') {
              length = Math.min(obj.range.suffix, obj.size);
              offset = Math.max(0, obj.size - length);
            }
            if (offset !== null) {
              length = length !== null ? length : Math.max(0, obj.size - offset);
              if (length > 0) {
                const end = offset + length - 1;
                headers.set('content-range', `bytes ${offset}-${end}/${obj.size}`);
                headers.set('content-length', String(length));
                return new Response(obj.stream, { status: 206, headers });
              }
            }
          }
          headers.set('content-length', String(obj.size));
          return new Response(obj.stream, { status: 200, headers });
        }

        const obj = await store.get(key);
        if (!obj) return fail('File missing from storage.', 404);
        const total = obj.bytes.byteLength;
        // HTTP Range support so <video>/<audio> can stream and seek inside R2 objects
        if (range && !wantThumb) {
          const m = /bytes=(\d*)-(\d*)/.exec(range);
          if (m) {
            let start = m[1] === '' ? total - Number(m[2]) : Number(m[1]);
            let end = m[1] === '' || m[2] === '' ? total - 1 : Number(m[2]);
            start = Math.max(0, Math.min(start, total - 1));
            end = Math.max(start, Math.min(end, total - 1));
            const slice = obj.bytes.subarray(start, end + 1);
            headers.set('content-range', `bytes ${start}-${end}/${total}`);
            headers.set('content-length', String(slice.byteLength));
            return new Response(slice, { status: 206, headers });
          }
        }
        headers.set('content-length', String(total));
        return new Response(obj.bytes, { status: 200, headers });
      }

      return withCookie(fail('Not found', 404));
    } catch (err) {
      if (err && typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
        return fail(err.message, err.status);
      }
      console.error('API error:', err && err.stack ? err.stack : err);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  }

  async function mintAgentToken(userId, { permanent = false, ctx = null } = {}) {
    await ensureSecurityTables();
    const [settings, ag] = await Promise.all([
      getSettings(),
      db.get('SELECT id, never_expire, is_on, access_allowed FROM agents WHERE user_id = ?', [userId]),
    ]);
    const isPermanent = permanent || !!ag?.never_expire || !settings.token_auto_expire;
    const token = randomToken(32);
    const hash = await sha256Hex(token);
    const tokenEnc = await sealSecret(token, jwtSecret);
    const expires = isPermanent ? null : new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    await db.run(
      'UPDATE agents SET api_token_hash = ?, api_token_expires = ?, api_token_enc = ? WHERE user_id = ?',
      [hash, expires, tokenEnc, userId]
    );
    if (ag && ag.is_on && ag.access_allowed) {
      const pJob = syncBridgeToken({ action: 'pin', tokenHash: hash, agentId: ag.id, agentUserId: userId });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pJob);
    }
    return token;
  }

  async function getOrMintAgentToken(userId, ctx = null) {
    await ensureSecurityTables();
    const [settings, ag] = await Promise.all([
      getSettings(),
      db.get('SELECT * FROM agents WHERE user_id = ?', [userId]),
    ]);
    if (!ag) return { token: null, rotated: false, legacyActive: false };
    const isPermanent = !!ag.never_expire || !settings.token_auto_expire;
    const active = !!ag.api_token_hash && (isPermanent || !ag.api_token_expires || new Date(ag.api_token_expires) > new Date());
    if (active) {
      if (isPermanent && ag.api_token_expires) {
        await db.run('UPDATE agents SET api_token_expires = NULL WHERE id = ?', [ag.id]).catch(() => {});
      }
      const existing = ag.api_token_enc ? await unsealSecret(ag.api_token_enc, jwtSecret) : null;
      if (existing) return { token: existing, rotated: false, legacyActive: false };
      return { token: null, rotated: false, legacyActive: true };
    }
    const token = await mintAgentToken(userId, { permanent: isPermanent, ctx });
    return { token, rotated: true, legacyActive: false };
  }

  async function runRetentionCleanup() {
    await ensureSecurityTables();
    const days = Math.max(1, Number(retentionDays) || 2);
    const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
    await db.run('DELETE FROM revoked_tokens WHERE expires_at < ?', [nowIso()]).catch(() => {});
    await db.run('DELETE FROM rate_limits WHERE key NOT LIKE ? AND window_start < ?', ['cron:%', cutoff]).catch(() => {});
    await db.run(
      'DELETE FROM email_otps WHERE expires_at < ? OR (consumed_at IS NOT NULL AND created_at < ?)',
      [nowIso(), cutoff]
    ).catch(() => {});

    const oldFiles = await db.all(
      `SELECT * FROM files
       WHERE created_at < ?
         AND key NOT LIKE 'seed-%'
         AND key NOT LIKE 'archive-%'
         AND ('/api/files/' || id) NOT IN (SELECT avatar FROM users WHERE avatar IS NOT NULL)
       ORDER BY id ASC LIMIT 50`,
      [cutoff]
    );
    let purgedMessages = 0;
    for (const f of oldFiles) {
      await store.delete(f.key).catch(() => {});
      if (f.thumb_key) await store.delete(f.thumb_key).catch(() => {});
      const fm = await db.run('DELETE FROM messages WHERE file_id = ?', [f.id]);
      purgedMessages += Number(fm?.changes || 0);
      await db.run('DELETE FROM files WHERE id = ?', [f.id]);
    }

    const msgRes = await db.run(
      `DELETE FROM messages WHERE created_at < ? AND (file_id IS NULL OR file_id NOT IN (SELECT id FROM files WHERE key LIKE 'seed-%'))`,
      [cutoff]
    );
    purgedMessages += Number(msgRes?.changes || 0);
    return { retentionDays: days, purgedFiles: oldFiles.length, purgedMessages };
  }

  async function runCronJob({ force = true } = {}) {
    await ensureSecurityTables();
    const settings = await getSettings();
    const interval = Number(settings.check_interval) || 30;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    if (!force) {
      const last = await db.get('SELECT window_start FROM rate_limits WHERE key = ?', ['cron:last_run']);
      if (last && nowMs - new Date(last.window_start).getTime() < (interval * 60000 - 30000)) {
        return { skipped: true, reason: 'interval', interval, checkedAt: now };
      }
    }
    await db.run(
      `INSERT INTO rate_limits (key, count, window_start, locked_until) VALUES ('cron:last_run', 1, ?, NULL)
       ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start`,
      [now]
    ).catch(() => {});
    const agents = await db.all('SELECT * FROM agents');
    let online = 0;
    for (const a of agents) {
      const status = computeStatus(a, interval);
      if (status === 'Online') online++;
      await db.run('UPDATE agents SET last_status = ? WHERE id = ?', [status, a.id]);
      if (a.never_expire || !settings.token_auto_expire) {
        if (a.api_token_expires) {
          await db.run('UPDATE agents SET api_token_expires = NULL WHERE id = ?', [a.id]);
        }
      } else if (a.api_token_expires && new Date(a.api_token_expires) <= new Date()) {
        await db.run('UPDATE agents SET api_token_hash = NULL, api_token_enc = NULL WHERE id = ?', [a.id]);
      }
    }
    const retention = await runRetentionCleanup();
    return { checkedAt: now, agents: agents.length, online, interval, cronEnabled: !!settings.cron_enabled, ...retention };
  }

  async function resolveSessionRedirect(req) {
    const cookieHeader = req.headers.get('cookie') || '';
    if (!cookieHeader.includes(`${COOKIE}=`)) return null;
    const auth = await authenticate(req);
    if (auth.error || !auth.user) return null;
    return auth.user.role === 'admin' ? '/admin' : '/dashboard';
  }

  return { handle, resolveSessionRedirect, seed: (opts) => seed(db, { jwtSecret, ...opts }), runCronJob, runRetentionCleanup, mintAgentToken, computeStatus, getSettings };
}
