import { normalizeMarkText } from 'librechat-data-provider';
import type { ListLook, Looks, Script } from './look';
import type { ResolveLink } from '../scope/canonical';
import type { Tick, XmlNode } from '../scope/xml';
import type { TextPlace } from './walk';
import { attrOf, eachNearest, walkText } from './walk';
import { childOf } from '../scope/xml';
import { wordKey } from './key';

/** Something in a paragraph that is not its text: a picture, an equation, a page break. */
export interface DocObject {
  /** In words, such as `a picture`. */
  label: string;
  key: string;
}

export interface Paragraph {
  kind: 'paragraph';
  /** Position among the paragraphs of its part, from 1. */
  number: number;
  text: string;
  /** Which one, from 1, among the paragraphs with the same text. */
  occurrence: number;
  styleId?: string;
  look: string;
  list: ListLook;
  /** Letters of one look each, in order; how the file splits them into runs does not count. */
  runs: Array<[look: string, letters: number]>;
  /** Blank space that shows, such as an underlined gap. */
  blanks: string;
  objects: DocObject[];
  /** What tracked changes in it added and deleted. */
  tracked: string;
  /** Footnotes, endnotes and comments it refers to, as `footnote 2`. */
  notes: string[];
}

export interface Cell {
  look: string;
  blocks: Block[];
}

export interface Row {
  look: string;
  cells: Cell[];
}

export interface Table {
  kind: 'table';
  /** Position among the tables of its part, from 1. */
  number: number;
  look: string;
  rows: Row[];
}

export type Block = Paragraph | Table;

export interface BlockReader {
  /** The paragraphs and tables under a node, or the node itself when it is one. */
  read(node: XmlNode): Block[];
  /** The `w:sectPr` elements read so far, in order. */
  sections: XmlNode[];
  /** Styles that paragraphs, runs and tables name. */
  styles: Set<string>;
}

const BLOCKS: ReadonlySet<string> = new Set(['p', 'tbl']);
const ROWS: ReadonlySet<string> = new Set(['tr']);
const CELLS: ReadonlySet<string> = new Set(['tc']);

const COMPLEX = '\\u0590-\\u08ff\\u0900-\\u0dff\\u0e00-\\u109f\\u1780-\\u17ff';
const ASIAN = '\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af';
const LETTERS = new RegExp(`([${COMPLEX}]+)|([${ASIAN}]+)|[^\\s${COMPLEX}${ASIAN}]+`, 'g');
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

const NOTES: Record<string, string> = {
  footnoteReference: 'footnote',
  endnoteReference: 'endnote',
  commentReference: 'comment',
};

const has = (node: XmlNode, name: string): boolean =>
  node.children.some((child) => child.name === name || has(child, name));

function drawnLabel(node: XmlNode): string {
  if (node.name === 'object') {
    return 'an embedded object';
  }
  if (has(node, 'txbxContent')) {
    return 'a text box';
  }
  if (has(node, 'pic') || has(node, 'imagedata')) {
    return 'a picture';
  }
  return has(node, 'chart') ? 'a chart' : 'a drawing';
}

/** Collects a paragraph's runs; pieces that look the same join, however the file splits them. */
function createRunCollector(styleId: string | undefined, looks: Looks, styles: Set<string>) {
  const runs: Paragraph['runs'] = [];
  const blanks = new Map<string, number>();
  const add = (look: string, letters: number): void => {
    const last = runs[runs.length - 1];
    if (last?.[0] === look) {
      last[1] += letters;
      return;
    }
    runs.push([look, letters]);
  };
  return {
    runs,
    blanksKey: () =>
      [...blanks]
        .map(([look, count]) => `${look}×${count}`)
        .sort()
        .join(','),
    add(value: string, { run, link }: TextPlace, target: string): void {
      if (!run) {
        return;
      }
      const properties = childOf(run, 'rPr');
      const characterId = attrOf(childOf(properties, 'rStyle'), 'val');
      if (characterId) {
        styles.add(characterId);
      }
      const text = value.normalize('NFD').replace(INVISIBLE, '');
      let letters = 0;
      for (const [piece, complex, asian] of text.matchAll(LETTERS)) {
        let script: Script = 'plain';
        if (complex) {
          script = 'complex';
        } else if (asian) {
          script = 'asian';
        }
        letters += piece.length;
        add(`${looks.run(styleId, properties, script)}${link ? `→${target}` : ''}`, piece.length);
      }
      const blank = text.length > letters ? looks.blank(styleId, properties) : '';
      if (blank) {
        blanks.set(blank, (blanks.get(blank) ?? 0) + text.length - letters);
      }
    },
  };
}

export interface BlockReaderOptions {
  looks: Looks;
  /** What a relationship of this part leads to. */
  resolve: ResolveLink;
  tick: Tick;
}

/** Reads the paragraphs and tables of one part by meaning, numbering them as it goes. */
export function createBlockReader({ looks, resolve, tick }: BlockReaderOptions): BlockReader {
  const sections: XmlNode[] = [];
  const styles = new Set<string>();
  const occurrences = new Map<string, number>();
  let paragraphs = 0;
  let tables = 0;

  const boxKey = (box: XmlNode): string => {
    const reader = createBlockReader({ looks, resolve, tick });
    return blocksKey(reader.read(box));
  };

  const linkTarget = (link: XmlNode | undefined): string => {
    if (!link) {
      return '';
    }
    const id = attrOf(link, 'id');
    return `${(id && resolve(id)) ?? ''}#${attrOf(link, 'anchor') ?? ''}`;
  };

  const readParagraph = (node: XmlNode): Paragraph => {
    tick();
    const number = ++paragraphs;
    const properties = childOf(node, 'pPr');
    const section = childOf(properties, 'sectPr');
    if (section) {
      sections.push(section);
    }
    const { styleId, look, list } = looks.paragraph(properties);
    if (styleId) {
      styles.add(styleId);
    }
    const collector = createRunCollector(styleId, looks, styles);
    const objects: DocObject[] = [];
    const notes: string[] = [];
    let raw = '';
    let codes = '';
    let tracked = '';
    walkText(node, {
      text: (value, place) => {
        raw += value;
        collector.add(value, place, linkTarget(place.link));
      },
      drawn: (drawn) => {
        if (drawn.name !== 'Fallback') {
          objects.push({ label: drawnLabel(drawn), key: wordKey(drawn, resolve, boxKey) });
        }
      },
      deleted: (deleted) => {
        tracked += `-${wordTexts(deleted)}`;
      },
      element: (element) => {
        const note = NOTES[element.name];
        if (note) {
          notes.push(`${note} ${attrOf(element, 'id') ?? ''}`);
        } else if (element.name === 'ins' || element.name === 'moveTo') {
          tracked += `+${wordTexts(element)}`;
        } else if (element.name === 'instrText') {
          codes += element.text;
        } else if (element.name === 'fldSimple') {
          codes += attrOf(element, 'instr') ?? '';
        } else if (element.name === 'oMath' || element.name === 'oMathPara') {
          objects.push({ label: 'an equation', key: wordKey(element) });
        } else if (element.name === 'br' && /page|column/.test(attrOf(element, 'type') ?? '')) {
          objects.push({ label: 'a page break', key: attrOf(element, 'type') ?? '' });
        }
      },
    });
    if (codes.trim()) {
      objects.push({ label: 'a field', key: codes.replace(/\s+/g, ' ').trim() });
    }
    const text = normalizeMarkText(raw);
    const occurrence = (occurrences.get(text) ?? 0) + 1;
    occurrences.set(text, occurrence);
    return {
      kind: 'paragraph',
      number,
      text,
      occurrence,
      styleId,
      look,
      list,
      objects,
      notes,
      tracked,
      runs: collector.runs,
      blanks: collector.blanksKey(),
    };
  };

  const propertiesKey = (node: XmlNode, names: string[]): string =>
    names
      .map((name) => childOf(node, name))
      .map((found) => (found ? wordKey(found) : ''))
      .join('');

  const readTable = (node: XmlNode): Table => {
    const table: Table = {
      kind: 'table',
      number: ++tables,
      look: propertiesKey(node, ['tblPr', 'tblGrid']),
      rows: [],
    };
    const style = attrOf(childOf(childOf(node, 'tblPr'), 'tblStyle'), 'val');
    if (style) {
      styles.add(style);
    }
    eachNearest(node, ROWS, (rowNode) => {
      const row: Row = { look: propertiesKey(rowNode, ['tblPrEx', 'trPr']), cells: [] };
      table.rows.push(row);
      eachNearest(rowNode, CELLS, (cell) => {
        row.cells.push({ look: propertiesKey(cell, ['tcPr']), blocks: readUnder(cell) });
      });
    });
    return table;
  };

  const readOne = (node: XmlNode): Block =>
    node.name === 'p' ? readParagraph(node) : readTable(node);

  const readUnder = (node: XmlNode): Block[] => {
    const blocks: Block[] = [];
    eachNearest(node, BLOCKS, (found) => blocks.push(readOne(found)));
    return blocks;
  };

  return {
    sections,
    styles,
    read: (node) => (BLOCKS.has(node.name) ? [readOne(node)] : readUnder(node)),
  };
}

/** All text under a node, deleted text included. */
const wordTexts = (node: XmlNode): string =>
  node.name === 't' || node.name === 'delText' ? node.text : node.children.map(wordTexts).join('');

/** The paragraphs of blocks in order, those in tables included. */
export function paragraphsOf(blocks: Block[]): Paragraph[] {
  return blocks.flatMap((block) =>
    block.kind === 'paragraph' ? [block] : block.rows.flatMap(rowParagraphs),
  );
}

export const rowParagraphs = ({ cells }: Row): Paragraph[] =>
  cells.flatMap(({ blocks }) => paragraphsOf(blocks));

const blockKey = (block: Block): string => {
  if (block.kind === 'table') {
    const rows = block.rows.map(({ look, cells }) => [
      look,
      cells.map((cell) => [cell.look, blocksKey(cell.blocks)]),
    ]);
    return JSON.stringify([block.look, rows]);
  }
  const { text, look, list, runs, blanks, objects } = block;
  return JSON.stringify([text, look, list.key, runs, blanks, objects]);
};

/** Text and formatting of whole blocks, for parts that are only compared as a whole. */
export const blocksKey = (blocks: Block[]): string => blocks.map(blockKey).join('\n');
