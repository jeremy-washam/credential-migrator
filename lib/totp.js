// TOTP (RFC 6238) from an otpauth:// URI, as found in Apple Passwords' OTPAuth column.

export function parseOtpauth(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol !== 'otpauth:') return null;
    const p = u.searchParams;
    const secret = (p.get('secret') || '').replace(/\s|=/g, '').toUpperCase();
    if (!secret) return null;
    const alg = (p.get('algorithm') || 'SHA1').toUpperCase().replace('SHA', 'SHA-');
    return { secret, digits: +(p.get('digits') || 6), period: +(p.get('period') || 30), algorithm: alg };
  } catch { return null; }
}

function base32(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const c of s) {
    const i = A.indexOf(c); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export async function totp(params, nowMs = Date.now()) {
  const counter = Math.floor(nowMs / 1000 / params.period);
  const msg = new ArrayBuffer(8); const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32)); view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey('raw', base32(params.secret), { name: 'HMAC', hash: params.algorithm }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** params.digits).padStart(params.digits, '0');
}

export const secondsLeft = (params, nowMs = Date.now()) => params.period - Math.floor(nowMs / 1000) % params.period;
