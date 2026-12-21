import { describe, it, expect } from 'vitest';
import { tableHtml, replaceTables } from '../../frontend/src/lib/markdownTable.js';
import { markdownToHtml as clientHtml } from '../services/markdown.js';
import { markdownToHtml as crawlerHtml } from '../services/prerender.js';

const TABLE = '| Asset | Count |\n|---|:---:|\n| **Hero** film | 2 |\n| Email |';

describe('markdown tables', () => {
  it('both server renderers output a table, with inline markdown and escaping', () => {
    for (const render of [clientHtml, crawlerHtml]) {
      const html = render(`Before\n\n${TABLE}\n| <script>x</script> | [post](/blog/a) |\n\nAfter`);
      expect(html).toContain('<th scope="col">Asset</th><th scope="col">Count</th>');
      expect(html).toContain('<td><strong>Hero</strong> film</td><td>2</td>');
      expect(html).toContain('<td>Email</td><td></td>');
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('<a href="/blog/a">post</a>');
      expect(html).toContain('<p>Before</p>');
      expect(html).toContain('<p>After</p>');
      expect(html).not.toContain('|');
    }
  });

  it('keeps an escaped pipe inside its cell', () => {
    expect(tableHtml('| A | B |\n|---|---|\n| x \\| y | z |')).toContain('<td>x | y</td><td>z</td>');
  });

  it('leaves text that only looks like a table alone', () => {
    expect(tableHtml('| just a line')).toBeNull();
    expect(tableHtml('| a | b |\n| c | d |')).toBeNull();
    expect(tableHtml('| a | b |\n|---|')).toBeNull();
  });

  it('replaces tables in a whole post but not inside code blocks', () => {
    const out = replaceTables(`Intro\n\n${TABLE}\n\nOutro\n<pre><code>\n${TABLE}\n</code></pre>`);
    expect(out.match(/<table>/g)).toHaveLength(1);
    expect(out).toMatch(/^Intro\n\n<div class="blog-table-wrap".*<\/div>\n\nOutro/);
    expect(out).toContain(`<pre><code>\n${TABLE}\n</code></pre>`);
  });
});
