import type { SheetColor } from '../../documents/grid/colors';
import type { XmlNode } from './xml';
import { resolveColor } from '../../documents/grid/colors';
import { isOn, plainValue } from './xml';
import { formatKey } from './formats';

/** Attributes a save may add, renumber or drop without changing anything a user could notice. */
const NOISE = new Set([
  'count',
  'uniqueCount',
  'xWindow',
  'yWindow',
  'horizontalDpi',
  'verticalDpi',
]);
const NOISE_PREFIX = /^(?:xmlns|xr\d*|mc|x14ac|xml)(?::|$)/;

const PROTECTED_ACTIONS = [
  'formatCells',
  'formatColumns',
  'formatRows',
  'insertColumns',
  'insertRows',
  'insertHyperlinks',
  'deleteColumns',
  'deleteRows',
  'sort',
  'autoFilter',
  'pivotTables',
];

/** What an attribute means when it is left out, for those that do not mean `0`. */
const DEFAULTS: Record<string, Record<string, string>> = {
  outlinePr: { summaryBelow: '1', summaryRight: '1' },
  sheetView: {
    showGridLines: '1',
    showRowColHeaders: '1',
    showZeros: '1',
    showOutlineSymbols: '1',
    defaultGridColor: '1',
    showRuler: '1',
    showWhiteSpace: '1',
    colorId: '64',
    view: 'normal',
  },
  pane: { state: 'split', activePane: 'topLeft' },
  sheetProtection: Object.fromEntries(PROTECTED_ACTIONS.map((action) => [action, '1'])),
  dataValidation: { type: 'none', errorStyle: 'stop', imeMode: 'noControl', operator: 'between' },
  cfRule: { aboveAverage: '1' },
  iconSet: { showValue: '1', iconSet: '3TrafficLights1' },
  dataBar: { showValue: '1', minLength: '10', maxLength: '90' },
  cfvo: { gte: '1' },
  table: { headerRowCount: '1', totalsRowShown: '1' },
  tableColumn: { totalsRowFunction: 'none' },
  filterColumn: { showButton: '1' },
  patternFill: { patternType: 'solid' },
  pageSetup: {
    paperSize: '1',
    scale: '100',
    firstPageNumber: '1',
    fitToWidth: '1',
    fitToHeight: '1',
    pageOrder: 'downThenOver',
    orientation: 'portrait',
    cellComments: 'none',
    errors: 'displayed',
    copies: '1',
    usePrinterDefaults: '1',
  },
  printOptions: { gridLinesSet: '1' },
  headerFooter: { scaleWithDoc: '1', alignWithMargins: '1' },
};

const COLOR_NAME = /color$/i;
const COLOR_ATTRS = ['rgb', 'theme', 'indexed', 'auto'];
const TOGGLES = new Set(['b', 'i', 'strike', 'outline', 'shadow', 'condense', 'extend']);

export function colorOf(node: XmlNode | undefined, palette: string[]): string | null {
  if (!node || isOn(node.attrs.get('auto'))) {
    return null;
  }
  const theme = node.attrs.get('theme');
  const indexed = node.attrs.get('indexed');
  const color: SheetColor = {
    argb: node.attrs.get('rgb'),
    theme: theme == null ? undefined : Number(theme),
    indexed: indexed == null ? undefined : Number(indexed),
    tint: Number(node.attrs.get('tint') ?? 0),
  };
  return resolveColor(color, palette);
}

/** Reads a relationship id as what it points at; undefined for any other attribute. */
export type ResolveLink = (value: string) => string | undefined;

/** Numbers and names programs give to drawn objects; two saves of one drawing differ in them. */
const isObjectName = (node: XmlNode, name: string): boolean =>
  node.name === 'cNvPr' && (name === 'id' || name === 'name');

const linkedValue = (name: string, value: string, resolve: ResolveLink): string | undefined =>
  name.includes(':') && !NOISE_PREFIX.test(name) ? resolve(value) : undefined;

/** Any XML by content: attribute order, prefixes and relationship numbering do not count. */
export function exactKey(node: XmlNode, resolve: ResolveLink): string {
  const attrs: string[] = [];
  for (const [name, value] of node.attrs) {
    if (!NOISE_PREFIX.test(name) && !isObjectName(node, name)) {
      attrs.push(`${name}=${linkedValue(name, value, resolve) ?? plainValue(value)}`);
    }
  }
  const children = node.children.map((child) => exactKey(child, resolve)).join('');
  return `<${node.name} ${attrs.sort().join(' ')}>${node.text.trim()}${children}</>`;
}

export interface SettingContext {
  palette: string[];
  /** The look a conditional format applies, by its number in the styles. */
  dxfs: string[];
  resolve: ResolveLink;
}

function settingAttrs(node: XmlNode, { dxfs, resolve }: SettingContext, skip?: string): string[] {
  const defaults = DEFAULTS[node.name];
  const attrs: string[] = [];
  for (const [name, raw] of node.attrs) {
    if (NOISE.has(name) || NOISE_PREFIX.test(name) || name === skip) {
      continue;
    }
    if (name === 'dxfId') {
      attrs.push(`dxf=${dxfs[Number(raw)] ?? ''}`);
      continue;
    }
    const value = linkedValue(name, raw, resolve) ?? plainValue(raw);
    if (value !== '' && value !== (defaults?.[name] ?? '0')) {
      attrs.push(`${name}=${value}`);
    }
  }
  return attrs.sort();
}

/**
 * A sheet setting or a conditional look by meaning: colours as shown, looks instead of their
 * numbers, and values that equal the default left out, because writers differ in spelling those
 * out. Empty when the element says nothing.
 */
export function settingKey(node: XmlNode, context: SettingContext, skip?: string): string {
  if (TOGGLES.has(node.name)) {
    return `(${node.name}=${isOn(node.attrs.get('val'), true) ? 1 : 0})`;
  }
  if (COLOR_NAME.test(node.name) && COLOR_ATTRS.some((name) => node.attrs.has(name))) {
    return `(${node.name}=${colorOf(node, context.palette) ?? 'auto'})`;
  }
  if (node.name === 'numFmt') {
    return `(numFmt=${formatKey(node.attrs.get('formatCode') ?? '')})`;
  }
  const attrs = settingAttrs(node, context, skip).join(' ');
  const text = node.children.length ? node.text.trim() : plainValue(node.text);
  const children = node.children.map((child) => settingKey(child, context)).join('');
  return attrs || text || children ? `(${node.name} ${attrs}|${text}${children})` : '';
}
