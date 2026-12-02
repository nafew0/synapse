import type { PDFPageProxy, TextItem } from 'pdfjs-dist/types/src/display/api';
import type { PageKind, PageOps, PageSignals } from './classify';
import { classifyPage, measureOperators } from './classify';

/** x0, y0, x1, y1 in page units, from the page's top-left corner. */
export type PageBox = [number, number, number, number];

/** A run of text printed on one line, cut where a wide gap separates it from the next run. */
export interface PageLine {
  text: string;
  box: PageBox;
}

export interface PdfPages {
  /** One entry per page: its text items joined by spaces. */
  texts: string[];
  kinds: PageKind[];
  /** Each page's printed lines in reading order, with where they sit. */
  lines: PageLine[][];
  /** Each page's width and height in the same units as its line boxes. */
  sizes: [number, number][];
}

/** A gap wider than this many text heights starts a new run: a table's next cell or a date beside a memo number. */
const RUN_GAP = 1.5;
/** Baselines closer than this share of the text height are one line. */
const SAME_LINE = 0.5;

/**
 * Groups positioned text pieces into lines, top to bottom and left to right, and cuts a line where
 * a wide gap separates two pieces, so table cells and side-by-side text stay apart.
 */
export function groupLines(pieces: PageLine[]): PageLine[] {
  const sorted = pieces
    .filter((piece) => piece.text.trim())
    .sort((a, b) => a.box[3] - b.box[3] || a.box[0] - b.box[0]);
  const rows: PageLine[][] = [];
  for (const piece of sorted) {
    const height = piece.box[3] - piece.box[1] || 1;
    const row = rows[rows.length - 1];
    const baseline = row?.[0].box[3];
    if (row && baseline != null && Math.abs(piece.box[3] - baseline) <= SAME_LINE * height) {
      row.push(piece);
    } else {
      rows.push([piece]);
    }
  }
  return rows.flatMap((row) => {
    const runs: PageLine[] = [];
    for (const piece of row.sort((a, b) => a.box[0] - b.box[0])) {
      const run = runs[runs.length - 1];
      const height = piece.box[3] - piece.box[1] || 1;
      if (!run || piece.box[0] - run.box[2] > RUN_GAP * height) {
        runs.push({ text: piece.text.trim(), box: [...piece.box] });
        continue;
      }
      const joiner = run.text.endsWith(' ') || piece.text.startsWith(' ') ? '' : ' ';
      run.text =
        `${run.text}${piece.box[0] - run.box[2] > 0.15 * height ? joiner : ''}${piece.text}`.trim();
      run.box = [
        Math.min(run.box[0], piece.box[0]),
        Math.min(run.box[1], piece.box[1]),
        Math.max(run.box[2], piece.box[2]),
        Math.max(run.box[3], piece.box[3]),
      ];
    }
    return runs;
  });
}

/** Reads a page's drawing operators. If they cannot be read, assume a picture rather than miss a scan. */
async function measurePage(page: PDFPageProxy, ops: PageOps): Promise<Omit<PageSignals, 'text'>> {
  try {
    const { fnArray, argsArray } = await page.getOperatorList();
    const [x0, y0, x1, y1] = page.view;
    return measureOperators({ fnArray, argsArray, ops, pageArea: (x1 - x0) * (y1 - y0) });
  } catch {
    return { imageCoverage: 1, hiddenText: false, pathCount: 0, glyphCount: 0 };
  }
}

/**
 * Where each text item sits on the page as drawn, rotation and crop applied. A page that cannot be
 * measured gives no lines, and its text is passed on as one block.
 */
function positioned(
  page: PDFPageProxy,
  items: TextItem[],
): { lines: PageLine[]; size: [number, number] } {
  if (typeof page.getViewport !== 'function') {
    return { lines: [], size: [0, 0] };
  }
  const viewport = page.getViewport({ scale: 1 });
  const pieces = items.map((item): PageLine => {
    const [, , , , e, f] = item.transform;
    const height = item.height || Math.hypot(item.transform[2], item.transform[3]) || 1;
    const [x0, baseline] = viewport.convertToViewportPoint(e, f);
    return { text: item.str, box: [x0, baseline - height, x0 + item.width, baseline] };
  });
  return { lines: groupLines(pieces), size: [viewport.width, viewport.height] };
}

/** Reads each page's text and verdict in one walk over the pages. */
export async function readPdfPages(data: Uint8Array, minCharsPerPage: number): Promise<PdfPages> {
  // Imported inline so that Jest can test other routes without failing due to loading ESM
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data }).promise;

  const texts: string[] = [];
  const kinds: PageKind[] = [];
  const lines: PageLine[][] = [];
  const sizes: [number, number][] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const items = textContent.items.filter((item): item is TextItem => !('type' in item));
    const strings = items.map((item) => item.str);
    texts.push(strings.join(' '));
    const placed = positioned(page, items);
    lines.push(placed.lines);
    sizes.push(placed.size);
    const measured = await measurePage(page, OPS);
    kinds.push(classifyPage({ text: strings.join(''), ...measured }, minCharsPerPage));
    page.cleanup();
  }
  return { texts, kinds, lines, sizes };
}
