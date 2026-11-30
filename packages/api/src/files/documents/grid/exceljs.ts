import JSZip from 'jszip';
import type { Borders, Cell, Fill, Style, Worksheet } from 'exceljs';
import type { CellContent, CellRange, SheetSource } from './sheet';
import type { NumberFormatter, Ssf } from './format';
import type { SheetColor } from './colors';
import type { GridBook } from './model';
import {
  createStyleTable,
  decodeAddress,
  pointsToPixels,
  widthToPixels,
  BOOK_MAX_CELLS,
} from './model';
import { readThemePalette, resolveColor } from './colors';
import { createFormatter, dateToSerial } from './format';
import { buildSheet } from './sheet';

type ExcelJsModule = typeof import('exceljs');

const THEME_PART = 'xl/theme/theme1.xml';
const DROPPED_PART = /^xl\/(drawings|comments)\/|^xl\/comments\d*\.xml$/;
const DROPPED_RELATION = /<Relationship\b[^>]*Type="[^"]*\/(comments|vmlDrawing|drawing)"[^>]*\/>/g;
const DROPPED_OVERRIDE = /<Override\b[^>]*PartName="\/xl\/(drawings|comments)[^"]*"[^>]*\/>/g;
const DRAWING_TAG = /<(legacyDrawing|drawing)\b[^>]*\/>/g;
const ABSOLUTE_TARGET = /Target="\/xl\/([^"]+)"/g;
const REWRITTEN_PART =
  /^xl\/[^/]+\/_rels\/[^/]+\.rels$|^xl\/worksheets\/sheet\d+\.xml$|^\[Content_Types\]\.xml$/;

/**
 * A copy ExcelJS 4.4 can open. openpyxl writes absolute part targets (`/xl/tables/…`) that
 * ExcelJS cannot follow, and ExcelJS crashes on openpyxl's comments and drawings, which the
 * preview does not show anyway. See `kb/gotchas/exceljs-openpyxl-absolute-targets.md`.
 */
export async function normalizeWorkbook(
  buffer: Buffer,
): Promise<{ bytes: ArrayBuffer; themeXml?: string }> {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);
  for (const name of names) {
    if (DROPPED_PART.test(name)) {
      zip.remove(name);
      continue;
    }
    if (!REWRITTEN_PART.test(name)) {
      continue;
    }
    const xml = await zip.file(name)!.async('string');
    zip.file(
      name,
      xml
        .replace(ABSOLUTE_TARGET, 'Target="../$1"')
        .replace(DROPPED_RELATION, '')
        .replace(DROPPED_OVERRIDE, '')
        .replace(DRAWING_TAG, ''),
    );
  }
  const themeXml = await zip.file(THEME_PART)?.async('string');
  return { bytes: await zip.generateAsync({ type: 'arraybuffer' }), themeXml };
}

async function loadExcelJs(): Promise<ExcelJsModule> {
  const loaded = await import('exceljs');
  return (loaded as ExcelJsModule & { default?: ExcelJsModule }).default ?? loaded;
}

const BORDER_CSS: Record<string, string> = {
  thin: '1px solid',
  hair: '1px dotted',
  dotted: '1px dotted',
  dashed: '1px dashed',
  dashDot: '1px dashed',
  dashDotDot: '1px dashed',
  slantDashDot: '2px dashed',
  medium: '2px solid',
  mediumDashed: '2px dashed',
  mediumDashDot: '2px dashed',
  mediumDashDotDot: '2px dashed',
  thick: '3px solid',
  double: '3px double',
};

const HORIZONTAL: Record<string, string> = {
  left: 'left',
  center: 'center',
  right: 'right',
  justify: 'justify',
  fill: 'left',
  centerContinuous: 'center',
  distributed: 'center',
};

const VERTICAL: Record<string, string> = {
  top: 'top',
  middle: 'middle',
  bottom: 'bottom',
  distributed: 'middle',
  justify: 'middle',
};

const SAFE_FONT = /^[A-Za-z0-9 _-]{1,40}$/;

function fillColor(fill: Fill | undefined, palette: string[]): string | null {
  if (!fill) {
    return null;
  }
  if (fill.type === 'pattern') {
    return fill.pattern === 'none' ? null : resolveColor(fill.fgColor as SheetColor, palette);
  }
  return resolveColor(fill.stops?.[0]?.color as SheetColor, palette);
}

function borderCss(border: Partial<Borders> | undefined, palette: string[]): string[] {
  const sides = ['top', 'right', 'bottom', 'left'] as const;
  return sides.flatMap((side) => {
    const edge = border?.[side];
    const line = edge?.style ? BORDER_CSS[edge.style] : undefined;
    if (!line) {
      return [];
    }
    return [`border-${side}:${line} ${resolveColor(edge?.color as SheetColor, palette) ?? '#000'}`];
  });
}

/** CSS declarations for a cell's look; every value is checked, so file content never reaches CSS raw. */
export function styleCss(style: Partial<Style>, palette: string[]): string {
  const css: string[] = [];
  const font = style.font;
  if (font?.name && SAFE_FONT.test(font.name)) {
    css.push(`font-family:"${font.name}",var(--cell-font)`);
  }
  if (typeof font?.size === 'number' && font.size !== 11) {
    css.push(`font-size:${Math.min(96, Math.max(4, font.size))}pt`);
  }
  if (font?.bold) {
    css.push('font-weight:700');
  }
  if (font?.italic) {
    css.push('font-style:italic');
  }
  const lines = [
    font?.underline && font.underline !== 'none' ? 'underline' : '',
    font?.strike ? 'line-through' : '',
  ].filter(Boolean);
  if (lines.length) {
    css.push(`text-decoration:${lines.join(' ')}`);
  }
  const color = resolveColor(font?.color as SheetColor, palette);
  if (color) {
    css.push(`color:${color}`);
  }
  const background = fillColor(style.fill, palette);
  if (background) {
    css.push(`background:${background}`);
  }
  css.push(...borderCss(style.border, palette));
  const alignment = style.alignment;
  const horizontal = alignment?.horizontal ? HORIZONTAL[alignment.horizontal] : undefined;
  if (horizontal) {
    css.push(`text-align:${horizontal}`);
  }
  const vertical = alignment?.vertical ? VERTICAL[alignment.vertical] : undefined;
  if (vertical && vertical !== 'bottom') {
    css.push(`vertical-align:${vertical}`);
  }
  if (alignment?.wrapText) {
    css.push('white-space:pre-wrap;overflow-wrap:anywhere');
  }
  if (typeof alignment?.indent === 'number' && alignment.indent > 0) {
    css.push(`padding-left:${4 + Math.min(alignment.indent, 15) * 9}px`);
  }
  return css.join(';');
}

const hasVisibleStyle = (style: Partial<Style>): boolean =>
  Boolean(
    (style.fill?.type === 'pattern' && style.fill.pattern !== 'none') ||
      style.fill?.type === 'gradient' ||
      Object.values(style.border ?? {}).some((edge) => edge && 'style' in edge && edge.style),
  );

type Scalar = number | string | boolean | Date | { error: string };

function scalarContent(
  value: Scalar,
  numFmt: string | undefined,
  format: NumberFormatter,
  date1904: boolean,
): Pick<CellContent, 'text' | 'kind'> {
  if (value instanceof Date) {
    return { text: format(numFmt || 'yyyy-mm-dd', dateToSerial(value, date1904)), kind: 'number' };
  }
  if (typeof value === 'number') {
    return { text: format(numFmt, value), kind: 'number' };
  }
  if (typeof value === 'boolean') {
    return { text: value ? 'TRUE' : 'FALSE', kind: 'bool' };
  }
  if (typeof value === 'object' && value && 'error' in value) {
    return { text: String(value.error), kind: 'error' };
  }
  return { text: String(value), kind: 'text' };
}

function formulaOf(cell: Cell): string | undefined {
  try {
    return cell.formula || undefined;
  } catch {
    return undefined;
  }
}

function cellText(
  cell: Cell,
  format: NumberFormatter,
  date1904: boolean,
): Pick<CellContent, 'text' | 'kind' | 'formula' | 'stale'> {
  const value = cell.value;
  if (value == null || value === '') {
    return { text: '', kind: 'empty' };
  }
  if (typeof value !== 'object' || value instanceof Date) {
    return scalarContent(value, cell.numFmt, format, date1904);
  }
  if ('richText' in value) {
    return { text: value.richText.map((run) => run.text).join(''), kind: 'text' };
  }
  if ('formula' in value || 'sharedFormula' in value) {
    const formula = formulaOf(cell);
    if (value.result === undefined || value.result === null) {
      return { text: '', kind: 'empty', formula, stale: true };
    }
    return { ...scalarContent(value.result, cell.numFmt, format, date1904), formula };
  }
  if ('hyperlink' in value) {
    const text = value.text as unknown;
    if (text && typeof text === 'object' && 'richText' in text) {
      return {
        text: (text as { richText: Array<{ text: string }> }).richText
          .map((run) => run.text)
          .join(''),
        kind: 'text',
      };
    }
    return { text: String(text ?? value.hyperlink), kind: 'text' };
  }
  if ('error' in value) {
    return { text: String(value.error), kind: 'error' };
  }
  return { text: '', kind: 'empty' };
}

function mergesOf(ws: Worksheet): CellRange[] {
  return (ws.model.merges ?? []).flatMap((range) => {
    const [from, to] = String(range).split(':').map(decodeAddress);
    if (!from || !to) {
      return [];
    }
    return [{ top: from.row, left: from.column, bottom: to.row, right: to.column }];
  });
}

/** The last row and column holding a value, a visible border or fill, or a merge. */
function usedExtent(ws: Worksheet, merges: CellRange[]): { lastRow: number; lastColumn: number } {
  let lastRow = 0;
  let lastColumn = 0;
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      const value = cell.value;
      if ((value != null && value !== '') || hasVisibleStyle(cell.style ?? {})) {
        lastRow = Math.max(lastRow, rowNumber);
        lastColumn = Math.max(lastColumn, columnNumber);
      }
    });
  });
  for (const range of merges) {
    lastRow = Math.max(lastRow, range.bottom);
    lastColumn = Math.max(lastColumn, range.right);
  }
  return { lastRow, lastColumn };
}

interface ReadContext {
  palette: string[];
  format: NumberFormatter;
  date1904: boolean;
  styleId: (css: string) => number;
}

function sheetSource(ws: Worksheet, context: ReadContext): SheetSource {
  const merges = mergesOf(ws);
  const { lastRow, lastColumn } = usedExtent(ws, merges);
  const frozen = (ws.views ?? []).find((view) => view.state === 'frozen');
  const defaultWidth = ws.properties.defaultColWidth ?? 8.43;
  const defaultHeight = ws.properties.defaultRowHeight ?? 15;
  return {
    name: ws.name,
    lastRow,
    lastColumn,
    merges,
    frozenRows: frozen && 'ySplit' in frozen ? (frozen.ySplit ?? 0) : 0,
    frozenColumns: frozen && 'xSplit' in frozen ? (frozen.xSplit ?? 0) : 0,
    columnWidth: (index) => {
      const column = ws.getColumn(index);
      return column.hidden ? null : widthToPixels(column.width ?? defaultWidth);
    },
    rowHeight: (index) => {
      const row = ws.findRow(index);
      return row?.hidden ? null : pointsToPixels(row?.height ?? defaultHeight);
    },
    cell: (rowIndex, columnIndex) => {
      const cell = ws.findRow(rowIndex)?.findCell(columnIndex);
      if (!cell) {
        return null;
      }
      return {
        ...cellText(cell, context.format, context.date1904),
        style: context.styleId(styleCss(cell.style ?? {}, context.palette)),
      };
    },
  };
}

/** Reads an `.xlsx` with its styles. Throws when ExcelJS cannot open the file. */
export async function readStyledWorkbook(buffer: Buffer, ssf: Ssf): Promise<GridBook> {
  const normalized = await normalizeWorkbook(buffer);
  const ExcelJS = await loadExcelJs();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(normalized.bytes);
  const date1904 = workbook.properties?.date1904 === true;
  const styles = createStyleTable();
  const context: ReadContext = {
    palette: readThemePalette(normalized.themeXml),
    format: createFormatter(ssf, date1904),
    date1904,
    styleId: styles.id,
  };
  const budget = { remaining: BOOK_MAX_CELLS };
  const sheets = workbook.worksheets
    .filter((ws) => ws.state !== 'hidden' && ws.state !== 'veryHidden')
    .map((ws) => buildSheet(sheetSource(ws, context), budget));
  return { sheets, styles: styles.list() };
}
