import { formatSpecSchema, FORMAT_USED_FOR_MAX } from 'librechat-data-provider';
import { logger, tenantStorage } from '@librechat/data-schemas';
import type { IKbFormat, KbFormatMethods, KbMethods } from '@librechat/data-schemas';
import type { TKbFormat } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import type { FormatDrafter } from '~/formats/draft';
import type { KbFileStore } from '~/kb/store';
import { FORMAT_SOURCE_TYPES, FORMAT_UNSUPPORTED_MESSAGE } from '~/formats/draft';
import { forgetInstitutionFormats } from '~/formats/catalog';

type FormatRequest = Request & { user?: { id?: string } };

export interface AdminFormatDeps {
  methods: Pick<
    KbFormatMethods,
    | 'startKbFormatDraft'
    | 'getKbFormat'
    | 'getKbFormatByDocument'
    | 'listKbFormats'
    | 'updateKbFormat'
    | 'approveKbFormat'
    | 'deleteKbFormat'
    | 'deleteKbFormatsOfDocument'
  > &
    Pick<KbMethods, 'getKbDocument' | 'getKbDocumentVersion'>;
  store: KbFileStore;
  drafter: FormatDrafter;
  resolveTenant(req: Request, res: Response): string | null;
}

class FormatRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const isId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id);

export const toFormatView = (format: IKbFormat): TKbFormat => ({
  id: String(format._id),
  documentId: String(format.documentId),
  version: format.version,
  kind: format.kind ?? null,
  status: format.status,
  name: format.name,
  category: format.category ?? '',
  usedFor: format.usedFor ?? '',
  spec: (format.spec as TKbFormat['spec']) ?? null,
  assets: (format.assets ?? []).map((asset) => asset.name),
  error: format.error ?? null,
  checks: format.checks ?? [],
  approvedAt: format.approvedAt ? new Date(format.approvedAt).toISOString() : null,
  createdAt: format.createdAt ? new Date(format.createdAt).toISOString() : undefined,
  updatedAt: format.updatedAt ? new Date(format.updatedAt).toISOString() : undefined,
});

/** The hooks the knowledge base handlers call, so an upload can become a format. */
export interface KbFormatHooks {
  /** Whether a file of this type may be uploaded only to be a format (pictures of a page). */
  formatOnlyType(mimeType: string): boolean;
  /** Starts drafting a format from a document's version. */
  startDraft(input: {
    tenantId: string;
    documentId: string;
    version: number;
    title: string;
    buffer: Buffer;
    mimeType: string;
    userId: string | null;
  }): Promise<IKbFormat>;
  /** A new version of a document that is a format: drafts it again. */
  afterNewVersion(input: {
    tenantId: string;
    documentId: string;
    version: number;
    title: string;
    buffer: Buffer;
    mimeType: string;
  }): Promise<void>;
  afterDelete(tenantId: string, documentId: string): Promise<void>;
}

export function createKbFormatHooks(deps: Omit<AdminFormatDeps, 'resolveTenant'>): KbFormatHooks {
  const { methods, store, drafter } = deps;

  const runDraft = (input: Parameters<FormatDrafter['draft']>[0]) => {
    drafter.draft(input).catch((error: Error) => {
      logger.error(`[formats] drafting ${input.formatId} stopped: ${error.message}`);
    });
  };

  const startDraft: KbFormatHooks['startDraft'] = async (input) => {
    const format = await methods.startKbFormatDraft({
      documentId: input.documentId,
      version: input.version,
      name: input.title,
      createdBy: input.userId,
    });
    forgetInstitutionFormats(input.tenantId);
    runDraft({
      tenantId: input.tenantId,
      formatId: String(format._id),
      buffer: input.buffer,
      mimeType: input.mimeType,
      title: input.title,
    });
    return format;
  };

  return {
    formatOnlyType: (mimeType) => mimeType.startsWith('image/') && !!FORMAT_SOURCE_TYPES[mimeType],
    startDraft,
    async afterNewVersion(input) {
      const existing = await methods.getKbFormatByDocument(input.documentId);
      if (existing) {
        await startDraft({ ...input, userId: null });
      }
    },
    async afterDelete(tenantId, documentId) {
      const { assets } = await methods.deleteKbFormatsOfDocument(documentId);
      await Promise.all(assets.map((asset) => store.remove(asset.fileRef).catch(() => undefined)));
      forgetInstitutionFormats(tenantId);
    },
  };
}

type Handler = (req: Request, res: Response) => Promise<void>;

export interface AdminFormatHandlers {
  list: Handler;
  get: Handler;
  create: Handler;
  update: Handler;
  approve: Handler;
  redraft: Handler;
  remove: Handler;
  asset: Handler;
}

export function createAdminFormatHandlers(deps: AdminFormatDeps): AdminFormatHandlers {
  const { methods, store } = deps;
  const hooks = createKbFormatHooks(deps);

  const scoped =
    (handler: (req: FormatRequest, res: Response, tenantId: string) => Promise<unknown>) =>
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = deps.resolveTenant(req, res);
      if (!tenantId) {
        return;
      }
      try {
        await tenantStorage.run({ tenantId }, () => handler(req as FormatRequest, res, tenantId));
      } catch (error) {
        if (error instanceof FormatRequestError) {
          res.status(error.status).json({ error: error.message });
          return;
        }
        logger.error('[admin/formats] request failed', error);
        res.status(500).json({ error: 'Format request failed' });
      }
    };

  const findFormat = async (id: unknown) => {
    const format = isId(id) ? await methods.getKbFormat(id) : null;
    if (!format) {
      throw new FormatRequestError(404, 'Format not found');
    }
    return format;
  };

  /** The document's latest version, which a format is drafted from. */
  const latestVersion = async (documentId: unknown) => {
    const document = isId(documentId) ? await methods.getKbDocument(documentId) : null;
    if (!document) {
      throw new FormatRequestError(404, 'Document not found');
    }
    const version = await methods.getKbDocumentVersion(
      String(document._id),
      document.latestVersion,
    );
    if (!version) {
      throw new FormatRequestError(404, 'Document version not found');
    }
    if (!FORMAT_SOURCE_TYPES[version.mimeType]) {
      throw new FormatRequestError(400, FORMAT_UNSUPPORTED_MESSAGE);
    }
    return { document, version };
  };

  const list = scoped(async (_req, res) => {
    const formats = await methods.listKbFormats();
    res.json({ formats: formats.map(toFormatView) });
  });

  const get = scoped(async (req, res) => {
    res.json({ format: toFormatView(await findFormat(req.params.formatId)) });
  });

  const create = scoped(async (req, res, tenantId) => {
    const { document, version } = await latestVersion(req.params.documentId);
    const format = await hooks.startDraft({
      tenantId,
      documentId: String(document._id),
      version: version.version,
      title: document.title,
      buffer: await store.read(version.fileRef),
      mimeType: version.mimeType,
      userId: req.user?.id ?? null,
    });
    res.status(202).json({ format: toFormatView(format) });
  });

  const redraft = scoped(async (req, res, tenantId) => {
    const existing = await findFormat(req.params.formatId);
    const { document, version } = await latestVersion(String(existing.documentId));
    const format = await hooks.startDraft({
      tenantId,
      documentId: String(document._id),
      version: version.version,
      title: existing.name,
      buffer: await store.read(version.fileRef),
      mimeType: version.mimeType,
      userId: req.user?.id ?? null,
    });
    res.status(202).json({ format: toFormatView(format) });
  });

  const update = scoped(async (req, res, tenantId) => {
    const existing = await findFormat(req.params.formatId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const update: Parameters<KbFormatMethods['updateKbFormat']>[1] = {};
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        throw new FormatRequestError(400, 'The name cannot be empty');
      }
      update.name = name.slice(0, 200);
    }
    if (body.category !== undefined) {
      update.category = String(body.category).trim().toLowerCase().slice(0, 60);
    }
    if (body.usedFor !== undefined) {
      const usedFor = String(body.usedFor).trim();
      if (usedFor.length > FORMAT_USED_FOR_MAX) {
        throw new FormatRequestError(
          400,
          `"Used for" can be at most ${FORMAT_USED_FOR_MAX} characters`,
        );
      }
      update.usedFor = usedFor;
    }
    if (body.spec !== undefined) {
      const parsed = formatSpecSchema.safeParse(body.spec);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new FormatRequestError(
          400,
          `Invalid format: ${issue.path.join('.')}: ${issue.message}`,
        );
      }
      update.spec = parsed.data;
      update.kind = parsed.data.kind;
      if (existing.status === 'approved') {
        update.status = 'draft';
      }
    }
    const format = await methods.updateKbFormat(String(existing._id), update);
    forgetInstitutionFormats(tenantId);
    res.json({ format: toFormatView(format!) });
  });

  const approve = scoped(async (req, res, tenantId) => {
    const existing = await findFormat(req.params.formatId);
    const format = await methods.approveKbFormat(String(existing._id), req.user?.id ?? null);
    if (!format) {
      const reason = !(existing.usedFor ?? '').trim()
        ? 'Write what this format is used for before approving it'
        : 'Only a drafted format can be approved';
      throw new FormatRequestError(409, reason);
    }
    forgetInstitutionFormats(tenantId);
    res.json({ format: toFormatView(format) });
  });

  const remove = scoped(async (req, res, tenantId) => {
    const existing = await findFormat(req.params.formatId);
    const removed = await methods.deleteKbFormat(String(existing._id));
    await Promise.all(
      (removed?.assets ?? []).map((asset) => store.remove(asset.fileRef).catch(() => undefined)),
    );
    forgetInstitutionFormats(tenantId);
    res.status(204).end();
  });

  const asset = scoped(async (req, res) => {
    const existing = await findFormat(req.params.formatId);
    const found = (existing.assets ?? []).find((item) => item.name === req.params.name);
    if (!found) {
      throw new FormatRequestError(404, 'Asset not found');
    }
    res.type(found.name.endsWith('.png') ? 'image/png' : 'application/octet-stream');
    res.send(await store.read(found.fileRef));
  });

  return { list, get, create, update, approve, redraft, remove, asset };
}
