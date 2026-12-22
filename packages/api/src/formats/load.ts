import path from 'path';
import { tenantStorage } from '@librechat/data-schemas';
import { formatSpecSchema } from 'librechat-data-provider';
import type { KbFormatMethods, KbMethods } from '@librechat/data-schemas';
import type { KbFileStore } from '~/kb/store';
import type { LoadedFormat } from './tool';
import { TEMPLATE_DOCX } from './draft';

export interface FormatLoaderDeps {
  methods: Pick<KbFormatMethods, 'getApprovedKbFormat'> & Pick<KbMethods, 'getKbDocumentVersion'>;
  store: Pick<KbFileStore, 'read'>;
}

/**
 * Reads an approved format with its files. The tenant comes from the signed-in user, never from
 * the model, so a format id of another institution is simply not found.
 */
export type FormatLoader = (tenantId: string, formatId: string) => Promise<LoadedFormat | null>;

export function createFormatLoader({ methods, store }: FormatLoaderDeps): FormatLoader {
  return (tenantId: string, formatId: string): Promise<LoadedFormat | null> =>
    tenantStorage.run({ tenantId }, async () => {
      const format = await methods.getApprovedKbFormat(tenantId, formatId);
      const parsed = formatSpecSchema.safeParse(format?.spec);
      if (!format || !parsed.success) {
        return null;
      }
      const stored = format.assets ?? [];
      const template = stored.find((asset) => asset.name === TEMPLATE_DOCX);
      let original: LoadedFormat['original'] = null;
      if (parsed.data.kind === 'docx-fill' && template) {
        original = { extension: '.docx', buffer: await store.read(template.fileRef) };
      } else if (parsed.data.kind === 'xlsx-cells' || parsed.data.kind === 'docx-fill') {
        const version = await methods.getKbDocumentVersion(
          String(format.documentId),
          format.version,
        );
        if (!version) {
          return null;
        }
        original = {
          extension:
            path.extname(version.filename).toLowerCase() ||
            (parsed.data.kind === 'docx-fill' ? '.docx' : '.xlsx'),
          buffer: await store.read(version.fileRef),
        };
      }
      const assets = await Promise.all(
        stored
          .filter((asset) => asset !== template)
          .map(async (asset) => ({
            name: asset.name,
            buffer: await store.read(asset.fileRef),
          })),
      );
      return { id: String(format._id), name: format.name, spec: parsed.data, original, assets };
    });
}
