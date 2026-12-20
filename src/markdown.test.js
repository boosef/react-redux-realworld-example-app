// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import renderMarkdown, { parseMarkdown } from './markdown';
import fixtures from './markdown.fixtures.json';

// markdown.fixtures.json holds article bodies with the HTML that marked
// 0.3.19 produced for them with `{ sanitize: true }` (`before`, emails
// unmangled) and the HTML this renderer produces (`after`). Fixtures marked
// `parserDiffers` or `pageDiffers` are the intended differences listed in
// docs/decisions/markdown-rendering.md.

const reserialize = html => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.innerHTML;
};

describe('renderMarkdown compared with marked 0.3.19', () => {
  it.each(fixtures.filter(f => !f.parserDiffers).map(f => [f.name, f]))(
    'parses %s exactly as before', (name, f) => {
      expect(parseMarkdown(f.body)).toBe(f.before);
    });

  it.each(fixtures.filter(f => !f.pageDiffers).map(f => [f.name, f]))(
    'renders %s to the same page as before', (name, f) => {
      expect(renderMarkdown(f.body)).toBe(reserialize(f.before));
    });

  it.each(fixtures.map(f => [f.name, f]))('renders %s to the reviewed output', (name, f) => {
    expect(renderMarkdown(f.body)).toBe(f.after);
  });

  it('only differs where the decision record says it does', () => {
    expect(fixtures.filter(f => f.parserDiffers).map(f => f.name))
      .toEqual(['attacks/image-javascript', 'attacks/image-vbscript']);
    expect(fixtures.filter(f => f.pageDiffers).map(f => f.name)).toEqual([
      'realistic/post-headings',
      'tricky/setext',
      'tricky/heading-trailing-hashes',
      'attacks/image-javascript',
      'attacks/image-vbscript',
      'regressions/defs-1'
    ]);
  });
});

describe('raw HTML in article bodies', () => {
  it.each([
    ['<script>alert(1)</script>', '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n'],
    ['<img src=x onerror=alert(1)>', '<p>&lt;img src=x onerror=alert(1)&gt;</p>\n'],
    ['<iframe src="javascript:alert(1)"></iframe>', '<p>&lt;iframe src="javascript:alert(1)"&gt;&lt;/iframe&gt;</p>\n'],
    ['Click <a href="http://x.com">here</a> now.', '<p>Click &lt;a href="http://x.com"&gt;here&lt;/a&gt; now.</p>\n'],
    ['<div>\n\n*hi*\n\n</div>', '<p>&lt;div&gt;\n\n<em>hi</em>\n\n&lt;/div&gt;</p>\n']
  ])('shows %j as text', (body, html) => {
    expect(renderMarkdown(body)).toBe(html);
  });

  it('creates no elements from raw HTML', () => {
    const div = document.createElement('div');
    div.innerHTML = renderMarkdown('<b>x</b> <svg onload=alert(1)> <style>p{}</style> <!-- c -->');
    expect([...div.querySelectorAll('*')].map(e => e.tagName)).toEqual(['P']);
  });
});

describe('script URLs', () => {
  // marked 0.3 ends a link URL at the first ")", so these avoid parentheses.
  it.each([
    '[x](javascript:alert`1`)',
    '[x](JaVaScRiPt:alert`1`)',
    '[x](javascript&#58;alert`1`)',
    '[x](&#106;avascript:alert`1`)',
    '[x](vbscript:msgbox`1`)',
    '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '[x][a]\n\n[a]: javascript:alert(1)'
  ])('renders the link %j as its text', body => {
    expect(renderMarkdown(body)).toBe('<p>x</p>\n');
  });

  it.each(['![x](javascript:alert`1`)', '![x](vbscript:alert`1`)'])(
    'renders the image %j as its alt text', body => {
      expect(renderMarkdown(body)).toBe('<p>x</p>\n');
    });

  it.each([
    'irc://irc.example.net/chan', 'magnet:?xt=urn:btih:abc', 'ssh://git@example.test',
    'webcal://example.test/cal.ics', 'file:///etc/hosts', 'ms-msdt:/id', 'myapp://open'
  ])('drops the target of a link to %s', url => {
    expect(parseMarkdown(`[x](${url})`)).toBe(`<p><a href="${url}">x</a></p>\n`);
    expect(renderMarkdown(`[x](${url})`)).toBe('<p><a>x</a></p>\n');
  });

  it('keeps links to web, mail and phone targets', () => {
    expect(renderMarkdown('[a](ftp://a.test/f) [b](mailto:a@b.c) [c](tel:+123) [d](/x) [e](#y)'))
      .toBe('<p><a href="ftp://a.test/f">a</a> <a href="mailto:a@b.c">b</a> <a href="tel:+123">c</a>'
        + ' <a href="/x">d</a> <a href="#y">e</a></p>\n');
  });

  it('keeps ordinary links and images', () => {
    expect(renderMarkdown('[a](http://a.com "T") ![b](https://b.com/i.png)'))
      .toBe('<p><a href="http://a.com" title="T">a</a> <img src="https://b.com/i.png" alt="b"></p>\n');
  });
});

describe('headings', () => {
  it('keeps the ids marked 0.3 gave them', () => {
    expect(renderMarkdown('# Hello, World!\n\n## What\'s new in v2.0?\n\n### C++ & Rust'))
      .toBe('<h1 id="hello-world-">Hello, World!</h1>\n'
        + '<h2 id="what-s-new-in-v2-0-">What\'s new in v2.0?</h2>\n'
        + '<h3 id="c-rust">C++ &amp; Rust</h3>\n');
  });

  it('drops ids that would shadow document properties', () => {
    expect(renderMarkdown('# Cookie\n\n# Title\n\n# Location'))
      .toBe('<h1>Cookie</h1>\n<h1>Title</h1>\n<h1>Location</h1>\n');
  });

  it('escapes heading text that looks like an attribute', () => {
    expect(renderMarkdown('# a" onclick="alert(1)'))
      .toBe('<h1 id="a-onclick-alert-1-">a" onclick="alert(1)</h1>\n');
  });
});

describe('inputs that made marked 0.3 backtrack', () => {
  const size = 50000;
  const rep = (s, len) => s.repeat(Math.ceil(len / s.length)).slice(0, len);
  const cases = {
    brackets: () => rep('[', size), imageOpen: () => '![' + rep('a', size),
    linkSpaces: () => '[a](' + rep(' ', size), linkParens: () => '[a](' + rep('(', size),
    htmlAttrs: () => '<div' + rep(' a', size), htmlUnclosed: () => rep('<div>\n\n', size),
    listItems: () => rep('- a\n', size), quoteLines: () => rep('> a\n', size),
    starA: () => rep('*a', size), underA: () => rep('_a ', size), strongOpen: () => rep('**a', size),
    delOpen: () => rep('~~a', size), tildes: () => rep('~', size), mixedDelims: () => rep('*_~`', size),
    backticks: () => rep('`', size), backtickA: () => rep('`a', size), codeSpaces: () => '`' + rep(' ', size) + 'a',
    emailDots: () => rep('a.', size) + '@', atRun: () => rep('@a', size), emailStars: () => rep('a*', size) + '@x.com',
    www: () => rep('www.', size), httpRepeat: () => rep('http://a ', size),
    fenceUnclosed: () => '```\n' + rep('a\n', size), fenceOpeners: () => rep('```a\n', size),
    defSpaces: () => '[x]: ' + rep(' ', size), defTitle: () => '[x]: http://a "' + rep('\\"', size),
    listThenDef: () => '- a\n\n[x]: ' + rep(' ', size) + 'y', tableRows: () => 'a|b\n-|-\n' + rep('a|b\n', size),
    pipeTable: () => rep('| a |\n', size), headingTrail: () => '# a' + rep(' #', size),
    setext: () => rep('a\n==\n', size), mixedList: () => rep('- a\n  1. b\n', size),
    parenLink: () => rep('[a](b(c)', size), lt: () => rep('<', size), aTags: () => rep('<a ', size),
    commentOpen: () => rep('<!--', size), underWords: () => rep('a_', size) + ' _x_'
  };

  it.each(Object.keys(cases))('parses 50 kB of %s in well under a second', name => {
    const body = cases[name]();
    const start = performance.now();
    parseMarkdown(body);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('deeply nested input', () => {
  // marked 0.3 recursed once per level and threw RangeError here.
  it.each([
    ['quotes', '> '.repeat(5000) + 'a', '<blockquote>'],
    ['bullet lists', '- '.repeat(5000) + 'a', '<ul>'],
    ['numbered lists', '1. '.repeat(5000) + 'a', '<ol>'],
    ['emphasis', '*' + '**'.repeat(5000) + 'a', null]
  ])('parses 5000 levels of %s without throwing', (name, body, tag) => {
    const html = parseMarkdown(body);
    expect(html).toContain('a');
    if (tag) expect(html.split(tag).length - 1).toBe(5000);
  });

  // DOMPurify on jsdom slows down sharply with depth; browsers do not.
  it('sanitizes 500 levels of nested quotes', () => {
    const html = renderMarkdown('> '.repeat(500) + 'a');
    expect(html.split('<blockquote>').length - 1).toBe(500);
  });
});
