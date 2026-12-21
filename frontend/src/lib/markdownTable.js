// Markdown pipe tables → HTML. Shared by the blog and case study views and by
// the server's two renderers (src/services/prerender.js and markdown.js), so
// readers, crawlers and client sites all get the same table.

const splitRow = (line) => line.trim()
  .replace(/^\|/, '')
  .replace(/(?<!\\)\|$/, '')
  .split(/(?<!\\)\|/)
  .map((cell) => cell.trim().replace(/\\\|/g, '|'));

/**
 * HTML for a block of lines that is a table (header, then a |---| row), or null.
 * Cell text goes in as is: callers escape it and render inline markdown.
 */
export function tableHtml(block) {
  const lines = block.trim().split('\n');
  if (lines.length < 2 || !lines.every((l) => l.trim().startsWith('|'))) return null;
  const head = splitRow(lines[0]);
  const rule = splitRow(lines[1]);
  if (rule.length !== head.length || !rule.every((c) => /^:?-+:?$/.test(c))) return null;
  const rows = lines.slice(2).map(splitRow);
  return `<table><thead><tr>${head.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>`
    + `<tbody>${rows.map((r) => `<tr>${head.map((_, i) => `<td>${r[i] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

/**
 * Swaps every table in a whole post for HTML, in a box that scrolls sideways on
 * phones. Run after inline markdown and before newlines become paragraphs.
 * Code blocks already turned into <pre> are left alone.
 */
export function replaceTables(text) {
  return text.replace(/<pre[\s\S]*?<\/pre>|(?:^[ \t]*\|.*(?:\n|$))+/gm, (match) => {
    const table = match.startsWith('<pre') ? null : tableHtml(match);
    if (!table) return match;
    return `<div class="blog-table-wrap" tabindex="0" role="region" aria-label="Table">${table}</div>${match.endsWith('\n') ? '\n' : ''}`;
  });
}
