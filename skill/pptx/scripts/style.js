/**
 * Design styles: how a deck uses its palette. A palette is a handful of colours; a style decides
 * what the page grounds, cards, panels and type do with them, so two decks in the same colours can
 * still look like different designs. Every colour here is derived from the palette in OKLCH, where a
 * tint of yellow and a tint of blue weigh the same, and is checked for contrast.
 */
const { contrast, fromLch, lch, legible, mix } = require('./colors');

const WHITE = 'FFFFFF';
/** A palette whose main colour has less chroma than this is a grey one: its tints stay quiet. */
const GREY = 0.045;

/**
 * blocks: flat tinted pages, cards in three soft colours, solid title panels.
 * glow: soft colour gradients behind white cards.
 * editorial: serif titles in regular weight, rules instead of boxes, large numbers.
 * midnight: dark pages throughout, with glowing colour behind translucent cards.
 */
const styles = {
  blocks: { radius: 0.2, card: 'tint', shadow: false, titleBold: true, serif: false },
  glow: { radius: 0.24, card: 'white', shadow: true, titleBold: true, serif: false },
  editorial: { radius: 0, card: 'none', shadow: false, titleBold: false, serif: true },
  midnight: { radius: 0.18, card: 'glass', shadow: false, titleBold: true, serif: false, dark: true },
};
const styleNames = Object.keys(styles);

/**
 * A hue just beside the deck's own, for gradients: near enough that the whole deck stays one colour
 * family, and never towards the olive and mustard that yellows darken into.
 */
const neighbour = (hue) => (hue + ((hue >= 15 && hue < 112) || (hue >= 230 && hue < 285) ? -13 : 13) + 360) % 360;

/** A deep, saturated version of a colour that white text reads on. */
const solid = (color, least = 4.5) => legible(color, WHITE, least);

/** A yellow deep enough for white text is brown, so yellow palettes use their dark colour for large areas and keep yellow as the accent. */
const isYellow = (color) => lch(color)[1] > 0.07 && lch(color)[2] > 70 && lch(color)[2] < 115;

/** Orange to yellow: hues whose deep version is brown, so their dark page is charcoal instead. */
const isWarm = (hue) => hue > 32 && hue < 115;

function derive(palette, exact, twoTone) {
  const { accent, dark } = palette;
  const yellow = !exact && isYellow(palette.primary) && isYellow(accent);
  const deep = lch(dark);
  const primary = yellow ? fromLch([0.4, Math.max(0.055, deep[1] * 1.3), deep[1] > 0.012 ? deep[2] : 265]) : palette.primary;
  const lead = lch(primary);
  const leadHue = lead[2];
  const grey = lead[1] < GREY;
  const accentLch = lch(accent);
  const chroma = grey ? 0.05 : yellow ? 0.09 : Math.max(0.1, lead[1]);
  const main = exact ? solid(primary) : solid(fromLch([Math.max(yellow ? 0.36 : 0.42, Math.min(0.55, lead[0])), grey || yellow ? lead[1] : Math.max(lead[1], 0.115), leadHue]));
  const next = solid(fromLch([Math.min(0.58, lch(main)[0] + 0.06), chroma, neighbour(leadHue)]));
  const third = solid(fromLch([0.62, grey ? 0.04 : 0.1, neighbour(leadHue)]), 3);
  // Only a deck that is dark throughout keeps the palette's own dark colour; elsewhere a second deep hue looks like another deck's slide.
  const night = twoTone
    ? fromLch([Math.min(0.25, deep[0]), Math.min(0.06, Math.max(deep[1], grey ? 0.012 : 0.03)), deep[1] > 0.012 ? deep[2] : leadHue])
    : fromLch([0.27, grey ? lead[1] : isWarm(leadHue) ? 0.014 : Math.min(0.085, Math.max(0.05, lch(main)[1] * 0.5)), leadHue]);
  return { main, next, third, night, accent, grey, hues: [leadHue, accentLch[2], lch(third)[2]] };
}

/** A pastel of the deck's own hue. */
const tintOf = ({ hues: [hue], grey }, lightness, chroma) => fromLch([lightness + (hue > 75 && hue < 125 ? 0.012 : 0), chroma * (grey ? 0.25 : 1), hue]);

/** The deck's six theme accents: steps of its main colour, so a drawn diagram stays in the family. Diagrams draw their panels and lines in the last, so it is the quietest. */
const familyOf = ({ main, next, third, night, grey, hues: [hue] }) => [main, third, mix(main, night, 0.5), next, mix(third, main, 0.5), solid(fromLch([0.6, grey ? 0.015 : 0.045, hue]), 3)];

/** What sits on a light page. */
function lightSet(palette, d, style) {
  const quiet = d.grey ? 0.35 : 1;
  const page = fromLch([{ blocks: 0.978, glow: 0.962, editorial: 0.975, midnight: 0.972 }[style], { blocks: 0.005, glow: 0.016, editorial: 0.005, midnight: 0.01 }[style] * quiet, d.hues[0]]);
  // Items of equal weight look equal: one tint, one icon colour, one number colour. Only a highlighted item differs.
  const tint = tintOf(d, 0.932, 0.036);
  const tints = [tint, tint, tint];
  const fills = { tint: tints, white: [WHITE, WHITE, WHITE], none: [page, page, page], glass: tints }[styles[style].card];
  const strong = [d.main, d.main, d.main];
  return {
    ...palette, white: WHITE, page, fills, tints, strong, words: strong.map((color, i) => legible(color, fills[i])),
    surface: WHITE, border: mix(page, d.main, 0.16), rule: mix(page, d.main, 0.2), muted: legible(palette.muted, page),
    primary: legible(d.main, tints[0]), secondary: mix(page, d.main, 0.32), dark: d.night, panel: d.main, wash: page, table: WHITE, chart: WHITE,
    quiet: mix(page, d.main, 0.28), filled: d.main, onFilled: WHITE, stage: tintOf(d, 0.885, 0.055), pale: style === 'midnight' ? tintOf(d, 0.86, 0.055) : tint, glass: 0,
  };
}

/** What sits on a page of deep colour: the deck's main colour, or its night colour. */
function deepSet(palette, d, ground, glass, { veil = WHITE, twoTone = false } = {}) {
  const bright = (color, least = 4.5) => legible(fromLch([Math.max(0.8, lch(color)[0]), Math.min(0.13, lch(color)[1]), lch(color)[2]]), ground, least);
  const card = mix(ground, veil, glass);
  const pale = fromLch([0.88, d.grey ? 0.015 : 0.05, d.hues[0]]);
  // A dark deck sets its numbers and icons in its one bright accent; a page of the main colour sets them in white and a pale tint.
  // An accent from across the wheel is only at home where the whole deck is built on it, unless it is a warm glint.
  const apart = Math.abs(((lch(d.accent)[2] - d.hues[0] + 540) % 360) - 180);
  const lit = ground === d.main || !(twoTone || apart < 60 || isWarm(lch(d.accent)[2])) ? pale : bright(d.accent, 4.5);
  const strong = [lit, lit, lit];
  return {
    ...palette, white: WHITE, page: ground, fills: [card, card, card], tints: [card, card, card], strong, words: strong.map((color) => (ground !== d.main && contrast(color, card) >= 4 ? color : WHITE)),
    surface: card, border: mix(card, WHITE, 0.12), rule: mix(ground, WHITE, 0.26), muted: mix(ground, WHITE, 0.78),
    primary: lit, secondary: mix(ground, WHITE, 0.78), dark: card, panel: ground, wash: ground, table: card, chart: card,
    quiet: mix(ground, WHITE, 0.38), filled: WHITE, onFilled: legible(d.main, WHITE, 5), stage: card, glass, veil,
  };
}

/**
 * The deck's design: { name, type, sets, gradient colours }. `sets` holds the colours for each kind
 * of ground: `paper` is the ordinary page, `light` one that stays light in a dark deck, `bold` a
 * page in the main colour and `dark` one in the night colour. `exact` keeps the main colour as the
 * user gave it.
 */
function dress(name, palette, exact = false) {
  const rules = styles[name];
  const d = derive(palette, exact, Boolean(rules.dark));
  const light = lightSet(palette, d, name);
  const dark = deepSet(palette, d, d.night, 0.09, { twoTone: rules.dark });
  const bold = deepSet(palette, d, d.main, 0.34, { veil: d.night });
  return { name, ...rules, ...d, accents: familyOf(d), sets: { paper: rules.dark ? dark : light, light, bold, dark, panel: bold } };
}

module.exports = { dress, styleNames, styles };
