# Markdown rendering without marked 0.3.19

Article bodies were rendered by marked 0.3.19 with `{ sanitize: true }`
(`src/components/Article/index.js`). That version has known ReDoS and XSS
advisories and is no longer maintained. They are now rendered by
`src/markdown.js`, which has no markdown library dependency:

1. A port of marked 0.3.19's lexer, parser and inline renderer (MIT,
   Christopher Jeffrey) that produces the same HTML it did with
   `{ sanitize: true }`: raw HTML is escaped and shown as text, headings keep
   their generated ids, code blocks keep their `lang-` class, table cells keep
   `style="text-align:…"`, and links with `javascript:`, `vbscript:` or
   `data:` URLs are reduced to their text.
2. DOMPurify 3.5.2 cleans that HTML before React inserts it.

An earlier version of this change configured current marked (18.x) to
imitate 0.3.19. Review found inputs where it did not (link definitions inside
lists, emphasis and email edge cases, escapes), so it was replaced by the
port and the `marked` dependency was removed.

The port keeps 0.3.19's rules, but not its implementation where that was
unsafe:

- Rules whose regular expressions backtracked on crafted input are linear
  scans that give the same result. Where a rule needed "the next closing
  delimiter", that is looked up in an index built once per string.
- 0.3.19 recursed once per level of nesting (quotes, lists, emphasis, link
  text). The port keeps nesting on explicit stacks, so deep nesting cannot
  overflow the call stack.

## Differences from marked 0.3.19

These are every difference found. Each one is either invisible to a reader
or safer. Differences 1, 4 and 5 come from DOMPurify; 2 and 6 from the port.

### 1. Some heading ids are dropped (safer)

DOMPurify removes an `id` whose value is also the name of a `document` or
`<form>` property, because such an element would shadow that property for
any script on the page (DOM clobbering). Examples: `title`, `cookie`,
`location`, `body`, `images`, `links`, `forms`, `open`, `close`, `write`,
`style`, `children`, `name`, `action`, `method`, `submit`, `reset`, `hidden`.

| Markdown | Before | After |
| --- | --- | --- |
| `# Title` | `<h1 id="title">Title</h1>` | `<h1>Title</h1>` |
| `## Cookie` | `<h2 id="cookie">Cookie</h2>` | `<h2>Cookie</h2>` |
| `## Links` | `<h2 id="links">Links</h2>` | `<h2>Links</h2>` |

The heading looks the same. A link to `#title` on the article page no
longer scrolls to that heading. Other ids (`# Summary` → `id="summary"`,
`# Hello, World!` → `id="hello-world-"`) are unchanged.

### 2. Images with script URLs show their alt text (safer)

| Markdown | Before | After |
| --- | --- | --- |
| ``![x](javascript:alert`1`)`` | ``<p><img src="javascript:alert`1`" alt="x"></p>`` | `<p>x</p>` |
| ``![x](vbscript:alert`1`)`` | ``<p><img src="vbscript:alert`1`" alt="x"></p>`` | `<p>x</p>` |

marked 0.3 removed script URLs from links but not from images. Browsers do
not run a script URL in `img src`, so before this change the reader saw a
broken image; now they see the alt text. `data:` images are kept, as before.

### 3. Email addresses in angle brackets are no longer entity-encoded (invisible)

| Markdown | Before | After |
| --- | --- | --- |
| `<someone@example.com>` | `<a href="mailto:&#115;&#x6f;&#109;…">&#115;&#x6f;&#109;…</a>` (a random mix of hex and decimal entities, different on every render) | `<a href="mailto:someone@example.com">someone@example.com</a>` |

Bare addresses such as `someone@example.com` were never encoded and are
unchanged. The browser decodes the entities, so the link text and target are
the same.

### 4. Links to non-web URL schemes lose their target (safer)

DOMPurify keeps `href` and `src` only for relative URLs and the schemes
`http`, `https`, `ftp`, `ftps`, `mailto`, `tel`, `callto`, `sms`, `cid`,
`xmpp` and `matrix`. Any other scheme is removed, so the link stays in the
page as text that cannot be clicked. That blocks links that hand off to other
programs on the reader's machine (`ms-msdt:`, `file:`, custom app schemes).

| Markdown | Before | After |
| --- | --- | --- |
| `[x](irc://irc.example.net/chan)` | `<a href="irc://irc.example.net/chan">x</a>` | `<a>x</a>` |
| `[x](magnet:?xt=urn:btih:abc)` | `<a href="magnet:?xt=urn:btih:abc">x</a>` | `<a>x</a>` |
| `[x](ssh://git@example.test)` | `<a href="ssh://git@example.test">x</a>` | `<a>x</a>` |
| `[x](webcal://example.test/cal.ics)` | `<a href="webcal://example.test/cal.ics">x</a>` | `<a>x</a>` |
| `[x](file:///etc/hosts)` | `<a href="file:///etc/hosts">x</a>` | `<a>x</a>` |
| `[x](ms-msdt:/id)` | `<a href="ms-msdt:/id">x</a>` | `<a>x</a>` |
| `[x](myapp://open)` | `<a href="myapp://open">x</a>` | `<a>x</a>` |
| `<foo:bar>` | `<a href="foo:bar">foo:bar</a>` | `<a>foo:bar</a>` |
| `![x](file:///a.png)` | `<img src="file:///a.png" alt="x">` | `<img alt="x">` |

The same applies to reference-style links and definitions with these URLs.
A `file:` image could not load from the site before either, so the reader
sees the alt text in both cases.

### 5. HTML is re-serialized (invisible)

DOMPurify parses the HTML and writes it back out, so characters that marked
escaped in text are written as themselves where HTML allows it. The page
(the DOM) is identical.

| Markdown | Before | After |
| --- | --- | --- |
| `AT&T, &copy; 2020` | `<p>AT&amp;T, &copy; 2020</p>` | `<p>AT&amp;T, © 2020</p>` |
| `What's "new"` | `<p>What&#39;s &quot;new&quot;</p>` | `<p>What's "new"</p>` |
| `<a href="x">` | `<p>&lt;a href=&quot;x&quot;&gt;</p>` | `<p>&lt;a href="x"&gt;</p>` |

### 6. Deeply nested input renders instead of failing (safer)

| Markdown | Before | After |
| --- | --- | --- |
| `> ` repeated 5,000 times, then `a` | `RangeError: Maximum call stack size exceeded`; the article page fails to render | 5,000 nested `<blockquote>` elements around `a` |
| `- ` repeated 2,500 times, then `a` | same error | 2,500 nested `<ul><li>` |
| `*` + `**` repeated 12,500 times + `a` | same error | nested `<strong>`, the same text 0.3.19 gives at depths it can handle |

In Node, 0.3.19 overflowed at about 4,400 nested quotes, 2,500 nested list
markers and 12,500 nested emphasis markers. Where it does not overflow, the
output is the same.

Very deep nesting is still slow to display, because the browser lays out
thousands of nested elements: in headless Chromium, 5,000 nested quotes took
about 0.8 s and 10,000 nested list markers or 20,000 quotes about 4–6 s.
Parsing itself is fast (5,000 levels in under 0.2 s in Node); the time goes
to DOMPurify and layout. An article like that only slows its own page, and
before this change it did not display at all.

## Unchanged on purpose

- Raw HTML is still shown as text (`<script>alert(1)</script>` renders as
  `<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>`), never as elements.
- Link URLs still end at the first `)`, so `[x](a(b))` still renders a link
  to `a(b` followed by `)`.
- Link definitions keep 0.3.19's quirks: they are recognised at the top
  level and in quotes but not in lists, the first definition of a label
  wins, labels are compared after `toLowerCase()`, and the URL and title are
  used as written (backslash escapes are not removed).
- Emphasis, email and escape edge cases render as they did, for example
  `Contact _team@example.test` links `_team@example.test` including the
  underscore.
- Nesting that deepens by one level on each line (`> a`, `>> a`,
  `>>> a`, …, or list items indented two more spaces each line) still costs
  time that grows faster than the input, because each level re-reads the
  lines below it, as 0.3.19 did. The port is faster: for 400 such lines
  (160 kB) of indented list items it takes about 0.9 s in Node, where 0.3.19
  took about 8.6 s; 800 lines (640 kB) take about 6 s, where 0.3.19 had not
  finished after 100 s.

## How this was checked

- `src/markdown.fixtures.json`: 95 article bodies with the HTML marked
  0.3.19 produced for them: 60 real-looking posts, edge cases and injection
  attempts, and 35 regression inputs found in review (link definitions,
  emails, escapes, nested emphasis). `src/markdown.test.js` checks that the
  parser matches 0.3.19 byte for byte, that the page is the same after
  DOMPurify, and that only the fixtures listed above differ.
- Randomized comparison against marked 0.3.19 on about 5.9 million generated
  documents in five families (article-like documents mixing every block and
  inline rule; random strings over markdown punctuation; bracket and link
  syntax; Unicode and case-folding characters; nested block structure): no
  parser differences.
- 37 inputs that made the old rules backtrack are parsed at 50 kB each in
  the unit tests, each well under a second. A first port of the old regular
  expressions needed over 15 s on some of them.
- Unit tests parse 5,000 levels of nested quotes, bullet lists, numbered
  lists and emphasis without error.
- The built app was loaded in headless Chromium and Firefox with articles
  containing deep nesting (up to 50,000 emphasis markers, 20,000 quotes,
  10,000 list markers), link definitions in lists and email edge cases. All
  rendered without page errors, and the text matched 0.3.19 wherever 0.3.19
  could render it.
