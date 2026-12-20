# Markdown rendering after the marked upgrade

Article bodies were rendered by marked 0.3.19 with `{ sanitize: true }`
(`src/components/Article/index.js`). That version has known ReDoS and XSS
advisories and is no longer maintained. They are now rendered by
`src/markdown.js`:

1. marked 18.4.2, configured to parse the way marked 0.3.19 did: raw HTML is
   escaped and shown as text, headings keep their generated ids, code blocks
   keep their `lang-` class, table cells keep `style="text-align:…"`, and links
   with `javascript:`, `vbscript:` or `data:` URLs are reduced to their text.
2. DOMPurify 3.5.2 cleans that HTML before React inserts it.

The old parsing rules that backtracked on crafted input are rewritten as
linear scans that give the same result.

## Differences from marked 0.3.19

These are every difference found. Each one is either invisible to a reader
or safer.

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
| `# Location` | `<h1 id="location">Location</h1>` | `<h1>Location</h1>` |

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
unchanged.

The browser decodes the entities, so the link text and target are the same.

### 4. HTML is re-serialized (invisible)

DOMPurify parses the HTML and writes it back out, so characters that marked
escaped in text are written as themselves where HTML allows it. The page
(the DOM) is identical.

| Markdown | Before | After |
| --- | --- | --- |
| `AT&T, &copy; 2020` | `<p>AT&amp;T, &copy; 2020</p>` | `<p>AT&amp;T, © 2020</p>` |
| `What's "new"` | `<p>What&#39;s &quot;new&quot;</p>` | `<p>What's "new"</p>` |
| `<a href="x">` | `<p>&lt;a href=&quot;x&quot;&gt;</p>` | `<p>&lt;a href="x"&gt;</p>` |

## Unchanged on purpose

- Raw HTML is still shown as text (`<script>alert(1)</script>` renders as
  `<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>`), never as elements.
- Link URLs still end at the first `)`, so `[x](a(b))` still renders a link
  to `a(b` followed by `)`.
- Thousands of nested quotes or list markers (`> > > …`, `1. 1. 1. …`)
  exceed the call stack in marked 0.3.19 and in current marked alike; the
  article page fails to render either way.

## How this was checked

- `src/markdown.fixtures.json`: 60 article bodies (real-looking posts, edge
  cases, injection attempts) with the HTML marked 0.3.19 produced for them.
  `src/markdown.test.js` checks that the parser matches it byte for byte,
  that the page is the same after DOMPurify, and that only the fixtures
  listed above differ.
- Randomized comparison against marked 0.3.19 on 68,000 generated documents
  of up to 120 lines (headings, lists, quotes, tables, code, links, images,
  emphasis, HTML, entities): no parser differences; every page difference
  fell under 1–4.
- 37 inputs that made the old rules backtrack are parsed at 50 kB each in
  the unit tests, each well under a second (locally at most about 0.15 s; at
  100 kB at most about 0.26 s). A first port of the old regular expressions
  needed over 15 s on some of them.
- In headless Chromium, 15,000 generated documents rendered in at most
  14 ms each with no growth in memory.
