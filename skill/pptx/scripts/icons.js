/**
 * Icons for cards, lists and steps: an item's own `icon` word, matched against what each icon stands
 * for, or the words of its heading when that word matches nothing. A heading alone is not enough:
 * "Cut road dust" would get scissors. Items without a match get none, because a wrong picture is
 * worse than a number.
 */
const icons = require('./icons.json');
const { stemsOf } = require('./topics');

const library = Object.entries(icons).map(([name, { words }]) => {
  const list = words.split(/\s+/);
  return { name, words: new Set(list), first: stemsOf(list.slice(0, 3).join(' ')), all: stemsOf(`${words} ${name.replace(/-/g, ' ').replace(/\d/g, '')}`) };
});
const SIZE = 24;

/** The library's icon for a text. The word itself counts for more than its stem: a building is not something to build. */
function best(text, weight, taken) {
  const stems = [...stemsOf(text)];
  const said = text.toLowerCase().split(/[^\p{L}\p{M}]+/u);
  return library.filter(({ name }) => !taken.has(name)).map(({ name, words, first, all }) => ({
    name, points: stems.reduce((sum, stem, i) => sum + (all.has(stem) ? weight * (first.has(stem) ? 1.5 : 1) * (1 - 0.04 * i) : 0), 0) * (said.some((word) => words.has(word)) ? 1.6 : 1),
  })).reduce((top, one) => (one.points > (top?.points ?? 0) ? one : top), null);
}

/** One icon name per item, or null when fewer than all of them have one: a set is drawn alike. */
function iconsFor(items, used = new Set()) {
  const taken = new Set(used);
  const names = items.map(({ icon, head, label }) => {
    const asked = typeof icon === 'string' ? icon.trim().toLowerCase() : '';
    if (!asked) return null;
    const found = Object.hasOwn(icons, asked) && !taken.has(asked) ? { name: asked } : best(asked, 3, taken) ?? best(`${head ?? ''} ${label ?? ''}`, 2, taken);
    if (found) taken.add(found.name);
    return found?.name ?? null;
  });
  return names.includes(null) ? null : names;
}

/** The icon's strokes as pptxgenjs points, for a square `size` inches wide. */
function strokes(name, size) {
  const at = (value) => (value / SIZE) * size;
  return icons[name].path.match(/[MLCZ][^MLCZ]*/g).map((part) => {
    if (part === 'Z') return { close: true };
    const values = part.slice(1).split(' ').map(Number).map(at);
    const [x, y] = values.slice(-2);
    return { x, y, ...(part[0] === 'M' ? { moveTo: true } : {}), ...(part[0] === 'C' ? { curve: { type: 'cubic', x1: values[0], y1: values[1], x2: values[2], y2: values[3] } } : {}) };
  });
}

module.exports = { iconsFor, strokes };
