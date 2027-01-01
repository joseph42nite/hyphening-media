// Keeps the forms opened from the portal for 12 hours, and fills the page in
// front when the toolbar button is pressed. activeTab means Chrome gives access
// to that one tab, for that one press, and to no other site.
const KEEP_MS = 12 * 60 * 60 * 1000;
// A password is kept for less: long enough to sign up or in, then it is gone.
const KEEP_LOGIN_MS = 30 * 60 * 1000;

const onDomain = (host, domain) => host === domain || host.endsWith(`.${domain}`);

async function packs() {
  const { packs: saved = {} } = await chrome.storage.session.get('packs');
  const now = Date.now();
  const kept = Object.fromEntries(Object.entries(saved).filter(([, p]) => now - p.at < KEEP_MS)
    .map(([d, p]) => [d, p.login && now - p.at >= KEEP_LOGIN_MS ? { ...p, login: null } : p]));
  await chrome.storage.session.set({ packs: kept });
  return kept;
}

// Nobody may press the button again, so old passwords are also cleared by a timer.
chrome.alarms.onAlarm.addListener(packs);

const cleanLogin = (l) => (['signup', 'signin'].includes(l?.mode) && typeof l.username === 'string' && typeof l.password === 'string' && l.password
  ? { mode: l.mode, username: l.username, password: l.password } : null);

async function savePack(pack) {
  const domain = String(pack?.domain || '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return;
  const all = await packs();
  all[domain] = { at: Date.now(), client: String(pack.client || ''), answers: pack.answers || [], details: pack.details || [], login: cleanLogin(pack.login) };
  await chrome.storage.session.set({ packs: all });
  if (all[domain].login) chrome.alarms.create('forget', { delayInMinutes: KEEP_LOGIN_MS / 60000 + 1 });
}

async function fillTab(tab) {
  let host = '';
  let secure = false;
  try { const u = new URL(tab.url); host = u.hostname.toLowerCase(); secure = u.protocol === 'https:'; } catch { /* not a web page */ }
  const all = await packs();
  const domain = Object.keys(all).find((d) => onDomain(host, d));
  const pack = domain ? { ...all[domain], guess: all[domain].login?.mode !== 'signin' } : null;
  // Never over plain http, where anyone on the network could read it.
  if (pack && !secure) pack.login = null;
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.executeScript({ target, files: ['fill.js'] });
    await chrome.scripting.executeScript({
      target,
      args: [pack],
      /* eslint-disable no-undef -- from fill.js */
      func: (p) => {
        if (!p) return hyphenNote(null);
        const password = p.login ? hyphenLogin(p.login) : null;
        return hyphenNote({ ...hyphenFill(p), password }, p.client);
      },
      /* eslint-enable no-undef */
    });
  } catch { /* Chrome's own pages can't be filled */ }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id === chrome.runtime.id && msg?.type === 'pack') savePack(msg.pack);
});
chrome.action.onClicked.addListener(fillTab);
