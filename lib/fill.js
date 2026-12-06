// Functions injected into the page with chrome.scripting.executeScript.
// They must be fully self-contained (no imports, no outer variables).

// args: { domains: [...], mode: 'login' | 'current', user, pass }
// Runs in every frame; only fills frames whose hostname belongs to the site.
export function fillInPage(args) {
  const host = location.hostname.toLowerCase();
  if (!args.domains.some(d => host === d || host.endsWith('.' + d))) return { frame: host, skipped: 'other-domain' };

  const visible = el => {
    if (el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0;
  };
  const describe = el => [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.autocomplete,
    ...(el.labels ? [...el.labels].map(l => l.textContent) : [])].join(' ').toLowerCase();
  const setVal = (el, v) => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll('input')].filter(visible);
  const pw = inputs.filter(i => i.type === 'password');

  if (args.mode === 'current') {
    if (!pw.length) return { frame: host, filled: 0, reason: 'no password field' };
    const byHint = pw.find(i => i.autocomplete === 'current-password' || /current|old|existing|present/.test(describe(i)));
    const target = byHint || (pw.length >= 2 ? pw[0] : null);
    if (!target) return { frame: host, filled: 0, reason: 'could not tell which field is the current password' };
    setVal(target, args.pass);
    return { frame: host, filled: 1, fields: ['current password'] };
  }

  // login
  const textish = inputs.filter(i => ['text', 'email', 'tel', ''].includes(i.type) && i.autocomplete !== 'one-time-code');
  const userScore = i => (/username|email/.test(i.autocomplete) ? 3 : 0) + (/user|email|login|account|phone|id/.test(describe(i)) ? 2 : 0) + (i.type === 'email' ? 2 : 0);
  const fields = [];
  if (pw.length) {
    const p = pw[0];
    const before = textish.filter(i => i.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING);
    const sameForm = before.filter(i => i.form && i.form === p.form);
    const pool = sameForm.length ? sameForm : before;
    const u = pool.sort((a, b) => userScore(b) - userScore(a))[0] || null;
    if (u && args.user && !(u.value === args.user)) { setVal(u, args.user); fields.push('username'); }
    setVal(p, args.pass); fields.push('password');
    p.focus();
  } else {
    // two-step logins: only the username/email field is showing
    const u = textish.sort((a, b) => userScore(b) - userScore(a))[0];
    if (!u) return { frame: host, filled: 0, reason: 'no login fields' };
    setVal(u, args.user); fields.push('username');
  }
  return { frame: host, filled: fields.length, fields };
}

// Clipboard fallback when the panel itself doesn't have focus (keys pressed while on the page).
export function copyInPage(text) {
  return navigator.clipboard.writeText(text).then(() => true, () => false);
}
