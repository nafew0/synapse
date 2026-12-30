/**
 * Citations. The outline lists its sources once, in `references`; the pages cite them in their text
 * as [@id]. This module numbers them in the order the deck first cites them, swaps each marker for
 * its number, and lays out the References slides that end the deck. references.py then links every
 * number on the slides to its entry.
 */
const bangla = /[\u0980-\u09FF]/;
const ID = '[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N}_:.\\-]*';
const MARKER = new RegExp(`\\s*\\[\\s*(@${ID}(?:\\s*[;,]\\s*@?${ID})*|\\d{1,3})\\s*\\]`, 'gu');
/** Sources cited together share one mark, [1,2]: LibreOffice draws two touching links wrongly. */
const joined = (value) => value.replace(/(?:\[[\d\u09E6-\u09EF]{1,3}\]){2,}/g, (marks) => `[${[...new Set(marks.slice(1, -1).split(']['))].join(',')}]`);
const REFERENCES_TITLE = /^\s*(?:references?|reference list|sources?|(?:references?|sources?) and (?:references?|sources?|links)|bibliography|works cited|তথ্যসূত্র|তথ্যসূত্রসমূহ|সূত্র|সূত্রসমূহ|রেফারেন্স)\s*$/iu;
/** Fields that are not text on a slide. */
const HIDDEN = new Set(['type', 'kind', 'path', 'url', 'urls', 'alt', 'about', 'background', 'role', 'color', 'align', 'valign']);

const AREA = { x: 0.65, w: 12.03, bottom: 6.8 };
/** Columns and text size tried for the entries, easiest to read first. */
const SETTINGS = [[1, 18], [1, 16], [1, 14], [2, 14], [2, 12]];
const ROW_GAP = 0.22;
/** A few entries stand on cards beside a colour panel, since on a page of their own they leave most of it empty. */
const BESIDE = { most: 5, panel: 4.35, x: 4.95, w: 7.73, top: 0.7, bottom: 6.8, pad: 0.3, settings: [20, 18, 16] };
const CREDIT_SIZE = 11;

/** Wording a draft leaves where a detail is still missing. */
const UNFINISHED = /\[[^\]]*\b(?:add|author|confirm|date|exact|full|insert|name|publisher|tbc|tbd|title|unknown|verify|year)\b[^\]]*(?:\]|$)/i;
const NO_DATE = /^\W*(?:undated|n\.?\s*d\.?|no date|unknown|not (?:given|stated|dated))\W*$/i;

const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');
const digits = (number, bn) => (bn ? String(number).replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[digit]) : String(number));
const quote = (ids) => ids.map((id) => JSON.stringify(id)).join(', ');
const uncited = (value) => (typeof value === 'string' ? value.replace(MARKER, '') : value);
/** The ids a text cites, in order. */
const readIds = (value) => [...String(value).matchAll(MARKER)].flatMap(([, ids]) => (ids.startsWith('@') ? ids.split(/[;,]/) : [ids])).map((id) => id.trim().replace(/^@/, ''));
const isReferences = (title) => REFERENCES_TITLE.test(title ?? '');

/** The address as people compare it: the same page with or without www, a slash or an anchor. */
const sameAddress = (url) => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();

/** The address as it is printed: no scheme, and its own script in place of %-codes. */
function printed(url) {
  const short = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, '');
  try {
    return decodeURI(short).replace(/\s+/g, '%20');
  } catch {
    return short;
  }
}

function readReferences(value) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : Object.entries(value).map(([id, entry]) => ({ id, ...(typeof entry === 'string' ? { title: entry } : entry) }));
  const seen = new Set();
  const problems = [];
  const references = list.map((entry, i) => {
    const given = typeof entry === 'string' ? (/^https?:/i.test(entry) ? { url: entry } : { title: entry }) : entry ?? {};
    const id = text(given.id).replace(/^@/, '') || String(i + 1);
    const url = text(given.url);
    const title = text(given.title) || (url && printed(url));
    const by = text(given.publisher ?? given.author ?? given.by);
    const date = text(given.date ?? given.year);
    if (!title) problems.push(`Reference ${JSON.stringify(id)} needs a "title", and a "url" when it is online.`);
    if (url && !/^https?:\/\//i.test(url)) problems.push(`Reference ${JSON.stringify(id)}: give the full url, starting with https://.`);
    if (seen.has(id)) problems.push(`Two references share the id ${JSON.stringify(id)}: give each its own.`);
    for (const [field, value] of Object.entries({ title, publisher: by, date })) {
      if (UNFINISHED.test(value)) problems.push(`Reference ${JSON.stringify(id)}: "${field}" is unfinished (${JSON.stringify(value)}). Write it as the source gives it${field === 'title' ? '' : ', or leave it out'}.`);
    }
    seen.add(id);
    return { id, title, by, date: NO_DATE.test(date) ? '' : date, url };
  });
  if (problems.length) throw new Error(problems.join('\n'));
  return references;
}

/**
 * Numbers the citations. `pages` is [{ number, page }] in slide order; `complete` is false for a
 * one-page build, where other pages may cite the rest. Returns the pages with numbers in place of
 * markers and the references in number order.
 */
function cite(pages, given, { complete, bn }) {
  const references = [...given];
  const order = [];
  const numberOf = (reference) => {
    if (!order.includes(reference)) order.push(reference);
    return order.indexOf(reference) + 1;
  };
  const show = (reference) => `[${digits(numberOf(reference), bn)}]`;
  const find = (id) => references.find((reference) => reference.id === id) ?? (/^\d+$/.test(id) ? given[Number(id) - 1] : undefined);
  const atAddress = (url, title) => {
    const known = references.find((reference) => reference.url && sameAddress(reference.url) === sameAddress(url));
    if (known) return known;
    const added = { id: url, title: title || printed(url), by: '', date: '', url };
    references.push(added);
    return added;
  };

  const numbered = pages.map(({ number, page }) => {
    const inline = new Set();
    const loose = [];
    const missing = new Set();
    /** The references a text cites, and the text with its markers handled by `write`. */
    const mark = (value, write) => joined(value.replace(MARKER, (whole, ids) => {
      if (!ids.startsWith('@') && !(given.length && find(ids))) return whole;
      return ids.split(/[;,]/).map((id) => id.trim().replace(/^@/, '')).map((id) => {
        const reference = find(id) ?? find(id.replace(/[.:]+$/, ''));
        if (!reference) {
          missing.add(id);
          return '';
        }
        return write(reference);
      }).join('');
    }));
    const inText = (reference) => {
      inline.add(reference);
      return show(reference);
    };
    const take = (into) => (reference) => {
      if (!into.includes(reference)) into.push(reference);
      return '';
    };
    const strip = (value, into) => {
      if (typeof value === 'string') return mark(value, take(into));
      if (Array.isArray(value)) return value.map((one) => strip(one, into));
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, strip(one, into)]));
      return value;
    };
    /** A large figure or a date keeps its line to itself: its citation goes after the words under it. */
    const lowered = (item) => {
      const [head, detail] = Array.isArray(item) ? [0, 1] : ['head', item?.detail === undefined ? 'body' : 'detail'];
      if (typeof item?.[head] !== 'string' || typeof item?.[detail] !== 'string' || !item[detail]) return item;
      const markers = item[head].match(MARKER);
      if (!markers || (!given.length && !item[head].includes('[@'))) return item;
      const next = Array.isArray(item) ? [...item] : { ...item };
      next[head] = uncited(item[head]);
      next[detail] = `${item[detail]}${markers.map((marker) => marker.trim()).join('')}`;
      return next;
    };
    const walk = (value) => {
      if (typeof value === 'string') return mark(value, inText);
      if (Array.isArray(value)) return value.map(walk);
      if (!value || typeof value !== 'object') return value;
      if (value.type === 'bars' || value.type === 'line') {
        const cited = [];
        const chart = strip(value, cited);
        const captioned = value.type === 'bars' ? typeof value.series === 'string' : value.series?.length === 1;
        if (!captioned || value.box) loose.push(...cited);
        return captioned && !value.box && cited.length ? { ...chart, cites: joined(cited.map(inText).join('')) } : chart;
      }
      if (value.type === 'image' && text(value.url)) loose.push(atAddress(text(value.url), text(value.alt)));
      const items = ['metrics', 'timeline', 'infographic'].includes(value.type) && Array.isArray(value.items) ? value.items.map(lowered) : value.items;
      return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, HIDDEN.has(key) ? one : walk(key === 'items' ? items : one)]));
    };

    const { notes, source, title, urls, ...body } = page;
    const cleanTitle = mark(title, take(loose));
    const next = { ...walk(body), title: cleanTitle };
    if (typeof source === 'string') next.source = mark(source, inText);
    const listed = (Array.isArray(urls) ? urls : []).filter((url) => /^https?:\/\//i.test(text(url))).map((url) => atAddress(text(url)));
    const extra = [...new Set([...loose, ...listed])].filter((reference) => !inline.has(reference));
    if (extra.length) {
      const label = bn ? 'সূত্র:' : `Source${extra.length > 1 ? 's' : ''}:`;
      next.source = joined(`${next.source ?? `${label} `}${extra.map(show).join('')}`);
    }
    if (typeof notes === 'string') next.notes = mark(notes, show);
    if (missing.size) {
      throw new Error(`Page ${number} cites ${quote([...missing])}, which the outline's "references" does not list${given.length ? ` (it has ${quote(given.map(({ id }) => id))})` : ''}: add it there as {"id", "title", "publisher", "date", "url"}, or correct the marker.`);
    }
    next.urls = [...new Set([...inline, ...extra].map((reference) => reference.url).filter(Boolean))];
    return next;
  });

  const unused = given.filter((reference) => !order.includes(reference));
  if (complete && unused.length) {
    throw new Error(`No slide cites ${quote(unused.map(({ id }) => id))}: put [@${unused[0].id}] right after the statement that comes from it, or take it out of "references" if nothing on the slides does.`);
  }
  return { pages: numbered, references: order };
}

const entryText = ({ title, by, date }) => {
  const about = [by, date].filter((part) => part && !title.includes(part)).join(', ');
  return about ? `${title.replace(/[.।]$/, '')}. ${about}` : title;
};

/** Every string the References slides will set, for the measuring call. */
const referenceTexts = (references) => references.flatMap((reference) => [entryText(reference), ...(reference.url ? [printed(reference.url)] : [])]);

/**
 * The References slides: [{ page, numbers }], as hand-placed pages for compose.js to draw. The photo
 * credits, when there are any, close the last one.
 */
function referencePages(references, ruler, bn, credits = []) {
  if (!references.length) return [];
  const name = bn ? 'তথ্যসূত্র' : references.length > 1 ? 'References' : 'Reference';
  const top = 1.5;
  const creditLine = credits.map(({ text: part }) => part).join('');
  const creditHeight = creditLine ? ruler.height(creditLine, AREA.w, CREDIT_SIZE, 'body') + 0.05 : 0;
  const height = AREA.bottom - top - (creditHeight && creditHeight + ROW_GAP);

  const place = (entries, first, [columns, size], area = { x: AREA.x, y: top, w: AREA.w, height, gap: ROW_GAP }) => {
    const gutter = 0.6;
    const width = (area.w - gutter * (columns - 1)) / columns;
    const mark = size > 12 ? 0.65 : 0.55;
    const inner = width - mark;
    const small = Math.max(11, size - 3);
    const line = (small * 1.35) / 72;
    const rows = entries.map((reference, i) => {
      const value = entryText(reference);
      const h = ruler.height(value, inner, size, 'body') + 0.02;
      let address = reference.url && printed(reference.url);
      const wide = address ? ruler.width(address, small, 'body') : 0;
      if (wide > inner * 0.95) address = `${address.slice(0, Math.floor((address.length * inner * 0.88) / wide))}…`;
      return { reference, number: first + i, value, h, address, tall: h + (address ? line : 0) };
    });
    const half = columns === 1 ? rows.length : Math.ceil(rows.length / 2);
    const stacks = [rows.slice(0, half), rows.slice(half)].filter((stack) => stack.length);
    const need = Math.max(...stacks.map((stack) => stack.reduce((sum, row) => sum + row.tall, 0) + area.gap * (stack.length - 1)));
    if (need > area.height) return null;
    return stacks.flatMap((stack, c) => {
      const x = area.x + c * (width + gutter);
      let { y } = area;
      return stack.flatMap((row, i) => {
        const at = y;
        y += row.tall + area.gap;
        return [
          ...(i ? [{ type: 'rule', box: [x, at - area.gap / 2, width, 0], color: 'rule' }] : []),
          { type: 'text', role: 'label', text: `[${digits(row.number, bn)}]`, size, color: 'primary', valign: 'top', box: [x, at, mark - 0.05, row.h] },
          { type: 'text', text: row.value, size, valign: 'top', box: [x + mark, at, inner, row.tall], ...(row.address ? { address: { text: row.address, url: row.reference.url, size: small } } : {}) },
        ];
      });
    });
  };

  /** The slides with at most `limit` references each, every slide in the same setting. */
  const fill = (limit, setting) => {
    const slides = [];
    for (let start = 0; start < references.length;) {
      let count = Math.min(limit, references.length - start);
      let elements = null;
      while (count && !(elements = place(references.slice(start, start + count), start + 1, setting))) count -= 1;
      if (!elements) return { slides: [], long: references[start] };
      slides.push({ elements, numbers: references.slice(start, start + count).map((_, i) => start + i + 1) });
      start += count;
    }
    return { slides };
  };
  /** The one slide as a panel with its title beside a card for each entry; null when the entries need more room. */
  const besidePanel = () => {
    if (!ruler.design || references.length > BESIDE.most) return null;
    const { panel, x, w, pad } = BESIDE;
    const foot = creditLine ? ruler.height(creditLine, w, CREDIT_SIZE, 'body') + 0.05 : 0;
    const room = BESIDE.bottom - BESIDE.top - (foot && foot + ROW_GAP);
    for (const size of BESIDE.settings) {
      const rows = place(references, 1, [1, size], { x: x + pad, y: BESIDE.top + pad, w: w - 2 * pad, height: room - pad, gap: 2 * pad + ROW_GAP });
      if (!rows) continue;
      const elements = rows.flatMap((item) => {
        if (item.type === 'rule') return [];
        if (item.role !== 'label') return [item];
        const entry = rows[rows.indexOf(item) + 1];
        return [ruler.design.card === 'none' ? { type: 'rule', box: [x, item.box[1] - pad, w, 0], color: 'rule', width: 1.25 } : { type: 'card', box: [x, item.box[1] - pad, w, entry.box[3] + 2 * pad], tone: 0 }, item];
      });
      return [{
        numbers: references.map((_, i) => i + 1),
        page: {
          title: name, heading: { box: [0.6, 0.75, 3.35, 0.8], valign: 'top' }, panel: { at: [0, panel], kind: 'bold', room: 5.5 },
          elements: [{ type: 'panel', box: [0, 0, panel, 7.5], kind: 'bold' }, ...elements, ...(creditLine ? [{ type: 'credits', runs: credits, size: CREDIT_SIZE, box: [x, BESIDE.bottom - foot, w, foot] }] : [])],
        },
      }];
    }
    return null;
  };
  const beside = besidePanel();
  if (beside) return beside;

  const { slides: fewest, long } = fill(references.length, SETTINGS.at(-1));
  if (long) throw new Error(`Reference ${JSON.stringify(long.id)} is too long for a slide: shorten its title.`);
  const share = Math.ceil(references.length / fewest.length);
  const slides = SETTINGS.map((setting) => fill(share, setting).slides).find((made) => made.length === fewest.length) ?? fewest;
  return slides.map(({ elements, numbers }, i) => ({
    numbers,
    page: {
      title: slides.length > 1 ? `${name} (${digits(i + 1, bn)}/${digits(slides.length, bn)})` : name,
      heading: { box: [AREA.x, 0.45, AREA.w, 0.75], valign: 'top' },
      elements: [...elements, ...(creditLine && i === slides.length - 1 ? [{ type: 'credits', runs: credits, size: CREDIT_SIZE, box: [AREA.x, AREA.bottom - creditHeight, AREA.w, creditHeight] }] : [])],
    },
  }));
}

module.exports = { MARKER, readIds, cite, isReferences, readReferences, referencePages, referenceTexts, uncited, usesBangla: (value) => bangla.test(value) };
