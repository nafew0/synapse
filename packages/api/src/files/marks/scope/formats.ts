/** Number formats a file names by id only, as Excel (en-US) shows them. */
const BUILT_IN: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '"$"#,##0_);\\("$"#,##0\\)',
  6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
  7: '"$"#,##0.00_);\\("$"#,##0.00\\)',
  8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'mm-dd-yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  37: '#,##0_);(#,##0)',
  38: '#,##0_);[Red](#,##0)',
  39: '#,##0.00_);(#,##0.00)',
  40: '#,##0.00_);[Red](#,##0.00)',
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@',
};

/** Quoted text, an escaped, padding or fill character, a bracket, or one other character. */
const TOKEN = /"([^"]*)"|\\([\s\S])|([_*][\s\S])|(\[[^\]]*\])|([\s\S])/gu;

/** Characters that mean something in a format; any other one shows as itself, quoted or not. */
const SYMBOL = /[0#?.,%@;a-z]/i;

const literal = (text: string): string =>
  Array.from(text, (character) => (SYMBOL.test(character) ? `\\${character}` : character)).join('');

/**
 * A number format by meaning. Programs spell one format in several ways: LibreOffice turns `"-"`
 * into `\-` and `[Red]` into `[RED]`, and Excel adds `;@` to date formats.
 */
export function formatKey(code: string): string {
  const key = code.replace(
    TOKEN,
    (
      _,
      quoted?: string,
      escaped?: string,
      padding?: string,
      bracket?: string,
      character?: string,
    ) => {
      if (quoted != null || escaped != null) {
        return literal(quoted ?? escaped ?? '');
      }
      return padding ?? (bracket ?? character ?? '').toLowerCase();
    },
  );
  return key.replace(/;@$/, '') || 'general';
}

export const builtInFormat = (id: number): string => BUILT_IN[id] ?? `built-in ${id}`;
