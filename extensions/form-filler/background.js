// Keeps the forms opened from the portal for 12 hours, and fills the page in
// front when the toolbar button is pressed. activeTab means Chrome gives access
// to that one tab, until it goes to another site or closes. So after one press
// the next pages of the same site in that tab are filled too, for two hours.
const KEEP_MS = 12 * 60 * 60 * 1000;
// A password is kept for less: long enough to sign up or in, then it is gone.
const KEEP_LOGIN_MS = 30 * 60 * 1000;
const KEEP_RUN_MS = 2 * 60 * 60 * 1000;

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

async function savePack(pack, portalTab) {
  const domain = String(pack?.domain || '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return;
  const all = await packs();
  const clientId = Number.isInteger(pack.client_id) && Number.isInteger(portalTab) ? pack.client_id : null;
  all[domain] = { at: Date.now(), clientId, portalTab, client: String(pack.client || ''), answers: pack.answers || [], details: pack.details || [], login: cleanLogin(pack.login) };
  await chrome.storage.session.set({ packs: all });
  if (all[domain].login) chrome.alarms.create('forget', { delayInMinutes: KEEP_LOGIN_MS / 60000 + 1 });
}

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };

/** Tabs someone pressed the button in: { [tabId]: { domain, until } }. */
async function runs(change) {
  const { runs: saved = {} } = await chrome.storage.session.get('runs');
  if (!change) return saved;
  change(saved);
  await chrome.storage.session.set({ runs: saved });
  return saved;
}

async function fillTab(tab, auto = false) {
  const host = hostOf(tab.url);
  const secure = String(tab.url).startsWith('https:');
  const all = await packs();
  const domain = Object.keys(all).find((d) => onDomain(host, d));
  const pack = domain ? { ...all[domain], guess: all[domain].login?.mode !== 'signin' } : null;
  if (auto && !pack) return;
  // Never over plain http, where anyone on the network could read it.
  if (pack && !secure) pack.login = null;
  if (pack && !auto) await runs((r) => { r[tab.id] = { domain, until: Date.now() + KEEP_RUN_MS }; });
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.executeScript({ target, files: ['fill.js', 'run.js'] });
    await chrome.scripting.executeScript({
      target,
      args: [pack, auto],
      // Not waited for: a new question can take the Mac a few minutes.
      func: (p, next) => { if (p) hyphenRun(p, next); else hyphenNote(null); }, // eslint-disable-line no-undef -- from the two files above
    });
  } catch { /* Chrome's own pages can't be filled */ }
}

/** The next page of a site the button was pressed on. Chrome shows its address only while it still gives access. */
async function nextPage(tabId, info, tab) {
  if (info.status !== 'complete' || !tab.url) return;
  const run = (await runs())[tabId];
  if (run && Date.now() < run.until && onDomain(hostOf(tab.url), run.domain)) await fillTab(tab, true);
}

const ASKS = ['ask', 'answers', 'logo'];

/** A page's question, passed to the portal tab it was opened from. Which client and site is decided here, never by the page. */
async function askPortal(msg, sender) {
  const run = (await runs())[sender.tab?.id];
  const pack = run && Date.now() < run.until && onDomain(hostOf(sender.url), run.domain) ? (await packs())[run.domain] : null;
  if (!pack?.clientId) return { error: 'Press Fill form or Sign in on this site in Manual tasks again.' };
  try {
    return await chrome.tabs.sendMessage(pack.portalTab, { type: msg.type, client_id: pack.clientId, domain: run.domain, fields: msg.fields, id: msg.id });
  } catch {
    return { error: 'The Hyphening tab was closed. Open Manual tasks and press Sign in on this site again.' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg?.type === 'pack') savePack(msg.pack, sender.tab?.id);
  if (!ASKS.includes(msg?.type)) return false;
  askPortal(msg, sender).then(reply);
  return true; // the reply comes later
});
chrome.action.onClicked.addListener((tab) => fillTab(tab));
chrome.tabs.onUpdated.addListener(nextPage);
chrome.tabs.onRemoved.addListener((tabId) => runs((r) => { delete r[tabId]; }));
