import { randomUUID } from 'crypto';
import { Tools } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { SearchResultData } from 'librechat-data-provider';
import type { FirecrawlBudgetScope } from '~/tools/firecrawl/budget';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { FirecrawlLedger } from '~/tools/firecrawl/ledger';
import type { WebpageReaderSettings } from './settings';
import type { WebReaderConfig } from './reader';
import type { WebReaderStore } from './store';
import type { PageRecorder } from './record';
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
import { READER_FIRST_TURN } from '../citations';
import { citePages } from './citations';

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
  /** `saveImage` also sends images to the code sandbox; the result then names their path there. */
  sandboxPaths?: boolean;
  /** Keeps what the model was shown of each page, for a build that checks its quotes. */
  recordPages?: PageRecorder;
}

/** What the attachment callback reads: the images the model sees, and the stored originals. */
export interface WebpageReaderArtifact {
  content?: Array<{ type: 'image_url'; image_url: { url: string } }>;
  [SAVED_FILES_ARTIFACT_KEY]?: unknown[];
  /** The pages read, which the chat shows as source chips where the reply cites them. */
  [Tools.web_search]?: SearchResultData;
}

const urlsOf = ({ urls, url }: WebpageReaderInput): string[] => [
  ...(Array.isArray(urls) ? urls : []),
  ...(typeof url === 'string' ? [url] : []),
];

const imagesOf = ({ images }: WebpageReaderInput): string[] =>
  Array.isArray(images) ? images.filter((image): image is string => typeof image === 'string') : [];

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url.trim()).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
};

/** The image's own site home page, sent as Referer when no page of the call is on its site. */
const homeOf = (url: string): string | undefined => {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return undefined;
  }
};

const sameSite = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * The Referer for each image: the call's only page, else a page on the image's site, else the
 * image's home page. One Referer for every image would send a page on one site to another.
 */
export function refererFinder(pages: string[]): (imageUrl: string) => string | undefined {
  const pageHosts = pages
    .map((page) => page.trim())
    .filter((page) => /^https?:\/\//i.test(page))
    .map((page) => ({ page, host: hostOf(page) }));
  return (imageUrl) => {
    if (pageHosts.length === 1) {
      return pageHosts[0].page;
    }
    const host = hostOf(imageUrl);
    const match = host ? pageHosts.find((entry) => entry.host && sameSite(entry.host, host)) : null;
    return match?.page ?? homeOf(imageUrl);
  };
}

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
  sandboxPaths = false,
  recordPages,
}: WebpageReaderToolOptions = {}): DynamicStructuredTool {
  const fallback = settings.fallback ? firecrawl : null;
  const usedNames = new Set<string>();
  let nextTurn = READER_FIRST_TURN;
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
                record: recordPages,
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
                refererFor: refererFinder(pages),
                usedNames,
                sandboxPaths,
                reserve: () => reserveCall(budgetScope, 'image', MAX_IMAGES_PER_TURN),
              },
              images,
              runConfig?.signal,
            );
      const [pageText, downloaded] = await Promise.all([readPages(), readImages()]);
      const cited = pageText ? citePages(pageText, nextTurn) : null;
      if (cited) {
        nextTurn++;
      }
      const text = [cited?.text ?? pageText, downloaded?.text].filter(Boolean).join(PAGE_SEPARATOR);
      const saved = downloaded && downloaded.savedFiles.length > 0 ? downloaded : null;
      if (!cited && !saved) {
        return [text, undefined];
      }
      return [
        text,
        {
          ...(cited ? { [Tools.web_search]: cited.sources } : {}),
          ...(saved
            ? { content: saved.content, [SAVED_FILES_ARTIFACT_KEY]: saved.savedFiles }
            : {}),
        },
      ];
    },
    { ...webpageReaderDefinitionFor(name), responseFormat: 'content_and_artifact' },
  ) as DynamicStructuredTool;
}
