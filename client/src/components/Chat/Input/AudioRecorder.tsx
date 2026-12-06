import { memo, useCallback, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { IconButton, useToastContext, TooltipAnchor, ListeningIcon } from '@librechat/client';
import type { MouseEvent, PointerEvent, RefObject, MutableRefObject } from 'react';
import useVoiceLevel, { VOICE_BAR_COUNT } from '~/hooks/Input/useVoiceLevel';
import { useLocalize, useSpeechToText, useGetAudioSettings } from '~/hooks';
import { globalAudioId, type TAskFunction } from '~/common';
import { useChatFormContext } from '~/Providers';
import { cn } from '~/utils';
import store from '~/store';

const isExternalSTT = (speechToTextEndpoint: string) => speechToTextEndpoint === 'external';
const TRANSCRIBING_DOT_COUNT = 3;
/** A press held this long records only while held: releasing stops it. A shorter tap toggles. */
const HOLD_TO_TALK_MS = 350;

export type VoiceStatus = 'idle' | 'listening' | 'transcribing';

/** Lets the composer's send button stop a recording and send it once the text arrives */
export interface VoiceControl {
  stopAndSend: () => void;
}

const formatElapsed = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export default memo(function AudioRecorder({
  disabled,
  ask,
  methods,
  isSubmitting,
  composerRef,
  voiceRef,
  onStatusChange,
}: {
  disabled: boolean;
  ask: TAskFunction;
  methods: ReturnType<typeof useChatFormContext>;
  isSubmitting: boolean;
  /** The composer box that glows with the voice while recording */
  composerRef?: RefObject<HTMLDivElement>;
  voiceRef?: MutableRefObject<VoiceControl | null>;
  onStatusChange?: (status: VoiceStatus) => void;
}) {
  const { setValue, reset, getValues } = methods;
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { speechToTextEndpoint } = useGetAudioSettings();
  const speechSettingsInitialized = useRecoilValue(store.speechSettingsInitialized);
  const recorderDisabled = disabled || !speechSettingsInitialized;

  const existingTextRef = useRef<string>('');
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;

  const onTranscriptionComplete = useCallback(
    (text: string) => {
      if (isSubmittingRef.current) {
        showToast({
          message: localize('com_ui_speech_while_submitting'),
          status: 'error',
        });
        return;
      }
      if (text) {
        const globalAudio = document.getElementById(globalAudioId) as HTMLAudioElement | null;
        if (globalAudio) {
          console.log('Unmuting global audio');
          globalAudio.muted = false;
        }
        /** For external STT, append existing text to the transcription */
        const finalText =
          isExternalSTT(speechToTextEndpoint) && existingTextRef.current
            ? `${existingTextRef.current} ${text}`
            : text;
        const submitted = ask({ text: finalText });
        if (submitted === false) {
          return;
        }
        reset({ text: '' });
        existingTextRef.current = '';
      }
    },
    [ask, reset, showToast, localize, speechToTextEndpoint],
  );

  const setText = useCallback(
    (text: string) => {
      let newText = text;
      if (isExternalSTT(speechToTextEndpoint)) {
        /** For external STT, the text comes as a complete transcription, so append to existing */
        newText = existingTextRef.current ? `${existingTextRef.current} ${text}` : text;
      } else {
        /** For browser STT, the transcript is cumulative, so we only need to prepend the existing text once */
        newText = existingTextRef.current ? `${existingTextRef.current} ${text}` : text;
      }
      setValue('text', newText, {
        shouldValidate: true,
      });
    },
    [setValue, speechToTextEndpoint],
  );

  const { isListening, isLoading, analyserRef, startRecording, stopRecording, cancelRecording } =
    useSpeechToText(setText, onTranscriptionComplete);
  const canCancel = cancelRecording != null && (isListening === true || isLoading === true);

  const barsRef = useRef<HTMLSpanElement>(null);
  useVoiceLevel({ active: isListening === true, analyserRef, barsRef, composerRef });

  const handleStartRecording = useCallback(() => {
    existingTextRef.current = getValues('text') || '';
    startRecording();
  }, [getValues, startRecording]);

  const handleStopRecording = useCallback(() => {
    stopRecording();
    /** For browser STT, clear the reference since text was already being updated */
    if (!isExternalSTT(speechToTextEndpoint)) {
      existingTextRef.current = '';
    }
  }, [speechToTextEndpoint, stopRecording]);

  const pressStartRef = useRef<number | null>(null);
  const isListeningRef = useRef(false);
  isListeningRef.current = isListening === true;

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || recorderDisabled) {
        return;
      }
      if (isListeningRef.current) {
        handleStopRecording();
        return;
      }
      pressStartRef.current = Date.now();
      handleStartRecording();
      const button = event.currentTarget;
      if (button.hasPointerCapture?.(event.pointerId) === false) {
        try {
          button.setPointerCapture(event.pointerId);
        } catch {
          /** The pointer is already gone; the release still reaches the button. */
        }
      }
    },
    [handleStartRecording, handleStopRecording, recorderDisabled],
  );

  const handlePointerUp = useCallback(() => {
    const pressedAt = pressStartRef.current;
    pressStartRef.current = null;
    if (pressedAt == null || Date.now() - pressedAt < HOLD_TO_TALK_MS) {
      return;
    }
    if (isListeningRef.current) {
      handleStopRecording();
    }
  }, [handleStopRecording]);

  /** Pointer presses are handled above; a click with no pointer (`detail` 0) comes from the keyboard. */
  const handleKeyboardClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (event.detail !== 0) {
        return;
      }
      if (isListeningRef.current) {
        handleStopRecording();
        return;
      }
      handleStartRecording();
    },
    [handleStartRecording, handleStopRecording],
  );

  let status: VoiceStatus = 'idle';
  if (isListening === true) {
    status = 'listening';
  } else if (isLoading === true) {
    status = 'transcribing';
  }

  useEffect(() => {
    onStatusChange?.(status);
  }, [onStatusChange, status]);

  const handleStopAndSend = useCallback(() => {
    if (!isListeningRef.current) {
      return;
    }
    pressStartRef.current = null;
    stopRecording({ send: true });
  }, [stopRecording]);

  useEffect(() => {
    if (!voiceRef) {
      return;
    }
    voiceRef.current = { stopAndSend: handleStopAndSend };
    return () => {
      voiceRef.current = null;
    };
  }, [voiceRef, handleStopAndSend]);

  const timerRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (status !== 'listening') {
      return;
    }
    const startedAt = Date.now();
    const tick = () => {
      if (timerRef.current) {
        timerRef.current.textContent = formatElapsed(Date.now() - startedAt);
      }
    };
    tick();
    const interval = window.setInterval(tick, 500);
    return () => window.clearInterval(interval);
  }, [status]);

  const handleCancel = useCallback(() => {
    pressStartRef.current = null;
    cancelRecording?.();
  }, [cancelRecording]);

  useEffect(() => {
    if (!canCancel) {
      return;
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      handleCancel();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [canCancel, handleCancel]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!event.shiftKey || !event.altKey || event.code !== 'KeyL' || recorderDisabled) {
        return;
      }

      event.preventDefault();
      if (isListening === true) {
        handleStopRecording();
        return;
      }

      handleStartRecording();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleStartRecording, handleStopRecording, isListening, recorderDisabled]);

  const renderIcon = () => {
    if (isListening === true) {
      return (
        <span ref={barsRef} className="lc-voice-bars" aria-hidden="true">
          {Array.from({ length: VOICE_BAR_COUNT }, (_, i) => (
            <span key={i} className="bg-status-error" />
          ))}
        </span>
      );
    }
    if (isLoading === true) {
      return (
        <span className="lc-voice-transcribing" role="status">
          <span className="sr-only">{localize('com_ui_transcribing')}</span>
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
    return <ListeningIcon className="stroke-text-secondary" />;
  };

  const recorderButton = (
    <TooltipAnchor
      description={localize('com_ui_voice_tap_or_hold')}
      render={
        <IconButton
          id="audio-recorder"
          type="button"
          variant="ghost"
          size="theme"
          shape="theme"
          label={localize('com_ui_use_micrphone')}
          onClick={handleKeyboardClick}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(event) => event.preventDefault()}
          disabled={recorderDisabled}
          className={cn(
            'touch-none select-none p-1 hover:bg-surface-composer-hover',
            isListening === true && 'bg-status-error-subtle hover:bg-status-error-subtle',
          )}
          aria-pressed={isListening}
        >
          {renderIcon()}
        </IconButton>
      }
    />
  );

  /** The wrapper stays mounted so the mic button keeps its pointer capture while the cancel button appears */
  return (
    <div className={cn('flex items-center gap-1.5', canCancel && 'me-2.5')}>
      {canCancel && status === 'listening' && (
        <span className="lc-voice-status text-status-error">
          <span className="lc-voice-status-dot bg-status-error" aria-hidden="true" />
          {localize('com_ui_voice_listening')}
          <span ref={timerRef} className="font-semibold tabular-nums">
            0:00
          </span>
        </span>
      )}
      {canCancel && status === 'transcribing' && (
        <span className="lc-voice-status text-status-success" aria-hidden="true">
          <span className="lc-voice-dots">
            {Array.from({ length: TRANSCRIBING_DOT_COUNT }, (_, i) => (
              <span key={i} />
            ))}
          </span>
          {localize('com_ui_voice_transcribing')}
        </span>
      )}
      {canCancel && (
        <TooltipAnchor
          description={localize('com_ui_voice_cancel_hint')}
          render={
            <IconButton
              type="button"
              variant="ghost"
              size="theme"
              shape="theme"
              label={localize('com_ui_voice_cancel')}
              onClick={handleCancel}
              className="p-1 text-text-secondary hover:bg-surface-composer-hover"
            >
              <X className="size-5" aria-hidden="true" />
            </IconButton>
          }
        />
      )}
      {recorderButton}
    </div>
  );
});
