import { useRef, useEffect, useCallback } from 'react';
import { Mic } from 'lucide-react';
import type { MouseEvent, PointerEvent, RefObject } from 'react';
import type { Dictation } from '~/hooks/Input/useDictation';
import useVoiceLevel, { VOICE_BAR_COUNT } from '~/hooks/Input/useVoiceLevel';
import { useLocalize } from '~/hooks';

/** A press held this long records only while held: releasing stops it. A shorter tap toggles. */
export const HOLD_TO_TALK_MS = 350;
const TRANSCRIBING_DOT_COUNT = 3;

export interface VoicePress {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Press to talk on the mic: a tap starts or stops a take, a press held past
 * {@link HOLD_TO_TALK_MS} records only while held. Escape throws a running or
 * transcribing take away, the same as the `+` cancel.
 */
export function useVoicePress(dictation: Dictation, disabled: boolean): VoicePress {
  const pressStartRef = useRef<number | null>(null);
  const activeRef = useRef(dictation.active);
  activeRef.current = dictation.active;
  const { start, stopToComposer, cancel } = dictation;
  const dictating = dictation.active || dictation.transcribing;

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || disabled) {
        return;
      }
      if (activeRef.current) {
        pressStartRef.current = null;
        stopToComposer();
        return;
      }
      pressStartRef.current = Date.now();
      start();
      const button = event.currentTarget;
      if (button.hasPointerCapture?.(event.pointerId) === false) {
        try {
          button.setPointerCapture(event.pointerId);
        } catch {
          /** The pointer is already gone; the release still reaches the button. */
        }
      }
    },
    [disabled, start, stopToComposer],
  );

  const onPointerUp = useCallback(() => {
    const pressedAt = pressStartRef.current;
    pressStartRef.current = null;
    if (pressedAt == null || Date.now() - pressedAt < HOLD_TO_TALK_MS) {
      return;
    }
    if (activeRef.current) {
      stopToComposer();
    }
  }, [stopToComposer]);

  /** Pointer presses are handled above; a click with no pointer (`detail` 0) comes from the keyboard. */
  const onClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (event.detail !== 0 || disabled) {
        return;
      }
      if (activeRef.current) {
        stopToComposer();
        return;
      }
      start();
    },
    [disabled, start, stopToComposer],
  );

  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
    [],
  );

  useEffect(() => {
    if (!dictating) {
      return;
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      pressStartRef.current = null;
      cancel();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [dictating, cancel]);

  return { onClick, onPointerDown, onPointerUp, onPointerCancel: onPointerUp, onContextMenu };
}

/**
 * The mic's face: the microphone at rest, live voice bars while recording (driven
 * from the take's analyser, with the composer glowing to the voice), and a wave
 * that folds into dots while the take is transcribed.
 */
export function VoiceIcon({
  dictation,
  composerRef,
}: {
  dictation: Dictation;
  /** The composer surface that glows with the voice while recording. */
  composerRef?: RefObject<HTMLElement>;
}) {
  const barsRef = useRef<HTMLSpanElement>(null);
  useVoiceLevel({
    active: dictation.active,
    analyserRef: dictation.analyserRef,
    barsRef,
    composerRef,
  });

  if (dictation.active) {
    return (
      <span ref={barsRef} className="lc-voice-bars" aria-hidden="true">
        {Array.from({ length: VOICE_BAR_COUNT }, (_, i) => (
          <span key={i} className="bg-status-error" />
        ))}
      </span>
    );
  }
  if (dictation.transcribing) {
    return (
      <span className="lc-voice-transcribing">
        <span className="lc-voice-wave" aria-hidden="true">
          {Array.from({ length: VOICE_BAR_COUNT }, (_, i) => (
            <span key={i} />
          ))}
        </span>
        <span className="lc-voice-dots" aria-hidden="true">
          {Array.from({ length: TRANSCRIBING_DOT_COUNT }, (_, i) => (
            <span key={i} />
          ))}
        </span>
      </span>
    );
  }
  return <Mic className="size-5" aria-hidden="true" />;
}

/**
 * The words beside the mic: a blinking dot, "Listening…" and the elapsed time while
 * recording, then bouncing dots and "Transcribing…". Hidden from readers, which hear
 * the bar's own live status instead of a ticking clock.
 */
export function VoiceStatus({ dictation, elapsed }: { dictation: Dictation; elapsed: string }) {
  const localize = useLocalize();
  if (dictation.transcribing) {
    return (
      <span className="lc-voice-status text-status-success" aria-hidden="true">
        <span className="lc-voice-dots">
          {Array.from({ length: TRANSCRIBING_DOT_COUNT }, (_, i) => (
            <span key={i} />
          ))}
        </span>
        {localize('com_ui_voice_transcribing')}
      </span>
    );
  }
  if (!dictation.active) {
    return null;
  }
  return (
    <span className="lc-voice-status text-status-error" aria-hidden="true">
      <span className="lc-voice-status-dot bg-status-error" />
      {localize('com_ui_voice_listening')}
      <span className="tabular-nums">{elapsed}</span>
    </span>
  );
}
