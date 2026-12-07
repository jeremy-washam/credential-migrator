// Content script (top frame of every page). It holds no secrets.
//  - Forwards single-key shortcuts to the migrator UI, but only while the vault is unlocked,
//    only on the site currently being migrated, only when nothing on the page has focus,
//    and never on a page that shows a verification-code field.
//  - Shows/hides the floating palette (an iframe of the extension's own UI).

(() => {
  let active = false, frame = null;
  const KEYS = new Set(['1','2','3','4','5','6','7','8','9','y','n','o','f','t','k','u','p','l','s','v','w','x','e','z','enter','arrowup','arrowdown','\\']);

  // Shortcuts on the page fire ONLY when nothing on the page has focus. Anything focused
  // (inputs, code boxes built from divs, shadow-DOM fields, iframes, buttons) gets the key.
  function deepActive() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }
  const isRoot = el => !el || el === document || el === window || el === document.body || el === document.documentElement;

  // Pages asking for a verification code: never take keys there at all.
  const CODE_FIELDS = ['input[autocomplete="one-time-code"]', 'input[inputmode="numeric"]', 'input[maxlength="1"]',
    'input[type="number"]', 'input[type="tel"]',
    ...['otp', 'code', 'verif', 'token', 'mfa', '2fa', 'totp', 'pin', 'passcode'].flatMap(w =>
      [`input[name*="${w}" i]`, `input[id*="${w}" i]`, `input[placeholder*="${w}" i]`, `input[aria-label*="${w}" i]`])].join(',');
  function codeEntryOnPage() {
    for (const el of document.querySelectorAll(CODE_FIELDS)) {
      const r = el.getBoundingClientRect();
      if (r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden' && el.type !== 'hidden') return true;
    }
    return false;
  }

  document.addEventListener('keydown', e => {
    if (!active || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.repeat) return;
    const k = (e.key || '').toLowerCase();
    if (!KEYS.has(k)) return;
    if (!isRoot(deepActive()) || !isRoot(e.composedPath?.()[0])) return;   // something is focused: it's typing
    if (codeEntryOnPage()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    chrome.runtime.sendMessage({ type: 'key', key: k }).catch(() => {});
  }, true);

  function palette(show) {
    if (show && !frame) {
      frame = document.createElement('iframe');
      frame.src = chrome.runtime.getURL('ui.html') + '?mode=palette';
      frame.setAttribute('allow', 'clipboard-write');
      Object.assign(frame.style, {
        position: 'fixed', top: '12px', right: '12px', width: '360px', height: 'min(640px, calc(100vh - 24px))',
        border: '0', borderRadius: '12px', zIndex: '2147483647', colorScheme: 'dark',
        boxShadow: '0 0 0 .5px rgba(255,255,255,.12), 0 16px 50px rgba(0,0,0,.5)', background: '#252527',
      });
      document.documentElement.appendChild(frame);
    } else if (!show && frame) { frame.remove(); frame = null; }
  }

  chrome.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'active') {
      const h = location.hostname.toLowerCase();
      active = !!msg.on && (msg.domains || []).some(d => h === d || h.endsWith('.' + d));
    } else if (msg?.type === 'palette') palette(!!msg.show);
    else if (msg?.type === 'lock') { active = false; palette(false); }
  });

  chrome.runtime.sendMessage({ type: 'status?', host: location.hostname })
    .then(r => { if (r) { active = r.active; palette(r.palette); } }).catch(() => {});
})();
