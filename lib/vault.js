// Encrypted storage.
//  - Data at rest: chrome.storage.local "vault" = { v, salt, iv, ct } (AES-256-GCM).
//  - Key: derived from your passphrase with PBKDF2-SHA256 (600k iterations).
//  - While unlocked, the raw key sits in chrome.storage.session (memory only, cleared when
//    Chrome closes or on lock; not readable by content scripts or web pages).

const ITER = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();
export function b64(buf) {
  const a = new Uint8Array(buf); let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function seal(key, salt, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  return { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function open(key, blob) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.ct));
  return JSON.parse(dec.decode(pt));
}

export async function create(passphrase, data) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt);
  return { key, blob: await seal(key, salt, data) };
}

// Throws if the passphrase is wrong (GCM authentication fails).
export async function unlock(passphrase, blob) {
  const key = await deriveKey(passphrase, unb64(blob.salt));
  return { key, data: await open(key, blob) };
}

export const exportKey = async key => b64(await crypto.subtle.exportKey('raw', key));
export const importKey = raw => crypto.subtle.importKey('raw', unb64(raw), 'AES-GCM', true, ['encrypt', 'decrypt']);
