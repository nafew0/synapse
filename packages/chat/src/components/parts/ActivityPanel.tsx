import { useState, useMemo, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { useSetAtom } from 'jotai';
import { cn, useLocalize } from '@librechat/client';
import { ContentTypes } from 'librechat-data-provider';
import { ChevronDown, ChevronRight, CircleCheck, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { TAttachment } from 'librechat-data-provider';
import type { TranslationKeys } from '@librechat/client';
import type { JSX } from 'react';
import type { Milestone, StepCall, SubStep } from '../../core/parts/milestones';
import type { PartWithIndex } from '../../core/content';
import { parseJsonField, areToolCallArgsComplete } from '../../core/parts/parseJsonField';
import { parsePageSource, parseSearchSources } from '../../core/parts/sources';
import { summarizeThought, latestThought } from '../../core/parts/thoughts';
import { buildMilestones, argPath } from '../../core/parts/milestones';
import { getToolDisplayLabel } from '../../core/parts/toolLabels';
import { activityTimersAtom } from '../../react/generation';
import { getToolCallIntent } from '../../react/parts/intent';
import { describeWriting } from '../../core/parts/writing';
import { useMessageContext } from '../../react/message';
import { AttachmentGroup } from './Attachment';

type Localize = (key: TranslationKeys, values?: Record<string, string | number>) => string;

const basename = (path: string): string => path.split('/').pop() || path;

function formatDuration(ms?: number): string {
  if (ms == null || ms < 1000) {
    return '';
  }
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatElapsed(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function skillNames(calls: StepCall[]): string[] {
  const names = calls.map((call) => parseJsonField(call.args, 'skillName')).filter(Boolean);
  return Array.from(new Set(names));
}

function sourceCount(calls: StepCall[]): number {
  return calls.reduce((total, call) => total + parseSearchSources(call.output).length, 0);
}

function pageName(call: StepCall): string {
  const page = parsePageSource(call.output, call.args);
  if (!page) {
    return '';
  }
  return page.title || page.link.replace(/(^\w+:|^)\/\//, '').split('/')[0];
}

/** One call's own line: the model's label, else what the call did. */
function callLabel(call: StepCall, kind: Milestone['kind'], localize: Localize): string {
  const intent = getToolCallIntent(call.args, call.name);
  if (intent) {
    return intent;
  }
  switch (kind) {
    case 'skill':
      return call.name === 'skill'
        ? localize('com_ui_activity_loaded', { 0: parseJsonField(call.args, 'skillName') })
        : localize('com_ui_read_file', { 0: argPath(call.args) });
    case 'search':
      return localize('com_ui_web_searched');
    case 'page':
      return localize('com_ui_read_file', {
        0: pageName(call) || localize('com_ui_web_page_read'),
      });
    case 'code':
      return localize('com_ui_activity_ran_code');
    case 'write':
      return localize(
        call.name === 'create_file' ? 'com_ui_activity_created' : 'com_ui_activity_edited',
        {
          0: basename(argPath(call.args)),
        },
      );
    case 'read':
      return localize('com_ui_read_file', { 0: basename(argPath(call.args)) });
    case 'handoff':
      return localize('com_ui_activity_handed_off');
    default:
      return getToolDisplayLabel(call.name, localize);
  }
}

function milestoneLabel(milestone: Milestone, localize: Localize): string {
  const { calls, kind } = milestone;
  if (kind === 'skill') {
    return localize('com_ui_activity_loaded', { 0: skillNames(calls).join(', ') });
  }
  if (calls.length === 1) {
    return callLabel(calls[0], kind, localize);
  }
  switch (kind) {
    case 'search':
      return localize('com_ui_activity_searched_n', { 0: calls.length });
    case 'page':
      return localize('com_ui_activity_read_n_pages', { 0: calls.length });
    case 'read':
      return localize('com_ui_activity_read_n_files', { 0: calls.length });
    case 'write':
      return localize('com_ui_activity_edited_n', {
        0: new Set(calls.map((call) => argPath(call.args))).size,
      });
    default:
      return callLabel(calls[0], kind, localize);
  }
}

function milestoneMeta(milestone: Milestone, localize: Localize): string {
  const { calls, kind } = milestone;
  if (kind === 'search') {
    const count = sourceCount(calls);
    return count > 0 ? localize('com_ui_web_search_sources', { count }) : '';
  }
  if (kind === 'code' && calls.length > 1) {
    return localize('com_ui_activity_runs', { 0: calls.length });
  }
  return '';
}

/**
 * The running step's line: the model's own label once it has one; while a long
 * command or file is still being written, the part reached and its latest words.
 */
function runningLabel(
  milestone: Milestone,
  localize: Localize,
): { text: string; snippet?: string } {
  const running = milestone.subs
    .map((sub) => (sub.type === 'call' ? sub.call : null))
    .filter((call): call is StepCall => call != null && !call.finished)
    .pop();
  const intent = running ? getToolCallIntent(running.args, running.name) : undefined;
  if (intent) {
    return { text: intent };
  }
  const writing =
    running != null && !areToolCallArgsComplete(running.args)
      ? describeWriting(running.name, running.args)
      : undefined;
  if (writing) {
    return { text: localize(writing.phase as TranslationKeys), snippet: writing.snippet };
  }
  const keys: Record<Milestone['kind'], TranslationKeys> = {
    skill: 'com_ui_activity_loading_skill',
    search: 'com_ui_web_searching',
    page: 'com_ui_web_page_reading',
    code: 'com_ui_activity_running_code',
    write: 'com_ui_activity_writing_file',
    read: 'com_ui_activity_reading_file',
    handoff: 'com_ui_activity_working',
    other: 'com_ui_activity_working',
  };
  return { text: localize(keys[milestone.kind]) };
}

function subLabel(sub: SubStep, kind: Milestone['kind'], localize: Localize): string {
  if (sub.type === 'thought') {
    return summarizeThought(sub.text) || localize('com_ui_thoughts');
  }
  const parts = [callLabel(sub.call, kind, localize)];
  if (kind === 'search') {
    const count = parseSearchSources(sub.call.output).length;
    if (count > 0) {
      parts.push(localize('com_ui_web_search_sources', { count }));
    }
  }
  const duration = formatDuration(sub.call.durationMs);
  if (duration) {
    parts.push(duration);
  }
  return parts.join(' · ');
}

const STATUS_WORDS: TranslationKeys[] = [
  'com_ui_activity_status_thinking',
  'com_ui_activity_status_pondering',
  'com_ui_activity_status_drafting',
  'com_ui_activity_status_mulling',
  'com_ui_activity_status_crafting',
  'com_ui_activity_status_assembling',
  'com_ui_activity_status_polishing',
  'com_ui_activity_status_working_out',
  'com_ui_activity_status_shaping',
  'com_ui_activity_status_double_checking',
];
const STATUS_WORD_MS = 3000;

function shuffle<T>(items: readonly T[]): T[] {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** A status word for the header that changes every few seconds while live, in a random order. */
function useStatusWord(live: boolean): TranslationKeys {
  const [order] = useState(() => shuffle(STATUS_WORDS));
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!live) {
      return;
    }
    const timer = setInterval(() => setIndex((prev) => prev + 1), STATUS_WORD_MS);
    return () => clearInterval(timer);
  }, [live]);
  return order[index % order.length];
}

/** Tells the message's footer that this panel shows the time, so the row never shows two timers. */
function useClaimTimer(live: boolean): void {
  const { messageId } = useMessageContext();
  const changeTimers = useSetAtom(activityTimersAtom);
  useLayoutEffect(() => {
    if (!live || !messageId) {
      return;
    }
    changeTimers(messageId, 1);
    return () => changeTimers(messageId, -1);
  }, [live, messageId, changeTimers]);
}

/** Seconds since the panel started working, ticking while it is live. */
function useElapsed(live: boolean): number {
  const startRef = useRef<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!live) {
      return;
    }
    startRef.current ??= Date.now();
    const update = () =>
      setSeconds(Math.floor((Date.now() - (startRef.current ?? Date.now())) / 1000));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [live]);
  return seconds;
}

function MilestoneRow({ milestone, localize }: { milestone: Milestone; localize: Localize }) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((prev) => !prev), []);
  const count = milestone.subs.length;

  if (milestone.running) {
    const live = runningLabel(milestone, localize);
    return (
      <div className="relative flex min-h-[26px] items-center py-0.5 text-sm">
        <span
          className="bg-accent-primary absolute top-[9px] -left-[21px] size-[9px] animate-pulse rounded-full motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span className="text-text-primary max-w-[65%] min-w-0 shrink-0 truncate">{live.text}</span>
        {live.snippet && (
          <span className="text-text-tertiary ml-2 min-w-0 truncate">“{live.snippet}”</span>
        )}
      </div>
    );
  }

  const meta = milestoneMeta(milestone, localize);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="text-text-secondary hover:text-text-primary focus-visible:ring-border-heavy relative flex min-h-[26px] w-full items-center gap-2 py-0.5 text-left text-sm focus-visible:ring-2 focus-visible:outline-hidden"
      >
        <span
          className={cn(
            'absolute top-[10px] -left-5 size-[7px] rounded-full',
            milestone.failed ? 'bg-status-warning' : 'bg-accent-primary',
          )}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">{milestoneLabel(milestone, localize)}</span>
        {meta && <span className="text-text-tertiary shrink-0">· {meta}</span>}
        {milestone.failed && (
          <span className="text-text-warning shrink-0">· {localize('com_ui_activity_failed')}</span>
        )}
        <span className="bg-surface-tertiary text-text-secondary ml-auto shrink-0 rounded-full px-2 text-xs">
          {count === 1
            ? localize('com_ui_activity_one_step')
            : localize('com_ui_activity_n_steps', { 0: count })}
        </span>
        {open ? (
          <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
        )}
      </button>
      {open && (
        <ul className="text-text-secondary flex flex-col gap-1 pt-0.5 pb-2 pl-3 text-xs">
          {milestone.subs.map((sub) => (
            <li key={sub.type === 'thought' ? sub.key : sub.call.key} className="truncate">
              {subLabel(sub, milestone.kind, localize)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A reply's work as one panel: a live "Working" header, then "Done", over a
 * rail of the major steps. Each step's thoughts and smaller calls stay hidden
 * until the step is opened, and the whole panel folds to its header.
 */
export default function ActivityPanel({
  parts,
  isSubmitting,
  isLast,
  groupAttachments,
}: {
  parts: PartWithIndex[];
  isSubmitting: boolean;
  isLast: boolean;
  groupAttachments?: TAttachment[];
}): JSX.Element {
  const localize = useLocalize() as Localize;
  const live = isSubmitting && isLast;
  const milestones = useMemo(() => buildMilestones(parts, live), [parts, live]);
  const [open, setOpen] = useState(true);
  const elapsed = useElapsed(live);
  useClaimTimer(live);
  const statusWord = useStatusWord(live);
  const skills = useMemo(
    () => skillNames(milestones.filter((m) => m.kind === 'skill').flatMap((m) => m.calls)),
    [milestones],
  );
  const thinking = live && !milestones.some((m) => m.running);
  /** While the model thinks between steps, its newest finished sentence. */
  const thinkingLine = useMemo(() => {
    const last = parts[parts.length - 1]?.part;
    if (!thinking || last?.type !== ContentTypes.THINK) {
      return '';
    }
    const think = (last as { think?: unknown }).think;
    return typeof think === 'string' ? latestThought(think) : '';
  }, [parts, thinking]);
  const failed = milestones.some((m) => m.failed);
  const stepCount =
    milestones.length === 1
      ? localize('com_ui_activity_one_step')
      : localize('com_ui_activity_n_steps', { 0: milestones.length });

  return (
    <div className="mt-1 mb-3 flex flex-col">
      <div className="border-border-light bg-surface-secondary flex flex-col rounded-xl border">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="text-text-secondary focus-visible:ring-border-heavy flex w-full items-center gap-2.5 rounded-xl px-4 py-3 text-left text-sm focus-visible:ring-2 focus-visible:outline-hidden"
        >
          {live ? (
            <>
              <LoaderCircle
                className="text-accent-primary size-4 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span className="text-text-primary font-medium">{localize(statusWord)}…</span>
              <span className="text-text-tertiary tabular-nums">{formatElapsed(elapsed)}</span>
            </>
          ) : (
            <>
              {failed ? (
                <TriangleAlert className="text-text-warning size-4 shrink-0" aria-hidden="true" />
              ) : (
                <CircleCheck className="text-accent-primary size-4 shrink-0" aria-hidden="true" />
              )}
              <span className="text-text-primary font-medium">
                {localize('com_ui_activity_done')}
              </span>
              <span className="text-text-tertiary min-w-0 truncate">
                · {stepCount}
                {skills.length > 0 && ` · ${skills.join(', ')}`}
              </span>
            </>
          )}
          {open ? (
            <ChevronDown className="ml-auto size-4 shrink-0 rotate-180" aria-hidden="true" />
          ) : (
            <ChevronDown className="ml-auto size-4 shrink-0" aria-hidden="true" />
          )}
        </button>
        {open && (
          <div className="border-border-light relative mx-4 mb-3 flex flex-col border-t pt-2 pl-5">
            <div
              className="bg-border-medium absolute top-[18px] bottom-3 left-[3px] w-px"
              aria-hidden="true"
            />
            {milestones.map((milestone) => (
              <MilestoneRow key={milestone.key} milestone={milestone} localize={localize} />
            ))}
            {thinking && (
              <div className="relative flex min-h-[26px] items-center py-0.5 text-sm">
                <span
                  className="bg-accent-primary absolute top-[9px] -left-[21px] size-[9px] animate-pulse rounded-full motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span className="text-text-primary shrink-0">{localize('com_ui_thinking')}</span>
                {thinkingLine && (
                  <span className="text-text-tertiary ml-2 min-w-0 truncate">{thinkingLine}</span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {groupAttachments && groupAttachments.length > 0 && (
        <AttachmentGroup attachments={groupAttachments} />
      )}
    </div>
  );
}
