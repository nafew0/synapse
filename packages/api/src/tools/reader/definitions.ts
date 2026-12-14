import type { ExtendedJsonSchema } from '../registry/schema';

export const WEBPAGE_READER_TOOL_NAME = 'webpage_reader';
/** The tool's former name, still stored on agents synced before the rename; loads the same tool. */
export const LEGACY_WEBPAGE_READER_TOOL_NAME = 'read_web_page';
/** Pages one call may ask for. */
export const MAX_URLS_PER_CALL = 5;
/** Images one call may download: the model sees at most four images in a turn (`vision.ts`). */
export const MAX_IMAGES_PER_CALL = 4;

export const webpageReaderToolNames: ReadonlySet<string> = new Set([
  WEBPAGE_READER_TOOL_NAME,
  LEGACY_WEBPAGE_READER_TOOL_NAME,
]);

export const isWebpageReaderTool = (toolName: string): boolean =>
  webpageReaderToolNames.has(toolName);

/**
 * `urls` is the documented field. `url` is not advertised as required so that a call in the old
 * single-page shape still passes validation; the tool reads either. No top-level `anyOf`, which
 * some providers refuse. No `maxItems`/`minLength`: the input is validated against this schema
 * before the tool runs, and a sixth URL or a blank entry would fail the whole call. `readWebPages`
 * reads the first five and names the rest instead.
 */
const webpageReaderSchema: ExtendedJsonSchema = {
  type: 'object',
  properties: {
    urls: {
      type: 'array',
      items: { type: 'string' },
      description: `Required. The full http(s) URLs of the pages or PDFs to read, exactly as given; 1 to ${MAX_URLS_PER_CALL}.`,
    },
    url: {
      type: 'string',
      description: 'Only for a single page when urls is not used.',
    },
    images: {
      type: 'array',
      items: { type: 'string' },
      description: `Image addresses to download, 1 to ${MAX_IMAGES_PER_CALL}: usually from a page's "Images on the page" list, or given by the user. Each is saved in the chat for the user to open and download, and you see it. Only when the user wants the pictures or you need to look at one.`,
    },
  },
};

export interface WebpageReaderToolDefinition {
  name: string;
  description: string;
  schema: ExtendedJsonSchema;
}

export const webpageReaderDefinition: WebpageReaderToolDefinition = {
  name: WEBPAGE_READER_TOOL_NAME,
  description: `Reads web pages or PDFs and returns the main content of each as markdown. Pass every page you need in one call, up to ${MAX_URLS_PER_CALL}; they are read at the same time. Use it for every URL the user gives and for the search results you rely on. Long pages are truncated. It can also download images (images), alone or with pages. Each page read has a "Cite as" code, listed at the top of the result and under its URL: in a chat reply, put the code right after the sentence that uses that page, copied exactly. Never put the codes in files, documents or slides.`,
  schema: webpageReaderSchema,
};

/** The definition under the given name: the current one, or the legacy alias. */
export const webpageReaderDefinitionFor = (toolName: string): WebpageReaderToolDefinition => ({
  ...webpageReaderDefinition,
  name: toolName,
});
