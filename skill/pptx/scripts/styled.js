/**
 * The arrangements used by decks with a design style: coloured cards with icons, joined steps,
 * large numbers, facing panels and notes. Each block returns options in the same form as flow.js,
 * which measures and chooses between them.
 */
module.exports = function styledBlocks(kit) {
  const { GUTTER, PARAGRAPH_GAP, blocks, clamp, fail, numeral, option, readItems, spread, UNIT, valueSize } = kit;
  /** Details are set larger than in a plain deck: the cards leave room for it. */
  const sizesAt = (t) => ({ ...kit.sizesAt(t), detail: clamp(16.5 * t, 13, 22) });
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
  function tiles(name, ruler, items, counts, width, t, { marked = true, start: count = 0, pref = 0, highlight = 0 }) {
    const sizes = sizesAt(t);
    const boxed = boxedIn(ruler);
    const pad = boxed ? 0.3 * Math.min(1.2, t) : 0.08;
    const mark = marked ? 0.62 * Math.min(1.2, t) : 0;
    const places = counts.flatMap((across, row) => Array.from({ length: across }, (_, col) => ({ row, col, w: spread(width, across, GUTTER) })));
    const rows = counts.length;
    const cells = items.map((item, i) => {
      const inner = places[i].w - 2 * pad;
      if (!mark) return { text: copy(ruler, item, inner, sizes), at: [0, 0], h: copy(ruler, item, inner, sizes).h };
      if (places[i].w >= 4.4) {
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
    // In a row, the details start level with each other under the longest heading.
    const tallest = rows === 1 ? Math.max(...cells.map(({ text }) => text?.head ?? 0)) : 0;
    const level = tallest && cells.every(({ beside }) => !beside);
    if (level) cells.forEach((cell) => { cell.h += tallest - cell.text.head; });
    const need = Math.max(...cells.map(({ h }) => h)) + 2 * pad;
    const between = GUTTER * (rows - 1);
    return option(name, need * rows + between, (x, y, _w, h) => {
      const each = spread(h, rows, GUTTER);
      return items.flatMap((item, i) => {
        const { row, col, w } = places[i];
        const { beside, inline, text, at, h: tall } = cells[i];
        const [left, top] = [x + col * (w + GUTTER), y + row * (each + GUTTER)];
        const ground = boxed ? { type: 'card', box: [left, top, w, each], ...(highlight === i + 1 ? { filled: true } : { tone: i % 3 }) } : { type: 'rule', box: [left, top, w, 0], color: 'rule', width: 1.25 };
        const start = top + (beside ? (each - tall) / 2 : pad + Math.max(0, each - need) * 0.4);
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
          ...text.draw(left + pad + at[0], start + at[1] + (beside ? (tall - text.h) / 2 : 0), ...(level ? [tallest] : [])),
        ];
      });
    }, { pref, max: need * rows * ROOM + between });
  }

  const perRow = (count, columns) => Array.from({ length: Math.ceil(count / columns) }, (_, row) => Math.min(columns, count - row * columns));
  const even = (n) => [Math.ceil(n / 2), Math.floor(n / 2)];

  function cardOptions(ruler, items, width, t, options) {
    const n = items.length;
    const out = [];
    if (n <= 4 && spread(width, n, GUTTER) >= 2.2) out.push(tiles('tiles-row', ruler, items, [n], width, t, { ...options, pref: options.row ?? 0 }));
    if (n >= 4 && spread(width, even(n)[0], GUTTER) >= 2.4) out.push(tiles('tiles-grid', ruler, items, even(n), width, t, { ...options, pref: options.grid ?? 0 }));
    if (n >= 5 && n % 2 === 0 && width >= 7) out.push(tiles('tiles-pairs', ruler, items, perRow(n, 2), width, t, { ...options, pref: -0.06 }));
    if (n <= 5) out.push(tiles('tiles-stack', ruler, items, perRow(n, 1), width, t, { ...options, pref: options.stack ?? (width > 9 ? -0.14 : 0) }));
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

  /** Large numbers, one to a card, or divided by rules where the style has no cards. */
  function numbers(name, ruler, items, columns, width, t, pref, highlight) {
    const key = highlight ? highlight - 1 : ruler.design.card === 'tint' ? 0 : -1;
    const sizes = sizesAt(t);
    const boxed = boxedIn(ruler);
    const pad = boxed ? 0.32 : columns > 1 ? 0.25 : 0.05;
    const rows = Math.ceil(items.length / columns);
    const w = spread(width, columns, GUTTER);
    const values = items.map(({ head }) => measure(head));
    const wide = Math.max(...values.map(({ number, unit }) => ruler.width(number, 100, 'title') + (unit ? ruler.width(unit, 100 * UNIT, 'title') + 0.12 : 0)));
    // Stacked cards set the number beside its label.
    const beside = boxed && columns === 1 && items.every(({ detail }) => detail);
    const size = Math.min(clamp((beside ? 56 : 66) * t, 40, 88), Math.floor((100 * (beside ? 0.5 : 1) * (w - 2 * pad)) / wide));
    if (size < 26) return option(name, Infinity, () => []);
    const label = clamp(17 * t, 14, 24);
    const valueW = beside ? (wide * size) / 100 + 0.1 : w - 2 * pad;
    const labelW = beside ? w - 2 * pad - valueW - 0.3 : valueW;
    const valueH = ruler.height('0', w, size, 'title');
    const labelH = Math.max(...items.map(({ detail }) => (detail ? ruler.height(detail, labelW, label, 'body') + 0.08 : 0)));
    const inner = beside ? Math.max(valueH, labelH) : valueH + labelH;
    const each = inner + 2 * Math.max(beside ? pad * 0.8 : pad, 0.12);
    return option(name, each * rows + GUTTER * (rows - 1), (x, y, _w, h) => {
      const tall = spread(h, rows, GUTTER);
      return items.flatMap((item, i) => {
        const [col, row] = [i % columns, Math.floor(i / columns)];
        const [left, top] = [x + col * (w + GUTTER), y + row * (tall + GUTTER)];
        const start = top + (tall - inner) / 2;
        const labelBox = beside ? [left + pad + valueW + 0.3, start + (inner - labelH) / 2, labelW, labelH] : [left + pad, start + valueH + 0.05, labelW, labelH];
        return [
          ...(boxed ? [{ type: 'card', box: [left, top, w, tall], ...(key === i ? { filled: true } : { tone: i % 3 }) }] : []),
          ...(!boxed && col ? [{ type: 'rule', box: [left - GUTTER / 2, top, 0, tall], color: 'rule', width: 1.25 }] : []),
          ...(!boxed && columns === 1 && row ? [{ type: 'rule', box: [left, top - GUTTER / 2, w, 0], color: 'rule', width: 1.25 }] : []),
          { type: 'text', role: 'metric', face: 'title', text: values[i].number, ...(values[i].unit ? { unit: values[i].unit } : {}), size, ...(key === i ? { color: 'white' } : { word: i % 3 }), box: [left + pad, start + (beside ? (inner - valueH) / 2 : 0), valueW, valueH] },
          ...(item.detail ? [{ type: 'text', text: item.detail, size: label, valign: beside ? 'mid' : 'top', ...(key === i ? { color: 'white' } : {}), box: labelBox }] : []),
        ];
      });
    }, { pref: pref - (size < 40 ? 0.15 : 0), max: (boxed ? each * 1.3 : each * 1.1) * rows + GUTTER * (rows - 1) });
  }

  return {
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
      if (items.length === 1) return blocks.metrics(block, ruler, width, t);
      const options = [numbers('numbers-row', ruler, items, items.length, width, t, spread(width, items.length, GUTTER) < 2.4 ? -0.3 : 0, block.highlight)];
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
            if (item.role === 'subhead') return [{ ...item, color: undefined, ...(side ? { color: 'white' } : { word: 0 }) }];
            return [item.type === 'dot' ? { ...item, color: side ? 'white' : 'accent' } : item];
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
        { type: 'text', role: 'label', text: block.text, size, color: 'white', box: [x + pad + mark + 0.22, y, inner, tall] },
      ]), { max: h * 1.1 })];
    },

    quote(block, ruler, width, t) {
      const [plain] = blocks.quote(block, ruler, width, t);
      return [{ ...plain, draw: (...box) => plain.draw(...box).map((item) => (item.role === 'subhead' ? { ...item, color: undefined, word: 0 } : item)) }];
    },

    ...Object.fromEntries(['bars', 'line'].map((type) => [type, (block, ruler, width, t) => {
      const [plain] = blocks[type](block, ruler, width, t);
      const most = type === 'bars' ? 0.95 * (block.items?.length ?? 8) + 1 : 99;
      if (!boxedIn(ruler)) return [{ ...plain, max: Math.max(plain.h, most) }];
      const pad = 0.26;
      const [inner] = blocks[type](block, ruler, width - 2 * pad, t);
      return [{ ...inner, h: inner.h + 2 * pad, max: Math.max(inner.h, most) + 2 * pad, draw: (x, y, w, h) => [{ type: 'card', box: [x, y, w, h], color: 'chart' }, ...inner.draw(x + pad, y + pad, w - 2 * pad, h - 2 * pad)] }];
    }])),
  };
};
