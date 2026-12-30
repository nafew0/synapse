/**
 * The web pages the assistant read, as webpage_reader left them beside the outline in `read/`, and
 * how a quote or a number is looked up in them. Later turns may lack the files; then nothing here
 * is checked and the quotes stand as written.
 */
const fs = require('node:fs');
const path = require('node:path');

const FOLDER = 'read';
/** Characters each side of a number in which its page has to speak of the same thing as the slide. */
const NEAR = 150;
/** Share of a quote's words that must stand in order in one passage; its numbers must all be there. */
const CLOSE = 0.85;

/** The address as sources are compared: scheme, www, anchor, tracking and a last slash do not matter. */
function addressOf(url) {
  try {
    const { hostname, pathname, searchParams } = new URL(String(url).trim());
    const query = [...searchParams].filter(([key]) => !/^(?:utm_|fbclid$|gclid$)/i.test(key)).map((pair) => pair.join('=')).sort().join('&');
    let place = pathname;
    try { place = decodeURI(pathname); } catch { /* a broken %-code is compared as written */ }
    return `${hostname.replace(/^www\./, '')}${place.replace(/\/+$/, '')}${query ? `?${query}` : ''}`.toLowerCase();
  } catch {
    return String(url).trim().toLowerCase();
  }
}

/** Page or quote as plain text: no markdown marks, link addresses or joiners, digits in Latin script. */
const plainText = (value) => String(value).normalize('NFC')
  .replace(/[\u09E6-\u09EF]/g, (digit) => String(digit.charCodeAt(0) - 0x09E6))
  .replace(/[\u200B-\u200D\uFEFF]/g, '')
  .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g, '$1')
  .replace(/<[a-z/][^>]*>/gi, ' ')
  .replace(/[*_`|#\\>]+/g, ' ')
  .replace(/\s+/g, ' ').trim();

/** Words and numbers in order; "4,50,000.00" and "450000" are the same number. */
const tokensOf = (value) => [...plainText(value).toLowerCase().matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+/gu)].map((match) => ({
  word: /^\d/.test(match[0]) ? match[0].replace(/,/g, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : match[0],
  at: match.index, end: match.index + match[0].length,
}));

/** How many of `wanted` stand in `passage` in the same order. */
function inOrder(wanted, passage) {
  let row = new Array(passage.length + 1).fill(0);
  for (const word of wanted) {
    const next = [0];
    for (let i = 0; i < passage.length; i++) next.push(passage[i] === word ? row[i] + 1 : Math.max(row[i + 1], next[i]));
    row = next;
  }
  return row.at(-1);
}

/** The passage of the page closest to `quote`: how much of it is there, and the page's own words. */
function closest(page, quote) {
  const wanted = tokensOf(quote).map(({ word }) => word);
  if (!wanted.length) return { share: 0, passage: '' };
  const exact = page.joined.indexOf(` ${wanted.join(' ')} `);
  if (exact >= 0) return { share: 1, passage: quote };
  const size = Math.ceil(wanted.length * 1.25) + 2;
  const starts = new Set(wanted.slice(0, 4));
  let best = { share: 0, passage: '' };
  page.tokens.forEach(({ word }, i) => {
    if (!starts.has(word)) return;
    const part = page.tokens.slice(i, i + size);
    const words = part.map((one) => one.word);
    const share = inOrder(wanted, words) / wanted.length;
    if (share <= best.share) return;
    const complete = wanted.filter((one) => /^\d/.test(one)).every((one) => words.includes(one));
    best = { share: complete ? share : Math.min(share, CLOSE - 0.01), passage: page.text.slice(part[0].at, part.at(-1).end) };
  });
  return best;
}

/** Null when the page has the quote, else the nearest thing it says ('' when nothing is near). */
function misquoted(page, quote) {
  for (const part of quote.split(/…|\.{3,}/).filter((one) => tokensOf(one).length)) {
    const { share, passage } = closest(page, part);
    if (share < CLOSE) return share >= 0.5 ? passage : '';
  }
  return null;
}

/**
 * The page's own words around a number, when they speak of what the slide says it counts; null
 * otherwise. `numbers` are the page's numbers with their `start` and `end`, `matches` compares two of them and
 * `words` are the slide's words.
 */
function saidWith(page, { numbers, matches, words, wordsOf }) {
  const wanted = new Set(words.filter((word) => !/^\d/.test(word) && word.length > 2));
  if (!wanted.size) return null;
  for (const { start, end } of numbers.filter(matches)) {
    const from = Math.max(0, start - NEAR);
    const nearest = new Map();
    for (const { 0: found, index } of page.text.slice(from, end + NEAR).matchAll(/[\p{L}\p{M}]+/gu)) {
      const spot = { at: from + index, end: from + index + found.length };
      spot.away = Math.max(spot.at - end, start - spot.end, 0);
      wordsOf(found).filter((one) => wanted.has(one) && !(nearest.get(one)?.away <= spot.away)).forEach((one) => nearest.set(one, spot));
    }
    if (nearest.size < Math.min(2, wanted.size)) continue;
    const spots = [...nearest.values()];
    return page.text.slice(Math.min(start, ...spots.map((spot) => spot.at)), Math.max(end, ...spots.map((spot) => spot.end))).trim();
  }
  return null;
}

/**
 * What was read for this deck: `find(url)` gives a page, `asked(url)` says whether it was at least
 * requested, and `complete` that no page can have been read before. Null when there are no files.
 */
function readPagesFrom(base) {
  const folder = path.join(base, FOLDER);
  if (!fs.existsSync(folder)) return null;
  const pages = new Map();
  const asked = new Set();
  let complete = true;
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) {
    let saved;
    try { saved = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')); } catch { complete = false; continue; }
    complete = complete && saved.complete === true;
    (saved.asked ?? []).forEach((url) => asked.add(addressOf(url)));
    for (const { urls = [], text = '' } of saved.pages ?? []) {
      const body = plainText(text);
      const tokens = tokensOf(body);
      const page = { text: body, tokens, joined: ` ${tokens.map(({ word }) => word).join(' ')} ` };
      urls.forEach((url) => pages.set(addressOf(url), page));
    }
  }
  if (!pages.size) return null;
  return { complete, find: (url) => pages.get(addressOf(url)), asked: (url) => asked.has(addressOf(url)) };
}

module.exports = { readPagesFrom, misquoted, saidWith };
