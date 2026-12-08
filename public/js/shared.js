// GOAD v3.0 — shared front-end helpers
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const LOGO_SVG = `<img src="/assets/logo-mark-brown.png" alt="GOAD" width="34" height="36">`;
export const LOGO_INLINE = LOGO_SVG;

export async function api(path, { method = 'GET', body, form, headers = {} } = {}) {
  const opts = { method, credentials: 'same-origin', headers: { ...headers } };
  if (form) opts.body = form;
  else if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const I = {
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  paperclip: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
  video: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="2" y="6" width="13" height="12" rx="2.6"/><path d="M16.5 10.2l4.1-2.4c.5-.3 1.1.05 1.1.62v7.16c0 .57-.6.92-1.1.62l-4.1-2.4z"/></svg>`,
  mic: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M8.5 21h7"/></svg>`,
  send: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2.5L10.8 13.2"/><path d="M21.5 2.5l-7.2 19-3.5-8.3-8.3-3.5z" fill="currentColor" stroke="none" opacity=".95"/></svg>`,
  play: `<svg viewBox="0 0 24 24"><path d="M6 3.8v16.4c0 .9 1 1.5 1.8 1L21 12.9c.8-.5.8-1.7 0-2.2L7.8 2.8c-.8-.5-1.8.1-1.8 1z"/></svg>`,
  pause: `<svg viewBox="0 0 24 24"><rect x="5.5" y="4" width="4.6" height="16" rx="1.4"/><rect x="13.9" y="4" width="4.6" height="16" rx="1.4"/></svg>`,
  kebab: `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5h17"/><path d="M8.5 6.5V4.8c0-.9.7-1.6 1.6-1.6h3.8c.9 0 1.6.7 1.6 1.6v1.7"/><path d="M6.2 6.5l.9 13.2c.06.9.8 1.6 1.7 1.6h6.4c.9 0 1.64-.7 1.7-1.6l.9-13.2"/><path d="M10 10.5v7M14 10.5v7"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" fill="none"/></svg>`,
  lockOpen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.8a4 4 0 0 1 7.5-1.9"/></svg>`,
  image: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.4"/><circle cx="8.6" cy="9.8" r="1.6"/><path d="M21 15.5l-4.4-4.3a1.7 1.7 0 0 0-2.4 0L6 19"/></svg>`,
  file: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 2.8H7a2.2 2.2 0 0 0-2.2 2.2v14a2.2 2.2 0 0 0 2.2 2.2h10a2.2 2.2 0 0 0 2.2-2.2V8.5z"/><path d="M13.5 2.8V8.5h5.7"/></svg>`,
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"/></svg>',
  music: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18.5V5.4l10-2v13.1"/><circle cx="6.4" cy="18.6" r="2.6"/><circle cx="16.4" cy="16.6" r="2.6"/></svg>`,
  poll: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M6 20V10M12 20V4M18 20v-7"/></svg>`,
  checklist: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5l1.6 1.6L8.6 5"/><path d="M4 13l1.6 1.6 3-3.1"/><path d="M4 19.5l1.6 1.6 3-3.1"/><path d="M12.5 6.5H20M12.5 13H20M12.5 19.5H20"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="2.4"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>`,
  article: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h11l3.5 3.5v11.5a1.6 1.6 0 0 1-1.6 1.6H5a1.6 1.6 0 0 1-1.6-1.6V6.1A1.6 1.6 0 0 1 5 4.5z"/><path d="M8 9.5h6M8 13h8M8 16.5h8"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="2.2"/><path d="M3.5 7l8.5 6 8.5-6"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M3 3l18 18"/><path d="M10.6 5.8A10.9 10.9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.5 17.5 0 0 1-2.9 3.6M6.3 7.3C3.9 9.1 2.5 12 2.5 12S6 18.5 12 18.5a10 10 0 0 0 4.2-.9"/><path d="M9.9 10a3.1 3.1 0 0 0 4.3 4.3"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5.6A1.6 1.6 0 0 1 4 19.4V4.6A1.6 1.6 0 0 1 5.6 3H9"/><path d="M15.5 16.5L20 12l-4.5-4.5M20 12H9"/></svg>`,
  pencil: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16.6 3.4a2.1 2.1 0 0 1 3 3L7.4 18.6 3 20l1.4-4.4z"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M7 10.5l5 5 5-5"/><path d="M4 20h16"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  reply: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>`,
  key: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.2"/><path d="M10.6 12.4L20.5 2.5M16.5 6.5l3 3M13.5 9.5l2.5 2.5"/></svg>`,
  prompt: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 14.5h4"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  seen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12.5l4.2 4.2L15 8"/><path d="M9 12.5l4.2 4.2L22 8"/></svg>`,
  working: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  testing: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6"/><path d="M10 3v5.6L4.6 17.5A2 2 0 0 0 6.3 20.5h11.4a2 2 0 0 0 1.7-3L14 8.6V3"/><path d="M7.5 14.5h9"/></svg>`,
  typing: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>`,
  x: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2.5"/></svg>`,
  users: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.5" r="3.5"/><path d="M3 19.5c.8-3.4 3.1-5.2 6-5.2s5.2 1.8 6 5.2"/><path d="M16 5.4a3.5 3.5 0 0 1 0 6.2M18.4 14.6c2 .8 3.3 2.4 3.9 4.9"/></svg>`,
  robot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7.5" width="16" height="12" rx="3.4"/><circle cx="9" cy="13.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="13.2" r="1.4" fill="currentColor" stroke="none"/><path d="M9.4 16.8h5.2M12 7.5V4.2M9.5 3.6h5"/></svg>`,
};

export function toast(message, kind = '') {
  let wrap = $('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function fmtRelative(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!t) return '';
  const diff = Date.now() - t;
  const min = Math.round(diff / 60000);
  if (min <= 0) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function timeAgoCompact(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.max(0, Math.round(diff / 60000));
  if (min < 2) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return day === 1 ? '1d ago' : `${day}d ago`;
}
export function fmtBytes(n) {
  if (n === null || n === undefined) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
export function fmtDuration(sec) {
  if (!sec || !isFinite(sec)) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
export function safeHref(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch { }
  return null;
}
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function linkify(s) {
  const str = String(s ?? '');
  if (!str) return '';
  const urlRe = /((?:https?:\/\/|www\.)[^\s<>"'`\u0000-\u001F]+)/gi;
  let out = '';
  let last = 0;
  for (const m of str.matchAll(urlRe)) {
    const idx = m.index ?? 0;
    const prev = idx > 0 ? str[idx - 1] : '';
    let raw = m[1];
    const isWww = /^www\./i.test(raw);
    if (prev === '@' || (isWww && /[a-zA-Z0-9_.-]/.test(prev))) continue;
    let tail = '';
    while (raw) {
      if (/[.,;:!?'"\]]$/.test(raw)) {
        tail = raw.slice(-1) + tail;
        raw = raw.slice(0, -1);
      } else if (raw.endsWith(')') && (raw.match(/\(/g) || []).length < (raw.match(/\)/g) || []).length) {
        tail = ')' + tail;
        raw = raw.slice(0, -1);
      } else {
        break;
      }
    }
    const href = safeHref(isWww ? `https://${raw}` : raw);
    if (!href) continue;
    out += esc(str.slice(last, idx));
    out += `<a class="chat-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(raw)}</a>${esc(tail)}`;
    last = idx + m[1].length;
  }
  return out + esc(str.slice(last));
}
export function statusMeta(status) {
  if (status === 'Working') return { dot: 'dot working', cls: 'status-working', text: 'Working', icon: I.working, work: true };
  if (status === 'Testing') return { dot: 'dot testing', cls: 'status-testing', text: 'Testing', icon: I.testing, work: true };
  if (status === 'Typing') return { dot: 'dot typing', cls: 'status-working', text: 'Typing', icon: I.typing, work: true };
  if (status === 'Online') return { dot: 'dot', cls: 'status-online', text: 'Online', icon: '', work: false };
  if (status === 'Active') return { dot: 'dot', cls: 'status-online', text: 'Active', icon: '', work: false };
  return { dot: 'dot gray', cls: '', text: 'Offline', icon: '', work: false };
}
export function statusBadgeHTML(status, { activity = '', showActivity = false } = {}) {
  const m = statusMeta(status);
  if (m.work && m.icon) {
    const act = showActivity && activity && activity !== m.text ? `<span class="status-activity">· ${esc(activity)}</span>` : '';
    return `<span class="status-pill ${m.cls}">${m.icon}<span>${esc(m.text)}</span></span>${act}`;
  }
  return `<i class="${m.dot}"></i><span>${esc(m.text)}</span>`;
}
export function agentAvatar(code, name, preferred) {
  if (preferred && !String(preferred).includes('chatbot') && !String(preferred).endsWith('.jpg')) return preferred;
  if (preferred && String(preferred).endsWith('.jpg')) return preferred;
  const m = String(code || name || '').match(/(\d+)/);
  const n = m ? Math.min(5, Math.max(1, Number(m[1]))) : 1;
  return `/assets/avatars/agent${n}.png?v=3`;
}
export function avatarFor(role, isAgent) {
  if (isAgent) return '/assets/avatars/agent1.png';
  return role === 'admin' ? '/assets/avatars/admin.png' : '/assets/avatars/user-default.svg';
}

export function fmtStorageLabel(s) {
  const limitGb = s && s.limitGb ? Number(s.limitGb) : 9;
  const usedBytes = s && typeof s.usedBytes === 'number' ? s.usedBytes : 0;
  const remainingBytes = s && typeof s.remainingBytes === 'number'
    ? s.remainingBytes
    : Math.max(0, limitGb * (1024 ** 3) - usedBytes);
  const usedText = usedBytes >= 1024 ** 3 ? `${(usedBytes / (1024 ** 3)).toFixed(2)} GB` : fmtBytes(usedBytes);
  const leftGb = (remainingBytes / (1024 ** 3)).toFixed(2);
  return { usedText, limitGb, leftGb };
}

export function topbarHTML({ title, isAdmin, user, storage }) {
  const st = fmtStorageLabel(storage);
  return `
  <header class="topbar">
    <button type="button" class="topbar-logo" id="topbar-logo" title="Refresh workspace" aria-label="GOAD Workspace">${LOGO_INLINE}</button>
    <h1>${esc(title)}</h1>
    <span class="badge">v3.0</span>
    <div class="topbar-right">
      ${isAdmin ? `
      <div class="storage-widget">
        <div class="storage-text">
          <span class="storage-label">R2 Storage: <strong id="storage-used">${st.usedText}</strong> / ${st.limitGb} GB · <span id="storage-left">${st.leftGb} GB left</span></span>
          <div class="storage-track"><div class="storage-fill" id="storage-fill" style="width:0%"></div></div>
          <span class="storage-meta" id="cron-meta">Cloudflare R2/D1 • Cron Auto-Check every 30m</span>
        </div>
      </div>
      <div class="storage-divider"></div>
      ` : ''}
      <button class="avatar-btn" id="profile-avatar-btn" title="${esc(user.name)}">
        <img src="${esc(user.avatar || avatarFor(user.role))}" alt="${esc(user.name)}">
      </button>
      <button class="icon-btn" id="gear-btn" title="Settings" aria-label="Settings">${I.gear}</button>
    </div>
  </header>`;
}

export function railHTML() {
  return `<aside class="rail"><a href="#" id="rail-home" aria-label="GOAD">${LOGO_INLINE}</a></aside>`;
}

export function modal({ title, body, actions, onMount }) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
    <h3>${esc(title)}</h3>
    <div class="modal-body">${body}</div>
    <div class="modal-actions">${actions}</div>
  </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onKey(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } });
  if (onMount) onMount(overlay, close);
  return { el: overlay, close };
}

export function confirmModal({ title, message, confirmText = 'Delete', danger = true, onConfirm }) {
  return modal({
    title,
    body: `<p>${esc(message)}</p>`,
    actions: `<button class="btn-ghost" data-cancel>Cancel</button>
      <button class="${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${esc(confirmText)}</button>`,
    onMount(el, close) {
      el.querySelector('[data-cancel]').addEventListener('click', close);
      el.querySelector('[data-confirm]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        try { await onConfirm(); close(); } catch (err) { e.target.disabled = false; toast(err.message, 'error'); }
      });
    },
  });
}

export function openEditProfileModal(user, onSaved) {
  return modal({
    title: 'Edit profile',
    body: `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:10px">
        <div class="profile-photo" style="width:64px;height:64px"><img id="edit-avatar-preview" src="${esc(user.avatar || avatarFor(user.role))}" alt=""></div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <label class="btn-outline" style="cursor:pointer">Change photo<input type="file" id="edit-avatar" accept="image/*" hidden></label>
        </div>
      </div>
      <div class="avatar-crop-wrap" id="avatar-crop-wrap" hidden>
        <div class="avatar-crop-box" id="avatar-crop-box" title="Drag to reposition">
          <img id="avatar-crop-img" alt="Crop preview">
        </div>
        <div class="avatar-crop-controls">
          <span style="font-size:12px;color:var(--muted);white-space:nowrap">Drag to adjust · Zoom</span>
          <input type="range" id="avatar-zoom" min="100" max="300" value="100" aria-label="Zoom profile photo">
          <button type="button" class="btn-ghost" id="avatar-autofit" style="padding:4px 10px;font-size:12px">Auto-fit</button>
        </div>
      </div>
      <label class="field-label">Full name</label>
      <input class="field-input" id="edit-name" value="${esc(user.name)}">
      <label class="field-label">Email</label>
      <input class="field-input" id="edit-email" type="email" value="${esc(user.email)}">`,
    actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-save>Save profile</button>`,
    onMount(el, close) {
      let file = null;
      let objectUrl = null;
      const previewImg = el.querySelector('#edit-avatar-preview');
      const cropWrap = el.querySelector('#avatar-crop-wrap');
      const cropBox = el.querySelector('#avatar-crop-box');
      const cropImg = el.querySelector('#avatar-crop-img');
      const zoomSlider = el.querySelector('#avatar-zoom');
      const autoFitBtn = el.querySelector('#avatar-autofit');
      const viewSize = () => cropBox.clientWidth || 164;

      let cropState = null; // { naturalWidth, naturalHeight, baseScale, zoom, panX, panY }
      const revokeUrl = () => { if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; } };
      const obs = new MutationObserver(() => { if (!document.body.contains(el)) { revokeUrl(); obs.disconnect(); } });
      obs.observe(document.body, { childList: true });

      const clampPan = () => {
        if (!cropState) return;
        const v = viewSize();
        const w = cropState.naturalWidth * cropState.baseScale * cropState.zoom;
        const h = cropState.naturalHeight * cropState.baseScale * cropState.zoom;
        const maxX = Math.max(0, (w - v) / 2);
        const maxY = Math.max(0, (h - v) / 2);
        cropState.panX = Math.max(-maxX, Math.min(maxX, cropState.panX));
        cropState.panY = Math.max(-maxY, Math.min(maxY, cropState.panY));
      };

      const renderCrop = () => {
        if (!cropState) return;
        clampPan();
        const w = cropState.naturalWidth * cropState.baseScale * cropState.zoom;
        const h = cropState.naturalHeight * cropState.baseScale * cropState.zoom;
        cropImg.style.width = `${w}px`;
        cropImg.style.height = `${h}px`;
        cropImg.style.transform = `translate(calc(-50% + ${cropState.panX}px), calc(-50% + ${cropState.panY}px))`;
      };

      const resetFit = () => {
        if (!cropState) return;
        cropState.zoom = 1;
        cropState.panX = 0;
        cropState.panY = 0;
        zoomSlider.value = '100';
        renderCrop();
      };

      el.querySelector('#edit-avatar').addEventListener('change', (e) => {
        const picked = e.target.files[0] || null;
        if (!picked) return;
        file = picked;
        revokeUrl();
        objectUrl = URL.createObjectURL(picked);
        previewImg.src = objectUrl;
        cropImg.onload = () => {
          const v = viewSize();
          const nw = cropImg.naturalWidth || v;
          const nh = cropImg.naturalHeight || v;
          cropState = {
            naturalWidth: nw,
            naturalHeight: nh,
            baseScale: Math.max(v / nw, v / nh),
            zoom: 1,
            panX: 0,
            panY: 0,
          };
          zoomSlider.value = '100';
          cropWrap.hidden = false;
          requestAnimationFrame(() => {
            const vNow = viewSize();
            cropState.baseScale = Math.max(vNow / nw, vNow / nh);
            renderCrop();
          });
        };
        cropImg.src = objectUrl;
      });

      zoomSlider.addEventListener('input', () => {
        if (!cropState) return;
        cropState.zoom = Math.max(1, Math.min(3, Number(zoomSlider.value) / 100));
        renderCrop();
      });
      autoFitBtn.addEventListener('click', resetFit);

      let dragging = false;
      let startX = 0;
      let startY = 0;
      let startPanX = 0;
      let startPanY = 0;
      cropBox.addEventListener('pointerdown', (ev) => {
        if (!cropState) return;
        dragging = true;
        startX = ev.clientX;
        startY = ev.clientY;
        startPanX = cropState.panX;
        startPanY = cropState.panY;
        cropBox.setPointerCapture?.(ev.pointerId);
        cropBox.classList.add('dragging');
      });
      cropBox.addEventListener('pointermove', (ev) => {
        if (!dragging || !cropState) return;
        cropState.panX = startPanX + (ev.clientX - startX);
        cropState.panY = startPanY + (ev.clientY - startY);
        renderCrop();
      });
      const stopDrag = () => { dragging = false; cropBox.classList.remove('dragging'); };
      cropBox.addEventListener('pointerup', stopDrag);
      cropBox.addEventListener('pointercancel', stopDrag);
      cropBox.addEventListener('wheel', (ev) => {
        if (!cropState) return;
        ev.preventDefault();
        const next = Math.max(1, Math.min(3, cropState.zoom + (ev.deltaY < 0 ? 0.12 : -0.12)));
        cropState.zoom = next;
        zoomSlider.value = String(Math.round(next * 100));
        renderCrop();
      }, { passive: false });

      const buildCroppedFile = () => new Promise((resolve) => {
        if (!file || !cropState) return resolve(file);
        const OUT = 512;
        const v = viewSize();
        const ratio = OUT / v;
        const canvas = document.createElement('canvas');
        canvas.width = OUT;
        canvas.height = OUT;
        const ctx = canvas.getContext('2d');
        const drawW = cropState.naturalWidth * cropState.baseScale * cropState.zoom * ratio;
        const drawH = cropState.naturalHeight * cropState.baseScale * cropState.zoom * ratio;
        const drawX = (OUT - drawW) / 2 + cropState.panX * ratio;
        const drawY = (OUT - drawH) / 2 + cropState.panY * ratio;
        ctx.drawImage(cropImg, drawX, drawY, drawW, drawH);
        canvas.toBlob((blob) => {
          resolve(blob ? new File([blob], 'avatar.png', { type: 'image/png' }) : file);
        }, 'image/png');
      });

      el.querySelector('[data-cancel]').addEventListener('click', close);
      el.querySelector('[data-save]').addEventListener('click', async (e) => {
        const name = el.querySelector('#edit-name').value.trim();
        const email = el.querySelector('#edit-email').value.trim();
        e.target.disabled = true;
        try {
          const uploadFile = await buildCroppedFile();
          const fd = new FormData();
          fd.append('name', name);
          fd.append('email', email);
          if (uploadFile) fd.append('avatar', uploadFile, uploadFile.name);
          const res = await api('/api/profile', { method: 'POST', form: fd });
          user.name = res.user.name;
          user.email = res.user.email;
          user.avatar = res.user.avatar;
          const nEl = document.querySelector('.profile-name');
          const eEl = document.querySelector('.profile-email');
          const pEl = document.querySelector('.profile-photo img');
          const topAvatar = document.querySelector('#profile-avatar-btn img');
          if (nEl) nEl.textContent = user.name;
          if (eEl) eEl.textContent = user.email;
          if (pEl) pEl.src = user.avatar;
          if (topAvatar) topAvatar.src = user.avatar;
          if (onSaved) onSaved(user);
          toast('Profile updated', 'success');
          close();
        } catch (err) {
          e.target.disabled = false;
          toast(err.message, 'error');
        }
      });
    },
  });
}

export function openProfileMenu(anchor, user, onAction) {
  const existing = $('.menu.profile-menu');
  if (existing) { existing.remove(); return; }
  const menu = document.createElement('div');
  menu.className = 'menu profile-menu';
  menu.style.top = `${anchor.getBoundingClientRect().bottom + 8}px`;
  menu.style.left = `${Math.max(12, anchor.getBoundingClientRect().right - 200)}px`;
  menu.innerHTML = `
    <button data-act="settings">${I.gear} Settings</button>
    <button data-act="logout">${I.logout} Sign out</button>`;
  document.body.appendChild(menu);
  const off = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off); } };
  setTimeout(() => document.addEventListener('mousedown', off), 0);
  menu.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    menu.remove();
    onAction(btn.dataset.act);
  });
}

// Sidebar (agents / people) ---------------------------------------------------
export function renderSidebar(container, { agents = [], users = [], activeId, filter = '', kind = 'agents' }) {
  const f = filter.trim().toLowerCase();
  const match = (a) => !f || (a.name || '').toLowerCase().includes(f) || (a.role || '').toLowerCase().includes(f) || (a.email || '').toLowerCase().includes(f);
  const agentItems = agents.filter(match);
  const userItems = (kind === 'users' || kind === 'both') ? users.filter(match) : [];
  const item = (a, isAgent) => {
    const meta = statusMeta(a.status || 'Offline');
    const lastText = a.lastMessage || a.lastActivity || (isAgent ? 'No activity yet' : 'No messages yet');
    const peerId = a.userId ?? a.id;
    const img = isAgent ? agentAvatar(a.code, a.name, a.avatar) : (a.avatar || avatarFor('user'));
    const dotSize = Number(peerId) === Number(activeId) ? 'width:10px;height:10px' : 'width:9px;height:9px';
    return `
    <button class="agent-item ${Number(peerId) === Number(activeId) ? 'selected' : ''}" data-id="${peerId}" data-kind="${isAgent ? 'agent' : 'user'}">
      <span class="agent-avatar">
        <img src="${esc(img)}" alt="">
      </span>
      <span class="agent-main">
        <span class="agent-name-row"><span class="agent-name">${esc(a.name)}</span><span class="agent-time">${esc(fmtRelative(a.lastMessageAt || a.lastActivityAt))}</span></span>
        <span class="agent-sub">${meta.work ? statusBadgeHTML(a.status) : `<i class="${meta.dot}" style="${dotSize}"></i>`}${esc(a.role || '')}</span>
        ${Number(peerId) === Number(activeId) ? '' : `<span class="agent-last">${esc(lastText)}</span>`}
      </span>
    </button>`;
  };
  let html = '';
  if (kind === 'users' || kind === 'both') {
    if (kind === 'both' && userItems.length) html += `<div class="sidebar-caption">Users</div>`;
    html += userItems.map((a) => item(a, false)).join('');
  }
  if (kind === 'agents' || kind === 'both') {
    if (kind === 'both' && agentItems.length) html += `<div class="sidebar-caption">Agents</div>`;
    html += agentItems.map((a) => item(a, true)).join('');
  }
  container.innerHTML = html || `<div class="sidebar-empty">${kind === 'both' ? 'No users or agents yet — users appear once signed up.' : `No ${kind === 'users' ? 'users' : 'matches'} found`}</div>`;
}

export function waveformBars(seed = 1, n = 64) {
  let s = seed;
  const bars = [];
  for (let i = 0; i < n; i++) {
    s = (s * 9301 + 49297) % 233280;
    const rnd = s / 233280;
    const bell = Math.sin((i / (n - 1)) * Math.PI);
    const h = Math.max(2, Math.round((0.25 + rnd * 0.75) * bell * 30));
    bars.push(h);
  }
  return bars;
}

export async function copyText(value) {
  const text = String(value ?? '');
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

export function copyFieldHTML(id, label, value, { mono = true } = {}) {
  return `
    <label class="field-label" for="${esc(id)}">${esc(label)}</label>
    <div class="copy-row">
      <input class="field-input${mono ? ' mono' : ''}" id="${esc(id)}" data-copy-input value="${esc(value)}" readonly title="Tap to copy ${esc(label)}">
      <button type="button" class="btn-outline copy-btn" data-copy-target="${esc(id)}">Copy</button>
    </div>`;
}

export function bindCopyHandlers(root) {
  const copyFrom = async (input, btn) => {
    if (!input) return;
    input.select?.();
    const ok = await copyText(input.value);
    if (!ok) return toast('Could not copy automatically — select and copy manually.', 'error');
    if (btn) {
      btn.textContent = 'Copied ✓';
      btn.classList.add('copied');
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.textContent = 'Copy';
        btn.classList.remove('copied');
      }, 1800);
    }
    toast('Copied to clipboard', 'success');
  };
  for (const btn of root.querySelectorAll('[data-copy-target]')) {
    const input = root.querySelector(`#${CSS.escape(btn.dataset.copyTarget)}`);
    btn.addEventListener('click', () => copyFrom(input, btn));
    input?.addEventListener('click', () => copyFrom(input, btn));
  }
}
