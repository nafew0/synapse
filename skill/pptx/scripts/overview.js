/**
 * Build a sourced overview from a slide plan. Run check.py on the result.
 * Usage: node overview.js plan.json deck.pptx
 */
const fs = require('node:fs');
const path = require('node:path');
const PptxGenJS = require('pptxgenjs');
const { addBars } = require('./overview-chart');

const [, , planPath, outputPath] = process.argv;
const width = 40 / 3;
const height = 7.5;
const fontFace = 'Arial';

const families = require('./overview-themes.json');

const legacyLayouts = {
  cover: 'split', rows: 'table', bars: 'wide', flow: 'sequence', metrics: 'hero', contact: 'contact',
};

const unresolvedCopy = /\[\s*(?:insert|add|confirm|verify)\b|^\s*(?:photo|image) pending\s*$/i;

function canUse(layout, data) {
  if (layout === 'photo') return Boolean(data.photo);
  if (layout === 'callout') return Boolean(data.takeaway);
  if (layout === 'centered' || layout === 'type' || layout === 'spotlight') return !data.photo;
  if (layout === 'hero') return !data.photo;
  return true;
}

async function main() {
  if (planPath === '--themes') {
    console.log(JSON.stringify(families, null, 2));
    return;
  }
  if (!planPath || !outputPath) {
    throw new Error('Usage: node overview.js plan.json deck.pptx');
  }
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const familyId = plan.themeFamily ?? 'research-brief';
  if (!Object.hasOwn(families, familyId)) {
    throw new Error(`Unknown themeFamily "${familyId}". Use --themes to see the available families.`);
  }
  const family = families[familyId];
  const surfaces = plan.themeFamily ? family.surfaces : undefined;
  const theme = { ...family.colors, ...plan.theme };
  if (Object.values(theme).some((color) => !/^[0-9A-Fa-f]{6}$/.test(color))) {
    throw new Error('Use six-digit hexadecimal colors without #.');
  }
  if (!Array.isArray(plan.slides) || plan.slides[0]?.kind !== 'cover') {
    throw new Error('The plan must begin with a cover.');
  }

  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = plan.slides[0].title;
  deck.author = 'Synapse';
  deck.company = 'Synapse';
  if (plan.themeFamily) deck.subject = `Synapse theme: ${familyId}`;

  function text(slide, value, x, y, w, h, options = {}) {
    slide.addText(value, {
      x, y, w, h, fontFace, fontSize: 18, color: theme.ink,
      margin: 0, valign: 'mid', ...options,
    });
  }

  function line(slide, x, y, w, color = theme.rule) {
    slide.addShape(deck.ShapeType.line, { x, y, w, h: 0, line: { color, width: 1 } });
  }

  function panel(slide, x, y, w, h, color) {
    slide.addShape(deck.ShapeType.rect, {
      x, y, w, h, fill: { color }, line: { transparency: 100 },
    });
  }

  function coverArtwork(slide) {
    panel(slide, 8.0, 0, width - 8.0, height, surfaces.panel);
    for (const diameter of [4.1, 3.38, 2.63, 1.88, 1.14]) {
      slide.addShape(deck.ShapeType.ellipse, {
        x: 10.64 - diameter / 2, y: 3.68 - diameter / 2, w: diameter, h: diameter,
        fill: { color: surfaces.panel, transparency: 100 },
        line: { color: theme.secondary, transparency: 49, width: 1.5 },
      });
    }
    slide.addShape(deck.ShapeType.ellipse, {
      x: 10.44, y: 3.48, w: 0.4, h: 0.4,
      fill: { color: theme.accent }, line: { transparency: 100 },
    });
  }

  function heading(slide, title) {
    text(slide, title, 0.65, 0.46, 12, 0.96, { fontFace: family.titleFont, fontSize: 34, bold: true });
  }

  function picture(slide, photo, x, y, w, h) {
    const file = path.resolve(path.dirname(planPath), photo.path);
    if (!(photo.width > 0 && photo.height > 0)) {
      throw new Error('Give the photo width and height in pixels.');
    }
    fs.accessSync(file, fs.constants.R_OK);
    slide.addImage({
      path: file, x, y, w, h: w * photo.height / photo.width,
      sizing: { type: 'cover', w, h }, altText: photo.credit,
    });
  }

  function credit(slide, photo, x, y, w, color) {
    text(slide, photo.credit, x, y, w, 0.28, { color, fontSize: 10 });
  }

  function metric(slide, item, x, y, w, size, color, detailColor) {
    text(slide, item.value, x, y, w, 0.95, { fontSize: size, color, bold: true });
    text(slide, item.label, x, y + 1, w, 0.55, { fontSize: 16, color: detailColor });
  }

  function requireItems(items, min, max, label) {
    if (!Array.isArray(items) || items.length < min || items.length > max) {
      throw new Error(`${label} needs ${min}–${max} items.`);
    }
  }

  const layouts = {
    cover(slide, data, layout) {
      if (layout === 'type') {
        text(slide, data.title, 0.72, 0.95, 11.5, 3.65, {
          fontFace: family.titleFont, fontSize: 52, bold: true,
        });
        if (data.subtitle) {
          slide.addShape(deck.ShapeType.rect, {
            x: 0, y: 5.18, w: width, h: 2.32, fill: { color: theme.dark }, line: { transparency: 100 },
          });
          text(slide, data.subtitle, 0.72, 5.77, 10.8, 1.1, { color: 'FFFFFF', fontSize: 21 });
        }
        return;
      }
      if (layout === 'centered') {
        text(slide, data.title, 1.43, 1.2, 10.44, 3, {
          fontFace: family.titleFont, fontSize: 49, bold: true, align: 'center',
        });
        if (data.subtitle) {
          text(slide, data.subtitle, 2.19, 4.42, 8.95, 1, {
            color: theme.primary, fontSize: 20, align: 'center',
          });
        }
        return;
      }
      const hasPhoto = Boolean(data.photo);
      slide.background = { color: theme.dark };
      if (hasPhoto) {
        picture(slide, data.photo, 6.4, 0, width - 6.4, height);
        credit(slide, data.photo, 0.72, 6.77, 5.3, theme.secondary);
      } else if (surfaces) {
        coverArtwork(slide);
      }
      const column = hasPhoto ? 5.12 : surfaces ? 6.85 : 10.85;
      text(slide, data.title, 0.72, 1.25, column, 2.9, {
        color: 'FFFFFF', fontFace: family.titleFont, fontSize: hasPhoto ? 42 : 54, bold: true,
      });
      if (data.subtitle) {
        text(slide, data.subtitle, 0.72, 4.55, hasPhoto ? 5.02 : Math.min(column, 9.2), 0.98, {
          color: theme.secondary, fontSize: 20,
        });
      }
    },
    rows(slide, data, layout) {
      requireItems(data.items, 2, 5, 'Rows');
      if (layout === 'index') {
        panel(slide, 0, 0, 4.58, surfaces ? height : 6.78, theme.dark);
        text(slide, data.title, 0.65, 0.88, 3.34, 3.62, {
          fontFace: family.titleFont, fontSize: 31, bold: true, color: 'FFFFFF',
        });
        data.items.forEach((item, i) => {
          const y = 0.7 + i * 1.17;
          text(slide, item.label, 5.14, y, 7.45, 0.40, { bold: true, fontSize: 21 });
          text(slide, item.detail, 5.14, y + 0.44, 7.45, 0.53, { color: theme.muted, fontSize: 16 });
          line(slide, 5.14, y + 1.03, 7.45);
        });
        return;
      }
      heading(slide, data.title);
      data.items.forEach((item, i) => {
        const y = 1.68 + i * 0.99;
        if (surfaces && i % 2 === 0) {
          panel(slide, 0.43, y, 12.43, 0.85, surfaces.wash);
        }
        text(slide, item.label, 0.65, y, 5.1, 0.77, { bold: true, fontSize: 22 });
        text(slide, item.detail, 6.05, y, 6.54, 0.77, { color: theme.muted });
        line(slide, 0.65, y + 0.85, 11.98);
      });
    },
    bars(slide, data, layout) {
      const withCallout = layout === 'callout';
      heading(slide, data.title);
      text(slide, data.subtitle, 0.65, 1.44, 11.98, 0.37, { fontSize: 15, color: theme.muted });
      if (surfaces) panel(slide, 0.48, 1.94, withCallout ? 8.49 : 12.12, 4.55, surfaces.chart);
      addBars(deck, slide, {
        items: data.items, series: data.subtitle, theme, highlightLargest: Boolean(plan.themeFamily),
        box: [0.65, 1.96, withCallout ? 8.15 : 11.6, 4.52],
      });
      if (withCallout) {
        if (surfaces) {
          panel(slide, 9.12, 1.94, 3.48, 4.55, theme.dark);
        } else {
          slide.addShape(deck.ShapeType.line, {
            x: 9.1, y: 2.48, w: 0, h: 3.45, line: { color: theme.rule, width: 1 },
          });
        }
        text(slide, data.takeaway, 9.46, 2.58, surfaces ? 2.85 : 3.15, 3.2, {
          color: surfaces ? theme.accent : theme.primary, fontFace: family.titleFont, bold: true, fontSize: 23,
        });
      } else if (data.takeaway) {
        text(slide, data.takeaway, 0.65, 6.58, 12, 0.35, { color: theme.muted, fontSize: 14 });
      }
    },
    flow(slide, data) {
      requireItems(data.items, 2, 4, 'Flow');
      heading(slide, data.title);
      if (data.subtitle) {
        text(slide, data.subtitle, 0.65, 1.48, 12, 0.8, { color: theme.muted, fontSize: 21 });
      }
      const step = 12 / data.items.length;
      line(slide, 0.67, 3.15, 11.67, theme.primary);
      data.items.forEach((item, i) => {
        const x = 0.66 + i * step;
        const w = step - 0.32;
        text(slide, String(i + 1), x, 2.48, w, 0.60, { fontSize: 30, color: theme.primary, bold: true });
        text(slide, item.label, x, 3.33, w, 0.64, { fontSize: 20, bold: true });
        text(slide, item.detail, x, 4.05, w, 1.25, { color: theme.muted });
      });
      if (data.takeaway) {
        text(slide, data.takeaway, 0.65, 5.74, 12, 0.68, { color: theme.primary, bold: true });
      }
    },
    metrics(slide, data, layout) {
      requireItems(data.items, 1, data.photo ? 2 : 3, 'Metrics');
      const withPhoto = Boolean(data.photo);
      if (layout === 'spotlight') {
        slide.background = { color: theme.dark };
        text(slide, data.title, 0.65, 0.46, 12, 0.96, {
          color: 'FFFFFF', fontFace: family.titleFont, fontSize: 34, bold: true,
        });
        if (data.subtitle) {
          text(slide, data.subtitle, 0.65, 1.47, 12, 0.42, { color: theme.secondary, fontSize: 16 });
        }
        if (surfaces && data.items.length > 1) {
          panel(slide, 7.02, 2.04, 5.82, 4.13, surfaces.panel);
        }
        metric(slide, data.items[0], 0.65, 2.42, data.items.length > 1 ? 6.2 : 12, 53, theme.accent, 'FFFFFF');
        data.items.slice(1).forEach((item, i) => {
          metric(slide, item, 7.4, 2.35 + i * 1.8, 5.25, 34, 'FFFFFF', theme.secondary);
        });
        return;
      }
      if (withPhoto) {
        slide.background = { color: theme.dark };
        text(slide, data.title, 0.65, 0.52, 5.4, 1.35, { fontSize: 32, color: 'FFFFFF', bold: true });
        picture(slide, data.photo, 6.8, 0, width - 6.8, 6.77);
        credit(slide, data.photo, 6.8, 6.79, 5.85, theme.secondary);
      } else {
        heading(slide, data.title);
      }
      if (data.subtitle) {
        text(slide, data.subtitle, 0.65, withPhoto ? 1.88 : 1.47, 5.4, 0.43, {
          fontSize: 16, color: withPhoto ? theme.secondary : theme.muted,
        });
      }
      if (withPhoto) {
        data.items.forEach((item, i) => metric(slide, item, 0.65, 2.48 + i * 1.82, 5.5, 40, theme.accent, 'FFFFFF'));
      } else {
        if (surfaces) {
          panel(slide, 0.43, 2.03, 12.43, 1.96, surfaces.panel);
        }
        metric(slide, data.items[0], 0.65, 2.21, 12, 59,
          surfaces ? theme.accent : theme.primary, surfaces ? 'FFFFFF' : theme.ink);
        line(slide, 0.65, 4.19, 11.98);
        data.items.slice(1).forEach((item, i) => {
          metric(slide, item, 0.65 + i * 6.1, 4.64, 5.7, 35, theme.ink, theme.muted);
        });
      }
    },
    contact(slide, data) {
      requireItems(data.items, 1, 3, 'Contact');
      heading(slide, data.title);
      const [main, ...additional] = data.items;
      if (surfaces) panel(slide, 0.43, 1.83, 12.43, 2.0, theme.dark);
      text(slide, main.label, 0.65, 2.05, 11.9, 0.5, {
        fontSize: 16, color: surfaces ? theme.secondary : theme.muted,
      });
      text(slide, main.detail, 0.65, 2.64, 11.9, 0.9, {
        fontSize: 36, bold: true, color: surfaces ? theme.accent : theme.primary,
      });
      line(slide, 0.65, 4.12, 11.98);
      additional.forEach((item, i) => {
        const x = 0.65 + i * 6.1;
        text(slide, item.label, x, 4.52, 5.65, 0.55, { fontSize: 20, bold: true });
        text(slide, item.detail, x, 5.16, 5.65, 1.0, { color: theme.muted });
      });
    },
  };

  const chosenLayouts = [];
  for (const [index, data] of plan.slides.entries()) {
    try {
      if (!Object.hasOwn(layouts, data.kind) || !data.title?.trim()) {
        throw new Error('Choose a supported kind and a title.');
      }
      const legacy = data.kind === 'metrics' && data.photo ? 'photo' : legacyLayouts[data.kind];
      const compatible = (plan.themeFamily ? family.layouts[data.kind] : [legacy])
        .filter((layout) => canUse(layout, data));
      const layout = data.layout ?? compatible.find((id) => id !== chosenLayouts.at(-1)) ?? compatible[0];
      if (!compatible.includes(layout)) {
        throw new Error(`Layout "${layout}" is unavailable. Use a compatible ${data.kind} layout: ${compatible.join(', ') || 'none'}.`);
      }
      if (plan.themeFamily) {
        const copy = [data.title, data.subtitle, data.takeaway, data.source, data.photo?.credit];
        for (const item of data.items ?? []) copy.push(item.label, item.detail, item.value);
        const placeholder = copy.find((value) => typeof value === 'string' && unresolvedCopy.test(value));
        if (placeholder) throw new Error(`Resolve or omit placeholder copy: ${placeholder}`);
      }
      chosenLayouts.push(layout);
      const slide = deck.addSlide();
      const lightSurface = layout === 'table' ? surfaces?.table : surfaces?.paper;
      slide.background = { color: plan.theme?.paper ?? lightSurface ?? theme.paper };
      layouts[data.kind](slide, data, layout);
      if (data.source && data.kind !== 'cover') {
        const color = ['photo', 'spotlight'].includes(layout) ? theme.secondary : theme.muted;
        const sourceX = layout === 'index' && surfaces ? 5.14 : 0.65;
        text(slide, data.source, sourceX, 7.06, 12.63 - sourceX, 0.26, { color, fontSize: 10 });
      }
      const sources = [...new Set([...(data.urls || []), data.photo?.url].filter(Boolean))];
      const notes = [data.notes, sources.length ? `Sources:\n${sources.join('\n')}` : ''];
      slide.addNotes(notes.filter(Boolean).join('\n\n'));
    } catch (error) {
      throw new Error(`Slide ${index + 1}: ${error.message}`, { cause: error });
    }
  }
  await deck.writeFile({ fileName: outputPath });
  if (plan.themeFamily) console.log(`Theme: ${familyId} | Layouts: ${chosenLayouts.join(', ')}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
