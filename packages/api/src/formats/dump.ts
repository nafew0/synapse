import ExcelJS from 'exceljs';

const MAX_CELLS_PER_SHEET = 600;
const MAX_TEXT = 160;

type CellValue = ExcelJS.CellValue;

const clip = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

/** What a cell holds, written the way a person reading the sheet would see it. */
function describe(value: CellValue): string | null {
  if (value == null) {
    return null;
  }
  if (value instanceof Date) {
    return `date ${value.toISOString().slice(0, 10)}`;
  }
  if (typeof value === 'object') {
    if ('formula' in value && value.formula) {
      return `formula =${value.formula}`;
    }
    if ('sharedFormula' in value && value.sharedFormula) {
      return `formula (shared from ${value.sharedFormula})`;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return JSON.stringify(clip(value.richText.map((part) => part.text).join('')));
    }
    if ('text' in value && typeof value.text === 'string') {
      return JSON.stringify(clip(value.text));
    }
    if ('result' in value) {
      return describe(value.result as CellValue);
    }
    return null;
  }
  if (typeof value === 'string') {
    return value.trim() ? JSON.stringify(clip(value)) : null;
  }
  return String(value);
}

/**
 * A plain-text listing of every non-empty cell, with merges and bold marks, for the drafting
 * model. Each sheet is listed separately so the model can choose the one blank form to reuse.
 */
export async function dumpWorkbook(buffer: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const parts: string[] = [];
  workbook.eachSheet((sheet) => {
    const merges = (sheet.model as { merges?: string[] }).merges ?? [];
    const lines: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (lines.length >= MAX_CELLS_PER_SHEET || (cell.isMerged && cell.master !== cell)) {
          return;
        }
        const text = describe(cell.value);
        if (text == null) {
          return;
        }
        const bold = cell.font?.bold ? ' [bold]' : '';
        lines.push(`${cell.address}${bold}: ${text}`);
      });
    });
    parts.push(
      [
        `## Sheet "${sheet.name}" (${sheet.dimensions?.toString() ?? 'empty'})`,
        `Merged: ${merges.length ? merges.join(', ') : 'none'}`,
        ...lines,
      ].join('\n'),
    );
  });
  return parts.join('\n\n');
}
