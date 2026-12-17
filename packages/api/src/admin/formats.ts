import path from 'path';
import { formatSpecSchema, FORMAT_USED_FOR_MAX } from 'librechat-data-provider';
import { logger, tenantStorage } from '@librechat/data-schemas';
import type { IKbFormat, KbFormatMethods, KbMethods } from '@librechat/data-schemas';
import type { FormatFieldSource, TFormatSpec, TKbFormat } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import type { FormatDrafter } from '~/formats/draft';
import type { KbFileStore } from '~/kb/store';
import { FORMAT_SOURCE_TYPES, FORMAT_UNSUPPORTED_MESSAGE, TEMPLATE_DOCX } from '~/formats/draft';
import { forgetInstitutionFormats } from '~/formats/catalog';
import { firstPageThumbnail } from '~/formats/thumbnail';
import {
  addSheetField,
  addWordField,
  FieldChangeError,
  removeField,
  retagWordFile,
  updateField,
} from '~/formats/fields';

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

/** An Excel format keeps no copy of its own: this name serves the uploaded workbook it was drafted from. */
export const TEMPLATE_XLSX = 'template.xlsx';
/** A picture of the uploaded file's first page, drawn on request. */
export const THUMBNAIL = 'thumbnail.png';
/** `source.docx`, `source.pdf`…: the uploaded file itself, under its own extension. */
export const SOURCE = 'source';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const assetNames = (format: IKbFormat): string[] => {
  const names = (format.assets ?? []).map((asset) => asset.name);
  return format.kind === 'xlsx-cells' && !names.includes(TEMPLATE_XLSX)
    ? [TEMPLATE_XLSX, ...names]
    : names;
};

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
  assets: assetNames(format),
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
    /** Set when the admin named the format and chose its category at upload: both are kept as given. */
    category?: string;
    /** The uploaded file's name, shown to the drafter when the admin named the format. */
    filename?: string;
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

  /** Drafts in the background; a name and category the admin chose are put back once the draft is written. */
  const runDraft = (
    input: Parameters<FormatDrafter['draft']>[0],
    chosen?: { name: string; category: string },
  ) => {
    drafter
      .draft(input)
      .then(async () => {
        if (!chosen) {
          return;
        }
        await tenantStorage.run({ tenantId: input.tenantId }, () =>
          methods.updateKbFormat(input.formatId, chosen),
        );
        forgetInstitutionFormats(input.tenantId);
      })
      .catch((error: Error) => {
        logger.error(`[formats] drafting ${input.formatId} stopped: ${error.message}`);
      });
  };

  const startDraft: KbFormatHooks['startDraft'] = async (input) => {
    const format = await methods.startKbFormatDraft({
      documentId: input.documentId,
      version: input.version,
      name: input.title,
      category: input.category,
      createdBy: input.userId,
    });
    forgetInstitutionFormats(input.tenantId);
    const chosen = input.category ? { name: input.title, category: input.category } : undefined;
    runDraft(
      {
        tenantId: input.tenantId,
        formatId: String(format._id),
        buffer: input.buffer,
        mimeType: input.mimeType,
        title: chosen && input.filename ? input.filename : input.title,
      },
      chosen,
    );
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
  addField: Handler;
  updateField: Handler;
  removeField: Handler;
}

/** What the console sends to add a field: a label, and text selected in a Word template or one cell of a form. */
interface FieldBody {
  label?: unknown;
  source?: unknown;
  blank?: unknown;
  text?: unknown;
  paragraph?: unknown;
  occurrence?: unknown;
  offset?: unknown;
  cell?: unknown;
}

const readDetails = (body: FieldBody) => ({
  label: typeof body.label === 'string' ? body.label : '',
  source: Array.isArray(body.source)
    ? (body.source.filter((s) => typeof s === 'string') as FormatFieldSource[])
    : undefined,
  blank: typeof body.blank === 'boolean' ? body.blank : undefined,
});

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : -1;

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
        if (error instanceof FieldChangeError) {
          res.status(400).json({ error: error.message });
          return;
        }
        logger.error('[admin/formats] request failed', error);
        res.status(500).json({ error: 'Template request failed' });
      }
    };

  const findFormat = async (id: unknown) => {
    const format = isId(id) ? await methods.getKbFormat(id) : null;
    if (!format) {
      throw new FormatRequestError(404, 'Template not found');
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
          `Invalid template: ${issue.path.join('.')}: ${issue.message}`,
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
        ? 'Write what this template is used for before approving it'
        : 'Only a drafted template can be approved';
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
    if (!found && (req.params.name === THUMBNAIL || req.params.name.startsWith(`${SOURCE}.`))) {
      const version = await methods.getKbDocumentVersion(
        String(existing.documentId),
        existing.version,
      );
      const extension = version ? path.extname(version.filename).toLowerCase() : '';
      if (version && req.params.name === `${SOURCE}${extension}`) {
        res.type(version.mimeType);
        res.send(await store.read(version.fileRef));
        return;
      }
      const png =
        version && req.params.name === THUMBNAIL
          ? await firstPageThumbnail({
              fileRef: version.fileRef,
              filename: version.filename,
              mimeType: version.mimeType,
              read: () => store.read(version.fileRef),
            })
          : null;
      if (!png) {
        throw new FormatRequestError(404, 'Asset not found');
      }
      res.set('Cache-Control', 'private, max-age=300');
      res.type('image/png');
      res.send(png);
      return;
    }
    if (!found && req.params.name === TEMPLATE_XLSX && existing.kind === 'xlsx-cells') {
      const version = await methods.getKbDocumentVersion(
        String(existing.documentId),
        existing.version,
      );
      if (!version) {
        throw new FormatRequestError(404, 'Asset not found');
      }
      res.type(XLSX_TYPE);
      res.send(await store.read(version.fileRef));
      return;
    }
    if (!found) {
      throw new FormatRequestError(404, 'Asset not found');
    }
    res.type(found.name.endsWith('.png') ? 'image/png' : 'application/octet-stream');
    res.send(await store.read(found.fileRef));
  });

  /** A format whose fields the admin may change: drafted or in use, with a spec. */
  const editable = async (id: unknown) => {
    const format = await findFormat(id);
    if ((format.status !== 'draft' && format.status !== 'approved') || !format.spec) {
      throw new FormatRequestError(
        409,
        'Wait until the template is drafted before changing its fields',
      );
    }
    return { format, spec: format.spec as TFormatSpec };
  };

  const uploadedFile = async (format: IKbFormat) => {
    const version = await methods.getKbDocumentVersion(String(format.documentId), format.version);
    if (!version) {
      throw new FormatRequestError(404, 'The uploaded file is missing');
    }
    return store.read(version.fileRef);
  };

  /**
   * Saves changed fields. A changed Word template replaces the old file. A format in use goes back
   * to review, so members only get it once the admin approves the change.
   */
  const saveFields = async (
    format: IKbFormat,
    tenantId: string,
    spec: TFormatSpec,
    template?: Buffer,
  ) => {
    const old = (format.assets ?? []).find((item) => item.name === TEMPLATE_DOCX);
    let assets = format.assets ?? [];
    if (template) {
      const fileRef = await store.save({ tenantId, extension: '.docx', buffer: template });
      assets = [
        ...assets.filter((item) => item.name !== TEMPLATE_DOCX),
        { name: TEMPLATE_DOCX, fileRef },
      ];
    }
    const saved = await methods.updateKbFormat(String(format._id), {
      spec,
      assets,
      ...(format.status === 'approved' ? { status: 'draft' as const } : {}),
    });
    if (template && old) {
      await store.remove(old.fileRef).catch(() => undefined);
    }
    forgetInstitutionFormats(tenantId);
    return saved!;
  };

  const addField = scoped(async (req, res, tenantId) => {
    const { format, spec } = await editable(req.params.formatId);
    const body = (req.body ?? {}) as FieldBody;
    const details = readDetails(body);
    if (spec.kind === 'xlsx-cells') {
      const added = addSheetField(spec, typeof body.cell === 'string' ? body.cell : '', details);
      const saved = await saveFields(format, tenantId, added.spec);
      res.status(201).json({ format: toFormatView(saved), field: added.field });
      return;
    }
    const template = (format.assets ?? []).find((item) => item.name === TEMPLATE_DOCX);
    if (spec.kind !== 'docx-fill' || !template) {
      throw new FormatRequestError(409, 'Fields can be added to a Word or Excel template only');
    }
    const added = await addWordField({
      original: await uploadedFile(format),
      template: await store.read(template.fileRef),
      spec,
      details,
      selection: {
        text: typeof body.text === 'string' ? body.text : '',
        paragraph: typeof body.paragraph === 'string' ? body.paragraph : '',
        occurrence: count(body.occurrence),
        offset: count(body.offset),
      },
    });
    const saved = await saveFields(format, tenantId, added.spec, added.buffer);
    res.status(201).json({ format: toFormatView(saved), field: added.field });
  });

  const changeField = scoped(async (req, res, tenantId) => {
    const { format, spec } = await editable(req.params.formatId);
    const next = updateField(spec, req.params.field, readDetails((req.body ?? {}) as FieldBody));
    res.json({ format: toFormatView(await saveFields(format, tenantId, next)) });
  });

  const dropField = scoped(async (req, res, tenantId) => {
    const { format, spec } = await editable(req.params.formatId);
    const next = removeField(spec, req.params.field);
    const template =
      next.kind === 'docx-fill' ? await retagWordFile(await uploadedFile(format), next) : undefined;
    res.json({ format: toFormatView(await saveFields(format, tenantId, next, template)) });
  });

  return {
    list,
    get,
    create,
    update,
    approve,
    redraft,
    remove,
    asset,
    addField,
    updateField: changeField,
    removeField: dropField,
  };
}
