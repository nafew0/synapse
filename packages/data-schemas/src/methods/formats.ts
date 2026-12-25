import type { Model, Types } from 'mongoose';
import type { IKbFormat, IKbFormatDoc, IKbFormatAsset } from '~/types';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export type KbFormatUpdate = Partial<
  Pick<
    IKbFormat,
    | 'version'
    | 'kind'
    | 'status'
    | 'name'
    | 'category'
    | 'usedFor'
    | 'spec'
    | 'assets'
    | 'error'
    | 'checks'
  >
>;

export type KbFormatCatalogEntry = {
  id: string;
  name: string;
  category: string;
  usedFor: string;
  kind: NonNullable<IKbFormat['kind']>;
};

export interface KbFormatMethods {
  /**
   * Starts (or restarts) drafting a document's format from one of its versions. A format that was
   * approved stays approved, and keeps serving members, until the new draft is approved.
   */
  startKbFormatDraft(input: {
    documentId: string;
    version: number;
    name: string;
    /** The admin's category, when they chose one at upload. */
    category?: string;
    createdBy?: string | null;
  }): Promise<IKbFormat>;
  getKbFormat(formatId: string): Promise<IKbFormat | null>;
  getKbFormatByDocument(documentId: string): Promise<IKbFormat | null>;
  listKbFormats(): Promise<IKbFormat[]>;
  updateKbFormat(formatId: string, update: KbFormatUpdate): Promise<IKbFormat | null>;
  /** Null when the format has no spec or no "used for" text yet. */
  approveKbFormat(formatId: string, approvedBy?: string | null): Promise<IKbFormat | null>;
  /** Removes the format and returns its asset files for the caller to delete. */
  deleteKbFormat(formatId: string): Promise<{ assets: IKbFormatAsset[] } | null>;
  deleteKbFormatsOfDocument(documentId: string): Promise<{ assets: IKbFormatAsset[] }>;
  /** Approved formats of a tenant, for the chat prompt; read on every turn, so one indexed query. */
  listApprovedKbFormats(tenantId: string): Promise<KbFormatCatalogEntry[]>;
  getApprovedKbFormat(tenantId: string, formatId: string): Promise<IKbFormat | null>;
}

const requireTenant = (): string => {
  const tenantId = getTenantId();
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
    throw new Error('Formats need an institution (tenant) context');
  }
  return tenantId;
};

const isObjectId = (id: string): boolean => /^[a-f0-9]{24}$/i.test(id);

export function createKbFormatMethods(mongoose: typeof import('mongoose')): KbFormatMethods {
  const formats = () => mongoose.models.KbFormat as Model<IKbFormatDoc>;

  async function startKbFormatDraft({
    documentId,
    version,
    name,
    category,
    createdBy = null,
  }: {
    documentId: string;
    version: number;
    name: string;
    category?: string;
    createdBy?: string | null;
  }): Promise<IKbFormat> {
    const tenantId = requireTenant();
    const existing = await formats().findOne({ documentId }).lean<IKbFormat>();
    if (!existing) {
      const created = await formats().create({
        tenantId,
        documentId,
        version,
        name,
        ...(category ? { category } : {}),
        status: 'drafting',
        createdBy,
      });
      return created.toObject() as IKbFormat;
    }
    const drafting =
      existing.status === 'approved' ? { version } : { version, status: 'drafting', error: null };
    const updated = await formats()
      .findOneAndUpdate({ _id: existing._id }, { $set: drafting }, { returnDocument: 'after' })
      .lean<IKbFormat>();
    return updated ?? existing;
  }

  const getKbFormat = (formatId: string) =>
    isObjectId(formatId) ? formats().findById(formatId).lean<IKbFormat>() : Promise.resolve(null);

  const getKbFormatByDocument = (documentId: string) =>
    isObjectId(documentId)
      ? formats().findOne({ documentId }).lean<IKbFormat>()
      : Promise.resolve(null);

  const listKbFormats = () => formats().find({}).sort({ updatedAt: -1 }).lean<IKbFormat[]>();

  const updateKbFormat = (formatId: string, update: KbFormatUpdate) =>
    isObjectId(formatId)
      ? formats()
          .findOneAndUpdate({ _id: formatId }, { $set: update }, { returnDocument: 'after' })
          .lean<IKbFormat>()
      : Promise.resolve(null);

  async function approveKbFormat(
    formatId: string,
    approvedBy: string | null = null,
  ): Promise<IKbFormat | null> {
    if (!isObjectId(formatId)) {
      return null;
    }
    return formats()
      .findOneAndUpdate(
        {
          _id: formatId,
          status: { $in: ['draft', 'approved'] },
          spec: { $ne: null },
          usedFor: { $regex: /\S/ },
        },
        { $set: { status: 'approved', approvedBy, approvedAt: new Date(), error: null } },
        { returnDocument: 'after' },
      )
      .lean<IKbFormat>();
  }

  async function deleteKbFormat(formatId: string): Promise<{ assets: IKbFormatAsset[] } | null> {
    if (!isObjectId(formatId)) {
      return null;
    }
    const removed = await formats().findOneAndDelete({ _id: formatId }).lean<IKbFormat>();
    return removed ? { assets: removed.assets ?? [] } : null;
  }

  async function deleteKbFormatsOfDocument(
    documentId: string,
  ): Promise<{ assets: IKbFormatAsset[] }> {
    const found = await formats().find({ documentId }).lean<IKbFormat[]>();
    if (found.length === 0) {
      return { assets: [] };
    }
    await formats().deleteMany({ documentId });
    return { assets: found.flatMap((format) => format.assets ?? []) };
  }

  async function listApprovedKbFormats(tenantId: string): Promise<KbFormatCatalogEntry[]> {
    const approved = await formats()
      .find({ tenantId, status: 'approved', kind: { $ne: null } })
      .sort({ name: 1 })
      .select('_id name category usedFor kind')
      .lean<
        Array<Pick<IKbFormat, 'name' | 'category' | 'usedFor' | 'kind'> & { _id: Types.ObjectId }>
      >();
    return approved.map(({ _id, name, category, usedFor, kind }) => ({
      id: String(_id),
      name,
      category,
      usedFor,
      kind: kind as KbFormatCatalogEntry['kind'],
    }));
  }

  const getApprovedKbFormat = (tenantId: string, formatId: string) =>
    isObjectId(formatId)
      ? formats().findOne({ _id: formatId, tenantId, status: 'approved' }).lean<IKbFormat>()
      : Promise.resolve(null);

  return {
    startKbFormatDraft,
    getKbFormat,
    getKbFormatByDocument,
    listKbFormats,
    updateKbFormat,
    approveKbFormat,
    deleteKbFormat,
    deleteKbFormatsOfDocument,
    listApprovedKbFormats,
    getApprovedKbFormat,
  };
}
