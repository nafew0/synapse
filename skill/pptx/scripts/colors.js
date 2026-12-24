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

module.exports = { accentRamp, blends, contrast, deepen, luminance, mix };
