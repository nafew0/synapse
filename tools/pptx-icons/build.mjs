/**
 * Builds skill/pptx/scripts/icons.json: the Lucide icons named in icons.txt as paths of straight
 * lines and curves on a 24 x 24 grid, which compose.js draws as native shapes.
 *
 * Run from the repository root: node tools/pptx-icons/build.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const folder = path.join(
  path.dirname(createRequire(path.join(root, 'package.json')).resolve('lucide-react')),
  '../esm/icons',
);

const r = (n) => Math.round(n * 100) / 100;
function arc(x1, y1, rx, ry, phi, fa, fs_, x2, y2) {
  // SVG arc -> cubics
  if (!rx || !ry) return [['L', x2, y2]];
  const p = (phi * Math.PI) / 180,
    c = Math.cos(p),
    s = Math.sin(p);
  const dx = (x1 - x2) / 2,
    dy = (y1 - y2) / 2;
  const a = c * dx + s * dy,
    b = -s * dx + c * dy;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const l = (a * a) / rx / rx + (b * b) / ry / ry;
  if (l > 1) {
    rx *= Math.sqrt(l);
    ry *= Math.sqrt(l);
  }
  const q = Math.max(
    0,
    (rx * rx * ry * ry - rx * rx * b * b - ry * ry * a * a) / (rx * rx * b * b + ry * ry * a * a),
  );
  const k = (fa === fs_ ? -1 : 1) * Math.sqrt(q);
  const cx_ = (k * rx * b) / ry,
    cy_ = (-k * ry * a) / rx;
  const cx = c * cx_ - s * cy_ + (x1 + x2) / 2,
    cy = s * cx_ + c * cy_ + (y1 + y2) / 2;
  const t1 = Math.atan2((b - cy_) / ry, (a - cx_) / rx);
  let d = Math.atan2((-b - cy_) / ry, (-a - cx_) / rx) - t1;
  if (!fs_ && d > 0) d -= 2 * Math.PI;
  if (fs_ && d < 0) d += 2 * Math.PI;
  const n = Math.ceil(Math.abs(d) / (Math.PI / 2) - 1e-6) || 1,
    e = d / n,
    h = (4 / 3) * Math.tan(e / 4),
    out = [];
  const pt = (u, v) => [cx + c * rx * u - s * ry * v, cy + s * rx * u + c * ry * v];
  for (let i = 0; i < n; i++) {
    const u = t1 + i * e,
      w = u + e;
    out.push([
      'C',
      ...pt(Math.cos(u) - h * Math.sin(u), Math.sin(u) + h * Math.cos(u)),
      ...pt(Math.cos(w) + h * Math.sin(w), Math.sin(w) - h * Math.cos(w)),
      ...pt(Math.cos(w), Math.sin(w)),
    ]);
  }
  return out;
}
function parse(d) {
  const out = [];
  let i = 0;
  const num = () => {
    const m = /^[\s,]*([+-]?(?:\d*\.\d+|\d+\.?)(?:e[+-]?\d+)?)/i.exec(d.slice(i));
    if (!m) throw Error('num ' + d + ' @' + i);
    i += m[0].length;
    return +m[1];
  };
  const flag = () => {
    const m = /^[\s,]*([01])/.exec(d.slice(i));
    i += m[0].length;
    return +m[1];
  };
  const more = () => /^[\s,]*[+\-.\d]/.test(d.slice(i));
  let x = 0,
    y = 0,
    sx = 0,
    sy = 0,
    px,
    py,
    last = '';
  while (i < d.length) {
    const m = /^[\s,]*([a-zA-Z])/.exec(d.slice(i));
    if (!m) break;
    i += m[0].length;
    let c = m[1];
    do {
      const R = c === c.toLowerCase(),
        C = c.toUpperCase(),
        X = () => num() + (R ? x : 0),
        Y = () => num() + (R ? y : 0);
      if (C === 'M') {
        [x, y] = [X(), Y()];
        [sx, sy] = [x, y];
        out.push(['M', x, y]);
        c = R ? 'l' : 'L';
      } else if (C === 'L') {
        [x, y] = [X(), Y()];
        out.push(['L', x, y]);
      } else if (C === 'H') {
        x = X();
        out.push(['L', x, y]);
      } else if (C === 'V') {
        y = Y();
        out.push(['L', x, y]);
      } else if (C === 'C' || C === 'S') {
        let a, b;
        if (C === 'C') {
          a = X();
          b = Y();
        } else {
          [a, b] = 'CS'.includes(last) ? [2 * x - px, 2 * y - py] : [x, y];
        }
        const e = X(),
          f = Y(),
          g = X(),
          h = Y();
        out.push(['C', a, b, e, f, g, h]);
        [px, py, x, y] = [e, f, g, h];
      } else if (C === 'Q' || C === 'T') {
        let a, b;
        if (C === 'Q') {
          a = X();
          b = Y();
        } else {
          [a, b] = 'QT'.includes(last) ? [2 * x - px, 2 * y - py] : [x, y];
        }
        const g = X(),
          h = Y();
        out.push([
          'C',
          x + (2 / 3) * (a - x),
          y + (2 / 3) * (b - y),
          g + (2 / 3) * (a - g),
          h + (2 / 3) * (b - h),
          g,
          h,
        ]);
        [px, py, x, y] = [a, b, g, h];
      } else if (C === 'A') {
        const a = num(),
          b = num(),
          p = num(),
          f = flag(),
          s = flag(),
          g = X(),
          h = Y();
        out.push(...arc(x, y, a, b, p, f, s, g, h));
        [x, y] = [g, h];
      } else if (C === 'Z') {
        out.push(['Z']);
        [x, y] = [sx, sy];
      }
      last = C;
    } while (c.toUpperCase() !== 'Z' && more());
  }
  return out;
}
const n = (o, k, f = 0) => +(o[k] ?? f);
function shape([t, a]) {
  if (t === 'path') return parse(a.d);
  if (t === 'circle' || t === 'ellipse') {
    const cx = n(a, 'cx'),
      cy = n(a, 'cy'),
      rx = n(a, 'r', a.rx),
      ry = n(a, 'r', a.ry);
    return parse(
      `M${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}Z`,
    );
  }
  if (t === 'line')
    return [
      ['M', n(a, 'x1'), n(a, 'y1')],
      ['L', n(a, 'x2'), n(a, 'y2')],
    ];
  if (t === 'polyline' || t === 'polygon') {
    const p = a.points
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const o = [];
    for (let i = 0; i < p.length; i += 2) o.push([i ? 'L' : 'M', p[i], p[i + 1]]);
    if (t === 'polygon') o.push(['Z']);
    return o;
  }
  if (t === 'rect') {
    const x = n(a, 'x'),
      y = n(a, 'y'),
      w = n(a, 'width'),
      h = n(a, 'height'),
      q = n(a, 'rx', a.ry ?? 0);
    return q
      ? parse(
          `M${x + q} ${y}H${x + w - q}A${q} ${q} 0 0 1 ${x + w} ${y + q}V${y + h - q}A${q} ${q} 0 0 1 ${x + w - q} ${y + h}H${x + q}A${q} ${q} 0 0 1 ${x} ${y + h - q}V${y + q}A${q} ${q} 0 0 1 ${x + q} ${y}Z`,
        )
      : parse(`M${x} ${y}H${x + w}V${y + h}H${x}Z`);
  }
  throw Error(t);
}

/** The shapes of an icon; a renamed icon's file only points at the new name. */
async function nodesOf(name) {
  const file = path.join(folder, `${name}.js`);
  const renamed = /export \{ default.* \} from '\.\/(.+?)\.js'/.exec(fs.readFileSync(file, 'utf8'));
  return renamed ? nodesOf(renamed[1]) : (await import(pathToFileURL(file).href)).__iconNode;
}

const icons = {};
for (const line of fs.readFileSync(path.join(here, 'icons.txt'), 'utf8').trim().split('\n')) {
  const [name, words] = line.split('|');
  if (icons[name]) {
    icons[name].words += ` ${words}`;
    continue;
  }
  const node = await nodesOf(name);
  icons[name] = {
    words,
    path: node
      .flatMap(shape)
      .map(([command, ...values]) => command + values.map(r).join(' '))
      .join(''),
  };
}
const rows = Object.entries(icons).map(
  ([name, icon]) => ` ${JSON.stringify(name)}: ${JSON.stringify(icon)}`,
);
fs.writeFileSync(path.join(root, 'skill/pptx/scripts/icons.json'), `{\n${rows.join(',\n')}\n}\n`);
console.log(`${rows.length} icons`);
