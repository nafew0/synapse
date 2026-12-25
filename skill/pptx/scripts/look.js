/**
 * The look of a deck: a palette, a design style and a cover design, drawn at random for every new deck so that
 * two people asking for the same thing do not get the same slides. The draw is kept beside the
 * outline in look.json, so rebuilding or editing a deck keeps its look, and the next deck in the
 * same conversation avoids the looks and colour families already used.
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const palettes = require('./palettes.json');
const { covers } = require('./cover');
const { styleNames } = require('./style');

/** The drawing of decks made before there were styles. */
const CLASSIC = 'classic';

const names = Object.keys(palettes);
const familyOf = (name) => palettes[name].family;
const paletteFamilies = [...new Set(names.map(familyOf))].sort();
/** Everyday names for a colour, as the family that has it. */
const synonyms = {
  gray: 'grey', black: 'grey', neutral: 'grey', silver: 'grey', navy: 'blue', sky: 'blue', gold: 'yellow', golden: 'yellow',
  violet: 'purple', indigo: 'purple', maroon: 'red', crimson: 'red', burgundy: 'red', turquoise: 'teal', cyan: 'teal',
  lime: 'green', olive: 'green', magenta: 'pink', rose: 'pink', earth: 'brown', tan: 'brown',
};
/** A deck counts as the same one while at least this share of its titles is unchanged. */
const SAME_DECK = 0.5;
/** Colour families to stay clear of: those of this many latest decks. */
const RECENT = 4;

const pick = (list) => list[randomInt(list.length)];

function readLooks(file) {
  try {
    const looks = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(looks) ? looks.filter((look) => Object.hasOwn(palettes, look?.palette) && covers.includes(look?.cover) && Array.isArray(look?.titles) && (look.style === undefined || styleNames.includes(look.style))) : [];
  } catch {
    return [];
  }
}

function sameDeck(titles, look) {
  const shared = titles.filter((title) => look.titles.includes(title)).length;
  return shared / Math.max(titles.length, look.titles.length) >= SAME_DECK;
}

/** Names left after dropping the used ones, or every name once all have been used. */
const unused = (list, used) => {
  const left = list.filter((name) => !used.has(name));
  return left.length ? left : list;
};

/**
 * { palette, cover, style, how, note } for this outline. `outline.palette` may name a palette or a colour
 * ("green") when the user asked for one, or be "new" to draw again;
 * `outline.design` names a style when the user described one.
 */
function chooseLook(outline, folder) {
  const file = path.join(folder, 'look.json');
  const looks = readLooks(file);
  const titles = outline.slides.map((slide) => String(slide?.title ?? ''));
  const before = looks.findLast((look) => sameDeck(titles, look));
  const asked = typeof outline.palette === 'string' ? outline.palette.trim().toLowerCase() : '';
  const family = synonyms[asked] ?? asked;
  const redraw = asked === 'new' && before?.asked !== 'new';

  let palette;
  let how;
  let note = null;
  if (Object.hasOwn(palettes, asked)) [palette, how] = [asked, 'chosen'];
  else if (before && !redraw && (!paletteFamilies.includes(family) || familyOf(before.palette) === family)) [palette, how] = [before.palette, 'kept from the last build'];
  else {
    const used = new Set(looks.map((look) => look.palette));
    const recent = new Set(looks.slice(-RECENT).map((look) => familyOf(look.palette)));
    const wanted = paletteFamilies.includes(family) ? names.filter((name) => familyOf(name) === family) : names.filter((name) => !recent.has(familyOf(name)));
    [palette, how] = [pick(unused(wanted, used)), paletteFamilies.includes(family) ? `drawn from ${family}` : 'drawn at random'];
  }
  if (asked && asked !== 'new' && how !== 'chosen' && !paletteFamilies.includes(family)) {
    note = `palette "${outline.palette}" is not a colour family (${paletteFamilies.join(', ')}); used "${palette}".`;
  }
  const cover = before && !redraw ? before.cover : pick(unused(covers, new Set(looks.slice(-Math.floor(covers.length / 2)).map((look) => look.cover))));

  // A look saved before there were styles keeps the plain drawing it was made with.
  const recentStyles = new Set(looks.slice(-(styleNames.length - 1)).map((look) => look.style));
  const wanted = [...styleNames, CLASSIC].includes(outline.design) ? outline.design : null;
  // Brand colours that name their own paper are for light pages.
  const { paper, surface } = outline.style?.colors ?? {};
  const open = paper || surface ? styleNames.filter((name) => name !== 'midnight') : styleNames;
  if (outline.design !== undefined && !wanted) note = [note, `design "${outline.design}" is not one of ${styleNames.join(', ')}.`].filter(Boolean).join(' ');
  const drawn = wanted ?? (before && !redraw ? before.style : pick(unused(open, recentStyles)));
  const style = drawn === CLASSIC ? undefined : drawn;

  const kept = looks.filter((look) => look !== before);
  try {
    fs.writeFileSync(file, JSON.stringify([...kept, { titles, palette, cover, ...(style ? { style } : {}), ...(asked ? { asked } : {}) }], null, 1));
  } catch {
    note = [note, 'the look could not be saved, so the next build may differ.'].filter(Boolean).join(' ');
  }
  return { palette, cover, style, how, note };
}

module.exports = { chooseLook, paletteFamilies };
