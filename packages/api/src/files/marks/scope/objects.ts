import type { Book, BookSheet, PartKeys, Relation } from './book';
import type { Tick, XmlNode } from './xml';
import type { Entry } from './settings';
import { childOf, childrenOf, parseXml } from './xml';
import { exactKey, settingKey } from './canonical';
import { relationOf } from './book';
import { readRange } from './ranges';

/** Links of a sheet that are read with its settings, or that carry nothing a user made. */
const PASSED = new Set(['hyperlink', 'printerSettings', 'vmlDrawing', 'image']);

const LINKED: Record<string, string> = {
  pivotTable: 'a pivot table',
  slicer: 'a slicer',
  timeline: 'a timeline',
  oleObject: 'an embedded object',
  package: 'an embedded object',
  ctrlProp: 'a form control',
  control: 'a form control',
};

const DRAWN: Array<[element: string, label: string]> = [
  ['graphicFrame', 'a chart'],
  ['pic', 'a picture'],
  ['sp', 'a shape or text box'],
  ['grpSp', 'a group of shapes'],
  ['cxnSp', 'a line'],
];

interface ReadContext {
  book: Book;
  keys: PartKeys;
  tick: Tick;
}

async function readPart(name: string, { book, keys, tick }: ReadContext) {
  keys.seen.add(name);
  const xml = await book.parts.text(name);
  const links = await keys.linksOf(await book.parts.relations(name));
  return { root: xml ? parseXml(xml, tick) : undefined, links };
}

const drawnLabel = (anchor: XmlNode): string =>
  DRAWN.find(([element]) => childOf(anchor, element))?.[1] ?? 'a drawing';

type ReadObjects = (part: string, sheet: string, context: ReadContext) => Promise<Entry[]>;

const readDrawing: ReadObjects = async (part, sheet, context) => {
  const { root, links } = await readPart(part, context);
  return (root?.children ?? []).map((anchor) => ({
    what: 'object',
    label: `${drawnLabel(anchor)} on ${sheet}`,
    key: exactKey(anchor, links),
  }));
};

const readTable: ReadObjects = async (part, sheet, context) => {
  const { root, links } = await readPart(part, context);
  if (!root) {
    return [];
  }
  const bounds = readRange(root.attrs.get('ref') ?? '');
  const settings = { palette: context.book.styles.palette, dxfs: [], resolve: links };
  return [
    {
      what: 'setting',
      label: `the table “${root.attrs.get('displayName') ?? ''}” on ${sheet}`,
      key: settingKey(root, settings, 'id'),
      ...(bounds && { bounds: [bounds] }),
    },
  ];
};

const fullText = (node: XmlNode): string =>
  node.name === 't' ? node.text : node.children.map(fullText).join('');

const readComments: ReadObjects = async (part, sheet, context) => {
  const { root } = await readPart(part, context);
  const comments = childrenOf(childOf(root, 'commentList'), 'comment');
  return comments.map((comment) => {
    const bounds = readRange(comment.attrs.get('ref') ?? '');
    return {
      what: 'object',
      label: `a comment on ${sheet}`,
      key: `${comment.attrs.get('ref')}:${fullText(comment).replace(/\s+/g, ' ')}`,
      ...(bounds && { bounds: [bounds] }),
    };
  });
};

const READERS: Record<string, ReadObjects> = {
  drawing: readDrawing,
  table: readTable,
  comments: readComments,
};

async function readRelation(
  { type, target, external }: Relation,
  sheet: string,
  context: ReadContext,
): Promise<Entry[]> {
  if (external || PASSED.has(type)) {
    return [];
  }
  const read = READERS[type];
  if (read) {
    return read(target, sheet, context);
  }
  const key = await context.keys.keyOf(target);
  return [{ what: 'object', label: `${LINKED[type] ?? 'an attached part'} on ${sheet}`, key }];
}

/** Charts, pictures, tables, comments and other things that sit on a sheet beside its cells. */
export async function objectEntries(
  { relations }: BookSheet,
  sheet: string,
  context: ReadContext,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const relation of relations.values()) {
    entries.push(...(await readRelation(relation, sheet, context)));
  }
  return entries;
}

/** Parts every save writes anew, or that the other comparisons cover. */
const COVERED =
  /(?:^|\/)_rels\/|^\[Content_Types\]\.xml$|^docProps\/|\/(?:calcChain|sharedStrings|styles)\.xml$|\/printerSettings\/|\/persons\//;

const PART_LABELS: Array<[RegExp, string]> = [
  [/vbaProject/, 'the macros'],
  [/externalLinks\//, 'a link to another workbook'],
  [/connections\.xml$/, 'a data connection'],
  [/charts?\//, 'a chart'],
  [/media\//, 'a picture'],
];

const partLabel = (name: string): string =>
  PART_LABELS.find(([pattern]) => pattern.test(name))?.[1] ?? name;

async function readTheme({ book, keys }: ReadContext): Promise<string | undefined> {
  const theme = relationOf(book.relations, 'theme')?.target;
  return theme && book.parts.names.has(theme) ? keys.keyOf(theme) : undefined;
}

/** Parts no sheet led to, compared by name. Call it after every sheet has been read. */
export async function compareParts(before: ReadContext, after: ReadContext): Promise<Entry[]> {
  const entries: Entry[] = [];
  const [oldTheme, newTheme] = [await readTheme(before), await readTheme(after)];
  /** openpyxl adds a theme to a workbook that has none. */
  if (oldTheme && oldTheme !== newTheme) {
    entries.push({ what: 'setting', label: 'the theme', key: 'theme' });
  }
  const read = new Set(
    [before, after].flatMap(({ book, keys }) => [
      ...keys.seen,
      ...book.lookParts,
      ...book.sheets.map(({ part }) => part),
      book.part,
    ]),
  );
  for (const name of new Set([...before.book.parts.names, ...after.book.parts.names])) {
    if (read.has(name) || COVERED.test(name)) {
      continue;
    }
    const [was, is] = [await before.keys.keyOf(name), await after.keys.keyOf(name)];
    if (was !== is) {
      entries.push({ what: 'object', label: partLabel(name), key: name });
    }
  }
  return entries;
}
