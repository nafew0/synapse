import { randomUUID } from 'crypto';
import type { CodeEnvFile } from '@librechat/agents';
import { deferCodeCopy } from '~/files/code/deferred';

/** Where the slide builder looks for what was read: beside its outline (`skill/pptx/scripts/pages.js`). */
const FOLDER = 'qa/read';

export interface ShownPage {
  /** The address asked for, and the one it led to when that differs. */
  urls: string[];
  /** The page as the model saw it. */
  text: string;
}

export interface PagesRead {
  /** Every address of the call, read or not. */
  asked: string[];
  pages: ShownPage[];
}

export type PageRecorder = (read: PagesRead) => void;

export interface PageRecorderOptions {
  request: object;
  /** No page can have been read before this turn, so what is recorded here is all there is. */
  complete: boolean;
  upload: (filename: string, bytes: Buffer) => Promise<CodeEnvFile>;
}

/**
 * Leaves the text of the pages read in the code sandbox, so that a build there can compare its
 * quotes with them. Copied at the next code call of the run; it is no chat file and shows nowhere.
 */
export function createPageRecorder({
  request,
  complete,
  upload,
}: PageRecorderOptions): PageRecorder {
  return ({ asked, pages }) => {
    if (asked.length === 0) {
      return;
    }
    const filename = `${FOLDER}/${randomUUID()}.json`;
    const bytes = Buffer.from(JSON.stringify({ complete, asked, pages }));
    deferCodeCopy(request, { id: filename, filename, copy: () => upload(filename, bytes) });
  };
}
