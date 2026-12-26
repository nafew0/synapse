const DEFAULT_MODEL = 'openai/gpt-6-luna';
const DEFAULT_MODEL_API_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_PEXELS_URL = 'https://api.pexels.com/v1';
const DEFAULT_OPENVERSE_URL = 'https://api.openverse.org/v1';
const DEFAULT_MAX_PER_TURN = 8;

export interface OpenverseSettings {
  url: string;
  clientId: string;
  clientSecret: string;
}

export interface PexelsSettings {
  url: string;
  apiKey: string;
}

/** Looks at the photos found and picks one: an OpenAI-compatible API and a model that sees images. */
export interface PhotoJudgeSettings {
  apiUrl: string;
  apiKey: string;
  model: string;
}

export interface PhotoSettings {
  pexels: PexelsSettings | null;
  openverse: OpenverseSettings | null;
  judge: PhotoJudgeSettings | null;
  /** Photos looked for per chat turn. */
  maxPerTurn: number;
}

const given = (value: string | undefined): string | undefined =>
  value && !value.startsWith('${') ? value.trim() || undefined : undefined;

const withoutSlash = (url: string): string => url.replace(/\/+$/, '');

export function getPhotoSettings(env: NodeJS.ProcessEnv = process.env): PhotoSettings {
  const pexelsKey = given(env.PEXELS_API_KEY);
  const clientId = given(env.OPENVERSE_CLIENT_ID);
  const clientSecret = given(env.OPENVERSE_CLIENT_SECRET);
  const judgeKey =
    given(env.PHOTO_SEARCH_MODEL_KEY) ?? given(env.OPENROUTER_KEY) ?? given(env.OPENROUTER_API_KEY);
  const max = Number.parseInt(env.PHOTO_SEARCH_MAX ?? '', 10);
  return {
    pexels: pexelsKey
      ? { url: withoutSlash(given(env.PEXELS_API_URL) ?? DEFAULT_PEXELS_URL), apiKey: pexelsKey }
      : null,
    openverse:
      clientId && clientSecret
        ? {
            url: withoutSlash(given(env.OPENVERSE_API_URL) ?? DEFAULT_OPENVERSE_URL),
            clientId,
            clientSecret,
          }
        : null,
    judge: judgeKey
      ? {
          apiUrl: withoutSlash(given(env.PHOTO_SEARCH_MODEL_URL) ?? DEFAULT_MODEL_API_URL),
          apiKey: judgeKey,
          model: given(env.PHOTO_SEARCH_MODEL) ?? DEFAULT_MODEL,
        }
      : null,
    maxPerTurn: Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_PER_TURN,
  };
}

/**
 * Whether photos can be found: a source, a model to check them, and the web reader, which is the
 * only way images are fetched. An unchecked photo is never used, so without a model there is no tool.
 */
export function isPhotoSearchConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const { pexels, openverse, judge } = getPhotoSettings(env);
  return Boolean((pexels || openverse) && judge && given(env.WEB_READER_URL));
}
