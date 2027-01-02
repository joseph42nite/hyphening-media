/* exported hyphenRun */
/* global hyphenFields, hyphenLogin, hyphenFill, hyphenNote, hyphenSignInNote, hyphenSignedIn, hyphenSay, hyphenList, hyphenPage, hyphenIsEmpty, hyphenAnswer, hyphenLogoBox, hyphenPutLogo, hyphenVisible */
// One page, from the button press or (auto) the next page of the same site.
// A sign-up or sign-in page is filled from what the portal already handed over.
// Any other form's questions go to the portal through background.js, and its
// answers come back here. A person checks the page and saves it.

var HYPHEN_WAIT_MS = 10 * 60 * 1000;
var HYPHEN_POLL_MS = 4000;
var HYPHEN_ROUNDS = 4; // a choice can bring up more questions
// Pages where somebody writes as themselves: only filled when the button is pressed there.
var HYPHEN_NOT_AUTO = /review|contact|message|support|ticket|blog|search|checkout|payment|billing|pricing/i;

async function hyphenRun(pack, auto) {
  const me = {};
  globalThis.hyphenRunning = me; // a newer run on this page ends this one
  const old = () => globalThis.hyphenRunning !== me;
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
  if (auto && HYPHEN_NOT_AUTO.test(location.pathname)) return;

  const passwordBox = () => [...document.querySelectorAll('input[type=password]')].some(hyphenVisible);
  // Some sites draw their form a moment after the page has loaded.
  for (let i = 0; i < 5 && !passwordBox() && !hyphenPage().fields.length && !hyphenLogoBox(); i++) await sleep(600);
  if (old()) return;

  const signInPage = hyphenFields()?.login === true;
  // A profile with "Change password" on it is filled like any other, without those boxes.
  const signedIn = hyphenSignedIn();
  // By itself it only signs in: a later page's password boxes may be for changing the password.
  const login = pack.login && !signedIn && (!auto || signInPage) && { ...pack.login, mode: signInPage ? 'signin' : pack.login.mode };
  const password = login ? hyphenLogin(login) : null;
  const signingIn = login?.mode === 'signin' && hyphenPage().fields.length < 2; // or only its email step
  if ((passwordBox() && !signedIn) || signingIn || !pack.clientId) {
    const result = { ...hyphenFill(pack), password };
    if (auto && !result.filled.length && !password) return;
    if (signInPage || (signingIn && !passwordBox()) || (password && login.mode === 'signin')) hyphenSignInNote({ password, login, client: pack.client, more: !!pack.clientId });
    else hyphenNote(result, pack.client);
    return;
  }

  // Beside password boxes, only the page's own questions are touched.
  const only = (fields) => (signedIn ? fields.flatMap((f) => f.group || [f.el]) : null);
  if (signedIn && !hyphenPage(true).fields.length && !hyphenLogoBox()) {
    if (!auto) hyphenSay([['Nothing to fill on this page', true], ['Boxes for changing the password are left alone. Open the company profile page.']], 12000);
    return;
  }
  const filled = new Set(pack.guess ? hyphenFill({ ...pack, guess: false, only: only(hyphenPage(signedIn).fields) }).filled : []);
  const notes = [];
  let logoDone = false;
  let asked = '';
  for (let round = 0; round < HYPHEN_ROUNDS; round++) {
    const { fields, payment } = hyphenPage(signedIn);
    if (payment) return hyphenSay([['This page asks for a card', true], ['Payment is left to you. An admin decides anything that costs money.']], 12000);
    const logoBox = logoDone ? null : hyphenLogoBox();
    // Only the questions. Nothing typed on the page goes with them.
    const questions = fields.map(({ i, type, label, required, max, options }) => ({ i, type, label, required, max, options }));
    const key = JSON.stringify(questions);
    if (key === asked || (!logoBox && !fields.some(hyphenIsEmpty))) break;
    if (auto && !logoBox && fields.length < 2) return;
    asked = key;
    if (!round) hyphenSay([[`Filling this page for ${pack.client}…`, true]]);
    const reply = await send({ type: 'ask', fields: questions });
    if (old()) return;
    if (!reply || reply.error) return hyphenSay([['This page could not be filled', true], [reply?.error || 'Press the Hyphening button again.']], 20000);

    hyphenFill({ details: reply.details, guess: true, only: only(fields) }).filled.forEach((l) => filled.add(l));
    if (logoBox) {
      logoDone = true;
      const logo = reply.has_logo ? await send({ type: 'logo' }) : { error: 'Add the logo under Business details' };
      if (old()) return;
      if (!logo?.data) notes.push(`Logo not added: ${logo?.error || 'it could not be read'}.`);
      else if (hyphenPutLogo(logoBox, logo)) filled.add('Logo');
      else notes.push('Logo not added: this site wants another kind of picture file.');
    }

    let { form } = reply;
    let online = reply.mac_online;
    const until = Date.now() + HYPHEN_WAIT_MS;
    while (form && ['queued', 'running'].includes(form.status)) {
      if (!online || Date.now() > until) {
        notes.push(online ? 'The other answers are taking longer than usual. Press the button again in a few minutes.'
          : 'The Mac is not connected, so the new questions wait. Press the button here again once it is (11:00 to 18:00, or tomorrow).');
        break;
      }
      hyphenSay([[`${filled.size} filled for ${pack.client} so far`, true], ['New questions: the Mac is working out the answers, usually in a minute or two. Keep this page open.']]);
      await sleep(HYPHEN_POLL_MS);
      const next = await send({ type: 'answers', id: form.id });
      if (old()) return;
      if (!next || next.error) { notes.push(next?.error || 'The portal stopped answering. Press the button again.'); break; }
      ({ form, mac_online: online } = next);
    }
    if (form?.status === 'failed') notes.push('The Mac could not answer the new questions. Press the button to try again.');
    if (form?.status !== 'ready') break;
    for (const a of form.answers) {
      const f = fields.find((x) => x.i === a.i);
      if (f && hyphenAnswer(f, a)) filled.add(f.label);
    }
    await sleep(1200); // time for a choice to bring up its next question
    if (old()) return;
  }

  const left = hyphenPage(signedIn).fields.filter(hyphenIsEmpty).map((f) => f.label);
  if (auto && !filled.size && !notes.length) { document.getElementById('hyphening-fill-note')?.remove(); return; }
  hyphenSay([
    [`${filled.size} filled for ${pack.client}`, true],
    ...(left.length ? [[`Still empty: ${hyphenList(left)}.`]] : []),
    ...[...new Set(notes)].map((n) => [n]),
    ['Check everything, tick any terms yourself, then save. The next page fills by itself.'],
  ], 30000);
}
