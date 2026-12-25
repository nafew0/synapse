/** Colour maths shared by compose.js, its artwork and the palette tests. */

function luminance(rgb) {
  const channels = rgb.match(/../g).map((hex) => parseInt(hex, 16) / 255);
  const [r, g, b] = channels.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

function mix(a, b, t) {
  const channel = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  return [0, 2, 4].map((i) => Math.round(channel(a, i) * (1 - t) + channel(b, i) * t).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Hue in degrees. */
function hue(color) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
  return ((Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI + 360) % 360;
}

/** Whether two colours sit near enough on the colour wheel to blend without turning muddy. */
const blends = (a, b) => Math.abs(((hue(a) - hue(b) + 540) % 360) - 180) <= 50;

/** A colour deep enough that white text on it reads (3:1, the large-text minimum). */
function deepen(color, toward) {
  let result = color;
  for (let t = 0.1; contrast('FFFFFF', result) < 3 && t <= 1; t += 0.1) result = mix(color, toward, t);
  return result;
}

/** Six theme accents drawn from the palette, for infographics that colour each item from accent1–6. */
function accentRamp(colors) {
  const { primary, accent, secondary, dark, ink } = colors;
  return [primary, accent, mix(primary, dark, 0.4), mix(primary, secondary, 0.35), mix(accent, dark, 0.3), mix(secondary, dark, 0.45)]
    .map((color) => deepen(color, ink));
}

/** [lightness 0–1, chroma, hue in degrees] in OKLCH, where equal steps look equal in every hue. */
function lch(color) {
  const [r, g, b] = color.match(/../g).map((part) => parseInt(part, 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const d = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, d), ((Math.atan2(d, a) * 180) / Math.PI + 360) % 360];
}

/** The hex colour for an OKLCH value, with less chroma where the screen cannot show that much. */
function fromLch([lightness, chroma, angle]) {
  const turn = (angle * Math.PI) / 180;
  for (let c = Math.max(0, chroma); ; c = Math.max(0, c - 0.004)) {
    const [a, d] = [c * Math.cos(turn), c * Math.sin(turn)];
    const [l, m, s] = [lightness + 0.3963377774 * a + 0.2158037573 * d, lightness - 0.1055613458 * a - 0.0638541728 * d, lightness - 0.0894841775 * a - 1.291485548 * d].map((v) => v ** 3);
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (c === 0 || rgb.every((v) => v >= -0.0005 && v <= 1.0005)) {
      return rgb.map((v) => Math.min(1, Math.max(0, v))).map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0')).join('').toUpperCase();
    }
  }
}

/** `color` made darker (or lighter, for text on a dark ground) in its own hue until it reads on `ground`. */
function legible(color, ground, least = 4.5) {
  let [l, c, h] = lch(color);
  const step = luminance(ground) > 0.18 ? -0.02 : 0.02;
  let result = color;
  while (contrast(result, ground) < least && l > 0.05 && l < 0.99) result = fromLch([(l += step), c, h]);
  return result;
}

module.exports = { accentRamp, blends, contrast, deepen, fromLch, lch, legible, luminance, mix };
