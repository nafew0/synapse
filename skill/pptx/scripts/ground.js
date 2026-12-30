/**
 * What lies behind the content: the tinted ground of a light page, a small echo of the cover's
 * artwork in the corner or along the foot of every page, and which pages take the dark ground.
 * The echo keeps clear of text and pictures set straight on the page. Cards may cover part of it, unless they are see-through.
 */
const { contrast, mix } = require('./colors');
const { clip } = require('./cover');

const WIDTH = 40 / 3;
const HEIGHT = 7.5;
/** The ground runs from a trace of the primary colour at the top left to this share at the bottom right. */
const TINT = { from: 0.04, to: 0.15 };
/** Sizes tried for a corner echo, in inches; the largest that touches nothing is drawn. */
const ECHO_SIZES = [3, 2.6, 2.2, 1.8, 1.4, 1.1, 0.8];
const CLEARANCE = 0.14;
/** Where the foot echo starts: below the lowest content a page may have. */
const FOOT = 6.88;

const circle = (cx, cy, r, points = 48, turn = 0) => Array.from({ length: points }, (_, i) => [cx + r * Math.cos(turn + (2 * Math.PI * i) / points), cy + r * Math.sin(turn + (2 * Math.PI * i) / points)]);

/**
 * Corner echoes, drawn in a unit square whose top right corner is the slide's: x runs from -1 to 0
 * and y from 0 to 1. Each is [polygon, tone], thinning out towards the page.
 */
const corners = {
  rings: () => [0.95, 0.72, 0.49, 0.26].map((r, i) => [circle(0, 0, r, 96), ['faint', 'soft', 'mid', 'accent'][i]]),
  ribbons: () => [[0.98, 0.8, 'faint'], [0.74, 0.56, 'soft'], [0.5, 0.32, 'mid'], [0.26, 0.17, 'accent']].map(([far, near, tone]) => [[[-far, 0], [-near, 0], [0, near], [0, far]], tone]),
  tiles: () => {
    const size = 1 / 3;
    const quarter = (col, row, tone) => [[[-col * size, row * size], ...Array.from({ length: 17 }, (_, i) => [-(col + Math.sin((Math.PI * i) / 32)) * size, (row + Math.cos((Math.PI * i) / 32)) * size])], tone];
    return [quarter(0, 0, 'mid'), quarter(1, 0, 'soft'), quarter(2, 0, 'faint'), quarter(0, 1, 'accent'), quarter(1, 1, 'faint'), quarter(0, 2, 'soft')];
  },
  honeycomb: () => [[0, 0, 'mid'], [0, 1, 'accent'], [0, 2, 'soft'], [1, 0, 'soft'], [1, 1, 'faint'], [2, 0, 'mid'], [2, 1, 'faint'], [3, 0, 'faint']]
    .map(([col, row, tone]) => [circle(-col * 0.3, (row + (col % 2 ? 0.5 : 0)) * 0.346, 0.185, 6), tone]),
  facets: () => {
    const p = [[0, 0], [-0.36, 0], [-0.7, 0], [-1, 0], [0, 0.34], [-0.4, 0.3], [-0.62, 0.22], [0, 0.68], [-0.2, 0.6], [0, 1]];
    return [[0, 1, 4, 'mid'], [1, 5, 4, 'soft'], [1, 2, 5, 'faint'], [2, 6, 5, 'soft'], [2, 3, 6, 'faint'], [4, 5, 8, 'faint'], [4, 8, 7, 'accent'], [7, 8, 9, 'soft']]
      .map(([a, b, c, tone]) => [[p[a], p[b], p[c]], tone]);
  },
  leaves: () => [[[-0.98, 0.2], 0.17, 'faint'], [[-0.86, 0.52], 0.17, 'soft'], [[-0.56, 0.8], 0.17, 'mid'], [[-0.2, 0.96], 0.16, 'accent']].map(([[bx, by], fat, tone]) => {
    const side = (sign) => Array.from({ length: 21 }, (_, i) => {
      const t = i / 20;
      const bulge = sign * fat * Math.sin(Math.PI * t) ** 0.9;
      return [bx * t - by * bulge, by * t + bx * bulge];
    });
    return [[...side(1), ...side(-1).reverse()], tone];
  }),
  arches: () => [[0.95, 0.78, 'faint'], [0.72, 0.6, 'soft'], [0.49, 0.42, 'mid'], [0.26, 0.24, 'accent']].map(([w, h, tone]) => [
    [[-w, 0], [-w, h - w / 2], ...Array.from({ length: 25 }, (_, i) => [-w / 2 - (w / 2) * Math.cos((Math.PI * i) / 24), h - w / 2 + (w / 2) * Math.sin((Math.PI * i) / 24)]), [0, 0]].map(([x, y]) => [x, Math.max(0, y)]), tone]),
  columns: () => [0.98, 0.72, 0.8, 0.48, 0.3, 0.16].map((h, i) => [[[-i * 0.165 - 0.13, 0], [-i * 0.165, 0], [-i * 0.165, h], [-i * 0.165 - 0.13, h]], ['mid', 'accent', 'soft', 'mid', 'soft', 'faint'][i]]),
  network: () => {
    const nodes = [[-0.06, 0.08, 0.085, 'mid'], [-0.42, 0.13, 0.06, 'accent'], [-0.12, 0.46, 0.07, 'mid'], [-0.8, 0.07, 0.045, 'mid'], [-0.46, 0.44, 0.045, 'mid'], [-0.07, 0.84, 0.045, 'mid']];
    const bar = ([ax, ay], [bx, by], half = 0.0075) => {
      const length = Math.hypot(bx - ax, by - ay);
      const [nx, ny] = [(-(by - ay) / length) * half, ((bx - ax) / length) * half];
      return [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]];
    };
    return [...[[0, 1], [0, 2], [1, 2], [1, 3], [1, 4], [2, 4], [2, 5]].map(([a, b]) => [bar(nodes[a], nodes[b]), 'soft']), ...nodes.map(([x, y, r, tone]) => [circle(x, y, r), tone])];
  },
  halftone: () => Array.from({ length: 49 }, (_, i) => [i % 7, Math.floor(i / 7)]).filter(([col, row]) => col + row < 7)
    .map(([col, row]) => [circle(-0.06 - col * 0.145, 0.06 + row * 0.145, 0.058 - 0.0066 * (col + row), 20), col + row < 2 ? 'accent' : col + row < 4 ? 'mid' : 'soft']),
};

/** Foot echoes, in inches along the bottom of the slide. */
const feet = {
  waves: () => [[7.0, 0.1, 0, 'faint'], [7.14, 0.09, 1.4, 'soft'], [7.3, 0.07, 2.9, 'mid']].map(([y, swing, phase, tone]) => [
    [...Array.from({ length: 81 }, (_, i) => [(WIDTH * i) / 80, y + swing * Math.sin(phase + (i / 80) * 2.4 * Math.PI)]), [WIDTH, HEIGHT], [0, HEIGHT]], tone]),
  hills: () => [
    [[[0, 7.5], [0, 7.2], [2.2, 6.92], [4.4, 7.24], [6.4, 6.98], [8.8, 7.26], [11, 6.9], [WIDTH, 7.18], [WIDTH, 7.5]], 'faint'],
    [[[0, 7.5], [0, 7.34], [3.4, 7.1], [5.6, 7.34], [8.2, 7.14], [10.4, 7.34], [WIDTH, 7.08], [WIDTH, 7.5]], 'soft'],
    [[[0, 7.5], [2, 7.33], [5, 7.45], [9.4, 7.28], [WIDTH, 7.42], [WIDTH, 7.5]], 'mid']],
};

/** `color` pulled towards `ink` until text in it reads on `ground`. */
function readableOn(color, ground, ink) {
  let result = color;
  for (let t = 0.1; contrast(result, ground) < 4.5 && t <= 1; t += 0.1) result = mix(color, ink, t);
  return result;
}

/**
 * The palette as light pages use it: `page` is the tinted ground at its deepest, cards are white
 * against it unless the user chose their colour, and the quieter colours are deepened where the tint costs them contrast.
 */
function lightGround(colors, card = colors.paper) {
  const page = mix(colors.paper, colors.primary, TINT.to);
  return {
    ...colors, page, start: mix(colors.paper, colors.primary, TINT.from),
    surface: card, muted: readableOn(colors.muted, page, colors.ink), primary: readableOn(colors.primary, page, colors.ink),
    rule: contrast(colors.rule, page) < 1.3 ? mix(page, colors.primary, 0.25) : colors.rule,
  };
}

/** Quiet tones for an echo: near the ground, so the content stays in front. */
function echoTones({ primary, accent, white, page, dark }, onDark) {
  const base = onDark ? dark : page;
  const toward = onDark && contrast(primary, dark) < 1.5 ? white : primary;
  const [faint, soft, mid, hint] = onDark ? (toward === white ? [0.05, 0.09, 0.14, 0.3] : [0.25, 0.42, 0.6, 0.45]) : [0.07, 0.14, 0.23, 0.4];
  return { faint: mix(base, toward, faint), soft: mix(base, toward, soft), mid: mix(base, toward, mid), accent: mix(base, accent, hint) };
}

/** What a page's echo must not touch: text on the page itself, pictures and charts. Boxes are [x, y, w, h]. */
function occupied(page, ruler, seeThrough) {
  const cards = page.elements.filter(({ type }) => type === 'card').map(({ box }) => box);
  const covers = page.elements.filter(({ type }) => ['card', 'rect', 'table'].includes(type)).map(({ box }) => box);
  const covered = ([x, y, w, h]) => covers.some(([cx, cy, cw, ch]) => x >= cx - 0.01 && y >= cy - 0.01 && x + w <= cx + cw + 0.01 && y + h <= cy + ch + 0.01);
  const extent = ({ box: [x, y, w, h], text, size, align }, style) => {
    if (!size || (align && align !== 'left')) return [x, y, w, h];
    return [x, y, Math.min(w, ruler.widest(text, w, size, style)), h];
  };
  const parts = page.elements.flatMap((item) => {
    if (['figure', 'infographic', 'image', 'bars', 'line', 'dot', 'arrow'].includes(item.type)) return [item.box];
    return item.type === 'text' ? [extent(item, item.role === 'label' ? 'strong' : item.face === 'title' ? 'title' : 'body')] : [];
  });
  return [extent({ size: 34, ...page.heading, text: page.title }, 'title'), ...(seeThrough ? cards : []), ...parts.filter((box) => !covered(box))];
}

const touches = (polygon, [x, y, w, h]) => clip(polygon, [x - CLEARANCE, y - CLEARANCE, x + w + CLEARANCE, y + h + CLEARANCE]).length > 2;

/** The echo for a page as [{ tone, polygons }], one entry per tone; empty when there is no room. */
function echo(cover, page, ruler, { seeThrough = false, least = 0 } = {}) {
  const name = cover.split('-')[0];
  const place = (shapes) => {
    const tones = new Map();
    for (const [polygon, tone] of shapes) {
      const points = clip(polygon, [0, 0, WIDTH, HEIGHT]);
      if (points.length > 2) tones.set(tone, [...(tones.get(tone) ?? []), points]);
    }
    return [...tones].map(([tone, polygons]) => ({ tone, polygons }));
  };
  if (feet[name]) return page.elements.some(({ box }) => box && box[1] + box[3] > FOOT) ? [] : place(feet[name]());
  const taken = occupied(page, ruler, seeThrough);
  const unit = corners[name]();
  for (const size of least ? ECHO_SIZES.filter((one) => one >= least) : ECHO_SIZES) {
    const shapes = unit.map(([polygon, tone]) => [polygon.map(([x, y]) => [WIDTH + x * size, y * size]), tone]);
    if (!shapes.some(([polygon]) => taken.some((box) => touches(polygon, box)))) return place(shapes);
  }
  return [];
}

const ON_DARK = new Set(['metrics', 'quote', 'note', 'text', 'cards', 'compare', 'list', 'steps']);
/** How well a page's main block carries a full-colour slide. */
const STRENGTH = { quote: 3, metrics: 3, compare: 1, cards: 1 };

/**
 * Gives the closing page and one or two in the middle the dark ground, never two in a row, so a
 * deck has a rhythm. Pages with pictures, charts or infographics stay light, and so does any page
 * whose spec names a background.
 */
function varyGrounds(pages, coverIsDark) {
  const content = pages.map((page, i) => ({ page, i })).filter(({ page }) => !page.cover);
  if (content.length < 4) return pages;
  const dark = new Set(pages.flatMap((page, i) => (page.background === 'dark' || page.background === 'panel' || (page.cover && coverIsDark) ? [i] : [])));
  const most = (content.length >= 9 ? 3 : 2) - content.filter(({ i }) => dark.has(i)).length;
  const open = content.filter(({ page }) => page.background === undefined && !page.columns && page.flow?.every((block) => ON_DARK.has(block?.type)));
  const last = open.find(({ i }) => i === pages.length - 1);
  const middle = (pages.length - 1) / 2;
  const ranked = open.filter((one) => one !== last && one.page.flow.some(({ type }) => STRENGTH[type]))
    .map((one) => ({ ...one, strength: Math.max(...one.page.flow.map(({ type }) => STRENGTH[type] ?? 0)) }))
    .sort((a, b) => b.strength - a.strength || Math.abs(a.i - middle) - Math.abs(b.i - middle));
  const chosen = new Set();
  for (const { i } of [...(last ? [last] : []), ...ranked]) {
    if (chosen.size >= most) break;
    if ([i - 1, i + 1].some((near) => dark.has(near) || chosen.has(near))) continue;
    chosen.add(i);
  }
  return pages.map((page, i) => (chosen.has(i) ? { ...page, background: 'dark' } : page));
}

/** Blocks that sit well beside a title panel, with the most items each may have there. */
const BESIDE = { cards: 6, list: 5, steps: 5, metrics: 4, bars: 8, timeline: 5, line: 16, quote: 1, compare: 1 };

/** Where the title's colour panel stands, in turn: down the left, across the top, down the right. */
const FRAMES = ['side', 'band', 'right'];

/** Gives about half the ordinary pages a colour panel with the title on it, never two in a row and each in another place than the last. */
function frameSides(pages) {
  let last = false;
  let count = 0;
  return pages.map((given) => {
    // A page with a drawing or photo has its own panel. Its plain copy is shown when that finds no room.
    const page = given.plain ?? given;
    const main = page.flow?.filter(({ type }) => !['note', 'text'].includes(type)) ?? [];
    const suits = !page.cover && !page.columns && !page.elements && (page.background ?? 'paper') === 'paper' && main.length === 1 && page.flow.length <= 2 &&
      Object.hasOwn(BESIDE, main[0].type) && (main[0].items?.length ?? 1) <= BESIDE[main[0].type];
    last = suits && !last;
    if (!last) return given;
    count += 1;
    const framed = { ...page, frame: FRAMES[(count - 1) % FRAMES.length] };
    return given.plain ? { ...given, plain: framed } : framed;
  });
}

module.exports = { corners, echo, echoTones, feet, frameSides, lightGround, varyGrounds };
