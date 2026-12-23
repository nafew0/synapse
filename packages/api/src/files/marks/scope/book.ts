import path from 'path';
import JSZip from 'jszip';
import { createHash } from 'crypto';
import type { BookStyles, TextValue } from './styles';
import type { ResolveLink } from './canonical';
import type { XmlNode, Tick } from './xml';
import { childOf, childrenOf, isOn, parseXml } from './xml';
import { assertSafeZipSize } from '../../documents/zipSafety';
import { readStrings, readStyles } from './styles';
import { exactKey } from './canonical';
import { ScopeSkip } from './types';

export interface Relation {
  /** Last part of the relationship's type, such as `drawing`. */
  type: string;
  /** Part name, or the address when it leads outside the file. */
  target: string;
  external: boolean;
}

export type Relations = Map<string, Relation>;

export interface BookSheet {
  name: string;
  /** `visible`, `hidden` or `veryHidden`. */
  state: string;
  part: string;
  relations: Relations;
}

/** The parts of an `.xlsx`; each is unpacked when first asked for. */
export interface Parts {
  names: Set<string>;
  text(name: string): Promise<string | undefined>;
  bytes(name: string): Promise<Buffer | undefined>;
  relations(name: string): Promise<Relations>;
}

export interface Book {
  parts: Parts;
  /** The root of the workbook part. */
  root: XmlNode;
  part: string;
  relations: Relations;
  sheets: BookSheet[];
  styles: BookStyles;
  strings: TextValue[];
  date1904: boolean;
  /** Names of the parts with styles, strings and theme, which are compared through the cells. */
  lookParts: Array<string | undefined>;
}

const NO_RELATIONS: Relations = new Map();

const relationsPart = (part: string): string =>
  path.posix.join(path.posix.dirname(part), '_rels', `${path.posix.basename(part)}.rels`);

const resolveTarget = (part: string, target: string): string =>
  target.startsWith('/')
    ? path.posix.normalize(target).slice(1)
    : path.posix.join(path.posix.dirname(part), target);

function readRelations(xml: string, part: string, tick: Tick): Relations {
  const relations: Relations = new Map();
  for (const { attrs } of parseXml(xml, tick).children) {
    const target = attrs.get('Target') ?? '';
    const external = attrs.get('TargetMode') === 'External';
    relations.set(attrs.get('Id') ?? '', {
      type: (attrs.get('Type') ?? '').split('/').pop() ?? '',
      target: external ? target : resolveTarget(part, target),
      external,
    });
  }
  return relations;
}

/** Unpacks an Office file. `name` says what it is in an error message. */
export async function openParts(bytes: Buffer, tick: Tick, name: string): Promise<Parts> {
  await assertSafeZipSize(bytes, { name });
  const zip = await JSZip.loadAsync(bytes);
  const names = new Set(Object.keys(zip.files).filter((name) => !zip.files[name].dir));
  const text = async (name: string) => zip.file(name)?.async('string');
  return {
    names,
    text,
    bytes: async (name) => zip.file(name)?.async('nodebuffer'),
    relations: async (name) => {
      const xml = await text(relationsPart(name));
      return xml ? readRelations(xml, name, tick) : NO_RELATIONS;
    },
  };
}

export const relationOf = (relations: Relations, type: string): Relation | undefined => {
  for (const relation of relations.values()) {
    if (relation.type === type) {
      return relation;
    }
  }
  return undefined;
};

async function readSheets(root: XmlNode, relations: Relations, parts: Parts): Promise<BookSheet[]> {
  const listed = childrenOf(childOf(root, 'sheets'), 'sheet');
  const sheets = await Promise.all(
    listed.map(async ({ attrs }): Promise<BookSheet | null> => {
      const link = [...attrs].find(([name]) => /:id$/.test(name))?.[1] ?? '';
      const relation = relations.get(link);
      if (!relation || !parts.names.has(relation.target)) {
        return null;
      }
      return {
        name: attrs.get('name') ?? '',
        state: attrs.get('state') ?? 'visible',
        part: relation.target,
        relations: await parts.relations(relation.target),
      };
    }),
  );
  const found = sheets.filter((sheet): sheet is BookSheet => sheet != null);
  if (found.length !== listed.length || found.length === 0) {
    throw new Error('A sheet of the workbook has no contents');
  }
  return found;
}

async function readBookParts(bytes: Buffer, tick: Tick): Promise<Book> {
  const parts = await openParts(bytes, tick, 'spreadsheet');
  const part = relationOf(await parts.relations(''), 'officeDocument')?.target ?? 'xl/workbook.xml';
  const [xml, relations] = await Promise.all([parts.text(part), parts.relations(part)]);
  if (!xml) {
    throw new Error('The file has no workbook');
  }
  const root = parseXml(xml, tick);
  const lookParts = ['styles', 'sharedStrings', 'theme'].map(
    (type) => relationOf(relations, type)?.target,
  );
  const [stylesXml, stringsXml, themeXml] = await Promise.all(
    lookParts.map(async (name) => (name ? parts.text(name) : undefined)),
  );
  const styles = readStyles(stylesXml, themeXml, tick);
  return {
    parts,
    root,
    part,
    relations,
    styles,
    lookParts,
    strings: readStrings(stringsXml, styles.palette, tick),
    sheets: await readSheets(root, relations, parts),
    date1904: isOn(childOf(root, 'workbookPr')?.attrs.get('date1904')),
  };
}

export const isZip = (bytes: Buffer): boolean =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;

/** Opens an `.xlsx`, hidden sheets included. Throws `ScopeSkip` when it is not a readable one. */
export async function openBook(bytes: Buffer, tick: Tick): Promise<Book> {
  if (!isZip(bytes)) {
    throw new ScopeSkip('unreadable', 'Not an .xlsx file');
  }
  try {
    return await readBookParts(bytes, tick);
  } catch (error) {
    if (error instanceof ScopeSkip) {
      throw error;
    }
    throw new ScopeSkip('unreadable', (error as Error).message);
  }
}

/** Reads any part, and what it links to, as a string that is equal for equal content. */
export interface PartKeys {
  keyOf(name: string): Promise<string>;
  /** Links of a part as what they lead to, for the elements that name them by id. */
  linksOf(relations: Relations): Promise<ResolveLink>;
  /** Every part read so far. */
  seen: Set<string>;
}

const XML_PART = /\.(?:xml|rels|vml)$/i;

const digest = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('base64');

export function createPartKeys(
  { parts }: Pick<Book, 'parts'>,
  tick: Tick,
  keyOfXml: (root: XmlNode, resolve: ResolveLink) => string = exactKey,
): PartKeys {
  const known = new Map<string, Promise<string>>();
  const open = new Set<string>();
  const seen = new Set<string>();

  const linksOf: PartKeys['linksOf'] = async (relations) => {
    const targets = new Map<string, string>();
    for (const [id, { target, external }] of relations) {
      targets.set(id, external ? target : await keyOf(target));
    }
    return (id) => targets.get(id);
  };

  const readKey = async (name: string): Promise<string> => {
    const bytes = await parts.bytes(name);
    if (!bytes) {
      return 'missing';
    }
    if (!XML_PART.test(name)) {
      return digest(bytes);
    }
    const relations = await parts.relations(name);
    const links = await linksOf(relations);
    const linked = [...relations.keys()].map((id) => links(id) ?? '').sort();
    return digest(`${keyOfXml(parseXml(bytes.toString('utf8'), tick), links)}${linked.join()}`);
  };

  /** Parts can link back to each other; the inner link then adds nothing. */
  async function keyOf(name: string): Promise<string> {
    if (open.has(name)) {
      return 'loop';
    }
    seen.add(name);
    const found = known.get(name);
    if (found) {
      return found;
    }
    open.add(name);
    const key = readKey(name).finally(() => open.delete(name));
    known.set(name, key);
    return key;
  }

  return { keyOf, linksOf, seen };
}
