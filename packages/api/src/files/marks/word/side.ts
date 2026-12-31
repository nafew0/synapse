import type { PartKeys, Relations } from '../scope/book';
import type { Tick, XmlNode } from '../scope/xml';
import type { Block, BlockReader } from './read';
import type { LevelKey, Styles } from './look';
import type { WordFile } from './open';
import { createLooks, readNumbering, readStyles } from './look';
import { createBlockReader, blocksKey } from './read';
import { DOCUMENT_PART, eachBodyNode } from './open';
import { createPartKeys } from '../scope/book';
import { parseXml } from '../scope/xml';
import { attrOf } from './walk';
import { wordKey } from './key';

/** One of the two files, with what its text is read with. */
export interface WordSide {
  file: WordFile;
  relations: Relations;
  styles: Styles;
  levelKey: LevelKey;
  keys: PartKeys;
  tick: Tick;
}

export interface WordBody {
  blocks: Block[];
  sections: XmlNode[];
  /** Styles the body uses. */
  used: Set<string>;
}

/** Links that lead to parts compared on their own, so their content is not part of a paragraph. */
const OWN_PARTS = new Set([
  'styles',
  'stylesWithEffects',
  'settings',
  'webSettings',
  'fontTable',
  'theme',
  'numbering',
  'header',
  'footer',
  'footnotes',
  'endnotes',
  'comments',
  'commentsExtended',
  'commentsIds',
  'commentsExtensible',
  'people',
  'customXml',
  'glossaryDocument',
]);

export async function readPart(side: WordSide, name: string): Promise<XmlNode | undefined> {
  const xml = await side.file.parts.text(name);
  return xml ? parseXml(xml, side.tick) : undefined;
}

/** The part a kind of relationship of the document leads to. */
export function partOf(relations: Relations, type: string): string | undefined {
  for (const relation of relations.values()) {
    if (relation.type === type && !relation.external) {
      return relation.target;
    }
  }
  return undefined;
}

export async function openSide(file: WordFile, tick: Tick): Promise<WordSide> {
  const relations = await file.parts.relations(DOCUMENT_PART);
  const read = async (type: string): Promise<XmlNode | undefined> => {
    const name = partOf(relations, type);
    const xml = name ? await file.parts.text(name) : undefined;
    return xml ? parseXml(xml, tick) : undefined;
  };
  return {
    file,
    relations,
    tick,
    styles: readStyles(await read('styles')),
    levelKey: readNumbering(await read('numbering')),
    keys: createPartKeys(file, tick, wordKey),
  };
}

/** Starts reading a part's paragraphs, its links resolved to what they lead to. */
async function createReader(side: WordSide, relations: Relations): Promise<BlockReader> {
  const own = new Map([...relations].filter(([, { type }]) => !OWN_PARTS.has(type)));
  const resolve = await side.keys.linksOf(own);
  return createBlockReader({
    resolve,
    tick: side.tick,
    looks: createLooks(side.styles, side.levelKey),
  });
}

export async function readBody(side: WordSide): Promise<WordBody> {
  const reader = await createReader(side, side.relations);
  const blocks: Block[] = [];
  const last: XmlNode[] = [];
  eachBodyNode(
    side.file.xml,
    (node) => {
      if (node.name === 'sectPr') {
        last.push(node);
        return;
      }
      blocks.push(...reader.read(node));
    },
    side.tick,
  );
  return { blocks, sections: [...reader.sections, ...last], used: reader.styles };
}

const isEmpty = (block: Block): boolean =>
  block.kind === 'paragraph' && !block.text && block.objects.length === 0 && !block.blanks;

/** A header or footer by meaning; one that shows nothing counts as none. */
export async function readStory(side: WordSide, name: string): Promise<string> {
  const root = await readPart(side, name);
  if (!root) {
    return '';
  }
  const reader = await createReader(side, await side.file.parts.relations(name));
  const blocks = reader.read(root);
  return blocks.every(isEmpty) ? '' : blocksKey(blocks);
}

const NOTE_PARTS = ['footnote', 'endnote', 'comment'];

/** Footnotes, endnotes and comments by `footnote 2`, each by meaning. */
export async function readNotes(side: WordSide): Promise<Map<string, string>> {
  const notes = new Map<string, string>();
  for (const kind of NOTE_PARTS) {
    const name = partOf(side.relations, `${kind}s`);
    const root = name ? await readPart(side, name) : undefined;
    if (!name || !root) {
      continue;
    }
    const relations = await side.file.parts.relations(name);
    for (const note of root.children) {
      const reader = await createReader(side, relations);
      notes.set(`${kind} ${attrOf(note, 'id') ?? ''}`, blocksKey(reader.read(note)));
    }
  }
  return notes;
}
