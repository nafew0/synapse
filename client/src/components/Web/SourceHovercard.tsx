import React, { ReactNode } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button } from '@librechat/client';
import { toWebUrl } from '@librechat/chat';
import { VisuallyHidden } from '@ariakit/react';
import { ChevronDown, FileText } from 'lucide-react';
import { getCleanDomain, FaviconImage } from '@librechat/chat/components';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export interface SourceData {
  link: string;
  title?: string;
  attribution?: string;
  snippet?: string;
}

interface SourceHovercardProps {
  source: SourceData;
  label: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onClick?: (e: React.MouseEvent) => void;
  isFile?: boolean;
  isLocalFile?: boolean;
  children?: ReactNode;
  filePages?: number[];
  fileRelevance?: number;
  /** Further sources behind this chip (a grouped citation), shown as `+N` beside the icon. */
  moreCount?: number;
}

export { getCleanDomain, FaviconImage };

function CiteChipFace({ domain, moreCount }: { domain: string; moreCount: number }) {
  return (
    <>
      <FaviconImage domain={domain} className="size-4" />
      {moreCount > 0 && (
        <span className="text-text-secondary ps-1 pe-0.5" aria-hidden="true">
          +{moreCount}
        </span>
      )}
    </>
  );
}

const hovercardClass = cn(
  'z-[999] w-[20rem] max-w-[calc(100vw-2rem)] rounded-xl border border-border-medium bg-surface-secondary p-3 text-text-primary shadow-lg',
  'origin-top -translate-y-1 opacity-0 transition-[opacity,transform] duration-150 ease-out',
  'data-[enter]:translate-y-0 data-[enter]:opacity-100',
  'data-[leave]:-translate-y-1 data-[leave]:opacity-0',
);

function FileHovercardContent({
  source,
  onClick,
  filePages,
  fileRelevance,
}: {
  source: SourceData;
  onClick?: (e: React.MouseEvent) => void;
  filePages?: number[];
  fileRelevance?: number;
}) {
  const localize = useLocalize();
  const fileName = source.attribution || source.title || localize('com_file_source');

  return (
    <>
      <div className="flex items-center gap-2">
        <FileText className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
        <Button
          variant="link"
          size="bare"
          onClick={onClick}
          className="min-w-0 justify-start truncate font-medium"
        >
          {fileName}
        </Button>
      </div>
      {(fileRelevance != null || (filePages && filePages.length > 0)) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {fileRelevance != null && fileRelevance > 0 && (
            <span className="text-text-secondary text-xs">
              {localize('com_ui_relevance')}: {Math.round(fileRelevance * 100)}%
            </span>
          )}
          {filePages && filePages.length > 0 && (
            <span className="text-text-secondary text-xs">
              {localize('com_file_pages', { pages: filePages.join(', ') })}
            </span>
          )}
        </div>
      )}
      {source.snippet && (
        <p className="text-text-secondary mt-1.5 line-clamp-3 text-xs leading-relaxed break-words">
          {source.snippet}
        </p>
      )}
    </>
  );
}

export function SourceHovercard({
  source,
  label,
  onMouseEnter,
  onMouseLeave,
  onClick,
  isFile = false,
  isLocalFile = false,
  children,
  filePages,
  fileRelevance,
  moreCount = 0,
}: SourceHovercardProps) {
  const localize = useLocalize();
  const domain = getCleanDomain(source.link || '');
  const hovercard = Ariakit.useHovercardStore({ showTimeout: 250, hideTimeout: 150 });
  const pointerType = React.useRef<string>('');

  /** A touch has no hover: the first tap opens the card, and the card's link opens the page. */
  const handleLinkClick = React.useCallback(
    (e: React.MouseEvent) => {
      if (pointerType.current !== 'touch' || hovercard.getState().open) {
        return;
      }
      e.preventDefault();
      hovercard.show();
    },
    [hovercard],
  );

  const handleFileClick = React.useCallback(
    (e: React.MouseEvent) => {
      hovercard.hide();
      onClick?.(e);
    },
    [hovercard, onClick],
  );

  return (
    <span className="relative ms-0.5 inline-block">
      <Ariakit.HovercardProvider store={hovercard}>
        <span className="flex items-center">
          <Ariakit.HovercardAnchor
            render={
              isFile ? (
                <button
                  onClick={handleFileClick}
                  className="border-border-heavy bg-surface-secondary text-text-primary hover:bg-surface-hover ms-1 inline-flex h-5 max-w-36 items-center gap-1 overflow-hidden rounded-xl border px-2 text-xs font-medium text-ellipsis whitespace-nowrap no-underline transition-colors"
                  onMouseEnter={onMouseEnter}
                  onMouseLeave={onMouseLeave}
                  title={
                    isLocalFile ? localize('com_sources_download_local_unavailable') : undefined
                  }
                >
                  <FileText className="text-text-secondary size-2.5 shrink-0" aria-hidden="true" />
                  {label}
                </button>
              ) : (
                <a
                  href={toWebUrl(source.link)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={label}
                  className="group/cite border-border-medium bg-surface-secondary text-text-primary! hover:bg-surface-hover focus-visible:bg-surface-hover relative ms-0.5 inline-flex h-6 items-center rounded-full border p-1 align-[-6px] text-sm font-medium no-underline! transition-colors focus-visible:outline-hidden"
                  onMouseEnter={onMouseEnter}
                  onMouseLeave={onMouseLeave}
                  onPointerDown={(e) => {
                    pointerType.current = e.pointerType;
                  }}
                  onClick={handleLinkClick}
                >
                  <CiteChipFace domain={domain} moreCount={moreCount} />
                  {/*
                   * The expanded chip is drawn over the text instead of widening the chip: a chip
                   * that widened at the end of a line wrapped away from the cursor, lost its hover,
                   * shrank back under the cursor and wrapped again, so it blinked.
                   */}
                  <span
                    aria-hidden="true"
                    className="border-border-medium bg-surface-hover pointer-events-none invisible absolute -start-px -top-px z-10 inline-flex h-6 items-center rounded-full border p-1 shadow-xs group-hover/cite:visible group-focus-visible/cite:visible"
                  >
                    <CiteChipFace domain={domain} moreCount={moreCount} />
                    <span className="transition-cite-label max-w-0 overflow-hidden whitespace-nowrap duration-200 ease-out group-hover/cite:mx-1 group-hover/cite:max-w-48 group-focus-visible/cite:mx-1 group-focus-visible/cite:max-w-48 motion-reduce:transition-none">
                      {label}
                    </span>
                  </span>
                </a>
              )
            }
          />
          <Ariakit.HovercardDisclosure
            className={cn(
              'text-text-primary focus:ring-text-primary ms-0.5 rounded-full focus:ring-2 focus:outline-hidden',
              !isFile && 'sr-only focus-visible:not-sr-only',
            )}
          >
            <VisuallyHidden>{localize('com_citation_more_details', { label })}</VisuallyHidden>
            <ChevronDown className="icon-sm" aria-hidden="true" />
          </Ariakit.HovercardDisclosure>

          <Ariakit.Hovercard
            gutter={16}
            className={hovercardClass}
            portal={true}
            unmountOnHide={true}
          >
            <div>
              {children ??
                (isFile ? (
                  <FileHovercardContent
                    source={source}
                    onClick={handleFileClick}
                    filePages={filePages}
                    fileRelevance={fileRelevance}
                  />
                ) : (
                  <>
                    <div className="mb-1.5 overflow-hidden text-sm">
                      <FaviconImage domain={domain} className="float-start me-2 mt-0.5" />
                      <span className="text-text-secondary float-end ms-2 max-w-[40%] truncate text-xs">
                        {domain}
                      </span>
                      <a
                        href={toWebUrl(source.link)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-text-primary font-medium hover:underline"
                      >
                        {source.title || source.link}
                      </a>
                    </div>
                    {source.snippet && (
                      <p className="text-text-secondary line-clamp-4 text-xs break-words md:text-sm">
                        {source.snippet}
                      </p>
                    )}
                  </>
                ))}
            </div>
          </Ariakit.Hovercard>
        </span>
      </Ariakit.HovercardProvider>
    </span>
  );
}
