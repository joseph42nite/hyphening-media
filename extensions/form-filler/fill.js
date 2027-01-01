/* exported hyphenFill, hyphenNote, hyphenFields */
// Shared by the extension and scripts/signup_prep_worker.mjs, so the form a
// person fills is read and filled exactly as it was when it was prepared.
// Never touches passwords, tick boxes, files or CAPTCHAs, never replaces what
// someone typed, and never submits.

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

const hyphenSearchBox = (el) => el.type === 'search' || /^(q|s|search|query|keyword|keywords)$/i.test(el.name || '') || !!el.closest('[role="search"]')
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

function hyphenSet(el, value) {
  if (el.tagName === 'SELECT') {
    const want = String(value).trim().toLowerCase();
    const option = [...el.options].find((o) => o.value && (o.textContent.trim().toLowerCase() === want || o.value.toLowerCase() === want));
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
  [/^(city|town|city\/town)$/i, 'city'], [/^(state|province|region|state\/province)$/i, 'state'], [/^country$/i, 'country'],
  [/^(zip|pin|postal|post)( ?code)?$|^zip\/postal code$/i, 'postcode'],
  [/^(business |company )?(description|about|about (us|your (business|company)))$/i, 'description'],
  [/^(tagline|short description|slogan)$/i, 'short_description'],
  [/^(your |full |contact )(name|person)$/i, 'contact_name'],
  [/^(business |opening |working )?hours$/i, 'hours'],
  [/^instagram( url| link)?$/i, 'instagram'], [/^youtube( url| link)?$/i, 'youtube'], [/^linkedin( url| link)?$/i, 'linkedin'], [/^facebook( url| link)?$/i, 'facebook'],
];

/** Fill what was prepared, then (guess) plain fields from the client's details. */
function hyphenFill({ answers = [], details = [], guess = false }) {
  const filled = [];
  const put = (el, value, label) => {
    if (!el || !hyphenType(el) || !hyphenVisible(el)) return;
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
  const isEmpty = (el) => (el.tagName === 'SELECT' ? el.selectedIndex <= 0 : !el.value.trim());
  for (const el of document.querySelectorAll('input, textarea, select')) {
    if (!hyphenType(el) || !hyphenVisible(el) || hyphenSearchBox(el) || !isEmpty(el)) continue;
    const label = hyphenLabel(el);
    const key = guess && HYPHEN_GUESSES.find(([re]) => re.test(label))?.[1];
    if (key && value[key]) put(el, value[key], label);
  }
  // Every empty field of the sign-up form: many sites don't mark the required ones.
  const left = (hyphenFields()?.fields || []).filter((f) => isEmpty(document.querySelector(f.sel))).map((f) => f.label);
  return { filled, left };
}

/** A small note on the page saying what was done. */
function hyphenNote(result, client) {
  document.getElementById('hyphening-fill-note')?.remove();
  const box = document.createElement('div');
  box.id = 'hyphening-fill-note';
  box.setAttribute('role', 'status');
  box.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;max-width:320px;padding:14px 16px;border-radius:10px;background:#0d1014;color:#f2f5f2;font:14px/1.45 system-ui,sans-serif;border:1px solid #3a423c;box-shadow:0 8px 30px rgba(0,0,0,.35)';
  const line = (text, bold) => { const p = document.createElement('div'); p.textContent = text; if (bold) p.style.fontWeight = '700'; box.append(p); };
  if (!result) {
    line('No prepared form for this site', true);
    line('Press Fill form on it in Manual tasks first.');
  } else {
    line(`${result.filled.length} field${result.filled.length === 1 ? '' : 's'} filled for ${client}`, true);
    if (result.left.length) line(`Still empty: ${result.left.slice(0, 6).join(', ')}${result.left.length > 6 ? ` and ${result.left.length - 6} more` : ''}.`);
    line('Check everything. You make the password, do any CAPTCHA and submit.');
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 12000);
}
