import { logger } from '@librechat/data-schemas';
import type { TBanner } from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';

type BannerDisplayField =
  | 'app'
  | 'type'
  | 'title'
  | 'category'
  | 'display'
  | 'linkLabel'
  | 'linkUrl'
  | 'displayFrom'
  | 'displayTo';

/** What the chat client needs to render a banner or popup; admin-only fields stay on the server. */
export type BannerDisplayPayload = Pick<TBanner, 'bannerId' | 'message' | 'persistable'> &
  Partial<Pick<TBanner, BannerDisplayField>>;

type StoredBanner = Pick<TBanner, 'bannerId' | 'message'> &
  Partial<Omit<BannerDisplayPayload, 'displayFrom' | 'displayTo'>> & {
    displayFrom?: Date | string;
    displayTo?: Date | string | null;
  };

const toIso = <T extends null | undefined>(value: Date | string | T): string | T =>
  value instanceof Date ? value.toISOString() : value;

export function toBannerPayload(banner: StoredBanner | null): BannerDisplayPayload | null {
  if (!banner) {
    return null;
  }
  return {
    bannerId: banner.bannerId,
    app: banner.app,
    type: banner.type,
    title: banner.title,
    message: banner.message,
    category: banner.category,
    display: banner.display,
    linkLabel: banner.linkLabel,
    linkUrl: banner.linkUrl,
    displayFrom: toIso(banner.displayFrom),
    displayTo: toIso(banner.displayTo),
    persistable: banner.persistable ?? false,
  };
}

export function createBannerHandler(
  getBanner: (user?: ServerRequest['user']) => Promise<StoredBanner | null>,
): RequestHandler {
  return async (req, res) => {
    try {
      const request = req as ServerRequest;
      const banner = await getBanner(request.user);
      res.status(200).send(toBannerPayload(banner));
    } catch (error) {
      logger.error('[getBanner] Error getting banner', error);
      res.status(500).json({ message: 'Error getting banner' });
    }
  };
}
