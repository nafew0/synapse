import type { Entry } from '../scope/settings';
import type { XmlNode } from '../scope/xml';
import type { WordSide } from './side';
import { partOf, readPart, readStory } from './side';
import { childOf, plainValue } from '../scope/xml';
import { compareEntries } from '../scope/settings';
import { attrOf } from './walk';
import { wordKey } from './key';

const STORIES: Record<string, string> = { headerReference: 'header', footerReference: 'footer' };
const STORY_TYPES: Record<string, string> = { first: 'first-page ', even: 'even-page ' };

const SECTION_NAMES: Record<string, string> = {
  pgSz: 'the page size or orientation',
  pgMar: 'the page margins',
  cols: 'the columns',
  pgNumType: 'the page numbering',
  pgBorders: 'the page borders',
};
/** Printer trays, and a grid that only East Asian text uses. */
const SECTION_PASSED = new Set(['paperSrc', 'docGrid', 'printerSettings', 'sectPrChange']);
/** Attributes that say nothing in the value given; writers differ in spelling them out. */
const SECTION_DEFAULTS: Record<string, string> = {
  'pgSz.orient': 'portrait',
  'cols.space': '720',
  'cols.num': '1',
  'cols.equalWidth': '1',
  'type.val': 'nextPage',
  'pgNumType.fmt': 'decimal',
  'vAlign.val': 'top',
  'titlePg.val': '0',
  'bidi.val': '0',
};
const SECTION_NOISE = new Set(['pgSz.code']);

/** Settings a reader or the next editor would notice; the rest is bookkeeping of the program. */
const SETTINGS: Record<string, string> = {
  trackRevisions: 'change tracking',
  documentProtection: 'the protection of the document',
  evenAndOddHeaders: 'different headers on odd and even pages',
  mirrorMargins: 'mirrored margins',
  autoHyphenation: 'hyphenation',
  defaultTabStop: 'the default tab stops',
  footnotePr: 'the footnote settings',
  endnotePr: 'the endnote settings',
};

function sectionKey(node: XmlNode): string {
  if (node.children.length > 0) {
    return wordKey(node);
  }
  if (node.name === 'titlePg' || node.name === 'bidi') {
    const isOff = /^(?:0|false|off)$/.test(attrOf(node, 'val') ?? '1');
    return isOff ? '' : node.name;
  }
  const attrs: string[] = [];
  for (const [name, raw] of node.attrs) {
    const local = `${node.name}.${name.slice(name.indexOf(':') + 1)}`;
    const value = plainValue(raw);
    if (value !== (SECTION_DEFAULTS[local] ?? '') && !SECTION_NOISE.has(local)) {
      attrs.push(`${local}=${value}`);
    }
  }
  return attrs.sort().join(' ');
}

/** Page setup, headers and footers of each section; a header a section leaves out is inherited. */
export async function sectionEntries(side: WordSide, sections: XmlNode[]): Promise<Entry[]> {
  const entries: Entry[] = [];
  const stories = new Map<string, string>();
  const read = new Map<string, string>();
  const storyOf = async (id: string): Promise<string> => {
    const name = side.relations.get(id)?.target ?? '';
    const key = read.get(name) ?? (await readStory(side, name));
    read.set(name, key);
    return key;
  };
  for (const [index, section] of sections.entries()) {
    const suffix = sections.length > 1 ? ` of section ${index + 1}` : '';
    for (const node of section.children) {
      const story = STORIES[node.name];
      if (story) {
        const type = STORY_TYPES[attrOf(node, 'type') ?? ''] ?? '';
        stories.set(`the ${type}${story}`, await storyOf(attrOf(node, 'id') ?? ''));
        continue;
      }
      if (!SECTION_PASSED.has(node.name)) {
        const label = `${SECTION_NAMES[node.name] ?? 'the page setup'}${suffix}`;
        entries.push({ what: 'setting', label, key: sectionKey(node) });
      }
    }
    for (const [label, key] of stories) {
      entries.push({ what: 'object', label: `${label}${suffix}`, key });
    }
  }
  return entries;
}

export async function settingEntries(side: WordSide): Promise<Entry[]> {
  const name = partOf(side.relations, 'settings');
  const root = name ? await readPart(side, name) : undefined;
  return Object.entries(SETTINGS).flatMap(([element, label]) => {
    const node = childOf(root, element);
    const value = attrOf(node, 'val') ?? '1';
    const isOff = node?.children.length === 0 && /^(?:0|false|off)$/.test(value);
    /** Lists only the separators; a save adds it to a file that has none. */
    const isPlain = node?.children.every((child) => child.name === element.replace('Pr', ''));
    const isNote = element === 'footnotePr' || element === 'endnotePr';
    return !node || isOff || (isNote && isPlain)
      ? []
      : [{ what: 'setting' as const, label, key: `${element} ${wordKey(node)}` }];
  });
}

/** Parts every save writes anew, or that the other comparisons cover. */
const COVERED =
  /(?:^|\/)_rels\/|^\[Content_Types\]\.xml$|^docProps\/|\.rels$|^word\/(?:document|styles|stylesWithEffects|settings|webSettings|fontTable|numbering|footnotes|endnotes|people|comments\w*|header\d*|footer\d*)\.xml$|^word\/(?:media|fonts|charts|embeddings|diagrams|drawings|theme|activeX)\//;

const PART_LABELS: Array<[RegExp, string]> = [
  [/vbaProject|vbaData/, 'the macros'],
  [/^customXml\//, 'data stored with the document'],
  [/^word\/glossary\//, 'the building blocks of the document'],
];

const themeOf = async ({ relations, keys }: WordSide): Promise<string | undefined> => {
  const name = partOf(relations, 'theme');
  return name ? keys.keyOf(name) : undefined;
};

/** The theme and the parts no paragraph leads to, compared by name. */
export async function compareParts(old: WordSide, now: WordSide): Promise<Entry[]> {
  const entries: Entry[] = [];
  const [oldTheme, newTheme] = [await themeOf(old), await themeOf(now)];
  if (oldTheme && oldTheme !== newTheme) {
    entries.push({ what: 'look', label: 'the theme fonts or colours', key: 'theme' });
  }
  for (const name of new Set([...old.file.parts.names, ...now.file.parts.names])) {
    if (COVERED.test(name)) {
      continue;
    }
    const [was, is] = [await old.keys.keyOf(name), await now.keys.keyOf(name)];
    if (was !== is) {
      const label = PART_LABELS.find(([pattern]) => pattern.test(name))?.[1] ?? name;
      entries.push({ what: 'object', label, key: label });
    }
  }
  return compareEntries([], entries);
}
