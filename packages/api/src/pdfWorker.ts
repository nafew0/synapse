import { parentPort } from 'node:worker_threads';
import type { PdfPagesRequest } from './files/scan/read';
import { readPdfPagesInline } from './files/scan/read';

/** Worker-thread entry: reads a PDF off the main thread so a large file cannot stall the server. */
parentPort?.once('message', async ({ data, minCharsPerPage }: PdfPagesRequest) => {
  try {
    parentPort?.postMessage({ result: await readPdfPagesInline(data, minCharsPerPage) });
  } catch (error) {
    parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
