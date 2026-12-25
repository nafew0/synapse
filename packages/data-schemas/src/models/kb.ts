import { Model } from 'mongoose';
import type {
  IKbFormatDoc,
  IKbDocumentDoc,
  IKbIngestJobDoc,
  IKbStorageDailyDoc,
  IKbDocumentVersionDoc,
} from '~/types';
import {
  kbDocumentSchema,
  kbIngestJobSchema,
  kbStorageDailySchema,
  kbDocumentVersionSchema,
  kbFormatSchema,
} from '~/schema/kb';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

export function createKbDocumentModel(mongoose: typeof import('mongoose')): Model<IKbDocumentDoc> {
  applyTenantIsolation(kbDocumentSchema);
  return (
    mongoose.models.KbDocument ||
    mongoose.model<IKbDocumentDoc>('KbDocument', kbDocumentSchema, 'kbdocuments')
  );
}

export function createKbDocumentVersionModel(
  mongoose: typeof import('mongoose'),
): Model<IKbDocumentVersionDoc> {
  applyTenantIsolation(kbDocumentVersionSchema);
  return (
    mongoose.models.KbDocumentVersion ||
    mongoose.model<IKbDocumentVersionDoc>(
      'KbDocumentVersion',
      kbDocumentVersionSchema,
      'kbdocumentversions',
    )
  );
}

export function createKbIngestJobModel(
  mongoose: typeof import('mongoose'),
): Model<IKbIngestJobDoc> {
  applyTenantIsolation(kbIngestJobSchema);
  return (
    mongoose.models.KbIngestJob ||
    mongoose.model<IKbIngestJobDoc>('KbIngestJob', kbIngestJobSchema, 'kbingestjobs')
  );
}

export function createKbStorageDailyModel(
  mongoose: typeof import('mongoose'),
): Model<IKbStorageDailyDoc> {
  applyTenantIsolation(kbStorageDailySchema);
  return (
    mongoose.models.KbStorageDaily ||
    mongoose.model<IKbStorageDailyDoc>('KbStorageDaily', kbStorageDailySchema, 'kbstoragedailies')
  );
}

export function createKbFormatModel(mongoose: typeof import('mongoose')): Model<IKbFormatDoc> {
  applyTenantIsolation(kbFormatSchema);
  return (
    mongoose.models.KbFormat ||
    mongoose.model<IKbFormatDoc>('KbFormat', kbFormatSchema, 'kbformats')
  );
}
