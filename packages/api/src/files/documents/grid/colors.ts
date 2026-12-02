/** A colour as a workbook stores it: direct ARGB, a theme slot with a tint, or a legacy index. */
export interface SheetColor {
  argb?: string;
  theme?: number;
  tint?: number;
  indexed?: number;
}

/** The default Office theme, in Excel's theme-index order: lt1, dk1, lt2, dk2, accent1–6, hlink, folHlink. */
const OFFICE_THEME = [
  'FFFFFF',
  '000000',
  'E7E6E6',
  '44546A',
  '4472C4',
  'ED7D31',
  'A5A5A5',
  'FFC000',
  '5B9BD5',
  '70AD47',
  '0563C1',
  '954F72',
];

/** Excel's legacy 64-colour palette, used by `indexed` colours. */
const INDEXED = [
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '800000',
  '008000',
  '000080',
  '808000',
  '800080',
  '008080',
  'C0C0C0',
  '808080',
  '9999FF',
  '993366',
  'FFFFCC',
  'CCFFFF',
  '660066',
  'FF8080',
  '0066CC',
  'CCCCFF',
  '000080',
  'FF00FF',
  'FFFF00',
  '00FFFF',
  '800080',
  '800000',
  '008080',
  '0000FF',
  '00CCFF',
  'CCFFFF',
  'CCFFCC',
  'FFFF99',
  '99CCFF',
  'FF99CC',
  'CC99FF',
  'FFCC99',
  '3366FF',
  '33CCCC',
  '99CC00',
  'FFCC00',
  'FF9900',
  'FF6600',
  '666699',
  '969696',
  '003366',
  '339966',
  '003300',
  '333300',
  '993300',
  '993366',
  '333399',
  '333333',
];

const HEX = /^[0-9A-F]{6}$/i;

/** Scheme element order in `theme1.xml`; Excel's index order swaps the first two pairs. */
const SCHEME_ORDER = [
  'dk1',
  'lt1',
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];
const INDEX_ORDER = [
  'lt1',
  'dk1',
  'lt2',
  'dk2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];

/** The workbook's theme palette in Excel index order, falling back to Office's for any slot it lacks. */
export function readThemePalette(themeXml: string | undefined): string[] {
  if (!themeXml) {
    return OFFICE_THEME;
  }
  const byName = new Map<string, string>();
  for (const name of SCHEME_ORDER) {
    const block = new RegExp(`<a:${name}>([\\s\\S]*?)</a:${name}>`).exec(themeXml)?.[1] ?? '';
    const hex = /(?:val|lastClr)="([0-9A-Fa-f]{6})"/.exec(block)?.[1];
    if (hex) {
      byName.set(name, hex.toUpperCase());
    }
  }
  return INDEX_ORDER.map((name, index) => byName.get(name) ?? OFFICE_THEME[index]);
}

const hueOf = (r: number, g: number, b: number, max: number, delta: number): number => {
  if (max === r) {
    return ((g - b) / delta + (g < b ? 6 : 0)) / 6;
  }
  if (max === g) {
    return ((b - r) / delta + 2) / 6;
  }
  return ((r - g) / delta + 4) / 6;
};

const wrapUnit = (t: number): number => {
  if (t < 0) {
    return t + 1;
  }
  return t > 1 ? t - 1 : t;
};

const toHsl = (hex: string): [number, number, number] => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lum = (max + min) / 2;
  if (max === min) {
    return [0, 0, lum];
  }
  const delta = max - min;
  const sat = lum > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  return [hueOf(r, g, b, max, delta), sat, lum];
};

const fromHsl = (hue: number, sat: number, lum: number): string => {
  if (sat === 0) {
    const grey = Math.round(lum * 255)
      .toString(16)
      .padStart(2, '0');
    return grey.repeat(3).toUpperCase();
  }
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const channel = (t: number) => {
    const x = wrapUnit(t);
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [hue + 1 / 3, hue, hue - 1 / 3]
    .map((t) =>
      Math.round(channel(t) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase();
};

/** Excel's tint: darken toward black for a negative tint, lighten toward white for a positive one. */
export function applyTint(hex: string, tint: number | undefined): string {
  if (!tint) {
    return hex;
  }
  const [hue, sat, lum] = toHsl(hex);
  const shifted = tint < 0 ? lum * (1 + tint) : lum * (1 - tint) + tint;
  return fromHsl(hue, sat, Math.min(1, Math.max(0, shifted)));
}

/** A CSS `#RRGGBB` for a workbook colour, or null when it means "automatic". */
export function resolveColor(color: SheetColor | undefined, palette: string[]): string | null {
  if (!color) {
    return null;
  }
  if (color.argb) {
    const hex = color.argb.slice(-6);
    return HEX.test(hex) ? `#${applyTint(hex.toUpperCase(), color.tint)}` : null;
  }
  if (color.theme != null) {
    const base = palette[color.theme];
    return base ? `#${applyTint(base, color.tint)}` : null;
  }
  if (color.indexed != null) {
    const base = INDEXED[color.indexed];
    return base ? `#${applyTint(base, color.tint)}` : null;
  }
  return null;
}
