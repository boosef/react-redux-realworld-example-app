import DOMPurify from 'dompurify';

// Article bodies used to be rendered by marked 0.3.19 with `sanitize: true`.
// This module renders them the way marked 0.3.19 did, so articles look the
// same as before: raw HTML stays escaped and shown as text, headings keep
// their ids, and links with script URLs are reduced to their text. DOMPurify
// then cleans the result as a second line of defense.
//
// The rules below are a port of marked 0.3.19 (MIT, Christopher Jeffrey).
// Its regular expressions backtracked badly on some inputs
// (GHSA-rrrm-qjm4-v8hf, GHSA-5v2h-r2cx-5xgj, GHSA-xf5p-87ch-gxw2 and similar
// cases), so the rules that scanned ahead for a closing delimiter are
// rewritten as linear scans that give the same result. Where the old rule
// needed to know "where is the next closing delimiter", that is looked up in
// an index built once per string. Its lexer and parser recursed once per
// level of nesting; here nesting is kept on explicit stacks, so deeply
// nested input cannot overflow the call stack.

// ---------------------------------------------------------------------------
// Escaping, as marked 0.3 did it

// Unless `encode` is set, existing entities such as `&copy;` are left alone.
const escapeHtml = (html, encode) => (!/[&<>"']/.test(html) ? html : html
  .replace(encode ? /&/g : /&(?!#?\w+;)/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;'));

// Decodes numeric entities and `&colon;`, and drops every other named entity.
const unescapeHtml = html =>
  html.replace(/&(#(?:\d+)|(?:#x[0-9A-Fa-f]+)|(?:\w+));?/ig, (_, n) => {
    n = n.toLowerCase();
    if (n === 'colon') return ':';
    if (n.charAt(0) === '#') {
      return n.charAt(1) === 'x'
        ? String.fromCharCode(parseInt(n.substring(2), 16))
        : String.fromCharCode(+n.substring(1));
    }
    return '';
  });

// ---------------------------------------------------------------------------
// Per-string indexes

// Rules work on a `loc`: a string (`s`) and a cache of indexes built for it
// (`memo`, made when first needed).
const SHORT = 32;
const memo = (loc, key, build) => {
  const m = loc.memo || (loc.memo = new Map());
  let r = m.get(key);
  if (r === undefined) {
    r = build(loc.s);
    m.set(key, r);
  }
  return r;
};

// A "next index" table filled in as it is asked: at(i) is the first index
// >= i where `test` holds, or s.length. Each position is filled at most once,
// and only the parts of the string that are asked about are looked at.
const lazyNext = test => s => {
  const n = s.length;
  // Most strings are asked about a few times: they are scanned directly until
  // the scans add up to about the string's length, and only then is the table
  // made. Either way the work stays linear in the string's length.
  let budget = n + SHORT;
  let known = null;
  return i => {
    if (i > n) return undefined;
    if (known === null) {
      let j = i;
      while (j < n && !test(s, j)) j++;
      budget -= j - i + 1;
      if (budget >= 0) return j;
      known = new Int32Array(n + 1);
      known.fill(j + 1, i, j + 1);
      return j;
    }
    let r = known[i];
    if (r) return r - 1;
    let j = i;
    while (j < n && known[j] === 0 && !test(s, j)) j++;
    r = j < n && known[j] !== 0 ? known[j] - 1 : j;
    if (j - i < 16) for (let t = i; t <= j; t++) known[t] = r + 1;
    else known.fill(r + 1, i, j + 1);
    return r;
  };
};
// The same table for "the next `ch`", built in full with indexOf.
const nextChar = (s, ch) => {
  const n = s.length;
  const next = new Int32Array(n + 1);
  for (let i = 0; ;) {
    const j = s.indexOf(ch, i);
    const e = j === -1 ? n : j;
    next.fill(e, i, e + 1);
    if (j === -1) return next;
    i = j + 1;
  }
};

// Indexes by name.
const NEXT = {
  nonSpace: lazyNext((s, i) => s[i] !== ' '),
  digitsEnd: lazyNext((s, i) => s[i] < '0' || s[i] > '9'),
  wordEnd: lazyNext((s, i) => !/\w/.test(s[i])),
  wordSpaceAt: lazyNext((s, i) => /[\w\s@]/.test(s[i])),
  eqDashEnd: lazyNext((s, i) => s[i] !== '=' && s[i] !== '-'),
  attrEnd: lazyNext((s, j) => isWs(s[j]) || s[j] === '"' || s[j] === "'" || s[j] === '/' || s[j] === '>'),
  singleQuote: lazyNext((s, j) => s[j] === "'"),
  urlEnd: lazyNext((s, j) => isWs(s[j]) || s[j] === '>'),
  labelStop: lazyNext((s, j) => (s[j] === '[' || s[j] === ']') && s[j - 1] !== '\\'),
  pipe: lazyNext((s, i) => s[i] === '|'),
  notAlign: lazyNext((s, i) => !'-| :'.includes(s[i])),
  notDashColon: lazyNext((s, i) => s[i] !== '-' && s[i] !== ':')
};
const nextIndex = (loc, key) => memo(loc, key, NEXT[key]);
const NON_SPACE = NEXT.nonSpace;

const isSpace = c => c === ' ';
const isWs = c => c !== undefined && /\s/.test(c);
// isWs for a character code.
const isWsCode = c => (c <= 32 ? c === 32 || (c >= 9 && c <= 13) : c >= 160 && /\s/.test(String.fromCharCode(c)));
const skip = (s, i, test) => {
  while (i < s.length && test(s.charAt(i))) i++;
  return i;
};
// lastNonWs[0] is the index after the last non-whitespace character.
const restIsWs = (loc, i) => i >= memo(loc, 'lastNonWs', s => {
  let i = s.length;
  while (i > 0 && isWs(s.charAt(i - 1))) i--;
  return i;
});

// Runs of `ch`, in order: their starts and lengths, and the longest run from
// each run on.
const runsOf = (ch, atLineEnd) => s => {
  const starts = [];
  const lens = [];
  for (let i = s.indexOf(ch); i !== -1; i = s.indexOf(ch, i)) {
    const start = i;
    while (s.charAt(i) === ch) i++;
    if (atLineEnd) {
      const after = skip(s, i, isSpace);
      if (after < s.length && s.charAt(after) !== '\n') continue;
    }
    starts.push(start);
    lens.push(i - start);
  }
  const maxFrom = new Int32Array(lens.length + 1);
  for (let j = lens.length - 1; j >= 0; j--) maxFrom[j] = Math.max(lens[j], maxFrom[j + 1]);
  return { starts, lens, maxFrom, cursor: new Map() };
};
const firstRunFrom = (runs, from) => {
  let lo = 0;
  let hi = runs.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (runs.starts[mid] < from) lo = mid + 1; else hi = mid;
  }
  return lo;
};
const QUOTES = s => ({ '"': lazyNext((s, j) => s[j] === '"')(s), "'": lazyNext((s, j) => s[j] === "'")(s) });
const PAREN = lazyNext((s, i) => s[i] === ')');
const OPEN_PAREN = lazyNext((s, i) => s[i] === '(');
// The first element of a sorted array that is >= x (by `key`), or undefined.
const firstAtLeast = (arr, x, key = v => v) => {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(arr[mid]) < x) lo = mid + 1; else hi = mid;
  }
  return arr[lo];
};
const commentEnds = s => {
  const ends = [];
  for (let j = s.indexOf('-->'); j !== -1; j = s.indexOf('-->', j + 1)) ends.push(j);
  return ends;
};

// The first run starting at or after `from` that is at least `k` long.
// Lexing moves forward, so each length keeps its own cursor.
const firstLongRun = (runs, from, k) => {
  let j = Math.max(runs.cursor.get(k) || 0, firstRunFrom(runs, from));
  while (j < runs.lens.length && runs.lens[j] < k) j++;
  runs.cursor.set(k, j);
  return j < runs.lens.length ? j : -1;
};

// ---------------------------------------------------------------------------
// Source lines and views
//
// marked 0.3 lexed the content of each blockquote and list item as a new
// string: for a blockquote, the text with `/^ *> ?/gm` removed; for a list
// item, the text without its bullet and indentation; and in every case with
// `/^ +$/gm` removed. Building those strings level after level took time
// proportional to depth times length. Here each source line keeps one start
// offset (`root.st`), and the content of a blockquote or list item is a view:
// a range of source lines, each read from its start offset to the end of the
// source line. Removing a prefix moves start offsets forward. A view is only
// lexed once the view around it has moved past its lines, so the offsets are
// updated in place.
//
// The text of a view is its lines joined with `\n`, plus a final `\n` when
// `tail` is set (line `last + 1` is then a virtual empty line). A position in
// that text is the position of the same character in the source. Removed
// prefixes only hold spaces, `>`, bullets, digits and `.`, so indexes built
// once on the source (where is the next `"`, `|` or non-space character)
// answer the same questions inside every view.

const newRoot = src => {
  let n = 1;
  for (let e = src.indexOf('\n'); e !== -1; e = src.indexOf('\n', e + 1)) n++;
  const st = new Int32Array(n);
  const le = new Int32Array(n);
  for (let x = 0, i = 0; x < n; x++) {
    const e = x === n - 1 ? src.length : src.indexOf('\n', i);
    st[x] = i;
    le[x] = e;
    i = e + 1;
  }
  return { s: src, st, le, memo: new Map(), seg: newSegs(src, le) };
};
// A view is also the lexer's job for it: lexing goes on from line k.
const newView = (root, first, last, tail, top = false) => ({
  root, first, last, tail, memo: null, defs: null, lastNonWs: undefined, lastText: undefined, k: first, top
});
const viewMemo = v => v.memo || (v.memo = new Map());

const nonSpace = root => root.ns || (root.ns = NON_SPACE(root.s));
const lastLine = v => v.last + (v.tail ? 1 : 0);
const lineStart = (v, x) => (x <= v.last ? v.root.st[x] : v.root.le[v.last] + 1);
const lineEndOf = (v, x) => (x <= v.last ? v.root.le[x] : v.root.le[v.last] + 1);
const viewEnd = v => lineEndOf(v, lastLine(v));
const isEmpty = (v, x) => x > v.last || v.root.st[x] === v.root.le[x];
// The source line holding position p (a line's end is its `\n`).
const lineOf = (root, p) => {
  let lo = 0;
  let hi = root.le.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (root.le[mid] < p) lo = mid + 1; else hi = mid;
  }
  return lo;
};
// The view's text from position p to position q.
const viewSlice = (v, p, q) => {
  const { le } = v.root;
  let x = lineOf(v.root, p);
  const x2 = lineOf(v.root, q);
  if (x === x2) return cut(v.root, p, q);
  let out = cut(v.root, p, le[x]);
  for (x++; x < x2; x++) out += '\n' + cut(v.root, lineStart(v, x), le[x]);
  return out + '\n' + cut(v.root, lineStart(v, x2), q);
};
// The position of offset r in viewSlice(v, from, …), where `from` is in line x.
const viewPos = (v, from, x, r) => {
  let p = from;
  for (;;) {
    const e = lineEndOf(v, x);
    const n = v.root.seg ? cut(v.root, p, e).length : e - p;
    if (r <= n) return cutPos(v.root, p, r);
    r -= n + 1;
    x++;
    p = lineStart(v, x);
  }
};

// ---------------------------------------------------------------------------
// Line separators
//
// With the m flag, `^` and `$` in marked 0.3's regular expressions also match
// next to U+2028 and U+2029, so `/^ +$/gm`, `/^ *> ?/gm`, `/^ {1,n}/gm` and
// `/^ {4}/gm` also removed spaces and `>` right after a separator in the
// middle of a line. root.seg describes the text after each separator (a
// segment): the separator's position, where what is left of the segment
// starts, and where the segment ends (the next separator or the line end).
// The characters between a separator and that start are removed; they are
// only spaces and `>`. Block structure never depends on them except through
// whitespace checks (prevKept) and the HTML attribute scan, so the rules read
// the source as before, and text taken from it leaves them out (cut).

const isSep = c => c === '\u2028' || c === '\u2029';
const newSegs = (src, le) => {
  let a = src.indexOf('\u2028');
  let b = src.indexOf('\u2029');
  if (a === -1 && b === -1) return null;
  const pos = [];
  while (a !== -1 || b !== -1) {
    if (b === -1 || (a !== -1 && a < b)) {
      pos.push(a);
      a = src.indexOf('\u2028', a + 1);
    } else {
      pos.push(b);
      b = src.indexOf('\u2029', b + 1);
    }
  }
  const n = pos.length;
  const seg = {
    n,
    pos: Int32Array.from(pos),
    st: new Int32Array(n),
    end: new Int32Array(n),
    line: new Int32Array(n),
    via: new Int32Array(n).fill(-1),
    // Segments that start with `>` after spaces (Q), and that start with a
    // space (S); made when a quote or list first needs them.
    Q: null,
    S: null
  };
  for (let g = 0, x = 0; g < n; g++) {
    while (le[x] < pos[g]) x++;
    seg.line[g] = x;
    seg.st[g] = pos[g] + 1;
    seg.end[g] = g + 1 < n && pos[g + 1] < le[x] ? pos[g + 1] : le[x];
  }
  return seg;
};
// The last segment whose separator comes before p, or -1.
const segBefore = (seg, p) => {
  let lo = -1;
  let hi = seg.n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (seg.pos[mid] < p) lo = mid; else hi = mid - 1;
  }
  return lo;
};
// The first segment in line x or later.
const segFrom = (seg, x) => {
  let lo = 0;
  let hi = seg.n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (seg.line[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
};
const segClass = (root, g) => {
  const { s, seg } = root;
  const p = seg.st[g];
  const e = seg.end[g];
  const q = nonSpace(root)(p);
  setPut(seg.Q, g, q < e && s.charAt(q) === '>');
  setPut(seg.S, g, p < e && s.charAt(p) === ' ');
};
// Whether line x holds a separator (which `.` does not match).
const hasSep = (root, x) => {
  const { seg } = root;
  if (!seg) return false;
  const g = segFrom(seg, x);
  return g < seg.n && seg.line[g] === x;
};
const segSets = root => {
  const { seg } = root;
  if (!seg.Q) {
    seg.Q = newLineSet(seg.n);
    seg.S = newLineSet(seg.n);
    for (let g = 0; g < seg.n; g++) segClass(root, g);
  }
  return seg;
};
// /^ +$/gm on every segment.
const blankSegs = root => {
  const { seg } = root;
  const ns = nonSpace(root);
  for (let g = 0; g < seg.n; g++) if (ns(seg.st[g]) >= seg.end[g]) seg.st[g] = seg.end[g];
};
// /^ *> ?/gm, then /^ +$/gm, on the segments of lines `from` to `to`. Each
// step removes at least one character, so the work is linear overall.
const stripSegQuotes = (root, from, to) => {
  const { s } = root;
  const seg = segSets(root);
  const ns = nonSpace(root);
  for (let g = setNext(seg.Q, segFrom(seg, from)); g !== NONE && seg.line[g] <= to; g = setNext(seg.Q, g + 1)) {
    const q = ns(seg.st[g]);
    const a = s.charAt(q + 1) === ' ' ? q + 2 : q + 1;
    seg.st[g] = ns(a) >= seg.end[g] ? seg.end[g] : a;
    segClass(root, g);
    touch(root, seg.line[g]);
  }
};
// /^ {1,space}/gm on the segments of lines `from` to `to`.
const outdentSegs = (root, from, to, space) => {
  const seg = segSets(root);
  const ns = nonSpace(root);
  for (let g = setNext(seg.S, segFrom(seg, from)); g !== NONE && seg.line[g] <= to; g = setNext(seg.S, g + 1)) {
    seg.st[g] = Math.min(ns(seg.st[g]), seg.st[g] + space);
    segClass(root, g);
    touch(root, seg.line[g]);
  }
};
// s.slice(p, q) without the removed characters. In code blocks
// (`/^ {4}/gm`), four leading spaces of each segment go too.
const cut = (root, p, q, code = false) => {
  const { s, seg } = root;
  if (!seg || p >= q) return s.slice(p, q);
  const keep = g => (code && s.startsWith('    ', seg.st[g]) ? seg.st[g] + 4 : seg.st[g]);
  let out = '';
  let g = segBefore(seg, p);
  if (g >= 0) p = Math.max(p, keep(g));
  for (g++; g < seg.n && seg.pos[g] < q && p < q; g++) {
    const k = keep(g);
    if (k === seg.pos[g] + 1) continue;
    out += s.slice(p, seg.pos[g] + 1);
    p = k;
  }
  return p < q ? out + s.slice(p, q) : out;
};
// The position r characters of cut(root, p, …) after p.
const cutPos = (root, p, r) => {
  const { seg } = root;
  if (!seg) return p + r;
  let g = segBefore(seg, p);
  if (g >= 0) p = Math.max(p, seg.st[g]);
  for (g++; g < seg.n; g++) {
    const run = seg.pos[g] + 1 - p;
    if (r < run) break;
    r -= run;
    p = seg.st[g];
  }
  return p + r;
};
// Whether only whitespace follows position p in the view.
// prevNonWs(root)(i): the last non-whitespace position before i, or -1.
// Filled in as it is asked, like lazyNext.
const prevNonWs = root => {
  if (!root.prevNonWs) {
    const { s } = root;
    const n = s.length;
    const known = new Int32Array(n + 1);
    root.prevNonWs = i => {
      if (i > n) return undefined;
      let r = known[i];
      if (r) return r - 2;
      let j = i;
      while (j > 0 && known[j] === 0 && isWsCode(s.charCodeAt(j - 1))) j--;
      r = j === 0 ? -1 : known[j] !== 0 ? known[j] - 2 : j - 1;
      if (i - j < 16) for (let t = j; t <= i; t++) known[t] = r + 2;
      else known.fill(r + 2, j, i + 1);
      return r;
    };
  }
  return root.prevNonWs;
};
// prevNonWs, leaving out removed characters after line separators. Once the
// last non-whitespace character before a separator is found to be removed,
// it stays removed, so seg.via records where to look instead.
const prevKept = root => {
  if (!root.seg) return prevNonWs(root);
  if (!root.prevKept) {
    const prev = prevNonWs(root);
    const { seg } = root;
    const removedIn = j => {
      const h = j < 0 ? -1 : segBefore(seg, j);
      return h >= 0 && j < seg.st[h] ? h : -1;
    };
    const fromSep = g => {
      const path = [];
      for (;;) {
        if (seg.via[g] >= 0) {
          path.push(g);
          g = seg.via[g];
          continue;
        }
        const j = prev(seg.pos[g]);
        const h = removedIn(j);
        if (h >= 0) {
          seg.via[g] = h;
          path.push(g);
          g = h;
          continue;
        }
        for (const p of path) seg.via[p] = g;
        return j;
      }
    };
    root.prevKept = i => {
      const j = prev(i);
      const h = removedIn(j);
      return h >= 0 ? fromSep(h) : j;
    };
  }
  return root.prevKept;
};
const restIsWsAt = (v, p) => {
  if (v.lastNonWs === undefined) {
    const prev = prevKept(v.root);
    v.lastNonWs = -1;
    for (let x = prevIn(v.root, 'NW', v.last); x >= v.first; x = prevIn(v.root, 'NW', x - 1)) {
      const j = prev(v.root.le[x]);
      if (j >= v.root.st[x]) {
        v.lastNonWs = j + 1;
        v.lastText = x;
        break;
      }
    }
  }
  return p >= v.lastNonWs;
};

// The line after the newline that ends line x and the empty lines after it
// (`\n+`). Lexing goes on there.
const afterNewlines = (v, x) => {
  const last = lastLine(v);
  return x >= last ? last + 1 : skipEmpty(v, x + 1, last);
};
// The first line from y on that is not empty, or `last` if that comes first.
const skipEmpty = (v, y, last) => {
  if (y < last && isEmpty(v, y)) y = Math.min(nextIn(v.root, IN_NE, y), last);
  while (y < last && isEmpty(v, y)) y++;
  return y;
};

// ` *(?:\n+|$)` at position pos: the line lexing goes on from, or -1.
const lineRestAt = (v, pos) => {
  const end = viewEnd(v);
  const last = lastLine(v);
  if (pos >= end) return last + 1;
  const x = lineOf(v.root, pos);
  const j = nonSpace(v.root)(pos);
  if (j >= end) return last + 1;
  return j === v.root.le[x] ? afterNewlines(v, x) : -1;
};

// ---------------------------------------------------------------------------
// Line sets
//
// The content of a deep blockquote or list item is lexed again at every
// level, and lines that do not change the outcome (say, the 10,000 lines of
// a paragraph inside 10,000 nested quotes) would be looked at once per
// level. Once the views lexed so far add up to many more lines than the
// text has, each line is filed in sets by what it starts with, and the
// loops that walk over lines jump straight to the next line that could
// matter. Every loop still checks that line itself, so a set only needs to
// hold every line that could matter. A line's sets are updated when its
// start offset moves.

// Sets are turned on once the views lexed so far hold this many lines more
// than four times the text's lines; until then the walks they save cost
// less than keeping the sets up to date.
const SETS_AFTER_LINES = 100000;
const NONE = 0x7fffffff;
const ctz = w => 31 - Math.clz32(w & -w);
// A bit set over line numbers, with a summary level above each 32 bits.
const newLineSet = n => {
  const levels = [];
  let len = n;
  do {
    len = (len + 31) >> 5;
    levels.push(new Int32Array(len));
  } while (len > 1);
  return levels;
};
const setPut = (levels, x, on) => {
  if (on) {
    for (const a of levels) {
      const i = x >> 5;
      a[i] |= 1 << (x & 31);
      x = i;
    }
  } else {
    for (const a of levels) {
      const i = x >> 5;
      a[i] &= ~(1 << (x & 31));
      if (a[i] !== 0) return;
      x = i;
    }
  }
};
// The first line >= x in the set, or NONE.
const setNext = (levels, x, lv = 0) => {
  const a = levels[lv];
  const i = x >> 5;
  if (i >= a.length) return NONE;
  const w = a[i] & (-1 << (x & 31));
  if (w) return (i << 5) + ctz(w);
  if (lv + 1 === levels.length) return NONE;
  const j = setNext(levels, i + 1, lv + 1);
  return j === NONE ? NONE : (j << 5) + ctz(a[j]);
};
// The last line <= x in the set, or -1.
const setPrev = (levels, x, lv = 0) => {
  if (x < 0) return -1;
  const a = levels[lv];
  let i = x >> 5;
  let b = x & 31;
  if (i >= a.length) {
    i = a.length - 1;
    b = 31;
  }
  const w = a[i] & (b === 31 ? -1 : (1 << (b + 1)) - 1);
  if (w) return (i << 5) + 31 - Math.clz32(w);
  if (lv + 1 === levels.length) return -1;
  const j = setPrev(levels, i - 1, lv + 1);
  return j === -1 ? -1 : (j << 5) + 31 - Math.clz32(a[j]);
};

// Without sets, every line could matter.
const IN_E = ['E'];
const IN_NE = ['NE'];
const IN_SP = ['SP'];
const IN_GT = ['GT'];
const IN_SB = ['SB'];
const IN_UL = ['UL'];
const IN_BL = ['BL'];
const IN_LIST_STOP = ['E', 'HR', 'DEF'];
const nextIn = (root, names, x) => {
  if (!root.sets) return x;
  let best = NONE;
  for (const name of names) best = Math.min(best, setNext(root.sets[name], x));
  return best;
};
const prevIn = (root, name, x) => (root.sets ? setPrev(root.sets[name], x) : x);

// A line that is not a link definition stays out of the DEF set until one of
// the lines that decided it changes. depEnd is a max tree over the last such
// line for each line taken out.
const setDepEnd = (root, y, r) => {
  const t = root.depEnd;
  let i = y + root.depSize;
  t[i] = r;
  for (i >>= 1; i; i >>= 1) t[i] = Math.max(t[2 * i], t[2 * i + 1]);
};
const depsCovering = (root, w) => {
  const t = root.depEnd;
  const out = [];
  const visit = (node, lo, hi) => {
    if (lo > w || t[node] < w) return;
    if (hi - lo === 1) {
      out.push(lo);
      return;
    }
    const mid = (lo + hi) >> 1;
    visit(2 * node, lo, mid);
    visit(2 * node + 1, mid, hi);
  };
  visit(1, 0, root.depSize);
  return out;
};

const classify = (root, x) => {
  const { s, st, le, sets } = root;
  const p = st[x];
  const e = le[x];
  const q = nonSpace(root)(p);
  const c = s.charAt(q);
  const empty = p === e;
  const b = bulletEnd(root, q);
  setPut(sets.E, x, empty);
  setPut(sets.NE, x, !empty);
  setPut(sets.NW, x, prevKept(root)(e) >= p);
  setPut(sets.SP, x, !empty && s.charAt(p) === ' ');
  setPut(sets.GT, x, c === '>');
  setPut(sets.SB, x, empty || isHrLine(root, p, e) || (c === '#' && q + 1 < e) || (c === '>' && q - p <= 3)
    || (s.charAt(p) === '<' && blockTagAt(root, p + 1) !== 0));
  setPut(sets.UL, x, underlineFrom(root, q, e) !== null);
  setPut(sets.HR, x, hrFrom(root, q, e));
  setPut(sets.DEF, x, c === '[' && q - p <= 3 && root.depEnd[root.depSize + x] < 0);
  setPut(sets.BL, x, b !== -1 && s.charAt(b) === ' ');
};
const enableSets = root => {
  const n = root.st.length;
  root.sets = {};
  for (const name of ['E', 'NE', 'NW', 'SP', 'GT', 'SB', 'UL', 'HR', 'DEF', 'BL']) root.sets[name] = newLineSet(n);
  root.depSize = 1;
  while (root.depSize < n) root.depSize <<= 1;
  root.depEnd = new Int32Array(2 * root.depSize).fill(-1);
  for (let x = 0; x < n; x++) classify(root, x);
};
// Line x's start offset has moved.
const touch = (root, x) => {
  if (!root.sets) return;
  const again = depsCovering(root, x);
  for (const y of again) setDepEnd(root, y, -1);
  classify(root, x);
  for (const y of again) classify(root, y);
};
// ---------------------------------------------------------------------------
// Block rules
//
// Every block starts at the beginning of a line. Each rule below looks at
// line k of a view and, when it matches, says which line lexing goes on from
// (`next`).

// Where the bullet at q (`[*+-]` or `\d+\.`) ends, or -1.
const bulletEnd = (root, q) => {
  const { s } = root;
  const c = s.charAt(q);
  if (c === '*' || c === '+' || c === '-') return q + 1;
  if (c < '0' || c > '9') return -1;
  const d = nextIndex(root, 'digitsEnd')(q);
  return s.charAt(d) === '.' ? d + 1 : -1;
};
// Whether the line from p to e is `indent` spaces, a bullet and a space.
const isBulletLine = (root, p, e, indent) => {
  const q = nonSpace(root)(p);
  if (q - p !== indent) return false;
  const b = bulletEnd(root, q);
  return b !== -1 && root.s.charAt(b) === ' ';
};

// marked 0.3's rule, /^ {0,3}((?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})(?:\n+|$)/,
// backtracked across the whole line. From q to the line end e, a rule is only
// one of `-`, `_` or `*` (at least three of them) and spaces.
const hrIndex = c => ({
  bad: ['hrBad' + c, lazyNext((s, i) => s[i] !== c && s[i] !== ' ')],
  next: ['hrNext' + c, lazyNext((s, i) => s[i] === c)]
});
const HR = { '-': hrIndex('-'), _: hrIndex('_'), '*': hrIndex('*') };
const hrFrom = (root, q, e) => {
  const c = root.s.charAt(q);
  if (q >= e || (c !== '-' && c !== '_' && c !== '*')) return false;
  if (e - q <= SHORT) {
    let count = 0;
    for (let i = q; i < e; i++) {
      const d = root.s.charAt(i);
      if (d === c) count++;
      else if (d !== ' ') return false;
    }
    return count >= 3;
  }
  const { bad, next } = HR[c];
  if (memo(root, bad[0], bad[1])(q) < e) return false;
  // At least three of them: q holds the first.
  const nextC = memo(root, next[0], next[1]);
  const second = nextC(q + 1);
  return second < e && nextC(second + 1) < e;
};
const isHrLine = (root, p, e) => hrFrom(root, Math.min(nonSpace(root)(p), p + 3), e);

// marked 0.3's block tag, `<` followed by
//   (?!(?:a|em|strong|…|img)\b)\w+(?!:|[^\w\s@]*@)\b
// Only the whole word can match. Returns where the tag name that starts at p
// ends, or 0.
const INLINE_TAGS = new Set(('a em strong small s cite q dfn abbr data time code var samp kbd sub sup i b u mark ruby rt rp'
  + ' bdi bdo span br wbr ins del img').split(' '));
const blockTagAt = (root, p) => {
  const { s } = root;
  const w = nextIndex(root, 'wordEnd')(p);
  if (w === p || (w - p <= 6 && INLINE_TAGS.has(s.slice(p, w))) || s.charAt(w) === ':') return 0;
  const a = nextIndex(root, 'wordSpaceAt')(w);
  return s.charAt(a) === '@' ? 0 : w;
};

// /^ *[=-]{2,} *$/ on line x: the last `=` or `-`, or null.
const underlineFrom = (root, q, e) => {
  const r = nextIndex(root, 'eqDashEnd')(q);
  return r - q >= 2 && nonSpace(root)(r) === e ? root.s.charAt(r - 1) : null;
};
const underlineAt = (v, x) => (isEmpty(v, x) ? null : underlineFrom(v.root, nonSpace(v.root)(v.root.st[x]), v.root.le[x]));

// marked 0.3's list start, /^( *)((?:[*+-]|\d+\.)) [\s\S]/, on line x.
const listStartAt = (v, x) => {
  if (x > v.last) return null;
  const root = v.root;
  const { s, st, le } = root;
  const q = nonSpace(root)(st[x]);
  const b = bulletEnd(root, q);
  if (b === -1 || s.charAt(b) !== ' ') return null;
  if (b + 1 >= le[x] && x >= lastLine(v)) return null;
  return { indent: q - st[x], bull: s.slice(q, b), at: b + 1 };
};

// marked 0.3's indented code: /^( {4}[^\n]+\n*)+/
const isCodeLine = (v, x) => {
  const { s, st, le } = v.root;
  return x <= v.last && st[x] + 4 < le[x] && s.startsWith('    ', st[x]);
};
const codeAt = (v, k) => {
  if (!isCodeLine(v, k)) return null;
  const { st, le } = v.root;
  let text = cut(v.root, st[k] + 4, le[k], true);
  for (let x = k; ;) {
    const y = afterNewlines(v, x);
    if (!isCodeLine(v, y)) return { text, next: y };
    text += '\n'.repeat(y - x) + cut(v.root, st[y] + 4, le[y], true);
    x = y;
  }
};

// Runs of a fence character at line ends, with a max tree over their lengths.
const withTree = runs => {
  let size = 1;
  while (size < runs.lens.length) size <<= 1;
  const tree = new Int32Array(2 * size);
  tree.set(runs.lens, size);
  for (let i = size - 1; i > 0; i--) tree[i] = Math.max(tree[2 * i], tree[2 * i + 1]);
  return Object.assign(runs, { size, tree });
};
const rangeMax = (runs, lo, hi) => {
  let r = 0;
  for (lo += runs.size, hi += runs.size; lo < hi; lo >>= 1, hi >>= 1) {
    if (lo & 1) r = Math.max(r, runs.tree[lo++]);
    if (hi & 1) r = Math.max(r, runs.tree[--hi]);
  }
  return r;
};
// The first run in [lo, hi) that is at least k long; one must exist.
const firstLong = (runs, lo, hi, k) => {
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (rangeMax(runs, lo, mid) >= k) hi = mid; else lo = mid;
  }
  return lo;
};

// marked 0.3's GFM fence:
//   /^ *(`{3,}|~{3,})[ .]*(\S+)? *\n([\s\S]*?)\n? *\1 *(?:\n+|$)/
const fenceAt = (v, x) => {
  if (x > v.last) return null;
  const root = v.root;
  const { s, st, le } = root;
  const lead = nonSpace(root)(st[x]);
  const ch = s.charAt(lead);
  if (ch !== '`' && ch !== '~') return null;
  const runEnd = skip(s, lead, c => c === ch);
  const L = runEnd - lead;
  if (L < 3 || x >= lastLine(v)) return null;
  const rest = s.slice(runEnd, le[x]);
  // The opening fence takes the whole run (rest of the line: [ .]*(\S+)? *),
  // or, failing that, fewer characters and the others start the language.
  const i1 = skip(rest, 0, c => c === ' ' || c === '.');
  const i2 = skip(rest, i1, c => !isWs(c));
  const wholeRun = skip(rest, i2, isSpace) === rest.length;
  const j2 = skip(rest, 0, c => !isWs(c));
  const partRun = skip(rest, j2, isSpace) === rest.length;
  const contentStart = lineStart(v, x + 1);
  const runs = memo(root, 'fenceRuns' + ch, s => withTree(runsOf(ch, true)(s)));
  const lo = firstRunFrom(runs, contentStart);
  const hi = firstRunFrom(runs, le[v.last] + 1);
  const longest = rangeMax(runs, lo, hi);
  let k;
  let lang;
  if (wholeRun && longest >= L) {
    k = L;
    lang = rest.slice(i1, i2);
  } else if (partRun && Math.min(L - 1, longest) >= 3) {
    k = Math.min(L - 1, longest);
    lang = ch.repeat(L - k) + rest.slice(0, j2);
  } else {
    return null;
  }
  const j = firstLong(runs, lo, hi, k);
  const close = runs.starts[j] + runs.lens[j] - k;
  const cl = lineOf(root, close);
  const from = lineStart(v, cl);
  let q = close;
  while (q > from && s.charAt(q - 1) === ' ') q--;
  if (q === from && cl > x + 1) q = le[cl - 1];
  return { lang, text: viewSlice(v, contentStart, q), next: afterNewlines(v, cl) };
};

// The lookahead marked 0.3's paragraphs (`gfm` adds fences and lists) used
// to decide that line x starts something else.
const startsBlock = (v, x, gfm) => {
  if (isEmpty(v, x)) return true;
  const root = v.root;
  const { s, st, le } = root;
  const p = st[x];
  const q = nonSpace(root)(p);
  const c = s.charAt(q);
  if (isHrLine(root, p, le[x]) || (c === '#' && q + 1 < le[x]) || (c === '>' && q - p <= 3)
    || (s.charAt(p) === '<' && blockTagAt(root, p + 1))) {
    return true;
  }
  if (x < lastLine(v) && underlineAt(v, x + 1) !== null) return true;
  return gfm && (listStartAt(v, x) !== null || fenceAt(v, x) !== null);
};

// marked 0.3's paragraph: the first line, then each following line until one
// starts something else. It needs two characters in all. Returns its last
// line, or -1.
const paragraphAt = (v, k, gfm) => {
  const last = lastLine(v);
  let y = k;
  while (y < last && !startsBlock(v, y + 1, gfm)) y++;
  return y > k || v.root.le[k] - v.root.st[k] >= 2 ? y : -1;
};

// marked 0.3's block HTML:
//   comment: <!--[\s\S]*?--> *(?:\n|\s*$)
//   closed:  <(tag)[\s\S]+?<\/\1> *(?:\n{2,}|\s*$)
//   closing: <tag(?:"[^"]*"|'[^']*'|\s[^'"\/>\s]*)*?\/?> *(?:\n{2,}|\s*$)
// ` *(?:\n|\s*$)` (single) or ` *(?:\n{2,}|\s*$)` at position p of line x:
// the line lexing goes on from, or -1.
const blankOrEnd = (v, p, x, single) => {
  const j = nonSpace(v.root)(p);
  const last = lastLine(v);
  if (j === v.root.le[x] && x < last) {
    if (single) return x + 1;
    if (x + 1 < last && isEmpty(v, x + 1)) return afterNewlines(v, x);
  }
  return restIsWsAt(v, j) ? last + 1 : -1;
};
const htmlAt = (v, k) => {
  const root = v.root;
  const { s, st, le } = root;
  const p = st[k];
  const lead = nonSpace(root)(p);
  if (s.charAt(lead) !== '<') return null;
  const last = lastLine(v);
  const end = viewEnd(v);
  const result = y => ({ text: viewSlice(v, p, y > last ? end : lineStart(v, y)), next: y });
  if (s.startsWith('<!--', lead)) {
    // The first `-->` followed by spaces and a line end, unless a `-->`
    // followed only by whitespace up to the end of the view comes first.
    const closes = memo(root, 'commentEndsEol', s => commentEnds(s).filter(j => {
      const c = s.charAt(nonSpace(root)(j + 3));
      return c === '\n' || c === '';
    }));
    let at = firstAtLeast(closes, lead + 4);
    if (at !== undefined && at >= end) at = undefined;
    restIsWsAt(v, 0);
    const lastEnd = v.lastNonWs - 3;
    if (lastEnd >= lead + 4 && s.startsWith('-->', lastEnd) && lastEnd >= lineStart(v, lineOf(root, lastEnd + 2))
      && (at === undefined || lastEnd < at)) {
      return result(last + 1);
    }
    if (at === undefined) return null;
    const x = lineOf(root, at);
    return result(x < last ? x + 1 : last + 1);
  }
  const w = blockTagAt(root, lead + 1);
  if (!w) return null;
  const name = s.slice(lead + 1, w);
  const key = 'closers ' + name;
  const vm = viewMemo(v);
  if (!vm.has(key)) {
    // This view's `</name>` tags that end a block, with the line after them.
    const all = memo(root, 'closers', s => {
      const byName = new Map();
      for (const m of s.matchAll(/<\/(\w+)>/g)) {
        if (!byName.has(m[1])) byName.set(m[1], []);
        byName.get(m[1]).push(m.index);
      }
      return byName;
    }).get(name) || [];
    const list = [];
    for (let i = firstRunFrom({ starts: all }, lineStart(v, v.first)); i < all.length && all[i] < end; i++) {
      const y = blankOrEnd(v, all[i] + name.length + 3, lineOf(root, all[i]), false);
      if (y !== -1) list.push([all[i], y]);
    }
    vm.set(key, list);
  }
  const closed = firstAtLeast(vm.get(key), w + 1, ([at]) => at);
  if (closed) return result(closed[1]);
  // Attributes, then `/?>`. The scan from a given position always ends the
  // same way, so each view remembers where scans that passed it ended.
  if (!vm.has('tagScan')) vm.set('tagScan', new Map());
  const scans = vm.get('tagScan');
  const quote = memo(root, 'quotes', QUOTES);
  const attrEnd = nextIndex(root, 'attrEnd');
  const seen = [];
  let j = w;
  let x = k;
  let y;
  for (;;) {
    y = scans.get(j);
    if (y !== undefined) break;
    seen.push(j);
    const c = j >= end ? '' : s.charAt(j);
    const gt = c === '/' ? j + 1 : j;
    if (gt < end && s.charAt(gt) === '>') {
      y = blankOrEnd(v, gt + 1, x, false);
      if (y !== -1) break;
    }
    if (c === '"' || c === "'") {
      const close = quote[c](j + 1);
      if (close >= end) {
        y = -1;
        break;
      }
      j = close + 1;
      x = lineOf(root, close);
    } else if (isWs(c)) {
      if (j === le[x]) {
        x++;
        j = lineStart(v, x);
        if (x > v.last) continue;
      } else {
        j = root.seg && isSep(c) ? root.seg.st[segBefore(root.seg, j + 1)] : j + 1;
      }
      j = attrEnd(j);
    } else {
      y = -1;
      break;
    }
  }
  for (const z of seen) scans.set(z, y);
  return y === -1 ? null : result(y);
};

// marked 0.3's link definition:
//   / {0,3}\[(label)\]: *\n? *<?([^\s>]+)>?(?:(?: +\n? *| *\n *)(title))? *(?:\n+|$)/
//   label: (?:\\[\[\]]|[^\[\]])+
//   title: "(?:\\"|[^"]|"[^"\n]*")*"|'\n?(?:[^'\n]+\n?)*'|\([^()]*\)
// Its nested quantifiers backtrack exponentially (GHSA-rrrm-qjm4-v8hf). The
// functions below find the same match: they try the same label ends and
// title ends in the same order, using indexes instead of backtracking.

// ` *(?:\n+|$)` at i of a string: where it ends, or -1.
const lineRestEnd = (s, i) => {
  const j = skip(s, i, isSpace);
  if (j === s.length) return j;
  return s.charAt(j) === '\n' ? skip(s, j, c => c === '\n') : -1;
};

// For the double-quoted title: firstEnd[i] is where the title ends (after
// its closing quote) when the inner repetition is at i, trying `\"`, then
// any other character, then a quoted run on one line, then the closing
// quote, as the regular expression did. -1 if none works.
const dqTitleEnds = s => {
  const n = s.length;
  const nextQuote = nextChar(s, '"');
  const nextNl = nextChar(s, '\n');
  const firstEnd = new Int32Array(n + 2).fill(-1);
  for (let i = n - 1; i >= 0; i--) {
    const c = s.charAt(i);
    let r = -1;
    if (c === '\\' && s.charAt(i + 1) === '"') r = firstEnd[i + 2];
    if (r === -1 && c !== '"') r = firstEnd[i + 1];
    if (r === -1 && c === '"') {
      const q = nextQuote[i + 1];
      if (q < n && nextNl[i + 1] > q) r = firstEnd[q + 1];
      if (r === -1 && lineRestEnd(s, i + 1) !== -1) r = i + 1;
    }
    firstEnd[i] = r;
  }
  return firstEnd;
};

// The title starting at p (on its opening character, in line px): where it
// ends, or -1.
const titleEnd = (v, p, px) => {
  const root = v.root;
  const { s } = root;
  const end = viewEnd(v);
  if (p >= end) return -1;
  const open = s.charAt(p);
  if (open === '"') {
    // Removed prefixes hold no quotes, backslashes or newlines, so the
    // search gives the same result in the view, unless the first end it
    // finds in the source lies past the end of the view.
    const e = memo(root, 'dqTitle', dqTitleEnds)[p + 1];
    if (e <= end) return e;
    return memo(root, `dqTitle ${p} ${end}`, () => {
      const r = dqTitleEnds(viewSlice(v, p + 1, end))[0];
      return r === -1 ? -1 : viewPos(v, p + 1, px, r);
    });
  }
  if (open === "'") {
    // No `'` inside, and no blank line.
    const q = nextIndex(root, 'singleQuote')(p + 1);
    if (q >= end) return -1;
    const qx = lineOf(root, q);
    dependsOn(root, qx);
    for (let y = px + 1; y < qx; y++) if (isEmpty(v, y)) return -1;
    return lineRestAt(v, q + 1) !== -1 ? q + 1 : -1;
  }
  if (open === '(') {
    const q = memo(root, 'paren', PAREN)(p + 1);
    const o = memo(root, 'openParen', OPEN_PAREN)(p + 1);
    return q < end && o > q && lineRestAt(v, q + 1) !== -1 ? q + 1 : -1;
  }
  return -1;
};

// Everything after `]:` at q (in line x): the URL, an optional title and the
// line end.
const defRest = (v, q, x) => {
  const root = v.root;
  const { s, le } = root;
  const ns = nonSpace(root);
  const last = lastLine(v);
  const end = viewEnd(v);
  dependsOn(root, x);
  let h = ns(q);
  if (h === le[x] && x < last) {
    x++;
    dependsOn(root, x);
    h = x > v.last ? end : ns(lineStart(v, x));
  }
  if (h >= end) return null;
  const c = s.charAt(h);
  if (isWs(c) || c === '>') return null;
  const urlEnd = nextIndex(root, 'urlEnd');
  const hs = c === '<' && h + 1 < end && !isWs(s.charAt(h + 1)) && s.charAt(h + 1) !== '>' ? h + 1 : h;
  const he = urlEnd(hs);
  const href = s.slice(hs, he);
  const t = s.charAt(he) === '>' ? he + 1 : he;
  let p = ns(t);
  let px = x;
  if (p === le[x] && x < last) {
    px = x + 1;
    dependsOn(root, px);
    p = px > v.last ? end : ns(lineStart(v, px));
  }
  if (p > t) {
    const e = titleEnd(v, p, px);
    if (e !== -1) return { next: lineRestAt(v, e), href, title: viewSlice(v, p + 1, e - 1) };
  }
  const next = lineRestAt(v, t);
  return next === -1 ? null : { next, href, title: undefined };
};

const defAtUncached = (v, y) => {
  const root = v.root;
  const { s, st } = root;
  const p = st[y];
  const q = nonSpace(root)(p);
  if (q - p > 3 || s.charAt(q) !== '[') return null;
  const start = q + 1;
  const end = viewEnd(v);
  // The label runs to the first bracket without a backslash before it. A
  // `\]` before that can also end it; longer labels are tried first.
  const stop = Math.min(end, nextIndex(root, 'labelStop')(start));
  const ends = [];
  if (stop < end && s.charAt(stop) === ']' && stop > start) ends.push(stop);
  const escaped = memo(root, 'escapedCloses', s => {
    const at = [];
    for (let j = s.indexOf('\\]:'); j !== -1; j = s.indexOf('\\]:', j + 1)) at.push(j + 1);
    return at;
  });
  for (let i = firstRunFrom({ starts: escaped }, stop) - 1; i >= 0 && escaped[i] - 1 >= start; i--) ends.push(escaped[i]);
  for (const e of ends) {
    if (s.charAt(e + 1) !== ':') continue;
    const rest = defRest(v, e + 2, lineOf(root, e));
    if (rest) return { label: viewSlice(v, start, e), href: rest.href, title: rest.title, next: rest.next };
  }
  return null;
};
// A line that is not a link definition in a view is not one in the views
// nested in it either (they end no later, and only drop prefixes that hold
// no brackets, quotes or backslashes), unless one of the lines whose start
// the answer depended on moves. Those lines are recorded in root.defDep.
const dependsOn = (root, x) => {
  if (x > root.defDep) root.defDep = x;
};
const defAt = (v, y) => {
  if (y > v.last) return null;
  const root = v.root;
  const p = root.st[y];
  const q = nonSpace(root)(p);
  if (q - p > 3 || root.s.charAt(q) !== '[') return null;
  if (!v.defs) v.defs = new Map();
  let m = v.defs.get(y);
  if (m === undefined) {
    root.defDep = y;
    m = defAtUncached(v, y);
    v.defs.set(y, m);
    if (!m && root.sets) {
      setDepEnd(root, y, root.defDep);
      setPut(root.sets.DEF, y, false);
    }
  }
  return m;
};

// marked 0.3's list:
//   /^( *)(bull) [\s\S]+?(?:hr|def|\n{2,}(?! )(?!\1bull )\n*|\s*$)/
// It ends at the first run of newlines followed by a rule or a link
// definition, or by a line that does not continue the list, or where only
// whitespace is left. Returns its last line and whether its text ends with
// a newline.
const listAt = (v, k) => {
  const cap = listStartAt(v, k);
  if (!cap) return null;
  const root = v.root;
  const { s, st, le } = root;
  const last = lastLine(v);
  const whole = { bull: cap.bull, indent: cap.indent, last: v.last, tail: v.tail };
  let x = cap.at < le[k] ? k : k + 1;
  let pos = cap.at < le[k] ? cap.at + 1 : lineStart(v, k + 1);
  for (;;) {
    if (x >= last || (pos < le[x] && restIsWsAt(v, pos))) return whole;
    // Up to the next empty line, rule or possible link definition, lines
    // before the last line with text continue the list.
    const z = Math.min(nextIn(root, IN_LIST_STOP, x + 1), v.lastText);
    if (z - 1 > x) {
      x = z - 1;
      pos = st[x] + 1;
      continue;
    }
    const y = skipEmpty(v, x + 1, last);
    const count = y - x;
    if (isEmpty(v, y)) return whole;
    const blank = count >= 3 || (count === 2 && s.charAt(st[y]) !== ' ' && !isBulletLine(root, st[y], le[y], cap.indent));
    // When only whitespace (such as a lone U+2028) is left, \s*$ matches
    // already at line x's trailing whitespace; without any, the newline run
    // is tried first and ends the list before that whitespace.
    if (restIsWsAt(v, le[x])) {
      if (blank && Math.max(pos, v.lastNonWs) >= le[x]) return { bull: cap.bull, indent: cap.indent, last: y - 1, tail: true };
      return whole;
    }
    const q = nonSpace(root)(st[y]);
    const hr = (q - st[y] === cap.indent || q === st[y]) && hrFrom(root, q, le[y]);
    if (hr || blank || defAt(v, y)) return { bull: cap.bull, indent: cap.indent, last: y - 1, tail: true };
    x = y;
    pos = st[y] + 1;
  }
};

// The items of a list found by listAt at line k. Each item's bullet is
// removed, and when a later line of the item starts with a space, up to as
// many spaces as the bullet took are removed from every line. Returns each
// item's first line and whether it is loose.
const listItems = (v, k, list) => {
  const root = v.root;
  const { st, le } = root;
  const ns = nonSpace(root);
  const prev = prevKept(root);
  const starts = [k];
  for (let x = nextIn(root, IN_BL, k + 1); x <= list.last; x = nextIn(root, IN_BL, x + 1)) {
    if (isBulletLine(root, st[x], le[x], list.indent)) starts.push(x);
  }
  let next = false;
  const n = starts.length;
  const firsts = Int32Array.from(starts);
  const looseAt = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const first = firsts[i];
    const last = i + 1 < n ? firsts[i + 1] - 1 : list.last;
    const f = ns(bulletEnd(root, ns(st[first])));
    const space = f - st[first];
    st[first] = f;
    touch(root, first);
    let outdent = false;
    for (let x = nextIn(root, IN_SP, first + 1); x <= last; x = nextIn(root, IN_SP, x + 1)) {
      if (st[x] < le[x] && root.s.charAt(st[x]) === ' ') {
        st[x] = Math.min(ns(st[x]), st[x] + space);
        touch(root, x);
        outdent = true;
      }
    }
    if (outdent && root.seg) outdentSegs(root, first, last, space);
    // Loose: an empty line with text after it, or an empty line between
    // this item and the next.
    let lastText = -1;
    for (let x = prevIn(root, 'NW', last); x >= first; x = prevIn(root, 'NW', x - 1)) {
      if (prev(le[x]) >= st[x]) {
        lastText = x;
        break;
      }
    }
    let loose = next;
    for (let x = nextIn(root, IN_E, first + 1); x < lastText && !loose; x = nextIn(root, IN_E, x + 1)) loose = st[x] === le[x];
    if (i !== n - 1) {
      next = last > first && st[last] === le[last];
      if (!loose) loose = next;
    }
    looseAt[i] = loose ? 1 : 0;
  }
  return { firsts, looseAt, last: list.last, tail: list.tail, i: 0 };
};
// The view of item i of a list from listItems.
const itemView = (root, items, i) => {
  const n = items.firsts.length;
  const last = i + 1 < n ? items.firsts[i + 1] - 1 : items.last;
  return newView(root, items.firsts[i], last, i === n - 1 ? items.tail : false, false);
};

// marked 0.3's blockquote: /^( {0,3}> ?(paragraph|[^\n]*)(?:\n|$))+/, where
// the paragraph carries on over lines without `>`. Returns its last line, or
// -1.
const blockquoteAt = (v, k) => {
  const root = v.root;
  const { s, st, le } = root;
  const last = lastLine(v);
  let endLine = -1;
  for (let x = k; x <= v.last && !isEmpty(v, x);) {
    const p = st[x];
    const q = nonSpace(root)(p);
    if (q - p > 3 || s.charAt(q) !== '>') break;
    const start = s.charAt(q + 1) === ' ' ? q + 2 : q + 1;
    // The paragraph goes on to the line before the next one that starts a
    // block (a line before an underline starts one too).
    let y = x;
    while (y < last) {
      const z = Math.min(nextIn(root, IN_SB, y + 1), nextIn(root, IN_UL, y + 2) - 1, last);
      if (startsBlock(v, z, false)) {
        y = z - 1;
        break;
      }
      y = z;
    }
    endLine = start < le[x] && (y > x || le[x] - start >= 2) ? y : x;
    x = endLine + 1;
  }
  return endLine;
};
// /^ *> ?/gm, then /^ +$/gm, on lines `from` to `to`.
const stripQuotes = (root, from, to) => {
  const { s, st, le } = root;
  const ns = nonSpace(root);
  for (let x = nextIn(root, IN_GT, from); x <= to; x = nextIn(root, IN_GT, x + 1)) {
    const q = ns(st[x]);
    if (s.charAt(q) !== '>') continue;
    const a = s.charAt(q + 1) === ' ' ? q + 2 : q + 1;
    const b = ns(a);
    st[x] = b === le[x] || isSep(s.charAt(b)) ? b : a;
    touch(root, x);
  }
  if (root.seg) stripSegQuotes(root, from, to);
};

// Linear equivalents of marked 0.3's cell clean-up replaces. With the g flag,
// a trailing-pipe match can only start once the leading match has ended (one
// character further on when the leading match was empty).
const stripTrailingPipe = (row, from, spacesBefore) => {
  let e = row.length;
  while (e > from && row.charAt(e - 1) === ' ') e--;
  if (e - 1 < from || row.charAt(e - 1) !== '|') return row.length;
  let end = e - 1;
  if (spacesBefore) while (end > from && row.charAt(end - 1) === ' ') end--;
  return end;
};
// .replace(/^ *| *\| *$/g, '')
const stripPipes = row => {
  const start = skip(row, 0, isSpace);
  return row.slice(start, stripTrailingPipe(row, start > 0 ? start : 1, true));
};
// .replace(/^ *|\| *$/g, '')
const stripAlign = row => {
  const start = skip(row, 0, isSpace);
  return row.slice(start, stripTrailingPipe(row, start > 0 ? start : 1, false));
};
// .replace(/^ *\| *| *\| *$/g, '')
const stripRowPipes = row => {
  let start = skip(row, 0, isSpace);
  if (row.charAt(start) === '|') start = skip(row, start + 1, isSpace);
  else start = 0;
  return row.slice(start, Math.max(start, stripTrailingPipe(row, start, true)));
};
const splitCells = row => row.split('|').map((cell, j, all) => {
  let a = 0;
  let b = cell.length;
  if (j > 0) a = skip(cell, 0, isSpace);
  if (j < all.length - 1) while (b > a && cell.charAt(b - 1) === ' ') b--;
  return cell.slice(a, b);
});

// marked 0.3's GFM tables, without leading pipes (tried before rules,
// blockquotes and lists) and with them (tried after link definitions). The
// second line is /^ *[-:]+ *\|[-| :]*$/ without leading pipes, and
// /^ *\| *[-:][-| :]*$/ with them.
const tableAt = (v, k, withPipes) => {
  const root = v.root;
  const { s, st, le } = root;
  const last = lastLine(v);
  if (k + 2 > last) return null;
  const ns = nonSpace(root);
  const pipeAt = nextIndex(root, 'pipe');
  const notAlign = nextIndex(root, 'notAlign');
  if (hasSep(root, k)) return null;
  const e1 = le[k];
  const e2 = le[k + 1];
  const lead1 = ns(st[k]);
  const lead2 = ns(st[k + 1]);
  let header;
  let align;
  let piped;
  if (!withPipes && lead1 < e1 && pipeAt(lead1 + 1) < e1) {
    const r = nextIndex(root, 'notDashColon')(lead2);
    const b = ns(r);
    if (r === lead2 || s.charAt(b) !== '|' || notAlign(b) < e2) return null;
    piped = false;
    header = cut(root, lead1, e1);
    align = cut(root, lead2, e2);
  } else if (withPipes && s.charAt(lead1) === '|' && e1 > lead1 + 1 && s.charAt(lead2) === '|') {
    const a = ns(lead2 + 1);
    if (a >= e2 || (s.charAt(a) !== '-' && s.charAt(a) !== ':') || notAlign(a) < e2) return null;
    piped = true;
    header = cut(root, lead1 + 1, e1);
    align = cut(root, lead2 + 1, e2);
  } else {
    return null;
  }
  const isRow = x => x <= v.last && st[x] < le[x] && !hasSep(root, x) && (piped ? s.charAt(ns(st[x])) === '|' : pipeAt(st[x]) < le[x]);
  let j = k + 2;
  while (j <= last && isRow(j)) j++;
  // The rows block is cleaned as one string first, as marked 0.3 did, so a
  // header-only table still gets one empty body row.
  let body = j > k + 2 ? viewSlice(v, st[k + 2], le[j - 1]) + (j - 1 < last ? '\n' : '') : '';
  if (body.endsWith('\n')) {
    body = body.slice(0, -1);
    if (piped) {
      let e = body.length;
      while (e > 0 && body.charAt(e - 1) === ' ') e--;
      if (e > 0 && body.charAt(e - 1) === '|') {
        e--;
        while (e > 0 && body.charAt(e - 1) === ' ') e--;
        body = body.slice(0, e);
      }
    }
  }
  const rows = body.split('\n');
  return {
    header: splitCells(stripPipes(header)),
    align: splitCells(stripAlign(align)).map(a =>
      /^ *-+: *$/.test(a) ? 'right'
        : /^ *:-+: *$/.test(a) ? 'center'
          : /^ *:-+ *$/.test(a) ? 'left'
            : null),
    rows: rows.map(row => splitCells(piped ? stripRowPipes(row) : row)),
    next: afterNewlines(v, j - 1)
  };
};

// marked 0.3's GFM heading: /^ *(#{1,6}) +([^\n]+?) *#* *(?:\n+|$)/
const headingAt = (v, k) => {
  const root = v.root;
  const { s, st, le } = root;
  const ns = nonSpace(root);
  const lead = ns(st[k]);
  let hashes = 0;
  while (hashes < 7 && s.charAt(lead + hashes) === '#') hashes++;
  if (hashes < 1 || hashes > 6) return null;
  const eol = le[k];
  const afterHashes = lead + hashes;
  let start = ns(afterHashes);
  if (start === afterHashes) return null;
  if (start === eol) start = eol - 1;
  if (start === afterHashes) return null;
  let e = eol;
  while (e > start && s.charAt(e - 1) === ' ') e--;
  while (e > start && s.charAt(e - 1) === '#') e--;
  while (e > start && s.charAt(e - 1) === ' ') e--;
  return { depth: hashes, text: cut(root, start, Math.max(e, start + 1)), next: afterNewlines(v, k) };
};

// ---------------------------------------------------------------------------
// Inline rules
//
// marked 0.3 rendered inline text in one pass: at each position it tried its
// rules in a fixed order (escape, autolink, URL, tag, link, reference link,
// strong, em, code, line break, strikethrough, text) and wrote out HTML. The
// renderer below does the same. Content of strong, em, strikethrough and link
// text was rendered by a recursive call in marked 0.3; here it is a frame on
// an explicit stack, so deeply nested input such as `***…***a` cannot
// overflow the call stack.

const inline = {
  escapable: '\\`*{}[]()#+-.!_>~|',
  // eslint-disable-next-line no-control-regex -- marked 0.3's autolink rule excluded control characters
  autolink: /<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>\u0000-\u001f]*|[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+(@)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+(?![-_]))>/y,
  em: /_([^\s_](?:[^_]|__)+?[^\s_])_\b|\*((?:\*\*|[^*])+?)\*(?!\*)/y,
  // marked 0.3's GFM URL rule was /^((?:ftp|https?):\/\/|www\.)(?:[a-zA-Z0-9-]+\.?)+[^\s<]*/,
  // which matches exactly the same strings as this one.
  url: /((?:ftp|https?):\/\/|www\.)[a-zA-Z0-9-][^\s<]*/y,
  domain: /[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+(?![-_])/y,
  backpedal: /(?:[^?!.,:;*_~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*_~)]+(?!$))+/
};
const EMAIL_CHAR = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]/;
const DOMAIN_SCAN_CHAR = /[a-zA-Z0-9._-]/;
const DOMAIN_SCAN = lazyNext((s, j) => !DOMAIN_SCAN_CHAR.test(s[j]));

// Frames render a substring of the text being rendered (the root). Indexes
// that nested frames would otherwise rebuild level after level are built once
// on the root, and each frame knows where its substring starts in it.
const rootMemo = (loc, key, build) => memo(loc.root, key, build);

// Runs of email characters that end in `@`: for each position, the `@` its
// run reaches (or -1) and, if a valid domain follows, where that ends.
// marked 0.3 stopped plain text at such a run and then went through it one
// character at a time, so `_` in it could still start emphasis.
const emails = s => {
  if (!s.includes('@')) return null;
  const at = new Int32Array(s.length).fill(-1);
  const domainEnd = new Map();
  const stop = new Uint8Array(s.length + 1);
  for (let a = s.indexOf('@'); a !== -1; a = s.indexOf('@', a + 1)) {
    let start = a;
    while (start > 0 && EMAIL_CHAR.test(s.charAt(start - 1)) && at[start - 1] === -1) start--;
    if (start === a) continue;
    for (let j = start; j < a; j++) {
      at[j] = a;
      if (s.charAt(j) === '_') stop[j] = 1;
    }
    stop[start] = 1;
    inline.domain.lastIndex = a + 1;
    const m = inline.domain.exec(s);
    if (m) domainEnd.set(a, a + 1 + m[0].length);
  }
  const next = new Int32Array(s.length + 1);
  next[s.length] = s.length;
  for (let j = s.length - 1; j >= 0; j--) next[j] = stop[j] ? j : next[j + 1];
  return { at, domainEnd, next };
};

// The frame position of the `@` that the email run at frame position `p`
// reaches inside the frame, or -1.
const emailAt = (loc, p) => {
  const info = rootMemo(loc, 'emails', emails);
  if (!info) return -1;
  const a = info.at[loc.base + p];
  return a !== -1 && a < loc.base + loc.s.length ? a - loc.base : -1;
};

// Where a valid domain after the `@` at frame position `a` ends, or -1. The
// root's answer holds unless the domain scan would reach the frame's end.
const domainEndAt = (loc, a) => {
  const ra = loc.base + a;
  const scanEnd = rootMemo(loc, 'domainScan', DOMAIN_SCAN)(ra + 1);
  if (scanEnd < loc.base + loc.s.length) {
    const end = rootMemo(loc, 'emails', emails).domainEnd.get(ra);
    return end === undefined ? -1 : end - loc.base;
  }
  inline.domain.lastIndex = a + 1;
  const m = inline.domain.exec(loc.s);
  return m ? a + 1 + m[0].length : -1;
};

// marked 0.3's GFM text rule:
//   /^[\s\S]+?(?=[\\<!\[`*~]|\b_| {2,}\n|https?:\/\/|ftp:\/\/|www\.|[email chars]+@|$)/
const STOP_CHARS = '\\<![`*~';
const textEnd = (loc) => {
  const { s, pos, base } = loc;
  const info = rootMemo(loc, 'emails', emails);
  const stop = info ? info.next[base + pos + 1] : base + s.length;
  const email = stop < base + s.length && info.at[stop] < base + s.length ? stop - base : s.length;
  let spaces = -1;
  for (let p = pos; p < s.length; p++) {
    const c = s.charAt(p);
    if (p > pos) {
      if (p >= email) return email;
      if (STOP_CHARS.includes(c) || (c === '_' && !/\w/.test(s.charAt(p - 1)))
        || (c === 'h' && (s.startsWith('http://', p) || s.startsWith('https://', p)))
        || (c === 'f' && s.startsWith('ftp://', p)) || (c === 'w' && s.startsWith('www.', p))) {
        return p;
      }
    }
    if (c === ' ') {
      if (spaces === -1) spaces = p;
    } else {
      if (c === '\n' && spaces !== -1) {
        const stop = Math.max(spaces, pos + 1);
        if (stop <= p - 2) return stop;
      }
      spaces = -1;
    }
  }
  return s.length;
};

// marked 0.3's strong (`**x**`, `__x__`) and strikethrough (`~~x~~`): the
// content runs to the first valid closing delimiter.
const closerIndex = {
  '*': lazyNext((s, i) => s[i] === '*' && s[i + 1] === '*' && s[i + 2] !== '*'),
  '_': lazyNext((s, i) => s[i] === '_' && s[i + 1] === '_' && s[i + 2] !== '_'),
  '~': lazyNext((s, i) => s[i] === '~' && s[i + 1] === '~' && !isWs(s[i - 1]))
};
const pairedAt = (loc, ch) => {
  const { s, pos, base } = loc;
  if (s.charAt(pos) !== ch || s.charAt(pos + 1) !== ch) return null;
  if (ch === '~' && (pos + 2 >= s.length || isWs(s.charAt(pos + 2)))) return null;
  const from = pos + 3;
  const L = s.length;
  if (from > L - 2) return null;
  // A closer found on the root is valid here if everything its test looked
  // at lies inside the frame. A `**` that ends the frame closes whatever
  // follows the frame in the root.
  const found = rootMemo(loc, 'closer' + ch, closerIndex[ch])(base + from) - base;
  let close = -1;
  if (found <= (ch === '~' ? L - 2 : L - 3)) close = found;
  else if (ch !== '~' && s.charAt(L - 2) === ch && s.charAt(L - 1) === ch) close = L - 2;
  return close === -1 ? null : { raw: s.slice(pos, close + 2), text: s.slice(pos + 2, close) };
};

// marked 0.3's code span: /^(`+)\s*([\s\S]*?[^`]?)\s*\1(?!`)/. The opening
// run may give up backticks; it closes on the end of the first later run
// that is long enough, or on the rest of its own run.
const codespanAt = (loc) => {
  const { s, pos } = loc;
  const L = skip(s, pos, c => c === '`') - pos;
  const runs = memo(loc, 'ticks', runsOf('`', false));
  const first = firstRunFrom(runs, pos + L + 1);
  const k = Math.max(Math.floor(L / 2), Math.min(L, runs.maxFrom[first]));
  if (k < 1) return null;
  let close;
  if (L - k >= k) {
    close = pos + L - k;
  } else {
    const j = firstLongRun(runs, pos + L + 1, k);
    close = runs.starts[j] + runs.lens[j] - k;
  }
  return { raw: s.slice(pos, close + k), text: s.slice(pos + k, close).trim() };
};

// marked 0.3's link text, `!?\[(inside)\]`, with
//   inside: (?:\[[^\[\]]*\]|\\[\[\]]|[^\[\]]|\](?=[^\[]*\]))*
// followed by `(` (inline link), `\s*\[...\]` (reference link) or nothing
// (shortcut reference, which also leaves out the last alternative). The
// regular expressions backtracked over the whole rest of the text at every
// `[` (GHSA-5v2h-r2cx-5xgj). Whether the rest matches only depends on where
// the repetition stands, so firstEnd[i] records, for the repetition at i,
// the `]` the regular expression would settle on: it tries each alternative
// in order, going deeper first, and only then stops at i.
const bracketEnds = (kind) => s => {
  const n = s.length;
  // A `]` (or `)`) at or after index x exists when x is at most the last one.
  const lastClose = s.lastIndexOf(']');
  const lastParen = s.lastIndexOf(')');
  const firstEnd = new Int32Array(n + 2).fill(-1);
  const stops = i => {
    if (kind === 'link') return s.charAt(i + 1) === '(' && i + 2 <= lastParen;
    if (kind === 'reflink') {
      const k = skip(s, i + 1, isWs);
      return s.charAt(k) === '[' && k + 1 <= lastClose;
    }
    return true;
  };
  // The first `[` and `]` after i.
  let nextOpen = n;
  let nextClose = n;
  for (let i = n - 1; i >= 0; i--) {
    const c = s.charAt(i);
    let r = -1;
    if (c === '[') {
      const j = Math.min(nextOpen, nextClose);
      if (j < n && s.charAt(j) === ']') r = firstEnd[j + 1];
      nextOpen = i;
    } else if (c === '\\' && (s.charAt(i + 1) === '[' || s.charAt(i + 1) === ']')) {
      r = firstEnd[i + 2];
      if (r === -1) r = firstEnd[i + 1];
    } else if (c !== ']') {
      r = firstEnd[i + 1];
    } else {
      if (kind !== 'nolink' && nextClose < nextOpen) r = firstEnd[i + 1];
      if (r === -1 && stops(i)) r = i;
      nextClose = i;
    }
    firstEnd[i] = r;
  }
  return firstEnd;
};

// The `]` that ends `!?[text]` at pos for the given kind, or -1.
const bracketEnd = (loc, kind) => {
  const { s, pos } = loc;
  const start = pos + (s.charAt(pos) === '!' ? 2 : 1);
  return memo(loc, kind, bracketEnds(kind))[start];
};
// marked 0.3's inline link:
//   /^!?\[(inside)\]\(\s*<?([\s\S]*?)>?(?:\s+['"]([\s\S]*?)['"])?\s*\)/
// It always matches when a `)` follows. The URL is the shortest that lets
// the rest match: a title in quotes, or only whitespace before the `)`.
// A quote with only whitespace between it and a `)`.
const TITLE_CLOSE = lazyNext((s, i) => (s[i] === '"' || s[i] === "'") && s.charAt(skip(s, i + 1, isWs)) === ')');
const linkAt = (loc) => {
  const { s, pos } = loc;
  const close = bracketEnd(loc, 'link');
  if (close === -1) return null;
  const p = close + 2;
  const c0 = memo(loc, 'paren', PAREN)(p);
  const titleClose = memo(loc, 'titleClose', TITLE_CLOSE);
  const p1 = skip(s, p, isWs);
  const hs = s.charAt(p1) === '<' ? p1 + 1 : p1;
  // Without a title: only whitespace (after an optional `>`) before c0.
  let w0 = c0;
  while (w0 > hs && isWs(s.charAt(w0 - 1))) w0--;
  const plainAt = w0 > hs && s.charAt(w0 - 1) === '>' ? w0 - 1 : w0;
  // With a title: whitespace, a quote, and a quote followed by `)` later.
  let best = null;
  for (let e = hs; e <= plainAt && !best; e++) {
    const x = s.charAt(e) === '>' ? e + 1 : e;
    if (!isWs(s.charAt(x))) continue;
    const x2 = skip(s, x, isWs);
    if (s.charAt(x2) === '"' || s.charAt(x2) === "'") {
      const q = titleClose(x2 + 1);
      if (q >= s.length) break;
      best = { e, title: s.slice(x2 + 1, q), end: skip(s, q + 1, isWs) + 1 };
    }
    e = skip(s, e + 1, isWs) - 1;
  }
  const e = best ? best.e : plainAt;
  const end = best ? best.end : c0 + 1;
  const text = s.slice(pos + (s.charAt(pos) === '!' ? 2 : 1), close);
  return { raw: s.slice(pos, end), text, href: s.slice(hs, e), title: best ? best.title : '' };
};

// marked 0.3's inline HTML tag:
//   /^<!--[\s\S]*?-->|^<\/?[a-zA-Z0-9\-]+(?:"[^"]*"|'[^']*'|\s[^<'">\/\s]*)*?\/?>/
const tagAt = (loc) => {
  const { s, pos } = loc;
  if (s.startsWith('<!--', pos)) {
    const end = firstAtLeast(memo(loc, 'commentEnds', commentEnds), pos + 4);
    return end === undefined ? null : s.slice(pos, end + 3);
  }
  const name = /<\/?[a-zA-Z0-9-]+/y;
  name.lastIndex = pos;
  const m = name.exec(s);
  if (!m) return null;
  const quote = memo(loc, 'quotes', QUOTES);
  let j = pos + m[0].length;
  for (;;) {
    if (s.charAt(j) === '>') return s.slice(pos, j + 1);
    if (s.charAt(j) === '/' && s.charAt(j + 1) === '>') return s.slice(pos, j + 2);
    const c = s.charAt(j);
    if (c === '"' || c === "'") {
      const close = quote[c](j + 1);
      if (close >= s.length) return null;
      j = close + 1;
    } else if (isWs(c)) {
      j = skip(s, j + 1, d => !isWs(d) && !'<\'">/'.includes(d));
    } else {
      return null;
    }
  }
};

// marked 0.3's GFM URL and email autolinks.
const urlAt = (loc) => {
  const { s, pos } = loc;
  const c = s.charAt(pos);
  if (c === 'h' || c === 'f' || c === 'w') {
    inline.url.lastIndex = pos;
    const cap = inline.url.exec(s);
    if (cap) return { raw: inline.backpedal.exec(cap[0])[0], www: cap[1] === 'www.' };
  }
  if (!EMAIL_CHAR.test(c)) return null;
  const a = emailAt(loc, pos);
  if (a === -1) return null;
  const end = domainEndAt(loc, a);
  if (end === -1) return null;
  return { raw: inline.backpedal.exec(s.slice(pos, end))[0], email: true };
};

// The protocol check marked 0.3 applied to links in sanitize mode, or null
// when the URL cannot be decoded.
const protocolOf = href => {
  try {
    return decodeURIComponent(unescapeHtml(href)).replace(/[^\w:]/g, '').toLowerCase();
  } catch (e) {
    return null;
  }
};

const htmlOutput = {
  link(href, title, text) {
    const prot = protocolOf(href);
    if (prot === null || /^(?:javascript|vbscript|data):/.test(prot)) return text;
    return `<a href="${href}"${title ? ` title="${title}"` : ''}>${text}</a>`;
  },
  // marked 0.3 rendered every image, so `![x](javascript:...)` put a script
  // URL in `src`. Such images now render as their alt text, and so do images
  // whose URL cannot be decoded (and so cannot be checked), as links did.
  image(href, title, text) {
    const prot = protocolOf(href);
    if (prot === null || /^(?:javascript|vbscript):/.test(prot)) return text;
    return `<img src="${href}" alt="${text}"${title ? ` title="${title}"` : ''}>`;
  },
  strong: text => `<strong>${text}</strong>`,
  em: text => `<em>${text}</em>`,
  del: text => `<del>${text}</del>`,
  codespan: text => `<code>${text}</code>`,
  br: () => '<br>',
  text: text => text
};

// Heading ids were made from the text alone.
const plainOutput = {
  link: (href, title, text) => text,
  image: (href, title, text) => text,
  strong: text => text,
  em: text => text,
  del: text => text,
  codespan: text => text,
  br: () => '',
  text: text => text
};

// Link definitions are kept in a Map. marked 0.3 kept them in a plain object,
// so a label such as `constructor` never defined or found a link.
const defineLink = (links, label, link) => {
  const key = label.toLowerCase();
  if (!(key in Object.prototype) && !links.has(key)) links.set(key, link);
};

const linkStep = (raw, text, link, state, out) => {
  const href = escapeHtml(link.href);
  const title = link.title ? escapeHtml(link.title) : null;
  // marked 0.3 set the flag around images too, so an image ends an open `<a>`.
  if (raw.charAt(0) === '!') {
    state.inLink = false;
    return { length: raw.length, html: out.image(href, title, escapeHtml(text)) };
  }
  state.inLink = true;
  return {
    length: raw.length,
    inner: text,
    offset: 1,
    close: html => {
      state.inLink = false;
      return out.link(href, title, html);
    }
  };
};

// One rule application at loc.pos: either HTML to append, or content to
// render in a nested frame (`inner`, starting `offset` characters in) and
// then wrap with `close`.
const inlineStep = (loc, links, state, out) => {
  const { s, pos } = loc;
  const c = s.charAt(pos);
  let m;
  if (c === '\\' && pos + 1 < s.length && inline.escapable.includes(s.charAt(pos + 1))) {
    return { length: 2, html: s.charAt(pos + 1) };
  }
  if (c === '<') {
    inline.autolink.lastIndex = pos;
    m = inline.autolink.exec(s);
    if (m) {
      const text = escapeHtml(m[1]);
      return { length: m[0].length, html: out.link(m[2] === '@' ? 'mailto:' + text : text, null, text) };
    }
  }
  if (!state.inLink && (m = urlAt(loc))) {
    const text = escapeHtml(m.raw);
    const href = m.email ? 'mailto:' + text : m.www ? 'http://' + text : text;
    return { length: m.raw.length, html: out.link(href, null, text) };
  }
  if (c === '<' && (m = tagAt(loc))) {
    if (!state.inLink && /^<a /i.test(m)) {
      state.inLink = true;
    } else if (state.inLink && /^<\/a>/i.test(m)) {
      state.inLink = false;
    }
    return { length: m.length, html: escapeHtml(m) };
  }
  if (c === '[' || (c === '!' && s.charAt(pos + 1) === '[')) {
    m = linkAt(loc);
    if (m) return linkStep(m.raw, m.text, m, state, out);
    const textStart = pos + (c === '!' ? 2 : 1);
    let close = bracketEnd(loc, 'reflink');
    let raw;
    let label;
    if (close !== -1) {
      const open = skip(s, close + 1, isWs);
      const end = s.indexOf(']', open + 1);
      raw = s.slice(pos, end + 1);
      label = s.slice(open + 1, end);
    } else if ((close = bracketEnd(loc, 'nolink')) !== -1) {
      raw = s.slice(pos, close + 1);
      label = '';
    }
    if (raw !== undefined) {
      const text = s.slice(textStart, close);
      const link = links.get((label || text).replace(/\s+/g, ' ').toLowerCase());
      // Without a definition, the bracket is text and lexing goes on from
      // the next character.
      if (!link || !link.href) return { length: 1, html: c };
      return linkStep(raw, text, link, state, out);
    }
  }
  if (c === '*' || c === '_') {
    m = pairedAt(loc, c);
    if (m) return { length: m.raw.length, inner: m.text, offset: 2, close: out.strong };
    inline.em.lastIndex = pos;
    m = inline.em.exec(s);
    if (m) return { length: m[0].length, inner: m[2] || m[1], offset: 1, close: out.em };
  }
  if (c === '`' && (m = codespanAt(loc))) {
    return { length: m.raw.length, html: out.codespan(escapeHtml(m.text, true)) };
  }
  // marked 0.3's line break: /^ {2,}\n(?!\s*$)/
  if (c === ' ') {
    const nl = skip(s, pos, isSpace);
    if (nl - pos >= 2 && s.charAt(nl) === '\n' && !restIsWs(loc, nl + 1)) return { length: nl + 1 - pos, html: out.br() };
  }
  if (c === '~' && (m = pairedAt(loc, '~'))) {
    return { length: m.raw.length, inner: m.text, offset: 2, close: out.del };
  }
  const end = textEnd(loc);
  return { length: end - pos, html: out.text(escapeHtml(s.slice(pos, end))) };
};

const renderInline = (src, doc, plain) => {
  const out = plain ? plainOutput : htmlOutput;
  const state = plain ? doc.plainState : doc.htmlState;
  const stack = [];
  const root = { s: src, pos: 0, memo: null, base: 0 };
  root.root = root;
  let frame = { loc: root, html: '', close: null };
  for (;;) {
    const { loc } = frame;
    if (loc.pos >= loc.s.length) {
      if (stack.length === 0) return frame.html;
      const { html, close } = frame;
      frame = stack.pop();
      frame.html += close(html);
      continue;
    }
    const start = loc.pos;
    const step = inlineStep(loc, doc.links, state, out);
    loc.pos += step.length;
    if (step.inner === undefined) {
      frame.html += step.html;
    } else {
      stack.push(frame);
      const base = loc.base + start + step.offset;
      frame = { loc: { s: step.inner, pos: 0, memo: null, root, base }, html: '', close: step.close };
    }
  }
};

// The links of the document being rendered and its "inside a link" flags.
// marked 0.3 kept one flag for the HTML and one for the heading-id text, and
// neither was reset between blocks.
const newDoc = links => ({ links, htmlState: { inLink: false }, plainState: { inLink: false } });

// ---------------------------------------------------------------------------
// Block lexer
//
// marked 0.3's lexer produced a flat list of tokens, with start and end
// tokens around blockquotes, lists and list items. It recursed into their
// content; here the content is queued on a work stack instead.

// Tokens without content are shared; the parser only reads tokens.
const SPACE = { type: 'space' };
const HR_TOKEN = { type: 'hr' };
const BLOCKQUOTE_END = { type: 'blockquote_end' };
const LIST_END = { type: 'list_end' };
const LIST_ITEM_START = { type: 'list_item_start' };
const LOOSE_ITEM_START = { type: 'loose_item_start' };
const LIST_ITEM_END = { type: 'list_item_end' };

const lexBlocks = (src, links) => {
  const root = newRoot(src);
  const { s, st, le } = root;
  // `/^ +$/gm` is removed from every text the lexer starts on.
  const ns = nonSpace(root);
  for (let x = 0; x < st.length; x++) {
    const q = ns(st[x]);
    if (q === le[x] || isSep(s.charAt(q))) st[x] = q;
  }
  if (root.seg) blankSegs(root);
  const tokens = [];
  const work = [newView(root, 0, st.length - 1, false, true)];
  const setsAfter = 4 * st.length + SETS_AFTER_LINES;
  let walked = 0;
  while (work.length) {
    const job = work.pop();
    if (job.type) {
      tokens.push(job);
      continue;
    }
    if (job.firsts) {
      // The items of a list, one at a time: each item's view is made when
      // its turn comes.
      const { i } = job;
      if (i > 0) tokens.push(LIST_ITEM_END);
      if (i === job.firsts.length) continue;
      job.i = i + 1;
      tokens.push(job.looseAt[i] ? LOOSE_ITEM_START : LIST_ITEM_START);
      work.push(job, itemView(root, job, i));
      continue;
    }
    const v = job;
    const { top } = v;
    if (!root.sets) {
      walked += v.last - v.first + 1;
      if (walked > setsAfter) enableSets(root);
    }
    const last = lastLine(v);
    let k = job.k;
    let newlines = 0;
    let nested = false;
    while (!nested) {
      // newline
      const k0 = k;
      k = skipEmpty(v, k, last);
      newlines += k - k0;
      if (newlines > 1) tokens.push(SPACE);
      newlines = 0;
      if (k > last || isEmpty(v, k)) break;
      let m;
      if ((m = codeAt(v, k))) {
        k = m.next;
        tokens.push({ type: 'code', text: m.text });
      } else if ((m = fenceAt(v, k))) {
        k = m.next;
        tokens.push({ type: 'code', lang: m.lang, text: m.text });
      } else if ((m = headingAt(v, k))) {
        k = m.next;
        tokens.push({ type: 'heading', depth: m.depth, text: m.text });
      } else if (top && (m = tableAt(v, k, false))) {
        k = m.next;
        tokens.push({ type: 'table', header: m.header, align: m.align, rows: m.rows });
      } else if (isHrLine(root, st[k], le[k])) {
        k = afterNewlines(v, k);
        tokens.push(HR_TOKEN);
      } else if ((m = blockquoteAt(v, k)) !== -1) {
        tokens.push({ type: 'blockquote_start' });
        stripQuotes(root, k, m);
        // A blockquote keeps the current "top level" state.
        job.k = m + 1;
        work.push(job, BLOCKQUOTE_END, newView(root, k, m, m < last, top));
        nested = true;
      } else if ((m = listAt(v, k))) {
        const ordered = m.bull.length > 1;
        tokens.push({ type: 'list_start', ordered, start: ordered ? +m.bull : '' });
        const items = listItems(v, k, m);
        job.k = m.last + 1;
        work.push(job, LIST_END, items);
        nested = true;
      } else if ((m = htmlAt(v, k))) {
        // With `sanitize`, block HTML became a paragraph.
        k = m.next;
        tokens.push({ type: 'paragraph', text: m.text });
      } else if (top && (m = defAt(v, k))) {
        k = m.next;
        defineLink(links, m.label, { href: m.href, title: m.title });
      } else if (top && (m = tableAt(v, k, true))) {
        k = m.next;
        tokens.push({ type: 'table', header: m.header, align: m.align, rows: m.rows });
      } else if (k < last && (m = underlineAt(v, k + 1)) !== null) {
        tokens.push({ type: 'heading', depth: m === '=' ? 1 : 2, text: cut(root, st[k], le[k]) });
        k = afterNewlines(v, k + 1);
      } else {
        // A paragraph (at the top level) or one line of text ends before the
        // newline that follows it.
        const y = top ? paragraphAt(v, k, true) : -1;
        tokens.push(y === -1 ? { type: 'text', text: cut(root, st[k], le[k]) } : { type: 'paragraph', text: viewSlice(v, st[k], le[y]) });
        const end = y === -1 ? k : y;
        if (end < last) newlines = 1;
        k = end + 1;
      }
    }
  }
  return tokens;
};

// ---------------------------------------------------------------------------
// Parser
//
// marked 0.3's parser turned the tokens into HTML, recursing at each start
// token; here each open blockquote, list and list item is a frame on a
// stack.

const parseBlocks = (tokens, doc) => {
  const stack = [];
  let frame = { type: 'root', html: '' };
  const inlineHtml = text => renderInline(text, doc, false);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    switch (token.type) {
      case 'blockquote_start':
      case 'list_start':
      case 'list_item_start':
      case 'loose_item_start':
        stack.push(frame);
        frame = { type: token.type, token, html: '' };
        break;
      case 'blockquote_end':
      case 'list_end':
      case 'list_item_end': {
        let html;
        if (token.type === 'blockquote_end') {
          html = `<blockquote>\n${frame.html}</blockquote>\n`;
        } else if (token.type === 'list_end') {
          const { ordered, start } = frame.token;
          const tag = ordered ? 'ol' : 'ul';
          html = `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>\n${frame.html}</${tag}>\n`;
        } else {
          html = `<li>${frame.html}</li>\n`;
        }
        frame = stack.pop();
        frame.html += html;
        break;
      }
      case 'space':
        break;
      case 'hr':
        frame.html += '<hr>\n';
        break;
      case 'heading': {
        const html = inlineHtml(token.text);
        const id = unescapeHtml(renderInline(token.text, doc, true)).toLowerCase().replace(/[^\w]+/g, '-');
        frame.html += `<h${token.depth} id="${id}">${html}</h${token.depth}>\n`;
        break;
      }
      case 'code': {
        const code = escapeHtml(token.text, true);
        frame.html += token.lang
          ? `<pre><code class="lang-${escapeHtml(token.lang, true)}">${code}\n</code></pre>\n`
          : `<pre><code>${code}\n</code></pre>`;
        break;
      }
      case 'table': {
        const row = (cells, type) => '<tr>\n' + cells.map((cell, j) => {
          const align = token.align[j];
          const open = align ? `<${type} style="text-align:${align}">` : `<${type}>`;
          return `${open}${inlineHtml(cell)}</${type}>\n`;
        }).join('') + '</tr>\n';
        const header = row(token.header, 'th');
        const body = token.rows.map(cells => row(cells, 'td')).join('');
        frame.html += `<table>\n<thead>\n${header}</thead>\n<tbody>\n${body}</tbody>\n</table>\n`;
        break;
      }
      case 'paragraph':
        frame.html += `<p>${inlineHtml(token.text)}</p>\n`;
        break;
      case 'text': {
        // Consecutive lines of text are one block. Directly inside a tight
        // list item they are rendered inline, elsewhere as a paragraph.
        let text = token.text;
        while (i + 1 < tokens.length && tokens[i + 1].type === 'text') text += '\n' + tokens[++i].text;
        frame.html += frame.type === 'list_item_start' ? inlineHtml(text) : `<p>${inlineHtml(text)}</p>\n`;
        break;
      }
      default:
        throw new Error(`Unknown token ${token.type}`);
    }
  }
  return frame.html;
};

const preprocess = src => src
  .replace(/\r\n|\r/g, '\n')
  .replace(/\t/g, '    ')
  .replace(/\u00a0/g, ' ')
  .replace(/\u2424/g, '\n');

// The HTML marked 0.3.19 produced with `{ sanitize: true }` (emails in
// autolinks not obfuscated), apart from the differences listed in
// docs/decisions/markdown-rendering.md.
export function parseMarkdown(body) {
  if (typeof body !== 'string') {
    throw new Error('parseMarkdown(): body must be a string');
  }
  const links = new Map();
  const tokens = lexBlocks(preprocess(body), links);
  return parseBlocks(tokens, newDoc(links));
}

// ---------------------------------------------------------------------------
// The browsers' nesting limit
//
// Browsers keep at most 512 elements open while parsing HTML. The article
// body is parsed as a fragment (innerHTML on a <div>), where only <html> is
// open before it, as the app did with marked's HTML. An element that starts
// while 512 are open below <html> goes into the parent of the current element
// instead; text still goes into the current element. So the DOM is never more
// than 512 levels deep (513 for <br>, <hr> and <img> in Chromium, see
// parserRule), but the parser still walks its list of open elements at each
// new block. On HTML nested 100,000 levels deep that work grows with the
// square of the depth (about 17 s for 50,000 nested quotes in Chromium).
//
// When the HTML is nested deeper than that, buildTree arranges it the way the
// parser does and appendTree builds those elements directly, without the
// parser. nestForBrowsers writes the same tree out as HTML. Only the parser
// steps that this module's HTML can trigger are reproduced (the limit, and
// the adoption of nested <a> elements, which link text inside link text
// produces); on anything else the browser parses the HTML itself.
const MAX_OPEN = 511; // open elements below <html>
const VOID = new Set(['br', 'hr', 'img']);
const FORMATTING = new Set(['a', 'em', 'strong', 'code']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
// The parser's "special" elements and scope boundaries, among the ones this
// module writes.
const SPECIAL = new Set([...HEADINGS, 'blockquote', 'br', 'hr', 'img', 'li', 'ol', 'p', 'pre', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);
const SCOPE_END = new Set(['table', 'td', 'th']);
const TABLE_TEXT = new Set(['table', 'thead', 'tbody', 'tr']);
const PARENT_OF = { li: ['ul', 'ol'], thead: ['table'], tbody: ['table'], tr: ['thead', 'tbody'], th: ['tr'], td: ['tr'] };
const MARKER = null;
// The start tag without attributes and the end tag of each element this
// module writes.
const OPEN = new Map([...SPECIAL, ...FORMATTING, 'del'].map(name => [name, `<${name}>`]));
const CLOSE = new Map([...OPEN.keys()].map(name => [name, `</${name}>`]));

// The name of the tag whose `<` (or `</`) ends at i.
const tagName = (html, i) => {
  let k = i;
  for (let c = html.charCodeAt(k); (c >= 97 && c <= 122) || (c >= 48 && c <= 57); c = html.charCodeAt(++k));
  return html.slice(i, k);
};
const maxDepth = html => {
  let depth = 0;
  let max = 0;
  for (let i = html.indexOf('<'); i !== -1; i = html.indexOf('<', i + 1)) {
    if (html.charCodeAt(i + 1) === 47) {
      depth--;
    } else {
      if (!VOID.has(tagName(html, i + 1))) depth++;
      if (depth + 1 > max) max = depth + 1;
    }
  }
  return max;
};

const buildTree = (html, voidExtra) => {
  const root = { name: '', raw: '', kids: [], parent: null };
  const stack = [];
  const list = [];
  // Positions in `stack` of open <p> elements and of scope boundaries, so
  // that "is a <p> open in button scope" takes constant time.
  const ps = [];
  const ends = [];
  const top = () => stack[stack.length - 1] || root;
  const push = node => {
    if (node.name === 'p') ps.push(stack.length);
    if (SCOPE_END.has(node.name)) ends.push(stack.length);
    node.open = true;
    stack.push(node);
  };
  const pop = () => {
    const node = stack.pop();
    node.open = false;
    if (ps[ps.length - 1] === stack.length) ps.pop();
    if (ends[ends.length - 1] === stack.length) ends.pop();
    return node;
  };
  const pInScope = () => ps.length > 0 && (ends.length === 0 || ps[ps.length - 1] > ends[ends.length - 1]);
  const insert = node => {
    const limit = VOID.has(node.name) ? MAX_OPEN + voidExtra : MAX_OPEN;
    const parent = stack.length > limit ? top().parent : top();
    node.parent = parent;
    if (parent.kids) parent.kids.push(node); else parent.kids = [node];
  };
  const reconstruct = () => {
    let i = list.length;
    if (i === 0 || list[i - 1] === MARKER || list[i - 1].open) return;
    i--;
    while (i > 0 && list[i - 1] !== MARKER && !list[i - 1].open) i--;
    for (; i < list.length; i++) {
      const copy = { name: list[i].name, raw: list[i].raw, kids: null, parent: null, open: false };
      insert(copy);
      push(copy);
      list[i] = copy;
    }
  };
  const addFormatting = node => {
    let same = 0;
    let first = -1;
    for (let i = list.length - 1; i >= 0 && list[i] !== MARKER; i--) {
      if (list[i].raw === node.raw) {
        same++;
        first = i;
      }
    }
    if (same >= 3) list.splice(first, 1);
    list.push(node);
  };
  // End tags other than those of formatting and block elements.
  const otherEnd = name => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        while (stack.length > i) pop();
        return true;
      }
      if (SPECIAL.has(stack[i].name)) return true;
    }
    return true;
  };
  // The adoption agency algorithm, for the case where no special element is
  // open inside the formatting element; false for the other case.
  const adopt = name => {
    const cur = stack[stack.length - 1];
    if (cur && cur.name === name && !list.includes(cur)) {
      pop();
      return true;
    }
    let f = list.length - 1;
    while (f >= 0 && list[f] !== MARKER && list[f].name !== name) f--;
    if (f < 0 || list[f] === MARKER) return otherEnd(name);
    const el = list[f];
    if (!el.open) {
      list.splice(f, 1);
      return true;
    }
    let s = stack.length - 1;
    for (; stack[s] !== el; s--) if (SCOPE_END.has(stack[s].name)) return true;
    for (let j = s + 1; j < stack.length; j++) if (SPECIAL.has(stack[j].name)) return false;
    while (stack.length > s) pop();
    list.splice(f, 1);
    return true;
  };
  const start = (name, raw) => {
    const node = { name, raw, kids: null, parent: null, open: false };
    if (name === 'a') {
      let f = list.length - 1;
      while (f >= 0 && list[f] !== MARKER && list[f].name !== 'a') f--;
      if (f >= 0 && list[f] !== MARKER) {
        const old = list[f];
        if (!adopt('a') || old.open) return false;
        const k = list.indexOf(old);
        if (k !== -1) list.splice(k, 1);
      }
    }
    if (FORMATTING.has(name) || name === 'del' || name === 'br' || name === 'img') {
      reconstruct();
    } else {
      // Blocks: this module never starts one inside a <p> or a heading, or a
      // list item or table part anywhere but in its parent.
      if (pInScope() || HEADINGS.has(top().name)) return false;
      if (PARENT_OF[name] && !PARENT_OF[name].includes(top().name)) return false;
    }
    insert(node);
    if (VOID.has(name)) return true;
    push(node);
    if (FORMATTING.has(name)) addFormatting(node);
    if (name === 'td' || name === 'th') list.push(MARKER);
    return true;
  };
  const end = name => {
    if (FORMATTING.has(name)) return adopt(name);
    if (name === 'del') return otherEnd(name);
    if (top().name !== name) return false;
    pop();
    if (name === 'td' || name === 'th') {
      while (list.length && list.pop() !== MARKER);
    }
    return true;
  };
  const textAt = (t) => {
    if (TABLE_TEXT.has(top().name)) {
      if (/[^ \n]/.test(t)) return false;
    } else {
      reconstruct();
    }
    const node = top();
    if (node.kids) node.kids.push(t); else node.kids = [t];
    return true;
  };
  for (let i = 0; i < html.length;) {
    let ok;
    if (html.charCodeAt(i) === 60) {
      const j = html.indexOf('>', i);
      const closing = html.charCodeAt(i + 1) === 47;
      const name = tagName(html, closing ? i + 2 : i + 1);
      if (j === -1 || !CLOSE.has(name)) return null;
      ok = closing ? end(name) : start(name, j === i + name.length + 1 ? OPEN.get(name) : html.slice(i, j + 1));
      i = j + 1;
    } else {
      let j = html.indexOf('<', i);
      if (j === -1) j = html.length;
      ok = textAt(html.slice(i, j));
      i = j;
    }
    if (!ok) return null;
  }
  return stack.length ? null : root;
};

const writeTree = root => {
  let out = '';
  const work = [];
  for (let i = root.kids.length - 1; i >= 0; i--) work.push(root.kids[i]);
  while (work.length) {
    const n = work.pop();
    if (typeof n === 'string') {
      out += n;
    } else {
      out += n.raw;
      if (!VOID.has(n.name)) {
        work.push(CLOSE.get(n.name));
        if (n.kids) for (let i = n.kids.length - 1; i >= 0; i--) work.push(n.kids[i]);
      }
    }
  }
  return out;
};

export function nestForBrowsers(html, voidExtra = 0) {
  if (maxDepth(html) <= MAX_OPEN + 1) return html;
  const root = buildTree(html, voidExtra);
  return root ? writeTree(root) : html;
}

// Chromium lets <br>, <hr> and <img> start one level deeper than other
// elements (while 512 are open below <html>); Firefox does not. Which rule
// this browser follows is read once from a small probe: 0 for Firefox's, 1
// for Chromium's, null for a parser that does neither (jsdom has no limit),
// where HTML is left for the parser to arrange.
let detectedRule;
const parserRule = () => {
  if (detectedRule === undefined) {
    const div = document.implementation.createHTMLDocument('').createElement('div');
    div.innerHTML = '<div>'.repeat(MAX_OPEN + 1) + '<br><span></span>';
    const depth = el => {
      let d = 0;
      for (let n = el; n && n !== div; n = n.parentNode) d++;
      return d;
    };
    const br = depth(div.querySelector('br'));
    const span = depth(div.querySelector('span'));
    detectedRule = span === MAX_OPEN + 1 && (br === span || br === span + 1) ? br - span : null;
  }
  return detectedRule;
};
// Builds the tree from buildTree as DOM nodes in el. Written out as HTML,
// that tree does not always parse back to itself: past the limit, table
// parts can end up where a parser would not put them (a <th> straight in a
// <thead>, say), and parsing again would rearrange them.
const appendTree = (el, root) => {
  const doc = el.ownerDocument;
  // A <template> parses a lone table part, and decodes entities in text.
  const tpl = doc.createElement('template');
  const make = n => {
    if (typeof n === 'string') {
      if (n.indexOf('&') === -1) return doc.createTextNode(n);
      tpl.innerHTML = n;
      return doc.createTextNode(tpl.content.textContent);
    }
    if (n.raw === OPEN.get(n.name)) return doc.createElement(n.name);
    tpl.innerHTML = n.raw;
    return tpl.content.firstChild;
  };
  const work = [[root, el]];
  while (work.length) {
    const [n, parent] = work.pop();
    if (!n.kids) continue;
    for (const kid of n.kids) {
      const node = make(kid);
      parent.appendChild(node);
      if (typeof kid !== 'string') work.push([kid, node]);
    }
  }
};
// The cleaned body as a fragment. Nothing is written out and parsed again:
// a second parse would arrange content nested past the browsers' limit
// differently from the old app, which parsed marked's HTML once, as
// innerHTML on a <div>.
const sanitizedFragment = (body, rule) => {
  const html = parseMarkdown(body);
  const depth = maxDepth(html);
  // DOMPurify parses a string as a whole document, where <html> and <body>
  // are open, one more than under a <div>. Up to this depth neither parse
  // reaches the limit, so both arrange the HTML the same way.
  if (depth <= MAX_OPEN) return DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true });
  // Deeper, the body is arranged as under a <div> first, in a document that
  // loads and runs nothing, and DOMPurify cleans a copy of that tree.
  const div = document.implementation.createHTMLDocument('').createElement('div');
  if (depth > MAX_OPEN + 1 && rule === undefined) rule = parserRule();
  const root = depth > MAX_OPEN + 1 && rule !== null ? buildTree(html, rule) : null;
  if (root) appendTree(div, root); else div.innerHTML = html;
  const copy = DOMPurify.sanitize(div, { RETURN_DOM_FRAGMENT: true }).firstChild;
  const fragment = copy.ownerDocument.createDocumentFragment();
  while (copy.firstChild) fragment.appendChild(copy.firstChild);
  return fragment;
};

// Replaces the children of el with the rendered body. `rule` overrides the
// detected nesting rule (see parserRule), for tests.
export function renderMarkdownInto(el, body, rule) {
  const fragment = sanitizedFragment(body, rule);
  el.textContent = '';
  el.appendChild(el.ownerDocument.adoptNode(fragment));
}

// The rendered body as HTML.
export default function renderMarkdown(body, rule) {
  const div = document.implementation.createHTMLDocument('').createElement('div');
  div.appendChild(div.ownerDocument.adoptNode(sanitizedFragment(body, rule)));
  return div.innerHTML;
}
