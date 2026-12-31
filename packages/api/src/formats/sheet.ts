import ExcelJS from 'exceljs';
import type { TFormatSpec } from 'librechat-data-provider';

type SheetSpec = Extract<TFormatSpec, { kind: 'xlsx-cells' }>;

export interface SheetCell {
  text: string;
  formula: boolean;
}

/** Every sheet's written cells (merged ranges through their first cell), by address. */
export type WorkbookCells = Map<string, Map<string, SheetCell>>;

const plain = (value: ExcelJS.CellValue): SheetCell | null => {
  if (value == null) {
    return null;
  }
  if (value instanceof Date) {
    return { text: value.toISOString().slice(0, 10), formula: false };
  }
  if (typeof value !== 'object') {
    const text = String(value);
    return text.trim() ? { text, formula: false } : null;
  }
  if (('formula' in value && value.formula) || ('sharedFormula' in value && value.sharedFormula)) {
    return { text: '', formula: true };
  }
  if ('richText' in value && Array.isArray(value.richText)) {
    return { text: value.richText.map((part) => part.text).join(''), formula: false };
  }
  if ('text' in value && typeof value.text === 'string') {
    return { text: value.text, formula: false };
  }
  return null;
};

export async function readWorkbookCells(buffer: Buffer): Promise<WorkbookCells> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheets: WorkbookCells = new Map();
  workbook.eachSheet((sheet) => {
    const cells = new Map<string, SheetCell>();
    sheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (cell.isMerged && cell.master !== cell) {
          return;
        }
        const read = plain(cell.value);
        if (read) {
          cells.set(cell.address, read);
        }
      });
    });
    sheets.set(sheet.name, cells);
  });
  return sheets;
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a cell's text is its template with some value in each `{slot}`. */
const fitsTemplate = (text: string, template: string): boolean =>
  new RegExp(
    `^${template
      .split(/\{[a-z][a-z0-9_]*\}/)
      .map((piece) => escape(squash(piece)))
      .join('\\s*.*?\\s*')}$`,
    's',
  ).test(squash(text));

const columnOf = (address: string): string => /^[A-Z]+/.exec(address)?.[0] ?? '';
const rowOf = (address: string): number => Number(/\d+$/.exec(address)?.[0] ?? 0);

const toTags = (template: string): string => template.replace(/\{([a-z][a-z0-9_]*)\}/g, '{{$1}}');

export interface SheetTemplate {
  /** The form sheet as each new copy starts: tags where values go, fixed text as it stays. */
  view: string;
  /** Mechanical problems: printed words a template would lose, labels or formulas overwritten. */
  problems: string[];
}

/**
 * The Excel form as its template, worked out from the spec without writing the file: every
 * mapped cell shows its `{{field}}`, cleared cells are empty, item rows are filled from items.
 * Checks the mapping against the upload: a template must keep the cell's printed words, and no
 * field may write over a formula or a label.
 */
export function sheetTemplate(cells: WorkbookCells, spec: SheetSpec): SheetTemplate {
  const sheet = cells.get(spec.sheet);
  if (!sheet) {
    return {
      view: '',
      problems: [
        `sheet "${spec.sheet}" is not in the file: use one of ${[...cells.keys()].join(', ')}`,
      ],
    };
  }
  const problems: string[] = [];
  const shown = new Map<string, string>();

  for (const [name, field] of Object.entries(spec.fields)) {
    if (field.type === 'choice' && field.options) {
      for (const [option, cell] of Object.entries(field.options)) {
        shown.set(cell, `{{${name}=${option}}} (marked "${field.mark ?? '✔'}" when chosen)`);
      }
      continue;
    }
    if (!field.cell) {
      continue;
    }
    const current = sheet.get(field.cell);
    if (current?.formula) {
      problems.push(`${field.cell}: field "${name}" would write over a formula`);
    }
    if (field.template) {
      const unknown = [...field.template.matchAll(/\{([a-z][a-z0-9_]*)\}/g)]
        .map((slot) => slot[1])
        .filter((slot) => !spec.fields[slot]);
      if (unknown.length) {
        problems.push(
          `${field.cell}: the template of "${name}" has {${unknown.join('}, {')}}, which ${unknown.length > 1 ? 'are not fields' : 'is not a field'}; add ${unknown.length > 1 ? 'them' : 'it'} to "fields" or use an existing field's name`,
        );
      }
      if (current?.text && !fitsTemplate(current.text, field.template)) {
        problems.push(
          `${field.cell}: the cell reads ${JSON.stringify(current.text)} but the template ${JSON.stringify(field.template)} would print other words; keep every printed word and replace only the values`,
        );
      }
      shown.set(field.cell, JSON.stringify(toTags(field.template)));
      continue;
    }
    if (current && /[:：]\s*$/.test(current.text)) {
      problems.push(
        `${field.cell}: field "${name}" would write over the label ${JSON.stringify(current.text)}; its value goes in the cell beside it, or give it a "template"`,
      );
    }
    shown.set(field.cell, `{{${name}}}`);
  }

  for (const cell of spec.clear) {
    if (sheet.get(cell)?.formula) {
      problems.push(`${cell}: "clear" would remove a formula`);
    }
    if (!shown.has(cell)) {
      shown.set(cell, '(empty)');
    }
  }

  const { table } = spec;
  const [first, last] = table ? table.rows.split(':').map(Number) : [0, -1];
  if (table) {
    for (const [column, name] of Object.entries(table.columns)) {
      const tag = column === table.serialColumn ? '(row number)' : `{{items.${name}}}`;
      shown.set(`${column}${first}`, tag);
    }
  }
  const inItemRows = (address: string): boolean =>
    !!table &&
    rowOf(address) >= first &&
    rowOf(address) <= last &&
    (columnOf(address) in table.columns || table.keepFormulas.includes(columnOf(address)));

  const lines = [...new Set([...sheet.keys(), ...shown.keys()])]
    .filter((address) => !(inItemRows(address) && rowOf(address) > first))
    .sort(
      (a, b) =>
        rowOf(a) - rowOf(b) ||
        columnOf(a).length - columnOf(b).length ||
        columnOf(a).localeCompare(columnOf(b)),
    )
    .map((address) => {
      if (shown.has(address)) {
        return `${address}: ${shown.get(address)}`;
      }
      const cell = sheet.get(address)!;
      return `${address}: ${cell.formula ? '(formula, kept)' : JSON.stringify(cell.text)}`;
    });
  if (table && last > first) {
    lines.push(`Rows ${first + 1}-${last}: more item rows like row ${first}, filled from "items"`);
  }
  return { view: `Sheet "${spec.sheet}" as every new copy starts:\n${lines.join('\n')}`, problems };
}
