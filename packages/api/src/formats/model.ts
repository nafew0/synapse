import { logger } from '@librechat/data-schemas';
import { createAxiosInstance } from '~/utils/axios';

const axios = createAxiosInstance();

export interface DraftModelOptions {
  /** An OpenAI-compatible base URL, such as OpenRouter's. */
  apiUrl: string;
  apiKey: string;
  textModel: string;
  visionModel: string;
  timeoutMs: number;
}

const DEFAULT_API_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_TEXT_MODEL = 'anthropic/claude-haiku-5.5';
/** The Office Assistant's own model: it reads page pictures as well as text. */
const DEFAULT_VISION_MODEL = 'anthropic/claude-haiku-5.5';
const DEFAULT_TIMEOUT_MS = 300_000;
/** Room for a whole spec after high-effort thinking. */
const MAX_TOKENS = 32_000;

/**
 * Drafting runs on the platform's own key and is not charged to the institution (decision 13 in
 * docs/institution-formats-plan.md). Null when no key is configured, so drafting reports why.
 */
export function resolveDraftModelOptions(
  env: NodeJS.ProcessEnv = process.env,
): DraftModelOptions | null {
  const apiKey = env.FORMATS_DRAFT_API_KEY || env.OPENROUTER_KEY || env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return null;
  }
  return {
    apiUrl: env.FORMATS_DRAFT_API_URL || DEFAULT_API_URL,
    apiKey,
    textModel: env.FORMATS_DRAFT_MODEL || DEFAULT_TEXT_MODEL,
    visionModel: env.FORMATS_VISION_MODEL || DEFAULT_VISION_MODEL,
    timeoutMs: Number(env.FORMATS_DRAFT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}

export interface DraftImage {
  mimeType: string;
  base64: string;
}

export interface DraftMessage {
  role: 'system' | 'user' | 'assistant';
  text: string;
  image?: DraftImage;
}

interface ChatReply {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}

/** The first complete JSON object in a reply, tolerating code fences and prose around it. */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('The model did not answer with a JSON object');
  }
  return JSON.parse(text.slice(start, end + 1));
}

const toContent = ({ text, image }: DraftMessage) =>
  image
    ? [
        { type: 'text', text },
        { type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.base64}` } },
      ]
    : text;

/** One chat completion asked for JSON; returns the parsed object and the reply text. */
export async function askForJson(
  options: DraftModelOptions,
  model: string,
  messages: DraftMessage[],
  effort?: 'low' | 'medium' | 'high',
): Promise<{ json: unknown; reply: string }> {
  const { data } = await axios.post<ChatReply>(
    `${options.apiUrl.replace(/\/$/, '')}/chat/completions`,
    {
      model,
      ...(effort ? { reasoning: { effort } } : { temperature: 0 }),
      max_tokens: MAX_TOKENS,
      messages: messages.map((message) => ({ role: message.role, content: toContent(message) })),
      response_format: { type: 'json_object' },
      usage: { include: true },
    },
    { timeout: options.timeoutMs, headers: { Authorization: `Bearer ${options.apiKey}` } },
  );
  const reply = data.choices?.[0]?.message?.content ?? '';
  const usage = data.usage;
  logger.info(
    `[formats/draft] ${model}${effort ? ` effort=${effort}` : ''} prompt=${usage?.prompt_tokens ?? '?'} completion=${usage?.completion_tokens ?? '?'} cost=${usage?.cost ?? '?'} (platform, not charged)`,
  );
  return { json: extractJsonObject(reply), reply };
}
