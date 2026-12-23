import type { XmlNode, Tick } from './xml';
import { childOf, childrenOf, isOn, parseXml, plainValue, scanXml, createTreeBuilder } from './xml';
import { readThemePalette } from '../../documents/grid/colors';
import { builtInFormat, formatKey } from './formats';
import { colorOf, settingKey } from './canonical';

const EDGES = ['left', 'right', 'top', 'bottom'] as const;
export type Edge = (typeof EDGES)[number];

/** How a cell looks, with every style number and colour reference already followed. */
export interface Look {
  /** Everything but the four borders. */
  base: string;
  edges: Record<Edge, string>;
  /** All of it, for a quick comparison. */
  key: string;
}

export interface TextValue {
  text: string;
  /** Fonts of the parts of a text that has several; empty for plain text. */
  runs: string;
}

export interface BookStyles {
  looks: Look[];
  dxfs: string[];
  palette: string[];
}

const val = (node: XmlNode | undefined, fallback = ''): string =>
  node ? plainValue(node.attrs.get('val') ?? fallback) : '';

const toggle = (node: XmlNode | undefined): number =>
  node && isOn(node.attrs.get('val'), true) ? 1 : 0;

/** A colour left automatic is black, as is the theme's text colour in most workbooks. */
const inkOf = (node: XmlNode | undefined, palette: string[]): string =>
  colorOf(node, palette) ?? '#000000';

function fontKey(font: XmlNode | undefined, palette: string[]): string {
  const underline = childOf(font, 'u');
  const underlined = underline ? val(underline, 'single') : 'none';
  return [
    val(childOf(font, 'name') ?? childOf(font, 'rFont')),
    val(childOf(font, 'sz')),
    toggle(childOf(font, 'b')),
    toggle(childOf(font, 'i')),
    toggle(childOf(font, 'strike')),
    underlined,
    val(childOf(font, 'vertAlign')) || 'baseline',
    inkOf(childOf(font, 'color'), palette),
  ].join(',');
}

function fillKey(fill: XmlNode | undefined, palette: string[]): string {
  const gradient = childOf(fill, 'gradientFill');
  if (gradient) {
    return settingKey(gradient, { palette, dxfs: [], resolve: () => undefined });
  }
  const pattern = childOf(fill, 'patternFill');
  const type = pattern?.attrs.get('patternType') ?? 'none';
  if (type === 'none') {
    return '';
  }
  const front = colorOf(childOf(pattern, 'fgColor'), palette) ?? 'auto';
  const back = type === 'solid' ? '' : (colorOf(childOf(pattern, 'bgColor'), palette) ?? 'auto');
  return `${type},${front},${back}`;
}

function edgeKey(edge: XmlNode | undefined, palette: string[]): string {
  const style = edge?.attrs.get('style') ?? 'none';
  return style === 'none' ? '' : `${style},${inkOf(childOf(edge, 'color'), palette)}`;
}

interface Borders {
  edges: Look['edges'];
  diagonal: string;
}

function readBorders(border: XmlNode | undefined, palette: string[]): Borders {
  const up = isOn(border?.attrs.get('diagonalUp'));
  const down = isOn(border?.attrs.get('diagonalDown'));
  const diagonal = edgeKey(childOf(border, 'diagonal'), palette);
  return {
    edges: {
      left: edgeKey(childOf(border, 'left') ?? childOf(border, 'start'), palette),
      right: edgeKey(childOf(border, 'right') ?? childOf(border, 'end'), palette),
      top: edgeKey(childOf(border, 'top'), palette),
      bottom: edgeKey(childOf(border, 'bottom'), palette),
    },
    diagonal: diagonal && (up || down) ? `${diagonal},${up},${down}` : '',
  };
}

function alignmentKey(alignment: XmlNode | undefined): string {
  const attr = (name: string, fallback: string) =>
    plainValue(alignment?.attrs.get(name) ?? fallback) || fallback;
  return [
    attr('horizontal', 'general'),
    attr('vertical', 'bottom'),
    attr('wrapText', '0'),
    attr('shrinkToFit', '0'),
    attr('indent', '0'),
    attr('textRotation', '0'),
    attr('readingOrder', '0'),
  ].join(',');
}

function protectionKey(protection: XmlNode | undefined): string {
  const locked = isOn(protection?.attrs.get('locked'), true);
  return `${locked},${isOn(protection?.attrs.get('hidden'))}`;
}

const NO_EDGES: Look['edges'] = { left: '', right: '', top: '', bottom: '' };
export const NO_LOOK: Look = { base: '', edges: NO_EDGES, key: '' };

export function readStyles(
  stylesXml: string | undefined,
  themeXml: string | undefined,
  tick: Tick,
): BookStyles {
  const palette = readThemePalette(themeXml);
  if (!stylesXml) {
    return { looks: [NO_LOOK], dxfs: [], palette };
  }
  const root = parseXml(stylesXml, tick);
  const part = (name: string) => childOf(root, name)?.children ?? [];
  const formats = new Map(
    part('numFmts').map((node) => [
      Number(node.attrs.get('numFmtId')),
      formatKey(node.attrs.get('formatCode') ?? ''),
    ]),
  );
  const fonts = part('fonts').map((font) => fontKey(font, palette));
  const fills = part('fills').map((fill) => fillKey(fill, palette));
  const borders = part('borders').map((border) => readBorders(border, palette));

  const looks = part('cellXfs').map((xf): Look => {
    const index = (name: string) => Number(xf.attrs.get(name) ?? 0);
    const format = index('numFmtId');
    const { edges, diagonal } = borders[index('borderId')] ?? { edges: NO_EDGES, diagonal: '' };
    const base = [
      formats.get(format) ?? formatKey(builtInFormat(format)),
      fonts[index('fontId')] ?? '',
      fills[index('fillId')] ?? '',
      diagonal,
      alignmentKey(childOf(xf, 'alignment')),
      protectionKey(childOf(xf, 'protection')),
    ].join('|');
    return { base, edges, key: [base, ...EDGES.map((edge) => edges[edge])].join('|') };
  });
  const dxfs = part('dxfs').map((dxf) =>
    settingKey(dxf, { palette, dxfs: [], resolve: () => undefined }),
  );
  return { looks: looks.length ? looks : [NO_LOOK], dxfs, palette };
}

const ESCAPED = /_x([0-9a-f]{4})_/gi;

const plainText = (text: string): string =>
  text
    .replace(ESCAPED, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\r\n?/g, '\n');

/** A shared or inline string; the reading aids of East Asian text are not part of it. */
export function readText(item: XmlNode, palette: string[]): TextValue {
  const parts = childrenOf(item, 'r');
  if (parts.length === 0) {
    return { text: plainText(childOf(item, 't')?.text ?? ''), runs: '' };
  }
  const texts: string[] = [];
  const runs: Array<{ font: string; length: number }> = [];
  for (const part of parts) {
    const text = plainText(childOf(part, 't')?.text ?? '');
    const properties = childOf(part, 'rPr');
    const font = properties ? fontKey(properties, palette) : '';
    const last = runs[runs.length - 1];
    texts.push(text);
    if (last?.font === font) {
      last.length += text.length;
      continue;
    }
    if (text) {
      runs.push({ font, length: text.length });
    }
  }
  const isPlain = runs.every(({ font }) => !font);
  return {
    text: texts.join(''),
    runs: isPlain ? '' : runs.map(({ font, length }) => `${length}:${font}`).join(';'),
  };
}

export function readStrings(xml: string | undefined, palette: string[], tick: Tick): TextValue[] {
  const strings: TextValue[] = [];
  if (xml) {
    const builder = createTreeBuilder(1, (node) => {
      if (node.name === 'si') {
        strings.push(readText(node, palette));
      }
    });
    scanXml(xml, builder, tick);
  }
  return strings;
}
