// CSV parsing (RFC 4180: quoted fields, escaped quotes, newlines inside quotes, BOM)
// and format detection for Chrome/Google and Apple Passwords exports.

export function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* ignore; \n ends the row */ }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0].trim() === ''));
}

// Returns { kind, col } where col maps canonical names to column indexes.
export function detectFormat(header) {
  const h = header.map(x => x.trim().toLowerCase());
  const at = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
  const col = {
    title: at('name', 'title'),
    url: at('url', 'website', 'login_uri'),
    user: at('username', 'login_username'),
    pass: at('password', 'login_password'),
    notes: at('note', 'notes'),
    otp: at('otpauth', 'login_totp', 'totp'),
  };
  if (col.url < 0 || col.user < 0 || col.pass < 0) return null;
  const kind = h.includes('otpauth') || h.includes('title') ? 'Apple Passwords'
    : h.includes('name') ? 'Chrome / Google' : 'Generic';
  return { kind, col };
}

// Parse one export file into flat entries. Throws on an unrecognised format.
export function readExport(text, source) {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('file is empty');
  const fmt = detectFormat(rows[0]);
  if (!fmt) throw new Error('not a Chrome or Apple Passwords export (missing url/username/password columns)');
  const get = (r, k) => (fmt.col[k] >= 0 ? (r[fmt.col[k]] ?? '') : '');
  const entries = rows.slice(1).map(r => ({
    source,
    title: get(r, 'title').trim(),
    url: get(r, 'url').trim(),
    user: get(r, 'user').trim(),
    pass: get(r, 'pass'),           // never trimmed: spaces can be part of a password
    notes: get(r, 'notes').trim(),
    otp: get(r, 'otp').trim(),
  }));
  return { kind: fmt.kind, entries };
}

// Kept logins → a CSV 1Password imports (same columns as Apple's Passwords export).
const cell = v => (/[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
export function keptCSV(kept) {
  const rows = [['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAuth'],
    ...kept.map(k => [k.site, k.url || 'https://' + k.site, k.user, k.pass, '', k.otp || ''])];
  return rows.map(r => r.map(v => cell(String(v ?? ''))).join(',')).join('\r\n') + '\r\n';
}
