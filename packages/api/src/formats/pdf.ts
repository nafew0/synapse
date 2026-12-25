import type { TextItem } from 'pdfjs-dist/types/src/display/api';

export interface PdfFirstPage {
  /** The first page drawn as a PNG, 2000 px on its long side unless asked otherwise. */
  png: Buffer;
  /** Its text layer, one entry per printed line, top to bottom; empty for a scan. */
  lines: string[];
  pages: number;
}

const LONG_SIDE_PX = 2000;
/** Items whose baselines are this close (in PDF points) are on one line. */
const LINE_TOLERANCE = 3;

interface Positioned {
  x: number;
  y: number;
  text: string;
}

/** Groups text items into lines by baseline, top to bottom and left to right. */
export function toLines(items: Positioned[]): string[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Positioned[][] = [];
  for (const item of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - item.y) <= LINE_TOLERANCE) {
      line.push(item);
    } else {
      lines.push([item]);
    }
  }
  return lines
    .map((line) =>
      line
        .sort((a, b) => a.x - b.x)
        .map((item) => item.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
}

/**
 * Draws a PDF's first page and reads its text, for drafting a format from it. pdfjs draws in Node
 * through its bundled canvas (@napi-rs/canvas).
 */
export async function readPdfFirstPage(
  buffer: Buffer,
  longSide: number = LONG_SIDE_PX,
): Promise<PdfFirstPage> {
  /* ESM-only package: imported here, as files/scan/read.ts does, so Jest can load other modules. */
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = longSide / Math.max(base.width, base.height);
    const viewport = page.getViewport({ scale });
    const factory = pdf.canvasFactory as {
      create(
        width: number,
        height: number,
      ): {
        canvas: { toBuffer(mime: 'image/png'): Buffer };
        context: CanvasRenderingContext2D;
      };
    };
    const { canvas, context } = factory.create(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height),
    );
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: context, viewport, canvas: null }).promise;
    const content = await page.getTextContent();
    const lines = toLines(
      content.items
        .filter((item): item is TextItem => 'str' in item && item.str.trim() !== '')
        .map((item) => ({ x: item.transform[4], y: item.transform[5], text: item.str })),
    );
    page.cleanup();
    return { png: canvas.toBuffer('image/png'), lines, pages: pdf.numPages };
  } finally {
    await pdf.destroy();
  }
}
