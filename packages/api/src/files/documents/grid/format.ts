/** The part of SheetJS's `SSF` formatter used here; SheetJS types `SSF` as `any`. */
export interface Ssf {
  format(code: string, value: number, options?: { date1904?: boolean }): string;
}

/** Formats a number with an Excel number-format code; never throws. */
export type NumberFormatter = (code: string | undefined, value: number) => string;

const NON_ASCII_RUN = /([^\x20-\x7E]+)/g;

const decimalsOf = (code: string): { min: number; max: number } => {
  const fraction = code.split(';')[0].split('.')[1] ?? '';
  const digits = fraction.replace(/[^0#?]/g, '');
  return { min: digits.replace(/[#?]/g, '').length, max: digits.length };
};

/**
 * SheetJS's formatter rejects some formats Excel accepts, such as `#,##0.0#` or an unquoted `৳`.
 * Retry with non-ASCII literals quoted, then fall back to plain grouping with the format's decimals.
 */
export function createFormatter(ssf: Ssf, date1904: boolean): NumberFormatter {
  const options = { date1904 };
  return (code, value) => {
    const format = code && code !== 'General' ? code : 'General';
    try {
      return ssf.format(format, value, options);
    } catch {
      /* fall through to the quoted retry */
    }
    try {
      return ssf.format(format.replace(NON_ASCII_RUN, '"$1"'), value, options);
    } catch {
      /* fall through to plain digits */
    }
    const { min, max } = decimalsOf(format);
    const prefix = /^[^0#?.,;]*/.exec(format.replace(/"/g, ''))?.[0] ?? '';
    const digits = value.toLocaleString('en-US', {
      minimumFractionDigits: Math.min(min, 20),
      maximumFractionDigits: Math.min(Math.max(min, max), 20),
      useGrouping: format.includes(','),
    });
    return `${prefix.replace(/[\\_*]./g, '')}${digits}`;
  };
}

const EPOCH_1900 = Date.UTC(1899, 11, 30);
const EPOCH_1904 = Date.UTC(1904, 0, 1);

/** A JS date back to the Excel serial number the workbook stored. */
export function dateToSerial(date: Date, date1904: boolean): number {
  return (date.getTime() - (date1904 ? EPOCH_1904 : EPOCH_1900)) / 86_400_000;
}
