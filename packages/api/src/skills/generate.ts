import crypto from 'crypto';
import { logger } from '@librechat/data-schemas';
import { initializeModel } from '@librechat/agents';
import { EModelEndpoint } from 'librechat-data-provider';
import type { ClientOptions, Providers } from '@librechat/agents';
import type { AppConfig, IUser } from '@librechat/data-schemas';
import type { TSkillDraft } from 'librechat-data-provider';
import type { Response } from 'express';
import type { EndpointDbMethods, ServerRequest } from '~/types';
import type { TxMetadata } from '~/agents/transactions';
import {
  toSkillDraft,
  extractReplyText,
  parseBuilderInput,
  buildBuilderMessage,
  SKILL_BUILDER_PROMPT,
  SKILL_BUILDER_MAX_OUTPUT_TOKENS,
} from './builder';
import { buildSideCallClientOptions } from '~/agents/activityLabels/host';
import { getProviderConfig } from '~/endpoints/config/providers';
import { resolveConfigHeaders } from '~/utils/headers';
import { createSafeUser } from '~/utils/env';

/** Abort a draft that takes longer than this; the dialog shows an error instead of hanging. */
const SKILL_BUILDER_TIMEOUT_MS = 90_000;

const USAGE_CONTEXT = 'skill_builder';

type BuilderMessage = { role: 'system' | 'user'; content: string };

/** The slice of a chat model the builder uses. */
export interface BuilderModel {
  invoke: (
    messages: BuilderMessage[],
    config?: { signal?: AbortSignal },
  ) => Promise<{ content?: unknown; usage_metadata?: BuilderUsage }>;
}

interface BuilderUsage {
  input_tokens?: number;
  output_tokens?: number;
}

export interface SkillBuilderConfig {
  endpoint: string;
  model: string;
}

export interface SkillGenerateDeps {
  db: EndpointDbMethods;
  spendTokens: (
    txData: TxMetadata,
    usage: { promptTokens?: number; completionTokens?: number },
  ) => Promise<unknown>;
  /** Builds the chat model. Defaults to the agents SDK; tests pass a stand-in for the provider. */
  createModel?: (provider: Providers, clientOptions: ClientOptions) => BuilderModel;
}

/** `endpoints.agents.skills.builder` from the app config, or `undefined` when the feature is off. */
export function getSkillBuilderConfig(appConfig?: AppConfig): SkillBuilderConfig | undefined {
  return appConfig?.endpoints?.[EModelEndpoint.agents]?.skills?.builder;
}

function defaultCreateModel(provider: Providers, clientOptions: ClientOptions): BuilderModel {
  return initializeModel({
    provider,
    clientOptions: { ...clientOptions, streaming: false } as ClientOptions,
  }) as BuilderModel;
}

async function resolveBuilderModel(
  req: ServerRequest,
  builder: SkillBuilderConfig,
  db: EndpointDbMethods,
) {
  const providerConfig = getProviderConfig({ provider: builder.endpoint, appConfig: req.config });
  const options = await providerConfig.getOptions({
    req,
    endpoint: builder.endpoint,
    model_parameters: { model: builder.model },
    db,
  });
  const { provider, clientOptions } = buildSideCallClientOptions({
    endpoint: builder.endpoint,
    model: builder.model,
    provider: (options.provider ?? providerConfig.overrideProvider) as Providers,
    llmConfig: options.llmConfig,
    configOptions: options.configOptions,
    maxOutputTokens: SKILL_BUILDER_MAX_OUTPUT_TOKENS,
  });
  resolveConfigHeaders({
    llmConfig: clientOptions,
    user: createSafeUser(req.user as IUser | undefined),
    body: {},
  });
  return {
    provider,
    clientOptions: clientOptions as ClientOptions,
    endpointTokenConfig: options.endpointTokenConfig,
  };
}

/**
 * POST `/api/skills/generate`: drafts a SKILL.md from the user's description
 * (or revises an earlier draft) and returns it for review. Saves nothing — the
 * user creates the skill through the normal create endpoint, so permissions,
 * validation and tenancy stay in one place.
 */
export function createGenerateHandler(
  deps: SkillGenerateDeps,
): (req: ServerRequest, res: Response) => Promise<Response> {
  const { db, spendTokens, createModel = defaultCreateModel } = deps;

  return async function generateHandler(req: ServerRequest, res: Response): Promise<Response> {
    const user = req.user;
    if (!user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const builder = getSkillBuilderConfig(req.config);
    if (!builder) {
      return res.status(404).json({ error: 'The skill builder is not enabled' });
    }
    const parsed = parseBuilderInput(req.body);
    if ('error' in parsed) {
      return res.status(400).json({ error: parsed.error });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SKILL_BUILDER_TIMEOUT_MS);
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClose);
    try {
      const { provider, clientOptions, endpointTokenConfig } = await resolveBuilderModel(
        req,
        builder,
        db,
      );
      const model = createModel(provider, clientOptions);
      const response = await model.invoke(
        [
          { role: 'system', content: SKILL_BUILDER_PROMPT },
          { role: 'user', content: buildBuilderMessage(parsed.input) },
        ],
        { signal: controller.signal },
      );

      const usage = response.usage_metadata;
      if (usage?.input_tokens != null || usage?.output_tokens != null) {
        const tenantId = user.tenantId;
        await spendTokens(
          {
            user: user.id,
            model: builder.model,
            providerKey: builder.endpoint,
            context: USAGE_CONTEXT,
            conversationId: USAGE_CONTEXT,
            requestKey: `${USAGE_CONTEXT}:${crypto.randomUUID()}`,
            balance: req.config?.balance,
            transactions: req.config?.transactions,
            endpointTokenConfig,
            ...(tenantId && { tenantId, requireTenant: true }),
          },
          { promptTokens: usage.input_tokens, completionTokens: usage.output_tokens },
        ).catch((error: unknown) =>
          logger.error('[skills/generate] Failed to record usage', error),
        );
      }

      const draft: TSkillDraft | null = toSkillDraft(extractReplyText(response.content));
      if (!draft) {
        logger.warn('[skills/generate] Model reply was not a valid SKILL.md', {
          model: builder.model,
        });
        return res
          .status(422)
          .json({ error: 'The draft could not be used. Try again or reword the description.' });
      }
      return res.status(200).json(draft);
    } catch (error) {
      if (controller.signal.aborted) {
        return res.status(504).json({ error: 'Drafting the skill took too long. Try again.' });
      }
      logger.error('[skills/generate] Error drafting skill', error);
      return res.status(502).json({ error: 'Could not draft the skill. Try again.' });
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
  };
}
