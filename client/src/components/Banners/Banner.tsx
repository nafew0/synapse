import { useContext, useEffect, useMemo, useRef } from 'react';
import { useAtom } from 'jotai';
import type { TBanner } from 'librechat-data-provider';
import {
  CONFIG_HTML_TEXT_TAGS,
  CONFIG_HTML_CLASS_ATTR,
  createConfigHtmlSanitizer,
  createConfigHtmlTextSanitizer,
} from '~/utils/configHtml';
import {
  useGetBannerQuery,
  useDismissBannerMutation,
  useMarkBannerSeenMutation,
} from '~/data-provider';
import { dismissedBannersAtom } from './dismissed';
import { AuthContext } from '~/hooks';
import Card from './Card';
import Bar from './Bar';

/** Stored values from older builds may not be arrays, so guard before adding. */
const addId = (ids: string[], id: string): string[] => {
  const list = Array.isArray(ids) ? ids : [];
  return list.includes(id) ? list : [...list, id];
};

/** A `persistable` banner (upstream's "cannot be closed" flag) behaves like `display: 'always'`. */
const normalizeBanner = (banner: TBanner | null | undefined): TBanner | null | undefined =>
  banner?.persistable === true && banner.display !== 'always'
    ? { ...banner, display: 'always' }
    : banner;

/**
 * Signed-in users: the server filters out banners they have seen (`once`) or
 * dismissed, so this only reports those events back. Anonymous visitors (login
 * page) fall back to `localStorage`. That list is per browser, not per person,
 * so it must never hide a banner from a signed-in account — otherwise one
 * user closing it would hide it from everyone who signs in on that browser.
 */
function useBannerVisibility(banner: TBanner | null | undefined, userId?: string) {
  const [storedIds, setHiddenIds] = useAtom(dismissedBannersAtom);
  const hiddenIds = Array.isArray(storedIds) ? storedIds : [];
  const shownThisVisit = useRef(new Set<string>());
  const { mutate: markSeen } = useMarkBannerSeenMutation();
  const { mutate: recordDismiss } = useDismissBannerMutation(userId);

  const bannerId = banner?.bannerId;
  const display = banner?.display;
  const hiddenInBrowser = !userId && bannerId != null && hiddenIds.includes(bannerId);
  const isVisible =
    bannerId != null &&
    (display === 'always' || shownThisVisit.current.has(bannerId) || !hiddenInBrowser);

  useEffect(() => {
    if (!isVisible || !bannerId || shownThisVisit.current.has(bannerId)) {
      return;
    }
    shownThisVisit.current.add(bannerId);
    if (display !== 'once') {
      return;
    }
    if (userId) {
      markSeen(bannerId);
      return;
    }
    setHiddenIds((ids) => addId(ids, bannerId));
  }, [isVisible, bannerId, display, userId, markSeen, setHiddenIds]);

  const dismiss = () => {
    if (!bannerId) {
      return;
    }
    shownThisVisit.current.delete(bannerId);
    if (userId) {
      recordDismiss(bannerId);
      return;
    }
    setHiddenIds((ids) => addId(ids, bannerId));
  };

  return { isVisible, dismiss };
}

export const Banner = ({ onHeightChange }: { onHeightChange?: (height: number) => void }) => {
  /** The startup routes (`/register`, `/forgot-password`, `/reset-password`) render this
   *  outside `AuthContextProvider`, so read the context directly rather than through
   *  `useAuthContext`, which throws when no provider is mounted. No provider means no
   *  session, which is the anonymous-visitor case handled below. */
  const auth = useContext(AuthContext);
  const userId = auth?.isAuthenticated === true ? auth.user?.id : undefined;
  const { data } = useGetBannerQuery(userId);
  const banner = useMemo(() => normalizeBanner(data), [data]);
  const { isVisible, dismiss } = useBannerVisibility(banner, userId);
  const barRef = useRef<HTMLDivElement>(null);
  const isBar = isVisible && banner?.type !== 'popup';
  const sanitize = useMemo(
    () =>
      createConfigHtmlSanitizer({
        allowedTags: CONFIG_HTML_TEXT_TAGS,
        allowedAttr: CONFIG_HTML_CLASS_ATTR,
      }),
    [],
  );

  const extractVisibleText = useMemo(() => createConfigHtmlTextSanitizer(), []);

  const { sanitizedMessage, hasVisibleContent } = useMemo(() => {
    const hasTitle = (banner?.title?.trim() ?? '') !== '';
    if (typeof banner?.message !== 'string' || !banner.message.trim()) {
      return { sanitizedMessage: '', hasVisibleContent: hasTitle };
    }
    const clean = sanitize(banner.message);
    return {
      sanitizedMessage: clean,
      hasVisibleContent: hasTitle || extractVisibleText(clean).length > 0,
    };
  }, [banner?.message, banner?.title, extractVisibleText, sanitize]);

  useEffect(() => {
    const element = barRef.current;
    if (!onHeightChange) {
      return;
    }
    if (!element || !isBar) {
      onHeightChange(0);
      return;
    }
    const observer = new ResizeObserver(() => onHeightChange(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [isBar, onHeightChange]);

  if (!banner || !isVisible || !hasVisibleContent) {
    return null;
  }

  if (banner.type === 'popup') {
    return <Card banner={banner} message={sanitizedMessage} onDismiss={dismiss} />;
  }
  return <Bar ref={barRef} banner={banner} message={sanitizedMessage} onDismiss={dismiss} />;
};
