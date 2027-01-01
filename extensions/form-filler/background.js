// Keeps the forms opened from the portal for 12 hours, and fills the page in
// front when the toolbar button is pressed. activeTab means Chrome gives access
// to that one tab, for that one press, and to no other site.
const KEEP_MS = 12 * 60 * 60 * 1000;

const onDomain = (host, domain) => host === domain || host.endsWith(`.${domain}`);

async function packs() {
  const { packs: saved = {} } = await chrome.storage.session.get('packs');
  return Object.fromEntries(Object.entries(saved).filter(([, p]) => Date.now() - p.at < KEEP_MS));
}

async function savePack(pack) {
  const domain = String(pack?.domain || '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return;
  const all = await packs();
  all[domain] = { at: Date.now(), client: String(pack.client || ''), answers: pack.answers || [], details: pack.details || [] };
  await chrome.storage.session.set({ packs: all });
}

async function fillTab(tab) {
  let host = '';
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch { /* not a web page */ }
  const all = await packs();
  const domain = Object.keys(all).find((d) => onDomain(host, d));
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.executeScript({ target, files: ['fill.js'] });
    await chrome.scripting.executeScript({
      target,
      args: [domain ? { ...all[domain], guess: true } : null],
      func: (pack) => hyphenNote(pack ? hyphenFill(pack) : null, pack?.client), // eslint-disable-line no-undef -- from fill.js
    });
  } catch { /* Chrome's own pages can't be filled */ }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id === chrome.runtime.id && msg?.type === 'pack') savePack(msg.pack);
});
chrome.action.onClicked.addListener(fillTab);
