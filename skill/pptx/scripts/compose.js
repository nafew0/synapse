/**
 * Compose editable pages from an outline and separately authored page specs.
 * node compose.js outline.json draft.pptx [page-number]
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const PptxGenJS = require('pptxgenjs');
const families = require('./overview-themes.json');
const palettes = require('./palettes.json');
const infographics = require('../infographics/manifest.json').filter((design) => !design.unsafe);

/** Item counts each infographic kind has designs for, whatever the subject. */
const infographicCounts = infographics.filter((design) => !design.about).reduce((counts, design) => {
  (counts[design.kind] ??= new Set()).add(design.items);
  return counts;
}, {});
/** Steps and dates both read left to right, so when the composer picks the design they share them. */
const siblings = { process: ['timeline'], timeline: ['process'] };
const countsFor = (block) => new Set([block.kind, ...(block.minSize ? siblings[block.kind] ?? [] : [])].flatMap((kind) => [...(infographicCounts[kind] ?? [])]));
const { addBars } = require('./overview-chart');
const { accentRamp, blends, contrast, mix, legible } = require('./colors');
const { layoutCover } = require('./cover');
const { chooseLook } = require('./look');
const { dress } = require('./style');
const { backdrop } = require('./backdrop');
const { strokes } = require('./icons');
const { ARROW_POINT, Ruler, UNIT, dressPages, layoutPages, sharedTitleSize, splitTitles, textsOf, tuckCitations, withoutDesigns } = require('./flow');
const { illustrate, onTopic } = require('./topics');
const { caption, creditRuns, crop, creditTexts, fullCredit, placePhotos, readPhotos, sharpBox } = require('./photos');
const { echo, echoTones, frameSides, lightGround, varyGrounds } = require('./ground');
const { checkContent } = require('./evidence');
const { readPagesFrom } = require('./pages');
const { cite, isReferences, readReferences, referencePages, referenceTexts, uncited, usesBangla } = require('./references');

const WIDTH = 40 / 3;
const HEIGHT = 7.5;

const roleStyles = {
  hero: { fontSize: 88, bold: true },
  display: { fontSize: 48, bold: true },
  title: { fontSize: 34, bold: true },
  subhead: { fontSize: 22, bold: true },
  body: { fontSize: 17 },
  label: { fontSize: 14, bold: true },
  metric: { fontSize: 46, bold: true },
  caption: { fontSize: 11 },
};
const titleRoles = new Set(['hero', 'display', 'title']);
const largeRoles = new Set(['hero', 'display', 'title', 'metric', 'subhead']);
/** A picture for pptxgenjs. A .jpg goes in as data: named by its path, it is left out of the file's content types and the deck does not validate. */
const picture = (file) => (/\.jpe?g$/i.test(file) ? { data: `image/jpeg;base64,${fs.readFileSync(file).toString('base64')}` } : { path: file });

/** Height of the line that credits a photo, over the photo's foot. */
const CREDIT_STRIP = 0.28;
const cardRoles = { label: { fontSize: 12, bold: true }, heading: { fontSize: 20, bold: true }, body: { fontSize: 15 } };

/** Fonts a deck style may name: each is on Windows and macOS Office and has a metric-compatible
 *  stand-in in the sandbox (Liberation, Carlito, Caladea, Gelasio, Selawik), so renders match. */
const styleFonts = new Set(['Arial', 'Calibri', 'Cambria', 'Georgia', 'Segoe UI', 'Times New Roman']);
const styleColors = ['dark', 'paper', 'ink', 'muted', 'primary', 'secondary', 'accent', 'rule', 'surface', 'border'];

/** Bangla policy (kb/decisions/bangla-nikosh-font-policy.md): new Bangla text is set in Nikosh.
 *  Nikosh draws smaller than Latin faces at the same size, so Bangla runs are set 10% larger. */
const bangla = /[\u0980-\u09FF]/;
const banglaFont = 'Nikosh';
const banglaScale = 1.1;

const unresolvedCopy = /\[\s*(?:insert|add|confirm|verify)\b|\b(?:photo|image) pending\b/i;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function textValue(value) {
  if (typeof value !== 'string' || !value.trim() || unresolvedCopy.test(value)) {
    throw new Error(`Use non-empty, resolved text${value ? `, not ${JSON.stringify(value).slice(0, 60)}` : ''}.`);
  }
  return value;
}

function bounds(value, flat = false) {
  if (!Array.isArray(value) || value.length !== 4 || value.some((n) => !Number.isFinite(n))) {
    throw new Error('Give box as [x, y, width, height] in inches.');
  }
  const [x, y, w, h] = value;
  if (x < 0 || y < 0 || w < 0 || h < 0 || (!flat && (!w || !h)) ||
      (!w && !h) || x + w > WIDTH + 0.001 || y + h > HEIGHT + 0.001) {
    throw new Error(`Box [${value}] goes outside the 13.33 × 7.5 slide or has no size.`);
  }
  return { x, y, w, h };
}

const hex = /^[0-9A-Fa-f]{6}$/;

/**
 * The deck's look: the theme family, overridden by the outline's optional `style` block where
 * that block is valid. A colour set that fails a contrast check is dropped as a whole, so a
 * deck never ships a palette nobody can read; `notes` says what was dropped and why.
 */
function resolveTheme(family, style, pack) {
  const colors = { ...family.colors, ...family.surfaces, white: 'FFFFFF' };
  colors.surface ??= 'FFFFFF';
  colors.border ??= colors.rule;
  const theme = { colors, titleFont: family.titleFont, bodyFont: 'Arial', radius: 0.12, border: true, custom: false, notes: [] };
  if (pack) {
    Object.assign(colors, pack.colors, { panel: pack.colors.dark, wash: pack.colors.surface, table: pack.colors.surface, chart: pack.colors.paper });
    theme.titleFont = pack.titleFont;
    theme.bodyFont = pack.bodyFont;
    theme.radius = pack.shape?.radius ?? theme.radius;
    theme.border = pack.shape?.border ?? theme.border;
    theme.shadow = pack.shape?.shadow ?? false;
  }
  if (style === undefined) return theme;
  if (!style || typeof style !== 'object') {
    theme.notes.push('style must be an object; using the palette.');
    return theme;
  }

  const given = style.colors ?? {};
  const bad = Object.entries(given).filter(([name, value]) => !styleColors.includes(name) || !hex.test(String(value)));
  bad.forEach(([name]) => theme.notes.push(`style colour "${name}" ignored: use one of ${styleColors.join(', ')} as RRGGBB.`));
  const candidate = { ...colors, ...Object.fromEntries(Object.entries(given).filter(([name]) => !bad.some(([b]) => b === name))) };
  const checks = [
    ['ink on paper', candidate.ink, candidate.paper, 4.5],
    ['ink on surface', candidate.ink, candidate.surface, 4.5],
    ['white on dark', candidate.white, candidate.dark, 4.5],
    ['muted on paper', candidate.muted, candidate.paper, 3],
    ['primary on paper', candidate.primary, candidate.paper, 3],
  ].filter(([, fg, bg, min]) => contrast(fg, bg) < min);
  if (checks.length) {
    theme.notes.push(`style colours not used (${checks.map(([what]) => what).join(', ')} too low in contrast); using the palette's.`);
  } else if (Object.keys(given).length > bad.length) {
    Object.assign(colors, candidate);
    theme.custom = true;
  }

  for (const key of ['titleFont', 'bodyFont']) {
    if (style[key] === undefined) continue;
    if (styleFonts.has(style[key])) {
      theme[key] = style[key];
      theme.custom = true;
    } else {
      theme.notes.push(`style ${key} "${style[key]}" ignored: use one of ${[...styleFonts].join(', ')}.`);
    }
  }
  if (style.cardRadius !== undefined) {
    if (Number.isFinite(style.cardRadius) && style.cardRadius >= 0 && style.cardRadius <= 0.3) theme.radius = style.cardRadius;
    else theme.notes.push('style cardRadius ignored: give inches from 0 to 0.3.');
  }
  if (theme.custom && style.colors?.border) theme.border = true;
  if (style.cardBorder !== undefined) theme.border = style.cardBorder === true;
  return theme;
}

/** How far a dark background may shade towards the primary colour with its text still easy to read. */
function shadeOf({ dark, primary, secondary, accent, white }) {
  const reads = (color) => contrast(white, color) >= 7 && contrast(secondary, color) >= 4.5 && contrast(accent, color) >= 3;
  const steps = blends(dark, primary) ? [0.5, 0.4, 0.3, 0.2, 0.1].map((t) => mix(dark, primary, t)) : [0.16, 0.12, 0.08].map((t) => mix(dark, white, t));
  return steps.find(reads) ?? dark;
}

/** Colours for cover artwork: two quiet tones near the background, then the palette's own. */
function artTones(colors, onDark) {
  const { dark, paper, primary, secondary, accent } = colors;
  if (!onDark) return { paper, faint: mix(paper, primary, 0.1), soft: mix(paper, primary, 0.26), primary, secondary: mix(primary, secondary, 0.55), accent };
  if (contrast(primary, dark) < 1.5) return { paper, faint: mix(dark, 'FFFFFF', 0.1), soft: mix(dark, 'FFFFFF', 0.22), primary: mix(dark, 'FFFFFF', 0.42), secondary, accent };
  return { paper, faint: mix(dark, primary, 0.3), soft: mix(dark, primary, 0.6), primary, secondary, accent };
}

/** Size, weight, face and language for a run of text, with the Bangla font policy applied. */
function runStyle(base, face, value) {
  if (!bangla.test(value)) return { ...base, fontFace: face };
  return { ...base, fontFace: banglaFont, fontSize: Math.round(base.fontSize * banglaScale), lang: 'bn-BD' };
}

function renderPage(deck, slide, page, theme, base, frame) {
  const background = page.background ?? 'paper';
  const { design } = theme;
  const set = design?.sets[background];
  const onDark = set ? set.glass > 0 : background === 'dark' || background === 'panel';
  const tinted = !set && background === 'paper' && !page.cover && theme.light;
  const colors = set ?? (tinted ? theme.light : theme.colors);
  const color = (name) => {
    if (!Object.hasOwn(colors, name)) throw new Error(`Unknown theme color "${name}".`);
    return colors[name];
  };
  const ground = set || tinted ? colors.page : color(background);
  slide.background = frame.picture ? { data: frame.picture } : { color: ground };
  const chart = onDark ? { ...colors, ink: colors.white, muted: colors.secondary, rule: colors.muted, primary: set ? colors.primary : colors.accent, ...(set ? { secondary: colors.quiet } : {}) } : colors;
  const tones = { ...artTones(colors, onDark), ...(page.cover || !(theme.light || design) ? {} : echoTones(colors, onDark)) };
  const panels = [];

  function readableColor(preferredName, role, box) {
    const x = box.x + box.w / 2;
    const y = box.y + box.h / 2;
    const panel = panels.findLast((fill) => x >= fill.x && x <= fill.x + fill.w &&
      y >= fill.y && y <= fill.y + fill.h);
    const baseColor = panel?.color ?? (role === 'caption' && footTone ? footTone : ground);
    const minimum = largeRoles.has(role) ? 3 : 4.5;
    const fallbackName = role === 'hero' ? 'primary' : (contrast(colors.white, baseColor) > contrast(colors.ink, baseColor) ? 'white' : 'ink');
    const preferred = color(preferredName ?? fallbackName);
    if (contrast(preferred, baseColor) >= minimum) return preferred;
    for (const name of role === 'hero' || role === 'metric' || role === 'label' ? ['primary', 'accent'] : []) {
      if (contrast(colors[name], baseColor) >= minimum) return colors[name];
    }
    return contrast(colors.white, baseColor) >= contrast(colors.ink, baseColor) ? colors.white : colors.ink;
  }

  /** A colour of the design's own where it reads on what is under it, else ink or white. */
  function readableHex(wanted, role, box) {
    const [x, y] = [box.x + box.w / 2, box.y + box.h / 2];
    const under = panels.findLast((fill) => x >= fill.x && x <= fill.x + fill.w && y >= fill.y && y <= fill.y + fill.h)?.color ?? ground;
    return contrast(wanted, under) >= (largeRoles.has(role) ? 3 : 4.5) ? wanted : readableColor(undefined, role, box);
  }

  function text(data) {
    const role = data.role ?? 'body';
    if (!Object.hasOwn(roleStyles, role)) throw new Error(`Unknown text role "${role}".`);
    if (data.align && !['left', 'center', 'right'].includes(data.align)) {
      throw new Error(`Unknown text alignment "${data.align}".`);
    }
    const box = bounds(data.box);
    const value = textValue(data.text);
    const titled = titleRoles.has(role) || ['title', 'number'].includes(data.face);
    const style = { ...roleStyles[role], ...(data.size ? { fontSize: data.size } : {}), ...(titled && design ? { bold: design.titleBold || bangla.test(value) } : {}) };
    const face = data.face === 'number' ? theme.numberFont : titled ? theme.titleFont : theme.bodyFont;
    const address = data.address && {
      text: textValue(data.address.text),
      options: { hyperlink: { url: data.address.url }, fontSize: data.address.size, color: readableColor('primary', role, box) },
    };
    const unit = data.unit && { text: ` ${textValue(data.unit)}`, options: { ...runStyle({ ...style, fontSize: Math.round(style.fontSize * UNIT) }, face, data.unit) } };
    slide.addText(unit ? [{ text: value }, unit] : address ? [{ text: value, options: { breakLine: true } }, address] : value, {
      ...box, ...runStyle(style, face, value),
      color: data.word !== undefined && set ? readableHex(set.words[data.word], role, box) : readableColor(data.color, role, box),
      align: data.align ?? 'left', margin: 0, valign: data.valign ?? 'mid', ...(data.face === 'number' ? { wrap: false } : {}),
    });
  }

  /** A filled card, rounded and outlined per the deck style, with optional label, heading and
   *  body set inside it as one editable text box. */
  function infographic(data) {
    if (onDark) throw new Error('Infographics are drawn for light backgrounds: use "paper" on this page.');
    const counts = countsFor(data);
    if (!infographicCounts[data.kind]) throw new Error(`Unknown infographic kind "${data.kind}"; use one of ${Object.keys(infographicCounts).join(', ')}.`);
    if (!Array.isArray(data.items) || !counts.has(data.items.length)) {
      throw new Error(`A ${data.kind} takes ${[...counts].sort((a, b) => a - b).join(', ')} items.`);
    }
    const items = data.items.map((item) => {
      const [head, body] = Array.isArray(item) ? item : [item?.head, item?.body];
      return body === undefined || body === '' ? [textValue(head)] : [textValue(head), textValue(body)];
    });
    const box = bounds(data.box);
    if (box.w < 8 || box.h < 4) throw new Error('Give an infographic a box of at least 8 x 4 inches.');
    frame.placements.push({
      slide: frame.slideIndex, page: frame.number, box: [box.x, box.y, box.w, box.h], kind: data.kind, items,
      ...(data.minSize ? { minSize: data.minSize, tolerance: data.tolerance, also: siblings[data.kind] ?? [] } : {}),
      ...(data.centre ? { centre: textValue(data.centre) } : {}),
      seed: `${frame.seed}:${frame.number}`, onTopic: onTopic(infographics, `${page.title} ${frame.subject}`), font: theme.bodyFont,
      accents: theme.accents, ink: colors.ink, paper: colors.paper,
      colors: { ink: colors.ink, paper: colors.paper, dark: colors.dark, surface: colors.surface },
      ...(tinted || set ? { ground } : {}),
    });
  }

  /** Artwork in one tone: polygons already clipped to their area, drawn as one shape. */
  function art(data) {
    const polygons = data.polygons ?? [data.points];
    const [xs, ys] = [0, 1].map((axis) => polygons.flat().map((point) => point[axis]));
    const [x, y] = [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys))];
    const [w, h] = [Math.min(WIDTH, Math.max(...xs)) - x, Math.min(HEIGHT, Math.max(...ys)) - y];
    if (w < 0.01 || h < 0.01) return;
    const points = polygons.flatMap((polygon) => [
      ...polygon.map(([px, py], i) => ({ x: Math.min(w, Math.max(0, px - x)), y: Math.min(h, Math.max(0, py - y)), ...(i ? {} : { moveTo: true }) })), { close: true },
    ]);
    slide.addShape(deck.ShapeType.custGeom, { x, y, w, h, points, fill: { color: tones[data.tone] }, line: { transparency: 100 }, objectName: 'Artwork' });
  }

  function table(data) {
    const box = bounds(data.box);
    const header = data.header;
    const rows = data.rows;
    if (!Array.isArray(header) || !header.length || !Array.isArray(rows) || !rows.length || rows.length > 12 ||
        rows.some((row) => !Array.isArray(row) || row.length !== header.length)) {
      throw new Error('A table needs a header and 1–12 rows, each with one cell per header column.');
    }
    const size = data.size ?? 14;
    const stripe = (row) => (!set ? colors.paper : row % 2 ? (set.glass ? colors.surface : mix(colors.white, set.tints[0], 0.55)) : (set.glass ? ground : colors.white));
    const cell = (value, head, column, row = 0) => {
      const text = textValue(String(value));
      const base = head || (set && !column) ? { fontSize: size, bold: true } : { fontSize: size };
      const { fontFace, fontSize, bold, lang } = runStyle(base, theme.bodyFont, text);
      return {
        text,
        options: {
          fontFace, fontSize, bold, ...(lang ? { lang } : {}),
          color: head && set ? colors.onFilled : head || set?.glass ? colors.white : colors.ink, fill: { color: head ? set?.filled ?? colors.primary : stripe(row) },
          border: [{ type: 'none' }, { type: 'none' }, { type: 'solid', color: colors.rule, pt: 1 }, { type: 'none' }],
          margin: [4, 8, 4, 8], valign: 'middle', align: data.align?.[column] ?? 'left',
        },
      };
    };
    slide.addTable([header.map((value, c) => cell(value, true, c)), ...rows.map((row, r) => row.map((value, c) => cell(value, false, c, r)))], {
      x: box.x, y: box.y, w: box.w, colW: data.colW ?? header.map(() => box.w / header.length),
      rowH: data.rowH ?? Math.min(0.5, box.h / (rows.length + 1)),
    });
  }

  function line(data) {
    const box = bounds(data.box);
    const labels = data.labels;
    const series = data.series;
    if (!Array.isArray(labels) || labels.length < 3 || labels.length > 16 || !Array.isArray(series) || !series.length || series.length > 3 ||
        series.some((one) => !Array.isArray(one.values) || one.values.length !== labels.length || one.values.some((v) => !Number.isFinite(v)))) {
      throw new Error('A line chart needs 3–16 labels and 1–3 series, each with one number per label.');
    }
    const words = `${labels.join(' ')} ${series.map((one) => one.name).join(' ')}`;
    const fontFace = bangla.test(words) ? banglaFont : theme.bodyFont;
    slide.addChart(deck.ChartType.line, series.map((one) => ({ name: textValue(one.name), labels: labels.map(String), values: one.values })), {
      x: box.x, y: box.y, w: box.w, h: box.h, lineSize: 3, lineDataSymbol: 'circle', lineDataSymbolSize: 7,
      chartColors: (onDark ? [colors.accent, colors.secondary, colors.white] : [colors.primary, set ? set.words[1] : theme.accents[1], colors.muted]).slice(0, series.length),
      catAxisLabelFontFace: fontFace, catAxisLabelFontSize: 13, catAxisLabelColor: chart.ink,
      valAxisLabelFontFace: fontFace, valAxisLabelFontSize: 12, valAxisLabelColor: chart.muted,
      valGridLine: { color: chart.rule, size: 0.5 }, catGridLine: { style: 'none' },
      showLegend: series.length > 1, legendPos: 'b', legendFontFace: fontFace, legendFontSize: 12, legendColor: chart.ink, showTitle: false,
    });
  }

  function card(data) {
    const box = bounds(data.box);
    const styled = set && (data.filled ? set.filled : data.tone !== undefined ? set.fills[data.tone] : null);
    const fill = styled || color(frame.flow && !set && onDark && data.color === 'dark' ? 'primary' : data.color ?? 'surface');
    const see = set?.glass && !data.filled ? { color: set.veil, transparency: Math.round(100 * (1 - set.glass)) } : { color: fill };
    panels.push({ ...box, color: fill });
    slide.addShape(theme.radius > 0 ? deck.ShapeType.roundRect : deck.ShapeType.rect, {
      ...box, fill: see,
      line: theme.border && data.border !== false && !(design && data.filled) ? { color: colors.border, width: 1 } : { transparency: 100 },
      ...(theme.radius > 0 ? { rectRadius: theme.radius } : {}),
      ...(theme.shadow && data.shadow !== false ? { shadow: design ? { type: 'outer', color: design.night, opacity: 0.13, blur: 18, offset: 5, angle: 90 } : { type: 'outer', color: '000000', opacity: 0.14, blur: 8, offset: 2, angle: 90 } } : {}),
    });
    const parts = ['label', 'heading', 'body'].filter((part) => data[part] !== undefined);
    if (!parts.length) return;
    const pad = data.pad ?? Math.min(0.25, box.w / 6, box.h / 6);
    const inner = { x: box.x + pad, y: box.y + pad, w: box.w - 2 * pad, h: box.h - 2 * pad };
    const runs = parts.map((part, i) => {
      const value = textValue(data[part]);
      const role = part === 'heading' ? 'subhead' : part;
      return {
        text: value,
        options: {
          ...runStyle({ ...cardRoles[part], ...(design && part === 'heading' ? { bold: design.titleBold || bangla.test(value) } : {}), ...(data.sizes?.[part] ? { fontSize: data.sizes[part] } : {}) }, part === 'heading' ? theme.titleFont : theme.bodyFont, value),
          color: readableColor(part === 'label' ? 'primary' : undefined, role, box),
          breakLine: i < parts.length - 1, paraSpaceAfter: i < parts.length - 1 ? 6 : 0,
        },
      };
    });
    slide.addText(runs, { ...inner, margin: 0, valign: 'top', align: data.align ?? 'left' });
  }

  /** Text centred on a filled shape: numbered dots and step arrows. */
  function marker(data, shape, options = {}) {
    const box = bounds(data.box);
    const wanted = color(data.color ?? 'primary');
    const [midX, midY] = [box.x + box.w / 2, box.y + box.h / 2];
    const under = design ? panels.findLast((one) => midX >= one.x && midX <= one.x + one.w && midY >= one.y && midY <= one.y + one.h)?.color ?? ground : ground;
    const fill = contrast(wanted, under) < 2 ? colors.secondary : wanted;
    const common = { ...box, shape, fill: { color: fill }, line: { transparency: 100 } };
    if (!data.text) {
      slide.addShape(shape, common);
      return;
    }
    slide.addText(textValue(data.text), {
      ...common, ...runStyle({ fontSize: data.size, bold: true }, theme.bodyFont, data.text),
      color: contrast(colors.white, fill) >= 3 ? colors.white : colors.ink, align: 'center', valign: 'mid', margin: 0, ...options,
    });
  }

  /** An icon or a number in a coloured shape; `bare` draws the icon alone. */
  function badge(data) {
    const box = bounds(data.box);
    const outlined = design.card === 'none';
    const fill = set.strong[data.tone ?? 0];
    const front = data.bare ? colors.onFilled : outlined ? set.words[0] : contrast(colors.white, fill) >= 2.6 ? colors.white : design.night;
    if (!data.bare) {
      const shape = data.round || outlined ? deck.ShapeType.ellipse : deck.ShapeType.roundRect;
      const common = { ...box, shape, fill: outlined ? { color: ground } : { color: fill }, line: outlined ? { color: set.words[0], width: 1.5 } : { transparency: 100 }, ...(shape === deck.ShapeType.roundRect ? { rectRadius: 0.15 } : {}) };
      if (!data.icon) {
        slide.addText(textValue(data.text), { ...common, ...runStyle({ fontSize: Math.round(box.h * 30), bold: true }, theme.bodyFont, data.text), color: front, align: 'center', valign: 'mid', margin: 0 });
        return;
      }
      slide.addShape(shape, common);
    }
    const size = box.w * (data.bare ? 0.9 : 0.54);
    const [x, y] = [box.x + (box.w - size) / 2, box.y + (box.h - size) / 2];
    slide.addShape(deck.ShapeType.custGeom, { x, y, w: size, h: size, points: strokes(data.icon, size), line: { color: front, width: 1.9 }, objectName: `Icon ${data.icon}` });
  }

  /** The colour panel painted in the background picture, or drawn as a shape where there is no picture. */
  function panel(data) {
    const box = bounds(data.box);
    const fill = data.kind === 'pale' ? design.sets.light.pale : design.sets.panel.page;
    panels.push({ ...box, color: fill });
    if (!frame.picture) slide.addShape(deck.ShapeType.rect, { ...box, fill: { color: fill }, line: { transparency: 100 }, objectName: 'Panel' });
  }

  function photo(data) {
    const box = bounds(data.box);
    if (!(data.width > 0 && data.height > 0)) throw new Error('Give the photo width and height in pixels.');
    const file = path.resolve(base, data.path);
    fs.accessSync(file, fs.constants.R_OK);
    slide.addImage({
      ...picture(file), x: box.x, y: box.y, w: box.w, h: box.w * data.height / data.width,
      sizing: { type: 'cover', w: box.w, h: box.h }, altText: textValue(data.alt),
    });
  }

  /** A photo found by find_photos: as large as it stays sharp, cropped around its subject, with its credit over the foot of it. */
  function creditedPhoto({ photo: found, box: given }) {
    const place = sharpBox(found, given);
    const box = bounds(place);
    slide.addImage({ ...picture(found.file), x: box.x, y: box.y, ...crop(found, place), altText: found.alt, objectName: 'Photo' });
    const value = caption(found, frame.bn);
    // At 9 points a letter is about half as wide as it is tall; a narrow photo needs a second line, and Bangla lines are taller.
    const tall = CREDIT_STRIP + (frame.bn ? 0.26 : 0.15) * (Math.ceil((value.length * 9 * 0.54) / 72 / (box.w - 0.3)) - 1);
    const strip = { y: box.y + box.h - tall, h: tall };
    slide.addShape(deck.ShapeType.rect, { ...strip, x: box.x, w: box.w, fill: { color: '000000', transparency: 40 }, line: { transparency: 100 }, objectName: 'Photo credit strip' });
    slide.addText([{ text: value, options: { color: 'FFFFFF', ...(found.url ? { hyperlink: { url: found.url } } : {}) } }], {
      ...strip, x: box.x + 0.15, w: box.w - 0.3, isTextBox: true, objectName: 'Photo credit',
      ...runStyle({ fontSize: 9 }, theme.bodyFont, value), color: 'FFFFFF', align: 'left', valign: 'mid', margin: 0,
    });
    frame.credited.push({ photo: found, slide: frame.slideIndex });
  }

  /** The photo credits that close the References slide. */
  function credits(data) {
    const box = bounds(data.box);
    slide.addText(data.runs.map(({ text: value, url }) => ({
      text: value, options: { ...runStyle({ fontSize: data.size }, theme.bodyFont, value), color: readableColor(url ? 'primary' : 'muted', 'body', box), ...(url ? { hyperlink: { url } } : {}) },
    })), { ...box, isTextBox: true, objectName: 'Photo credits', margin: 0, valign: 'top', align: 'left' });
  }

  const behind = frame.picture ? [] : frame.echo ?? [];
  behind.forEach(art);
  /** The deepest tone the source line and page number are set over, when the echo runs along the foot. */
  const footTone = behind.some(({ polygons }) => polygons.flat().some(([x]) => x < 1)) ? tones.mid : null;

  for (const [i, item] of page.elements.entries()) {
    try {
      switch (item.type) {
        case 'text':
          text(item);
          break;
        case 'rect': {
          const fill = { ...bounds(item.box), color: color(item.color) };
          panels.push(fill);
          slide.addShape(deck.ShapeType.rect, {
            x: fill.x, y: fill.y, w: fill.w, h: fill.h,
            fill: { color: fill.color }, line: { transparency: 100 },
          });
          break;
        }
        case 'figure':
          if (item.photo) {
            creditedPhoto(item);
            break;
          }
          frame.placements.push({ slide: frame.slideIndex, page: frame.number, box: item.box, figure: item.figure.id, alt: item.figure.title });
          break;
        case 'art':
          if (!frame.picture) art(item);
          break;
        case 'badge':
          badge(item);
          break;
        case 'panel':
          panel(item);
          break;
        case 'card':
          card(item);
          break;
        case 'infographic':
          infographic(item);
          break;
        case 'table':
          table(item);
          break;
        case 'line':
          line(item);
          break;
        case 'rule':
          slide.addShape(deck.ShapeType.line, {
            ...bounds(item.box, true), line: { color: color(item.color ?? 'rule'), width: item.width ?? 1 },
          });
          break;
        case 'dot':
          marker(item, deck.ShapeType.ellipse);
          break;
        case 'arrow':
          marker(item, item.first ? deck.ShapeType.homePlate : deck.ShapeType.chevron, { margin: item.margin });
          break;
        case 'image':
          photo(item);
          break;
        case 'credits':
          credits(item);
          break;
        case 'bars': {
          bounds(item.box);
          const series = textValue(item.series);
          const labels = Array.isArray(item.items) ? item.items.map(({ label }) => String(label)).join(' ') : '';
          const fontFace = bangla.test(`${series} ${labels}`) ? banglaFont : theme.bodyFont;
          addBars(deck, slide, { items: item.items, series, box: item.box, theme: chart, fontFace, clean: Boolean(design), highlight: item.highlight });
          break;
        }
        default:
          throw new Error(`Unknown element type "${item.type}".`);
      }
    } catch (error) {
      throw new Error(`Element ${i + 1}: ${error.message}`, { cause: error });
    }
  }

  // Titles and source lines have one editable implementation across compositions.
  text({ ...page.heading, text: page.title, role: page.heading.role ?? 'title' });
  const footerColor = onDark ? 'secondary' : 'muted';
  const foot = page.footX > 1 ? { x: page.footX, w: 11.9 - page.footX } : { x: 0.65, w: page.cover ? 6.8 : page.numberX ? page.numberX - 0.85 : page.footX ? 7 : 11.3 };
  if (page.source) {
    text({ text: page.source, box: [foot.x, 7.07, foot.w, 0.27], role: 'caption', color: footerColor });
  }
  if (frame.pageNumber && !page.cover) {
    text({ text: String(frame.pageNumber), box: [page.numberX ?? 12.08, 7.07, 0.6, 0.27], role: 'caption', color: footerColor, align: 'right' });
  }
  const urls = [...new Set([...(page.urls ?? []), ...page.elements.filter((e) => e.type === 'image').map((e) => e.url)].filter(Boolean))];
  const quoted = (page.evidence ?? []).map((quote) => `"${quote}"`);
  const photos = page.elements.filter((e) => e.photo).map((e) => fullCredit(e.photo));
  const notes = [page.notes, quoted.length && `Evidence:\n${quoted.join('\n')}`, urls.length && `Sources:\n${urls.join('\n')}`, ...photos].filter(Boolean);
  slide.addNotes(notes.join('\n\n'));
}

/**
 * Writes the deck with the palette as its theme colours, so infographics and anything else that
 * uses theme colours follow the palette, and a user can restyle the deck in PowerPoint. pptxgenjs
 * cannot write theme colours, and its theme sends Bangla to Vrinda, a Windows font, wherever a run
 * names no complex-script face; both are set here.
 */
async function writeWithTheme(deck, output, theme) {
  const { colors, accents } = theme;
  const slot = (name, color) => `<a:${name}><a:srgbClr val="${color}"/></a:${name}>`;
  const scheme = '<a:clrScheme name="Synapse">' +
    slot('dk1', colors.ink) + slot('lt1', colors.paper) + slot('dk2', colors.dark) + slot('lt2', colors.surface) +
    accents.map((color, i) => slot(`accent${i + 1}`, color)).join('') +
    slot('hlink', colors.primary) + slot('folHlink', colors.muted) + '</a:clrScheme>';
  const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('pptxgenjs'))] }));
  const zip = await JSZip.loadAsync(await deck.write({ outputType: 'nodebuffer' }));
  for (const name of Object.keys(zip.files).filter((file) => /^ppt\/theme\/theme\d+\.xml$/.test(file))) {
    const xml = await zip.file(name).async('string');
    zip.file(name, xml
      .replace(/<a:clrScheme [\s\S]*?<\/a:clrScheme>/, scheme)
      .replace(/(<a:font script="Beng" typeface=")[^"]*"/g, `$1${banglaFont}"`));
  }
  const shade = (from, to) => `<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${from}"/></a:gs><a:gs pos="100000"><a:srgbClr val="${to}"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="0"/></a:gradFill>`;
  const plain = theme.design?.sets.paper.page;
  const grounds = new Map(plain ? [[plain, `<a:solidFill><a:srgbClr val="${plain}"/></a:solidFill>`]] : [[colors.dark, shade(colors.dark, shadeOf(colors))], ...(theme.light ? [[theme.light.page, shade(theme.light.start, theme.light.page)]] : [])]);
  // The master and layouts carry the tint too, so a slide the user adds matches the rest.
  for (const name of theme.light || plain ? Object.keys(zip.files).filter((file) => /^ppt\/slide(?:Master|Layout)s\/[^/]+\.xml$/.test(file)) : []) {
    const xml = await zip.file(name).async('string');
    zip.file(name, xml.replace(/<p:bg>[\s\S]*?<\/p:bg>/, '').replace(/<p:cSld[^>]*>/, (open) => `${open}<p:bg><p:bgPr>${grounds.get(plain ?? theme.light.page)}<a:effectLst/></p:bgPr></p:bg>`));
  }
  for (const name of Object.keys(zip.files).filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file))) {
    const xml = await zip.file(name).async('string');
    const rounded = xml.replace(/(name="Icon [^"]*"[\s\S]*?<a:ln w="\d+")>([\s\S]*?)<\/a:ln>/g, (_, head, body) => `${head} cap="rnd">${body.replace(/<a:prstDash[^>]*\/>/, '')}<a:round/></a:ln>`);
    zip.file(name, rounded.replace(/(<p:bg><p:bgPr>)(<a:solidFill><a:srgbClr val="([0-9A-F]{6})"\/><\/a:solidFill>)/, (_, head, solid, color) => `${head}${grounds.get(color) ?? solid}`).replace(/(<a:ext cx="\d+" cy="(\d+)"\/><\/a:xfrm><a:prstGeom prst="(?:homePlate|chevron)">)<a:avLst\/?>(?:<\/a:avLst>)?/g,
      (_, head, height) => `${head}<a:avLst><a:gd name="adj" fmla="val ${Math.round((ARROW_POINT * 914400 * 100000) / Number(height))}"/></a:avLst>`));
  }
  fs.writeFileSync(output, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/** Runs one of the scripts that finish the written deck, with its instructions in a file beside it. */
function finish(script, output, instructions) {
  const list = `${output}.${script}.json`;
  fs.writeFileSync(list, JSON.stringify(instructions));
  const result = spawnSync('python3', [path.join(__dirname, script), output, list], { encoding: 'utf8' });
  fs.rmSync(list, { force: true });
  return result;
}

/** Links the citation numbers to the References slides; returns the notes to show. */
function linkCitations(output, listed) {
  if (!Object.keys(listed).length) return [];
  const result = finish('references.py', output, listed);
  if (result.status !== 0) throw new Error(`The citations could not be linked: ${(result.stdout + result.stderr).trim().slice(-300)}`);
  return result.stdout.split('\n').filter(Boolean);
}

/** Hands the pages' infographics to infographic.py; returns why any could not be placed, else null. */
function placeInfographics(output, placements) {
  if (!placements.length) return null;
  const result = finish('infographic.py', output, placements);
  if (result.status === 0) return null;
  fs.rmSync(output, { force: true });
  return (result.stdout + result.stderr).trim() || 'Infographics could not be placed.';
}

/** Whether the library has a design for this many items, on this page's background. */
const hasDesign = (block, page) => (page.background ?? 'paper') === 'paper' && countsFor({ ...block, minSize: 1 }).has(block.items?.length);

const isFlow = (page) => page.flow !== undefined || page.columns !== undefined;

/** Text styles as the ruler knows them, for a role on a hand-placed page. */
const rulerStyle = (role) => (titleRoles.has(role) ? 'title' : roleStyles[role]?.bold ? 'strong' : 'body');
const SMALLEST = { caption: 9, label: 11 };

/**
 * Hand-placed text, set at the largest size up to its role's that fits its box, so a box drawn a
 * little too small never spills. Text that would need to be tiny, or that hangs over the edge of
 * the panel under it, is an error that names it.
 */
function fitPlaced(page, ruler) {
  const panels = [];
  const fitText = (item, value, name) => {
    const role = item.role ?? 'body';
    if (!Object.hasOwn(roleStyles, role) || typeof value !== 'string' || !value.trim()) return item;
    const { x, y, w, h } = bounds(item.box);
    const wanted = item.size ?? roleStyles[role].fontSize;
    const least = Math.max(SMALLEST[role] ?? 12, wanted * 0.6);
    const quoted = JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
    let size = wanted;
    while (size > least && ruler.height(value, w, size, rulerStyle(role)) > h) size -= 1;
    const need = ruler.height(value, w, size, rulerStyle(role));
    if (need > h) throw new Error(`${name} ${quoted} does not fit its ${w} × ${h} in box: enlarge the box or shorten the text.`);
    const top = { top: y, bottom: y + h - need }[item.valign] ?? y + (h - need) / 2;
    const over = panels.find((panel) => {
      const across = Math.min(x + w, panel.x + panel.w) - Math.max(x, panel.x);
      const down = Math.min(top + need, panel.y + panel.h) - Math.max(top, panel.y);
      return across > 0.05 && down > 0.05 && (across < w - 0.05 || down < need - 0.05);
    });
    if (over) throw new Error(`${name} ${quoted} hangs over the edge of the shape at [${over.x}, ${over.y}, ${over.w}, ${over.h}]: keep its box inside the shape, or clear of it.`);
    return size === wanted ? item : { ...item, size };
  };
  const elements = page.elements.map((item, i) => {
    if (item.type === 'text') return fitText(item, item.text, `Element ${i + 1}`);
    if (['rect', 'card', 'image', 'dot', 'arrow'].includes(item.type) && Array.isArray(item.box)) panels.push(bounds(item.box));
    return item.type === 'card' ? fitCard(item, ruler, `Element ${i + 1}`) : item;
  });
  return { ...page, elements, heading: fitText(page.heading.role ? page.heading : { ...page.heading, role: 'title' }, page.title, 'The title') };
}

/** A hand-placed card with its text scaled down together until it fits inside. */
function fitCard(item, ruler, name) {
  const parts = Object.keys(cardRoles).filter((part) => typeof item[part] === 'string' && item[part].trim());
  if (!parts.length) return item;
  const box = bounds(item.box);
  const pad = item.pad ?? Math.min(0.25, box.w / 6, box.h / 6);
  for (const scale of [1, 0.93, 0.86, 0.8]) {
    const sizes = Object.fromEntries(parts.map((part) => [part, Math.max(11, Math.round((item.sizes?.[part] ?? cardRoles[part].fontSize) * scale))]));
    const need = parts.reduce((sum, part) => sum + ruler.height(item[part], box.w - 2 * pad, sizes[part], { label: 'strong', heading: 'title', body: 'body' }[part]), 0) + (parts.length - 1) * (6 / 72);
    if (need <= box.h - 2 * pad) return { ...item, sizes: { ...item.sizes, ...sizes } };
  }
  throw new Error(`${name}: the card's text does not fit its ${box.w} × ${box.h} in box: enlarge it or shorten the text.`);
}

/** Puts a design style in charge of the theme's cards and type. What the user asked for by name still wins. */
function applyDesign(theme, plain, asked = {}, bn = false) {
  const { surface, border } = asked?.colors ?? {};
  // Card colours the user gave hold on every light page.
  const given = (set) => ({ ...set, ...(surface ? { surface, fills: set.fills.map(() => surface), tints: set.tints.map(() => surface), words: set.strong.map((color) => legible(color, surface)) } : {}), ...(border ? { border } : {}) });
  const design = { ...plain, sets: { ...plain.sets, light: given(plain.sets.light), ...(plain.dark ? {} : { paper: given(plain.sets.paper) }) } };
  theme.design = design;
  theme.radius = asked?.cardRadius !== undefined ? theme.radius : design.radius;
  theme.border = asked?.cardBorder !== undefined ? theme.border : Boolean(border) || design.card === 'glass';
  theme.shadow = design.shadow;
  if (design.serif && !asked?.titleFont && !['Georgia', 'Cambria'].includes(theme.titleFont)) theme.titleFont = 'Georgia';
  if (theme.titleFont === 'Times New Roman' && !asked?.titleFont) theme.titleFont = 'Georgia';
  // Georgia carries a title in its regular weight, and its stand-in here has no true bold.
  if (theme.titleFont === 'Georgia' && (!bn || design.serif)) theme.design = { ...design, titleBold: false };
  // Georgia's figures rise and fall like letters, which looks uneven when they are large.
  // Bangla titles are always Nikosh, so a serif chosen for Latin titles would stand alone in the numbers.
  theme.numberFont = bn && !design.serif ? theme.bodyFont : theme.titleFont === 'Georgia' ? 'Cambria' : theme.titleFont;
}

/** Pages of a styled deck with their final ground: deep pages take turns between the two deep colours, and library drawings get a light page. */
function styleGrounds(pages, design) {
  let deep = 0;
  return pages.map((page) => {
    if (page.cover) return page;
    const blocks = page.elements ?? page.flow ?? page.columns.flatMap(({ flow }) => flow ?? []);
    if (design.dark && page.background !== 'dark' && blocks.some((block) => block?.type === 'infographic')) return { ...page, background: 'light' };
    if (page.elements || page.background !== 'dark') return page;
    deep += 1;
    return { ...page, background: design.dark || deep % 2 ? 'bold' : 'dark' };
  });
}

/** What lies behind a page: a painted picture for a styled deck, else the quiet echo of the cover's artwork. */
async function behindPage(page, look, theme, ruler) {
  const { design } = theme;
  if (!design) return { page, echo: theme.light && !page.cover ? echo(look.cover, page, ruler) : [], picture: null };
  const asked = page.background ?? 'paper';
  const sunny = look.cover.length % 2 === 0;
  const ground = page.cover ? (asked === 'dark' || page.elements.some(({ type }) => type === 'figure') ? (design.dark || !sunny ? 'dark' : 'bold') : design.dark ? 'dark' : 'paper') : Object.hasOwn(design.sets, asked) ? asked : 'paper';
  const drawing = page.cover && page.elements.find(({ type }) => type === 'figure');
  // A cover laid out for white paper names its quieter colours for paper.
  const recolour = page.cover && ground !== 'paper' && asked !== 'dark';
  const styled = { ...page, background: ground, ...(recolour ? { elements: page.elements.map((item) => (item.type === 'text' ? { ...item, color: item.color === 'primary' ? 'secondary' : 'white' } : item)) } : {}) };
  const pale = drawing && !drawing.photo;
  const panel = pale ? { at: [7.75, WIDTH - 7.75], kind: 'pale' } : page.panel;
  const around = page.cover || panel || (design.name === 'glow' && ground === 'paper') ? [] : echo(look.cover, styled, ruler, { seeThrough: design.sets[ground].glass > 0, least: 1.4 });
  const deepPaper = ground === 'paper' && design.dark ? 'dark' : ground === 'light' ? 'paper' : ground;
  const picture = await backdrop(design, look.cover, { ground: deepPaper, panel: panel?.kind === 'photo' ? undefined : panel, art: drawing ? [] : page.elements.filter(({ type }) => type === 'art'), echo: around });
  return { page: pale ? { ...styled, elements: styled.elements.flatMap((item) => (item.type === 'art' ? [{ type: 'panel', box: [7.75, 0, WIDTH - 7.75, HEIGHT], kind: 'pale' }] : [item])) } : styled, echo: around, picture };
}

/** The page specs to build, each checked against its outline entry. */
function readPages(outline, base, selected) {
  return outline.slides.flatMap((entry, index) => {
    const number = index + 1;
    if ((selected !== null && number !== selected) || entry.dropped) return [];
    const file = `pages/${String(number).padStart(2, '0')}.json`;
    try {
      if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error('The outline entry needs a "title".');
      textValue(entry.title);
      const page = readJson(path.join(base, file));
      if (uncited(page.title) !== uncited(entry.title)) throw new Error('Title differs from the outline.');
      if (isFlow(page) && page.elements) throw new Error('Give the page either flow or elements, not both.');
      // A closing page given both: its content matters more than the artwork.
      if (page.cover && (isFlow(page) || page.elements)) {
        delete page.cover;
        page.background ??= 'dark';
      }
      if (!isFlow(page) && !page.cover && (!page.heading || !Array.isArray(page.elements) || !page.elements.length)) {
        throw new Error('Give the page a flow, a cover, or a heading box and at least one content element.');
      }
      return [{ number, file, page, subject: typeof entry.subject === 'string' ? entry.subject : '' }];
    } catch (error) {
      throw new Error(`Page ${number} (${file}): ${error.message}`, { cause: error });
    }
  });
}

async function main() {
  const [, , outlinePath, output, pageNumber] = process.argv;
  if (!outlinePath || !output) throw new Error('Usage: node compose.js outline.json draft.pptx [page-number]');
  const base = path.dirname(path.resolve(outlinePath));
  const outline = readJson(outlinePath);
  const asked = outline.themeFamily;
  outline.themeFamily = Object.hasOwn(families, asked ?? '') ? asked : 'research-brief';
  if (!Array.isArray(outline.slides) || !outline.slides.length) throw new Error('Outline needs at least one slide.');
  const given = readReferences(outline.references);
  const bn = usesBangla(String(outline.slides[0].title));
  const own = outline.slides.filter((entry, i) => i > 0 && isReferences(entry.title));
  own.forEach((entry) => { entry.dropped = true; });
  const look = chooseLook(outline, base);
  const theme = resolveTheme(families[outline.themeFamily], outline.style, palettes[look.palette]);
  if (look.note) theme.notes.unshift(look.note);
  if (asked !== undefined && asked !== outline.themeFamily) theme.notes.unshift(`themeFamily "${asked}" is not one of ${Object.keys(families).join(', ')}; used research-brief. The palette sets the look.`);
  if (look.style && outline.pages !== 'plain') applyDesign(theme, dress(look.style, theme.colors, theme.custom), outline.style, bn);
  theme.accents = theme.design?.accents ?? accentRamp(theme.colors);
  if (outline.pages !== 'plain' && !theme.design) theme.light = lightGround(theme.colors, theme.custom && outline.style.colors?.surface ? theme.colors.surface : theme.colors.paper);
  const numbered = outline.pageNumbers !== false;
  const selected = pageNumber === undefined ? null : Number(pageNumber);
  if (selected !== null && (!Number.isInteger(selected) || selected < 1 || selected > outline.slides.length)) {
    throw new Error('Use a page number in the outline.');
  }

  if (selected !== null && outline.slides[selected - 1].dropped) throw new Error('compose.js makes the References slide itself: build the whole deck to see it.');

  const pages = readPages(outline, base, selected);
  const evidence = process.env.PPTX_CONTENT_CHECKS === 'off' ? [] : checkContent(pages, outline.references, { read: readPagesFrom(base), fewSources: selected === null ? outline.fewSources : 'one page of the deck' });
  const cited = cite(pages, given, { complete: selected === null, bn });
  cited.pages.forEach((page, i) => { pages[i].page = { ...page, evidence: evidence[i] ?? [] }; });
  outline.slides[0].title = uncited(outline.slides[0].title);
  if (own.length && selected === null) {
    if (!cited.references.length) throw new Error(`Page ${outline.slides.indexOf(own[0]) + 1}: compose.js makes the References slide itself. Take this page out, list the sources in the outline's "references", and cite each one on the slides as [@id].`);
    theme.notes.push(`compose.js made the References slide from "references"; page ${outline.slides.indexOf(own[0]) + 1} of the outline was left out.`);
  }
  const seed = `${outline.slides[0].title}:${look.palette}:${look.cover}`;
  const found = outline.photos === false ? [] : readPhotos(base);
  const photographed = placePhotos(pages, found);
  photographed.pages.forEach((page, i) => { pages[i].page = page; });
  theme.notes.push(...photographed.notes);
  const coverChosen = pages[0]?.page.cover?.figure !== undefined;
  const illustrated = illustrate(pages, outline.slides[0].title, seed, outline.figures !== false && selected === null);
  illustrated.pages.forEach((page, i) => { pages[i].page = page; });
  theme.notes.push(...illustrated.notes);
  if (outline.designs !== false && !theme.design?.dark) dressPages(pages.map(({ page }) => page), hasDesign, Boolean(theme.design)).forEach((page, i) => { pages[i].page = page; });
  if ((theme.light || theme.design) && selected === null) varyGrounds(pages.map(({ page }) => page), look.cover.endsWith('-dark')).forEach((page, i) => { pages[i].page = page; });
  if (theme.design) frameSides(styleGrounds(pages.map(({ page }) => page), theme.design)).forEach((page, i) => { pages[i].page = page; });
  const ruler = new Ruler(theme);
  ruler.load([...pages.flatMap(({ page }) => [...textsOf(page), ...splitTitles(page.title), 'X']), ...referenceTexts(cited.references), ...creditTexts(photographed.used, bn)]);
  ruler.titleSize = sharedTitleSize(pages.filter(({ page }) => isFlow(page) && !page.frame).map(({ page }) => page.title), ruler);
  let sources = [];
  let credited = [];

  // A design that turns out not to fit its text is drawn natively on a second pass.
  const native = new Set();
  let splits = [];
  let links = [];
  let problems = await buildDeck();
  if (problems) {
    const failed = [...problems.matchAll(/^Page (\d+):/gm)].map((match) => pages.find(({ number }) => number === Number(match[1])));
    failed.filter(({ page }) => isFlow(page)).forEach(({ number }) => native.add(number));
    if (native.size) problems = await buildDeck();
  }
  if (problems) throw new Error(problems);

  const unplaced = () => photographed.used.filter((photo) => !credited.some((one) => one.photo === photo));
  const front = pages[0];
  const [spare] = selected === null ? unplaced() : [];
  if (spare && front.page.cover && !front.page.cover.photo && !coverChosen && await onCover(spare)) {
    theme.notes.push(`the photo for ${JSON.stringify(spare.subject)} had no room on its slide, so it is on the cover, which had none.`);
  }

  /** Builds the deck again with the photo on its cover; false, with the deck as it was, when the title does not fit beside it. */
  async function onCover(photo) {
    const before = front.page;
    front.page = { ...before, cover: { ...(before.cover === true ? {} : before.cover), figure: undefined, photo } };
    try {
      layoutCover(front.page, ruler, look.cover);
    } catch {
      front.page = before;
      return false;
    }
    problems = await buildDeck();
    if (problems) throw new Error(problems);
    return true;
  }

  async function buildDeck() {
    const deck = new PptxGenJS();
    deck.layout = 'LAYOUT_WIDE';
    deck.title = textValue(outline.slides[0].title);
    deck.subject = `Synapse composition: ${outline.themeFamily}, palette ${look.palette}`;
    deck.author = deck.company = 'Synapse';
    deck.theme = { headFontFace: theme.titleFont, bodyFontFace: theme.bodyFont };
    const placements = [];
    credited = [];
    let previous = { last: [], seen: new Map() };
    let slideIndex = 0;
    splits = [];
    for (const { number, file, page, subject } of pages) {
      try {
        const slides = isFlow(page)
          ? layoutPages(withoutDesigns(page, (block) => native.has(number) || !hasDesign(block, page)), ruler, previous, outline.slideCount === undefined)
          : [page.cover ? { page, layout: layoutCover(page, ruler, look.cover) } : { page: fitPlaced(page, ruler) }];
        if (slides.length > 1) splits.push(`page ${number} did not fit one slide and became slides ${slideIndex + 1} and ${slideIndex + 2}.`);
        for (const { page: part, layout } of slides) {
          slideIndex += 1;
          const names = layout?.names ?? [];
          previous = { last: names, seen: new Map([...previous.seen, ...names.map((name) => [name, (previous.seen.get(name) ?? 0) + 1])]) };
          const last = number === pages.at(-1).number && part === slides.at(-1).page;
          const shown = selected === null ? slideIndex : number;
          const drawn = layout ? { ...part, background: layout.background ?? part.background, heading: layout.heading, elements: tuckCitations(layout.elements, ruler), ...(layout.panel ? { panel: layout.panel, footX: layout.footX, numberX: layout.numberX } : {}) } : part;
          const behind = await behindPage(drawn, look, theme, ruler);
          renderPage(deck, deck.addSlide(), behind.page, theme, base, {
            echo: behind.echo, picture: behind.picture,
            pageNumber: numbered && shown > 1 && !last ? shown : null,
            placements, slideIndex, number, flow: Boolean(layout), seed, subject, credited, bn,
          });
        }
      } catch (error) {
        throw new Error(`Page ${number} (${file}): ${error.message}`, { cause: error });
      }
    }
    sources = selected === null ? referencePages(cited.references, ruler, bn, creditRuns(credited, bn)) : [];
    const listed = {};
    for (const { page, numbers } of sources) {
      slideIndex += 1;
      numbers.forEach((n) => { listed[n] = { slide: slideIndex, title: cited.references[n - 1].title }; });
      const behind = await behindPage(page, look, theme, ruler);
      renderPage(deck, deck.addSlide(), behind.page, theme, base, { echo: behind.echo, picture: behind.picture, pageNumber: numbered ? slideIndex : null, placements, slideIndex, number: slideIndex, seed, subject: '' });
    }
    await writeWithTheme(deck, output, theme);
    const unplaced = placeInfographics(output, placements);
    if (!unplaced) links = linkCitations(output, listed);
    return unplaced;
  }

  const summary = `${outline.themeFamily}, palette ${look.palette} (${look.how})${look.style ? `, ${look.style} style` : ''}${theme.custom ? ' with the deck\'s own style' : ''}`;
  const counted = cited.references.length;
  console.log(`Composed ${pages.length + splits.length + sources.length} slide(s) with ${summary}.${sources.length ? ` ${counted} reference${counted > 1 ? 's' : ''} cited and listed on the last slide${sources.length > 1 ? 's' : ''}.` : ''}`);
  unplaced().forEach((photo) => {
    const left = photographed.leftOut.find((one) => one.photo === photo);
    theme.notes.push(left ? `page ${left.number}: its photo was left out, since its content needs the whole slide.` : `the photo for ${JSON.stringify(photo.subject)} was left out: the text needs the whole slide. Shorten the text to show it, or leave it at that.`);
  });
  if (credited.length) console.log(`${credited.length} photo${credited.length > 1 ? 's' : ''} placed and credited, on slide${credited.length > 1 ? 's' : ''} ${credited.map(({ slide }) => slide).join(', ')}.`);
  [...theme.notes, ...splits, ...links].forEach((note) => console.log(`note: ${note}`));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
