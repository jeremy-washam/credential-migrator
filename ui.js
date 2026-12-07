import { readExport, keptCSV } from './lib/csv.js';
import { buildQueue, changePasswordUrl, hostOf, hostMatches, strength, annotateReuse } from './lib/sites.js';
import * as V from './lib/vault.js';
import { parseOtpauth, totp, secondsLeft } from './lib/totp.js';
import { fillInPage, copyInPage } from './lib/fill.js';

const MODE = new URLSearchParams(location.search).get('mode') === 'palette' ? 'palette' : 'panel';
document.body.classList.add(MODE);

let key = null, salt = null, data = null, lastCt = null;
let screen = 'loading', focus = 0;
const tried = {};               // username id → id of the old password last filled
let revealed = null, revealTimer;  // username id whose passwords are shown (auto-hides after 15 s)
const EYE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>', EYE_OFF = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7c2 0 3.7.7 5.1 1.6M22 12s-3.6 7-10 7c-2 0-3.7-.7-5.1-1.6"/><path d="M3 3l18 18"/></svg>';
const pwText = (u, o) => (revealed === u.id ? esc(o.p) : MASK);
const pwCls = u => (revealed === u.id ? 'pw shown' : 'pw');
const eyeBtn = u => `<button class="ico" data-act="reveal" title="${revealed === u.id ? 'Hide' : 'Show'} passwords (V)">${revealed === u.id ? EYE_OFF : EYE}</button>`;
let importState = { files: [], entries: [] };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kh = k => `<span class="kh">${esc(k)}</span>`;
const MASK = '••••••••••';
const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#6366f1'];
const color = s => COLORS[[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

/* ---------------- toast ---------------- */
let toastTimer;
let pendingUndo = null;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (undo ? ' <a id="undo">Undo</a>' : '');
  t.classList.add('on');
  if (undo) {
    pendingUndo = { msg, run: undo };                 // stays available (Z) until the next change
    $('#undo').onclick = () => act.undo();
    if (screen === 'main' || screen === 'finish') render();
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), undo ? 5000 : 2200);
}

/* ---------------- storage ---------------- */
async function save() {
  pendingUndo = null;                                 // any change makes the last undo stale
  const blob = await V.seal(key, V.unb64(salt), data);
  lastCt = blob.ct;
  await chrome.storage.local.set({ vault: blob });
}
let lastTouch = 0;
function touch() {
  if (Date.now() - lastTouch < 15000) return;
  lastTouch = Date.now();
  chrome.storage.session.set({ last: lastTouch });
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session' && 'key' in changes && !changes.key.newValue && key) { lockedElsewhere(); return; }
  if (area === 'local' && changes.vault?.newValue && key && changes.vault.newValue.ct !== lastCt) {
    data = await V.open(key, changes.vault.newValue);          // the other view (panel/palette) changed it
    pendingUndo = null;
    lastCt = changes.vault.newValue.ct;
    if (screen === 'main') render();
  }
  if (area === 'local' && 'vault' in changes && !changes.vault.newValue) { key = null; data = null; screen = 'setup'; render(); }
});

/* ---------------- tabs ---------------- */
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}
const site = () => data.sites[data.pos];
const users = () => site().users.filter(u => u.phase !== 'removed');
const U = () => site().users[focus];

async function tabOnSite() {
  const tab = await activeTab();
  if (!tab) { toast('No browser tab found'); return null; }
  const host = hostOf(tab.url || '');
  if (!hostMatches(host, site().domains)) {
    toast(`This tab is on ${host || 'a non-web page'}, not ${site().key}. Press L to open the login page.`);
    return null;
  }
  return tab;
}

async function announce() {
  const tab = await activeTab();
  const domains = key && screen === 'main' && site() ? site().domains : [];
  await chrome.storage.session.set({ domains });
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'active', on: domains.length > 0, domains }).catch(() => {});
}

async function navigate(url, onlyIfOffSite = false) {
  if (!url) { toast('No web address saved for this site. Open it yourself.'); return; }
  const tab = await activeTab();
  if (!tab) return;
  if (onlyIfOffSite && hostMatches(hostOf(tab.url || ''), site().domains)) return;
  await chrome.tabs.update(tab.id, { url });
}

/* ---------------- clipboard ---------------- */
let clearTimer;
async function copy(text, label, secret = true) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* panel not focused */ }
  if (!ok) {
    const tab = secret ? await tabOnSite() : await activeTab();
    if (tab) {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: copyInPage, args: [text] }).catch(() => [{}]);
      ok = !!r?.result;
    }
  }
  if (!ok) return toast('Copy failed. Click inside the panel and try again.');
  toast(`Copied ${label}${secret ? ' · clears in 30s' : ''}`);
  if (secret) {
    clearTimeout(clearTimer);
    clearTimer = setTimeout(async () => {
      try { await navigator.clipboard.writeText(''); }
      catch { const tab = await activeTab(); if (tab) chrome.scripting.executeScript({ target: { tabId: tab.id }, func: copyInPage, args: [''] }).catch(() => {}); }
    }, 30000);
  }
}

/* ---------------- fill ---------------- */
async function fill(args, what) {
  const tab = await tabOnSite();
  if (!tab) return false;
  let results = [];
  try {
    results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: fillInPage,
      args: [{ domains: site().domains, ...args }] });
  } catch (e) { toast('Could not fill this page: ' + e.message); return false; }
  const hit = results.map(r => r.result).find(r => r?.filled);
  if (!hit) {
    const why = results.map(r => r.result?.reason).find(Boolean);
    toast(`Couldn't find ${what} on this page${why ? ` (${why})` : ''}. Use Copy instead.`);
    return false;
  }
  toast(`Filled ${hit.fields.join(' + ')}`);
  return true;
}

/* ---------------- 2FA ---------------- */
const otpParams = u => (u.otp ? parseOtpauth(u.otp) : null);
async function refreshOtp() {
  for (const el of document.querySelectorAll('[data-otp]')) {
    const u = site()?.users.find(x => x.id === el.dataset.otp);
    const p = u && otpParams(u);
    if (!p) continue;
    const code = await totp(p);
    el.textContent = code.slice(0, code.length / 2) + ' ' + code.slice(code.length / 2);
    const ring = el.parentElement.querySelector('[data-ring]');
    if (ring) ring.setAttribute('stroke-dashoffset', (44 * (1 - secondsLeft(p) / p.period)).toFixed(1));
  }
}
setInterval(() => { if (screen === 'main') refreshOtp(); }, 1000);

/* ---------------- flow actions ---------------- */
function pickOld(u, j) {
  if (j != null) return u.olds[j];
  return u.olds.find(o => o.id === tried[u.id]) || u.olds[0];
}

const act = {
  focus(i) { focus = +i; revealed = null; render(); },
  reveal() {
    const u = U(); clearTimeout(revealTimer);
    revealed = revealed === u.id ? null : u.id;
    if (revealed) revealTimer = setTimeout(() => { revealed = null; if (screen === 'main') render(); }, 15000);
    render();
  },
  async copyUser(i = focus) { const u = site().users[+i]; await copy(u.u, 'username', false); },
  async copyOld(j) { const o = U().olds[+j]; if (o) await copy(o.p, `old password ${+j + 1}`); },
  async fillOld(j) {
    const u = U(), o = u.olds[+j];
    if (!o || u.phase !== 'login') return;
    tried[u.id] = o.id;
    render();
    await fill({ mode: 'login', user: u.u, pass: o.p }, 'a login form');
  },
  async worked(j) {
    const u = U(); if (u.phase !== 'login') return;
    const o = pickOld(u, j == null ? null : +j); if (!o) return;
    u.worked = o.id; u.phase = 'change';
    u.plan = safeToKeep(o) ? 'keep' : 'change';
    await save(); render();
    if (u.plan === 'change') await openChangePage();
  },
  async togglePlan() {
    const u = U(); if (u.phase !== 'change' || !u.worked) return;
    u.plan = u.plan === 'keep' ? 'change' : 'keep';
    await save(); render();
    if (u.plan === 'change') await openChangePage();
  },
  async failed(j) {
    const u = U(); if (u.phase !== 'login') return;
    const o = pickOld(u, j == null ? null : +j); if (!o) return;
    const at = u.olds.indexOf(o);
    u.olds.splice(at, 1); delete tried[u.id];
    await save(); render();
    toast('Old password deleted', async () => { u.olds.splice(at, 0, o); await save(); render(); });
  },
  async reset() { const u = U(); u.phase = 'change'; u.worked = null; await save(); render(); toast("Use the site's “Forgot password” link"); },
  async removeUser() {
    const i = data.pos, snap = structuredClone(site()), u = U();
    u.phase = 'removed'; u.olds = []; u.otp = '';
    await afterUserFinished(i, snap, `Skipped ${u.u || 'username'}`);
  },
  async copyWorked() { const u = U(); const o = u.olds.find(x => x.id === u.worked); if (o) await copy(o.p, 'old password'); },
  async fillCurrent() {
    const u = U(); const o = u.olds.find(x => x.id === u.worked);
    if (!o) return toast('No old password for this username (it was reset by email)');
    await fill({ mode: 'current', pass: o.p }, 'a current-password field');
  },
  async copyOtpCode() { const u = U(); const p = otpParams(u); if (!p) return; await copy(await totp(p), '2FA code', false); },
  async copyOtpKey() { const u = U(); if (!u.otp) return; await copy(u.otp, '2FA setup key'); },
  async changed() {
    const u = U(); if (u.phase !== 'change') return;
    const i = data.pos, snap = structuredClone(site());
    const w = u.plan === 'keep' && u.olds.find(o => o.id === u.worked);
    u.kept = !!w;
    const keptBefore = [...(data.kept || [])];
    if (w) data.kept = [...keptBefore, { site: snap.key, url: snap.loginUrl, user: u.u, pass: w.p, otp: u.otp || '' }];  // exported for 1Password at the end
    u.phase = 'done'; u.olds = []; u.otp = ''; u.worked = null;
    await afterUserFinished(i, snap, u.kept ? 'Kept' : 'Done', () => { data.kept = keptBefore; });
  },
  async changePage() { await navigate(changePasswordUrl(site())); },
  async loginPage() { await navigate(site().loginUrl); },
  async skip() {
    const i = data.pos, before = structuredClone(site());
    finishSite('skipped');
    await advance();
    toast(`Skipped ${before.key}`, async () => { data.sites[i] = before; data.pos = i; focus = 0; screen = 'main'; await save(); await announce(); render(); });
  },
  async later() {
    const from = data.pos, s = data.sites[from];
    if (!data.sites.some((x, i) => i !== from && x.status === 'todo')) return toast('This is the last site left');
    data.sites.splice(from, 1); data.sites.push(s);     // passwords and progress kept
    data.pos = from - 1;                                // advance() looks after this index
    await advance();
    toast(`${s.key} moved to the end`, async () => {
      data.sites.splice(data.sites.indexOf(s), 1); data.sites.splice(from, 0, s);
      data.pos = from; focus = Math.max(0, s.users.findIndex(u => u.phase === 'login' || u.phase === 'change'));
      screen = 'main'; await save(); await announce(); render(); await navigate(s.loginUrl, true);
    });
  },
  async undo() {
    const p = pendingUndo; if (!p) return toast('Nothing to undo');
    pendingUndo = null;
    await p.run(); render();
    toast('Undone');
  },
  async next() { await advance(); },
  async lock() { await lockNow(); },
  async togglePalette(fromKey) {
    const tab = await activeTab();
    if (MODE === 'panel') {
      await chrome.storage.session.set({ palette: true });
      if (tab) await chrome.tabs.sendMessage(tab.id, { type: 'palette', show: true }).catch(() => toast('The palette can’t open on this page'));
      window.close();
    } else {
      if (fromKey) return toast('Click ▤ to dock the panel again');
      try { await chrome.sidePanel.open({ windowId: tab.windowId }); } catch { return toast('Click the extension icon to open the panel'); }
      await chrome.storage.session.set({ palette: false });
      if (tab) chrome.tabs.sendMessage(tab.id, { type: 'palette', show: false }).catch(() => {});
    }
  },
};

// i/snap: the site's index and its state before the last change (for Undo).
function safeToKeep(o) { return strength(o.p) === 'strong' && !o.reusedOn; }
function verdict(o) {
  const s = strength(o.p), r = o.reusedOn || 0;
  if (r) return ['bad', `Reused on ${r} other site${r === 1 ? '' : 's'}. Change it`];
  if (s === 'weak') return ['bad', 'Weak. Change it'];
  if (s === 'fair') return ['warn', 'Not reused, but looks human-made. Change it unless you\'re sure'];
  return ['good', 'Strong and not reused. Safe to keep'];
}
async function openChangePage() {
  const url = changePasswordUrl(site());
  if (url) { await navigate(url); toast('Opening the change-password page…'); }
}

async function afterUserFinished(i, snap, msg = 'Done', revert = null) {
  const prevFocus = focus;
  const undo = async () => { revert?.(); data.sites[i] = snap; data.pos = i; focus = prevFocus; screen = 'main'; await save(); await announce(); render(); };
  const next = site().users.findIndex(x => x.phase === 'login' || x.phase === 'change');
  if (next >= 0) { focus = next; await save(); render(); toast(`${msg}. Next username`, undo); return; }
  finishSite('done');
  await advance();
  toast(`${snap.key} finished`, undo);
}

function finishSite(status) {
  const s = site();
  data.sites[data.pos] = { key: s.key, status, users: s.users.map(u => ({ phase: u.phase })) };  // secrets dropped
}

async function advance() {
  revealed = null;
  const n = data.sites.findIndex((s, i) => i > data.pos && s.status === 'todo');
  data.pos = n >= 0 ? n : data.sites.findIndex(s => s.status === 'todo');
  focus = 0;
  if (data.pos < 0) { data.pos = data.sites.length; await save(); screen = 'finish'; await announce(); render(); return; }
  focus = Math.max(0, site().users.findIndex(u => u.phase === 'login' || u.phase === 'change'));
  await save(); render(); await announce();
  await navigate(site().loginUrl, true);
}

/* ---------------- keys ---------------- */
function handleKey(k, fromPage = false) {
  if (k === 'z' && key && (screen === 'main' || screen === 'finish')) { touch(); return act.undo(); }
  if (screen !== 'main' || !key) return;
  touch();
  const u = U();
  if (k === '\\') return act.togglePalette(fromPage);
  if (k === 'arrowdown' || k === 'arrowup') {
    const n = site().users.length; focus = (focus + (k === 'arrowdown' ? 1 : n - 1)) % n; return render();
  }
  if (k === 's') return act.skip();
  if (k === 'w') return act.later();
  if (k === 'x' && (u.phase === 'login' || u.phase === 'change')) return act.removeUser();
  if (k === 'u') return act.copyUser();
  if (k === 'v') return act.reveal();
  if (k === 'l') return act.loginPage();
  if (k === 't') return act.copyOtpCode();
  if (u.phase === 'login') {
    const n = parseInt(k, 10);
    if (n >= 1 && n <= 9) return act.fillOld(n - 1);
    if (k === 'y') return act.worked();
    if (k === 'n') return act.failed();
  } else if (u.phase === 'change') {
    if (k === 'f') return act.fillCurrent();
    if (k === 'o') return act.copyWorked();
    if (k === 'k') return act.copyOtpKey();
    if (k === 'p') return act.changePage();
    if (k === 'enter') return act.changed();
    if (k === 'e') return act.togglePlan();
  }
}
document.addEventListener('keydown', e => {
  if (e.target.closest?.('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = (e.key || '').toLowerCase();
  if (screen === 'main' && (k === 'arrowdown' || k === 'arrowup' || k === 'enter')) e.preventDefault();
  handleKey(k);
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'key' && sender.tab) handleKey(msg.key, true);
});

/* ---------------- lock / unlock ---------------- */
async function lockNow() {
  revealed = null; pendingUndo = null;
  await chrome.storage.session.clear();
  const tab = await activeTab();
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'lock' }).catch(() => {});
}
function lockedElsewhere() {
  activeTab().then(tab => tab && chrome.tabs.sendMessage(tab.id, { type: 'lock' }).catch(() => {}));
  key = null; data = null; pendingUndo = null; screen = MODE === 'palette' ? 'locked-palette' : 'unlock'; render();
}
async function unlocked(k, blobSalt, d) {
  key = k; salt = blobSalt; data = d;
  if (data.sites.some(s => (s.users || []).some(u => (u.olds || []).some(o => o.reusedOn === undefined)))) annotateReuse(data.sites);
  await chrome.storage.session.set({ key: await V.exportKey(k), last: Date.now() });
  lastTouch = Date.now();
  screen = data.sites.some(s => s.status === 'todo') ? 'main' : 'finish';
  if (screen === 'main') {
    if (!site() || site().status !== 'todo') data.pos = data.sites.findIndex(s => s.status === 'todo');
    focus = Math.max(0, site().users.findIndex(u => u.phase === 'login' || u.phase === 'change'));
  }
  render(); await announce();
  if (screen === 'main') await navigate(site().loginUrl, true);
}

/* ---------------- render ---------------- */
function render() {
  const app = $('#app');
  if (screen === 'setup') app.innerHTML = setupHTML();
  else if (screen === 'unlock') app.innerHTML = unlockHTML();
  else if (screen === 'locked-palette') app.innerHTML = `<div class="page"><h1>Locked</h1><p>Unlock from the side panel (click the extension icon).</p></div>`;
  else if (screen === 'finish') app.innerHTML = finishHTML();
  else if (screen === 'main') { app.innerHTML = mainHTML(); refreshOtp(); }
  else app.innerHTML = '';
  const auto = app.querySelector('[autofocus]'); if (auto) auto.focus();
}

function otpBlock(u, showKey) {
  if (!otpParams(u)) return '';
  return `<div class="cap"><span>2FA code</span><span>from Apple Passwords</span></div>
  <div class="list" style="margin-bottom:10px"><div class="item"><span class="otp" data-otp="${u.id}">··· ···</span>
    <svg class="ring" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7" fill="none" stroke="var(--fill2)" stroke-width="2.5"/><circle data-ring cx="10" cy="10" r="7" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-dasharray="44" transform="rotate(-90 10 10)"/></svg>
    <button class="b ghost" data-act="copyOtpCode">Copy ${kh('T')}</button>
    ${showKey ? `<button class="b ghost" data-act="copyOtpKey" title="Paste into 1Password: edit item → One-Time Password">Setup key ${kh('K')}</button>` : ''}</div></div>`;
}

function groupHTML(u, i) {
  const isFocus = i === focus;
  const st = { login: ['', 'Log in'], change: ['change', u.plan === 'keep' ? 'Keep' : 'Change'], done: ['done', u.kept ? 'Kept' : 'Changed'], removed: ['removed', 'Skipped'] }[u.phase];
  const active = u.phase === 'login' || u.phase === 'change';
  let h = `<div class="grp ${isFocus && active ? 'focus' : ''}"><div class="gh" data-act="focus" data-i="${i}">
    <span class="who">${esc(u.u) || '<span style="color:var(--text2)">(no username)</span>'}</span>
    <span class="state ${st[0]}"><i></i>${st[1]}</span>
    ${active && u.u ? `<button class="b ghost" data-act="copyUser" data-i="${i}">Copy${isFocus ? ' ' + kh('U') : ''}</button>` : ''}
    ${active && isFocus ? `<button class="b ghost" data-act="removeUser" title="Skip this username; its saved passwords are deleted">Skip ${kh('X')}</button>` : ''}</div>`;
  if (!isFocus || !active) return h + '</div>';
  h += '<div class="sec">';
  if (u.phase === 'login') {
    h += otpBlock(u, false);
    if (!u.olds.length) {
      h += `<div class="note">None of the old passwords worked.</div>
        <div class="acts"><button class="b pri" data-act="reset">Reset by email</button><button class="b" data-act="removeUser">Skip username ${kh('X')}</button></div>`;
    } else {
      h += `<div class="cap"><span>Old passwords</span><button class="b ghost" data-act="reveal" style="height:20px;padding:0 6px">${revealed === u.id ? 'Hide' : 'Show'} ${kh('V')}</button></div><div class="list">` + u.olds.map((o, j) => `
        <div class="item ${tried[u.id] === o.id ? 'tried' : ''}"><span class="ix">${j + 1}</span>
          <span class="${pwCls(u)}" data-reveal="${j}" title="Hold to reveal · from ${esc(o.src.join(' + '))}">${pwText(u, o)}</span>
          <button class="b ghost" data-act="copyOld" data-j="${j}">Copy</button>
          <button class="b" data-act="fillOld" data-j="${j}">Fill ${j < 9 ? kh(j + 1) : ''}</button>
          <button class="ico y" data-act="worked" data-j="${j}" title="Logged in (Y)">✓</button>
          <button class="ico n" data-act="failed" data-j="${j}" title="Didn't work — delete it (N)">✕</button></div>`).join('') + `</div>
        <div class="cap" style="margin-top:6px"><span>Fill, sign in, then ✓ <b>Y</b> or ✕ <b>N</b></span></div>`;
    }
  } else {
    const w = u.olds.find(o => o.id === u.worked);
    h += otpBlock(u, true);
    if (w) h += `<div class="cap"><span>Old password</span></div><div class="list"><div class="item"><span class="ix">✓</span>
      <span class="${pwCls(u)}" data-reveal-worked="1" title="Hold to reveal">${pwText(u, w)}</span>${eyeBtn(u)}
      <button class="b ghost" data-act="copyWorked">Copy ${kh('O')}</button><button class="b" data-act="fillCurrent">Fill ${kh('F')}</button></div></div>`;
    const keep = w && u.plan === 'keep';
    if (w) {
      const [tone, text] = verdict(w);
      h += `<div class="verdict ${tone}">${esc(text)}</div>
      <div class="seg"><button class="${keep ? 'on' : ''}" data-act="${keep ? '' : 'togglePlan'}">Keep it</button><button class="${keep ? '' : 'on'}" data-act="${keep ? 'togglePlan' : ''}">Change it</button><span class="kh">E</span></div>`;
    }
    if (keep) {
      h += `<ol class="steps"><li><span><b>Nothing to do now.</b> Kept logins${u.otp ? ', with their 2FA keys,' : ''} go into 1Password in one import when the queue is done.</span></li></ol>
      <div class="acts"><button class="b pri full" data-act="changed">Keep it ${kh('⏎')}</button></div>`;
    } else {
      h += `<ol class="steps">
      ${w ? '<li><span><b>Fill</b> the current-password field (F)</span></li>' : '<li><span>Finish the reset from the email the site sent you</span></li>'}
      <li><span>Click the new-password field and choose <b>1Password's suggested password</b></span></li>
      <li><span>Save on the site, then <b>save the login in 1Password</b> when it asks</span></li>
      ${u.otp ? '<li><span>In 1Password, edit the item → <b>One-Time Password</b> → paste the setup key (K)</span></li>' : ''}
      </ol>
      <div class="acts"><button class="b full" data-act="changePage">Open change-password page ${kh('P')}</button>
        <button class="b pri full" data-act="changed">Password changed ${kh('⏎')}</button></div>`;
    }
  }
  return h + '</div></div>';
}

function mainHTML() {
  const s = site();
  const total = data.sites.length, left = data.sites.filter(x => x.status === 'todo').length;
  const n = data.sites.slice(0, data.pos + 1).length;
  return `<div class="ph"><span class="fav" style="background:${color(s.key)}">${esc(s.key[0]?.toUpperCase() || '?')}</span>
      <div class="t"><h2>${esc(s.key)}</h2><div class="c">Site ${n} of ${total} · ${left} left · ${s.users.length} username${s.users.length === 1 ? '' : 's'}</div></div>
      <button class="ico" data-act="togglePalette" title="${MODE === 'panel' ? 'Float over the page' : 'Dock as side panel'} ( \\ )">${MODE === 'panel' ? '⧉' : '▤'}</button>
      <button class="ico" data-act="lock" title="Lock">🔒</button></div>
    <div class="pb">${s.users.map(groupHTML).join('')}</div>
    <div class="pf"><button class="b ghost" data-act="skip" title="Delete this site's data and move on">Skip site ${kh('S')}</button>
      <button class="b ghost" data-act="later" title="Keep it and come back after everything else">Later ${kh('W')}</button>
      ${pendingUndo ? `<button class="b ghost" data-act="undo" title="Undo: ${esc(pendingUndo.msg)}">Undo ${kh('Z')}</button>` : ''}<span class="sp"></span>
      <button class="b ghost" data-act="loginPage">Login page ${kh('L')}</button></div>`;
}

function setupHTML() {
  const st = importState;
  const files = st.files.map(f => `<div class="file"><span class="n">${esc(f.name)}</span>${f.error ? `<span class="bad">${esc(f.error)}</span>` : `<span class="k">${esc(f.kind)} · ${f.rows} rows</span>`}</div>`).join('');
  const q = st.entries.length ? buildQueue(st.entries).stats : null;
  return `<div class="page">
    <h1>Set up</h1>
    <p>Import your password exports. Everything is encrypted with your passphrase and stays in this Chrome profile.</p>
    <div class="card"><h3>1 · Exports</h3>
      <input type="file" id="files" accept=".csv,text/csv" multiple>
      <div style="margin-top:8px">${files}</div>
      ${q ? `<div class="stats"><div class="stat"><b>${q.sites}</b><span>sites</span></div><div class="stat"><b>${q.usernames}</b><span>usernames</span></div>
        <div class="stat"><b>${q.logins}</b><span>distinct old passwords</span></div><div class="stat"><b>${q.duplicates}</b><span>duplicates removed</span></div>
        <div class="stat"><b>${q.withOtp}</b><span>with 2FA codes</span></div><div class="stat"><b>${q.skippedNoPassword}</b><span>rows without a password</span></div></div>` : ''}
    </div>
    <div class="card"><h3>2 · Passphrase</h3>
      <input class="field" type="password" id="pp1" placeholder="Passphrase (12+ characters)" autocomplete="new-password">
      <input class="field" type="password" id="pp2" placeholder="Repeat passphrase" autocomplete="new-password">
      <div class="err" id="err"></div>
      <button class="b pri wide" data-act-setup="start" ${q ? '' : 'disabled'}>Encrypt and start</button>
    </div>
    <div class="card"><h3>Chrome's password manager</h3>
      <p style="margin:0 0 8px">Turn it off in this profile so it doesn't save the new passwords too.</p>
      <button class="b wide" data-act-setup="chromeOff" id="chromeOff">Turn off password saving</button>
    </div></div>`;
}

function unlockHTML() {
  return `<div class="page"><h1>Unlock</h1><p>Enter your passphrase.</p>
    <form id="unlockForm"><input class="field" type="password" id="pp" autofocus autocomplete="current-password">
    <div class="err" id="err"></div><button class="b pri wide" type="submit">Unlock</button></form>
    <p style="margin-top:22px">Forgot it? <a href="#" data-act-setup="wipe" style="color:var(--red)">Delete everything and start over</a></p></div>`;
}

function finishHTML() {
  const done = data.sites.filter(s => s.status === 'done').length, skipped = data.sites.filter(s => s.status === 'skipped').length;
  const checks = ['Delete the saved passwords in both Google accounts (passwords.google.com)', 'Delete the saved passwords in iCloud Keychain (Passwords app)',
    'Turn off password saving in Chrome and Safari', 'Install the 1Password extension in your everyday browser profile',
    'Delete the export CSVs and empty the Trash', 'Store the 1Password Emergency Kit somewhere safe'];
  const kept = data.kept?.length || 0;
  const keptCard = !kept ? '' : `<div class="card"><h3>Import ${kept} kept login${kept === 1 ? '' : 's'} into 1Password</h3>
    <ol class="steps"><li><span><b>Download</b> the file below</span></li>
    <li><span>In the 1Password app: <b>File → Import → CSV</b>, pick the file, vault <b>Private</b></span></li>
    <li><span>Check a few logins in 1Password, then <b>delete the file and empty the Trash</b></span></li></ol>
    <button class="b wide pri" data-act-setup="exportKept">Download 1password-import.csv</button></div>`;
  return `<div class="page"><h1>All sites handled 🎉</h1><p>${done} site${done === 1 ? '' : 's'} done · ${kept} login${kept === 1 ? '' : 's'} kept · ${skipped} skipped</p>
    ${pendingUndo ? `<div class="card"><button class="b wide" data-act="undo">Undo: ${esc(pendingUndo.msg)} ${kh('Z')}</button></div>` : ''}
    ${keptCard}
    <div class="card"><h3>Finish up</h3>${checks.map(c => `<label class="check"><input type="checkbox"><span>${esc(c)}</span></label>`).join('')}</div>
    <div class="card"><h3>Delete migrator data</h3><p style="margin:0 0 8px">Removes the encrypted data from this profile. Then remove the extension.</p>
      <button class="b wide danger" data-act-setup="wipe">Delete all migrator data</button></div></div>`;
}

/* ---------------- events ---------------- */
document.addEventListener('click', async e => {
  const a = e.target.closest('[data-act]');
  if (a && act[a.dataset.act]) {
    e.stopPropagation(); touch();
    if (a.dataset.act === 'focus') return act.focus(a.dataset.i);
    if (a.dataset.act === 'copyUser') return act.copyUser(a.dataset.i ?? focus);
    return act[a.dataset.act](a.dataset.j);
  }
  const s = e.target.closest('[data-act-setup]');
  if (!s) return;
  e.preventDefault();
  if (s.dataset.actSetup === 'start') return startImport();
  if (s.dataset.actSetup === 'chromeOff') {
    try { await chrome.privacy.services.passwordSavingEnabled.set({ value: false }); s.textContent = 'Password saving is off ✓'; s.disabled = true; }
    catch (err) { toast('Could not change it: ' + err.message); }
  }
  if (s.dataset.actSetup === 'exportKept') {
    const url = URL.createObjectURL(new Blob([keptCSV(data.kept || [])], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: '1password-import.csv' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('Downloaded. Import it, then delete the file');
  }
  if (s.dataset.actSetup === 'wipe') {
    const n = data?.kept?.length || 0;
    if (!confirm((n ? `This also deletes ${n} kept login${n === 1 ? '' : 's'}. Make sure they are in 1Password first.\n\n` : '') + 'Delete all migrator data from this Chrome profile? This cannot be undone.')) return;
    await chrome.storage.session.clear(); await chrome.storage.local.clear();
    key = null; data = null; importState = { files: [], entries: [] }; screen = 'setup'; render();
    toast('All migrator data deleted');
  }
});

// hold to reveal
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('[data-reveal],[data-reveal-worked]'); if (!el) return;
  const u = U(); const o = el.dataset.revealWorked ? u.olds.find(x => x.id === u.worked) : u.olds[+el.dataset.reveal];
  if (o && !el.classList.contains('shown')) { el.textContent = o.p; el.classList.add('shown', 'held'); }
});
const hide = () => document.querySelectorAll('.pw.held').forEach(el => { el.textContent = MASK; el.classList.remove('shown', 'held'); });
document.addEventListener('pointerup', hide); document.addEventListener('pointercancel', hide);
document.addEventListener('pointerout', e => { if (e.target.closest?.('.pw.held')) hide(); });

document.addEventListener('change', async e => {
  if (e.target.id !== 'files') return;
  importState = { files: [], entries: [] };
  for (const f of e.target.files) {
    try {
      const { kind, entries } = readExport(await f.text(), f.name.replace(/\.csv$/i, ''));
      importState.files.push({ name: f.name, kind, rows: entries.length });
      importState.entries.push(...entries);
    } catch (err) { importState.files.push({ name: f.name, error: err.message }); }
  }
  const p1 = $('#pp1')?.value, p2 = $('#pp2')?.value;
  render();
  if (p1) $('#pp1').value = p1; if (p2) $('#pp2').value = p2;
});

document.addEventListener('submit', async e => {
  if (e.target.id !== 'unlockForm') return;
  e.preventDefault();
  const { vault } = await chrome.storage.local.get('vault');
  try {
    const r = await V.unlock($('#pp').value, vault);
    lastCt = vault.ct;
    await unlocked(r.key, vault.salt, r.data);
  } catch { $('#err').textContent = 'Wrong passphrase'; $('#pp').select(); }
});

async function startImport() {
  const p1 = $('#pp1').value, p2 = $('#pp2').value, err = $('#err');
  if (p1.length < 12) return (err.textContent = 'Use at least 12 characters');
  if (p1 !== p2) return (err.textContent = "Passphrases don't match");
  err.textContent = 'Encrypting…';
  const { sites } = buildQueue(importState.entries);
  const d = { v: 1, createdAt: new Date().toISOString(), pos: 0, sites };
  const r = await V.create(p1, d);
  lastCt = r.blob.ct;
  await chrome.storage.local.set({ vault: r.blob });
  importState = { files: [], entries: [] };
  await unlocked(r.key, r.blob.salt, d);
  toast('Imported. Now delete the CSV files and empty the Trash.');
}

/* ---------------- boot ---------------- */
(async function boot() {
  const { vault } = await chrome.storage.local.get('vault');
  if (!vault) { screen = MODE === 'palette' ? 'locked-palette' : 'setup'; return render(); }
  const { key: raw } = await chrome.storage.session.get('key');
  if (!raw) { screen = MODE === 'palette' ? 'locked-palette' : 'unlock'; return render(); }
  try {
    const k = await V.importKey(raw);
    lastCt = vault.ct;
    await unlocked(k, vault.salt, await V.open(k, vault));
  } catch { await chrome.storage.session.clear(); screen = 'unlock'; render(); }
})();
