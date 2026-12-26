/**
 * Cover and closing slides: the page gives a title, a subtitle and a detail line, and this module
 * sizes and places them and draws one of several artworks beside them. The text keeps to the left,
 * the artwork to the right or the foot, and every artwork is clipped to its own area, so no shape
 * can reach the text or the slide's edge.
 */
const WIDTH = 40 / 3;
const HEIGHT = 7.5;
const TITLE_SIZES = [54, 50, 46, 42, 38, 34, 30];
const SUBTITLE_SIZES = [24, 22, 20, 18];
const DETAIL_SIZES = [16, 15, 14];
const TITLE_LINES = 4;

/** Where each kind of artwork may draw, and where the text goes beside it. */
const areas = {
  side: { art: [8.75, 0, WIDTH, HEIGHT], text: { x: 0.8, y: 0.9, w: 7.45, h: 5.7 } },
  figure: { art: [7.75, 0, WIDTH, HEIGHT], text: { x: 0.8, y: 0.9, w: 6.45, h: 5.7 } },
  foot: { art: [0, 5.35, WIDTH, HEIGHT], text: { x: 0.8, y: 0.7, w: 11.4, h: 4.3 } },
};

const circle = (cx, cy, r, points = 72) => Array.from({ length: points }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / points), cy + r * Math.sin((2 * Math.PI * i) / points)]);
const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
/** A quarter disc in a square cell, its corner at one of the cell's four corners. */
function quarter(x, y, size, corner) {
  const [cx, cy] = [[x, y], [x + size, y], [x + size, y + size], [x, y + size]][corner];
  const arc = Array.from({ length: 25 }, (_, i) => corner * (Math.PI / 2) + (Math.PI / 2) * (i / 24));
  return [[cx, cy], ...arc.map((angle) => [cx + size * Math.cos(angle), cy + size * Math.sin(angle)])];
}
/** A pointed leaf from a to b, `fat` as a share of its length. */
function leaf([ax, ay], [bx, by], fat) {
  const curve = (side) => Array.from({ length: 21 }, (_, i) => {
    const t = i / 20;
    const bulge = side * fat * Math.sin(Math.PI * t) ** 0.9;
    return [ax + (bx - ax) * t - (by - ay) * bulge, ay + (by - ay) * t + (bx - ax) * bulge];
  });
  return [...curve(1), ...curve(-1).reverse()];
}

/** Artworks: each returns [polygon, tone] in drawing order. Tones are resolved against the background. */
const artworks = {
  rings: { area: 'side', draw: () => [3.8, 3.05, 2.3, 1.55, 0.85].map((r, i) => [circle(12.7, 3.75, r), ['faint', 'soft', 'primary', 'secondary', 'accent'][i]]) },
  ribbons: { area: 'side', draw: () => [['faint', 0], ['soft', 1.1], ['primary', 2.2], ['secondary', 3.3], ['accent', 4]].map(([tone, shift]) => [
    [[8.9 + shift, 7.5], [12.2 + shift, 0], [13 + shift + (tone === 'accent' ? -0.35 : 0.3), 0], [9.7 + shift + (tone === 'accent' ? -0.35 : 0.3), 7.5]], tone]) },
  tiles: { area: 'side', draw: () => {
    const size = (WIDTH - 8.75) / 3;
    const tones = ['primary', 'faint', 'secondary', 'soft', 'accent', 'primary', 'soft', 'secondary', 'faint', 'secondary', 'primary', 'soft', 'soft', 'accent', 'primary'];
    return tones.flatMap((tone, i) => {
      const [x, y] = [8.75 + (i % 3) * size, Math.floor(i / 3) * size];
      return [[box(x, y, size, size), i % 2 ? 'faint' : 'soft'], [quarter(x, y, size, (i * 3 + Math.floor(i / 3)) % 4), tone === 'faint' || tone === 'soft' ? 'secondary' : tone]];
    });
  } },
  honeycomb: { area: 'side', draw: () => {
    const r = 0.86;
    const cells = [[0, 1, 'faint'], [1, 0, 'soft'], [1, 1, 'primary'], [1, 2, 'soft'], [2, 0, 'primary'], [2, 1, 'secondary'], [2, 2, 'primary'], [2, 3, 'faint'], [3, 0, 'soft'], [3, 1, 'accent'], [3, 2, 'soft'], [3, 3, 'primary']];
    return cells.map(([col, row, tone]) => {
      const [cx, cy] = [9.6 + col * r * 1.5, 1.05 + row * r * Math.sqrt(3) + (col % 2 ? r * 0.87 : 0)];
      return [circle(cx, cy, r * 0.93, 6), tone];
    });
  } },
  facets: { area: 'side', draw: () => {
    const p = [[9.4, 0], [11.3, 0], [13.34, 0], [10.2, 1.9], [12.1, 1.5], [13.34, 2.2], [9.2, 3.9], [11.2, 3.5], [12.6, 3.9], [10.1, 5.7], [11.9, 5.4], [13.34, 5.6], [9.3, 7.5], [11, 7.5], [13.34, 7.5]];
    const faces = [[0, 1, 3, 'soft'], [1, 4, 3, 'primary'], [1, 2, 4, 'faint'], [2, 5, 4, 'soft'], [3, 7, 6, 'faint'], [3, 4, 7, 'secondary'], [4, 8, 7, 'primary'], [4, 5, 8, 'soft'], [6, 7, 9, 'soft'],
      [7, 10, 9, 'primary'], [7, 8, 10, 'accent'], [8, 11, 10, 'primary'], [5, 11, 8, 'secondary'], [9, 13, 12, 'faint'], [9, 10, 13, 'soft'], [10, 14, 13, 'secondary'], [10, 11, 14, 'soft']];
    return faces.map(([a, b, c, tone]) => [[p[a], p[b], p[c]], tone]);
  } },
  leaves: { area: 'side', draw: () => [[[11.3, 7.5], [9.1, 4.6], 0.2, 'soft'], [[11.4, 7.5], [13.2, 4.4], 0.2, 'faint'], [[11.3, 6.4], [9.6, 2.7], 0.2, 'primary'], [[11.5, 6.2], [13.1, 2.3], 0.19, 'secondary'],
    [[11.4, 5], [10.6, 0.9], 0.17, 'accent'], [[11.6, 4.8], [12.4, 0.5], 0.16, 'primary']].map(([a, b, fat, tone]) => [leaf(a, b, fat), tone]) },
  arches: { area: 'side', draw: () => {
    const arch = (cx, r, top) => [...Array.from({ length: 37 }, (_, i) => [cx - r * Math.cos((Math.PI * i) / 36), top + r - r * Math.sin((Math.PI * i) / 36)]), [cx + r, HEIGHT], [cx - r, HEIGHT]];
    return [[arch(11.4, 2.2, 1.1), 'faint'], [arch(11.4, 1.75, 1.75), 'soft'], [arch(11.4, 1.3, 2.4), 'primary'], [arch(11.4, 0.85, 3.05), 'secondary'], [arch(11.4, 0.42, 3.75), 'accent']];
  } },
  columns: { area: 'side', draw: () => [1.6, 2.6, 2.1, 3.6, 4.5, 5.9].map((h, i) => [box(9.15 + i * 0.68, HEIGHT - h, 0.54, h), ['faint', 'soft', 'primary', 'secondary', 'primary', 'accent'][i]]) },
  network: { area: 'side', draw: () => {
    const nodes = [[9.7, 2.2, 0.2, 'secondary'], [11.2, 1.1, 0.3, 'primary'], [12.6, 2.3, 0.22, 'secondary'], [11.3, 3.6, 0.5, 'accent'], [9.8, 4.9, 0.3, 'primary'], [12.7, 4.7, 0.34, 'primary'], [11.2, 6.2, 0.24, 'secondary'], [9.4, 6.6, 0.16, 'secondary'], [12.8, 6.6, 0.18, 'secondary']];
    const links = [[0, 1], [1, 2], [0, 3], [1, 3], [2, 3], [3, 4], [3, 5], [4, 6], [5, 6], [3, 6], [4, 7], [5, 8], [0, 4], [2, 5]];
    const bar = ([ax, ay], [bx, by], half = 0.022) => {
      const length = Math.hypot(bx - ax, by - ay);
      const [nx, ny] = [(-(by - ay) / length) * half, ((bx - ax) / length) * half];
      return [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]];
    };
    return [...links.map(([a, b]) => [bar(nodes[a], nodes[b]), 'soft']), ...nodes.flatMap(([x, y, r, tone]) => [[circle(x, y, r * 1.55, 48), 'faint'], [circle(x, y, r, 48), tone]])];
  } },
  halftone: { area: 'side', draw: () => Array.from({ length: 70 }, (_, i) => {
    const [col, row] = [i % 7, Math.floor(i / 7)];
    const grown = (col + (9 - Math.abs(row - 5))) / 15;
    return [circle(9.3 + col * 0.62, 0.95 + row * 0.62, 0.05 + 0.24 * grown ** 1.6, 24), (col === 5 && row === 4) ? 'accent' : col > 4 ? 'primary' : col > 2 ? 'secondary' : 'soft'];
  }) },
  waves: { area: 'foot', draw: () => [[5.75, 0.3, 0, 'faint'], [6.1, 0.28, 1.4, 'soft'], [6.5, 0.24, 2.9, 'primary'], [6.95, 0.18, 4.2, 'accent']].map(([y, swing, phase, tone]) => [
    [...Array.from({ length: 81 }, (_, i) => [(WIDTH * i) / 80, y + swing * Math.sin(phase + (i / 80) * 2.4 * Math.PI)]), [WIDTH, HEIGHT], [0, HEIGHT]], tone]) },
  hills: { area: 'foot', draw: () => [
    [[[0, 7.5], [0, 6.6], [2.2, 5.6], [4.4, 6.7], [6.4, 5.8], [8.8, 6.8], [11, 5.45], [13.34, 6.5], [13.34, 7.5]], 'faint'],
    [[[0, 7.5], [0, 7], [3.4, 6.2], [5.6, 7], [8.2, 6.3], [10.4, 7], [13.34, 6.1], [13.34, 7.5]], 'soft'],
    [[[0, 7.5], [2, 6.95], [5, 7.3], [9.4, 6.75], [13.34, 7.2], [13.34, 7.5]], 'primary'], [circle(11.9, 5.95, 0.33, 48), 'accent']] },
};
/** What a figure stands on: a pale disc on white, or a white panel beside the dark title. */
const backdrop = { light: [[circle(10.55, 3.75, 2.75), 'faint']], dark: [[box(7.75, 0, WIDTH - 7.75, HEIGHT), 'paper']] };
const FIGURE_BOX = [8.05, 1.1, 5, 5.3];
/** A photo fills the same side to its edges. */
const PHOTO_BOX = [7.75, 0, WIDTH - 7.75, HEIGHT];

/** Cover designs: every artwork on the dark surface and on white. */
const covers = Object.keys(artworks).flatMap((name) => [`${name}-dark`, `${name}-light`]);

/** The part of a polygon inside a rectangle (Sutherland–Hodgman). */
function clip(polygon, [left, top, right, bottom]) {
  const sides = [[0, left, 1], [0, right, -1], [1, top, 1], [1, bottom, -1]];
  return sides.reduce((points, [axis, limit, sign]) => points.flatMap((point, i) => {
    const last = points[(i + points.length - 1) % points.length];
    const inside = (p) => sign * (p[axis] - limit) >= 0;
    const crossing = () => {
      const t = (limit - last[axis]) / (point[axis] - last[axis]);
      return [last[0] + t * (point[0] - last[0]), last[1] + t * (point[1] - last[1])];
    };
    if (inside(point)) return inside(last) ? [point] : [crossing(), point];
    return inside(last) ? [crossing()] : [];
  }), polygon);
}

/** The largest size at which the text fits, with its height; null when none does. */
function fit(ruler, text, width, sizes, style, most) {
  for (const size of sizes) {
    const h = ruler.height(text, width, size, style);
    if (h <= Math.min(most, ruler.height('X', width, size, style) * TITLE_LINES)) return { size, h };
  }
  return null;
}

/**
 * { background, heading, elements } for a page with a `cover`: the artwork first, then the text,
 * set as one block centred in its area.
 */
function layoutCover(page, ruler, look) {
  const given = page.cover === true ? {} : page.cover;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('Give the cover as {"subtitle": "...", "detail": "..."}.');
  const [drawn, ground] = look.split('-');
  // A source line sits at the foot of the slide, where a foot artwork would run under it.
  const name = page.source && artworks[drawn].area === 'foot' ? 'rings' : drawn;
  const photo = given.photo ?? null;
  const figure = given.figure ?? null;
  const { area, draw } = photo ? { area: 'figure', draw: () => [] } : figure ? { area: 'figure', draw: () => backdrop[ground] } : artworks[name];
  const { art, text } = areas[area];
  const dark = ground === 'dark';
  const parts = [['subtitle', given.subtitle, SUBTITLE_SIZES, 'body', 0.28], ['detail', given.detail, DETAIL_SIZES, 'body', 0.35]].filter(([, value]) => value);
  const title = fit(ruler, page.title, text.w, TITLE_SIZES, 'title', text.h * 0.62);
  if (!title) throw new Error('The title is too long for a cover: shorten it.');
  const placed = parts.map(([part, value, sizes, style, gap]) => {
    const found = fit(ruler, value, text.w, sizes, style, text.h * 0.25);
    if (!found) throw new Error(`The cover ${part} is too long: shorten it.`);
    return { part, value, gap, ...found };
  });
  const total = title.h + placed.reduce((sum, { h, gap }) => sum + h + gap, 0);
  let y = text.y + (text.h - total) / 2;
  const heading = { box: [text.x, y, text.w, title.h], role: 'display', size: title.size, valign: 'top' };
  y += title.h;
  const lines = placed.map(({ part, value, size, h, gap }) => {
    const element = { type: 'text', box: [text.x, y + gap, text.w, h], role: 'body', size, text: value, valign: 'top', color: part === 'subtitle' ? (dark ? 'secondary' : 'primary') : (dark ? 'white' : 'muted') };
    y += gap + h;
    return element;
  });
  const shapes = draw().map(([polygon, tone]) => ({ type: 'art', points: clip(polygon, art), tone })).filter(({ points }) => points.length > 2);
  return { background: dark ? 'dark' : 'paper', heading, elements: [...shapes, ...(photo ? [{ type: 'figure', photo, box: PHOTO_BOX }] : figure ? [{ type: 'figure', figure, box: FIGURE_BOX }] : []), ...lines] };
}

module.exports = { clip, covers, layoutCover };
