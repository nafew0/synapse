import React, { ReactNode } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button } from '@librechat/client';
import { VisuallyHidden } from '@ariakit/react';
import { ChevronDown, FileText } from 'lucide-react';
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

function getFaviconUrl(domain: string) {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
}

export function getCleanDomain(url: string) {
  const domain = url.replace(/(^\w+:|^)\/\//, '').split('/')[0];
  return domain.startsWith('www.') ? domain.substring(4) : domain;
}

export function FaviconImage({ domain, className = '' }: { domain: string; className?: string }) {
  return (
    <img
      src={getFaviconUrl(domain)}
      alt={domain}
      className={cn('size-4 shrink-0 rounded-full', className)}
      loading="lazy"
    />
  );
}

function CiteChipFace({ domain, moreCount }: { domain: string; moreCount: number }) {
  return (
    <>
      <FaviconImage domain={domain} className="size-3.5" />
      {moreCount > 0 && (
        <span className="pl-1 pr-0.5 text-text-secondary" aria-hidden="true">
          +{moreCount}
        </span>
      )}
    </>
  );
}

const hovercardClass = cn(
  'z-[999] w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-border-medium bg-surface-secondary p-3 text-text-primary shadow-lg',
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
        <FileText className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
        <Button
          variant="link"
          onClick={onClick}
          className="h-auto min-w-0 justify-start truncate p-0 text-sm font-medium text-text-primary hover:underline"
        >
          {fileName}
        </Button>
      </div>
      {(fileRelevance != null || (filePages && filePages.length > 0)) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {fileRelevance != null && fileRelevance > 0 && (
            <span className="text-xs text-text-secondary">
              {localize('com_ui_relevance')}: {Math.round(fileRelevance * 100)}%
            </span>
          )}
          {filePages && filePages.length > 0 && (
            <span className="text-xs text-text-secondary">
              {localize('com_file_pages', { pages: filePages.join(', ') })}
            </span>
          )}
        </div>
      )}
      {source.snippet && (
        <p className="mt-1.5 line-clamp-3 break-words text-xs leading-relaxed text-text-secondary">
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
    <span className="relative ml-0.5 inline-block">
      <Ariakit.HovercardProvider store={hovercard}>
        <span className="flex items-center">
          <Ariakit.HovercardAnchor
            render={
              isFile ? (
                <button
                  onClick={handleFileClick}
                  className="ml-1 inline-flex h-5 max-w-36 items-center gap-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-xl border border-border-heavy bg-surface-secondary px-2 text-xs font-medium text-text-primary no-underline transition-colors hover:bg-surface-hover"
                  onMouseEnter={onMouseEnter}
                  onMouseLeave={onMouseLeave}
                  title={
                    isLocalFile ? localize('com_sources_download_local_unavailable') : undefined
                  }
                >
                  <FileText className="size-2.5 shrink-0 text-text-secondary" aria-hidden="true" />
                  {label}
                </button>
              ) : (
                <a
                  href={source.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={label}
                  className="group/cite relative ml-0.5 inline-flex h-5 items-center rounded-full border border-border-medium bg-surface-secondary p-0.5 align-[-4px] text-xs font-medium !text-text-primary !no-underline transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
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
                    className="pointer-events-none invisible absolute -left-px -top-px z-10 inline-flex h-5 items-center rounded-full border border-border-medium bg-surface-hover p-0.5 shadow-sm group-hover/cite:visible group-focus-visible/cite:visible"
                  >
                    <CiteChipFace domain={domain} moreCount={moreCount} />
                    <span className="max-w-0 overflow-hidden whitespace-nowrap transition-[max-width,margin] duration-200 ease-out group-hover/cite:mx-1 group-hover/cite:max-w-36 group-focus-visible/cite:mx-1 group-focus-visible/cite:max-w-36 motion-reduce:transition-none">
                      {label}
                    </span>
                  </span>
                </a>
              )
            }
          />
          <Ariakit.HovercardDisclosure
            className={cn(
              'ml-0.5 rounded-full text-text-primary focus:outline-none focus:ring-2 focus:ring-text-primary',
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
                      <FaviconImage domain={domain} className="float-left mr-2 mt-0.5" />
                      <span className="float-right ml-2 max-w-[40%] truncate text-xs text-text-secondary">
                        {domain}
                      </span>
                      <a
                        href={source.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-text-primary hover:underline"
                      >
                        {source.title || source.link}
                      </a>
                    </div>
                    {source.snippet && (
                      <p className="line-clamp-4 break-words text-xs text-text-secondary md:text-sm">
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
