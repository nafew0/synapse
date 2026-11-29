import fs from 'fs';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';
import type { ServerRequest } from '~/types';
import { createSandboxPdfConverter, sandboxConvertScript } from './sandbox';
import { excelSheetToHtml } from './html';

const PDF = Buffer.from('%PDF-1.7 sandbox');

interface Seen {
  uploadBody: string;
  execBody: { lang: string; code: string; files: Array<Record<string, string>> } | null;
  downloadUrl: string;
  profileHeaders: string[];
}

/** A stand-in for the Code API's upload, exec and download routes. */
function startSandbox(options: { produce: boolean }): Promise<{
  server: http.Server;
  baseUrl: string;
  seen: Seen;
}> {
  const seen: Seen = { uploadBody: '', execBody: null, downloadUrl: '', profileHeaders: [] };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      seen.profileHeaders.push(String(req.headers['x-codeapi-expected-profile']));
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/upload') {
        seen.uploadBody = body;
        res.end(
          JSON.stringify({
            message: 'success',
            storage_session_id: 'store-1',
            files: [{ fileId: 'in-1', filename: 'preview.xlsx' }],
          }),
        );
        return;
      }
      if (req.url === '/exec') {
        seen.execBody = JSON.parse(body);
        const files = options.produce ? [{ id: 'out-1', name: 'preview.pdf' }] : [];
        res.end(JSON.stringify({ session_id: 'exec-1', files, run: { stderr: 'no soffice' } }));
        return;
      }
      if (req.url?.startsWith('/download/exec-1/out-1')) {
        seen.downloadUrl = req.url;
        res.setHeader('Content-Type', 'application/pdf');
        res.end(PDF);
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, seen });
    });
  });
}

const req = { user: { id: 'user-1' } } as ServerRequest;

describe('sandboxConvertScript', () => {
  it('converts the uploaded file in a scratch folder and copies only the PDF to /mnt/data', () => {
    const script = sandboxConvertScript('preview.xlsx', 'preview.pdf', 'pdf:calc_pdf_Export');
    expect(script).toContain("--convert-to 'pdf:calc_pdf_Export'");
    expect(script).toContain("'/mnt/data/preview.xlsx'");
    expect(script).toContain(`cp "$work/preview.pdf" '/mnt/data/preview.pdf'`);
    expect(script.startsWith('set -e')).toBe(true);
  });
});

describe('createSandboxPdfConverter', () => {
  const ORIGINAL_BASE = process.env.LIBRECHAT_CODE_BASEURL;
  const ORIGINAL_FLAG = process.env.OFFICE_PREVIEW_LIBREOFFICE;
  let server: http.Server | undefined;

  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
    process.env.LIBRECHAT_CODE_BASEURL = ORIGINAL_BASE;
    if (ORIGINAL_FLAG === undefined) {
      delete process.env.OFFICE_PREVIEW_LIBREOFFICE;
    } else {
      process.env.OFFICE_PREVIEW_LIBREOFFICE = ORIGINAL_FLAG;
    }
  });

  it('uploads to the stateless profile, converts there and downloads the PDF', async () => {
    const sandbox = await startSandbox({ produce: true });
    server = sandbox.server;
    process.env.LIBRECHAT_CODE_BASEURL = sandbox.baseUrl;

    const pdf = await createSandboxPdfConverter(req)(Buffer.from('workbook'), 'XLSX');

    expect(pdf.equals(PDF)).toBe(true);
    expect(sandbox.seen.uploadBody).toContain('name="kind"\r\n\r\nuser');
    expect(sandbox.seen.uploadBody).toContain('filename="preview.xlsx"');
    expect(sandbox.seen.execBody?.lang).toBe('bash');
    expect(sandbox.seen.execBody?.code).toContain('SinglePageSheets');
    expect(sandbox.seen.execBody?.files).toEqual([
      {
        id: 'in-1',
        resource_id: 'in-1',
        name: 'preview.xlsx',
        storage_session_id: 'store-1',
        kind: 'user',
      },
    ]);
    expect(sandbox.seen.downloadUrl).toBe('/download/exec-1/out-1?kind=user&id=user-1');
    expect(new Set(sandbox.seen.profileHeaders)).toEqual(new Set(['default']));
  });

  it('fails with the sandbox stderr when no PDF comes back', async () => {
    const sandbox = await startSandbox({ produce: false });
    server = sandbox.server;
    process.env.LIBRECHAT_CODE_BASEURL = sandbox.baseUrl;

    await expect(createSandboxPdfConverter(req)(Buffer.from('x'), 'xlsx')).rejects.toThrow(
      'Sandbox conversion produced no PDF no soffice',
    );
  });

  it('refuses a format that could break out of the shell script', async () => {
    await expect(createSandboxPdfConverter(req)(Buffer.from('x'), "x';rm -rf /")).rejects.toThrow(
      'Unsupported format',
    );
  });

  it('feeds the spreadsheet preview when LibreOffice is enabled, without a local soffice', async () => {
    const sandbox = await startSandbox({ produce: true });
    server = sandbox.server;
    process.env.LIBRECHAT_CODE_BASEURL = sandbox.baseUrl;
    process.env.OFFICE_PREVIEW_LIBREOFFICE = 'xlsx';
    const workbook = fs.readFileSync(path.join(__dirname, 'sample.xlsx'));

    const html = await excelSheetToHtml(workbook, createSandboxPdfConverter(req));

    expect(html).toContain('id="lc-pdf-data"');
    expect(html).toContain(PDF.toString('base64'));
  });
});
