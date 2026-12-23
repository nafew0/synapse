import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MARK_MESSAGE_SOURCE,
  parseMarkPageMessage,
  MARK_PROTOCOL_VERSION,
} from 'librechat-data-provider';
import type {
  MarkPlace,
  MarkAppBody,
  MarkRefusal,
  FileMarkKind,
  MarkAppMessage,
  MarkPageMessage,
} from 'librechat-data-provider';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react';
import type { MutableRefObject } from 'react';

export type MarkSelection = {
  mark: MarkPlace;
  /** The user asked to comment on it, rather than only selecting it. */
  commit: boolean;
};

/** Why what the user selected cannot be commented on; a new object each time they try. */
export type MarkRefused = { reason: MarkRefusal };

type PageState = {
  /** The content the page announced itself for; a newer content makes the rest out of date. */
  content?: string;
  ready: boolean;
  kinds: FileMarkKind[];
  selection: MarkSelection | null;
  /** Until something else is selected. */
  refused: MarkRefused | null;
};

type StandingMessages = Partial<Record<Exclude<MarkAppBody['type'], 'focus'>, MarkAppBody>>;

const NO_PAGE: PageState = { ready: false, kinds: [], selection: null, refused: null };

function nextState(state: PageState, message: MarkPageMessage, content?: string): PageState {
  if (message.type === 'ready') {
    return { content, ready: true, kinds: message.kinds, selection: null, refused: null };
  }
  if (!state.ready || state.content !== content) {
    return state;
  }
  if (message.type === 'refused') {
    return { ...state, refused: { reason: message.reason } };
  }
  const selection =
    message.type === 'selection' ? { mark: message.mark, commit: message.commit === true } : null;
  return { ...state, selection, refused: null };
}

/**
 * Talks to the file preview page over `postMessage`. Sandpack's static template loads the page as
 * the preview iframe's own document, so a message is from the page exactly when its source is that
 * iframe's window; any other window's messages are ignored, and the page's own are parsed first.
 *
 * `mode`, `draft`, `pins` and `highlight` are kept and sent again whenever a page announces itself, because
 * a refresh or a new version of the file loads a new document that knows nothing of them.
 */
export default function useMarkChannel({
  previewRef,
  content,
}: {
  previewRef: MutableRefObject<SandpackPreviewRef | undefined>;
  /** The HTML on show. A change means another page is loading. */
  content?: string;
}) {
  const [state, setState] = useState<PageState>(NO_PAGE);
  const standingRef = useRef<StandingMessages>({});
  const contentRef = useRef(content);
  contentRef.current = content;

  const post = useCallback(
    (body: MarkAppBody) => {
      const message: MarkAppMessage = {
        ...body,
        source: MARK_MESSAGE_SOURCE,
        version: MARK_PROTOCOL_VERSION,
      };
      previewRef.current?.getClient()?.iframe.contentWindow?.postMessage(message, '*');
    },
    [previewRef],
  );

  const send = useCallback(
    (body: MarkAppBody) => {
      if (body.type !== 'focus') {
        standingRef.current[body.type] = body;
      }
      post(body);
    },
    [post],
  );

  useEffect(() => {
    delete standingRef.current.highlight;
  }, [content]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const page = previewRef.current?.getClient()?.iframe.contentWindow;
      if (page == null || event.source !== page) {
        return;
      }
      const message = parseMarkPageMessage(event.data);
      if (!message) {
        return;
      }
      setState((prev) => nextState(prev, message, contentRef.current));
      if (message.type === 'ready') {
        Object.values(standingRef.current).forEach(post);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [post, previewRef]);

  const { ready, kinds, selection, refused } = state.content === content ? state : NO_PAGE;
  return { ready, kinds, selection, refused, send };
}
