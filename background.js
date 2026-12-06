// Service worker: opens the side panel from the toolbar icon, auto-locks after inactivity,
// and tells content scripts whether keyboard shortcuts should be active on their page.

const AUTOLOCK_MIN = 15;

function setup() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.alarms.create('autolock', { periodInMinutes: 1 });
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== 'autolock') return;
  const { key, last } = await chrome.storage.session.get(['key', 'last']);
  if (key && Date.now() - (last || 0) > AUTOLOCK_MIN * 60000) await chrome.storage.session.clear();
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== 'status?' || !sender.tab) return;
  chrome.storage.session.get(['key', 'domains', 'palette']).then(s => {
    const h = (msg.host || '').toLowerCase();
    const onSite = !!s.key && (s.domains || []).some(d => h === d || h.endsWith('.' + d));
    reply({ active: onSite, palette: !!s.key && !!s.palette });
  });
  return true;
});
