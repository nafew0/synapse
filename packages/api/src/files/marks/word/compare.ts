import type { FileVersionChangeKind } from 'librechat-data-provider';
import type { Block, Paragraph, Row, Table } from './read';
import type { AlignItem, AlignStep } from './align';
import type { Tick } from '../scope/xml';
import type { WordSide } from './side';
import { compareParts, sectionEntries, settingEntries } from './settings';
import { openSide, readBody, readNotes } from './side';
import { compareStyles, keepDefinitions } from './look';
import { paragraphsOf, rowParagraphs } from './read';
import { compareEntries } from '../scope/settings';
import { openWord, readable } from './open';
import { quoteLabel } from './text';
import { align } from './align';

/** One difference between two documents, before it is matched to the marks. */
export interface WordDifference {
  what: FileVersionChangeKind;
  label: string;
  /** The paragraph of the new document that shows it. */
  at?: Paragraph;
  /**
   * Numbers, in the old document, of the paragraphs it lies on. With several groups, the first
   * one that holds a marked paragraph counts. Absent when it lies on no paragraph.
   */
  on?: number[][];
  /** Only inside a mark when every one of those paragraphs is marked. */
  whole?: boolean;
  /** Said once, however many places it shows in. */
  once?: boolean;
}

export interface WordDifferences {
  differences: WordDifference[];
  truncated: boolean;
  /** Text of the old document's body paragraphs, to find the marked ones in. */
  texts: string[];
}

/** The differences in the text and its page setup, and the styles the old text uses. */
type SideDifferences = WordDifferences & { used: Set<string> };

interface Comparison {
  tick: Tick;
  oldNotes: Map<string, string>;
  newNotes: Map<string, string>;
  truncated: boolean;
  report(difference: WordDifference): void;
}

const firstWithText = (paragraphs: Paragraph[]): Paragraph | undefined =>
  paragraphs.find(({ text }) => text);

const numbersOf = (paragraphs: Paragraph[]): number[] => paragraphs.map(({ number }) => number);

/** Paragraphs a reader sees something in; all of them when there is none. */
function shownOf(paragraphs: Paragraph[]): Paragraph[] {
  const shown = paragraphs.filter(({ text, objects }) => text || objects.length > 0);
  return shown.length > 0 ? shown : paragraphs;
}

function paragraphLabel({ text, objects }: Paragraph): string {
  if (text) {
    return quoteLabel(text);
  }
  return objects.length > 0 ? objects[0].label : 'an empty paragraph';
}

const rowText = (row: Row): string =>
  rowParagraphs(row)
    .map(({ text }) => text)
    .filter(Boolean)
    .join(' ');

function rowLabel(row: Row, table: Table): string {
  const text = rowText(row);
  return `a row of table ${table.number}${text ? `: ${quoteLabel(text)}` : ''}`;
}

const objectNames = ({ objects }: Paragraph): string => objects.map(({ label }) => label).join(',');

function blockItem(block: Block): AlignItem {
  if (block.kind === 'paragraph') {
    const { text } = block;
    return { kind: 'paragraph', text, key: `p ${text}\n${objectNames(block)}` };
  }
  return {
    kind: 'table',
    text: block.rows.map(rowText).join(' '),
    key: `t ${JSON.stringify(block.rows.map(rowKey))}`,
  };
}

const rowKey = ({ cells }: Row): string[] =>
  cells.map(({ blocks }) =>
    paragraphsOf(blocks)
      .map((paragraph) => `${paragraph.text}\n${objectNames(paragraph)}`)
      .join('\n\n'),
  );

const rowItem = (row: Row): AlignItem => ({
  kind: 'row',
  text: rowText(row),
  key: JSON.stringify(rowKey(row)),
});

/** Labels of the things only one of two paragraphs has, or has in another form. */
function changedObjects(old: Paragraph, now: Paragraph): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  const add = (paragraph: Paragraph, by: number): void => {
    for (const { label, key } of paragraph.objects) {
      const id = `${label}\n${key}`;
      counts.set(id, { label, count: (counts.get(id)?.count ?? 0) + by });
    }
  };
  add(old, -1);
  add(now, 1);
  const labels = [...counts.values()].filter(({ count }) => count !== 0).map(({ label }) => label);
  return [...new Set(labels)];
}

const noteKind = (note: string): string => note.split(' ')[0];

function compareNotes(old: Paragraph, now: Paragraph, comparison: Comparison): void {
  const { oldNotes, newNotes, report } = comparison;
  const kinds = new Set([...old.notes, ...now.notes].map(noteKind));
  for (const kind of kinds) {
    const was = old.notes.filter((note) => noteKind(note) === kind);
    const is = now.notes.filter((note) => noteKind(note) === kind);
    const name = kind === 'endnote' || kind === 'comment' ? kind : 'footnote';
    const label = `${name === 'endnote' ? 'an' : 'a'} ${name}`;
    if (was.length !== is.length) {
      report({ what: 'object', label, at: now, on: [[old.number]] });
      continue;
    }
    /** The note itself is in another part of the file, so its text is not in the marked place. */
    if (was.some((note, index) => oldNotes.get(note) !== newNotes.get(is[index]))) {
      report({ what: 'object', label, at: now });
    }
  }
}

function haveSameRuns(old: Paragraph, now: Paragraph): boolean {
  if (old.text === now.text) {
    return old.blanks === now.blanks && JSON.stringify(old.runs) === JSON.stringify(now.runs);
  }
  /** Other words cannot be compared letter by letter: only a look the paragraph lacked counts. */
  const looks = new Set(old.runs.map(([look]) => look));
  return looks.size === 0 || now.runs.every(([look]) => looks.has(look));
}

function compareParagraphs(old: Paragraph, now: Paragraph, comparison: Comparison): void {
  const { report } = comparison;
  const place = { label: paragraphLabel(now), at: now, on: [[old.number]] };
  const sameText = old.text === now.text;
  if (!sameText) {
    report({ ...place, what: 'text' });
  }
  const sameList = old.list.key === now.list.key;
  const redefined = !sameList && old.list.ref === now.list.ref;
  if (redefined) {
    report({ what: 'look', label: 'the list numbering or bullets', once: true });
  }
  const sameLook = old.look === now.look && (sameList || redefined) && haveSameRuns(old, now);
  if (!sameLook) {
    report({ ...place, what: 'look' });
  }
  for (const label of changedObjects(old, now)) {
    report({ what: 'object', label, at: now, on: [[old.number]] });
  }
  if (sameText && sameLook && old.tracked !== now.tracked) {
    report({ ...place, what: 'setting', label: `tracked changes in ${place.label}` });
  }
  compareNotes(old, now, comparison);
}

function compareRows(old: Row, now: Row, table: Table, comparison: Comparison): void {
  const { report } = comparison;
  const isPaired = old.cells.length === now.cells.length;
  const items = (row: Row): AlignItem[] =>
    rowKey(row).map((key) => ({ kind: 'cell', text: '', key }));
  const steps: AlignStep[] = isPaired
    ? old.cells.map((_, index) => ({ old: index, now: index }))
    : align(items(old), items(now), comparison.tick).steps;

  for (const step of steps) {
    const was = step.old == null ? undefined : old.cells[step.old];
    const is = step.now == null ? undefined : now.cells[step.now];
    if (was && is) {
      const paragraphs = paragraphsOf(is.blocks);
      if (was.look !== is.look) {
        report({
          what: 'look',
          label: `a cell of table ${table.number}`,
          at: firstWithText(paragraphs),
          on: [numbersOf(paragraphsOf(was.blocks))],
        });
      }
      compareBlocks(was.blocks, is.blocks, comparison);
      continue;
    }
    const gone = was ? numbersOf(shownOf(paragraphsOf(was.blocks))) : undefined;
    report({
      what: was ? 'removed' : 'added',
      label: `cells of table ${table.number}`,
      ...(gone && { on: [gone], whole: true }),
      once: true,
    });
  }
}

function compareTables(old: Table, now: Table, comparison: Comparison): void {
  const { report } = comparison;
  if (old.look !== now.look) {
    report({ what: 'look', label: `the layout of table ${now.number}` });
  }
  const { steps, truncated } = align(old.rows.map(rowItem), now.rows.map(rowItem), comparison.tick);
  comparison.truncated ||= truncated;
  steps.forEach((step, index) => {
    const was = step.old == null ? undefined : old.rows[step.old];
    const is = step.now == null ? undefined : now.rows[step.now];
    if (was && is) {
      if (was.look !== is.look) {
        report({ what: 'look', label: rowLabel(is, now), at: firstWithText(rowParagraphs(is)) });
      }
      compareRows(was, is, now, comparison);
      return;
    }
    if (was) {
      const gone = numbersOf(shownOf(rowParagraphs(was)));
      report({ what: 'removed', label: rowLabel(was, old), on: [gone], whole: true });
      return;
    }
    if (is) {
      const near = neighbours(steps, index, (at) => numbersOf(rowParagraphs(old.rows[at])));
      report({
        what: 'added',
        label: rowLabel(is, now),
        at: firstWithText(rowParagraphs(is)),
        on: near,
      });
    }
  });
}

/**
 * Old paragraphs directly before and after a run of added content. `numbersAt` gives the numbers
 * of an old item, or null for one to look past, such as an empty paragraph used as a gap.
 */
function neighbours(
  steps: AlignStep[],
  index: number,
  numbersAt: (old: number) => number[] | null,
): number[][] {
  const look = (direction: 1 | -1): number[] => {
    for (let at = index + direction; at >= 0 && at < steps.length; at += direction) {
      const { old } = steps[at];
      const numbers = old == null ? null : numbersAt(old);
      if (numbers) {
        return numbers;
      }
    }
    return [];
  };
  return [look(-1), look(1)];
}

function addedLabel(block: Block): string {
  return block.kind === 'table' ? `table ${block.number}` : paragraphLabel(block);
}

function compareBlocks(old: Block[], now: Block[], comparison: Comparison): void {
  const { report, tick } = comparison;
  const { steps, truncated } = align(old.map(blockItem), now.map(blockItem), tick);
  comparison.truncated ||= truncated;
  const numbersAt = (at: number): number[] | null => {
    const block = old[at];
    if (block.kind === 'table') {
      return [];
    }
    return block.text || block.objects.length > 0 ? [block.number] : null;
  };
  steps.forEach((step, index) => {
    const was = step.old == null ? undefined : old[step.old];
    const is = step.now == null ? undefined : now[step.now];
    if (was?.kind === 'paragraph' && is?.kind === 'paragraph') {
      compareParagraphs(was, is, comparison);
      return;
    }
    if (was?.kind === 'table' && is?.kind === 'table') {
      compareTables(was, is, comparison);
      return;
    }
    if (was) {
      const gone = numbersOf(shownOf(paragraphsOf([was])));
      report({ what: 'removed', label: addedLabel(was), on: [gone], whole: true });
    }
    if (is) {
      const at = firstWithText(paragraphsOf([is]));
      const on = neighbours(steps, index, numbersAt);
      report({ what: 'added', label: addedLabel(is), at, on });
    }
  });
}

/** Lets other requests run between two parts; reading one blocks. */
const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function compareSides(old: WordSide, now: WordSide, tick: Tick): Promise<SideDifferences> {
  const differences: WordDifference[] = [];
  const report = (difference: WordDifference): void => {
    differences.push(difference);
  };
  const oldBody = await readBody(old);
  await pause();
  const newBody = await readBody(now);
  await pause();
  const comparison: Comparison = {
    tick,
    report,
    truncated: false,
    oldNotes: await readNotes(old),
    newNotes: await readNotes(now),
  };
  compareBlocks(oldBody.blocks, newBody.blocks, comparison);
  await pause();

  const isSplit = oldBody.sections.length !== newBody.sections.length;
  if (isSplit) {
    report({ what: 'setting', label: 'a section break' });
  }
  /** With another number of sections only the last one, which ends the document, still matches. */
  const [oldSections, newSections] = [oldBody.sections, newBody.sections].map((sections) =>
    isSplit ? sections.slice(-1) : sections,
  );
  const entries = [
    ...compareEntries(
      [...(await sectionEntries(old, oldSections)), ...(await settingEntries(old))],
      [...(await sectionEntries(now, newSections)), ...(await settingEntries(now))],
    ),
    ...(await compareParts(old, now)),
  ];
  entries.forEach(({ what, label }) => report({ what, label }));
  const texts = paragraphsOf(oldBody.blocks).map(({ text }) => text);
  return { differences, truncated: comparison.truncated, texts, used: oldBody.used };
}

/** Everything that differs between two Word documents, by meaning. Reads both, writes none. */
export async function compareWords(
  before: Buffer,
  after: Buffer,
  tick: Tick,
): Promise<WordDifferences> {
  return readable(async () => {
    const old = await openSide(await openWord(before, tick), tick);
    await pause();
    const now = await openSide(await openWord(after, tick), tick);
    const styles = keepDefinitions(now.styles, old.styles);
    const { used, ...found } = await compareSides(old, { ...now, styles }, tick);
    const looks = compareStyles(old.styles, now.styles, used);
    found.differences.push(...looks.map((label) => ({ what: 'look' as const, label })));
    return found;
  });
}
