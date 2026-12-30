/**
 * Slide backgrounds painted as one picture: colour gradients, soft light, a deck's artwork with
 * depth, and the colour panel a title or a drawing stands on. A picture gives gradients and
 * shadows that look the same in every viewer, and nothing on the slide to select by accident.
 */
const { contrast, fromLch, lch, mix } = require('./colors');
const { corners, feet } = require('./ground');
const { clip } = require('./cover');

const WIDTH = 40 / 3;
const HEIGHT = 7.5;
const PIXELS = 120;
const QUALITY = 86;

const round = (value) => Math.round(value * PIXELS * 10) / 10;
const pathOf = (points) => `M${points.map(([x, y]) => `${round(x)} ${round(y)}`).join('L')}Z`;

/** Collects definitions and shapes for one picture. */
class Scene {
  constructor() {
    this.defs = [];
    this.body = [];
  }

  gradient(from, to, angle = 45, opacity = [1, 1]) {
    const id = `g${this.defs.length}`;
    const turn = (angle * Math.PI) / 180;
    const [x, y] = [Math.cos(turn) / 2, Math.sin(turn) / 2];
    this.defs.push(`<linearGradient id="${id}" x1="${0.5 - x}" y1="${0.5 - y}" x2="${0.5 + x}" y2="${0.5 + y}"><stop offset="0" stop-color="#${from}" stop-opacity="${opacity[0]}"/><stop offset="1" stop-color="#${to}" stop-opacity="${opacity[1]}"/></linearGradient>`);
    return `url(#${id})`;
  }

  fill([x, y, w, h], from, to, angle) {
    this.body.push(`<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" fill="${this.gradient(from, to, angle)}"/>`);
  }

  /** A soft light that fades to nothing. */
  glow(x, y, radius, color, opacity, area = [0, 0, WIDTH, HEIGHT]) {
    const id = `g${this.defs.length}`;
    this.defs.push(`<radialGradient id="${id}"><stop offset="0" stop-color="#${color}" stop-opacity="${opacity}"/><stop offset="0.45" stop-color="#${color}" stop-opacity="${opacity * 0.5}"/><stop offset="1" stop-color="#${color}" stop-opacity="0"/></radialGradient>`);
    const [ax, ay, aw, ah] = area;
    this.defs.push(`<clipPath id="${id}c"><rect x="${round(ax)}" y="${round(ay)}" width="${round(aw)}" height="${round(ah)}"/></clipPath>`);
    this.body.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(radius)}" fill="url(#${id})" clip-path="url(#${id}c)"/>`);
  }

  shape(points, from, to, { opacity = [1, 1], angle = 60, shadow = false } = {}) {
    if (points.length < 3) return;
    this.body.push(`<path d="${pathOf(points)}" fill="${this.gradient(from, to, angle, opacity)}"${shadow ? ' filter="url(#lift)"' : ''}/>`);
  }

  svg() {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH * PIXELS}" height="${HEIGHT * PIXELS}"><defs>` +
      '<filter id="lift" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="-3" dy="5" stdDeviation="9" flood-color="#000" flood-opacity="0.2"/></filter>' +
      `${this.defs.join('')}</defs>${this.body.join('')}</svg>`;
  }
}

const shift = (color, lightness, turn = 0) => {
  const [l, c, h] = lch(color);
  return fromLch([Math.min(0.99, Math.max(0.05, l + lightness)), c, h + turn]);
};

/** The colours each artwork tone runs between, on a deep ground or on a light one. */
function artPairs(design, onDeep, ground) {
  const { main, next, third, accent } = design;
  const veil = (a, b) => ({ from: 'FFFFFF', to: 'FFFFFF', opacity: [a, b] });
  const lifted = (color) => (contrast(color, ground) < 1.35 ? shift(color, 0.14) : color);
  if (onDeep) {
    return {
      paper: { from: 'FFFFFF', to: mix('FFFFFF', main, 0.08) }, faint: veil(0.1, 0.03), soft: veil(0.2, 0.07),
      primary: { from: lifted(shift(next, 0.08)), to: lifted(main) }, secondary: { from: shift(third, 0.2), to: shift(next, 0.1) }, accent: { from: shift(accent, 0.05), to: shift(accent, -0.08, -14) },
      mid: veil(0.26, 0.1),
    };
  }
  return {
    paper: { from: 'FFFFFF', to: 'FFFFFF' }, faint: { from: mix('FFFFFF', main, 0.1), to: mix('FFFFFF', next, 0.2) }, soft: { from: mix('FFFFFF', main, 0.26), to: mix('FFFFFF', next, 0.42) },
    primary: { from: shift(next, 0.05), to: main }, secondary: { from: shift(third, 0.14), to: shift(next, 0.06) }, accent: { from: shift(accent, 0.05), to: shift(accent, -0.08, -14) },
    mid: { from: mix('FFFFFF', main, 0.36), to: mix('FFFFFF', next, 0.52) },
  };
}

const flip = { tr: ([x, y]) => [x, y], br: ([x, y]) => [x, 1 - y], bl: ([x, y]) => [-1 - x, 1 - y] };

/** The deck's artwork as a corner piece `size` inches wide, in the given corner of a box. */
function motif(scene, name, [bx, by, bw, bh], size, corner, pairs, strength = 1) {
  const place = (polygon, tone) => {
    const { from, to, opacity = [1, 1] } = pairs[tone];
    scene.shape(clip(polygon, [bx, by, bx + bw, by + bh]), from, to, { opacity: opacity.map((o) => o * strength) });
  };
  if (feet[name]) {
    feet[name]().forEach(([polygon, tone]) => place(polygon.map(([x, y]) => [bx + (x / WIDTH) * bw, by + bh - (HEIGHT - y) * 2.4]), tone));
    return;
  }
  corners[name]().forEach(([polygon, tone]) => place(polygon.map((point) => {
    const [x, y] = flip[corner](point);
    return corner === 'bl' ? [bx + (x + 1) * size, by + bh - (1 - y) * size] : corner === 'br' ? [bx + bw + x * size, by + bh - (1 - y) * size] : [bx + bw + x * size, by + y * size];
  }), tone));
}

/** The ground of a page before anything is drawn on it. */
function paintGround(scene, design, ground) {
  const { main, next, third, night, accent, name } = design;
  const all = [0, 0, WIDTH, HEIGHT];
  if (ground === 'dark') {
    scene.fill(all, night, shift(night, 0.035), 30);
    scene.glow(12.6, 0.2, 7, shift(night, 0.17), 0.6);
    scene.glow(0.4, 7.8, 5.6, shift(night, 0.1), 0.5);
  } else if (ground === 'bold') {
    scene.fill(all, main, name === 'editorial' ? main : next, 25);
    if (name !== 'editorial') {
      scene.glow(12.4, 0.4, 6.4, shift(next, 0.09), 0.36);
      scene.glow(0.6, 7.6, 5.5, night, 0.36);
    }
  } else {
    const { page } = design.sets.light;
    scene.fill(all, page, page);
    if (name === 'glow') {
      const pastel = (color, chroma) => fromLch([0.9, design.grey ? 0.03 : chroma, lch(color)[2]]);
      scene.glow(0.8, 0.4, 6.8, pastel(main, 0.06), 0.95);
      scene.glow(12.9, 1.2, 6.4, pastel(third, 0.055), 0.8);
      scene.glow(10.6, 8, 6, pastel(accent, 0.05), 0.45);
      scene.glow(2.6, 8.2, 5, pastel(next, 0.06), 0.7);
    }
  }
}

/** A panel down one side of a page or, when `tall` is given, across its top: in the deck's main colour or, behind a drawing, in a pastel. */
function paintPanel(scene, design, { at: [x, w], tall = HEIGHT, kind, room = 3.6 }, cover) {
  const box = [x, 0, w, tall];
  if (kind === 'pale') {
    const { pale: tint, stage } = design.sets.light;
    const middle = [x + w / 2, HEIGHT / 2];
    scene.fill(box, tint, design.name === 'editorial' ? tint : mix(tint, stage, 0.6), 70);
    scene.shape(clip(Array.from({ length: 96 }, (_, i) => [middle[0] + w * 0.46 * Math.cos((Math.PI * i) / 48), middle[1] + w * 0.46 * Math.sin((Math.PI * i) / 48)]), [x, 0, x + w, HEIGHT]), mix(stage, 'FFFFFF', 0.25), stage, { angle: 90 });
    return;
  }
  const { main, next, night } = design;
  scene.fill(box, main, design.name === 'editorial' ? main : next, 65);
  if (design.name !== 'editorial') {
    scene.glow(x + w, 0, 4.6, shift(next, 0.09), 0.4, box);
    scene.glow(x, tall, 4.4, night, 0.4, box);
  }
  if (room > 1.2) motif(scene, cover.split('-')[0], box, Math.min(3.5, w * 0.85, room), 'br', artPairs(design, true, main), 0.75);
}

/** Area of a polygon in square inches. */
const areaOf = (points) => Math.abs(points.reduce((total, [x, y], i) => { const [nx, ny] = points[(i + 1) % points.length]; return total + x * ny - nx * y; }, 0)) / 2;

/** The picture for a page: { ground, panel: { at: [x, w], tall, kind, room }, art: cover shapes, echo }. */
function paint(design, cover, { ground, panel, art, echo }) {
  const scene = new Scene();
  paintGround(scene, design, ground);
  if (panel) paintPanel(scene, design, panel, cover);
  const deep = ground === 'dark' || ground === 'bold';
  const base = design.sets[ground].page;
  const pairs = artPairs(design, deep, base);
  // The accent is a spark: a shape that covers much of the slide takes the deck's own colour.
  for (const { points, tone: given } of art ?? []) {
    const tone = given === 'accent' && areaOf(points) > 5 ? 'secondary' : given;
    scene.shape(points, pairs[tone].from, pairs[tone].to, { opacity: pairs[tone].opacity, shadow: !['faint', 'soft'].includes(tone) });
  }
  for (const { polygons, tone } of echo ?? []) {
    const { from, to, opacity = [1, 1] } = pairs[tone];
    polygons.forEach((points) => scene.shape(points, from, to, { opacity: opacity.map((o) => o * (deep ? 0.7 : 0.55)) }));
  }
  return scene.svg();
}

const painted = new Map();

/** The picture as a data address for pptxgenjs, or null where the image tool is missing. */
async function backdrop(design, cover, spec) {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    return null;
  }
  const svg = paint(design, cover, spec);
  if (!painted.has(svg)) {
    const image = await sharp(Buffer.from(svg)).jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
    painted.set(svg, `image/jpeg;base64,${image.toString('base64')}`);
  }
  return painted.get(svg);
}

module.exports = { backdrop, paint };
