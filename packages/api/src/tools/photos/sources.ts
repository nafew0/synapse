import { fetch } from 'undici';
import { setTimeout as pause } from 'timers/promises';
import type { Response } from 'undici';
import type { OpenverseSettings, PexelsSettings, PhotoSettings } from './settings';

const TIMEOUT_MS = 15000;
const PER_SEARCH = 8;
/** The slide builder shows a photo smaller when its pixels are few; below this it would be too small. */
const MIN_WIDTH = 1000;
const MIN_HEIGHT = 600;
/** Widths Wikimedia keeps ready; it refuses others, and many full-size downloads at once. */
const WIKIMEDIA_WIDTH = 1920;
const WIKIMEDIA_PREVIEW = 500;
const TOKEN_MARGIN_MS = 60_000;
const RETRY_MS = 1500;
const MAX_RETRY_MS = 5000;

/** A photo found, with what its credit needs. */
export interface PhotoCandidate {
  /** `pexels:123`, so that one photo is not used twice in a turn. */
  id: string;
  /** The site it comes from, as named in the credit. */
  source: string;
  title: string;
  creator: string;
  /** The search service that must be named beside its photos, or empty. */
  via: string;
  /** The photo's own page, linked from the credit. */
  pageUrl: string;
  /** Empty where the site's licence asks for no licence line. */
  license: string;
  licenseUrl: string;
  /** What the judge looks at. */
  previewUrl: string;
  /** What goes on the slide. */
  imageUrl: string;
}

export interface PhotoSource {
  name: 'pexels' | 'openverse';
  search: (query: string, signal?: AbortSignal) => Promise<PhotoCandidate[]>;
}

/** Text from a photo site, shown to models and printed on slides: one short plain line. */
export const plainLine = (value: string | null | undefined, most = 90): string => {
  const line = (value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};

export const isWikimedia = (url: string): boolean =>
  url.startsWith('https://upload.wikimedia.org/');

const isWebUrl = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^https?:\/\/\S+$/i.test(value);

const within = (signal?: AbortSignal): AbortSignal => {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

/** A search, sent once more after a short wait when the site says requests come too fast. */
async function searchAt(
  url: string,
  authorization: string,
  signal?: AbortSignal,
): Promise<Response> {
  const send = (): Promise<Response> =>
    fetch(url, { headers: { Authorization: authorization }, signal: within(signal) });
  const response = await send();
  /** A long wait means the day's searches are used up. */
  const asked = Number(response.headers.get('retry-after')) * 1000 || RETRY_MS;
  if (response.status !== 429 || asked > MAX_RETRY_MS) {
    return response;
  }
  await response.body?.cancel();
  await pause(asked, undefined, { signal });
  return send();
}

interface PexelsReply {
  photos?: Array<{
    id: number;
    width: number;
    height: number;
    url: string;
    alt?: string | null;
    photographer?: string;
    src?: { large2x?: string; large?: string; medium?: string };
  }>;
}

export function createPexelsSource({ url, apiKey }: PexelsSettings): PhotoSource {
  return {
    name: 'pexels',
    search: async (query, signal) => {
      const params = new URLSearchParams({
        query,
        orientation: 'landscape',
        per_page: String(PER_SEARCH),
      });
      const response = await searchAt(`${url}/search?${params}`, apiKey, signal);
      if (!response.ok) {
        throw new Error(`Pexels answered ${response.status}`);
      }
      const { photos = [] } = (await response.json()) as PexelsReply;
      return photos.flatMap(({ id, url: pageUrl, alt, photographer, src }) => {
        const imageUrl = src?.large2x ?? src?.large;
        if (!isWebUrl(imageUrl) || !isWebUrl(pageUrl)) {
          return [];
        }
        return [
          {
            id: `pexels:${id}`,
            source: 'Pexels',
            via: '',
            title: plainLine(alt),
            creator: plainLine(photographer, 50),
            pageUrl,
            license: '',
            licenseUrl: '',
            previewUrl: src?.medium ?? imageUrl,
            imageUrl,
          },
        ];
      });
    },
  };
}

interface OpenverseReply {
  results?: Array<{
    id: string;
    title?: string | null;
    url: string;
    foreign_landing_url: string;
    creator?: string | null;
    license: string;
    license_version?: string | null;
    license_url?: string | null;
    source?: string | null;
    width?: number | null;
    height?: number | null;
  }>;
}

const SITE_NAMES: Readonly<Record<string, string>> = {
  flickr: 'Flickr',
  wikimedia: 'Wikimedia Commons',
  rawpixel: 'Rawpixel',
  nasa: 'NASA',
  stocksnap: 'StockSnap',
};

/** The licences asked for: no conditions, or credit only. */
const LICENSES: Readonly<Partial<Record<string, (version: string) => string>>> = {
  cc0: () => 'CC0',
  pdm: () => 'Public domain',
  by: (version) => `CC BY ${version}`.trim(),
};

/** Wikimedia originals can be tens of megabytes; its own resized copy is enough. */
export function resizedUrl(
  url: string,
  width?: number | null,
  wanted: number = WIKIMEDIA_WIDTH,
): string {
  const match =
    /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons)\/(\w\/\w\w)\/([^/?#]+\.(?:jpe?g|png))(?:\?[^#]*)?$/i.exec(
      url,
    );
  if (!match || !width || width <= wanted) {
    return url;
  }
  const [, root, folder, name] = match;
  return `${root}/thumb/${folder}/${name}/${wanted}px-${name}`;
}

/** A small copy to judge by: Flickr's 640 px one, or Wikimedia's. */
export const previewUrlOf = (url: string, width?: number | null): string =>
  /^https:\/\/live\.staticflickr\.com\/.+_b\.jpg$/.test(url)
    ? url.replace(/_b\.jpg$/, '_z.jpg')
    : resizedUrl(url, width, WIKIMEDIA_PREVIEW);

interface Token {
  value: string;
  expiresAt: number;
}

const tokens = new Map<string, Token>();

async function openverseToken(
  { url, clientId, clientSecret }: OpenverseSettings,
  signal?: AbortSignal,
): Promise<string> {
  const key = `${url} ${clientId}`;
  const held = tokens.get(key);
  if (held && held.expiresAt > Date.now()) {
    return held.value;
  }
  const response = await fetch(`${url}/auth_tokens/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
    signal: within(signal),
  });
  if (!response.ok) {
    throw new Error(`Openverse refused the application's credentials (${response.status})`);
  }
  const reply = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!reply.access_token) {
    throw new Error('Openverse gave no access token');
  }
  const life = Math.max((reply.expires_in ?? 0) * 1000 - TOKEN_MARGIN_MS, 0);
  tokens.set(key, { value: reply.access_token, expiresAt: Date.now() + life });
  return reply.access_token;
}

export function createOpenverseSource(settings: OpenverseSettings): PhotoSource {
  return {
    name: 'openverse',
    search: async (query, signal) => {
      const token = await openverseToken(settings, signal);
      const params = new URLSearchParams({
        q: query,
        license: Object.keys(LICENSES).join(','),
        aspect_ratio: 'wide',
        page_size: '20',
      });
      const response = await searchAt(
        `${settings.url}/images/?${params}`,
        `Bearer ${token}`,
        signal,
      );
      if (response.status === 401) {
        tokens.delete(`${settings.url} ${settings.clientId}`);
      }
      if (!response.ok) {
        throw new Error(`Openverse answered ${response.status}`);
      }
      const { results = [] } = (await response.json()) as OpenverseReply;
      return results
        .flatMap((result) => {
          const license = LICENSES[result.license] ?? null;
          const small = (result.width ?? 0) < MIN_WIDTH || (result.height ?? 0) < MIN_HEIGHT;
          const creator = plainLine(result.creator, 50);
          const uncreditable = result.license === 'by' && !creator;
          if (!license || small || uncreditable) {
            return [];
          }
          if (!isWebUrl(result.url) || !isWebUrl(result.foreign_landing_url)) {
            return [];
          }
          return [
            {
              id: `openverse:${result.id}`,
              source: SITE_NAMES[result.source ?? ''] ?? plainLine(result.source, 30),
              via: 'Openverse',
              title: plainLine(result.title),
              creator,
              pageUrl: result.foreign_landing_url,
              license: license(result.license_version ?? ''),
              licenseUrl: isWebUrl(result.license_url) ? result.license_url : '',
              previewUrl: previewUrlOf(result.url, result.width),
              imageUrl: resizedUrl(result.url, result.width),
            },
          ];
        })
        .slice(0, PER_SEARCH);
    },
  };
}

/**
 * The sources to try, in order: real places, people and events are likelier in Openverse, and
 * general scenes look better from Pexels.
 */
export function sourcesFor({
  pexels,
  openverse,
}: Pick<PhotoSettings, 'pexels' | 'openverse'>): (real: boolean) => PhotoSource[] {
  const stock = pexels ? [createPexelsSource(pexels)] : [];
  const open = openverse ? [createOpenverseSource(openverse)] : [];
  return (real) => (real ? [...open, ...stock] : [...stock, ...open]);
}
