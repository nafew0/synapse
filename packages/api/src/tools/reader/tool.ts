import { randomUUID } from 'crypto';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { FirecrawlBudgetScope } from '~/tools/firecrawl/budget';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { FirecrawlLedger } from '~/tools/firecrawl/ledger';
import type { WebpageReaderSettings } from './settings';
import type { WebReaderConfig } from './reader';
import type { WebReaderStore } from './store';
import type { ImageSaver } from './images';
import { getWebpageReaderSettings, hasFirecrawlFallback } from './settings';
import { WEBPAGE_READER_TOOL_NAME, webpageReaderDefinitionFor } from './definitions';
import { SAVED_FILES_ARTIFACT_KEY } from '~/files/authoring/definitions';
import { downloadImages, MAX_IMAGES_PER_TURN } from './images';
import { refusalFor, reporterFor } from '~/tools/firecrawl/ledger';
import { getFirecrawlConfig } from '~/tools/firecrawl/client';
import { reserveCall } from '~/tools/firecrawl/budget';
import { getWebReaderConfig } from './reader';
import { getWebReaderStore } from './store';
import { readWebPages, PAGE_SEPARATOR } from './batch';

interface ToolRunConfig {
  signal?: AbortSignal;
  toolCall?: { id?: string };
}

/** `urls` is the documented field; `url` is the single-page shape of the tool's former version. */
export interface WebpageReaderInput {
  urls?: string[];
  url?: string;
  images?: string[];
}

export interface WebpageReaderToolOptions {
  /** `webpage_reader`, or its legacy alias for agents stored before the rename. */
  name?: string;
  /** The self-hosted reader; `null` sends every page to the fallback. */
  reader?: WebReaderConfig | null;
  store?: WebReaderStore;
  /** The fallback for pages the reader can't read; `null` when there is none. */
  firecrawl?: FirecrawlConfig | null;
  settings?: WebpageReaderSettings;
  /** Reads made under the same scope share the turn's limit; see `resolveFirecrawlBudgetScope`. */
  budgetScope?: FirecrawlBudgetScope;
  /** When set, each page that falls back writes a ledger row and draws from the allowance. */
  ledger?: FirecrawlLedger;
  /** Stores a downloaded image as a chat file; without it, image downloads are not offered. */
  saveImage?: ImageSaver;
}

/** What the attachment callback reads: the images the model sees, and the stored originals. */
export interface WebpageReaderArtifact {
  content?: Array<{ type: 'image_url'; image_url: { url: string } }>;
  [SAVED_FILES_ARTIFACT_KEY]?: unknown[];
}

const urlsOf = ({ urls, url }: WebpageReaderInput): string[] => [
  ...(Array.isArray(urls) ? urls : []),
  ...(typeof url === 'string' ? [url] : []),
];

const imagesOf = ({ images }: WebpageReaderInput): string[] =>
  Array.isArray(images) ? images.filter((image): image is string => typeof image === 'string') : [];

const firstHttpUrl = (urls: string[]): string | undefined =>
  urls.map((url) => url.trim()).find((url) => /^https?:\/\//i.test(url));

/** The site's home page, sent as Referer when no page of the call says where the images are. */
const homeOf = (url: string | undefined): string | undefined => {
  try {
    return url ? `${new URL(url).origin}/` : undefined;
  } catch {
    return undefined;
  }
};

const defaultFirecrawl = (): FirecrawlConfig | null =>
  hasFirecrawlFallback() ? getFirecrawlConfig() : null;

/** Creates the page-reading tool; the reader, fallback and limits come from the environment. */
export function createWebpageReaderTool({
  name = WEBPAGE_READER_TOOL_NAME,
  reader = getWebReaderConfig(),
  store = getWebReaderStore(),
  firecrawl = defaultFirecrawl(),
  settings = getWebpageReaderSettings(),
  budgetScope = {},
  ledger,
  saveImage,
}: WebpageReaderToolOptions = {}): DynamicStructuredTool {
  const fallback = settings.fallback ? firecrawl : null;
  return tool(
    async (
      input: WebpageReaderInput,
      runConfig?: ToolRunConfig,
    ): Promise<[string, WebpageReaderArtifact | undefined]> => {
      const callId = runConfig?.toolCall?.id ?? randomUUID();
      const pages = urlsOf(input);
      const images = imagesOf(input);
      const readPages = (): Promise<string | null> =>
        pages.length === 0 && images.length > 0
          ? Promise.resolve(null)
          : readWebPages(
              {
                deps: { firecrawl: fallback, reader, store, maxChars: settings.maxChars },
                parallel: settings.parallel,
                reserve: () => reserveCall(budgetScope, 'scrape', settings.maxReads),
                chargeFor: (index) => ({
                  onCredits: reporterFor(ledger, 'scrape', `${callId}:${index}`),
                  refusal: () => refusalFor(ledger, 'scrape'),
                }),
              },
              pages,
              runConfig?.signal,
            );
      const readImages = () =>
        images.length === 0
          ? Promise.resolve(null)
          : downloadImages(
              {
                reader,
                save: saveImage,
                referer: firstHttpUrl(pages) ?? homeOf(firstHttpUrl(images)),
                reserve: () => reserveCall(budgetScope, 'image', MAX_IMAGES_PER_TURN),
              },
              images,
              runConfig?.signal,
            );
      const [pageText, downloaded] = await Promise.all([readPages(), readImages()]);
      const text = [pageText, downloaded?.text].filter(Boolean).join(PAGE_SEPARATOR);
      if (!downloaded || downloaded.savedFiles.length === 0) {
        return [text, undefined];
      }
      return [
        text,
        { content: downloaded.content, [SAVED_FILES_ARTIFACT_KEY]: downloaded.savedFiles },
      ];
    },
    { ...webpageReaderDefinitionFor(name), responseFormat: 'content_and_artifact' },
  ) as DynamicStructuredTool;
}
