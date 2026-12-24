/**
 * Article Markdown without an opening "# Title" line that repeats the page
 * title. Many posts are saved with one, and the page already shows the title
 * as its own <h1>. Shared by the React views and the server's prerender.
 */
const plain = (s) => String(s ?? '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function articleBody(content, title) {
  const md = String(content ?? '');
  const m = md.match(/^\s*# (.+?)\s*(?:\r?\n|$)/);
  return m && plain(m[1]) === plain(title) ? md.slice(m[0].length).trimStart() : md;
}
