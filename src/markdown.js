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
const escapeHtml = (html, encode) => html
  .replace(encode ? /&/g : /&(?!#?\w+;)/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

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

// Rules work on a `loc`: the string being lexed (`s`) and a cache of indexes
// built for it (`memo`).
const newLoc = s => ({ s, pos: 0, memo: new Map() });
const memo = (loc, key, build) => {
  if (!loc.memo.has(key)) loc.memo.set(key, build(loc.s));
  return loc.memo.get(key);
};

// next[i] is the first index >= i where `test` holds, or s.length.
const nextWhere = test => s => {
  const next = new Int32Array(s.length + 1);
  next[s.length] = s.length;
  for (let i = s.length - 1; i >= 0; i--) next[i] = test(s, i) ? i : next[i + 1];
  return next;
};

const isSpace = c => c === ' ';
const isWs = c => c !== undefined && /\s/.test(c);
const skip = (s, i, test) => {
  while (i < s.length && test(s.charAt(i))) i++;
  return i;
};
const lineEnd = (s, i) => {
  const end = s.indexOf('\n', i);
  return end === -1 ? s.length : end;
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
// Block rules

const BLOCK_TAG = '(?!(?:a|em|strong|small|s|cite|q|dfn|abbr|data|time|code'
  + '|var|samp|kbd|sub|sup|i|b|u|mark|ruby|rt|rp|bdi|bdo'
  + '|span|br|wbr|ins|del|img)\\b)\\w+(?!:|[^\\w\\s@]*@)\\b';
const block = {
  code: /^( {4}[^\n]+\n*)+/,
  listStart: /^( *)((?:[*+-]|\d+\.)) [\s\S]/,
  item: /^( *)((?:[*+-]|\d+\.)) [^\n]*(?:\n(?!\1(?:[*+-]|\d+\.) )[^\n]*)*/gm,
  lheading: /^([^\n]+)\n *(=|-){2,} *(?:\n+|$)/,
  underline: /^ *[=-]{2,} *$/,
  tagStart: new RegExp('^<' + BLOCK_TAG),
  tagName: new RegExp(BLOCK_TAG, 'y'),
  text: /^[^\n]+/
};

// marked 0.3's rule, /^ {0,3}((?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})(?:\n+|$)/,
// backtracked across the whole line. It matches a line of at most three
// spaces, then only one of `-`, `_` or `*` (at least three of them) and
// spaces.
const isHrLine = (s, i = 0, end = s.length) => {
  let p = i;
  while (p < end && p - i < 3 && s.charAt(p) === ' ') p++;
  const c = s.charAt(p);
  if (p >= end || (c !== '-' && c !== '_' && c !== '*')) return false;
  let count = 0;
  for (; p < end; p++) {
    const d = s.charAt(p);
    if (d === c) count++;
    else if (d !== ' ') return false;
  }
  return count >= 3;
};

const lineAt = (s, i) => s.slice(i, lineEnd(s, i));

// marked 0.3's GFM fence:
//   /^ *(`{3,}|~{3,})[ .]*(\S+)? *\n([\s\S]*?)\n? *\1 *(?:\n+|$)/
const fenceAt = (loc, i) => {
  const { s } = loc;
  const lead = skip(s, i, isSpace);
  const ch = s.charAt(lead);
  if (ch !== '`' && ch !== '~') return null;
  const runEnd = skip(s, lead, c => c === ch);
  const L = runEnd - lead;
  if (L < 3) return null;
  const eol = s.indexOf('\n', runEnd);
  if (eol === -1) return null;
  const rest = s.slice(runEnd, eol);
  // The opening fence takes the whole run (rest of the line: [ .]*(\S+)? *),
  // or, failing that, fewer characters and the others start the language.
  const i1 = skip(rest, 0, c => c === ' ' || c === '.');
  const i2 = skip(rest, i1, c => !isWs(c));
  const wholeRun = skip(rest, i2, isSpace) === rest.length;
  const j2 = skip(rest, 0, c => !isWs(c));
  const partRun = skip(rest, j2, isSpace) === rest.length;
  const contentStart = eol + 1;
  const runs = memo(loc, 'fenceRuns' + ch, runsOf(ch, true));
  const first = firstRunFrom(runs, contentStart);
  const longest = runs.maxFrom[first];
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
  const j = firstLongRun(runs, contentStart, k);
  const close = runs.starts[j] + runs.lens[j] - k;
  let q = close;
  while (q > contentStart && s.charAt(q - 1) === ' ') q--;
  if (q > contentStart && s.charAt(q - 1) === '\n') q--;
  let end = skip(s, close + k, isSpace);
  end = skip(s, end, c => c === '\n');
  return { raw: s.slice(i, end), lang, text: s.slice(contentStart, q) };
};

// The lookahead marked 0.3's paragraphs (`gfm` adds fences and lists) used
// to decide that the line at `i` starts something else.
const startsBlock = (loc, i, gfm) => {
  const { s } = loc;
  const line = lineAt(s, i);
  if (!line) return true;
  if (isHrLine(line) || /^ *#[^\n]/.test(line) || /^ {0,3}>/.test(line) || block.tagStart.test(line)) {
    return true;
  }
  const next = lineEnd(s, i);
  if (next < s.length && block.underline.test(lineAt(s, next + 1))) return true;
  return gfm && (block.listStart.test(s.slice(i, i + line.length + 2)) || fenceAt(loc, i) !== null);
};

// marked 0.3's paragraph: the first line, then each following line until one
// starts something else. It needs two characters in all.
const paragraphAt = (loc, i, gfm) => {
  const { s } = loc;
  let end = lineEnd(s, i);
  while (end < s.length && !startsBlock(loc, end + 1, gfm)) end = lineEnd(s, end + 1);
  return end - i >= 2 && s.charAt(i) !== '\n' ? s.slice(i, end) : null;
};

// marked 0.3's block HTML:
//   comment: <!--[\s\S]*?--> *(?:\n|\s*$)
//   closed:  <(tag)[\s\S]+?<\/\1> *(?:\n{2,}|\s*$)
//   closing: <tag(?:"[^"]*"|'[^']*'|\s[^'"\/>\s]*)*?\/?> *(?:\n{2,}|\s*$)
const blankOrEnd = (loc, i, single) => {
  const { s } = loc;
  const j = skip(s, i, isSpace);
  if (single ? s.charAt(j) === '\n' : s.startsWith('\n\n', j)) {
    return single ? j + 1 : skip(s, j, c => c === '\n');
  }
  return restIsWs(loc, j) ? s.length : -1;
};
const htmlAt = (loc, i) => {
  const { s } = loc;
  const lead = skip(s, i, isSpace);
  if (s.charAt(lead) !== '<') return null;
  if (s.startsWith('<!--', lead)) {
    const closes = memo(loc, 'blockCommentEnds', s => commentEnds(s).filter(j => blankOrEnd(loc, j + 3, true) !== -1));
    const j = firstAtLeast(closes, lead + 4);
    return j === undefined ? null : s.slice(i, blankOrEnd(loc, j + 3, true));
  }
  block.tagName.lastIndex = lead + 1;
  const tag = block.tagName.exec(s);
  if (!tag) return null;
  const closers = memo(loc, 'closers', s => {
    const byName = new Map();
    for (const m of s.matchAll(/<\/(\w+)>/g)) {
      const end = blankOrEnd(loc, m.index + m[0].length, false);
      if (end === -1) continue;
      if (!byName.has(m[1])) byName.set(m[1], []);
      byName.get(m[1]).push([m.index, end]);
    }
    return byName;
  });
  const after = lead + 1 + tag[0].length;
  const closed = firstAtLeast(closers.get(tag[0]) || [], after + 1, ([at]) => at);
  if (closed) return s.slice(i, closed[1]);
  const quote = memo(loc, 'quotes', s => ({ '"': nextWhere((s, j) => s[j] === '"')(s), "'": nextWhere((s, j) => s[j] === "'")(s) }));
  let j = after;
  for (;;) {
    const end = s.charAt(j) === '/' ? j + 1 : j;
    if (s.charAt(end) === '>') {
      const done = blankOrEnd(loc, end + 1, false);
      if (done !== -1) return s.slice(i, done);
    }
    const c = s.charAt(j);
    if (c === '"' || c === "'") {
      const close = quote[c][j + 1];
      if (close >= s.length) return null;
      j = close + 1;
    } else if (isWs(c)) {
      j = skip(s, j + 1, d => !isWs(d) && d !== '"' && d !== "'" && d !== '/' && d !== '>');
    } else {
      return null;
    }
  }
};

// marked 0.3's link definition:
//   / {0,3}\[(label)\]: *\n? *<?([^\s>]+)>?(?:(?: +\n? *| *\n *)(title))? *(?:\n+|$)/
//   label: (?:\\[\[\]]|[^\[\]])+
//   title: "(?:\\"|[^"]|"[^"\n]*")*"|'\n?(?:[^'\n]+\n?)*'|\([^()]*\)
// Its nested quantifiers backtrack exponentially (GHSA-rrrm-qjm4-v8hf). The
// functions below find the same match: they try the same label ends and
// title ends in the same order, using indexes instead of backtracking.

// ` *(?:\n+|$)` at i: where it ends, or -1.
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
  const nextQuote = nextWhere((s, j) => s[j] === '"')(s);
  const nextNl = nextWhere((s, j) => s[j] === '\n')(s);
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

// The title starting at p (on its opening character): where it ends, or -1.
const titleEnd = (loc, p) => {
  const { s } = loc;
  const open = s.charAt(p);
  if (open === '"') {
    return memo(loc, 'dqTitle', dqTitleEnds)[p + 1];
  }
  if (open === "'") {
    // No `'` inside, and no blank line.
    const q = memo(loc, 'singleQuote', nextWhere((s, j) => s[j] === "'"))[p + 1];
    const blank = memo(loc, 'blankLine', nextWhere((s, j) => s[j] === '\n' && s[j + 1] === '\n'))[p + 1];
    return q < s.length && blank + 1 >= q && lineRestEnd(s, q + 1) !== -1 ? q + 1 : -1;
  }
  if (open === '(') {
    const q = memo(loc, 'paren', nextWhere((s, i) => s[i] === ')'))[p + 1];
    const o = memo(loc, 'openParen', nextWhere((s, i) => s[i] === '('))[p + 1];
    return q < s.length && o > q && lineRestEnd(s, q + 1) !== -1 ? q + 1 : -1;
  }
  return -1;
};

// Everything after `]:` at q: the URL, an optional title and the line end.
const defRestAt = (loc, q) => memo(loc, 'defRest' + q, s => {
  let h = skip(s, q, isSpace);
  if (s.charAt(h) === '\n') h = skip(s, h + 1, isSpace);
  const c = s.charAt(h);
  if (h >= s.length || isWs(c) || c === '>') return null;
  const urlEnd = memo(loc, 'urlEnd', nextWhere((s, j) => isWs(s[j]) || s[j] === '>'));
  const hs = c === '<' && h + 1 < s.length && !isWs(s.charAt(h + 1)) && s.charAt(h + 1) !== '>' ? h + 1 : h;
  const he = urlEnd[hs];
  const href = s.slice(hs, he);
  const t = s.charAt(he) === '>' ? he + 1 : he;
  let p = skip(s, t, isSpace);
  if (s.charAt(p) === '\n') p = skip(s, p + 1, isSpace);
  if (p > t) {
    const e = titleEnd(loc, p);
    if (e !== -1) return { end: lineRestEnd(s, e), href, title: s.slice(p + 1, e - 1) };
  }
  const end = lineRestEnd(s, t);
  return end === -1 ? null : { end, href, title: undefined };
});

const defAt = (loc, i) => memo(loc, 'def' + i, s => {
  let p = i;
  while (p < i + 3 && s.charAt(p) === ' ') p++;
  if (s.charAt(p) !== '[') return null;
  const start = p + 1;
  // The label runs to the first bracket without a backslash before it. A
  // `\]` before that can also end it; longer labels are tried first.
  const stop = memo(loc, 'labelStop', nextWhere((s, j) => (s[j] === '[' || s[j] === ']') && s[j - 1] !== '\\'))[start];
  const ends = [];
  if (stop < s.length && s.charAt(stop) === ']' && stop > start) ends.push(stop);
  const escaped = memo(loc, 'escapedCloses', s => {
    const at = [];
    for (let j = s.indexOf('\\]:'); j !== -1; j = s.indexOf('\\]:', j + 1)) at.push(j + 1);
    return at;
  });
  let lo = 0;
  let hi = escaped.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (escaped[mid] < stop) lo = mid + 1; else hi = mid;
  }
  for (let k = lo - 1; k >= 0 && escaped[k] - 1 >= start; k--) ends.push(escaped[k]);
  for (const e of ends) {
    if (s.charAt(e + 1) !== ':') continue;
    const rest = defRestAt(loc, e + 2);
    if (rest) return { raw: s.slice(i, rest.end), label: s.slice(start, e), href: rest.href, title: rest.title };
  }
  return null;
});
// marked 0.3's list:
//   /^( *)(bull) [\s\S]+?(?:hr|def|\n{2,}(?! )(?!\1bull )\n*|\s*$)/
// It ends at the first run of newlines followed by a rule or a link
// definition, or by a line that does not continue the list, or where only
// whitespace is left.
const listAt = (loc, i) => {
  const { s } = loc;
  const cap = block.listStart.exec(s.slice(i, lineEnd(s, i) + 2));
  if (!cap) return null;
  const indent = cap[1];
  const bullet = new RegExp('^' + indent + '(?:[*+-]|\\d+\\.) ');
  let at = i + cap[0].length - 1;
  for (;;) {
    let ws = at;
    while (ws < s.length && isWs(s.charAt(ws)) && s.charAt(ws) !== '\n') ws++;
    if (restIsWs(loc, at + 1) && at + 1 > i + cap[0].length - 1) {
      const first = skip(s, i + cap[0].length - 1, c => !isWs(c));
      return { raw: s.slice(i), bull: cap[2], start: Math.max(first, at) };
    }
    const nl = s.indexOf('\n', at + 1);
    if (nl === -1) return { raw: s.slice(i), bull: cap[2] };
    const end = skip(s, nl, c => c === '\n');
    const count = end - nl;
    const line = lineAt(s, end);
    const hr = (line.startsWith(indent) && isHrLine(line, indent.length) && /^[-_*]/.test(line.slice(indent.length)))
      || (/^[-_*]/.test(line) && isHrLine(line));
    const def = defAt(loc, end) !== null;
    const blank = count >= 3 || (count === 2 && s.charAt(end) !== ' ' && !bullet.test(line));
    if (end === s.length || restIsWs(loc, nl)) {
      return { raw: s.slice(i, restIsWs(loc, nl) ? s.length : end), bull: cap[2] };
    }
    if (hr || def || blank) return { raw: s.slice(i, end), bull: cap[2] };
    at = end;
  }
};

// marked 0.3's blockquote: /^( {0,3}> ?(paragraph|[^\n]*)(?:\n|$))+/, where
// the paragraph carries on over lines without `>`.
const blockquoteAt = (loc, i) => {
  const { s } = loc;
  let j = i;
  while (j < s.length) {
    const m = /^ {0,3}> ?/.exec(s.slice(j, j + 5));
    if (!m) break;
    const start = j + m[0].length;
    const para = paragraphAt(loc, start, false);
    j = start + (para ? para.length : lineEnd(s, start) - start);
    if (j < s.length) j++;
  }
  return j > i ? s.slice(i, j) : null;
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
// blockquotes and lists) and with them (tried after link definitions).
const tableAt = (loc, i, withPipes) => {
  const { s } = loc;
  const l1End = lineEnd(s, i);
  if (l1End >= s.length) return null;
  const l1 = s.slice(i, l1End);
  const l2End = lineEnd(s, l1End + 1);
  if (l2End >= s.length) return null;
  const l2 = s.slice(l1End + 1, l2End);
  let header;
  let align;
  let piped;
  const lead1 = skip(l1, 0, isSpace);
  const lead2 = skip(l2, 0, isSpace);
  if (!withPipes && lead1 < l1.length && l1.indexOf('|', lead1) !== -1 && /^ *[-:]+ *\|[-| :]*$/.test(l2)) {
    piped = false;
    header = l1.slice(lead1);
    align = l2.slice(lead2);
  } else if (withPipes && l1.charAt(lead1) === '|' && l1.length > lead1 + 1 && l2.charAt(lead2) === '|' && /^ *[-:][-| :]*$/.test(l2.slice(lead2 + 1))) {
    piped = true;
    header = l1.slice(lead1 + 1);
    align = l2.slice(lead2 + 1);
  } else {
    return null;
  }
  const rowsStart = l2End + 1;
  let j = rowsStart;
  while (j < s.length) {
    const row = lineAt(s, j);
    if (piped ? !/^ *\|/.test(row) : row.indexOf('|') === -1) break;
    j += row.length;
    if (j < s.length) j++;
  }
  // The rows block is cleaned as one string first, as marked 0.3 did, so a
  // header-only table still gets one empty body row.
  let body = s.slice(rowsStart, j);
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
  const end = skip(s, j, c => c === '\n');
  return {
    raw: s.slice(i, end),
    header: splitCells(stripPipes(header)),
    align: splitCells(stripAlign(align)).map(a =>
      /^ *-+: *$/.test(a) ? 'right'
        : /^ *:-+: *$/.test(a) ? 'center'
          : /^ *:-+ *$/.test(a) ? 'left'
            : null),
    rows: rows.map(row => splitCells(piped ? stripRowPipes(row) : row))
  };
};

// marked 0.3's GFM heading: /^ *(#{1,6}) +([^\n]+?) *#* *(?:\n+|$)/
const headingAt = (s, i) => {
  const lead = skip(s, i, isSpace);
  const hashes = skip(s, lead, c => c === '#') - lead;
  if (hashes < 1 || hashes > 6) return null;
  const eol = lineEnd(s, i);
  const afterHashes = lead + hashes;
  let start = skip(s, afterHashes, isSpace);
  if (start === afterHashes) return null;
  if (start === eol) start = eol - 1;
  if (start === afterHashes) return null;
  let e = eol;
  while (e > start && s.charAt(e - 1) === ' ') e--;
  while (e > start && s.charAt(e - 1) === '#') e--;
  while (e > start && s.charAt(e - 1) === ' ') e--;
  const end = skip(s, eol, c => c === '\n');
  return { raw: s.slice(i, end), depth: hashes, text: s.slice(start, Math.max(e, start + 1)) };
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

// Frames render a substring of the text being rendered (the root). Indexes
// that nested frames would otherwise rebuild level after level are built once
// on the root, and each frame knows where its substring starts in it.
const rootMemo = (loc, key, build) => memo(loc.root, key, build);

// Runs of email characters that end in `@`: for each position, the `@` its
// run reaches (or -1) and, if a valid domain follows, where that ends.
// marked 0.3 stopped plain text at such a run and then went through it one
// character at a time, so `_` in it could still start emphasis.
const emails = s => {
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
  const a = rootMemo(loc, 'emails', emails).at[loc.base + p];
  return a !== -1 && a < loc.base + loc.s.length ? a - loc.base : -1;
};

// Where a valid domain after the `@` at frame position `a` ends, or -1. The
// root's answer holds unless the domain scan would reach the frame's end.
const domainEndAt = (loc, a) => {
  const ra = loc.base + a;
  const scanEnd = rootMemo(loc, 'domainScan', nextWhere((s, j) => !DOMAIN_SCAN_CHAR.test(s[j])))[ra + 1];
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
  const stop = info.next[base + pos + 1];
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
  '*': nextWhere((s, i) => s[i] === '*' && s[i + 1] === '*' && s[i + 2] !== '*'),
  '_': nextWhere((s, i) => s[i] === '_' && s[i + 1] === '_' && s[i + 2] !== '_'),
  '~': nextWhere((s, i) => s[i] === '~' && s[i + 1] === '~' && !isWs(s[i - 1]))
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
  const found = rootMemo(loc, 'closer' + ch, closerIndex[ch])[base + from] - base;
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
  const nextOpen = nextWhere((s, j) => s[j] === '[')(s);
  const nextClose = nextWhere((s, j) => s[j] === ']')(s);
  const nextParen = kind === 'link' ? nextWhere((s, j) => s[j] === ')')(s) : null;
  const firstEnd = new Int32Array(n + 2).fill(-1);
  const stops = i => {
    if (kind === 'link') return s.charAt(i + 1) === '(' && nextParen[i + 2] < n;
    if (kind === 'reflink') {
      const k = skip(s, i + 1, isWs);
      return s.charAt(k) === '[' && nextClose[k + 1] < n;
    }
    return true;
  };
  for (let i = n - 1; i >= 0; i--) {
    const c = s.charAt(i);
    let r = -1;
    if (c === '[') {
      const j = Math.min(nextOpen[i + 1], nextClose[i + 1]);
      if (j < n && s.charAt(j) === ']') r = firstEnd[j + 1];
    } else if (c === '\\' && (s.charAt(i + 1) === '[' || s.charAt(i + 1) === ']')) {
      r = firstEnd[i + 2];
      if (r === -1) r = firstEnd[i + 1];
    } else if (c !== ']') {
      r = firstEnd[i + 1];
    } else {
      if (kind !== 'nolink' && nextClose[i + 1] < nextOpen[i + 1]) r = firstEnd[i + 1];
      if (r === -1 && stops(i)) r = i;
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
const linkAt = (loc) => {
  const { s, pos } = loc;
  const close = bracketEnd(loc, 'link');
  if (close === -1) return null;
  const p = close + 2;
  const c0 = memo(loc, 'paren', nextWhere((s, i) => s[i] === ')'))[p];
  const titleClose = memo(loc, 'titleClose', s => {
    const next = new Int32Array(s.length + 1);
    next[s.length] = s.length;
    let nextNonWs = '';
    for (let i = s.length - 1; i >= 0; i--) {
      const c = s[i];
      next[i] = (c === '"' || c === "'") && nextNonWs === ')' ? i : next[i + 1];
      if (!isWs(c)) nextNonWs = c;
    }
    return next;
  });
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
      const q = titleClose[x2 + 1];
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
  const quote = memo(loc, 'quotes', s => ({ '"': nextWhere((s, j) => s[j] === '"')(s), "'": nextWhere((s, j) => s[j] === "'")(s) }));
  let j = pos + m[0].length;
  for (;;) {
    if (s.charAt(j) === '>') return s.slice(pos, j + 1);
    if (s.charAt(j) === '/' && s.charAt(j + 1) === '>') return s.slice(pos, j + 2);
    const c = s.charAt(j);
    if (c === '"' || c === "'") {
      const close = quote[c][j + 1];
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
  // URL in `src`. Such images now render as their alt text.
  image(href, title, text) {
    const prot = protocolOf(href);
    if (prot !== null && /^(?:javascript|vbscript):/.test(prot)) return text;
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
  const root = { s: src, pos: 0, memo: new Map(), base: 0 };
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
      frame = { loc: { s: step.inner, pos: 0, memo: new Map(), root, base }, html: '', close: step.close };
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

// `/^ +$/gm` is removed from every string the lexer starts on.
const blockLoc = text => newLoc(text.replace(/^ +$/gm, ''));

const listItems = (raw) => {
  const items = raw.match(block.item);
  let next = false;
  return items.map((rawItem, i) => {
    let space = rawItem.length;
    let item = rawItem.replace(/^ *([*+-]|\d+\.) +/, '');
    if (~item.indexOf('\n ')) {
      space -= item.length;
      item = item.replace(new RegExp('^ {1,' + space + '}', 'gm'), '');
    }
    let loose = next || /\n\n(?!\s*$)/.test(item);
    if (i !== items.length - 1) {
      next = item.charAt(item.length - 1) === '\n';
      if (!loose) loose = next;
    }
    return { loose, text: item };
  });
};

const lexBlocks = (src, links) => {
  const tokens = [];
  const work = [{ loc: blockLoc(src), top: true }];
  while (work.length) {
    const job = work.pop();
    if (job.token) {
      tokens.push(job.token);
      continue;
    }
    const { loc, top } = job;
    const { s } = loc;
    let i = loc.pos;
    let nestedWork = null;
    while (i < s.length && !nestedWork) {
      // newline
      const afterNl = skip(s, i, c => c === '\n');
      if (afterNl - i > 1) tokens.push({ type: 'space' });
      i = afterNl;
      if (i >= s.length) break;
      const rest = s.slice(i);
      let cap;
      let m;
      if ((cap = block.code.exec(rest))) {
        i += cap[0].length;
        tokens.push({ type: 'code', text: cap[0].replace(/^ {4}/gm, '').replace(/\n+$/, '') });
      } else if ((m = fenceAt(loc, i))) {
        i += m.raw.length;
        tokens.push({ type: 'code', lang: m.lang, text: m.text });
      } else if ((m = headingAt(s, i))) {
        i += m.raw.length;
        tokens.push({ type: 'heading', depth: m.depth, text: m.text });
      } else if (top && (m = tableAt(loc, i, false))) {
        i += m.raw.length;
        tokens.push({ type: 'table', header: m.header, align: m.align, rows: m.rows });
      } else if (isHrLine(s, i, lineEnd(s, i))) {
        i = skip(s, lineEnd(s, i), c => c === '\n');
        tokens.push({ type: 'hr' });
      } else if ((m = blockquoteAt(loc, i))) {
        i += m.length;
        tokens.push({ type: 'blockquote_start' });
        // A blockquote keeps the current "top level" state.
        nestedWork = [{ token: { type: 'blockquote_end' } }, { loc: blockLoc(m.replace(/^ *> ?/gm, '')), top }];
      } else if ((m = listAt(loc, i))) {
        i += m.raw.length;
        const ordered = m.bull.length > 1;
        tokens.push({ type: 'list_start', ordered, start: ordered ? +m.bull : '' });
        nestedWork = [{ token: { type: 'list_end' } }];
        for (const item of listItems(m.raw).reverse()) {
          nestedWork.push(
            { token: { type: 'list_item_end' } },
            { loc: blockLoc(item.text), top: false },
            { token: { type: item.loose ? 'loose_item_start' : 'list_item_start' } }
          );
        }
      } else if ((m = htmlAt(loc, i))) {
        // With `sanitize`, block HTML became a paragraph.
        i += m.length;
        tokens.push({ type: 'paragraph', text: m });
      } else if (top && (m = defAt(loc, i))) {
        i += m.raw.length;
        defineLink(links, m.label, { href: m.href, title: m.title });
      } else if (top && (m = tableAt(loc, i, true))) {
        i += m.raw.length;
        tokens.push({ type: 'table', header: m.header, align: m.align, rows: m.rows });
      } else if ((cap = block.lheading.exec(rest))) {
        i += cap[0].length;
        tokens.push({ type: 'heading', depth: cap[2] === '=' ? 1 : 2, text: cap[1] });
      } else if (top && (m = paragraphAt(loc, i, true))) {
        i += m.length;
        tokens.push({ type: 'paragraph', text: m });
      } else {
        cap = block.text.exec(rest);
        i += cap[0].length;
        tokens.push({ type: 'text', text: cap[0] });
      }
    }
    if (nestedWork) {
      loc.pos = i;
      work.push(job, ...nestedWork);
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

export default function renderMarkdown(body) {
  return DOMPurify.sanitize(parseMarkdown(body));
}
