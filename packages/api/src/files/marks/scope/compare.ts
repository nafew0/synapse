import type { SheetContent, SheetReadContext } from './sheet';
import type { BookDifferences, Difference } from './types';
import type { Book, BookSheet, PartKeys } from './book';
import type { SheetSide } from './cells';
import type { Entry } from './settings';
import type { Tick } from './xml';
import { compareCells, compareColumns, compareMerges, compareRows } from './cells';
import { bookEntries, compareEntries, sheetEntries } from './settings';
import { columnOf, readSheet, rowOf, MAX_ROW } from './sheet';
import { compareParts, objectEntries } from './objects';
import { createPartKeys, openBook } from './book';

interface Side {
  book: Book;
  keys: PartKeys;
  reading: SheetReadContext;
  tick: Tick;
}

interface SheetPair {
  before: BookSheet;
  after: BookSheet;
}

const toSide = (book: Book, maxCells: number, tick: Tick): Side => ({
  book,
  tick,
  keys: createPartKeys(book, tick),
  reading: {
    tick,
    strings: book.strings,
    palette: book.styles.palette,
    date1904: book.date1904,
    budget: { remaining: maxCells },
  },
});

/** Lets other requests run between two sheets; reading one sheet blocks. */
const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const readContent = async ({ book, reading }: Side, { part }: BookSheet): Promise<SheetContent> =>
  readSheet((await book.parts.text(part)) ?? '', reading);

const byName = (sheets: BookSheet[]): Map<string, BookSheet> =>
  new Map(sheets.map((sheet) => [sheet.name, sheet]));

/** Whether at least half of the cells that hold something are the same in both sheets. */
async function areAlike(before: Side, after: Side, pair: SheetPair): Promise<boolean> {
  const [old, now] = await Promise.all([
    readContent(
      { ...before, reading: { ...before.reading, budget: { ...before.reading.budget } } },
      pair.before,
    ),
    readContent(
      { ...after, reading: { ...after.reading, budget: { ...after.reading.budget } } },
      pair.after,
    ),
  ]);
  let filled = 0;
  let same = 0;
  for (const [key, { value, formula }] of old.cells) {
    if (!value && !formula) {
      continue;
    }
    const cell = now.cells.get(key);
    filled++;
    same += cell && cell.formula === formula && (formula || cell.value === value) ? 1 : 0;
  }
  return filled > 0 && same * 2 >= filled;
}

interface MatchedSheets {
  pairs: SheetPair[];
  differences: Difference[];
}

/**
 * Pairs the sheets of both files by name. A sheet that is gone and a new one in its place count
 * as one renamed sheet when most of the contents agree.
 */
async function matchSheets(before: Side, after: Side): Promise<MatchedSheets> {
  const old = byName(before.book.sheets);
  const now = byName(after.book.sheets);
  const pairs: SheetPair[] = [];
  const differences: Difference[] = [];
  const renamed = new Set<string>();

  for (const [index, sheet] of before.book.sheets.entries()) {
    const kept = now.get(sheet.name);
    if (kept) {
      pairs.push({ before: sheet, after: kept });
      continue;
    }
    const pair = { before: sheet, after: after.book.sheets[index] };
    const isFree = pair.after && !old.has(pair.after.name);
    if (isFree && (await areAlike(before, after, pair))) {
      pairs.push(pair);
      renamed.add(pair.after.name);
      differences.push({
        what: 'sheet',
        label: `sheet “${sheet.name}” renamed to “${pair.after.name}”`,
      });
      continue;
    }
    differences.push({
      what: 'sheet',
      label: `sheet “${sheet.name}” removed`,
      markedSheet: sheet.name,
    });
  }
  for (const { name } of after.book.sheets) {
    if (!old.has(name) && !renamed.has(name)) {
      differences.push({ what: 'sheet', label: `sheet “${name}” added`, sheet: name });
    }
  }

  const order = new Map(after.book.sheets.map(({ name }, index) => [name, index]));
  const positions = pairs.map((pair) => order.get(pair.after.name) ?? 0);
  if (positions.some((position, index) => index > 0 && position < positions[index - 1])) {
    differences.push({ what: 'sheet', label: 'the order of the sheets' });
  }
  return { pairs, differences };
}

/** Whether nothing a sheet's cells are read from differs, so the cells need no reading. */
async function haveSameCells(before: Side, after: Side, pair: SheetPair): Promise<boolean> {
  const equal = async (old: string | undefined, now: string | undefined): Promise<boolean> => {
    const [was, is] = await Promise.all([
      old ? before.book.parts.bytes(old) : undefined,
      now ? after.book.parts.bytes(now) : undefined,
    ]);
    return was && is ? was.equals(is) : was === is;
  };
  if (!(await equal(pair.before.part, pair.after.part))) {
    return false;
  }
  for (const [index, part] of before.book.lookParts.entries()) {
    if (!(await equal(part, after.book.lookParts[index]))) {
      return false;
    }
  }
  return true;
}

async function readEntries(
  side: Side,
  sheet: BookSheet,
  content: SheetContent | null,
  name: string,
): Promise<Entry[]> {
  const { book, keys, tick } = side;
  const resolve = await keys.linksOf(sheet.relations);
  const { palette, dxfs } = book.styles;
  const settings = content ? sheetEntries(content, name, { palette, dxfs, resolve }) : [];
  return [...settings, ...(await objectEntries(sheet, name, { book, keys, tick }))];
}

const isHidden = ({ state }: BookSheet): boolean => state !== 'visible';

async function comparePair(before: Side, after: Side, pair: SheetPair): Promise<BookDifferences> {
  const name = pair.after.name;
  const place = { markedSheet: pair.before.name, sheet: name };
  const differences: Difference[] = [];
  if (isHidden(pair.before) !== isHidden(pair.after)) {
    const now = isHidden(pair.after) ? 'hidden' : 'no longer hidden';
    differences.push({ what: 'sheet', label: `sheet “${name}” is ${now}` });
  }

  const isSame = await haveSameCells(before, after, pair);
  const old = isSame ? null : await readContent(before, pair.before);
  const now = isSame ? null : await readContent(after, pair.after);
  if (old && now) {
    const was: SheetSide = { content: old, styles: before.book.styles };
    const is: SheetSide = { content: now, styles: after.book.styles };
    for (const [key, what] of compareCells(was, is)) {
      const row = rowOf(key);
      const column = columnOf(key);
      const bounds = [{ top: row, left: column, bottom: row, right: column }];
      differences.push({ what, bounds, ...place });
    }
    const areas = [...compareMerges(was, is), ...compareColumns(was, is), ...compareRows(was, is)];
    differences.push(...areas.map(({ what, bounds }) => ({ what, bounds: [bounds], ...place })));
  }
  const entries = compareEntries(
    await readEntries(before, pair.before, old, name),
    await readEntries(after, pair.after, now, name),
  );
  differences.push(
    ...entries.map(({ what, label, bounds }) => ({ what, label, bounds, ...place })),
  );
  const lastRow = Math.min(old?.lastRow ?? MAX_ROW, now?.lastRow ?? MAX_ROW);
  return { differences, truncated: lastRow < MAX_ROW };
}

/** Everything that differs between two workbooks, hidden parts included. Reads both, writes none. */
export async function compareBooks(
  beforeBytes: Buffer,
  afterBytes: Buffer,
  maxCells: number,
  tick: Tick,
): Promise<BookDifferences> {
  const before = toSide(await openBook(beforeBytes, tick), maxCells, tick);
  await pause();
  const after = toSide(await openBook(afterBytes, tick), maxCells, tick);
  const { pairs, differences } = await matchSheets(before, after);
  let truncated = false;
  for (const pair of pairs) {
    await pause();
    tick();
    const found = await comparePair(before, after, pair);
    differences.push(...found.differences);
    truncated ||= found.truncated;
  }
  /** Read what hangs on added and removed sheets too, so it is not reported a second time. */
  await markRead(
    before,
    pairs.map((pair) => pair.before),
  );
  await markRead(
    after,
    pairs.map((pair) => pair.after),
  );
  const rest = [
    ...compareEntries(bookEntries(before.book), bookEntries(after.book)),
    ...(await compareParts(before, after)),
  ];
  differences.push(...rest.map(({ what, label }) => ({ what, label })));
  return { differences, truncated };
}

async function markRead({ book, keys }: Side, compared: BookSheet[]): Promise<void> {
  const known = new Set(compared);
  for (const sheet of book.sheets) {
    if (!known.has(sheet)) {
      await keys.linksOf(sheet.relations);
    }
  }
}
