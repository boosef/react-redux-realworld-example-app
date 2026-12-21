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
2. DOMPurify 3.5.2 cleans the result before it reaches the page, and
   `src/components/Article/ArticleBody.js` inserts the cleaned elements.
   Nothing is written out and parsed a second time. For ordinary articles
   DOMPurify parses the HTML once and returns elements; deeper than about
   510 levels the HTML is first arranged the way the old app's
   `dangerouslySetInnerHTML` arranged it (in a document that loads and runs
   nothing), and DOMPurify cleans a copy of that tree. Earlier versions of
   this change had DOMPurify write its result back out as HTML, and React
   then parsed it again; past about 508 levels of nesting, that second parse
   arranged the page differently from the old app.
An earlier version of this change configured current marked (18.x) to
imitate 0.3.19. Review found inputs where it did not (link definitions inside
lists, emphasis and email edge cases, escapes), so it was replaced by the
port and the `marked` dependency was removed.

The port keeps 0.3.19's rules, but not its implementation where that was
unsafe or slow:

- Rules whose regular expressions backtracked on crafted input are linear
  scans that give the same result. Where a rule needed "the next closing
  delimiter", that is looked up in an index built once per string.
- 0.3.19 recursed once per level of nesting (quotes, lists, emphasis, link
  text). The port keeps nesting on explicit stacks, so deep nesting cannot
  overflow the call stack.
- 0.3.19 copied the rest of the text at every level of a quote or list
  (removing `> ` or the item's indentation), so the work grew with the square
  of the depth. The port reads the original text at every level through line
  offsets, so a level costs time in proportion to its own lines.
- Browsers keep at most 512 elements open while parsing HTML; an element that
  starts deeper is attached at the deepest allowed level. Chromium and
  Firefox do that work slowly on HTML nested tens of thousands of levels
  deep. When the HTML is nested deeper than browsers allow, the port
  arranges the elements the way the browser's parser would (`buildTree` in
  `src/markdown.js`) and builds them directly (`appendTree`), so the page
  is the same and the browser skips the slow path. `nestForBrowsers` writes
  the same arrangement out as HTML; the tests use it to compare with the
  parser. Below that depth the browser parses the HTML once, unchanged.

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
| `![x](javascript:%)` | `<p><img src="javascript:%" alt="x"></p>` | `<p>x</p>` |

marked 0.3 removed script URLs from links but not from images. Browsers do
not run a script URL in `img src`, so before this change the reader saw a
broken image; now they see the alt text. `data:` images are kept, as before.

A URL that cannot be decoded (a stray `%`, as in the last row) is treated as
blocked, the same way 0.3.19 treated such a URL in a link.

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

The app builds the article from the cleaned elements, so the page (the DOM)
is identical. Where the HTML is compared as text (`renderMarkdown` in
`src/markdown.js`, used by the tests and the fixtures), it is the cleaned
elements written back out, so characters that marked escaped in text appear
as themselves where HTML allows it.

| Markdown | Before | After |
| --- | --- | --- |
| `AT&T, &copy; 2020` | `<p>AT&amp;T, &copy; 2020</p>` | `<p>AT&amp;T, © 2020</p>` |
| `What's "new"` | `<p>What&#39;s &quot;new&quot;</p>` | `<p>What's "new"</p>` |
| `<a href="x">` | `<p>&lt;a href=&quot;x&quot;&gt;</p>` | `<p>&lt;a href="x"&gt;</p>` |

### 6. Deeply nested input renders instead of failing, and input that made 0.3.19 backtrack is faster (safer); articles made mostly of elements are slower

| Markdown | Before | After |
| --- | --- | --- |
| `> ` repeated 5,000 times, then `a` | `RangeError: Maximum call stack size exceeded`; the article page fails to render | 5,000 nested `<blockquote>` elements around `a` |
| `- ` repeated 2,500 times, then `a` | same error | 2,500 nested `<ul><li>` |
| `*` + `**` repeated 12,500 times + `a` | same error | nested `<strong>`, the same text 0.3.19 gives at depths it can handle |

In Node, 0.3.19 overflowed at about 4,400 nested quotes, 2,500 nested list
markers and 12,500 nested emphasis markers; in Chromium the article page went
blank at 5,000 quotes and 2,500 list markers. Where 0.3.19 does not
overflow, the port's HTML is the same byte for byte, and the article page is
built from it the way the old app built it, so readers see the same page at
any depth (checked in Chromium and Firefox; see below).
#### Time to display, compared with 0.3.19

The built app was loaded in headless Chromium and Firefox with one article
body at a time, once with marked 0.3.19 and once with this change, and timed
from opening the article until its body was on the page. Medians of several
runs, in seconds; "blank" means the page failed with `RangeError`.

| Article body | Size | 0.3.19 Chromium | Now Chromium | 0.3.19 Firefox | Now Firefox |
| --- | --- | --- | --- | --- | --- |
| Ordinary article | 50 kB | 0.06 | 0.09 | 0.07 | 0.10 |
| `*` + `**` × 10,000 | 20 kB | 0.39 | 0.14 | 0.29 | 0.12 |
| `> ` × 5,000 | 10 kB | blank | 0.15 | 0.34 | 0.27 |
| `- ` × 2,500 | 5 kB | blank | 0.19 | 0.26 | 0.32 |
| 400 lines, each indented two more spaces | 164 kB | 3.21 | 0.10 | 3.22 | 0.11 |
| 450 such lines | 207 kB | 5.03 | 0.11 | 5.23 | 0.12 |
| 50 kB of lines starting with `<` | 50 kB | 1.28 | 0.23 | 1.42 | 0.35 |
| 100 kB of lines starting with `<` | 100 kB | 4.88 | 0.44 | 5.30 | 0.53 |
| `- a` × 40,000 | 160 kB | 0.77 | 1.01 | 0.82 | 1.02 |
| `- ` × 42,000 (empty items) | 126 kB | 0.65 | 0.79 | 0.65 | 0.80 |
| `- w1` … `- w45000` under a heading | 394 kB | 0.97 | 1.20 | 1.01 | 1.34 |
| `- ` × 170,000 (empty items) | 510 kB | 2.36 | 2.83 | 2.46 | 3.10 |

Inputs 0.3.19 could not display at all, now:

| Article body | Now Chromium | Now Firefox | 0.3.19 failed after (Chromium / Firefox) |
| --- | --- | --- | --- |
| `*` + `**` × 25,000 | 0.30 | 0.23 | 1.7 / 1.5 |
| `> ` × 20,000 | 0.50 | 0.98 | 2.0 / 2.1 |
| `- ` × 10,000 | 0.62 | 1.05 | 1.4 / 1.6 |
| `> ` × 50,000 | 1.1 | 2.3 | 5.6 / 7.3 |
| `> ` × 100,000 (200 kB) | 2.1 | 5.0 | 11.4 / 15.1 |
| `- ` × 100,000 (200 kB) | 5.9 | 9.7 | 18.6 / 42.2 |

Articles made mostly of elements display more slowly than with 0.3.19,
because DOMPurify, which 0.3.19 did not have, visits every element. The
more elements an article has per kilobyte, the larger the difference.
Milliseconds from opening the article until its body is on the page, built
app, medians of 5 runs, 0.3.19 → now:

| Chromium 161 | 5 kB | 20 kB | 50 kB | 200 kB |
| --- | --- | --- | --- | --- |
| Table of three formatted columns | 37 → 56 | 55 → 90 | 100 → 177 | 322 → 508 |
| Table of empty two-cell rows (`\|-\|-\|` lines) | 48 → 74 | 96 → 146 | 206 → 307 | 859 → 1,199 |
| List of one-letter items | 47 → 76 | 106 → 149 | 241 → 289 | 1,039 → 1,201 |
| Short paragraphs, list items and quotes | 40 → 57 | 69 → 123 | 126 → 194 | 478 → 667 |
| Ordinary blog post (prose, headings, a few lists) | 29 → 40 | 37 → 55 | 51 → 82 | 113 → 182 |

| Firefox 162 | 5 kB | 20 kB | 50 kB | 200 kB |
| --- | --- | --- | --- | --- |
| Table of three formatted columns | 54 → 67 | 77 → 118 | 122 → 210 | 348 → 618 |
| Table of empty two-cell rows | 59 → 87 | 119 → 201 | 234 → 400 | 808 → 1,447 |
| List of one-letter items | 66 → 83 | 135 → 190 | 290 → 356 | 1,027 → 1,271 |
| Short paragraphs, list items and quotes | 58 → 74 | 90 → 134 | 157 → 248 | 484 → 738 |
| Ordinary blog post | 51 → 57 | 54 → 72 | 71 → 94 | 133 → 191 |

That is 6–29 ms more at 5 kB, 18–82 ms at 20 kB, 23–166 ms at 50 kB and
58–639 ms at 200 kB (12–79 %), the most for tables of short rows in
Firefox.

Two kinds of article are still slower than they need to be:

- Very long flat lists display 13–33 % slower than with 0.3.19 (0.13–0.64 s
  more for 40,000–170,000 items). Parsing them takes a few milliseconds; the
  extra time is DOMPurify walking every element.
- Nesting tens of thousands of levels deep takes seconds, rising in
  proportion to the depth (about 2–10 s at 100,000 levels). The page itself
  is never deeper than the browsers' limit (see above); the time
  goes to DOMPurify and the browser building 100,000 elements. Parsing
  100,000 levels takes well under a second in Node. Displaying such an
  article in under a second would need a limit on depth, which would change
  what it shows, so there is none.

All of these only slow the page showing that article. An ordinary article
of a few kB to 50 kB displays within about 30 ms of 0.3.19 (about 60–70 ms
at 200 kB).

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
- Line and paragraph separators (U+2028, U+2029) behave as they did.
  0.3.19's clean-up steps treated them as line ends, so inside a quote
  `> a`, a separator, `> b` on one line shows `a`, the separator and `b`;
  its block rules did not, so a table row that contains one ends the table.

## How this was checked

- `src/markdown.fixtures.json`: 127 article bodies with the HTML marked
  0.3.19 produced for them: 60 real-looking posts, edge cases and injection
  attempts, 35 regression inputs found in review (link definitions, emails,
  escapes, nested emphasis), 15 inputs with line separators, and 17 table
  and list shapes from the third review (a line with one `|` above a
  separator row such as `-|` or `--|`, and lists followed by a blank line
  and a last line holding only a line or paragraph separator).
  `src/markdown.test.js` checks that the parser matches 0.3.19 byte for
  byte, that the page is the same after DOMPurify, and that only the
  fixtures listed above differ.
- Randomized comparison against marked 0.3.19 on about 5.9 million generated
  documents in five families (article-like documents mixing every block and
  inline rule; random strings over markdown punctuation; bracket and link
  syntax; Unicode and case-folding characters; nested block structure): no
  parser differences. The final parser was compared with 0.3.19 again on
  about 10 million documents in nine families, the five above and four that
  mix line separators into quotes, lists, code, tables, link definitions and
  HTML: no differences. It was also compared with the earlier,
  already-matching version on about 9.7 million documents, including long
  runs of nested quotes, lists and indentation: no differences. After the
  third review's fixes, every document up to a given length over table and
  list alphabets (about 19 million) and about 11.3 million random documents
  in eleven families were compared with 0.3.19: no differences other than
  difference 2. The same enumeration finds both defects that review reported
  in the version before the fixes.
- 37 inputs that made the old rules backtrack are parsed at 50 kB each in
  the unit tests, each well under a second. A first port of the old regular
  expressions needed over 15 s on some of them.
- 25 large and adversarial bodies from 2 kB to 510 kB (most rows of the
  first table above, 20,000-level quotes, 200 kB of `<` lines, and deep
  nesting or long tags full of line separators) are parsed in the unit tests
  with a 3 s budget each, many times their usual time. Unit tests also parse
  5,000 levels of nested quotes, bullet lists, numbered lists and emphasis,
  and 100,000 levels of quotes and lists.
- Content nested past the browsers' limit was compared in Chromium 161 and
  Firefox 162 with each browser's own parse of the same HTML, inserted the
  way the old app inserted it. 3,000 generated documents nested 505 to
  about 1,400 levels deep (links inside link text, emphasis, tables, code,
  headings, lists and quotes at every level), and 568 deep cases loaded in
  the built app (tables and link text at depths 500 to 5,000, and the third
  review's cases) matched in every case in both browsers, element for
  element. The previous version, which had DOMPurify write the HTML out and
  React parse it again, matched in 16 of the 568; in the rest, content past
  about 508 levels was arranged differently (tables lost their layout, and
  some text moved).
- The built app was loaded in headless Chromium and Firefox with every body
  in the tables above, link definitions in lists and email edge cases. All
  rendered without page errors, and the text matched 0.3.19 wherever 0.3.19
  could render it.
