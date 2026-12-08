// Shared helpers for both runtimes (Node dev server and Cloudflare Workers).
export const MIN_DEFAULT_PASSWORD = 'Goad@12345';

export function nowIso() { return new Date().toISOString(); }

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
export function fail(message, status = 400) { return json({ error: message }, status); }

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm',
  pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', csv: 'text/csv', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
};
export function mimeFromName(name = '') {
  const ext = name.split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}
export function mediaKind(name = '', mime = '') {
  const m = mime || mimeFromName(name);
  if (m.startsWith('image/')) return 'photo';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'music';
  return 'file';
}

export function prettyBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function clip(text, max = 60) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

export function intervalLabel(min) {
  if (min === 60) return 'Every 1 hour';
  return `Every ${min} minutes`;
}
export function intervalShort(min) {
  if (min === 60) return '1h';
  return `${min}m`;
}

import { hashPassword, randomToken, verifyPassword, sealSecret } from './crypto.js';

// WebCrypto SHA-256 hex (token storage)
export async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function maskEmail(email = '') {
  const [local = '', domain = ''] = String(email).split('@');
  if (!domain) return email;
  const shown = local.length <= 2 ? local[0] || '*' : local.slice(0, 2);
  return `${shown}***@${domain}`;
}

export function generateOtpCode() {
  const arr = crypto.getRandomValues(new Uint32Array(1));
  return String(arr[0] % 1000000).padStart(6, '0');
}

function parseFromHeader(raw) {
  const m = String(raw || '').match(/^(.*?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].trim() || 'GOAD', email: m[2].trim() };
  return { name: 'GOAD', email: String(raw || '').trim() };
}

/**
 * Runtime-agnostic HTTP email sender for OTP codes.
 * Supports Resend, Brevo, and Mailtrap via fetch(), plus optional local console fallback.
 */
export function createMailer({ resendApiKey, brevoApiKey, mailtrapApiToken, emailFrom, devFallback = false } = {}) {
  const rawFrom = (emailFrom || '').trim();
  const fromRaw = rawFrom || 'GOAD <onboarding@resend.dev>';
  const fromObj = parseFromHeader(fromRaw);
  const configured = !!(resendApiKey || brevoApiKey || mailtrapApiToken);

  return {
    configured,
    async sendOtp({ to, name, code, purpose = 'login' }) {
      const isReset = purpose === 'reset';
      const subject = isReset
        ? `Your GOAD password reset code: ${code}`
        : `Your GOAD verification code: ${code}`;
      const action = isReset ? 'reset your password' : 'finish signing in';
      const heading = isReset ? 'Password Reset Code' : 'GOAD Verification Code';
      const text = `Hi ${name || 'there'},\n\nYour GOAD ${isReset ? 'password reset' : 'login verification'} code is: ${code}\nIt expires in 10 minutes.\n`;
      const html = `<div style="font-family:sans-serif;max-width:460px;padding:20px;background:#fcf7f2;border:1px solid #ecdcc8;border-radius:12px">
        <h2 style="margin:0 0 10px;color:#26201a">${heading}</h2>
        <p style="color:#5f5348;margin:0 0 16px">Use this 6-digit code to ${action}. It expires in 10 minutes.</p>
        <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#cf5b1e;padding:12px 16px;background:#fff;border:1px solid #ecdcc8;border-radius:8px;text-align:center">${code}</div>
      </div>`;

      if (brevoApiKey) {
        if (!rawFrom) {
          throw new Error('EMAIL_FROM is required for Brevo (set it to a verified sender email in your Brevo account).');
        }
        const res = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': brevoApiKey, 'content-type': 'application/json' },
          body: JSON.stringify({ sender: fromObj, to: [{ email: to, name: name || to }], subject, textContent: text, htmlContent: html }),
        });
        if (!res.ok) throw new Error(`Brevo failed (${res.status}): ${await res.text()}`);
        return { delivery: 'email', provider: 'brevo' };
      }
      if (resendApiKey) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: `Bearer ${resendApiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: fromRaw, to: [to], subject, text, html }),
        });
        if (!res.ok) throw new Error(`Resend failed (${res.status}): ${await res.text()}`);
        return { delivery: 'email', provider: 'resend' };
      }
      if (mailtrapApiToken) {
        if (!rawFrom) {
          throw new Error('EMAIL_FROM is required for Mailtrap (set it to a verified sender email).');
        }
        const res = await fetch('https://send.api.mailtrap.io/api/send', {
          method: 'POST',
          headers: { authorization: `Bearer ${mailtrapApiToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: fromObj, to: [{ email: to, name: name || to }], subject, text, html }),
        });
        if (!res.ok) throw new Error(`Mailtrap failed (${res.status}): ${await res.text()}`);
        return { delivery: 'email', provider: 'mailtrap' };
      }
      if (devFallback) {
        console.log(`[email-otp] ${isReset ? 'Reset' : 'Login'} OTP for ${to}: ${code} (expires in 10m)`);
        return { delivery: 'console', provider: 'console' };
      }
      throw new Error('No email provider configured (set BREVO_API_KEY, RESEND_API_KEY, or MAILTRAP_API_TOKEN).');
    },
  };
}

export const AVATARS = {
  admin: '/assets/avatars/admin.jpg',
  user: '/assets/avatars/alex.jpg',
};

/** Seed all rows. Idempotent: only inserts when tables are empty. */
export async function seed(db, { adminPassword, includeDemo = true, ...opts } = {}) {
  const agentDefs = opts.agents || [
    ['Agent 01', 'Meme/Reaction'],
    ['Agent 02', 'Chief Editor'],
    ['Agent 03', 'Compiler'],
    ['Agent 04', 'SEO'],
    ['Agent 05', 'Bot'],
  ];
  const now = nowIso();
  const settings = await db.get('SELECT * FROM settings WHERE id = 1');
  if (!settings) {
    await db.run(
      `INSERT INTO settings (id, panel_name, admin_email, cron_enabled, check_interval, session_timeout, token_auto_expire, storage_limit_gb)
       VALUES (1, ?, ?, 1, 30, 15, 1, 20)`,
      [opts.panelName || 'Admin Panel', opts.adminEmail || 'admin@goad.io']
    );
  }
  const admin = await db.get(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
  if (!admin) {
    const hash = await hashPassword(adminPassword || opts.defaultPassword || 'Goad@Admin!2025');
    await db.run(`INSERT INTO users (email, name, password_hash, role, avatar, created_at) VALUES (?, ?, ?, 'admin', ?, ?)`,
      [opts.adminEmail || 'admin@goad.io', opts.adminName || 'Alex Morgan', hash, AVATARS.admin, now]);
  }
  if (!includeDemo) return;
  const agentCount = await db.get(`SELECT COUNT(*) AS c FROM agents`);
  if (!agentCount || Number(agentCount.c) === 0) {
    const rawPw = opts.defaultPassword || MIN_DEFAULT_PASSWORD;
    const pw = await hashPassword(rawPw);
    const pwEnc = opts.jwtSecret ? await sealSecret(rawPw, opts.jwtSecret) : null;
    for (const [code, role] of agentDefs) {
      const email = code.toLowerCase().replace(/\s+/g, '') + '@goad.io';
      const avatar = '/assets/avatars/' + code.toLowerCase().replace(/\s+/g, '') + '.jpg';
      const r = await db.run(
        `INSERT INTO users (email, name, password_hash, role, avatar, created_at) VALUES (?, ?, ?, 'agent', ?, ?)`,
        [email, code, pw, avatar, now]
      );
      await db.run(
        `INSERT INTO agents (user_id, agent_code, role_title, is_on, access_allowed, pw_enc, last_status, last_activity, last_activity_at)
         VALUES (?, ?, ?, 1, 1, ?, 'Offline', 'Standing by…', ?)`,
        [r.insertId, code, role, pwEnc, now]
      );
    }
  }
  // Demo user (sign-up screen default account)
  const demoUser = await db.get(`SELECT id FROM users WHERE role = 'user' LIMIT 1`);
  if (!demoUser) {
    const pw = await hashPassword(opts.demoPassword || 'Goad@12345');
    await db.run(
      `INSERT INTO users (email, name, password_hash, role, avatar, created_at) VALUES (?, ?, ?, 'user', ?, ?)`,
      ['alex.morgan@example.com', 'Alex Morgan', pw, '/assets/avatars/alex.jpg', now]
    );
  }
}

/** First message pair shown in the reference design (Admin ⇄ User / agent). */
export async function seedFirstAgentChat(db, agentUserId, adminId, opts = {}) {
  const count = await db.get('SELECT COUNT(*) AS c FROM messages');
  if (Number(count.c) > 0) return;
  const t = (mins) => new Date(Date.now() - mins * 60000).toISOString();
  await db.run(`INSERT INTO messages (sender_id, receiver_id, type, body, created_at) VALUES (?, ?, 'text', ?, ?)`,
    [agentUserId, adminId, 'Hello Admin, here is the dashboard tour video and the requested voice briefing.', t(26)]);
  const video = await db.get(`SELECT id FROM files WHERE name = 'dashboard_tour.mp4'`);
  if (video) {
    await db.run(`INSERT INTO messages (sender_id, receiver_id, type, payload, created_at) VALUES (?, ?, 'video', ?, ?)`,
      [agentUserId, adminId, JSON.stringify({ fileId: video.id }), t(25)]);
  }
  const audio = await db.get(`SELECT id FROM files WHERE name = 'briefing_audio.wav'`);
  if (audio) {
    await db.run(`INSERT INTO messages (sender_id, receiver_id, type, payload, created_at) VALUES (?, ?, 'music', ?, ?)`,
      [agentUserId, adminId, JSON.stringify({ fileId: audio.id, duration: 84 }), t(24)]);
  }
  await db.run(`INSERT INTO messages (sender_id, receiver_id, type, body, created_at) VALUES (?, ?, 'text', ?, ?)`,
    [adminId, agentUserId, 'Thanks, checking these now.', t(23)]);
}

export async function seedUserAdminChat(db, userId, adminId, withDemo = true) {
  // The demo (first) user's chat is seeded with the reference conversation elsewhere;
  // new sign-ups receive a welcome note from Admin instead.
  const existing = await db.get('SELECT COUNT(*) AS c FROM messages WHERE (sender_id = ? OR receiver_id = ?)', [userId, userId]);
  if (Number(existing.c) > 0) return;
  const anyUser = await db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'user'`);
  await db.run(`INSERT INTO messages (sender_id, receiver_id, type, body, created_at) VALUES (?, ?, 'text', ?, ?)`,
    [adminId, userId, `Welcome to GOAD 👋 Your workspace is ready. Ask me anything about your tasks or uploads.`, nowIso()]);
}
