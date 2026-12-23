import type { TextValue } from './styles';
import type { XmlNode, XmlHandler, Tick } from './xml';
import { decodeAddress } from '../../documents/grid/model';
import { dateToSerial } from '../../documents/grid/format';
import { createTreeBuilder, eachAttr, isOn, readAttrs, scanXml } from './xml';
import { moveFormula } from './formula';
import { readText } from './styles';

export const MAX_ROW = 1_048_576;
export const MAX_COLUMN = 16_384;

export interface SheetCell {
  /** The value with its type, such as `n:1.5`; empty for no value. */
  value: string;
  formula: string;
  style: number;
  runs: string;
}

export interface SheetRow {
  height?: number;
  /** Someone set the height; otherwise the program that saved the file measured it. */
  isFixed: boolean;
  hidden: boolean;
  style?: number;
}

export interface SheetColumn {
  width?: number;
  hidden: boolean;
  style: number;
}

export interface SheetContent {
  /** By `cellKey`. */
  cells: Map<number, SheetCell>;
  /** Rows that say more than which cells they hold. */
  rows: Map<number, SheetRow>;
  columns: Map<number, SheetColumn>;
  merges: string[];
  /** The other elements of the sheet: filters, validation, page setup and so on. */
  settings: XmlNode[];
  /** Cells below this row were not read. */
  lastRow: number;
}

export interface SheetReadContext {
  strings: TextValue[];
  palette: string[];
  date1904: boolean;
  /** Cells that may still be read from this workbook. */
  budget: { remaining: number };
  tick: Tick;
}

export const cellKey = (row: number, column: number): number => row * (MAX_COLUMN + 1) + column;
export const rowOf = (key: number): number => Math.floor(key / (MAX_COLUMN + 1));
export const columnOf = (key: number): number => key % (MAX_COLUMN + 1);

/** Digits Excel keeps of a number; two spellings of one number agree on them. */
const PRECISION = 15;

function numberValue(raw: string): string {
  const text = raw.trim();
  const value = Number(text);
  return text === '' || Number.isNaN(value)
    ? text && `t:${text}`
    : `n:${value.toPrecision(PRECISION)}`;
}

function dateValue(raw: string, date1904: boolean): string {
  const text = raw.trim();
  const date = new Date(/Z$|[+-]\d\d:\d\d$/.test(text) || !text.includes('T') ? text : `${text}Z`);
  return Number.isNaN(date.getTime())
    ? `t:${text}`
    : numberValue(String(dateToSerial(date, date1904)));
}

const textValue = (text: string): string => text && `t:${text}`;

type OpenCell = {
  row: number;
  column: number;
  type: string;
  style: number;
  value: string;
  formula: string;
  /** Attributes of the cell's `<f>`; null when it has none. */
  formulaAttrs: Map<string, string> | null;
  inline?: TextValue;
};

type SharedFormula = { formula: string; row: number; column: number };

const setNumber = (attrs: Map<string, string>, name: string): number | undefined => {
  const value = attrs.get(name);
  return value == null || Number.isNaN(Number(value)) ? undefined : Number(value);
};

function readRow(attrs: Map<string, string>): SheetRow | null {
  const height = setNumber(attrs, 'ht');
  const hidden = isOn(attrs.get('hidden'));
  const style = isOn(attrs.get('customFormat')) ? setNumber(attrs, 's') : undefined;
  if (height == null && !hidden && style == null) {
    return null;
  }
  return { height, hidden, style, isFixed: isOn(attrs.get('customHeight')) };
}

/** Handles everything inside `<sheetData>`. */
function createCellReader(
  content: SheetContent,
  { strings, palette, date1904, budget }: SheetReadContext,
): XmlHandler {
  const shared = new Map<string, SharedFormula>();
  let row = 0;
  let column = 0;
  let cell: OpenCell | null = null;
  let field: 'v' | 'f' | null = null;
  let inline: XmlHandler | null = null;

  const openCell = (attrs: string): OpenCell | null => {
    const next: OpenCell = {
      row,
      column: column + 1,
      type: 'n',
      style: 0,
      value: '',
      formula: '',
      formulaAttrs: null,
    };
    eachAttr(attrs, (name, value) => {
      if (name === 'r') {
        next.column = decodeAddress(value)?.column ?? next.column;
      } else if (name === 's') {
        next.style = Number(value);
      } else if (name === 't') {
        next.type = value;
      }
    });
    column = next.column;
    if (row > content.lastRow) {
      return null;
    }
    if (budget.remaining <= 0) {
      content.lastRow = row - 1;
      return null;
    }
    budget.remaining--;
    return next;
  };

  const formulaOf = ({ row, column, formula, formulaAttrs }: OpenCell): string => {
    const type = formulaAttrs?.get('t');
    if (type === 'shared') {
      const id = formulaAttrs?.get('si') ?? '';
      const source = shared.get(id);
      if (!formula && source) {
        return moveFormula(source.formula, row - source.row, column - source.column);
      }
      shared.set(id, { formula, row, column });
      return formula;
    }
    if (type === 'array') {
      return `{${formula}}${formulaAttrs?.get('ref') ?? ''}`;
    }
    if (type === 'dataTable') {
      const parts = ['ref', 'dt2D', 'dtr', 'r1', 'r2'].map((name) => formulaAttrs?.get(name) ?? '');
      return `table:${parts.join(',')}`;
    }
    return formula;
  };

  const readValue = ({
    type,
    value,
    inline: item,
  }: OpenCell): Pick<SheetCell, 'value' | 'runs'> => {
    const text = type === 's' ? strings[Number(value)] : item;
    if (text) {
      return { value: textValue(text.text), runs: text.runs };
    }
    const typed: Record<string, () => string> = {
      str: () => textValue(value.replace(/\r\n?/g, '\n')),
      b: () => value && `b:${isOn(value.trim()) ? 1 : 0}`,
      e: () => value && `e:${value.trim()}`,
      d: () => value && dateValue(value, date1904),
    };
    return { value: typed[type]?.() ?? numberValue(value), runs: '' };
  };

  const closeCell = (open: OpenCell): void => {
    content.cells.set(cellKey(open.row, open.column), {
      ...readValue(open),
      formula: formulaOf(open).trim(),
      style: open.style,
    });
  };

  return {
    open(name, attrs) {
      if (inline) {
        inline.open(name, attrs);
        return;
      }
      if (name === 'row') {
        const read = readAttrs(attrs);
        row = setNumber(read, 'r') ?? row + 1;
        column = 0;
        const properties = readRow(read);
        if (properties) {
          content.rows.set(row, properties);
        }
        return;
      }
      if (name === 'c') {
        cell = openCell(attrs);
        return;
      }
      if (!cell) {
        return;
      }
      if (name === 'is') {
        const open = cell;
        inline = createTreeBuilder(0, (node) => {
          open.inline = readText(node, palette);
        });
        inline.open(name, attrs);
        return;
      }
      if (name === 'f') {
        cell.formulaAttrs = readAttrs(attrs);
        field = 'f';
        return;
      }
      field = name === 'v' ? 'v' : null;
    },
    close(name) {
      if (inline) {
        inline.close(name);
        inline = name === 'is' ? null : inline;
        return;
      }
      field = null;
      if (name === 'c' && cell) {
        closeCell(cell);
        cell = null;
      }
    },
    text(value) {
      if (inline) {
        inline.text(value);
        return;
      }
      if (!cell || !field) {
        return;
      }
      if (field === 'v') {
        cell.value += value;
        return;
      }
      cell.formula += value;
    },
  };
}

function readColumns(cols: XmlNode, columns: SheetContent['columns']): void {
  for (const { attrs } of cols.children) {
    const first = setNumber(attrs, 'min') ?? 1;
    const last = Math.min(setNumber(attrs, 'max') ?? first, MAX_COLUMN);
    const column: SheetColumn = {
      width: setNumber(attrs, 'width'),
      hidden: isOn(attrs.get('hidden')),
      style: setNumber(attrs, 'style') ?? 0,
    };
    for (let index = first; index <= last; index++) {
      columns.set(index, column);
    }
  }
}

/** Everything a sheet holds, hidden rows and columns included. */
export function readSheet(xml: string, context: SheetReadContext): SheetContent {
  const content: SheetContent = {
    cells: new Map(),
    rows: new Map(),
    columns: new Map(),
    merges: [],
    settings: [],
    lastRow: MAX_ROW,
  };
  const cells = createCellReader(content, context);
  const rest = createTreeBuilder(1, (node) => {
    if (node.name === 'cols') {
      readColumns(node, content.columns);
      return;
    }
    if (node.name === 'mergeCells') {
      content.merges = node.children.map(({ attrs }) => attrs.get('ref') ?? '').filter(Boolean);
      return;
    }
    content.settings.push(node);
  });
  let target = rest;
  scanXml(
    xml,
    {
      open(name, attrs) {
        if (name === 'sheetData') {
          target = cells;
          return;
        }
        target.open(name, attrs);
      },
      close(name) {
        if (name === 'sheetData') {
          target = rest;
          return;
        }
        target.close(name);
      },
      text: (value) => target.text(value),
    },
    context.tick,
  );
  return content;
}
