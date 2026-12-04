import type { ExtendedJsonSchema } from '../registry/schema';

export const WEBPAGE_READER_TOOL_NAME = 'webpage_reader';
/** The tool's former name, still stored on agents synced before the rename; loads the same tool. */
export const LEGACY_WEBPAGE_READER_TOOL_NAME = 'read_web_page';
/** Pages one call may ask for. */
export const MAX_URLS_PER_CALL = 5;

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
  },
};

export interface WebpageReaderToolDefinition {
  name: string;
  description: string;
  schema: ExtendedJsonSchema;
}

export const webpageReaderDefinition: WebpageReaderToolDefinition = {
  name: WEBPAGE_READER_TOOL_NAME,
  description: `Reads web pages or PDFs and returns the main content of each as markdown. Pass every page you need in one call, up to ${MAX_URLS_PER_CALL}; they are read at the same time. Use it for every URL the user gives and for the search results you rely on. Long pages are truncated.`,
  schema: webpageReaderSchema,
};

/** The definition under the given name: the current one, or the legacy alias. */
export const webpageReaderDefinitionFor = (toolName: string): WebpageReaderToolDefinition => ({
  ...webpageReaderDefinition,
  name: toolName,
});
