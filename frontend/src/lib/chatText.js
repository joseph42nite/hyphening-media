/** Turning internal chat messages into what the workspace chat shows. */

const LINK_RE = /(?<![\w@./-])(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const PAIRS = { ')': '(', ']': '[', '}': '{' };
const count = (text, char) => text.split(char).length - 1;

/** Leave the sentence's own punctuation out of a link, but keep "/Foo_(bar)". */
function trimLink(raw) {
  let link = raw;
  while (link) {
    const last = link.at(-1);
    const unmatched = PAIRS[last] && count(link, last) > count(link, PAIRS[last]);
    if (!unmatched && !/[.,!?;:'*’”…]/.test(last)) break;
    link = link.slice(0, -1);
  }
  return link;
}

function linkHref(text) {
  const href = /^www\./i.test(text) ? `https://${text}` : text;
  return URL.canParse(href) ? href : null;
}

function splitMentions(text, names) {
  if (!text) return [];
  if (names.length === 0) return [{ type: 'text', text }];
  // Longest first, so "@Asha Rao" is not cut short by someone called Asha.
  const options = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const re = new RegExp(`(?<![\\w.])@(?:${options})(?!\\w)`, 'gi');
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(re)) {
    if (match.index > end) parts.push({ type: 'text', text: text.slice(end, match.index) });
    parts.push({ type: 'mention', text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ type: 'text', text: text.slice(end) });
  return parts;
}

/**
 * Split a message into { type: 'text' | 'mention' | 'link', text, href? }.
 * The parts always join back into the original message. Only http and https
 * addresses become links.
 */
export function messageParts(message, staffNames = []) {
  const text = message || '';
  const names = staffNames.filter(Boolean);
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(LINK_RE)) {
    const link = trimLink(match[0]);
    const href = linkHref(link);
    if (!href) continue;
    parts.push(...splitMentions(text.slice(end, match.index), names), { type: 'link', text: link, href });
    end = match.index + link.length;
  }
  parts.push(...splitMentions(text.slice(end), names));
  return parts;
}

/** Messages from both lists, each once, oldest first. */
export function mergeMessages(current, incoming) {
  const byId = new Map([...current, ...incoming].map((m) => [m.id, m]));
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * Put the newest page into the open chat, { messages, hasMore }. Older messages
 * already loaded stay only when the page reaches back to them; otherwise there
 * would be a hidden gap, so the chat starts again from the page.
 */
export function applyNewestPage(chat, page, hasMore) {
  if (page.length === 0) return { messages: chat.messages, hasMore: false };
  const oldest = page[0].id;
  if (chat.messages.some((m) => m.id === oldest)) {
    return { messages: mergeMessages(chat.messages, page), hasMore: chat.hasMore };
  }
  return { messages: mergeMessages(chat.messages.filter((m) => m.id > oldest), page), hasMore };
}

/** Put a page of older messages in front, unless the chat has changed since it was asked for. */
export function applyOlderPage(chat, before, page, hasMore) {
  if (chat.messages[0]?.id !== before) return chat;
  return { messages: mergeMessages(page, chat.messages), hasMore };
}

/** SQLite saves UTC without saying so. Shows local date and time, and the year when it isn't this one. */
export function chatTime(createdAt, now = new Date()) {
  const date = new Date(`${createdAt.replace(' ', 'T').replace(/Z$/, '')}Z`);
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}
