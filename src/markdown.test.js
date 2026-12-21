// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import renderMarkdown, { nestForBrowsers, parseMarkdown, renderMarkdownInto } from './markdown';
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

describe('rendering the same body again', () => {
  it('returns the same HTML, and new HTML once the body changes', () => {
    const a = renderMarkdown('# One');
    expect(renderMarkdown('# One')).toBe(a);
    expect(renderMarkdown('# Two')).toBe('<h1 id="two">Two</h1>\n');
    expect(renderMarkdown('# One')).toBe(a);
    expect(a).toBe('<h1 id="one">One</h1>\n');
  });
});

describe('rendering into the page', () => {
  it('replaces the element\'s children with the rendered body', () => {
    const el = document.createElement('div');
    el.innerHTML = '<p>old</p>';
    renderMarkdownInto(el, '# One\n\n[x](https://a.test/) *y*');
    expect(el.innerHTML).toBe(renderMarkdown('# One\n\n[x](https://a.test/) *y*'));
    expect(el.innerHTML).toBe('<h1 id="one">One</h1>\n<p><a href="https://a.test/">x</a> <em>y</em></p>\n');
    renderMarkdownInto(el, '');
    expect(el.innerHTML).toBe('');
  });

  // Past the limit, a table's parts end up where a parser would not put them.
  // jsdom's parser has no depth limit, so parsing that HTML again would show
  // here as a rearranged table.
  it('builds HTML nested past the limit without parsing it again', () => {
    const q = '> '.repeat(509);
    const body = `${q}| a | b |\n${q}|:--|---|\n${q}| c &amp; | [d](http://d.test "t") |`;
    const html = nestForBrowsers(parseMarkdown(body));
    expect(html).toContain('<thead>\n<tr>\n\n\n</tr><th style="text-align:left">a</th><th>b</th>');
    expect(renderMarkdown(body, 0)).toBe(html);
    expect(reserialize(html)).not.toBe(html);
  });

  // The expected HTML is what Chromium 161 (rule 1) and Firefox 162 (rule 0)
  // build from the unchanged HTML.
  it('places <br> past the limit the way each browser does', () => {
    const body = '> '.repeat(511) + 'a  \nb\n\n' + '> '.repeat(513) + 'c';
    const html = parseMarkdown(body);
    const chromium = nestForBrowsers(html, 1);
    const firefox = nestForBrowsers(html, 0);
    expect(chromium).toContain('<blockquote>\n<p>a<br>b</p>\n</blockquote>');
    expect(firefox).toContain('<blockquote>\n<p>ab</p><br>\n</blockquote>');
    expect(renderMarkdown(body, 1)).toBe(chromium);
    expect(renderMarkdown(body, 0)).toBe(firefox);
  });

  // jsdom keeps every level, so the detected rule is "no limit" and the HTML
  // is parsed as it is.
  it('leaves deep HTML to a parser without the limit', () => {
    const body = '> '.repeat(600) + 'a  \nb';
    const html = parseMarkdown(body);
    expect(nestForBrowsers(html)).not.toBe(html);
    expect(renderMarkdown(body)).toBe(html);
  });
});describe('raw HTML in article bodies', () => {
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

  // A URL that cannot be decoded cannot be checked, so it is not used.
  it.each([
    '![x](javascript:alert`1`%)',
    '![x](javascript:alert&#40;1&#41;%)',
    '![x](javascript:%)',
    '![x][r]\n\n[r]: javascript:alert(1)%',
    '![x](https://a.test/100%.png)'
  ])('renders the image %j, whose URL cannot be decoded, as its alt text', body => {
    expect(parseMarkdown(body)).toBe('<p>x</p>\n');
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

// Bodies from 2 kB to 200 kB (and a few larger ones) that marked 0.3 took
// seconds on, failed on, or that once blanked the page here. The budgets
// are many times the usual time so that slow CI machines do not fail them;
// they catch work that grows with the square of the input.
describe('large and adversarial bodies', () => {
  const rep = (s, len) => s.repeat(Math.ceil(len / s.length)).slice(0, len);
  const steps = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\n');
  const para = 'Lorem ipsum dolor sit amet, *consectetur* adipiscing elit, sed do **eiusmod** tempor'
    + ' [incididunt](https://example.test/x) ut `labore` et dolore magna aliqua.\n\n';
  const cases = [
    ['a 50 kB article', ('## Section\n\n' + para.repeat(6) + '- item one\n- item two\n\n```js\nconst x = 1;\n```\n\n').repeat(50).slice(0, 50000), '<h2'],
    ...[2000, 20000, 50000].map(n => [`${n / 1000} kB of *+** pairs`, '*' + '**'.repeat(n / 2) + 'a', '<strong>']),
    ...[1000, 20000].map(n => [`${n} quote levels`, '> '.repeat(n) + 'x', '<blockquote>']),
    ['2,500 levels of quotes and lists', '> - '.repeat(2500) + 'x', '<blockquote>'],
    ...[200, 400].map(n => [`${n} lines of growing quote depth`, steps(n, i => '>'.repeat(i + 1) + ' line ' + i), '<blockquote>']),
    ...[200, 450, 800].map(n => [`${n} lines of growing list indent`, steps(n, i => ' '.repeat(2 * i) + '- item ' + i), '<ul>']),
    ['40,000 list items', '- a\n'.repeat(40000), '<li>'],
    ['42,000 empty list items', '- \n'.repeat(42000), '<li>'],
    ['170,000 empty list items', '- \n'.repeat(170000), '<li>'],
    ['45,000 list items under a heading', '# Word list\n\n' + steps(45000, i => `- w${i}`), '<li>'],
    ...[20000, 100000, 200000].map(n => [`${n / 1000} kB of "<a1" lines`, rep('<a1\n', n), '&lt;a1']),
    ...[50000, 200000].map(n => [`${n / 1000} kB of "+ <h &#" lines`, rep('+\n<h\n&#', n), '&lt;h']),
    ['200 kB of line separators', '\u2028'.repeat(200000), '<p>'],
    ['50,000 quote levels with 25,000 lines holding separators', '> '.repeat(50000) + 'a\n' + 'b\u2028c\n'.repeat(25000), '<blockquote>'],
    ['20,000 quote levels with 50,000 quote markers after separators', '> '.repeat(20000) + 'a' + '\u2028>'.repeat(50000), '<blockquote>'],
    ['separators between the attributes of a 150 kB tag', '<b' + '\u2028 a'.repeat(50000) + '>', '&lt;b']
  ];

  it.each(cases)('parses %s in bounded time', (name, body, marker) => {
    const start = performance.now();
    const html = parseMarkdown(body);
    expect(performance.now() - start).toBeLessThan(3000);
    expect(html).toContain(marker);
  });

  it('renders every item of a long flat list', () => {
    expect(parseMarkdown('- a\n'.repeat(42000)).split('<li>').length - 1).toBe(42000);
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

  it.each([
    ['quotes', '> ', '<blockquote>'], ['bullet lists', '- ', '<ul>'], ['numbered lists', '1. ', '<ol>']
  ])('parses 100,000 levels of %s in well under the time marked 0.3 took to fail', (name, unit, tag) => {
    const start = performance.now();
    const html = parseMarkdown(unit.repeat(100000) + 'a');
    expect(performance.now() - start).toBeLessThan(3000);
    expect(html.split(tag).length - 1).toBe(100000);
  });

  // jsdom's parser has no nesting limit and slows down sharply with depth.
  it('sanitizes 500 levels of nested quotes', () => {
    const html = renderMarkdown('> '.repeat(500) + 'a');
    expect(html.split('<blockquote>').length - 1).toBe(500);
  });
});

// Browsers place an element that starts while 512 elements are open (counting
// <html> and <body>) in the open element at depth 510, and keep text in the
// current element. nestForBrowsers writes deeper HTML the way browsers build
// it, so that they never need to keep more than that many elements open.
describe('nestForBrowsers', () => {
  const openAtOnce = html => {
    let depth = 0;
    let max = 0;
    for (const [, close, name] of html.matchAll(/<(\/?)([a-z0-9]+)/g)) {
      if (close) depth--;
      else if (!['br', 'hr', 'img'].includes(name)) max = Math.max(max, ++depth);
    }
    return max;
  };

  // Depths count elements below <html>, as in innerHTML on a <div>.
  it('leaves HTML nested up to 512 levels unchanged', () => {
    for (const f of fixtures) expect(nestForBrowsers(f.before)).toBe(f.before);
    const html = parseMarkdown('> '.repeat(511) + 'a');
    expect(openAtOnce(html)).toBe(512);
    expect(nestForBrowsers(html)).toBe(html);
  });

  it('moves elements below depth 512 into the element at depth 511', () => {
    // Quotes 512 to 514 and the paragraph all become children of quote 511;
    // each quote keeps its own newlines.
    expect(nestForBrowsers(parseMarkdown('> '.repeat(514) + 'x'))).toBe(
      '<blockquote>\n'.repeat(511) + '<blockquote>\n\n</blockquote>'.repeat(3) + '<p>x</p>\n'
      + '</blockquote>\n'.repeat(511)
    );
  });

  // The expected HTML is what Chromium 161 and Firefox 162 build.
  it('ends an open link where a link inside it starts, as browsers do', () => {
    const body = n => '> '.repeat(n) + '[*[a](b)*](c)';
    const open = n => '<blockquote>\n'.repeat(n);
    const close = n => '</blockquote>\n'.repeat(n);
    expect(parseMarkdown(body(509))).toBe(`${open(509)}<p><a href="c"><em><a href="b">a</a></em></a></p>\n${close(509)}`);
    // The outer link and the emphasis end where the inner link starts, and a
    // copy of the emphasis holds the inner link.
    expect(nestForBrowsers(parseMarkdown(body(509)))).toBe(
      `${open(509)}<p><a href="c"><em></em></a><em><a href="b">a</a></em></p>\n${close(509)}`
    );
    // Two levels deeper, the paragraph is at depth 512 and everything in it
    // moves up to the quote at depth 511.
    expect(nestForBrowsers(parseMarkdown(body(511)))).toBe(
      `${open(511)}<p></p><a href="c"></a><em></em><em></em><a href="b">a</a>\n${close(511)}`
    );
  });

  it.each([['quotes', '> '], ['bullet lists', '- '], ['numbered lists', '1. ']])(
    'rewrites 100,000 levels of %s in bounded time without losing content', (name, unit) => {
      const html = parseMarkdown(unit.repeat(100000) + 'a');
      const start = performance.now();
      const out = nestForBrowsers(html);
      expect(performance.now() - start).toBeLessThan(3000);
      expect(openAtOnce(out)).toBe(512);
      expect(out.length).toBe(html.length);
      expect(out.split('<li>').length).toBe(html.split('<li>').length);
      expect(out.split('<blockquote>').length).toBe(html.split('<blockquote>').length);
    });
});
