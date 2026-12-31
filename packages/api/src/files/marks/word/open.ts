import type { Tick, XmlNode } from '../scope/xml';
import type { Parts } from '../scope/book';
import { createTreeBuilder, scanXml } from '../scope/xml';
import { ZipBombError } from '../../documents/zipSafety';
import { isZip, openParts } from '../scope/book';
import { ScopeSkip } from '../scope/types';

export const DOCUMENT_PART = 'word/document.xml';

/** The document's text part and the rest of the file. */
export interface WordFile {
  parts: Parts;
  xml: string;
}

/** Runs a reader; whatever it throws comes out as a `ScopeSkip` with a reason. */
export async function readable<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ScopeSkip) {
      throw error;
    }
    const reason = error instanceof ZipBombError ? 'too_large' : 'unreadable';
    throw new ScopeSkip(reason, (error as Error).message);
  }
}

/** Opens a `.docx`. Throws `ScopeSkip` when it is not a readable one, such as a `.doc` or `.odt`. */
export async function openWord(bytes: Buffer, tick: Tick): Promise<WordFile> {
  if (!isZip(bytes)) {
    throw new ScopeSkip('unreadable', 'Not a .docx file');
  }
  return readable(async () => {
    const parts = await openParts(bytes, tick, 'document');
    const xml = await parts.text(DOCUMENT_PART);
    if (!xml) {
      throw new Error('The file has no document text');
    }
    return { parts, xml };
  });
}

/** Hands over the children of `w:body` one at a time, so the whole document is never one tree. */
export function eachBodyNode(xml: string, visit: (node: XmlNode) => void, tick: Tick): void {
  let hasBody = false;
  let depth = 0;
  const builder = createTreeBuilder(2, visit);
  scanXml(
    xml,
    {
      ...builder,
      open: (name, attrs) => {
        hasBody ||= depth === 1 && name === 'body';
        depth++;
        builder.open(name, attrs);
      },
      close: (name) => {
        depth--;
        builder.close(name);
      },
    },
    tick,
  );
  if (!hasBody || depth !== 0) {
    throw new ScopeSkip('unreadable', 'The document text is damaged');
  }
}
