// Pure JS HMAC-SHA256 JWT (HS256) — safe in Node and Cloudflare Workers (WebCrypto).
const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function key(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signJwt(payload, secret, expiresInSec) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + expiresInSec };
  const h = b64url(enc.encode(JSON.stringify(header)));
  const p = b64url(enc.encode(JSON.stringify(body)));
  const sig = await crypto.subtle.sign('HMAC', await key(secret), enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}

export async function verifyJwt(token, secret) {
  if (!token || token.split('.').length !== 3) return null;
  const [h, p, s] = token.split('.');
  let hdr;
  try { hdr = JSON.parse(new TextDecoder().decode(b64urlDecode(h))); } catch { return null; }
  if (!hdr || hdr.alg !== 'HS256') return null;
  const ok = await crypto.subtle.verify('HMAC', await key(secret), b64urlDecode(s), enc.encode(`${h}.${p}`));
  if (!ok) return null;
  let body;
  try { body = JSON.parse(new TextDecoder().decode(b64urlDecode(p))); } catch { return null; }
  if (!body.exp || body.exp < Math.floor(Date.now() / 1000)) return null;
  return body;
}

export async function hashPassword(password) {
  const data = enc.encode(password);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await crypto.subtle.importKey('raw', data, 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, bits, 256);
  return `pbkdf2$${100000}$${b64url(salt)}$${b64url(new Uint8Array(derived))}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, iterStr, saltStr, hashStr] = String(stored).split('$');
    if (scheme !== 'pbkdf2') return false;
    const salt = b64urlDecode(saltStr);
    const bits = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const derived = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: parseInt(iterStr, 10), hash: 'SHA-256' }, bits, 256));
    const expected = b64urlDecode(hashStr);
    if (derived.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < derived.length; i++) diff |= derived[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

export function randomToken(bytes = 32) {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return b64url(arr).replace(/[^a-zA-Z0-9]/g, '').slice(0, 43);
}

// Constant-time string comparison (hashes both inputs first to avoid length leaks).
export async function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(ha, hb);
  }
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

const dec = new TextDecoder();

async function vaultKey(secret) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`agent-pw-vault:${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealSecret(plaintext, secret) {
  const text = String(plaintext ?? '');
  if (!text || !secret) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vaultKey(secret), enc.encode(text));
  return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

export async function unsealSecret(token, secret) {
  if (!token || !secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const iv = b64urlDecode(parts[1]);
    const ct = b64urlDecode(parts[2]);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await vaultKey(secret), ct);
    return dec.decode(pt);
  } catch {
    return null;
  }
}
