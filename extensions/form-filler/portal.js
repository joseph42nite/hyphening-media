// Runs only on the portal: passes the form someone pressed "Fill form" on to
// the extension, and lets the page know the extension is installed.
// 2: it can also type a saved login. 3: it can fill the pages after the sign-in.
document.documentElement.dataset.hypheningFill = '3';

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'hyphening-fill') return;
  chrome.runtime.sendMessage({ type: 'pack', pack: event.data.pack });
});

// Calls the portal as the person signed in here. Logins are renewed as in
// frontend/src/api.js: taking turns with the portal's tabs, because using a
// renewal twice signs the person out everywhere.
async function call(path, options = {}) {
  const ask = () => fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store' });
  const res = await ask();
  if (res.status !== 401) return res;
  const same = { credentials: 'same-origin', cache: 'no-store' };
  await navigator.locks.request('hyphening-auth-refresh', async () => {
    if (!(await fetch('/api/auth/me', same)).ok) await fetch('/api/auth/refresh', { ...same, method: 'POST' });
  });
  return ask();
}

async function base64(res) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

const API = '/api/manual-tasks/page-forms';
const ASKS = {
  ask: ({ client_id, domain, fields }) => call(`${API}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id, domain, fields }) }),
  answers: ({ client_id, id }) => call(`${API}/${Number(id)}?client_id=${Number(client_id)}`),
  logo: ({ client_id }) => call(`${API}/logo?client_id=${Number(client_id)}`),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !Object.hasOwn(ASKS, msg?.type)) return false;
  (async () => {
    const res = await ASKS[msg.type](msg);
    if (res.ok && msg.type === 'logo') return { type: res.headers.get('content-type').split(';')[0], data: await base64(res) };
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    return { error: res.status === 401 ? 'Sign in to Hyphening again, then press the button here.' : data.error || 'The portal could not answer' };
  })().catch(() => ({ error: 'The portal could not be reached' })).then(reply);
  return true; // the reply comes later
});
