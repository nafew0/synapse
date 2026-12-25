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

/** A neighbouring hue to blend towards, never the olive and mustard that yellows darken into: warm colours turn to rose, greens to teal, blues to azure. */
const neighbour = (hue) => (hue + (hue >= 15 && hue < 112 ? -30 : hue >= 230 && hue < 285 ? -30 : 32) + 360) % 360;

/** A deep, saturated version of a colour that white text reads on. */
const solid = (color, least = 4.5) => legible(color, WHITE, least);

/** A yellow deep enough for white text is brown, so yellow palettes use their dark colour for large areas and keep yellow as the accent. */
const isYellow = (color) => lch(color)[1] > 0.07 && lch(color)[2] > 70 && lch(color)[2] < 115;

function derive(palette, exact) {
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
  const step = ((neighbour(leadHue) - leadHue + 540) % 360) - 180;
  const third = solid(fromLch([0.58, grey ? 0.05 : 0.11, leadHue + step * 1.45]), 3.2);
  const night = fromLch([Math.min(0.27, lch(dark)[0]), Math.min(0.075, Math.max(lch(dark)[1], grey ? 0.012 : 0.04)), lch(dark)[1] > 0.012 ? lch(dark)[2] : leadHue]);
  return { main, next, third, night, accent, grey, hues: [leadHue, accentLch[2], lch(third)[2]] };
}

/** Pastels of the three hues at the same visual weight. */
function tintsOf({ hues, grey }, lightness, chroma) {
  const strength = [1, 0.8, 0.9].map((share) => (grey ? 0.25 : share));
  return hues.map((hue, i) => fromLch([lightness + (hue > 75 && hue < 125 ? 0.012 : 0), chroma * strength[i], hue]));
}

/** What sits on a light page. */
function lightSet(palette, d, style) {
  const quiet = d.grey ? 0.35 : 1;
  const page = fromLch([{ blocks: 0.978, glow: 0.962, editorial: 0.975, midnight: 0.972 }[style], { blocks: 0.007, glow: 0.02, editorial: 0.008, midnight: 0.012 }[style] * quiet, d.hues[0]]);
  // Neighbouring hues, so a row of cards reads as one family; the accent is left for icons and numbers.
  const tints = tintsOf({ ...d, hues: [d.hues[0], d.hues[2], (d.hues[0] + d.hues[2] + (Math.abs(d.hues[0] - d.hues[2]) > 180 ? 360 : 0)) / 2] }, 0.925, 0.05);
  const fills = { tint: tints, white: [WHITE, WHITE, WHITE], none: [page, page, page], glass: tints }[styles[style].card];
  const strong = [d.main, d.accent, d.third];
  return {
    ...palette, white: WHITE, page, fills, tints, strong, words: strong.map((color, i) => legible(color, fills[i])),
    surface: WHITE, border: mix(page, d.main, 0.16), rule: mix(page, d.main, 0.2), muted: legible(palette.muted, page),
    primary: legible(d.main, tints[0]), secondary: mix(page, d.main, 0.32), dark: d.night, panel: d.main, wash: page, table: WHITE, chart: WHITE,
    quiet: mix(page, d.main, 0.22), filled: d.main, glass: 0,
  };
}

/** What sits on a page of deep colour: the deck's main colour, or its night colour. */
function deepSet(palette, d, ground, glass, veil = WHITE) {
  const bright = (color, least = 4.5) => legible(fromLch([Math.max(0.8, lch(color)[0]), Math.min(0.13, lch(color)[1]), lch(color)[2]]), ground, least);
  const card = mix(ground, veil, glass);
  const strong = [fromLch([0.8, d.grey ? 0.03 : 0.1, d.hues[0]]), bright(d.accent, 3), fromLch([0.82, d.grey ? 0.03 : 0.1, d.hues[2]])];
  return {
    ...palette, white: WHITE, page: ground, fills: [card, card, card], tints: [card, card, card], strong, words: strong.map((color) => (contrast(color, card) >= 4 ? color : WHITE)),
    surface: card, border: mix(card, WHITE, 0.12), rule: mix(ground, WHITE, 0.26), muted: mix(ground, WHITE, 0.78),
    primary: strong[1], secondary: mix(ground, WHITE, 0.78), dark: card, panel: ground, wash: ground, table: card, chart: card,
    quiet: mix(ground, WHITE, 0.38), filled: ground === d.main ? d.night : d.main, glass, veil,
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
  const d = derive(palette, exact);
  const light = lightSet(palette, d, name);
  const dark = deepSet(palette, d, d.night, 0.09);
  const bold = deepSet(palette, d, d.main, 0.34, d.night);
  return { name, ...rules, ...d, sets: { paper: rules.dark ? dark : light, light, bold, dark, panel: bold } };
}

module.exports = { dress, styleNames, styles };
