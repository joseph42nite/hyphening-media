/* exported hyphenFill, hyphenLogin, hyphenNote, hyphenSignInNote, hyphenSignedIn, hyphenFields, hyphenPage, hyphenAnswer, hyphenLogoBox, hyphenPutLogo */
// Shared by the extension and scripts/signup_prep_worker.mjs, so the form a
// person fills is read and filled exactly as it was when it was prepared.
// Never touches a CAPTCHA, a lone tick box (terms, newsletters) or a payment
// page, never replaces what someone typed or picked, and never submits. Lists of
// tick boxes and the logo are filled only behind a sign-in, by run.js. Only hyphenLogin types a password, and only the
// extension calls it, with a login saved in the portal for this site.

var HYPHEN_TYPES = { text: 'text', email: 'email', tel: 'tel', url: 'url', number: 'number' };

function hyphenVisible(el) {
  const s = getComputedStyle(el);
  return el.getClientRects().length > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && !el.closest('[aria-hidden="true"]');
}

function hyphenType(el) {
  if (el.disabled || el.readOnly) return null;
  if (el.tagName === 'TEXTAREA') return /captcha/i.test(`${el.name} ${el.id}`) ? null : 'textarea';
  if (el.tagName === 'SELECT') return el.multiple ? null : 'select';
  return HYPHEN_TYPES[el.type] || null;
}

function hyphenLabel(el) {
  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[*:]+\s*$/, '').trim().slice(0, 120);
  const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent).join(' ');
  // A label wrapped around its field holds the field's own words too (a dropdown's options).
  const words = (l) => { const c = l.cloneNode(true); c.querySelectorAll('select, textarea, button, script, style').forEach((x) => x.remove()); return c.textContent; };
  const own = el.labels?.length ? [...el.labels].map(words).join(' ') : '';
  // "www.example.com" shows what to type, not what the field is.
  const hint = tidy(el.placeholder);
  const named = /example|@|\.com\b|^[\d+(]/i.test(hint) ? '' : hint;
  return tidy(own) || tidy(by) || tidy(el.getAttribute('aria-label')) || named || tidy(el.title)
    || tidy(el.previousElementSibling?.matches?.('label, span, p, div, strong') && el.previousElementSibling.textContent)
    || tidy((el.name || el.id || '').replace(/[_[\]-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')) || hint;
}

/** A selector that finds this element again on the same page. */
function hyphenSelector(el) {
  const only = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
  const tag = el.tagName.toLowerCase();
  const name = el.getAttribute('name') && `${tag}[name=${JSON.stringify(el.getAttribute('name'))}]`;
  // An id with a long number in it was made up for this visit.
  if (el.id && !/\d{4,}|^:r/.test(el.id) && only(`#${CSS.escape(el.id)}`)) return `#${CSS.escape(el.id)}`;
  if (name && only(name)) return name;
  const path = [];
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    path.unshift(`${n.tagName.toLowerCase()}:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`);
  }
  return `html > ${path.join(' > ')}`;
}

var hyphenSearchBox = (el) => el.type === 'search' || /^(q|s|search|query|keyword|keywords)$/i.test(el.name || '') || !!el.closest('[role="search"]')
  || /\bsearch\b/i.test(el.placeholder || '');

/** The sign-up form on this page: { fields, by_hand, password, login } or null. */
function hyphenFields() {
  const inputs = [...document.querySelectorAll('input, textarea, select')].filter((el) => hyphenVisible(el) && !hyphenSearchBox(el));
  const groups = new Map();
  for (const el of inputs) {
    const key = el.form || document.body;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(el);
  }
  const forms = [...groups].map(([root, els]) => {
    const fields = els.filter(hyphenType);
    const passwords = els.filter((el) => el.type === 'password');
    const words = [...root.querySelectorAll('button, input[type=submit]')].map((b) => b.textContent || b.value).join(' ');
    const login = passwords.length === 1 && fields.length <= 1 && /log ?in|sign ?in/i.test(words) && !/sign ?up|register|create/i.test(words);
    // Many sign-ups start with one field and a Next button. Elsewhere, one field is a newsletter box.
    const firstStep = fields.length === 1 && /register|sign-?up|join|create/i.test(location.pathname)
      && !/subscribe|newsletter|search/i.test(words) && !fields[0].closest('footer');
    return { root, els, fields, passwords, login, firstStep };
  }).filter((f) => f.fields.length + f.passwords.length >= 2 || f.firstStep);
  const best = forms.filter((f) => !f.login).sort((a, b) => b.fields.length - a.fields.length)[0];
  if (!best) return forms.length ? { login: true } : null;
  const byHand = best.els.filter((el) => ['checkbox', 'radio', 'file'].includes(el.type)).map(hyphenLabel).filter(Boolean);
  return {
    login: false,
    password: best.passwords.length > 0,
    first_step: best.firstStep,
    by_hand: [...new Set(byHand)].slice(0, 12),
    fields: best.fields.slice(0, 60).map((el, i) => ({
      i, sel: hyphenSelector(el), type: hyphenType(el), label: hyphenLabel(el), required: el.required || el.getAttribute('aria-required') === 'true',
      max: el.maxLength > 0 ? el.maxLength : null,
      typed: el.tagName !== 'SELECT' && !!el.value.trim(),
      options: el.tagName === 'SELECT' ? [...el.options].map((o) => o.textContent.trim()).filter(Boolean).slice(0, 80) : undefined,
    })),
  };
}

// A country list often shows the dialling code too: "India (+91)", "+91 India".
var HYPHEN_DIAL = /\(\s*\+?\s?\d[\d\s-]*\)|\+\s?\d[\d\s-]*/;

function hyphenSet(el, value) {
  if (el.tagName === 'SELECT') {
    const want = String(value).trim().toLowerCase();
    const usable = [...el.options].filter((o) => o.value);
    const noCode = (o) => o.textContent.replace(HYPHEN_DIAL, '').replace(/^[^\p{L}]+|[^\p{L})]+$/gu, '').toLowerCase();
    const close = usable.filter((o) => HYPHEN_DIAL.test(o.textContent) && noCode(o) === want);
    const option = usable.find((o) => o.textContent.trim().toLowerCase() === want || o.value.toLowerCase() === want) || (close.length === 1 ? close[0] : null);
    if (!option) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, option.value);
  } else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.maxLength > 0 ? String(value).slice(0, el.maxLength) : value);
  }
  for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
  return true;
}

// For a page that wasn't prepared, such as step 2 after signing up: only
// labels that can mean one thing.
var HYPHEN_GUESSES = [
  [/^(your )?(business|company|agency|organi[sz]ation|firm|clinic|listing)( ?name| title)?$/i, 'business_name'],
  [/^(your )?(business |company )?(website|web ?site|site)( url| link| address)?$|^url$/i, 'website'],
  [/^(your |business |company |work )?e-?mail( address| id)?$/i, 'email'],
  [/^(your |business |company )?(phone|telephone|mobile|contact)( ?(number|no\.?))?$/i, 'phone'],
  [/^(full |business |street |company )?address( line ?1)?$/i, 'address'],
  [/^(city|town|city\/town)$/i, 'city'], [/^(state|province|region|state\/province)$/i, 'state'], [/^country( code)?$/i, 'country'],
  [/^(zip|pin|postal|post)( ?code)?$|^zip\/postal code$/i, 'postcode'],
  [/^(business |company )?(description|about|about (us|your (business|company)))$/i, 'description'],
  [/^(tagline|short description|slogan)$/i, 'short_description'],
  [/^(your |full |contact )(name|person)$/i, 'contact_name'],
  [/^(business |opening |working )?hours$/i, 'hours'],
  [/^(year )?(founded|established)( in| year)?$|^(founding|founded) year$|^year of establishment$/i, 'founded_year'],
  [/^instagram( url| link)?$/i, 'instagram'], [/^youtube( url| link)?$/i, 'youtube'], [/^linkedin( url| link)?$/i, 'linkedin'], [/^facebook( url| link)?$/i, 'facebook'],
];

/** Fill what was prepared, then (guess) plain fields from the client's details. `only`: no other elements than these. */
function hyphenFill({ answers = [], details = [], guess = false, only = null }) {
  const filled = [];
  const put = (el, value, label) => {
    if (!el || (only && !only.includes(el)) || !hyphenType(el) || !hyphenVisible(el)) return;
    // A dropdown always has a value; only leave one somebody already changed.
    const typed = el.tagName === 'SELECT' ? el.selectedIndex > 0 && !el.options[el.selectedIndex].defaultSelected : el.value.trim();
    if (!typed && hyphenSet(el, value)) filled.push(label);
  };
  for (const a of answers) {
    let el = null;
    try { el = document.querySelector(a.sel); } catch { /* the page changed */ }
    // The page may have changed since: the label must still be the one answered.
    if (el && hyphenLabel(el) === a.label) put(el, a.value, a.label);
  }
  const value = Object.fromEntries(details.map((d) => [d.key, d.value]));
  // Next to a country list that holds the dialling code, the number goes in without it.
  const phoneFor = (el) => {
    const code = [...(el.form || document).querySelectorAll('select')].filter(hyphenVisible)
      .map((s) => (s.options[s.selectedIndex]?.value && s.options[s.selectedIndex].textContent.match(HYPHEN_DIAL)?.[0].replace(/\D/g, '')) || '').find(Boolean);
    const phone = value.phone.trim();
    return code && phone.startsWith(`+${code}`) ? phone.slice(code.length + 1).replace(/^[\s-]+/, '') : phone;
  };
  const phones = []; // last, once the country is chosen
  const isEmpty = (el) => (el.tagName === 'SELECT' ? el.selectedIndex <= 0 : !el.value.trim());
  for (const el of document.querySelectorAll('input, textarea, select')) {
    if (!hyphenType(el) || !hyphenVisible(el) || hyphenSearchBox(el) || !isEmpty(el)) continue;
    const label = hyphenLabel(el);
    const key = guess && HYPHEN_GUESSES.find(([re]) => re.test(label))?.[1];
    if (key === 'phone' && value.phone) phones.push([el, label]);
    else if (key && value[key]) put(el, value[key], label);
  }
  for (const [el, label] of phones) put(el, phoneFor(el), label);
  // Every empty field of the sign-up form: many sites don't mark the required ones.
  const left = (hyphenFields()?.fields || []).filter((f) => isEmpty(document.querySelector(f.sel))).map((f) => f.label);
  return { filled, left };
}

/**
 * The login saved in the portal for this site. Signing up: into every empty
 * password box of the sign-up form. Signing in: the username and the one
 * password box. Returns what happened to the password: 'filled', 'too_long',
 * 'typed' (something is already there) or null when the page has no place for it.
 */
function hyphenLogin({ mode, username, password }) {
  const usable = (el) => hyphenVisible(el) && !el.disabled && !el.readOnly;
  const boxes = [...document.querySelectorAll('input[type=password]')].filter((el) => usable(el) && el.autocomplete !== 'one-time-code');
  const byForm = new Map();
  for (const el of boxes) byForm.set(el.form || document.body, [...(byForm.get(el.form || document.body) || []), el]);
  const textIn = (root) => [...root.querySelectorAll('input')].filter((el) => usable(el) && ['text', 'email', 'tel'].includes(el.type) && !hyphenSearchBox(el));
  const wordsIn = (root) => [...root.querySelectorAll('button, input[type=submit]')].map((b) => b.textContent || b.value).join(' ');
  // An email and one password is either; the button or the address says which.
  const joining = /register|sign-?up|join|create/i.test(location.pathname);
  const isSignIn = (root, els) => els.length === 1 && textIn(root).length <= 1 && !joining && !/sign ?up|register|create|join/i.test(wordsIn(root));
  const isName = (el) => el.type === 'email' || /username|email/.test(el.autocomplete) || /e-?mail|user|login/i.test(`${hyphenLabel(el)} ${el.name}`);

  const [root, els] = [...byForm].find(([r, e]) => isSignIn(r, e) === (mode === 'signin')) || [];
  if (mode === 'signin') {
    // Some sites ask for the email first and the password on the next page.
    const names = root ? textIn(root) : boxes.length ? [] : textIn(document.body).filter((el) => isName(el) && !el.closest('footer') && !/subscribe|newsletter/i.test(el.form ? wordsIn(el.form) : ''));
    if (names.length === 1 && !names[0].value.trim()) hyphenSet(names[0], username);
  }
  if (!els) return null;
  if (els.some((el) => el.value)) return 'typed';
  // A shorter box would cut the password, and the saved one would then be wrong.
  if (els.some((el) => el.maxLength > 0 && el.maxLength < password.length)) return 'too_long';
  els.forEach((el) => hyphenSet(el, password));
  return 'filled';
}

// ------------------------------------------------ pages behind the sign-in

var HYPHEN_CONSENT = /\b(terms|conditions|privacy|consent|agree|accept|newsletter|subscribe|marketing emails|gdpr)\b/i;
var hyphenTidy = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[*:]+\s*$/, '').trim().slice(0, 120);

/**
 * A page behind the sign-in that also has password boxes, such as a profile with
 * "Change password" on it. Those boxes are never filled. When unsure: false, and
 * the page is treated as a sign-up or sign-in page.
 */
function hyphenSignedIn() {
  const boxes = [...document.querySelectorAll('input[type=password]')].filter(hyphenVisible);
  if (!boxes.length || hyphenFields()?.login) return false;
  const labels = boxes.map((el) => `${hyphenLabel(el)} ${(el.name || '').replace(/[_[\]-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')}`).join(' | ');
  if (/\b(current|old|existing|change)\b/i.test(labels)) return true;
  const words = boxes.flatMap((el) => [...(el.form || document).querySelectorAll('button, input[type=submit]')]).map((b) => b.textContent || b.value).join(' ');
  if (/register|sign-?up|\bjoin\b/i.test(location.pathname) || /sign ?up|register|\bjoin\b|create (an? |my |your |free )*account/i.test(words)) return false;
  return /\bnew password\b/i.test(labels)
    || [...document.querySelectorAll('a, button')].some((el) => /^\s*(log|sign) ?-?out\s*$/i.test(el.textContent) || /log-?out|sign-?out/i.test(el.getAttribute('href') || ''))
    || /profile|dashboard|settings|my-?account/i.test(location.pathname);
}

var HYPHEN_SECRET = /password|passcode|security (question|answer)|verification code|one.time code|\botp\b|\b2fa\b/i;

/** Seen by a person, even when the site draws its own box or dropdown over it. */
function hyphenReachable(el) {
  if (el.disabled) return false;
  if (hyphenVisible(el)) return true;
  if (el.tagName === 'SELECT') return !!el.nextElementSibling?.matches('.select2') && hyphenVisible(el.nextElementSibling);
  return ['checkbox', 'radio'].includes(el.type) && [...(el.labels || [])].some(hyphenVisible);
}

/** What a list of boxes, or an editor, is called: its legend, or the words just before it. */
function hyphenHeading(els) {
  const named = (n) => { const id = n.getAttribute('aria-labelledby'); return hyphenTidy(n.getAttribute('aria-label') || (id && document.getElementById(id.split(/\s+/)[0])?.textContent)); };
  let root = els[0].parentElement;
  while (root && !els.every((el) => root.contains(el))) root = root.parentElement;
  for (let up = 0; root && root !== document.body && up < 4; up++, root = root.parentElement) {
    if (root.tagName === 'FIELDSET' && root.querySelector('legend')) return hyphenTidy(root.querySelector('legend').textContent);
    if (['group', 'radiogroup'].includes(root.getAttribute('role')) && named(root)) return named(root);
    // Words inside the same block, before the first box, that aren't one box's own label.
    const inside = [...root.querySelectorAll('label, legend, h2, h3, h4, h5, h6, strong, p')]
      .filter((n) => !n.querySelector('input, select, textarea') && !els.some((el) => n.contains(el) || [...(el.labels || [])].includes(n)) && (n.compareDocumentPosition(els[0]) & Node.DOCUMENT_POSITION_FOLLOWING)).pop();
    if (inside && hyphenTidy(inside.textContent)) return hyphenTidy(inside.textContent);
    const before = root.previousElementSibling;
    if (before?.matches('label, legend, h2, h3, h4, h5, h6, strong, p, span, div') && !before.querySelector('input, select, textarea') && hyphenTidy(before.textContent)) return hyphenTidy(before.textContent);
  }
  return hyphenTidy((els[0].name || els[0].id || '').replace(/[_[\]-]+/g, ' '));
}

/**
 * Every question on this page: { fields, payment }. Each field keeps its
 * elements, for hyphenAnswer; only i, type, label, required, max and options
 * may leave the page, never what is typed in it. A form with a password box is
 * left out, except (signedIn) a profile form: then only its password questions are.
 */
function hyphenPage(signedIn = false) {
  const seen = [...document.querySelectorAll('input, textarea, select, [contenteditable="true"]')].filter((el) => hyphenReachable(el) && !el.closest('#hyphening-fill-note'));
  if (seen.some((el) => /^cc-/.test(el.autocomplete || '') || /\b(card number|cvv|cvc|security code)\b/i.test(`${hyphenLabel(el)} ${el.name || ''}`))) return { fields: [], payment: true };
  const secret = (el) => HYPHEN_SECRET.test(`${hyphenLabel(el)} ${el.name || ''}`);
  // A form for changing the password or email has at most one other question.
  const profile = (f) => signedIn && seen.filter((el) => el.form === f && el.type !== 'password' && !secret(el)).length >= 2;
  const skip = new Set([...document.forms].filter((f) => (f.querySelector('input[type=password]') && !profile(f))
    || (/subscribe|newsletter/i.test(f.textContent) && f.querySelectorAll('input:not([type=hidden])').length <= 2)));
  const els = seen.filter((el) => !skip.has(el.form) && !el.closest('header, footer, nav') && !hyphenSearchBox(el) && !(signedIn && secret(el)));
  const fields = [];
  const groups = new Map();
  for (const el of els) {
    if (['checkbox', 'radio'].includes(el.type)) {
      // services[], services[3] and service_3 are one list.
      const name = (el.name || '').replace(/\d+/g, '');
      const key = name ? `${el.type}:${name}` : el.closest('fieldset, ul, [role="group"]') || el.parentElement?.parentElement;
      if (!groups.has(key)) { groups.set(key, []); fields.push({ group: groups.get(key) }); }
      groups.get(key).push(el);
    } else if (el.isContentEditable) {
      fields.push({ el, type: 'rich', label: hyphenHeading([el]) });
    } else if (el.tagName === 'SELECT') {
      fields.push({ el, type: el.multiple ? 'many' : 'select', label: hyphenLabel(el), options: [...el.options].filter((o) => o.value).map((o) => hyphenTidy(o.textContent)).filter(Boolean) });
    } else if (hyphenType(el)) {
      fields.push({ el, type: hyphenType(el), label: hyphenLabel(el), max: el.maxLength > 0 ? el.maxLength : null });
    }
  }
  const kept = fields.flatMap((f) => {
    if (!f.group) return f.options && !f.options.length ? [] : [{ ...f, required: f.el.required || f.el.getAttribute('aria-required') === 'true' }];
    if (f.group.length < 2) return []; // a lone tick box is an agreement or a setting
    const options = f.group.map(hyphenLabel);
    const label = hyphenHeading(f.group);
    if (HYPHEN_CONSENT.test(label) || options.some((o) => HYPHEN_CONSENT.test(o))) return [];
    return [{ group: f.group, type: f.group[0].type === 'radio' ? 'one' : 'many', label, options, required: f.group.some((el) => el.required) }];
  });
  return { payment: false, fields: kept.slice(0, 80).map((f, i) => ({ i, max: null, ...f, options: f.options?.slice(0, 300) })) };
}

function hyphenIsEmpty(f) {
  if (f.group) return !f.group.some((el) => el.checked);
  if (f.type === 'rich') return !f.el.textContent.trim();
  if (f.el.multiple) return !f.el.selectedOptions.length;
  return f.el.tagName === 'SELECT' ? f.el.selectedIndex <= 0 || !f.el.value : !f.el.value.trim();
}

/** Fill one question of hyphenPage, if it is still there, still asks the same and is still empty. */
function hyphenAnswer(f, { value, values }) {
  const first = f.group ? f.group[0] : f.el;
  if (!first.isConnected || !hyphenIsEmpty(f)) return false;
  if (f.group) {
    const want = f.type === 'one' ? [value] : values || [];
    const boxes = f.group.filter((el) => el.isConnected && !el.disabled && want.includes(hyphenLabel(el)));
    boxes.forEach((el) => el.click());
    return boxes.length > 0;
  }
  if (f.type === 'rich') {
    f.el.focus();
    document.getSelection().selectAllChildren(f.el);
    return document.execCommand('insertText', false, value);
  }
  if (hyphenLabel(f.el) !== f.label) return false;
  if (!f.el.multiple) return hyphenSet(f.el, value);
  const picked = [...f.el.options].filter((o) => o.value && (values || []).includes(hyphenTidy(o.textContent)));
  picked.forEach((o) => { o.selected = true; });
  for (const type of ['input', 'change']) f.el.dispatchEvent(new Event(type, { bubbles: true }));
  return picked.length > 0;
}

/** The page's one empty upload box for a logo. Its own button is often drawn over it, so it may be hidden. */
function hyphenLogoBox() {
  const boxes = [...document.querySelectorAll('input[type=file]')].filter((el) => !el.disabled && !el.files.length
    && /\blogo\b/i.test(`${hyphenLabel(el)} ${hyphenHeading([el])} ${(el.name || '').replace(/[_[\]-]+/g, ' ')} ${(el.id || '').replace(/[_-]+/g, ' ')}`.replace(/([a-z])([A-Z])/g, '$1 $2')));
  return boxes.length === 1 ? boxes[0] : null;
}

/** Put the logo in. False when the site doesn't take that kind of picture. */
function hyphenPutLogo(el, { type, data }) {
  const end = type.split('/')[1];
  const takes = (el.accept || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const ends = end === 'jpeg' ? ['.jpg', '.jpeg', 'image/jpg'] : [`.${end}`];
  if (takes.length && !takes.some((t) => t === 'image/*' || t === type || ends.includes(t))) return false;
  const files = new DataTransfer();
  files.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], `logo.${end === 'jpeg' ? 'jpg' : end}`, { type }));
  el.files = files.files;
  for (const name of ['input', 'change']) el.dispatchEvent(new Event(name, { bubbles: true }));
  return true;
}

/** A small note on the page: [text, bold] lines. It goes after `ms`, or stays for the next note. */
function hyphenSay(lines, ms) {
  document.getElementById('hyphening-fill-note')?.remove();
  const box = document.createElement('div');
  box.id = 'hyphening-fill-note';
  box.setAttribute('role', 'status');
  box.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;max-width:320px;padding:14px 16px;border-radius:10px;background:#0d1014;color:#f2f5f2;font:14px/1.45 system-ui,sans-serif;border:1px solid #3a423c;box-shadow:0 8px 30px rgba(0,0,0,.35)';
  for (const [text, bold] of lines) {
    const p = document.createElement('div');
    p.textContent = text;
    if (bold) p.style.fontWeight = '700';
    box.append(p);
  }
  document.body.append(box);
  if (ms) setTimeout(() => box.remove(), ms);
}

var hyphenList = (names, n = 6) => `${names.slice(0, n).join(', ')}${names.length > n ? ` and ${names.length - n} more` : ''}`;

// What happened to the password, from hyphenLogin.
var HYPHEN_PASSWORD = {
  filled: 'The password saved in the portal is filled in.',
  typed: 'There was already something in the password box, so it was left alone.',
  too_long: 'This site wants a shorter password. Make one that fits, and save it with Change login in the portal.',
};

/** On a sign-in page: whether the login went in. There are no form fields to count there. */
function hyphenSignInNote({ password, login, client, more }) {
  if (!login) return hyphenSay([['No login to fill in', true], ['Press Sign in on this site in Manual tasks again. A login is kept for 30 minutes.']], 12000);
  const box = [...document.querySelectorAll('input[type=password]')].find(hyphenVisible);
  const names = [...(box?.form || document).querySelectorAll('input')]
    .filter((el) => hyphenVisible(el) && ['text', 'email', 'tel'].includes(el.type) && !hyphenSearchBox(el) && !/captcha/i.test(`${el.name} ${el.id}`));
  const named = names.some((el) => el.value.trim().toLowerCase() === login.username.trim().toLowerCase());
  const nameWrong = names.length > 0 && !named;
  const passwordIn = password === 'filled';
  const title = passwordIn ? (nameWrong ? 'Password filled in' : 'Login filled in') : named ? 'Username filled in' : 'Login not filled in';
  return hyphenSay([
    [`${title} for ${client}`, true],
    ...(nameWrong ? [['The username box does not hold the username saved in the portal. Check it.', true]] : []),
    ...(!passwordIn && password ? [[HYPHEN_PASSWORD[password], password === 'too_long']] : []),
    [`Do any CAPTCHA and ${box ? 'sign in' : 'continue'}.${more ? ' The profile pages fill after you sign in.' : ''}`],
  ], 12000);
}

/** What was filled on a page that wasn't asked about in the portal. */
function hyphenNote(result, client) {
  if (!result) return hyphenSay([['No prepared form for this site', true], ['Press Fill form or Sign in on it in Manual tasks first.']], 12000);
  const password = HYPHEN_PASSWORD[result.password];
  return hyphenSay([
    [`${result.filled.length} field${result.filled.length === 1 ? '' : 's'} filled for ${client}`, true],
    ...(result.left.length ? [[`Still empty: ${hyphenList(result.left)}.`]] : []),
    ...(password ? [[password, result.password === 'too_long']] : []),
    [`Check everything. You ${password ? '' : 'make the password, '}do any CAPTCHA and submit.`],
  ], 12000);
}
