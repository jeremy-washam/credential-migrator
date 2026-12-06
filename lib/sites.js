// Grouping exported entries into sites → usernames → distinct old passwords.

// Two-label public suffixes common enough to matter (no full Public Suffix List bundled).
const MULTI = new Set(['co.uk','org.uk','ac.uk','gov.uk','me.uk','com.au','net.au','org.au','co.nz','co.jp','ne.jp','or.jp',
  'com.br','com.mx','co.in','co.za','com.sg','com.cn','com.tr','co.kr','com.hk','com.tw','co.il','com.ar','co.id','com.my']);

// Different domains that are the same account.
const ALIASES = {
  'icloud.com': 'apple.com', 'me.com': 'apple.com', 'mac.com': 'apple.com',
  'gmail.com': 'google.com', 'googlemail.com': 'google.com', 'youtube.com': 'google.com',
  'live.com': 'microsoft.com', 'outlook.com': 'microsoft.com', 'hotmail.com': 'microsoft.com',
  'microsoftonline.com': 'microsoft.com', 'xbox.com': 'microsoft.com', 'skype.com': 'microsoft.com', 'office.com': 'microsoft.com',
  'protonmail.com': 'proton.me', 'proton.ch': 'proton.me',
};

// Email providers go first: every password reset depends on them.
export const EMAIL_FIRST = ['google.com', 'apple.com', 'microsoft.com', 'yahoo.com', 'proton.me', 'aol.com',
  'fastmail.com', 'zoho.com', 'gmx.com', 'yandex.com', 'tuta.com', 'hey.com'];

// Sign-in for these is blocked in many embedded contexts; harmless here but flagged in the UI.
export const SAFARI_HINT = new Set(['google.com', 'apple.com']);

export function registrable(host) {
  host = host.toLowerCase().replace(/\.$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost' || !host.includes('.')) return host;
  const p = host.split('.');
  const last2 = p.slice(-2).join('.');
  const base = MULTI.has(last2) && p.length >= 3 ? p.slice(-3).join('.') : last2;
  return ALIASES[base] || base;
}

export function hostOf(url) {
  if (!url) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
  try { return new URL(url).hostname; } catch { return ''; }
}

// android://<hash>@com.spotify.music/ → spotify.com (best effort)
function androidSite(url) {
  const m = /^android:\/\/[^@]*@([\w.]+)/i.exec(url);
  if (!m) return null;
  const parts = m[1].toLowerCase().split('.');
  if (parts.length >= 2 && ['com', 'org', 'net', 'io', 'co', 'app', 'de', 'uk'].includes(parts[0])) return registrable(parts[1] + '.' + parts[0]);
  return 'android:' + m[1].toLowerCase();
}

export function siteKey(url, title) {
  const a = androidSite(url || '');
  if (a) return a;
  let host = hostOf(url);
  if (!host && title) host = hostOf(title.replace(/\s*\(.*\)\s*$/, '')); // Apple titles look like "aa.com (username)"
  return host ? registrable(host) : '';
}

// Every domain whose pages count as this site (for the fill safety check).
export function domainsFor(key) {
  return [key, ...Object.keys(ALIASES).filter(k => ALIASES[k] === key)];
}

export function hostMatches(hostname, domains) {
  const h = (hostname || '').toLowerCase();
  return domains.some(d => h === d || h.endsWith('.' + d));
}

function bestLoginUrl(urls, key) {
  const web = urls.filter(u => /^https?:\/\//i.test(u));
  const loginish = web.find(u => /log-?in|sign-?in|auth|account/i.test(u));
  if (loginish) return loginish;
  if (web.length) return web.sort((a, b) => a.length - b.length)[0];
  return key.includes('.') && !key.startsWith('android:') ? 'https://' + key : '';
}

let seq = 0;
const id = () => (++seq).toString(36) + Math.random().toString(36).slice(2, 7);

// entries: [{source,title,url,user,pass,notes,otp}] from all files.
// Returns { sites, stats }.
export function buildQueue(entries) {
  const bySite = new Map();
  let skippedNoPassword = 0, duplicates = 0;
  for (const e of entries) {
    if (!e.pass) { skippedNoPassword++; continue; }
    const key = siteKey(e.url, e.title) || (e.title || '(unknown site)').toLowerCase();
    if (!bySite.has(key)) bySite.set(key, { key, urls: new Set(), users: new Map() });
    const s = bySite.get(key);
    if (e.url) s.urls.add(e.url);
    const ukey = e.user.toLowerCase();
    if (!s.users.has(ukey)) s.users.set(ukey, { id: id(), u: e.user, olds: [], otp: '', phase: 'login', worked: null });
    const u = s.users.get(ukey);
    if (e.otp && !u.otp) u.otp = e.otp;
    const dup = u.olds.find(o => o.p === e.pass);
    if (dup) { duplicates++; if (!dup.src.includes(e.source)) dup.src.push(e.source); }
    else u.olds.push({ id: id(), p: e.pass, src: [e.source] });
  }
  const sites = [...bySite.values()].map(s => ({
    key: s.key,
    domains: domainsFor(s.key),
    loginUrl: bestLoginUrl([...s.urls], s.key),
    status: 'todo',
    users: [...s.users.values()],
  }));
  const rank = k => { const i = EMAIL_FIRST.indexOf(k); return i < 0 ? EMAIL_FIRST.length : i; };
  sites.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  const logins = sites.reduce((n, s) => n + s.users.reduce((m, u) => m + u.olds.length, 0), 0);
  return { sites, stats: { rows: entries.length, sites: sites.length, logins, duplicates, skippedNoPassword,
    usernames: sites.reduce((n, s) => n + s.users.length, 0), withOtp: sites.reduce((n, s) => n + s.users.filter(u => u.otp).length, 0) } };
}

export function changePasswordUrl(site) {
  const host = hostOf(site.loginUrl) || site.key;
  return host.includes('.') ? `https://${host}/.well-known/change-password` : '';
}
