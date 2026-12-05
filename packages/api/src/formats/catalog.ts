import type { KbFormatCatalogEntry } from '@librechat/data-schemas';

const TTL_MS = 60_000;

const cache = new Map<string, { catalog: KbFormatCatalogEntry[]; expires: number }>();

/**
 * A tenant's approved formats, cached for a minute: read on every chat turn. Empty means the
 * tenant has none and the tool is not offered.
 */
export async function getInstitutionFormatCatalog(
  tenantId: string | undefined | null,
  load: (tenantId: string) => Promise<KbFormatCatalogEntry[]>,
  now: number = Date.now(),
): Promise<KbFormatCatalogEntry[]> {
  if (!tenantId) {
    return [];
  }
  const hit = cache.get(tenantId);
  if (hit && hit.expires > now) {
    return hit.catalog;
  }
  const catalog = await load(tenantId);
  cache.set(tenantId, { catalog, expires: now + TTL_MS });
  return catalog;
}

/** Drops a tenant's cached formats, e.g. right after one is approved or removed. */
export function forgetInstitutionFormats(tenantId: string): void {
  cache.delete(tenantId);
}
