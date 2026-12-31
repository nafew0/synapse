import type { XmlNode } from '../scope/xml';
import { childOf, childrenOf, plainValue } from '../scope/xml';
import { attrOf } from './walk';
import { wordKey } from './key';

/** Formatting by name, each value in one spelling. */
type Props = Map<string, string>;

interface Style {
  name: string;
  basedOn?: string;
  run: Props;
  paragraph: Props;
  /** The parts of a table style; empty for other styles. */
  table: string;
}

export interface Styles {
  defaults: Pick<Style, 'run' | 'paragraph'>;
  byId: Map<string, Style>;
  /** The style of a paragraph that names none. */
  paragraphId?: string;
}

/** Letters that Word sizes and draws with the complex-script settings, East Asian ones, the rest. */
export type Script = 'complex' | 'asian' | 'plain';

/** A paragraph's place in a list: `ref` as written, `key` as shown. */
export interface ListLook {
  ref: string;
  key: string;
}

export interface Looks {
  paragraph(properties: XmlNode | undefined): { styleId?: string; look: string; list: ListLook };
  /** How letters of a script look in a run. */
  run(styleId: string | undefined, properties: XmlNode | undefined, script: Script): string;
  /** What shows on blank space in a run, such as an underline; empty when nothing does. */
  blank(styleId: string | undefined, properties: XmlNode | undefined): string;
}

const MAX_STYLE_DEPTH = 20;
const OFF = new Set(['0', 'false', 'off', 'none']);
const PASSED = new Set([
  'rStyle',
  'pStyle',
  'rPr',
  'sectPr',
  'numPr',
  'rPrChange',
  'pPrChange',
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'lang',
  'noProof',
  'webHidden',
  'cnfStyle',
  'divId',
]);
const TOGGLES = new Set([
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'vanish',
  'specVanish',
  'rtl',
  'cs',
  'snapToGrid',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'suppressLineNumbers',
  'suppressAutoHyphens',
  'suppressOverlap',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'contextualSpacing',
  'mirrorIndents',
]);

/** What a property means when nothing sets it, for those that do not mean `0`. */
const DEFAULTS: Record<string, string> = {
  widowControl: '1',
  snapToGrid: '1',
  kinsoku: '1',
  wordWrap: '1',
  overflowPunct: '1',
  autoSpaceDE: '1',
  autoSpaceDN: '1',
  adjustRightInd: '1',
  u: 'none',
  color: 'AUTO',
  highlight: 'none',
  shd: 'AUTO',
  vertAlign: 'baseline',
  em: 'none',
  effect: 'none',
  w: '100',
  sz: '20',
  szCs: '20',
  jc: 'left',
  textAlignment: 'auto',
  textDirection: 'lrTb',
  outlineLvl: '9',
  'spacing.line': '240/auto',
};

const SIDES: Record<string, string> = { start: 'left', end: 'right' };

/** Properties of a run that only letters of one script show. */
const SCRIPT_ONLY: Record<string, Script> = {
  bCs: 'complex',
  iCs: 'complex',
  szCs: 'complex',
  'font.cs': 'complex',
  'font.eastAsia': 'asian',
};
/** Properties that letters of the complex scripts take from their own settings instead. */
const NOT_COMPLEX = new Set(['b', 'i', 'sz', 'font.ascii', 'font.hAnsi']);
const ON_BLANKS = ['u', 'highlight', 'shd', 'strike', 'dstrike', 'bdr'];

const FONTS: Array<[slot: string, theme: string]> = [
  ['ascii', 'asciiTheme'],
  ['hAnsi', 'hAnsiTheme'],
  ['cs', 'cstheme'],
  ['eastAsia', 'eastAsiaTheme'],
];

/** A colour from the theme with its tint and shade, or the plain one. */
function colorValue(node: XmlNode, theme: 'themeColor' | 'themeFill', plain: string): string {
  const named = attrOf(node, theme);
  if (!named) {
    return (attrOf(node, plain) ?? 'auto').toUpperCase();
  }
  const prefix = theme === 'themeColor' ? 'theme' : theme;
  return [named, attrOf(node, `${prefix}Tint`), attrOf(node, `${prefix}Shade`)].join('/');
}

type ReadProp = (node: XmlNode, props: Props) => void;

const setAttrs = (node: XmlNode, props: Props, names: string[]): void => {
  for (const name of names) {
    const value = attrOf(node, name);
    if (value != null) {
      props.set(`${node.name}.${name}`, plainValue(value));
    }
  }
};

const READERS: Record<string, ReadProp> = {
  rFonts: (node, props) => {
    for (const [slot, theme] of FONTS) {
      const named = attrOf(node, theme);
      const value = named ? `theme ${named}` : attrOf(node, slot);
      if (value) {
        props.set(`font.${slot}`, value);
      }
    }
  },
  color: (node, props) => props.set('color', colorValue(node, 'themeColor', 'val')),
  shd: (node, props) => {
    const pattern = attrOf(node, 'val') ?? 'clear';
    const fill = colorValue(node, 'themeFill', 'fill');
    const plain = pattern === 'clear' || pattern === 'nil';
    props.set(
      'shd',
      plain ? fill : `${fill}/${pattern}/${colorValue(node, 'themeColor', 'color')}`,
    );
  },
  u: (node, props) => {
    const value = attrOf(node, 'val') ?? 'none';
    const color = colorValue(node, 'themeColor', 'color');
    props.set('u', value === 'none' || color === 'AUTO' ? value : `${value}/${color}`);
  },
  jc: (node, props) => {
    const side = attrOf(node, 'val') ?? 'left';
    props.set('jc', SIDES[side] ?? side);
  },
  ind: (node, props) => {
    for (const [name, value] of node.attrs) {
      const side = name.slice(name.indexOf(':') + 1);
      if (side !== 'hanging' && side !== 'firstLine') {
        const shown = side.replace(/^start/, 'left').replace(/^end/, 'right');
        props.set(`ind.${shown}`, plainValue(value));
      }
    }
    const hanging = attrOf(node, 'hanging');
    const first = hanging == null ? attrOf(node, 'firstLine') : `-${hanging}`;
    if (first != null) {
      props.set('ind.first', String(Number(first) || 0));
    }
  },
  spacing: (node, props) => {
    const own = attrOf(node, 'val');
    if (own != null) {
      props.set('spacing', plainValue(own));
    }
    setAttrs(node, props, [
      'before',
      'after',
      'beforeLines',
      'afterLines',
      'beforeAutospacing',
      'afterAutospacing',
    ]);
    const line = attrOf(node, 'line');
    if (line != null) {
      props.set('spacing.line', `${plainValue(line)}/${attrOf(node, 'lineRule') ?? 'auto'}`);
    }
  },
};

const SINGLE_VALUE = new Set(['sz', 'szCs', 'highlight', 'vertAlign', 'position', 'w', 'kern']);

function readProps(properties: XmlNode | undefined): Props {
  const props: Props = new Map();
  for (const node of properties?.children ?? []) {
    if (PASSED.has(node.name)) {
      continue;
    }
    if (TOGGLES.has(node.name)) {
      props.set(node.name, OFF.has(attrOf(node, 'val') ?? '1') ? '0' : '1');
      continue;
    }
    const read = READERS[node.name];
    if (read) {
      read(node, props);
      continue;
    }
    const value = attrOf(node, 'val');
    const isPlain = SINGLE_VALUE.has(node.name) || node.name in DEFAULTS;
    props.set(node.name, isPlain ? plainValue(value ?? '') : wordKey(node));
  }
  const list = childOf(properties, 'numPr');
  for (const name of ['numId', 'ilvl']) {
    const value = attrOf(childOf(list, name), 'val');
    if (value != null) {
      props.set(`list.${name}`, plainValue(value));
    }
  }
  return props;
}

const readTable = (style: XmlNode): string =>
  ['tblPr', 'trPr', 'tcPr', 'tblStylePr']
    .flatMap((name) => childrenOf(style, name))
    .map((node) => wordKey(node))
    .join('');

const NO_STYLES: Styles = {
  defaults: { run: new Map(), paragraph: new Map() },
  byId: new Map(),
};

export function readStyles(root: XmlNode | undefined): Styles {
  if (!root) {
    return NO_STYLES;
  }
  const defaults = childOf(root, 'docDefaults');
  const styles: Styles = {
    defaults: {
      run: readProps(childOf(childOf(defaults, 'rPrDefault'), 'rPr')),
      paragraph: readProps(childOf(childOf(defaults, 'pPrDefault'), 'pPr')),
    },
    byId: new Map(),
  };
  for (const node of childrenOf(root, 'style')) {
    const id = attrOf(node, 'styleId') ?? '';
    const type = attrOf(node, 'type');
    styles.byId.set(id, {
      name: attrOf(childOf(node, 'name'), 'val') ?? id,
      basedOn: attrOf(childOf(node, 'basedOn'), 'val'),
      run: readProps(childOf(node, 'rPr')),
      paragraph: readProps(childOf(node, 'pPr')),
      table: type === 'table' ? readTable(node) : '',
    });
    const isDefault = !OFF.has(attrOf(node, 'default') ?? '0');
    if (type === 'paragraph' && isDefault) {
      styles.paragraphId = id;
    }
  }
  return styles;
}

/**
 * The new file's styles with the old file's definition wherever both have the style, so a changed
 * style is reported once and not again for every paragraph that uses it.
 */
export function keepDefinitions(now: Styles, old: Styles): Styles {
  const byId = new Map(now.byId);
  for (const [id, style] of old.byId) {
    const current = byId.get(id);
    if (!current || current.name === style.name) {
      byId.set(id, style);
    }
  }
  return { ...now, defaults: old.defaults, byId };
}

/** A style and those it is based on, base first. */
function chainOf({ byId }: Styles, id: string | undefined): Style[] {
  const chain: Style[] = [];
  let style = id == null ? undefined : byId.get(id);
  while (style && chain.length < MAX_STYLE_DEPTH) {
    chain.unshift(style);
    style = style.basedOn == null ? undefined : byId.get(style.basedOn);
  }
  return chain;
}

const merge = (layers: Props[]): Props => new Map(layers.flatMap((layer) => [...layer]));

const isShown = (name: string, value: string): boolean => value !== (DEFAULTS[name] ?? '0');

const toKey = (props: Props, isWanted: (name: string) => boolean = () => true): string =>
  [...props]
    .filter(([name, value]) => isWanted(name) && isShown(name, value))
    .map(([name, value]) => `${name}=${value}`)
    .sort()
    .join(';');

const wantedFor =
  (script: Script) =>
  (name: string): boolean => {
    const only = SCRIPT_ONLY[name];
    return only ? only === script : script !== 'complex' || !NOT_COMPLEX.has(name);
  };

export type LevelKey = (numId: string, level: string) => string;

/** Resolves formatting through the styles, so that two ways to say one look give one key. */
export function createLooks(styles: Styles, levelKey: LevelKey): Looks {
  const resolved = new Map<string, Props>();
  const keys = new Map<string, string>();

  const resolveRun = (styleId: string | undefined, properties: XmlNode | undefined) => {
    const characterId = attrOf(childOf(properties, 'rStyle'), 'val');
    const direct = readProps(properties);
    const id = JSON.stringify([styleId, characterId, [...direct]]);
    const known = resolved.get(id);
    const props =
      known ??
      merge([
        styles.defaults.run,
        ...chainOf(styles, styleId).map(({ run }) => run),
        ...chainOf(styles, characterId).map(({ run }) => run),
        direct,
      ]);
    resolved.set(id, props);
    return { id, props };
  };

  const keyed = (id: string, make: () => string): string => {
    const key = keys.get(id) ?? make();
    keys.set(id, key);
    return key;
  };

  return {
    paragraph(properties) {
      const styleId = attrOf(childOf(properties, 'pStyle'), 'val') ?? styles.paragraphId;
      const props = merge([
        styles.defaults.paragraph,
        ...chainOf(styles, styleId).map(({ paragraph }) => paragraph),
        readProps(properties),
      ]);
      const numId = props.get('list.numId') ?? '0';
      const level = props.get('list.ilvl') ?? '0';
      props.delete('list.numId');
      props.delete('list.ilvl');
      const name = styles.byId.get(styleId ?? '')?.name ?? styleId ?? '';
      return {
        styleId,
        look: `${name.toLowerCase()}|${toKey(props)}`,
        list: {
          ref: numId === '0' ? '' : `${numId}/${level}`,
          key: numId === '0' ? '' : levelKey(numId, level),
        },
      };
    },
    run(styleId, properties, script) {
      const { id, props } = resolveRun(styleId, properties);
      return keyed(`${script}${id}`, () => toKey(props, wantedFor(script)));
    },
    blank(styleId, properties) {
      const { id, props } = resolveRun(styleId, properties);
      return keyed(`blank${id}`, () => toKey(props, (name) => ON_BLANKS.includes(name)));
    },
  };
}

const plainKey = (props: Props): string => JSON.stringify([...props].sort());

/** Everything a style amounts to with the styles it is based on. */
function fullKey(styles: Styles, id: string): string {
  const chain = chainOf(styles, id);
  const run = merge([styles.defaults.run, ...chain.map((style) => style.run)]);
  const paragraph = merge([styles.defaults.paragraph, ...chain.map((style) => style.paragraph)]);
  return `${toKey(run)}|${toKey(paragraph)}`;
}

/** What changed in the style definitions themselves, in words. */
export function compareStyles(old: Styles, now: Styles, used: ReadonlySet<string>): string[] {
  const labels: string[] = [];
  const defaultsOf = ({ defaults }: Styles) =>
    `${toKey(defaults.run)}|${toKey(defaults.paragraph)}`;
  if (defaultsOf(old) !== defaultsOf(now)) {
    labels.push('the default text style');
  }
  for (const [id, style] of old.byId) {
    const current = now.byId.get(id);
    if (!current) {
      if (used.has(id)) {
        labels.push(`the style “${style.name}” (removed)`);
      }
      continue;
    }
    const isOwn =
      plainKey(style.run) !== plainKey(current.run) ||
      plainKey(style.paragraph) !== plainKey(current.paragraph) ||
      style.basedOn !== current.basedOn;
    const isReal = isOwn && fullKey(old, id) !== fullKey(now, id);
    if (isReal || style.table !== current.table) {
      labels.push(`the style “${style.name}”`);
    }
  }
  return labels;
}

/** Looks up what a list level shows, such as `1.` or a bullet, and its indent. */
export function readNumbering(root: XmlNode | undefined): LevelKey {
  const levelsOf = (node: XmlNode): Map<string, string> =>
    new Map(childrenOf(node, 'lvl').map((level) => [attrOf(level, 'ilvl') ?? '0', wordKey(level)]));
  const definitions = new Map(
    childrenOf(root, 'abstractNum').map((node) => [
      attrOf(node, 'abstractNumId') ?? '',
      { levels: levelsOf(node), link: attrOf(childOf(node, 'numStyleLink'), 'val') ?? '' },
    ]),
  );
  const lists = new Map(
    childrenOf(root, 'num').map((node) => [attrOf(node, 'numId') ?? '', node] as const),
  );
  return (numId, level) => {
    const list = lists.get(numId);
    const definition = definitions.get(attrOf(childOf(list, 'abstractNumId'), 'val') ?? '');
    const override = childrenOf(list, 'lvlOverride').find(
      (node) => (attrOf(node, 'ilvl') ?? '0') === level,
    );
    const shown = definition?.levels.get(level) ?? definition?.link ?? 'missing';
    return `${shown}${override ? wordKey(override) : ''}`;
  };
}
