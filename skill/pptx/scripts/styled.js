const { isPeriods } = require('./overview-chart');

/**
 * The arrangements used by decks with a design style: coloured cards with icons, joined steps,
 * large numbers, facing panels and notes. Each block returns options in the same form as flow.js,
 * which measures and chooses between them.
 */
module.exports = function styledBlocks(kit) {
  const { GUTTER, PARAGRAPH_GAP, blocks, clamp, fail, numeral, option, readItems, spread, UNIT } = kit;
  /** Headings stay well under the page title and details under the headings, so that a slide has one loudest thing. */
  const sizesAt = (t) => ({ ...kit.sizesAt(t), heading: clamp(19 * t, 15, 23), detail: clamp(16 * t, 13, 18), body: clamp(17 * t, 14, 20) });
  /** A detail that wraps to more lines than this is in too narrow a column. */
  const LINES = 4;
  const cramped = (ruler, items, widths, size) => 0.09 * Math.max(0, ...items.map((item, i) => (item.detail ? (ruler.lines(item.detail, widths[i], size, 'body')?.length ?? 9) - LINES : 0)));
  /** The largest share by which a card may outgrow its text. */
  const ROOM = 1.22;
  const boxedIn = (ruler) => ruler.design.card !== 'none';
  const named = (block, ruler, low, high) => {
    const items = readItems(block, low, high);
    const icons = block.icons === false ? null : ruler.iconsFor(block, items);
    return items.map((item, i) => ({ ...item, icon: icons?.[i] ?? null }));
  };
  const badge = (item, i, box, count) => ({ type: 'badge', box, tone: i % 3, ...(item.icon ? { icon: item.icon } : { text: numeral(count + i + 1, item) }) });

  /** Heading over detail, measured and drawn as two text boxes. */
  function copy(ruler, item, width, sizes) {
    const head = item.head ? ruler.height(item.head, width, sizes.heading, 'title') : 0;
    const detail = item.detail ? ruler.height(item.detail, width, sizes.detail, 'body') : 0;
    const gap = head && detail ? PARAGRAPH_GAP * 0.8 : 0;
    return {
      h: head + gap + detail,
      head, gap,
      draw: (x, y, room = head) => [
        ...(item.head ? [{ type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading, valign: 'top', box: [x, y, width, head] }] : []),
        ...(item.detail ? [{ type: 'text', text: item.detail, size: sizes.detail, valign: 'top', box: [x, y + room + gap, width, detail] }] : []),
      ],
    };
  }

  /** Cards in rows. The badge stands over the text in narrow cards and beside it in wide ones. */
  function tiles(name, ruler, items, counts, width, t, { marked = true, start: count = 0, pref = 0, highlight = 0, open = false }) {
    const sizes = sizesAt(t);
    const boxed = boxedIn(ruler) && !open;
    const pad = boxed ? 0.3 * Math.min(1.2, t) : 0;
    const lead = boxed ? pad : 0.24;
    const mark = marked ? 0.62 * Math.min(1.2, t) : 0;
    const places = counts.flatMap((across, row) => Array.from({ length: across }, (_, col) => ({ row, col, w: spread(width, across, GUTTER) })));
    const rows = counts.length;
    // Rows of different counts all use the narrow form, so that their cards match.
    const mixed = new Set(counts).size > 1;
    const cells = items.map((item, i) => {
      const inner = places[i].w - 2 * pad;
      if (!mark) return { text: copy(ruler, item, inner, sizes), at: [0, 0], h: copy(ruler, item, inner, sizes).h };
      if (places[i].w >= 4.4 && !mixed) {
        const text = copy(ruler, item, inner - mark - 0.25, sizes);
        return { text, at: [mark + 0.25, 0], h: Math.max(mark, text.h), beside: true };
      }
      // In a grid the badge shares a line with the heading, which leaves the height to the detail.
      if (rows > 1 && item.head && item.detail) {
        const small = mark * 0.82;
        const head = ruler.height(item.head, inner - small - 0.18, sizes.heading, 'title');
        const detail = ruler.height(item.detail, inner, sizes.detail, 'body');
        const line = Math.max(small, head);
        return { inline: { small, head, detail, line, inner }, h: line + 0.12 + detail };
      }
      const text = copy(ruler, item, inner, sizes);
      return { text, at: [0, mark + 0.24], h: text.h + mark + 0.24 };
    });
    // In each row, the details start level with each other under the longest heading.
    counts.forEach((_, row) => {
      const beside = cells.filter((_cell, i) => places[i].row === row && !cells[i].beside);
      const [line, head] = ['line', 'head'].map((part) => Math.max(0, ...beside.map((cell) => (cell.inline ? cell.inline[part] : part === 'head' ? cell.text.head : 0))));
      beside.forEach((cell) => {
        if (cell.inline) {
          cell.h += line - cell.inline.line;
          cell.inline.line = line;
        } else if (cell.text.head && rows === 1) {
          cell.h += head - cell.text.head;
          cell.room = head;
        }
      });
    });
    const need = Math.max(...cells.map(({ h }) => h)) + pad + lead;
    // Rows of different widths take the height each needs; rows that match stay equal.
    const needs = counts.map((_, row) => (mixed ? Math.max(...cells.filter((_cell, i) => places[i].row === row).map(({ h }) => h)) + pad + lead : need));
    const total = needs.reduce((a, b) => a + b, 0);
    const between = GUTTER * (rows - 1);
    return option(name, total + between, (x, y, _w, h) => {
      const extra = (h - total - between) / rows;
      return items.flatMap((item, i) => {
        const { row, col, w } = places[i];
        const { beside, inline, text, at, room, h: tall } = cells[i];
        const each = needs[row] + extra;
        const [left, top] = [x + col * (w + GUTTER), y + needs.slice(0, row).reduce((a, b) => a + b + extra + GUTTER, 0)];
        const ground = boxed ? { type: 'card', box: [left, top, w, each], ...(highlight === i + 1 ? { filled: true } : { tone: i % 3 }) } : { type: 'rule', box: [left, top, w, 0], color: 'rule', width: 1.25 };
        const start = top + (beside ? (each - tall) / 2 + (boxed ? 0 : 0.06) : lead + (boxed ? Math.max(0, extra) * 0.4 : 0));
        if (inline) {
          const { small, head, detail, line, inner } = inline;
          return [
            ground, badge(item, i, [left + pad, start + (line - small) / 2, small, small], count),
            { type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading, box: [left + pad + small + 0.18, start + (line - head) / 2, inner - small - 0.18, head] },
            { type: 'text', text: item.detail, size: sizes.detail, valign: 'top', box: [left + pad, start + line + 0.12, inner, detail] },
          ];
        }
        return [
          ground, ...(mark ? [badge(item, i, [left + pad, beside ? start + (tall - mark) / 2 : start, mark, mark], count)] : []),
          ...text.draw(left + pad + at[0], start + at[1] + (beside ? (tall - text.h) / 2 : 0), ...(room ? [room] : [])),
        ];
      });
    }, { pref: pref - cramped(ruler, items, places.map(({ w }, i) => w - 2 * pad - (cells[i].beside ? mark + 0.25 : 0)), sizes.detail), max: total * (boxed ? ROOM : columnsOf(counts) === 1 ? 1.6 : 1.3) + between });
  }

  /** One item large on a solid card, the others stacked beside it. */
  function feature(name, ruler, items, key, width, t, pref) {
    const sizes = { ...sizesAt(t), heading: clamp(27 * t, 21, 32), detail: clamp(18 * t, 15, 21) };
    const w = width * 0.42;
    const pad = 0.4;
    const item = items[key];
    const others = items.filter((_, i) => i !== key);
    const mark = item.icon ? 0.95 : 0;
    const text = copy(ruler, item, w - 2 * pad, sizes);
    const need = text.h + (mark ? mark + 0.35 : 0) + 2 * pad;
    const side = tiles(name, ruler, others, perRow(others.length, 1), width - w - GUTTER, t, { marked: items[0].icon !== null });
    return option(name, Math.max(need, side.h), (x, y, _w, h) => {
      const start = y + (h - need) / 2 + pad;
      return [
        { type: 'card', box: [x, y, w, h], filled: true },
        ...(mark ? [{ type: 'badge', bare: true, icon: item.icon, box: [x + pad - 0.05, start, mark, mark] }] : []),
        ...text.draw(x + pad, start + (mark ? mark + 0.35 : 0)).map((part) => (part.role ? { ...part, color: 'onFilled' } : part)),
        ...side.draw(x + w + GUTTER, y, width - w - GUTTER, h),
      ];
    }, { pref: pref + side.pref, max: Math.max(need * 1.3, side.max) });
  }

  /** Short items as full-width rows: a large heading, and its detail in a column of its own, so that the lines reach across the page. */
  function ledger(ruler, items, width, t, { start: count = 0, highlight = 0 }) {
    const sizes = { heading: clamp(24 * t, 18, 30), detail: clamp(18 * t, 15, 22) };
    const boxed = boxedIn(ruler);
    const pad = boxed ? 0.32 : 0;
    const mark = 0.74 * Math.min(1.2, t);
    const headX = pad + mark + 0.32;
    const longest = Math.max(...items.map(({ head }) => ruler.width(head, sizes.heading, 'title')));
    const headW = Math.min(width * 0.36, longest + 0.1);
    const detailX = Math.max(headX + headW + 0.5, width * 0.3);
    const detailW = width - detailX - pad;
    const parts = items.map(({ head, detail }) => [ruler.height(head, headW, sizes.heading, 'title'), ruler.height(detail, detailW, sizes.detail, 'body')]);
    const each = Math.max(mark, ...parts.flat()) + (boxed ? 0.44 : 0.4);
    const between = (boxed ? GUTTER * 0.7 : 0) * (items.length - 1);
    return option('ledger', each * items.length + between, (x, y, _w, h) => {
      const row = (h - between) / items.length;
      return items.flatMap((item, i) => {
        const top = y + i * (row + between / Math.max(1, items.length - 1));
        return [
          boxed ? { type: 'card', box: [x, top, width, row], ...(highlight === i + 1 ? { filled: true } : { tone: i % 3 }) } : { type: 'rule', box: [x, top, width, 0], color: 'rule', width: 1.25 },
          badge(item, i, [x + pad, top + (row - mark) / 2, mark, mark], count),
          { type: 'text', role: 'subhead', face: 'title', text: item.head, size: sizes.heading, box: [x + headX, top, headW, row] },
          { type: 'text', text: item.detail, size: sizes.detail, box: [x + detailX, top, detailW, row] },
        ];
      });
    }, { pref: 0.02 - cramped(ruler, items, items.map(() => detailW), sizes.detail), max: each * items.length * (boxed ? 1.35 : 1.6) + between });
  }

  /** How far one-column rows fall short, on average, of two thirds of its width, where the right half of the page would stay empty. */
  const shortfall = (ruler, items, width, t) => {
    const sizes = sizesAt(t);
    const reach = items.map(({ head, detail }) => Math.min(width, 1 + Math.max(head ? ruler.width(head, sizes.heading, 'title') : 0, detail ? ruler.width(detail, sizes.detail, 'body') : 0)));
    return Math.max(0, 0.66 - reach.reduce((a, b) => a + b, 0) / items.length / width);
  };

  const columnsOf = (counts) => Math.max(...counts);
  const perRow = (count, columns) => Array.from({ length: Math.ceil(count / columns) }, (_, row) => Math.min(columns, count - row * columns));
  const even = (n) => [Math.ceil(n / 2), Math.floor(n / 2)];

  function cardOptions(ruler, items, width, t, options) {
    const n = items.length;
    const out = [];
    const key = options.highlight - 1;
    if (n >= 3 && n <= 5 && items[key]?.detail && width >= 7) out.push(feature('feature', ruler, items, key, width, t, 0.16));
    if (n <= 4 && spread(width, n, GUTTER) >= 2.2) out.push(tiles('tiles-row', ruler, items, [n], width, t, { ...options, pref: options.row ?? 0 }));
    // Items hung from thin lines: what a second page of cards turns to.
    if (boxedIn(ruler) && n >= 3 && n <= 4 && !items[key] && spread(width, n, GUTTER) >= 2.5) out.push(tiles('open-row', ruler, items, [n], width, t, { ...options, open: true, pref: (options.row ?? 0) - 0.05 }));
    if (n >= 4 && spread(width, even(n)[0], GUTTER) >= 2.4) out.push(tiles('tiles-grid', ruler, items, even(n), width, t, { ...options, pref: options.grid ?? 0 }));
    if (n >= 5 && n % 2 === 0 && width >= 7) out.push(tiles('tiles-pairs', ruler, items, perRow(n, 2), width, t, { ...options, pref: -0.06 }));
    const short = width > 9 && n <= 5 ? shortfall(ruler, items, width, t) : 0;
    if (short && items.every(({ head, detail }) => head && detail)) out.push(ledger(ruler, items, width, t, options));
    if (n <= 5) out.push(tiles('tiles-stack', ruler, items, perRow(n, 1), width, t, { ...options, pref: (options.stack ?? (width > 9 ? -0.14 : 0)) - 0.6 * short }));
    return out;
  }

  /** Steps as numbered circles on one line, each over its own text. */
  function track(ruler, items, width, t, start, counts = [items.length]) {
    const sizes = sizesAt(t);
    const gap = 0.35;
    const across = Math.max(...counts);
    const w = spread(width, across, gap);
    const mark = 0.72 * Math.min(1.15, t);
    const parts = items.map((item) => copy(ruler, item, w - 0.05, sizes));
    const each = mark + 0.3 + Math.max(...parts.map(({ h }) => h));
    const natural = each * counts.length + 0.4 * (counts.length - 1);
    return option(counts.length > 1 ? 'step-rows' : 'step-track', natural, (x, y, _w, h) => {
      const spare = h - natural;
      let i = 0;
      return counts.flatMap((count, row) => {
        const top = y + row * (each + 0.4 + spare / counts.length) + (counts.length > 1 ? 0 : spare * 0.3);
        return [
          { type: 'rule', box: [x + mark / 2, top + mark / 2, (count - 1) * (w + gap), 0], color: 'quiet', width: 2.5 },
          ...Array.from({ length: count }, (_, col) => {
            const left = x + col * (w + gap);
            const [item, part, n] = [items[i], parts[i], i];
            i += 1;
            return [{ type: 'badge', round: true, box: [left, top, mark, mark], tone: n % 3, text: numeral(start + n + 1, item) }, ...part.draw(left, top + mark + 0.3)];
          }).flat(),
        ];
      });
    }, { pref: 0.04, max: natural * (counts.length > 1 ? 1.2 : 1.4) });
  }

  /** Steps down the page: numbered circles joined by a line, with the text beside them. */
  function ladder(ruler, items, width, t, start) {
    const sizes = sizesAt(t);
    const mark = 0.6 * Math.min(1.15, t);
    const parts = items.map((item) => copy(ruler, item, width - mark - 0.35, sizes));
    const each = Math.max(mark, ...parts.map(({ h }) => h)) + 0.22;
    return option('step-ladder', each * items.length, (x, y, _w, h) => {
      const row = h / items.length;
      return [
        { type: 'rule', box: [x + mark / 2, y + row / 2, 0, h - row], color: 'quiet', width: 2.5 },
        ...items.flatMap((item, i) => [
          { type: 'badge', round: true, box: [x, y + i * row + (row - mark) / 2, mark, mark], tone: i % 3, text: numeral(start + i + 1, item) },
          ...parts[i].draw(x + mark + 0.35, y + i * row + (row - parts[i].h) / 2),
        ]),
      ];
    }, { pref: width > 9 ? -0.12 : 0.02, max: each * items.length * 1.35 });
  }

  /** A value as its number and its unit, so that a long unit does not shrink the number. */
  function measure(value) {
    const [, number, unit] = value.match(/^([^\s\p{L}]*[\d\u09E6-\u09EF][^\s\p{L}]*)\s+(\p{L}.*)$/u) ?? [];
    return number ? { number, unit } : { number: value };
  }

  /** Width in inches at 100 points of a number and its unit. */
  const widthOf = (ruler) => ({ number, unit }) => ruler.width(number, 100, 'number') + (unit ? ruler.width(unit, 100 * UNIT, 'number') + 0.12 : 0);

  /** Large numbers, one to a card, or divided by rules where the style has no cards. */
  function numbers(name, ruler, items, columns, width, t, pref, highlight) {
    const key = highlight ? highlight - 1 : -1;
    const boxed = boxedIn(ruler);
    const pad = boxed ? 0.32 : 0;
    const gutter = boxed ? GUTTER : 0.7;
    const rows = Math.ceil(items.length / columns);
    const w = spread(width, columns, gutter);
    const values = items.map(({ head }) => measure(head));
    const wide = Math.max(...values.map(widthOf(ruler)));
    // Stacked cards set the number beside its label where they are wide enough.
    const beside = boxed && columns === 1 && width >= 5 && items.every(({ detail }) => detail);
    const largest = name === 'lead-number' ? 66 : 88;
    const size = Math.min(clamp((beside ? 56 : 66) * t, 40, largest), Math.floor((100 * (beside ? 0.5 : 1) * (w - 2 * pad)) / wide));
    if (size < 26) return option(name, Infinity, () => []);
    const label = clamp(17 * t, 14, 20);
    const valueW = beside ? (wide * size) / 100 + 0.1 : w - 2 * pad;
    const labelW = beside ? w - 2 * pad - valueW - 0.3 : valueW;
    const valueH = ruler.height('0', w, size, 'number');
    const labelH = Math.max(...items.map(({ detail }) => (detail ? ruler.height(detail, labelW, label, 'body') + 0.08 : 0)));
    const inner = beside ? Math.max(valueH, labelH) : valueH + labelH;
    const each = inner + 2 * Math.max(beside ? pad * 0.8 : pad, 0.12);
    const made = option(name, each * rows + GUTTER * (rows - 1), (x, y, _w, h) => {
      const tall = spread(h, rows, GUTTER);
      return items.flatMap((item, i) => {
        const [col, row] = [i % columns, Math.floor(i / columns)];
        const [left, top] = [x + col * (w + gutter), y + row * (tall + GUTTER)];
        const start = top + (tall - inner) / 2;
        const labelBox = beside ? [left + pad + valueW + 0.3, start + (inner - labelH) / 2, labelW, labelH] : [left + pad, start + valueH + 0.05, labelW, labelH];
        return [
          ...(boxed ? [{ type: 'card', box: [left, top, w, tall], ...(key === i ? { filled: true } : { tone: i % 3 }) }] : []),
          ...(!boxed && col ? [{ type: 'rule', box: [left - gutter / 2, top, 0, tall], color: 'rule', width: 1.25 }] : []),
          ...(!boxed && columns === 1 && row ? [{ type: 'rule', box: [left, top - GUTTER / 2, w, 0], color: 'rule', width: 1.25 }] : []),
          { type: 'text', role: 'metric', face: 'number', text: values[i].number, ...(values[i].unit ? { unit: values[i].unit } : {}), size, ...(key === i && boxed ? { color: 'onFilled' } : { word: i % 3 }), box: [left + pad, start + (beside ? (inner - valueH) / 2 : 0), valueW, valueH] },
          ...(item.detail ? [{ type: 'text', text: item.detail, size: label, valign: beside ? 'mid' : 'top', box: labelBox }] : []),
        ];
      });
    }, { pref: pref - (size < 40 ? 0.15 : size < 54 ? 0.08 : 0), max: (boxed ? each * 1.3 : each * 1.1) * rows + GUTTER * (rows - 1) });
    return { ...made, match: boxed && columns === 1 };
  }

  /** One number very large, the others stacked beside it: for a set where one figure is the story. */
  function leadNumber(ruler, items, key, width, t, pref) {
    const boxed = boxedIn(ruler);
    const item = items[key];
    const others = items.filter((_, i) => i !== key);
    const w = width * 0.46;
    const gutter = boxed ? GUTTER : 0.7;
    const pad = boxed ? 0.42 : 0;
    const value = measure(item.head);
    const size = Math.min(clamp(104 * t, 66, 138), Math.floor((100 * (w - 2 * pad)) / widthOf(ruler)(value)));
    if (size < 54) return option('lead-number', Infinity, () => []);
    const label = clamp(20 * t, 16, 23);
    const valueH = ruler.height('0', w, size, 'number');
    const labelH = item.detail ? ruler.height(item.detail, w - 2 * pad, label, 'body') + 0.08 : 0;
    const need = valueH + labelH + 2 * pad;
    const side = numbers('lead-number', ruler, others, 1, width - w - gutter, t, 0, 0);
    return option('lead-number', Math.max(need, side.h), (x, y, _w, h) => {
      const start = y + (h - valueH - labelH) / 2;
      const color = boxed ? { color: 'onFilled' } : {};
      return [
        ...(boxed ? [{ type: 'card', box: [x, y, w, h], filled: true }] : [{ type: 'rule', box: [x + w + gutter / 2, y, 0, h], color: 'rule', width: 1.25 }]),
        { type: 'text', role: 'metric', face: 'number', text: value.number, ...(value.unit ? { unit: value.unit } : {}), size, ...(boxed ? color : { word: 0 }), box: [x + pad, start, w - 2 * pad, valueH] },
        ...(item.detail ? [{ type: 'text', text: item.detail, size: label, valign: 'top', box: [x + pad, start + valueH + 0.05, w - 2 * pad, labelH] }] : []),
        ...side.draw(x + w + gutter, y, width - w - gutter, h),
      ];
    }, { pref, max: Math.max(need * 1.8, side.max) });
  }

  /** One number on a solid panel: over its label in a narrow column, beside it across the page. */
  function headline(ruler, item, width, t, first) {
    const boxed = boxedIn(ruler);
    const across = width >= 7;
    const pad = boxed ? 0.45 : 0;
    const value = measure(item.head);
    const inner = width - 2 * pad;
    const most = across ? inner * 0.5 : inner;
    const size = Math.min(clamp((across ? 104 : 116) * t, 66, 138), Math.floor((100 * most) / widthOf(ruler)(value)));
    if (size < 30) return option('headline', Infinity, () => []);
    const label = clamp((across ? 23 : 21) * t, 16, 27);
    const valueW = across ? (widthOf(ruler)(value) * size) / 100 + 0.1 : inner;
    const labelW = across ? Math.min(inner - valueW - 0.5, 6.4) : inner;
    const valueH = ruler.height('0', width, size, 'number');
    const labelH = item.detail ? ruler.height(item.detail, labelW, label, 'body') : 0;
    const content = across ? Math.max(valueH, labelH) : valueH + (labelH ? labelH + 0.12 : 0);
    const need = content + 2 * Math.max(pad * 0.8, 0.12);
    const front = boxed ? { color: 'onFilled' } : {};
    return {
      ...option('headline', need, (x, y, w, h) => {
        const start = y + (h - content) / 2;
        const labelBox = across ? [x + pad + valueW + 0.5, start + (content - labelH) / 2, labelW, labelH] : [x + pad, start + valueH + 0.12, labelW, labelH];
        return [
          ...(boxed ? [{ type: 'card', box: [x, y, w, h], filled: true }] : across ? [] : [{ type: 'rule', box: [first ? x + w + 0.3 : x - 0.3, y, 0, h], color: 'rule', width: 1.25 }]),
          { type: 'text', role: 'metric', face: 'number', text: value.number, ...(value.unit ? { unit: value.unit } : {}), size, ...(boxed ? front : { word: 0 }), box: [x + pad, start + (across ? (content - valueH) / 2 : 0), valueW, valueH] },
          ...(item.detail ? [{ type: 'text', text: item.detail, size: label, ...front, valign: across ? 'mid' : 'top', box: labelBox }] : []),
        ];
      }, { max: need * 1.4 }),
      match: !across,
    };
  }

  /** Dates set large, each with what happened: in a row of cards hung from one line, in two rows of cards, or a card to each row. Styles without cards divide them with thin lines. */
  function dates(ruler, items, width, t, name) {
    const down = name === 'date-rows';
    const rows = name === 'date-grid' ? 2 : 1;
    const sizes = sizesAt(t);
    const boxed = boxedIn(ruler);
    const pad = 0.28 * Math.min(1.2, t);
    const side = boxed ? pad : 0;
    const n = items.length;
    const across = Math.ceil(n / rows);
    const cell = down ? width : spread(width, across, GUTTER);
    const longest = Math.max(...items.map(({ label }) => ruler.width(label, 100, 'number')));
    const room = down ? width * 0.3 : cell - 2 * side;
    const size = Math.min(clamp(32 * t, 22, 42), Math.floor((100 * room) / longest));
    if (size < 17) return option(name, Infinity, () => []);
    const dateW = down ? (longest * size) / 100 + 0.1 : room;
    const dateH = ruler.height('0', width, size, 'number');
    const textW = down ? width - 2 * side - dateW - 0.4 : room;
    const parts = items.map((item) => copy(ruler, item, textW, sizes));
    const tallest = Math.max(...parts.map(({ h }) => h));
    const each = (down ? Math.max(dateH, tallest) + 1.5 * pad : dateH + 0.12 + tallest + 2 * pad);
    const line = down || rows > 1 ? 0 : 0.42;
    const gap = down ? 0.18 : GUTTER;
    const stack = down ? n : rows;
    const natural = line + each * stack + gap * (stack - 1);
    return option(name, natural, (x, y, w, h) => {
      const tall = spread(h - line, stack, gap);
      const date = (item, left, top, height) => ({ type: 'text', role: 'metric', face: 'number', text: item.label, size, word: 0, box: [left, top, dateW, height] });
      if (down) {
        return items.flatMap((item, i) => {
          const top = y + i * (tall + gap);
          return [
            ...(boxed ? [{ type: 'card', box: [x, top, w, tall], tone: i % 3 }, { type: 'rule', box: [x + side + dateW + 0.18, top + tall * 0.22, 0, tall * 0.56], color: 'quiet', width: 1.5 }] : [{ type: 'rule', box: [x, top, w, 0], color: 'rule', width: 1.25 }]),
            date(item, x + side, top + (tall - dateH) / 2, dateH), ...parts[i].draw(x + side + dateW + 0.4, top + (tall - parts[i].h) / 2),
          ];
        });
      }
      return [
        ...(line ? [{ type: 'rule', box: [x, y + 0.13, w, 0], color: 'quiet', width: 2.5 }] : []),
        ...items.flatMap((item, i) => {
          const left = x + (i % across) * (cell + GUTTER);
          const top = y + line + Math.floor(i / across) * (tall + gap);
          const start = top + pad + Math.max(0, tall - each) * 0.3;
          return [
            ...(line ? [{ type: 'dot', box: [left + side, y, 0.26, 0.26] }] : boxed ? [] : [{ type: 'rule', box: [left, top, cell, 0], color: 'rule', width: 1.25 }]),
            ...(boxed ? [{ type: 'card', box: [left, top, cell, tall], tone: i % 3 }] : []),
            date(item, left + side, start, dateH), ...parts[i].draw(left + side, start + dateH + 0.12),
          ];
        }),
      ];
    }, { pref: down ? (width > 9 ? -0.06 : 0.04) : 0.04 - cramped(ruler, items, parts.map(() => textW), sizes.detail), max: (natural - line) * (down ? 1.5 : 1.35) + line });
  }

  return {
    timeline(block, ruler, width, t) {
      const plain = blocks.timeline(block, ruler, width, t);
      const items = readItems(block, 2, 8).map(({ label, head, detail }) => (label ? { label, head, detail } : { label: head, detail }));
      const n = items.length;
      const names = [...(spread(width, n, GUTTER) >= 2.2 ? ['date-cards'] : []), ...(n >= 4 && spread(width, Math.ceil(n / 2), GUTTER) >= 2.2 ? ['date-grid'] : []), ...(n <= 5 ? ['date-rows'] : [])];
      const options = names.map((name) => dates(ruler, items, width, t, name));
      return options.some(({ h }) => Number.isFinite(h)) ? options : plain;
    },

    cards(block, ruler, width, t) {
      const items = named(block, ruler, 2, 8);
      return cardOptions(ruler, items, width, t, { marked: items[0].icon !== null, highlight: block.highlight });
    },

    list(block, ruler, width, t) {
      const items = named(block, ruler, 2, 8);
      const marked = block.numbered !== false && items.every(({ head }) => head);
      const options = cardOptions(ruler, items, width, t, { marked: marked || items[0].icon !== null, start: block.start ?? 0, row: -0.1, stack: 0, highlight: block.highlight });
      return options.length ? options : blocks.list(block, ruler, width, t);
    },

    steps(block, ruler, width, t) {
      const items = readItems(block, 2, 7);
      if (items.some((item) => !item.head)) fail('Each steps item needs a heading: ["Heading", "Detail"].');
      const start = block.start ?? 0;
      const options = [ladder(ruler, items, width, t, start)];
      if (spread(width, items.length, 0.35) >= 1.9) options.push(track(ruler, items, width, t, start));
      if (items.length > 4 && spread(width, even(items.length)[0], 0.35) >= 1.9) options.push(track(ruler, items, width, t, start, even(items.length)));
      return options;
    },

    metrics(block, ruler, width, t) {
      const items = readItems(block, 1, 4);
      if (items.some((item) => !item.head)) fail('Each metrics item is ["Value", "What it measures"].');
      if (items.length === 1) return [headline(ruler, items[0], width, t, block.first)];
      const options = [numbers('numbers-row', ruler, items, items.length, width, t, spread(width, items.length, GUTTER) < 2.4 ? -0.3 : 0, block.highlight)];
      const key = items[block.highlight - 1] ? block.highlight - 1 : 0;
      if (items.length === 3 && width >= 7) options.push(leadNumber(ruler, items, key, width, t, block.highlight ? 0.35 : 0.12));
      if (width < 9 && items.length < 4) options.push(numbers('numbers-stack', ruler, items, 1, width, t, 0.1, block.highlight));
      if (items.length === 4) options.push(numbers('numbers-grid', ruler, items, 2, width, t, width < 9 ? 0.05 : -0.05, block.highlight));
      return options;
    },

    compare(block, ruler, width, t) {
      const [plain] = blocks.compare({ ...block, highlight: undefined }, ruler, width, t);
      const boxed = boxedIn(ruler);
      return [{
        ...plain, max: plain.h * 1.3, draw: (...box) => {
          let side = -1;
          return plain.draw(...box).flatMap((item) => {
            if (item.type === 'card') {
              side += 1;
              const [x, y, w] = item.box;
              return boxed || side ? [{ ...item, color: undefined, ...(side ? { filled: true } : { tone: 0 }) }] : [{ type: 'rule', box: [x, y, w, 0], color: 'rule', width: 1.25 }];
            }
            if (item.role === 'subhead') return [{ ...item, color: undefined, ...(side ? { color: 'onFilled' } : { word: 0 }) }];
            return [item.type === 'dot' ? { ...item, color: side ? 'onFilled' : 'primary' } : item];
          });
        },
      }];
    },

    note(block, ruler, width, t) {
      const plain = ruler.design.card === 'none';
      const size = plain ? clamp(20 * t, 16, 26) : clamp(17 * t, 14, 22);
      const style = plain ? 'title' : 'strong';
      const pad = plain ? 0.05 : 0.3;
      const mark = plain ? 0 : 0.46;
      const inner = width - 2 * pad - (mark ? mark + 0.22 : 0);
      const h = Math.max(mark, ruler.height(block.text, inner, size, style)) + (plain ? 0.3 : 0.4);
      return [option('note', h, (x, y, w, tall) => (plain ? [
        { type: 'text', role: 'subhead', face: 'title', text: block.text, size, word: 0, box: [x + pad, y, inner, tall] },
      ] : [
        { type: 'card', box: [x, y, w, tall], filled: true },
        { type: 'badge', bare: true, icon: 'lightbulb', box: [x + pad, y + (tall - mark) / 2, mark, mark] },
        { type: 'text', role: 'label', text: block.text, size, color: 'onFilled', box: [x + pad + mark + 0.22, y, inner, tall] },
      ]), { max: h * 1.1 })];
    },

    text(block, ruler, width, t) {
      const sizes = sizesAt(t);
      const size = block.lead ? sizes.heading : sizes.body;
      const h = ruler.height(block.text, width, size, 'body');
      return [option('text', h, (x, y, w) => [{ type: 'text', text: block.text, size, valign: 'top', box: [x, y, w, h * 1.02] }], { max: h })];
    },

    quote(block, ruler, width, t) {
      const [plain] = blocks.quote(block, ruler, width, t);
      return [{ ...plain, draw: (...box) => plain.draw(...box).map((item) => (item.role === 'subhead' ? { ...item, color: undefined, word: 0 } : item)) }];
    },

    ...Object.fromEntries(['bars', 'line'].map((type) => [type, (block, ruler, width, t) => {
      const [plain] = blocks[type](block, ruler, width, t);
      const most = type === 'bars' && !isPeriods(block.items) ? 1.2 * (block.items?.length ?? 8) + 1.2 : 99;
      if (!boxedIn(ruler)) return [{ ...plain, max: Math.max(plain.h, most) }];
      const pad = 0.26;
      const [inner] = blocks[type](block, ruler, width - 2 * pad, t);
      return [{ ...inner, h: inner.h + 2 * pad, max: Math.max(inner.h, most) + 2 * pad, draw: (x, y, w, h) => [{ type: 'card', box: [x, y, w, h], color: 'chart' }, ...inner.draw(x + pad, y + pad, w - 2 * pad, h - 2 * pad)] }];
    }])),
  };
};
