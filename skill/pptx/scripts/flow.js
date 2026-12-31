/**
 * Lays out "flow" pages: the page lists its content in order, and this module decides the
 * arrangement, the type size and every box, from the measured text. It returns the positioned
 * elements compose.js draws, so nothing here touches the deck.
 *
 * Each block offers one or more arrangements for a width and a type scale, each with the height
 * it needs. The page takes the combination that reads largest and leaves the least empty space.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { iconsFor } = require('./icons');
const styledBlocks = require('./styled');

const PAGE = { x: 0.65, w: 12.03, bottom: 6.8 };
const HEADING = { x: 0.65, y: 0.45, w: 12.03, h: 1.2 };
/** A designed page gives its title two lines at a larger size. */
const DESIGNED_TITLE = 1.36;
const TITLE_SIZES = [34, 32, 30, 28, 26, 24];
const GAP = 0.32;
const GUTTER = 0.28;
const COLUMN_GAP = 0.55;
/** Type scales tried, largest first. The last one is the smallest that still reads from a seat. */
const SCALES = [1.4, 1.3, 1.2, 1.1, 1, 0.93, 0.86, 0.8];
const POINT = 1 / 72;
/** A figure gives way when the text beside it would have to be set smaller than this. */
const WITH_FIGURE = 0.86;
const WITH_LARGE_FIGURE = 0.93;
/** Depth in inches of the point on a step arrow. */
const ARROW_POINT = 0.2;
const PARAGRAPH_GAP = 6 * POINT;
/** Room for what the renderer draws slightly wider or taller than the metrics say. */
const SAFETY = 1.04;
/** How far a block may grow past its text to use spare height; more than this looks empty. */
const GROW = 1.15;

const bangla = /[\u0980-\u09FF]/;
const banglaFont = 'Nikosh';
const banglaScale = 1.1;
const numeric = /^[\s৳$€£+\-−~≈]*[\d\u09E6-\u09EF][\d\u09E6-\u09EF.,\s]*(%|[a-zA-Z\u0980-\u09FF/.]{0,9})$/;
const citation = /\[[\d\u09E6-\u09EF]{1,3}(?:,[\d\u09E6-\u09EF]{1,3})*\]/g;
const link = /@|https?:|www\.|\.[a-z]{2,}\//i;

/** A citation is set this much smaller than its text, unless the text is small already (references.py). */
const RAISED = 0.66;
const RAISED_ABOVE = 12;

/** The size of a unit beside its number, as a share of the number's. */
const UNIT = 0.42;

const clamp = (value, low, high) => Math.round(Math.min(high, Math.max(low, value)));
const sizesAt = (t) => ({
  heading: clamp(20 * t, 15, 28),
  detail: clamp(15.5 * t, 12, 21),
  body: clamp(18 * t, 14, 24),
  label: clamp(12.5 * t, 11, 16),
});

/** Text measurement for one deck: every word is measured once, in one call to measure.py. */
class Ruler {
  constructor(theme) {
    this.design = theme.design ?? null;
    this.icons = new Map();
    this.fonts = { title: [theme.titleFont, theme.design?.titleBold ?? true], number: [theme.numberFont ?? theme.titleFont, theme.design?.titleBold ?? true], strong: [theme.bodyFont, true], body: [theme.bodyFont, false] };
    this.faces = new Map();
  }

  /** The icons for a block's items: chosen once, and different from those on the deck's other slides while there are enough. */
  iconsFor(block, items) {
    const key = JSON.stringify(items);
    if (!this.icons.has(key)) this.icons.set(key, iconsFor(items, new Set([...this.icons.values()].flatMap((names) => names ?? []))) ?? iconsFor(items));
    return this.icons.get(key);
  }

  face(text, style) {
    const [name, bold] = this.fonts[style];
    // Nikosh is a light face: a Bangla title is bold even where a serif one is not.
    return bangla.test(text) ? `${banglaFont}|${bold || ['title', 'number'].includes(style)}` : `${name}|${bold}`;
  }

  load(texts) {
    const wanted = new Map();
    for (const text of texts) {
      for (const style of Object.keys(this.fonts)) {
        const key = this.face(text, style);
        if (!wanted.has(key)) wanted.set(key, new Set());
        text.split(/\s+/).filter(Boolean).forEach((word) => wanted.get(key).add(word));
      }
    }
    const keys = [...wanted.keys()];
    const request = { faces: keys.map((key) => ({ name: key.split('|')[0], bold: key.endsWith('true'), words: [...wanted.get(key)] })) };
    const result = spawnSync('python3', [path.join(__dirname, 'measure.py')], {
      input: JSON.stringify(request), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (result.status !== 0) throw new Error(`Could not measure text: ${(result.stderr || '').trim().slice(-300)}`);
    JSON.parse(result.stdout).faces.forEach((face, i) => {
      const widths = new Map([...(this.faces.get(keys[i])?.widths ?? []), ...request.faces[i].words.map((word, n) => [word, face.widths[n]])]);
      this.faces.set(keys[i], { ...face, widths });
    });
  }

  /** The measurements for a text, which are made now for any word that was not loaded, such as one joined to its citation. */
  measured(text, style) {
    const key = this.face(text, style);
    const widths = this.faces.get(key)?.widths;
    if (!widths || text.split(/\s+/).some((word) => word && !widths.has(word))) this.load([text]);
    return this.faces.get(key);
  }

  size(text, size) {
    return bangla.test(text) ? Math.round(size * banglaScale) : size;
  }

  /** Width in inches of the text on one line, counting the space check_layout.py adds after each word. */
  width(text, size, style) {
    const face = this.measured(text, style);
    const words = text.split(/\s+/).filter(Boolean);
    const points = words.reduce((sum, word) => sum + face.widths.get(word), 0) + face.space * words.length;
    return (points / 100) * this.size(text, size) * POINT * SAFETY;
  }

  /** Height in inches of the wrapped text; Infinity when a word would have to break. */
  height(text, width, size, style) {
    const lines = this.lines(text, width, size, style);
    return lines ? lines.length * this.size(text, size) * this.faces.get(this.face(text, style)).line * POINT : Infinity;
  }

  /** Width in inches of the longest line of the wrapped text. The renderer may fit one word more on a line than SAFETY allows. */
  widest(text, width, size, style) {
    const lines = [width, width * SAFETY].map((room) => this.lines(text, room, size, style));
    return lines.includes(null) ? width : Math.min(width, Math.max(...lines.flat()));
  }

  /**
   * A box width at which no line starts with a citation. LibreOffice wraps a linked [3] apart from
   * its word when only the word fits, or nearly the whole; a box a little narrower takes the word along to the next line.
   */
  tucked(text, width, size, style) {
    if (text.search(citation) < 0) return width;
    const paragraphs = text.split('\n').map((paragraph) => paragraph.split(/\s+/).filter(Boolean).map((word) => ({ bare: word.replace(citation, ''), marks: (word.match(citation) ?? []).join('') })));
    const pieces = paragraphs.flat().flatMap(({ bare, marks }) => [bare, marks]).filter(Boolean);
    const face = this.measured(`${pieces.join(' ')} ${bangla.test(text) ? 'ক' : ''}`, style);
    const unit = (this.size(text, size) / 100) * POINT;
    const small = this.size(text, size) > RAISED_ABOVE ? RAISED : 1;
    const wide = (piece) => (piece ? face.widths.get(piece) * unit : 0);
    let longest = 0;
    let narrow = width;
    for (const words of paragraphs) {
      let used = 0;
      for (const { bare, marks } of words) {
        const whole = wide(bare) + wide(marks) * small;
        if (used && used + whole > (marks ? width / SAFETY : width)) {
          if (marks && used + wide(bare) <= width) narrow = Math.min(narrow, used + wide(bare) - 0.03);
          used = 0;
        }
        longest = Math.max(longest, used + whole);
        used += whole + face.space * unit;
      }
    }
    return narrow > longest + 0.03 ? narrow : width;
  }

  /** The width of each line of the wrapped text; null when a word would have to break. */
  lines(text, width, size, style) {
    const face = this.measured(text, style);
    const unit = (this.size(text, size) / 100) * POINT * SAFETY;
    const lines = [];
    for (const paragraph of text.split('\n')) {
      let used = 0;
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const w = face.widths.get(word) * unit;
        if (w > width) {
          if (!link.test(word)) return null;
          if (used) lines.push(used);
          lines.push(...Array(Math.ceil(w / width) - 1).fill(width));
          used = w % width;
        } else if (used && used + w + face.space * unit > width) {
          lines.push(used);
          used = w + face.space * unit;
        } else {
          used += w + face.space * unit;
        }
      }
      lines.push(used);
    }
    return lines;
  }
}

function fail(message) {
  throw new Error(message);
}

/** More content than one slide holds: the only failure that splitting the page can solve. */
class TooMuch extends Error {}

/** Items as { label, head, detail }, from "text", ["Head", "Detail"], or an object. */
function readItems(block, low, high, name = block.type) {
  const items = block.items;
  if (Array.isArray(items) && items.length > high && items.length <= 2 * high) throw new TooMuch(`${name} takes ${low}–${high} items on one slide, got ${items.length}.`);
  if (!Array.isArray(items) || items.length < low || items.length > high) {
    fail(`${name} takes ${low}–${high} items, got ${Array.isArray(items) ? items.length : 'none'}.`);
  }
  return items.map((item) => {
    if (typeof item === 'string') return { detail: item };
    const fields = Array.isArray(item)
      ? { head: item[0], detail: item[1] }
      : { label: item?.label, head: item?.head ?? item?.heading, detail: item?.detail ?? item?.body, icon: item?.icon };
    const clean = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== ''));
    if (!clean.head && !clean.detail) fail(`Each ${name} item is ["Heading", "Detail"] or a sentence.`);
    return clean;
  });
}

const sum = (values) => values.reduce((a, b) => a + b, 0);
/** The item's number, in the digits its own text uses. */
const numeral = (number, item) => (bangla.test(`${item.head ?? ''}${item.detail ?? ''}`) ? String(number).replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[digit]) : String(number));
const spread = (total, count, gap) => (total - gap * (count - 1)) / count;

/** One arrangement: its natural height, how tall it may grow, and how to draw it. */
const option = (name, h, draw, { pref = 0, max = h * GROW } = {}) => ({ name, h, max: Math.max(h, max), pref, draw });

function cardHeight(ruler, item, width, sizes, pad) {
  const inner = width - 2 * pad;
  const parts = [
    item.label && ruler.height(item.label, inner, sizes.label, 'strong'),
    item.head && ruler.height(item.head, inner, sizes.heading, 'title'),
    item.detail && ruler.height(item.detail, inner, sizes.detail, 'body'),
  ].filter(Boolean);
  return sum(parts) + PARAGRAPH_GAP * (parts.length - 1) + 2 * pad;
}

const cardElement = (item, box, sizes, pad, color) => ({
  type: 'card', box, pad, color, sizes: { label: sizes.label, heading: sizes.heading, body: sizes.detail },
  ...(item.label ? { label: item.label } : {}), ...(item.head ? { heading: item.head } : {}), ...(item.detail ? { body: item.detail } : {}),
});

/** Cards in rows of the given counts, all the same height. */
function cardGrid(name, ruler, items, counts, width, t, highlight, pref) {
  const sizes = sizesAt(t);
  const pad = 0.24 * Math.min(1.25, t);
  const places = counts.flatMap((count, row) => Array.from({ length: count }, (_, col) => ({ row, col, w: spread(width, count, GUTTER) })));
  const need = Math.max(...items.map((item, i) => cardHeight(ruler, item, places[i].w, sizes, pad)));
  const rows = counts.length;
  return option(name, need * rows + GUTTER * (rows - 1), (x, y, w, h) => {
    const each = spread(h, rows, GUTTER);
    return items.map((item, i) => {
      const { row, col, w: cell } = places[i];
      return cardElement(item, [x + col * (cell + GUTTER), y + row * (each + GUTTER), cell, each], sizes, pad, i + 1 === highlight ? 'dark' : 'surface');
    });
  }, { pref });
}

/**
 * Items as full-width rows: heading on the left and detail on the right when there is room, else
 * stacked. `mark` draws a numbered dot; `link` joins the dots into a path; `boxed` puts each row
 * on a card; `lead` sets the item's label in a column of its own, before the dots.
 */
function rowStack(name, ruler, items, width, t, { boxed, mark, joined, lead, highlight, pref, start: counted = 0 }) {
  const sizes = sizesAt(t);
  const pad = boxed ? 0.2 * Math.min(1.3, t) : 0.13 * t;
  const side = boxed ? 0.28 : 0;
  const dot = mark ? 0.44 * Math.min(1.2, t) : joined ? 0.24 : 0;
  const leadW = lead ? Math.min(width * 0.3, Math.max(...items.map((item) => ruler.width(item.label ?? '', sizes.heading, 'strong'))) + 0.15) : 0;
  const textX = side + (leadW ? leadW + 0.2 : 0) + (dot ? dot + 0.25 : 0);
  const textW = width - textX - side;
  const both = items.every((item) => item.head && item.detail);
  const split = both && textW > 6.2;
  const headW = split ? Math.min(textW * 0.36, Math.max(...items.map((item) => ruler.width(item.head, sizes.heading, 'title'))) + 0.1) : textW;
  const bodyW = split ? textW - headW - 0.35 : textW;
  const measured = items.map((item) => ({
    head: item.head ? ruler.height(item.head, headW, sizes.heading, 'title') : 0,
    detail: item.detail ? ruler.height(item.detail, bodyW, sizes.detail, 'body') : 0,
  }));
  const inner = measured.map(({ head, detail }) => (split ? Math.max(head, detail) : head + detail + (head && detail ? 0.04 : 0)));
  const each = Math.max(dot, ...inner) + 2 * pad;
  const gap = boxed ? 0.16 : 0;
  const count = items.length;
  const longest = Math.max(...items.map((item) => (item.detail ? ruler.width(item.detail, sizes.detail, 'body') : ruler.width(item.head, sizes.heading, 'title'))));
  const reach = (textX + (split ? headW + 0.35 : 0) + Math.min(bodyW, longest)) / width;
  const thin = Math.max(0, 0.65 - reach) * 0.9;
  return option(name, each * count + gap * (count - 1), (x, y, w, h) => {
    const row = spread(h, count, gap);
    const dotX = x + side + (leadW ? leadW + 0.2 : 0);
    const out = [];
    if (joined && count > 1) out.push({ type: 'rule', box: [dotX + dot / 2, y + row / 2, 0, h - row], color: 'secondary', width: 2 });
    items.forEach((item, i) => {
      const top = y + i * (row + gap);
      if (boxed) out.push({ type: 'card', box: [x, top, w, row], color: i + 1 === highlight ? 'dark' : 'surface' });
      else if (!joined && i) out.push({ type: 'rule', box: [x, top, w, 0], color: 'rule' });
      if (lead && item.label) out.push({ type: 'text', role: 'label', text: item.label, size: sizes.heading, color: 'primary', align: 'right', box: [x + side, top, leadW, row] });
      if (dot) out.push({ type: 'dot', box: [dotX, top + (row - dot) / 2, dot, dot], ...(lead ? {} : { text: numeral(counted + i + 1, item) }), size: sizes.detail });
      const { head, detail } = measured[i];
      if (split) {
        out.push({ type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading, box: [x + textX, top, headW, row] });
        out.push({ type: 'text', text: item.detail, size: sizes.detail, box: [x + textX + headW + 0.35, top, bodyW, row] });
        return;
      }
      const start = top + (row - inner[i]) / 2;
      if (item.head) out.push({ type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading, valign: 'top', box: [x + textX, start, textW, head] });
      if (item.detail) out.push({ type: 'text', text: item.detail, size: sizes.detail, valign: 'top', box: [x + textX, start + (head ? head + 0.04 : 0), textW, detail] });
    });
    return out;
  }, { pref: pref - thin, max: boxed ? each * count * GROW + gap * (count - 1) : each * count * 1.3 });
}

/** Two side-by-side halves of a row stack, numbered straight through. */
function twoStacks(name, ruler, items, width, t, options) {
  const half = Math.ceil(items.length / 2);
  const w = spread(width, 2, COLUMN_GAP);
  const parts = [items.slice(0, half), items.slice(half)].map((part, i) => rowStack(name, ruler, part, w, t, { ...options, start: (options.start ?? 0) + i * half }));
  const rowH = parts[0].h / half;
  const need = Math.max(rowH, parts[1].h / (items.length - half)) * half;
  return option(name, need, (x, y, _w, h) => parts.flatMap((part, i) => {
    const count = i ? items.length - half : half;
    return part.draw(x + i * (w + COLUMN_GAP), y, w, (h / half) * count);
  }), { pref: options.pref, max: need * 1.3 });
}

const rowsOf = (count) => [Math.ceil(count / 2), Math.floor(count / 2)];

const blocks = {
  cards(block, ruler, width, t) {
    const items = readItems(block, 2, 8);
    const n = items.length;
    const options = [];
    if (spread(width, n, GUTTER) >= 2.1) options.push(cardGrid('card-row', ruler, items, [n], width, t, block.highlight, 0));
    if (n >= 4 && spread(width, rowsOf(n)[0], GUTTER) >= 2.1) options.push(cardGrid('card-grid', ruler, items, rowsOf(n), width, t, block.highlight, -0.05));
    if (n <= 6) options.push(rowStack('card-rows', ruler, items, width, t, { boxed: true, highlight: block.highlight, pref: -0.12 }));
    return options;
  },

  list(block, ruler, width, t) {
    const items = readItems(block, 2, 8);
    const mark = block.numbered !== false && items.every((item) => item.head);
    const options = [rowStack('list', ruler, items, width, t, { mark, pref: 0, start: block.start })];
    if (items.length >= 4 && width > 9) options.push(twoStacks('list-columns', ruler, items, width, t, { mark, pref: -0.05, start: block.start }));
    return options;
  },

  steps(block, ruler, width, t) {
    const items = readItems(block, 2, 7);
    if (items.some((item) => !item.head)) fail('Each steps item needs a heading: ["Heading", "Detail"].');
    const options = [rowStack('step-path', ruler, items, width, t, { mark: true, joined: true, pref: -0.08, start: block.start })];
    const n = items.length;
    const w = spread(width, n, 0.08);
    if (w >= 1.65) options.push(chevrons(ruler, items, w, width, t));
    return options;
  },

  timeline(block, ruler, width, t) {
    const items = readItems(block, 2, 8).map(({ label, head, detail }) => (label ? { label, head, detail } : { label: head, detail }));
    if (items.some((item) => !item.label || !(item.head || item.detail))) fail('Each timeline item is ["Date", "What happens"], or {"label": "Date", "head", "detail"}.');
    const options = [rowStack('timeline-path', ruler, items, width, t, { joined: true, lead: true, pref: -0.08 })];
    if (spread(width, items.length, 0.3) >= 1.6) options.push(dateLine(ruler, items, width, t));
    return options;
  },

  metrics(block, ruler, width, t) {
    const items = readItems(block, 1, 4);
    if (items.some((item) => !item.head)) fail('Each metrics item is ["Value", "What it measures"].');
    if (items.length === 1) return [heroMetric(ruler, items[0], width, t)];
    const options = [metricCards('metric-row', ruler, items, items.length, width, t, block.highlight, spread(width, items.length, GUTTER) < 2.2 ? -0.3 : 0)];
    if (width < 8) options.push(metricCards('metric-stack', ruler, items, 1, width, t, block.highlight, -0.05));
    return options;
  },

  compare(block, ruler, width, t) {
    const sides = [block.left, block.right].map((side) => {
      if (typeof side?.title !== 'string' || !Array.isArray(side.points) || side.points.length < 1 || side.points.length > 6) {
        fail('compare needs left and right, each {"title": "...", "points": ["...", up to 6]}.');
      }
      return side;
    });
    return [comparePanels(ruler, sides, width, t, block.highlight)];
  },

  table(block, ruler, width, t) {
    const { header, rows } = block;
    if (!Array.isArray(header) || !header.length || !Array.isArray(rows) || !rows.length || rows.length > 24 ||
        rows.some((row) => !Array.isArray(row) || row.length !== header.length)) {
      fail('A table needs a header and 1–24 rows, each with one cell per header column.');
    }
    if (rows.length > 12) throw new TooMuch('A table takes 1–12 rows on one slide.');
    return [dataTable(ruler, header.map(String), rows.map((row) => row.map(String)), width, t)];
  },

  text(block, ruler, width, t) {
    const sizes = sizesAt(t);
    const size = block.lead ? sizes.heading : sizes.body;
    const h = ruler.height(block.text, width, size, 'body');
    return [option('text', h, (x, y, w) => [{ type: 'text', text: block.text, size, valign: 'top', box: [x, y, w, h * 1.02] }], { max: h })];
  },

  note(block, ruler, width, t) {
    const size = sizesAt(t).body;
    const inner = width - 0.6;
    const h = ruler.height(block.text, inner, size, 'strong') + 0.44;
    return [option('note', h, (x, y, w, tall) => [
      { type: 'card', box: [x, y, w, tall], color: block.color ?? 'dark' },
      { type: 'text', role: 'label', text: block.text, size, box: [x + 0.3, y, inner, tall] },
    ], { max: h * 1.15 })];
  },

  quote(block, ruler, width, t) {
    const size = clamp(28 * t, 20, 40);
    const by = block.by ? 0.5 : 0;
    const h = ruler.height(block.text, width, size, 'title');
    return [option('quote', h + by, (x, y, w) => [
      { type: 'text', role: 'subhead', face: 'title', text: block.text, size, valign: 'top', color: 'primary', box: [x, y, w, h * 1.02] },
      ...(block.by ? [{ type: 'text', text: `— ${block.by}`, size: 16, color: 'muted', box: [x, y + h + 0.12, w, 0.38] }] : []),
    ], { max: h + by })];
  },

  bars: (block, ruler, width, t) => [captioned(ruler, width, block, block.series, 0.55 * (block.items?.length ?? 2) + 0.6, 2.4, t)],
  line: (block, ruler, width, t) => [captioned(ruler, width, block, block.series?.length === 1 ? block.series[0].name : null, 3, 3, t)],
  image: (block) => [stretchy(block, 2, 2)],
  figure: (block) => [stretchy(block, 2.4, 2.4)],
  infographic: (block, _ruler, width) => {
    if (width < 8) fail('An infographic needs the full page width: put it on a page without columns.');
    return [stretchy(nativeKinds[block.kind] ? { ...block, minSize: 12, tolerance: 1.5 } : block, 4, 4)];
  },
};

/** Charts and pictures: they need a minimum height and take whatever the other blocks leave. */
function stretchy(block, wanted, least) {
  return option(block.type, Math.max(least, Math.min(3.4, wanted)), (x, y, w, h) => [{ ...block, box: [x, y, w, h] }], { max: 99 });
}

/** A chart under a line naming what it measures, which the chart itself does not show. */
function captioned(ruler, width, block, caption, wanted, least, t) {
  const chart = stretchy(block, wanted, least);
  if (typeof caption !== 'string') return chart;
  const size = sizesAt(t).label + 1;
  const words = `${caption}${block.cites ?? ''}`;
  const line = ruler.height(words, width, size, 'strong') + 0.1;
  return option(block.type, chart.h + line, (x, y, w, h) => [
    { type: 'text', role: 'label', text: words, size, color: 'muted', valign: 'top', box: [x, y, w, line] },
    ...chart.draw(x, y + line, w, h - line),
  ], { max: chart.max });
}

function chevrons(ruler, items, w, width, t) {
  const sizes = sizesAt(t);
  const pad = 0.16;
  const headH = Math.max(...items.map((item) => ruler.height(item.head, w - 2 * ARROW_POINT - 0.2, sizes.heading, 'strong'))) + 0.3;
  const detailH = Math.max(...items.map((item) => (item.detail ? ruler.height(item.detail, w - 2 * pad - 0.1, sizes.detail, 'body') + 2 * pad : 0)));
  const between = detailH ? 0.14 : 0;
  return option('step-arrows', headH + between + detailH, (x, y, _w, h) => {
    const extra = h - headH - between - detailH;
    const head = headH + extra * 0.35;
    return items.flatMap((item, i) => {
      const left = x + i * (w + 0.08);
      return [
        { type: 'arrow', first: i === 0, box: [left, y, w, head], text: item.head, size: sizes.heading, color: 'primary', margin: [6, 6, 0, 0] },
        ...(item.detail ? [{ type: 'card', box: [left, y + head + between, w - 0.1, h - head - between], pad, body: item.detail, sizes: { body: sizes.detail } }] : []),
      ];
    });
  }, { pref: 0.05 });
}

function dateLine(ruler, items, width, t) {
  const sizes = sizesAt(t);
  const w = spread(width, items.length, 0.3);
  const dateH = Math.max(...items.map((item) => ruler.height(item.label, w, sizes.heading, 'strong')));
  const heads = items.map((item) => (item.head ? ruler.height(item.head, w, sizes.heading - 2, 'title') + 0.04 : 0));
  const headH = Math.max(...heads);
  const detailH = Math.max(...items.map((item) => (item.detail ? ruler.height(item.detail, w, sizes.detail, 'body') : 0)));
  const natural = dateH + 0.66 + headH + detailH;
  // Dates that wrap, or text in thin columns, read better as rows down the page.
  const thin = ruler.design && (w < 2.1 || items.some((item) => ruler.lines(item.label, w, sizes.heading, 'strong')?.length > 1));
  return option('timeline-line', natural, (x, y, _w, h) => {
    const extra = (h - natural) / 2;
    const lineY = y + dateH + 0.33 + extra;
    const textY = lineY + 0.33 + extra;
    return [
      { type: 'rule', box: [x, lineY, width, 0], color: 'secondary', width: 2.5 },
      ...items.flatMap((item, i) => {
        const left = x + i * (w + 0.3);
        return [
          { type: 'text', role: 'label', text: item.label, size: sizes.heading, color: 'primary', valign: 'bottom', box: [left, y, w, dateH] },
          { type: 'dot', box: [left, lineY - 0.11, 0.22, 0.22] },
          ...(item.head ? [{ type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading - 2, valign: 'top', box: [left, textY, w, headH] }] : []),
          ...(item.detail ? [{ type: 'text', text: item.detail, size: sizes.detail, valign: 'top', box: [left, textY + headH, w, detailH] }] : []),
        ];
      }),
    ];
  }, { pref: thin ? -0.45 : 0.02, max: natural * (ruler.design ? 1.15 : 1.35) });
}

/** The largest size, up to `limit`, at which every value stays on one line. */
function valueSize(ruler, values, width, limit) {
  const widest = Math.max(...values.map((value) => ruler.width(value, 100, 'title')));
  return Math.max(20, Math.min(limit, Math.floor((100 * width) / widest)));
}

function heroMetric(ruler, item, width, t) {
  const size = valueSize(ruler, [item.head], width, clamp(96 * t, 72, 130));
  const valueH = ruler.height(item.head, width + 1, size, 'title');
  const labelSize = clamp(22 * t, 16, 28);
  const labelW = Math.min(width, 8);
  const labelH = item.detail ? ruler.height(item.detail, labelW, labelSize, 'body') + 0.1 : 0;
  return option('hero', valueH + labelH, (x, y, w) => [
    { type: 'text', role: 'hero', text: item.head, size, color: 'primary', box: [x, y, w, valueH] },
    ...(item.detail ? [{ type: 'text', text: item.detail, size: labelSize, valign: 'top', box: [x, y + valueH + 0.05, labelW, labelH] }] : []),
  ], { max: valueH + labelH });
}

function metricCards(name, ruler, items, columns, width, t, highlight, pref) {
  const sizes = sizesAt(t);
  const pad = 0.28;
  const rows = items.length / columns;
  const w = spread(width, columns, GUTTER);
  const size = valueSize(ruler, items.map((item) => item.head), w - 2 * pad, clamp(60 * t, 40, 80));
  const valueH = Math.max(...items.map((item) => ruler.height(item.head, w, size, 'title')));
  const labelH = Math.max(...items.map((item) => (item.detail ? ruler.height(item.detail, w - 2 * pad, sizes.body, 'body') + 0.06 : 0)));
  const each = valueH + labelH + 2 * pad;
  return option(name, each * rows + GUTTER * (rows - 1), (x, y, _w, h) => {
    const tall = spread(h, rows, GUTTER);
    return items.flatMap((item, i) => {
      const left = x + (i % columns) * (w + GUTTER);
      const top = y + Math.floor(i / columns) * (tall + GUTTER);
      const start = top + (tall - valueH - labelH) / 2;
      return [
        { type: 'card', box: [left, top, w, tall], color: i + 1 === highlight ? 'dark' : 'surface' },
        { type: 'text', role: 'metric', text: item.head, size, face: 'title', color: i + 1 === highlight ? 'accent' : 'primary', box: [left + pad, start, w - 2 * pad, valueH] },
        ...(item.detail ? [{ type: 'text', text: item.detail, size: sizes.body, valign: 'top', box: [left + pad, start + valueH + 0.04, w - 2 * pad, labelH] }] : []),
      ];
    });
  }, { pref });
}

/** Two panels whose points line up row by row. */
function comparePanels(ruler, sides, width, t, highlight) {
  const sizes = sizesAt(t);
  const pad = 0.32;
  const w = spread(width, 2, GUTTER);
  const textW = w - 2 * pad - 0.28;
  const headH = Math.max(...sides.map((side) => ruler.height(side.title, w - 2 * pad, sizes.heading + 2, 'title')));
  const count = Math.max(...sides.map((side) => side.points.length));
  const rowH = Array.from({ length: count }, (_, i) => Math.max(...sides.map((side) => (side.points[i] ? ruler.height(side.points[i], textW, sizes.body, 'body') : 0))));
  const gap = 0.14 * t;
  const natural = 2 * pad + headH + 0.2 + sum(rowH) + gap * (count - 1);
  return option('compare', natural, (x, y, _w, h) => {
    const more = (h - natural) / count;
    return sides.flatMap((side, s) => {
      const left = x + s * (w + GUTTER);
      const dark = highlight === (s ? 'right' : 'left');
      let top = y + pad + headH + 0.2 + more / 2;
      const out = [
        { type: 'card', box: [left, y, w, h], color: dark ? 'dark' : 'surface' },
        { type: 'text', role: 'subhead', face: 'title', text: side.title, size: sizes.heading + 2, color: dark ? 'accent' : 'primary', valign: 'top', box: [left + pad, y + pad, w - 2 * pad, headH] },
      ];
      side.points.forEach((point, i) => {
        const first = (ruler.size(point, sizes.body) * 1.2 * POINT) / 2;
        out.push({ type: 'dot', box: [left + pad, top + first - 0.05, 0.1, 0.1], ...(dark ? { color: 'accent' } : {}) });
        out.push({ type: 'text', text: point, size: sizes.body, valign: 'top', box: [left + pad + 0.28, top, textW, rowH[i]] });
        top += rowH[i] + gap + more;
      });
      return out;
    });
  });
}

function dataTable(ruler, header, rows, width, t) {
  const size = clamp(15 * t, 12, 19);
  const margin = 0.12;
  const columns = header.map((head, c) => {
    const cells = rows.map((row) => row[c]);
    const longest = Math.max(ruler.width(head, size, 'strong'), ...cells.map((cell) => ruler.width(cell, size, 'body')));
    const word = Math.max(...[head, ...cells].flatMap((cell) => cell.split(/\s+/).map((part) => part && ruler.width(part, size, 'strong')).filter(Boolean)));
    return { least: word + 2 * margin, want: longest + 2 * margin + 0.1, right: c > 0 && cells.every((cell) => numeric.test(cell.replace(citation, ''))) };
  });
  const least = sum(columns.map((column) => column.least));
  const want = sum(columns.map((column) => column.want));
  if (least > width) return option('table', Infinity, () => []);
  const share = want > width ? (width - least) / (want - least) : 1;
  const base = columns.map((column) => column.least + (column.want - column.least) * share);
  const spare = Math.max(0, width - sum(base)) / columns.length;
  const colW = base.map((w) => w + spare);
  const rowHeight = (row, style) => Math.max(...row.map((cell, c) => ruler.height(cell, colW[c] - 2 * margin, size, style))) + 0.18;
  const heights = [rowHeight(header, 'strong'), ...rows.map((row) => rowHeight(row, 'body'))];
  const natural = sum(heights);
  return option('table', natural, (x, y, w, h) => {
    const more = (h - natural) / heights.length;
    return [{ type: 'table', box: [x, y, w, h], header, rows, colW, rowH: heights.map((height) => height + more), size, align: columns.map((column) => (column.right ? 'right' : 'left')) }];
  }, { max: Math.min(natural * 1.7, natural + 0.22 * heights.length) });
}

/**
 * Pages that hold only a set of steps or dates, with or without a note under it, asked to use a library design instead. The
 * first of each kind in a deck gets one; dates stay as they are where the style sets them large itself (`drawsDates`); `designs: false` in the outline keeps them all plain.
 */
function dressPages(pages, hasDesign, drawsDates) {
  const kinds = { steps: 'process', ...(drawsDates ? {} : { timeline: 'timeline' }) };
  const used = new Set(pages.flatMap((page) => (page.flow ?? []).filter((block) => block.type === 'infographic').map((block) => block.kind)));
  return pages.map((page) => {
    const [block, ...others] = page.flow ?? [];
    const kind = kinds[block?.type];
    const noted = others.length === 1 && others[0].type === 'note';
    if (!kind || (others.length && !noted) || used.has(kind) || !block.items?.every((item) => Array.isArray(item) && item.length === 2)) return page;
    const design = { type: 'infographic', kind, items: block.items };
    if (!hasDesign(design, page)) return page;
    used.add(kind);
    return { ...page, flow: [design, ...others] };
  });
}

/** Every string a block will set, for one measuring call. */
function textsOf(value) {
  if (typeof value === 'string') return [value];
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (value && typeof value === 'object') return [...Object.values(value).flatMap(textsOf), ...(value.cites ? textsOf(value.series).map((name) => `${name}${value.cites}`) : [])];
  return [];
}

function readColumns(page) {
  if (page.columns === undefined) return [{ width: 1, flow: page.flow }];
  if (!Array.isArray(page.columns) || page.columns.length !== 2) fail('columns takes two: [{"width": 5, "flow": [...]}, {"width": 7, "flow": [...]}].');
  return page.columns;
}

const styled = styledBlocks({ GUTTER, PARAGRAPH_GAP, blocks, clamp, fail, numeral, option, readItems, sizesAt, spread, UNIT });
const arrangements = (block, ruler, width, t) => ((ruler.design && !ruler.dense && styled[block.type]) || blocks[block.type])(block, ruler, width, t);

/** Every way to pick one arrangement per block. */
const combinations = (lists) => lists.reduce((all, list) => all.flatMap((chosen) => list.map((next) => [...chosen, next])), [[]]);

/** Arrangements that look the same everywhere, so using one again is no repetition. */
const PLAIN = new Set(['note', 'text']);
/** Before the first page: no arrangement has been used, on the page before or on any other. */
const UNSEEN = { last: [], seen: new Map() };

/** The best arrangement of one column at one type scale, or null when none fits. */
function arrange(flow, ruler, width, t, height, previous) {
  const lists = flow.map((block) => arrangements(block, ruler, width, t).filter((choice) => Number.isFinite(choice.h)));
  let best = null;
  for (const chosen of combinations(lists)) {
    const gaps = GAP * (chosen.length - 1);
    const natural = sum(chosen.map((choice) => choice.h)) + gaps;
    if (natural > height) continue;
    const fill = Math.min(1, (sum(chosen.map((choice) => choice.max)) + gaps) / height);
    const repeat = Math.max(0, ...chosen.filter(({ name }) => !PLAIN.has(name)).map(({ name }) => Math.min(0.6, 0.16 * (previous.seen.get(name) ?? 0)) + (previous.last.includes(name) ? 0.1 : 0)));
    const score = 0.5 * t + 1.1 * fill + sum(chosen.map((choice) => choice.pref)) / chosen.length - repeat;
    if (!best || score > best.score) best = { chosen, natural, gaps, score };
  }
  return best;
}

/** Shares a column's spare height: charts and pictures first, then the other blocks up to their limit. */
function stretch(chosen, spare) {
  const heights = chosen.map((choice) => choice.h);
  for (const open of [chosen.map((choice) => choice.max === 99), chosen.map((choice) => choice.max !== 99)]) {
    const room = chosen.map((choice, i) => (open[i] ? choice.max - heights[i] : 0));
    const total = sum(room);
    if (total <= 0 || spare <= 0) continue;
    const used = Math.min(spare, total);
    room.forEach((r, i) => { heights[i] += used * (r / total); });
    spare -= used;
  }
  return { heights, spare };
}

/** The elements with text boxes narrowed where a citation would otherwise start a line. */
function tuckCitations(elements, ruler) {
  return elements.map((item) => {
    if (item.type !== 'text' || !item.size || item.unit || item.address || (item.align ?? 'left') !== 'left') return item;
    const [x, y, w, h] = item.box;
    const style = item.face ?? (item.role === 'label' ? 'strong' : 'body');
    return { ...item, box: [x, y, ruler.tucked(item.text, w, item.size, style), h] };
  });
}

function checkFlow(flow) {
  if (!Array.isArray(flow) || !flow.length || flow.length > 4) fail('flow takes 1–4 blocks.');
  flow.forEach((block) => {
    if (!Object.hasOwn(blocks, block?.type)) fail(`Unknown flow block "${block?.type}"; use one of ${Object.keys(blocks).join(', ')}.`);
    if (['text', 'note', 'quote'].includes(block.type) && typeof block.text !== 'string') fail(`${block.type} needs "text".`);
  });
}

/** The largest of `sizes` at which the title fits its width in this height; null when none does. */
function titleFit(title, ruler, width, sizes, most) {
  const size = sizes.find((candidate) => ruler.height(title, width, candidate, 'title') <= most);
  return size ? { size, h: ruler.height(title, width, size, 'title') } : null;
}

/** The narrowest box that keeps the title's number of lines, so that its last line is not a lone word. */
function balanced(title, ruler, width, size) {
  const count = ruler.lines(title, width, size, 'title')?.length ?? 1;
  if (!ruler.design || count < 2) return width;
  let best = width;
  for (let w = width - 0.15; w > width * 0.5 && ruler.lines(title, w, size, 'title')?.length === count; w -= 0.15) best = w;
  return Math.min(width, best + 0.1);
}

const titleSizes = (ruler, most) => (ruler.design ? [most, 40, 38, 36, ...TITLE_SIZES] : TITLE_SIZES).filter((size) => size <= most);

/** One title size for the pages of a styled deck: the largest that at least three in four of them fit at. */
function sharedTitleSize(titles, ruler) {
  const fits = titles.map((title) => titleFit(title, ruler, HEADING.w, titleSizes(ruler, 40), DESIGNED_TITLE)?.size ?? 24).sort((a, b) => b - a);
  return fits.length ? Math.max(28, fits[Math.floor((fits.length - 1) * 0.75)]) : 40;
}

/** The page's heading, anchored to the top at the largest size that fits two lines, and where content goes. */
function topFrame(page, ruler) {
  const fit = titleFit(page.title, ruler, HEADING.w, titleSizes(ruler, ruler.titleSize ?? 34), ruler.design ? DESIGNED_TITLE : HEADING.h);
  if (!fit) fail('The title is longer than two lines: shorten it.');
  const top = HEADING.y + fit.h + 0.35;
  return { heading: { box: [HEADING.x, HEADING.y, balanced(page.title, ruler, HEADING.w, fit.size), fit.h], role: 'title', size: fit.size, valign: 'top' }, page, area: { x: PAGE.x, w: PAGE.w, top, bottom: PAGE.bottom }, extra: [] };
}

const SIDE = { panel: 4.35, x: 4.95, w: 7.73, top: 0.7, bottom: 6.8, text: { x: 0.6, y: 0.75, w: 3.35, bottom: 6.7 } };

/** A colour panel down one side with the title on it, and a closing note under the title when there is room. */
function sideFrame(page, ruler, right = false) {
  const edge = right ? 40 / 3 - SIDE.panel : 0;
  const { y, w, bottom } = SIDE.text;
  const x = edge + (right ? 0.5 : SIDE.text.x);
  const fit = titleFit(page.title, ruler, w, [38, 36, 34, 32, 30, 28, 26, 24], 3.9);
  if (!fit) return null;
  const heading = { box: [x, y, w, fit.h], role: 'title', size: fit.size, valign: 'top' };
  const last = page.flow.at(-1);
  const extra = [{ type: 'panel', box: [edge, 0, SIDE.panel, 7.5], kind: 'bold' }];
  let end = y + fit.h;
  let shown = page;
  if (page.flow.length > 1 && ['note', 'text'].includes(last.type)) {
    const noteH = ruler.height(last.text, w, 16, 'body');
    if (end + 0.35 + noteH <= bottom) {
      extra.push({ type: 'text', text: last.text, size: 16, color: 'white', valign: 'top', box: [x, end + 0.35, w, noteH] });
      end += 0.35 + noteH;
      shown = { ...page, flow: page.flow.slice(0, -1) };
    }
  }
  return {
    heading, page: shown, area: { x: right ? PAGE.x : SIDE.x, w: SIDE.w, top: SIDE.top, bottom: SIDE.bottom }, extra,
    ...(right ? { numberX: edge - 0.95 } : {}), panel: { at: [edge, SIDE.panel], kind: 'bold', room: 7.5 - end - 0.35 },
  };
}

const BAND = { title: 9.3, above: 0.5, below: 0.45, least: 1.75 };

/** A colour band across the top with the title on it. */
function bandFrame(page, ruler) {
  const fit = titleFit(page.title, ruler, BAND.title, titleSizes(ruler, ruler.titleSize ?? 38), DESIGNED_TITLE);
  if (!fit) return null;
  const tall = Math.max(BAND.least, BAND.above + fit.h + BAND.below);
  return {
    heading: { box: [HEADING.x, (tall - fit.h) / 2, balanced(page.title, ruler, BAND.title, fit.size), fit.h], role: 'title', size: fit.size, valign: 'top' }, page,
    area: { x: PAGE.x, w: PAGE.w, top: tall + 0.4, bottom: PAGE.bottom }, extra: [{ type: 'panel', box: [0, 0, 40 / 3, tall], kind: 'bold' }],
    panel: { at: [0, 40 / 3], tall, kind: 'bold', room: tall },
  };
}

const frames = { side: sideFrame, band: bandFrame, right: (page, ruler) => sideFrame(page, ruler, true) };

const FIGURE_PANEL = 5.9;
/** Widths tried for a photo, so that fuller slides keep theirs, each with the smallest type accepted beside it. */
const PHOTO_PANELS = [[FIGURE_PANEL, WITH_FIGURE], [4.3, WITH_FIGURE], [3.6, SCALES.at(-1)]];

/** The same for a drawing, which needs more width to be worth its place. */
const FIGURE_PANELS = [[FIGURE_PANEL, WITH_LARGE_FIGURE], [4.7, WITH_FIGURE]];

/** A drawing on a full-height pastel panel at one side, or a photo that fills it, with the title and content beside it. */
function figureFrame(page, ruler) {
  const at = page.columns.findIndex(({ flow }) => flow.length === 1 && flow[0].type === 'figure');
  const [figure] = page.columns[at].flow;
  const wide = figure.panelWidth ?? FIGURE_PANEL;
  const x = at ? 40 / 3 - wide : 0;
  const area = { x: at ? PAGE.x : wide + 0.55, w: 40 / 3 - wide - PAGE.x - 0.55, bottom: PAGE.bottom };
  const fit = titleFit(page.title, ruler, area.w, titleSizes(ruler, Math.min(36, ruler.titleSize ?? 36)), 2);
  if (!fit) return null;
  const { columns, ...rest } = page;
  const kind = figure.photo ? 'photo' : 'pale';
  const side = [x, 0, wide, 7.5];
  return {
    heading: { box: [area.x, 0.6, balanced(page.title, ruler, area.w, fit.size), fit.h], role: 'title', size: fit.size, valign: 'top' }, page: { ...rest, flow: columns[1 - at].flow },
    area: { ...area, top: 0.6 + fit.h + 0.35 }, panel: { at: [x, wide], kind },
    // The page number would not read over a photo, so it stands beside one on the right.
    ...(figure.photo && at ? { numberX: x - 0.95 } : {}),
    extra: figure.photo ? [{ ...figure, box: side }] : [{ type: 'panel', box: side, kind }, { ...figure, box: [x + 0.2, 0.9, wide - 0.4, 5.7] }],
  };
}

function frameFor(page, ruler) {
  const framed = ruler.design && ((page.frame && frames[page.frame](page, ruler)) || (page.columns?.length === 2 && page.columns.some(({ flow }) => flow?.length === 1 && flow[0].type === 'figure') && figureFrame(page, ruler)));
  return framed || topFrame(page, ruler);
}

/** Kinds this module can draw itself when no library design fits the items. */
const nativeKinds = { process: 'steps', timeline: 'timeline', list: 'list', stats: 'metrics' };
const mapBlocks = (page, change) => (page.columns
  ? { ...page, columns: page.columns.map((column) => ({ ...column, flow: column.flow.map(change) })) }
  : { ...page, flow: page.flow.map(change) });

/** The page with the library designs that `unusable` picks replaced by this module's own drawing, where it has one. */
function withoutDesigns(page, unusable) {
  return mapBlocks(page, (block) => (block.type === 'infographic' && nativeKinds[block.kind] && unusable(block) ? { ...block, type: nativeKinds[block.kind] } : block));
}

/**
 * Positions a flow page. Returns its heading and elements, and the arrangement names used, which
 * later pages avoid repeating. `previous` holds the names on the page before, and how many pages so far used each.
 */
function layoutFlow(given, ruler, previous = UNSEEN, largest = Infinity) {
  readColumns(given).forEach((column) => checkFlow(column.flow));
  const { heading, page, area, extra, panel, numberX } = frameFor(given, ruler);
  const { top } = area;
  const columns = readColumns(page);
  columns.forEach((column) => checkFlow(column.flow));
  const height = area.bottom - top;
  const total = sum(columns.map((column) => column.width ?? 1));
  const widths = columns.map((column) => ((area.w - COLUMN_GAP * (columns.length - 1)) * (column.width ?? 1)) / total);

  let best = null;
  for (const t of SCALES.filter((scale) => scale <= largest)) {
    const plans = columns.map((column, i) => arrange(columns.length > 1 && !i ? column.flow.map((block) => (block.type === 'metrics' ? { ...block, first: true } : block)) : column.flow, ruler, widths[i], t, height, previous));
    if (plans.includes(null)) continue;
    const score = sum(plans.map((plan) => plan.score)) / plans.length;
    if (!best || score > best.score) best = { plans, score, t };
  }
  if (!best) throw new TooMuch('The content does not fit one slide even at the smallest readable size: shorten it, or move part to another slide.');

  // A panel beside other content is as tall as that content, not as tall as the page.
  const matching = best.plans.map(({ chosen }) => columns.length > 1 && chosen.some(({ match }) => match));
  const open = best.plans.map((plan) => stretch(plan.chosen, height - plan.natural));
  const reach = Math.max(0, ...open.flatMap(({ spare }, i) => (matching[i] ? [] : [height - spare])));
  const settled = best.plans.map((plan, i) => {
    if (!matching[i] || !reach) return open[i];
    const target = Math.max(plan.natural, reach);
    const { heights, spare } = stretch(plan.chosen.map((choice) => (choice.match ? { ...choice, max: 99 } : choice)), target - plan.natural);
    return { heights, spare: spare + height - target };
  });
  // Text beside a picture or a chart is centred against it.
  const pictures = ruler.design ? ['figure', 'image', 'bars', 'line'] : ['figure'];
  const beside = columns.length > 1 && columns.some((column) => pictures.includes(column.flow[0].type) && (ruler.design || column.flow.length === 1)) || matching.includes(true);
  const least = Math.min(...settled.map((column) => column.spare)) * (panel?.kind === 'bold' ? 0.5 : 0.4);
  let x = area.x;
  const drawnElements = settled.flatMap(({ heights }, c) => {
    let y = top + (beside ? settled[c].spare * 0.5 : least);
    const left = x;
    x += widths[c] + COLUMN_GAP;
    return best.plans[c].chosen.flatMap((choice, i) => {
      const drawn = choice.draw(left, y, widths[c], heights[i]);
      y += heights[i] + GAP;
      return drawn;
    });
  });
  return { heading, elements: [...extra, ...drawnElements], panel, footX: area.x, numberX, names: best.plans.flatMap((plan) => plan.chosen.map((choice) => choice.name)), scale: best.t };
}

const half = (list) => Math.ceil(list.length / 2);
const cut = (list) => [list.slice(0, half(list)), list.slice(half(list))];

/** A block as two that carry on from each other, or null when it only makes sense whole. */
function splitBlock(block) {
  if (['cards', 'list', 'steps', 'timeline'].includes(block.type) && block.items?.length >= 4) {
    const [first, second] = cut(block.items);
    const { highlight, ...rest } = block;
    const start = block.start ?? 0;
    return [
      { ...rest, items: first, ...(highlight <= first.length ? { highlight } : {}) },
      { ...rest, items: second, start: start + first.length, ...(highlight > first.length ? { highlight: highlight - first.length } : {}) },
    ];
  }
  if (block.type === 'table' && block.rows?.length >= 4) return cut(block.rows).map((rows) => ({ ...block, rows }));
  if (block.type === 'text' && block.text.includes('\n')) return cut(block.text.split('\n').filter((line) => line.trim())).map((lines) => ({ ...block, text: lines.join('\n') }));
  if (block.type === 'compare' && Math.min(block.left?.points?.length, block.right?.points?.length) >= 2) {
    const [left, right] = [cut(block.left.points), cut(block.right.points)];
    return [0, 1].map((i) => ({ ...block, left: { ...block.left, points: left[i] }, right: { ...block.right, points: right[i] } }));
  }
  return null;
}

/** Where a page can be divided: between its columns or main blocks, or inside a block that continues. */
function divisions(page) {
  if (page.columns) return [page.columns.map((column) => column.flow)];
  const { flow } = page;
  const main = (blocks) => blocks.some((block) => !['text', 'note'].includes(block.type));
  const between = flow.map((_, i) => [flow.slice(0, i), flow.slice(i)]).filter((parts) => parts.every(main));
  const inside = flow.flatMap((block, i) => {
    const parts = splitBlock(block);
    return parts ? [[[...flow.slice(0, i), parts[0]], [parts[1], ...flow.slice(i + 1)]]] : [];
  });
  return [...inside, ...between];
}

function splitTitles(title) {
  return bangla.test(title) ? [`${title} (১/২)`, `${title} (২/২)`] : [`${title} (1/2)`, `${title} (2/2)`];
}

/**
 * The page as slides: one when it fits, else two at one shared type size. Each is { page, layout }.
 * Sources stay on both slides; speaker notes stay with the first.
 */
function layoutPages(page, ruler, previous, splittable) {
  try {
    return placePages(page, ruler, previous, splittable);
  } catch (error) {
    // A library design needs a set height; this module's own drawing of the same items takes only what they need.
    const own = error instanceof TooMuch || error.cause instanceof TooMuch ? withoutDesigns(page, () => true) : page;
    if (JSON.stringify(own) !== JSON.stringify(page)) return layoutPages(own, ruler, previous, splittable);
    // The plain drawing is denser than the designed one, so it is the last resort.
    if (!ruler.design || ruler.dense || !(error instanceof TooMuch || error.cause instanceof TooMuch)) throw error;
    ruler.dense = true;
    try {
      return placePages(page, ruler, previous, splittable);
    } finally {
      ruler.dense = false;
    }
  }
}

/** Blocks that read well in the wider column next to one or two large numbers, with the most items each may have there. */
const NEXT_TO_NUMBER = { timeline: 5, list: 4, cards: 4, steps: 5, bars: 8, line: 16, table: 1 };

/** The page with its one or two numbers on a panel beside its other block, instead of alone on a line; null when it has no such pair. */
function besideNumber({ flow, ...rest }) {
  if (!flow) return null;
  const main = flow.filter(({ type }) => !PLAIN.has(type));
  const closing = flow.slice(-1).filter(({ type }) => PLAIN.has(type));
  if (main.length !== 2 || main.length + closing.length !== flow.length) return null;
  const at = main.findIndex((block) => block.type === 'metrics' && block.items?.length <= 2);
  const other = main[1 - at];
  if (at < 0 || !Object.hasOwn(NEXT_TO_NUMBER, other.type) || (other.items?.length ?? 1) > NEXT_TO_NUMBER[other.type]) return null;
  const columns = [{ width: 7.7, flow: [other, ...closing] }, { width: 4.2, flow: [main[at]] }];
  return { ...rest, columns: at ? columns : columns.reverse() };
}

function placePages(page, ruler, previous, splittable) {
  if (page.frame) {
    const { frame, ...top } = page;
    try {
      const layout = layoutFlow(page, ruler, previous);
      if (layout.panel && layout.scale >= WITH_FIGURE) return [{ page, layout }];
    } catch (error) {
      if (!(error instanceof TooMuch)) throw error;
    }
    return placePages(top, ruler, previous, splittable);
  }
  if (page.plain) {
    const { plain, ...drawn } = page;
    const photo = readColumns(drawn).some(({ flow }) => flow.some((block) => block.photo));
    const tries = ruler.design
      ? (photo ? PHOTO_PANELS : FIGURE_PANELS).map(([panelWidth, smallest]) => [mapBlocks(drawn, (block) => (block.type === 'figure' ? { ...block, panelWidth } : block)), smallest])
      : [[drawn, WITH_FIGURE]];
    for (const [one, smallest] of tries) {
      try {
        const layout = layoutFlow(one, ruler, previous);
        if (layout.scale >= smallest) return [{ page: one, layout }];
      } catch (error) {
        if (!(error instanceof TooMuch)) throw error;
      }
    }
    return placePages(plain, ruler, previous, splittable);
  }
  const beside = ruler.design && !ruler.dense && besideNumber(page);
  if (beside) {
    try {
      const layout = layoutFlow(beside, ruler, previous);
      if (layout.scale >= WITH_FIGURE) return [{ page: beside, layout }];
    } catch (error) {
      if (!(error instanceof TooMuch)) throw error;
    }
  }
  try {
    return [{ page, layout: layoutFlow(page, ruler, previous) }];
  } catch (error) {
    if (!(error instanceof TooMuch)) throw error;
    if (!splittable) throw new Error(`${error.message} The outline sets slideCount, so the page was not split.`, { cause: error });
    const titles = splitTitles(page.title);
    let best = null;
    for (const flows of divisions(page)) {
      const { columns, ...rest } = page;
      const pages = flows.map((flow, i) => ({ ...rest, flow, title: titles[i], ...(i ? { notes: undefined } : {}) }));
      try {
        const scale = Math.min(...pages.map((part) => layoutFlow(part, ruler).scale));
        if (!best || scale > best.scale) best = { scale, pages };
      } catch (part) {
        if (!(part instanceof TooMuch)) throw part;
      }
    }
    if (!best) throw error;
    return best.pages.map((part) => ({ page: part, layout: layoutFlow(part, ruler, UNSEEN, best.scale) }));
  }
}

module.exports = { ARROW_POINT, Ruler, UNIT, dressPages, layoutPages, sharedTitleSize, splitTitles, textsOf, tuckCitations, withoutDesigns };
