import FormData from 'form-data';
import { Readable } from 'stream';
import type { ServerRequest } from '~/types';
import { CODE_API_EXPECTED_PROFILE_HEADER, getCodeExecutionBaseUrl } from '~/agents/execution';
import { codeServerHttpAgent, codeServerHttpsAgent } from '~/utils/code';
import { appendCodeEnvFileIdentity, buildCodeEnvDownloadQuery } from '~/files/code/identity';
import { MAX_LIBREOFFICE_PDF_BYTES, pdfConvertTarget } from './libreoffice';
import { getCodeApiAuthHeaders } from '~/auth/codeapi';
import { createAxiosInstance } from '~/utils/axios';

/** Turns an office file into PDF bytes; `format` is its extension (`xlsx`, `docx`, …). */
export type PdfConverter = (buffer: Buffer, format: string) => Promise<Buffer>;

const REQUEST_TIMEOUT_MS = 15_000;
/** A cold sandbox boot plus LibreOffice's first start can take most of this. */
const EXEC_TIMEOUT_MS = 40_000;
const SAFE_FORMAT = /^[a-z0-9]{1,8}$/;

interface UploadResult {
  message: string;
  storage_session_id: string;
  files: Array<{ fileId: string; filename: string }>;
}

interface ExecResult {
  session_id?: string;
  stderr?: string;
  run?: { stderr?: string };
  files?: Array<{ id: string; name: string }>;
}

const axios = createAxiosInstance();

const transport = { httpAgent: codeServerHttpAgent, httpsAgent: codeServerHttpsAgent };

/** Shell script that converts `/mnt/data/<input>` and leaves `<output>` in `/mnt/data`. */
export function sandboxConvertScript(input: string, output: string, target: string): string {
  return [
    'set -e',
    'work=$(mktemp -d)',
    `soffice --headless --norestore --nolockcheck "-env:UserInstallation=file://$work/profile" --convert-to '${target}' --outdir "$work" '/mnt/data/${input}' >/dev/null 2>&1`,
    `cp "$work/${output}" '/mnt/data/${output}'`,
  ].join('\n');
}

/**
 * A `PdfConverter` that runs LibreOffice inside the code sandbox, so the app host needs no
 * LibreOffice of its own. The file is uploaded to the stateless profile as the user, converted
 * there, and the PDF is downloaded back; a stateful sandbox never sees the copy.
 */
export function createSandboxPdfConverter(req: ServerRequest): PdfConverter {
  return async (buffer, format) => {
    const extension = format.toLowerCase();
    if (!SAFE_FORMAT.test(extension)) {
      throw new Error(`Unsupported format "${format}"`);
    }
    const userId = req.user?.id;
    if (!userId) {
      throw new Error('Sandbox conversion needs an authenticated user');
    }
    const input = `preview.${extension}`;
    const output = 'preview.pdf';
    const baseUrl = getCodeExecutionBaseUrl('default');
    const headers = {
      'User-Agent': 'LibreChat/1.0',
      'User-Id': userId,
      ...(await getCodeApiAuthHeaders(req)),
      [CODE_API_EXPECTED_PROFILE_HEADER]: 'default',
    };

    const form = new FormData();
    appendCodeEnvFileIdentity(form, { kind: 'user', id: userId });
    form.append('file', Readable.from(buffer), { filename: input });
    const upload = await axios.post<UploadResult>(`${baseUrl}/upload`, form, {
      ...transport,
      headers: { ...form.getHeaders(), ...headers },
      timeout: REQUEST_TIMEOUT_MS,
    });
    const uploaded = upload.data.files?.[0];
    if (upload.data.message !== 'success' || !uploaded) {
      throw new Error(`Sandbox upload failed: ${upload.data.message}`);
    }

    const exec = await axios.post<ExecResult>(
      `${baseUrl}/exec`,
      {
        lang: 'bash',
        code: sandboxConvertScript(input, output, pdfConvertTarget(extension)),
        files: [
          {
            id: uploaded.fileId,
            resource_id: uploaded.fileId,
            name: input,
            storage_session_id: upload.data.storage_session_id,
            kind: 'user',
          },
        ],
      },
      {
        ...transport,
        headers: { ...headers, 'Content-Type': 'application/json' },
        timeout: EXEC_TIMEOUT_MS,
      },
    );
    const pdf = exec.data.files?.find((file) => file.name === output);
    if (!pdf || !exec.data.session_id) {
      const stderr = exec.data.run?.stderr ?? exec.data.stderr ?? '';
      throw new Error(`Sandbox conversion produced no PDF ${stderr}`.trim());
    }

    const download = await axios.get<ArrayBuffer>(
      `${baseUrl}/download/${exec.data.session_id}/${pdf.id}${buildCodeEnvDownloadQuery({ kind: 'user', id: userId })}`,
      {
        ...transport,
        headers,
        responseType: 'arraybuffer',
        timeout: REQUEST_TIMEOUT_MS,
        maxContentLength: MAX_LIBREOFFICE_PDF_BYTES,
      },
    );
    return Buffer.from(download.data);
  };
}
