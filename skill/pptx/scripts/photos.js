/**
 * Photos. The assistant's find_photos tool saves each photo beside the deck's files as photo-*.jpg,
 * with the slide's subject, what the photo shows, where its main subject is and its credit written
 * into the file's own metadata. This module finds those files, gives each one to the slide with the
 * same `subject`, works out the crop, and words the credits.
 */
const fs = require('fs');
const path = require('path');
const { stemsOf } = require('./topics');

const MARK = 'synapse-photo:';
/** The metadata comes first in the file. */
const HEAD = 96 * 1024;
/** Share of a subject's words that must agree when it was not copied exactly. */
const ALIKE = 0.6;
/** Content that needs the slide's full width. */
const WIDE = new Set(['table', 'bars', 'line', 'compare', 'image', 'infographic']);
const NAMES = /^photo-.*\.jpe?g$/i;

const plain = (value) => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const share = (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5);
const address = (value) => (/^https?:\/\/\S+$/i.test(value ?? '') ? value : '');

/** The credit a photo carries, or null for a file find_photos did not save. */
function readCredit(file) {
  const handle = fs.openSync(file, 'r');
  const head = Buffer.alloc(HEAD);
  const length = fs.readSync(handle, head, 0, HEAD, 0);
  fs.closeSync(handle);
  const found = head.toString('latin1', 0, length);
  const start = found.indexOf(MARK);
  if (start < 0) return null;
  const end = found.indexOf('\0', start);
  try {
    const credit = JSON.parse(found.slice(start + MARK.length, end < 0 ? undefined : end));
    if (!(credit.width > 0 && credit.height > 0) || !plain(credit.subject)) return null;
    const [x, y] = Array.isArray(credit.focus) ? credit.focus : [];
    // A bracketed number in a title would be taken for a citation.
    const line = (value) => String(value ?? '').replace(/\[/g, '(').replace(/\]/g, ')').trim();
    return { ...credit, title: line(credit.title), creator: line(credit.creator), source: line(credit.source), via: line(credit.via), license: line(credit.license), alt: line(credit.alt), file, focus: [share(x), share(y)], url: address(credit.url), licenseUrl: address(credit.licenseUrl) };
  } catch {
    return null;
  }
}

/** Every photo saved for this deck: beside its files, one folder up, and where the sandbox puts them. */
function readPhotos(base) {
  const folders = [...new Set([base, path.dirname(base), '/mnt/data'].map((folder) => path.resolve(folder)))];
  const seen = new Set();
  return folders.flatMap((folder) => {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter((name) => NAMES.test(name) && !seen.has(name)).sort().flatMap((name) => {
      seen.add(name);
      const credit = readCredit(path.join(folder, name));
      return credit ? [credit] : [];
    });
  });
}

/** How far two subjects agree, from 0 to 1. */
function alike(a, b) {
  if (plain(a) === plain(b)) return 1;
  const [one, two] = [stemsOf(a), stemsOf(b)];
  const both = [...one].filter((word) => two.has(word)).length;
  return both / Math.max(one.size, two.size, 1);
}

/** The photo for each page, by its place in `pages`; the closest pairs are settled first, and no photo is used twice. */
function matchPhotos(pages, photos) {
  const pairs = pages.flatMap(({ subject }, i) => (subject ? photos.map((photo, p) => ({ i, p, near: alike(subject, photo.subject) })) : []))
    .filter(({ near }) => near >= ALIKE).sort((a, b) => b.near - a.near || a.i - b.i);
  const taken = { pages: new Map(), photos: new Set() };
  for (const { i, p } of pairs) {
    if (taken.pages.has(i) || taken.photos.has(p)) continue;
    taken.pages.set(i, photos[p]);
    taken.photos.add(p);
  }
  return taken.pages;
}

/**
 * The pages with their photos: half of the cover, or one side of a content page with the content
 * beside it and a `plain` copy for when the content needs the room. Returns { pages, notes, used,
 * leftOut }: `used` are the photos that match a page, in page order, and `leftOut` the { photo,
 * number } of those whose page has no place for one.
 */
function placePhotos(pages, photos) {
  const matched = matchPhotos(pages, photos);
  const notes = [];
  const leftOut = [];
  let count = 0;
  const placed = pages.map(({ number, page }, i) => {
    const photo = matched.get(i);
    if (!photo) return page;
    if (page.cover) return { ...page, cover: { ...(page.cover === true ? {} : page.cover), figure: undefined, photo } };
    const kept = (page.columns ?? [{ flow: page.flow }]).map(({ flow }) => (Array.isArray(flow) ? flow.filter((block) => block?.type !== 'figure') : [])).filter((flow) => flow.length);
    const blocks = kept.length === 1 ? kept[0] : [];
    if (!blocks.length || page.background === 'dark' || blocks.some(({ type }) => WIDE.has(type))) {
      leftOut.push({ photo, number });
      return page;
    }
    const { flow: _flow, columns: _columns, ...rest } = page;
    const beside = [{ width: 5.4, flow: [{ type: 'figure', photo }] }, { width: 6.6, flow: blocks }];
    count += 1;
    return { ...rest, columns: count % 2 ? beside.reverse() : beside, plain: { ...rest, flow: blocks } };
  });
  const used = [...matched].sort(([a], [b]) => a - b).map(([, photo]) => photo);
  notes.push(...photos.filter((photo) => !used.includes(photo)).map(({ file, subject }) => `${path.basename(file)} is on no slide: no outline entry has the subject ${JSON.stringify(subject)}.`));
  return { pages: placed, notes, used, leftOut };
}

/** Pixels an inch of slide needs for a photo to look sharp. */
const SHARP = 130;
const [SLIDE_W, SLIDE_H] = [40 / 3, 7.5];
/** Between the slide's edge and a photo that does not reach it. */
const MARGIN = 0.6;

/**
 * Where a photo goes in the box it was given: all of it, or, for one with too few pixels, a smaller
 * box in its middle, clear of the slide's edges, at the size where it still looks sharp.
 */
function sharpBox(photo, [x, y, w, h]) {
  if (Math.min(photo.width / w, photo.height / h) >= SHARP) return [x, y, w, h];
  const [left, top] = [Math.max(x, MARGIN), Math.max(y, MARGIN)];
  const [right, foot] = [Math.min(x + w, SLIDE_W - MARGIN), Math.min(y + h, SLIDE_H - MARGIN)];
  const [wide, tall] = [Math.min(right - left, photo.width / SHARP), Math.min(foot - top, photo.height / SHARP)];
  return [(left + right - wide) / 2, (top + foot - tall) / 2, wide, tall];
}

/** The full photo's size and the window onto it, in inches, that fills the box around the main subject. */
function crop(photo, [, , w, h]) {
  const scale = Math.max(w / photo.width, h / photo.height);
  const [full, tall] = [photo.width * scale, photo.height * scale];
  const at = (middle, whole, shown) => Math.min(whole - shown, Math.max(0, middle * whole - shown / 2));
  return { w: full, h: tall, sizing: { type: 'crop', x: at(photo.focus[0], full, w), y: at(photo.focus[1], tall, h), w, h } };
}

const digits = (number, bn) => (bn ? String(number).replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[digit]) : String(number));
const from = ({ creator, source }) => [creator, source].filter(Boolean).join(' / ') || 'unknown';

/** The short credit printed on the photo. */
const caption = (photo, bn) => `${bn ? 'ছবি' : 'Photo'}: ${from(photo)}${photo.license ? `, ${photo.license}` : ''}`;

/** The whole credit, for the notes: who, where, under what licence, and that it was cropped. */
const fullCredit = (photo) => [
  `Photo: ${photo.title ? `"${photo.title}" by ` : ''}${from(photo)}${photo.license ? `, ${photo.license}` : ''}, cropped.`, photo.url, photo.licenseUrl,
].filter(Boolean).join(' ');

/** The credits line of the References slide: [{ text, url }], one entry after another. The licences ask to be told of the crop. */
function creditRuns(placed, bn) {
  const slide = (number) => (bn ? `স্লাইড ${digits(number, bn)}: ` : `slide ${number}: `);
  const finders = [...new Set(placed.map(({ photo }) => photo.via).filter(Boolean))].join(', ');
  return [...placed.flatMap(({ photo, slide: number }, i) => [
    { text: `${i ? '; ' : bn ? 'ছবি (আংশিক দেখানো): ' : 'Photos (cropped): '}${slide(number)}` },
    { text: photo.title ? `“${photo.title}”` : from(photo), url: photo.url },
    ...(photo.title ? [{ text: `, ${from(photo)}` }] : []),
    ...(photo.license ? [{ text: ', ' }, { text: photo.license, url: photo.licenseUrl }] : []),
  ]), ...(finders ? [{ text: bn ? `। ${finders}-এর মাধ্যমে পাওয়া।` : `. Found through ${finders}.` }] : [])];
}

/** Every string the credits will set, for the measuring call. */
const creditTexts = (used, bn) => (used.length ? [creditRuns(used.map((photo) => ({ photo, slide: 1234567890 })), bn).map(({ text }) => text).join('')] : []);

module.exports = { caption, creditRuns, creditTexts, crop, fullCredit, placePhotos, readCredit, readPhotos, sharpBox };
