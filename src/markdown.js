import { Lexer, Marked } from 'marked';
import DOMPurify from 'dompurify';

// Article bodies used to be rendered by marked 0.3.19 with `sanitize: true`.
// This module renders them with current marked, but parses them the way
// marked 0.3.19 did so that articles look the same as before: raw HTML stays
// escaped and shown as text, headings keep their ids, and links with script
// URLs are reduced to their text. DOMPurify then cleans the result as a
// second line of defense.
//
// The rules below follow marked 0.3.19 (MIT, Christopher Jeffrey). Its
// regular expressions backtracked badly on some inputs (GHSA-rrrm-qjm4-v8hf,
// GHSA-5v2h-r2cx-5xgj, GHSA-xf5p-87ch-gxw2 and similar cases), so the rules
// that scanned ahead for a closing delimiter are rewritten as linear scans
// that give the same result. Where the old rule needed to know "where is the
// next closing delimiter", that is looked up in an index built once per
// string (see `locate`).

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

// The protocol check marked 0.3 applied to links in sanitize mode.
const hasProtocol = (href, protocols) => {
  let prot;
  try {
    prot = decodeURIComponent(unescapeHtml(href)).replace(/[^\w:]/g, '').toLowerCase();
  } catch (e) {
    return true;
  }
  return protocols.some(p => prot.indexOf(p) === 0);
};

// ---------------------------------------------------------------------------
// Per-string indexes

// Tokenizers only see the rest of the string being lexed. The lexer records
// every string it starts on, so a tokenizer can find its position in that
// string and share indexes built for it.
const trackSources = lexer => {
  const sources = [];
  for (const name of ['blockTokens', 'inlineTokens']) {
    const original = lexer[name].bind(lexer);
    lexer[name] = (src, ...rest) => {
      sources.push({ s: src, memo: new Map() });
      try {
        return original(src, ...rest);
      } finally {
        sources.pop();
      }
    };
  }
  lexer.legacySources = sources;
  return lexer;
};

const locate = (lexer, src) => {
  const sources = lexer.legacySources || [];
  const top = sources[sources.length - 1];
  if (top) {
    const pos = top.s.length - src.length;
    if (pos >= 0 && top.s.startsWith(src.slice(0, 16), pos) && top.s.endsWith(src.slice(-16))) {
      return { s: top.s, pos, memo: top.memo };
    }
  }
  return { s: src, pos: 0, memo: new Map() };
};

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
  hr: /^ {0,3}((?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})(?:\n+|$)/,
  hrLine: /^ {0,3}(?:(?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})$/,
  listStart: /^( *)((?:[*+-]|\d+\.)) [\s\S]/,
  item: /^( *)((?:[*+-]|\d+\.)) [^\n]*(?:\n(?!\1(?:[*+-]|\d+\.) )[^\n]*)*/gm,
  // marked 0.3 used
  //   / {0,3}\[(label)\]: *\n? *<?([^\s>]+)>?(?:(?: +\n? *| *\n *)(title))? *(?:\n+|$)/
  // whose overlapping quantifiers are the ReDoS in GHSA-rrrm-qjm4-v8hf. This
  // version accepts the same one- and two-line definitions in linear time.
  def: /^ {0,3}\[(?:\\[[\]]|[^[\]])+\]: *(?:\n *)?<?[^\s>]+>?(?:(?: +(?:\n *)?|\n *)(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))? *(?:\n+|$)/,
  lheading: /^([^\n]+)\n *(=|-){2,} *(?:\n+|$)/,
  underline: /^ *[=-]{2,} *$/,
  tagStart: new RegExp('^<' + BLOCK_TAG),
  tagName: new RegExp(BLOCK_TAG, 'y'),
  text: /^[^\n]+/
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
  if (block.hrLine.test(line) || /^ *#[^\n]/.test(line) || /^ {0,3}>/.test(line) || block.tagStart.test(line)) {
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
    const hr = (line.startsWith(indent) && block.hrLine.test(line.slice(indent.length)) && /^[-_*]/.test(line.slice(indent.length)))
      || /^[-_*]/.test(line) && block.hrLine.test(line);
    const def = block.def.test(s.slice(end, lineEnd(s, lineEnd(s, end) + 1) + 1));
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

// marked 0.3's GFM tables, with and without leading pipes.
const tableAt = (loc, i) => {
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
  if (lead1 < l1.length && l1.indexOf('|', lead1) !== -1 && /^ *[-:]+ *\|[-| :]*$/.test(l2)) {
    piped = false;
    header = l1.slice(lead1);
    align = l2.slice(lead2);
  } else if (l1.charAt(lead1) === '|' && l1.length > lead1 + 1 && l2.charAt(lead2) === '|' && /^ *[-:][-| :]*$/.test(l2.slice(lead2 + 1))) {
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

const inline = {
  escape: /^\\([\\`*{}[\]()#+\-.!_>~|])/,
  linkHead: /!?\[((?:\[[^[\]]*\]|\\[[\]]|[^[\]]|\](?=[^[]*\]))*)\]\(/y,
  em: /^_([^\s_](?:[^_]|__)+?[^\s_])_\b|^\*((?:\*\*|[^*])+?)\*(?!\*)/,
  // marked 0.3's GFM URL rule was /^((?:ftp|https?):\/\/|www\.)(?:[a-zA-Z0-9-]+\.?)+[^\s<]*/,
  // which matches exactly the same strings as this one.
  url: /^((?:ftp|https?):\/\/|www\.)[a-zA-Z0-9-][^\s<]*/,
  domain: /[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+(?![-_])/y,
  backpedal: /(?:[^?!.,:;*_~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*_~)]+(?!$))+/
};
const EMAIL_CHAR = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]/;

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

// marked 0.3's GFM text rule:
//   /^[\s\S]+?(?=[\\<!\[`*~]|\b_| {2,}\n|https?:\/\/|ftp:\/\/|www\.|[email chars]+@|$)/
const STOP_CHARS = '\\<![`*~';
const textEnd = (loc) => {
  const { s, pos } = loc;
  const email = memo(loc, 'emails', emails).next[pos + 1];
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
const textToken = (lexer, src) => {
  const loc = locate(lexer, src);
  const raw = src.slice(0, textEnd(loc) - loc.pos);
  return raw ? { type: 'text', raw, text: raw, escaped: false } : undefined;
};

// marked 0.3's strong (`**x**`, `__x__`) and strikethrough (`~~x~~`): the
// content runs to the first valid closing delimiter.
const closerIndex = {
  '*': nextWhere((s, i) => s[i] === '*' && s[i + 1] === '*' && s[i + 2] !== '*'),
  '_': nextWhere((s, i) => s[i] === '_' && s[i + 1] === '_' && s[i + 2] !== '_'),
  '~': nextWhere((s, i) => s[i] === '~' && s[i + 1] === '~' && !isWs(s[i - 1]))
};
const pairedAt = (loc, ch) => {
  const { s, pos } = loc;
  if (s.charAt(pos) !== ch || s.charAt(pos + 1) !== ch) return null;
  if (ch === '~' && (pos + 2 >= s.length || isWs(s.charAt(pos + 2)))) return null;
  const close = memo(loc, 'closer' + ch, closerIndex[ch])[Math.min(pos + 3, s.length)];
  return close < s.length ? { raw: s.slice(pos, close + 2), text: s.slice(pos + 2, close) } : null;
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

// marked 0.3's inline link:
//   /^!?\[(inside)\]\(\s*<?([\s\S]*?)>?(?:\s+['"]([\s\S]*?)['"])?\s*\)/
// It always matches when a `)` follows. The URL is the shortest that lets
// the rest match: a title in quotes, or only whitespace before the `)`.
const linkAt = (loc) => {
  const { s, pos } = loc;
  inline.linkHead.lastIndex = pos;
  const head = inline.linkHead.exec(s);
  if (!head) return null;
  const p = pos + head[0].length;
  const paren = memo(loc, 'paren', nextWhere((s, i) => s[i] === ')'));
  const c0 = paren[p];
  if (c0 >= s.length) return null;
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
  return { raw: s.slice(pos, end), text: head[1], href: s.slice(hs, e), title: best ? best.title : null };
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
  let cap = inline.url.exec(s.slice(pos, lineEnd(s, pos)));
  let raw;
  let href;
  if (cap) {
    raw = inline.backpedal.exec(cap[0])[0];
    href = cap[1] === 'www.' ? 'http://' + raw : raw;
  } else {
    const info = memo(loc, 'emails', emails);
    const a = info.at[pos];
    if (a === -1 || !info.domainEnd.has(a)) return null;
    raw = inline.backpedal.exec(s.slice(pos, info.domainEnd.get(a)))[0];
    href = 'mailto:' + raw;
  }
  return { type: 'link', raw, text: raw, href, tokens: [{ type: 'text', raw, text: raw, escaped: false }] };
};

// marked 0.3 tried `**strong**`, `*em*` and `~~del~~` at every token start.
// Current marked skips delimiters that CommonMark says cannot open or close
// before any tokenizer sees them, so these rules run as an inline extension,
// which comes first.
const emStrongDel = {
  name: 'legacyEmStrongDel',
  level: 'inline',
  tokenizer(src) {
    const first = src.charAt(0);
    if (first !== '*' && first !== '_' && first !== '~') return undefined;
    const loc = locate(this.lexer, src);
    let m = first !== '~' && pairedAt(loc, first);
    if (m) return { type: 'strong', raw: m.raw, text: m.text, tokens: this.lexer.inlineTokens(m.text) };
    const cap = first !== '~' && inline.em.exec(src);
    if (cap) {
      const text = cap[2] || cap[1];
      return { type: 'em', raw: cap[0], text, tokens: this.lexer.inlineTokens(text) };
    }
    m = first === '~' && pairedAt(loc, '~');
    if (m) return { type: 'del', raw: m.raw, text: m.text, tokens: this.lexer.inlineTokens(m.text) };
    return textToken(this.lexer, src);
  }
};

// ---------------------------------------------------------------------------
// Tokens

// marked 0.3 had no CommonMark rules for merging blocks (such as indented
// code continuing a paragraph). Its paragraphs and list-item text get their
// own token types so current marked leaves them alone.
const paragraphToken = (lexer, raw, text) =>
  ({ type: 'legacyParagraph', raw, text, tokens: lexer.inline(text) });

// marked 0.3 joined consecutive lines of text into one block.
const joinText = (lexer, tokens) => tokens.reduce((out, token) => {
  const last = out[out.length - 1];
  if (token.type === 'legacyText' && last && last.type === 'legacyText') {
    const text = last.text + '\n' + token.text;
    out[out.length - 1] = { type: 'legacyText', raw: last.raw + token.raw, text, tokens: lexer.inline(text) };
  } else {
    out.push(token);
  }
  return out;
}, []);

const nested = (lexer, text, top) => {
  const saved = lexer.state.top;
  lexer.state.top = top;
  const tokens = joinText(lexer, lexer.blockTokens(text, []));
  lexer.state.top = saved;
  return tokens;
};

const legacy = new Marked({
  gfm: true,
  breaks: false,
  extensions: [
    emStrongDel,
    {
      name: 'legacyParagraph',
      renderer(token) {
        return `<p>${this.parser.parseInline(token.tokens)}</p>\n`;
      }
    },
    {
      // Text outside a tight list item became a paragraph in marked 0.3.
      name: 'legacyText',
      renderer(token) {
        return `<p>${this.parser.parseInline(token.tokens)}</p>\n`;
      }
    }
  ],
  hooks: {
    preprocess(src) {
      return src
        .replace(/\r\n|\r/g, '\n')
        .replace(/\t/g, '    ')
        .replace(/\u00a0/g, ' ')
        .replace(/\u2424/g, '\n')
        .replace(/^ +$/gm, '');
    },
    provideLexer() {
      return (src, options) => trackSources(new Lexer(options)).lex(src);
    }
  },
  tokenizer: {
    code(src) {
      const cap = block.code.exec(src);
      if (!cap) return undefined;
      const text = cap[0].replace(/^ {4}/gm, '').replace(/\n+$/, '');
      return { type: 'code', raw: cap[0], codeBlockStyle: 'indented', text };
    },
    fences(src) {
      const m = fenceAt(locate(this.lexer, src), locate(this.lexer, src).pos);
      return m ? { type: 'code', raw: m.raw, lang: m.lang, text: m.text } : undefined;
    },
    heading(src) {
      const m = headingAt(src, 0);
      return m ? { type: 'heading', raw: m.raw, depth: m.depth, text: m.text, tokens: this.lexer.inline(m.text) } : undefined;
    },
    hr(src) {
      const cap = block.hr.exec(src);
      return cap ? { type: 'hr', raw: cap[0] } : undefined;
    },
    blockquote(src) {
      const loc = locate(this.lexer, src);
      const raw = blockquoteAt(loc, loc.pos);
      if (!raw) return undefined;
      const text = raw.replace(/^ *> ?/gm, '').replace(/^ +$/gm, '');
      return { type: 'blockquote', raw, text, tokens: nested(this.lexer, text, this.lexer.state.top) };
    },
    list(src) {
      const loc = locate(this.lexer, src);
      const m = listAt(loc, loc.pos);
      if (!m) return undefined;
      const ordered = m.bull.length > 1;
      const items = m.raw.match(block.item);
      const list = { type: 'list', raw: m.raw, ordered, start: ordered ? +m.bull : '', loose: false, items: [] };
      let next = false;
      items.forEach((raw, i) => {
        let space = raw.length;
        let item = raw.replace(/^ *([*+-]|\d+\.) +/, '');
        if (~item.indexOf('\n ')) {
          space -= item.length;
          item = item.replace(new RegExp('^ {1,' + space + '}', 'gm'), '');
        }
        let loose = next || /\n\n(?!\s*$)/.test(item);
        if (i !== items.length - 1) {
          next = item.charAt(item.length - 1) === '\n';
          if (!loose) loose = next;
        }
        const tokens = nested(this.lexer, item.replace(/^ +$/gm, ''), false);
        list.items.push({ type: 'list_item', raw, task: false, loose, text: item, tokens });
      });
      return list;
    },
    html(src) {
      const loc = locate(this.lexer, src);
      const raw = htmlAt(loc, loc.pos);
      return raw ? paragraphToken(this.lexer, raw, raw) : undefined;
    },
    // marked 0.3 only recognized tables at the top level.
    table(src) {
      if (!this.lexer.state.top) return undefined;
      const loc = locate(this.lexer, src);
      const m = tableAt(loc, loc.pos);
      if (!m) return undefined;
      const cell = (text, j, header) => ({ text, tokens: this.lexer.inline(text), header, align: m.align[j] || null });
      return {
        type: 'table',
        raw: m.raw,
        align: m.align,
        header: m.header.map((text, j) => cell(text, j, true)),
        rows: m.rows.map(row => row.map((text, j) => cell(text, j, false)))
      };
    },
    lheading(src) {
      const cap = block.lheading.exec(src);
      if (!cap) return undefined;
      return { type: 'heading', raw: cap[0], depth: cap[2] === '=' ? 1 : 2, text: cap[1], tokens: this.lexer.inline(cap[1]) };
    },
    paragraph(src) {
      const loc = locate(this.lexer, src);
      const text = paragraphAt(loc, loc.pos, true) || (block.text.exec(src) || [])[0];
      return text ? paragraphToken(this.lexer, text, text) : undefined;
    },
    text(src) {
      const cap = block.text.exec(src);
      if (!cap) return undefined;
      return { type: 'legacyText', raw: cap[0], text: cap[0], tokens: this.lexer.inline(cap[0]) };
    },
    escape(src) {
      const cap = inline.escape.exec(src);
      return cap ? { type: 'escape', raw: cap[0], text: cap[1] } : undefined;
    },
    tag(src) {
      if (src.charAt(0) !== '<') return undefined;
      const raw = tagAt(locate(this.lexer, src));
      if (!raw) return undefined;
      if (!this.lexer.state.inLink && /^<a /i.test(raw)) {
        this.lexer.state.inLink = true;
      } else if (this.lexer.state.inLink && /^<\/a>/i.test(raw)) {
        this.lexer.state.inLink = false;
      }
      return { type: 'html', raw, text: raw, block: false, inLink: this.lexer.state.inLink, inRawBlock: false };
    },
    link(src) {
      if (src.charAt(0) !== '[' && src.charAt(0) !== '!') return undefined;
      const m = linkAt(locate(this.lexer, src));
      if (!m) return undefined;
      const token = { raw: m.raw, href: m.href, title: m.title, text: m.text };
      if (m.raw.charAt(0) === '!') {
        return { type: 'image', ...token, tokens: [{ type: 'text', raw: m.text, text: m.text }] };
      }
      this.lexer.state.inLink = true;
      token.tokens = this.lexer.inlineTokens(m.text);
      this.lexer.state.inLink = false;
      return { type: 'link', ...token };
    },
    emStrong() {
      return undefined;
    },
    codespan(src) {
      if (src.charAt(0) !== '`') return undefined;
      const m = codespanAt(locate(this.lexer, src));
      return m ? { type: 'codespan', raw: m.raw, text: m.text } : undefined;
    },
    // marked 0.3 only broke lines on two trailing spaces, not a backslash.
    br(src) {
      return /^\\\n/.test(src) ? undefined : false;
    },
    del() {
      return undefined;
    },
    autolink(src) {
      return src.charAt(0) === '<' ? false : undefined;
    },
    url(src) {
      if (this.lexer.state.inLink) return undefined;
      return urlAt(locate(this.lexer, src)) || undefined;
    },
    inlineText(src) {
      return textToken(this.lexer, src);
    }
  },
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    // Directly inside a tight list item, marked 0.3 rendered text inline.
    listitem(item) {
      const body = item.tokens.map(token => token.type === 'legacyText' && !item.loose
        ? this.parser.parseInline(token.tokens)
        : this.parser.parse([token])).join('');
      return `<li>${body}</li>\n`;
    },
    heading({ tokens, depth }) {
      const plain = this.parser.parseInline(tokens, this.parser.textRenderer);
      const id = unescapeHtml(escapeHtml(plain)).toLowerCase().replace(/[^\w]+/g, '-');
      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
    code({ text, lang }) {
      const code = escapeHtml(text, true);
      if (!lang) {
        return `<pre><code>${code}\n</code></pre>`;
      }
      return `<pre><code class="lang-${escapeHtml(lang, true)}">${code}\n</code></pre>\n`;
    },
    codespan({ text }) {
      return `<code>${escapeHtml(text, true)}</code>`;
    },
    table(token) {
      const row = cells => `<tr>\n${cells.map(cell => this.tablecell(cell)).join('')}</tr>\n`;
      return '<table>\n<thead>\n' + row(token.header) + '</thead>\n'
        + '<tbody>\n' + token.rows.map(row).join('') + '</tbody>\n</table>\n';
    },
    tablecell(token) {
      const type = token.header ? 'th' : 'td';
      const open = token.align ? `<${type} style="text-align:${token.align}">` : `<${type}>`;
      return `${open}${this.parser.parseInline(token.tokens)}</${type}>\n`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (hasProtocol(href, ['javascript:', 'vbscript:', 'data:'])) {
        return text;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(href)}"${titleAttr}>${text}</a>`;
    },
    // marked 0.3 rendered every image, so `![x](javascript:...)` put a script
    // URL in `src`. Such images now render as their alt text.
    image({ href, title, text }) {
      if (hasProtocol(href, ['javascript:', 'vbscript:'])) {
        return escapeHtml(text);
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr}>`;
    }
  }
});

export default function renderMarkdown(body) {
  return DOMPurify.sanitize(legacy.parse(body));
}

export { legacy as marked };
