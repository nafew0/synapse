import { useState, useEffect, useRef, useCallback } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilState } from 'recoil';
import { useToastContext } from '@librechat/client';
import { PublicErrorCodes } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { getErrorInfo, getErrorMessage, recordError } from '~/utils/errors';
import { isSilent, END_SILENCE_MS, START_SILENCE_MS } from './silence';
import { claimMicrophone, releaseMicrophone } from './microphone';
import { useSpeechToTextMutation } from '~/data-provider';
import { decibelValueAtom } from '~/store/speech';
import useLocalize from '../useLocalize';
import { logger } from '~/utils';
import store from '~/store';

/** Failures on the provider's side (no credit, bad key, outage): the recording itself was fine. */
const voiceUnavailableCodes = new Set<string>([
  PublicErrorCodes.MODEL_UNAVAILABLE,
  PublicErrorCodes.SERVICE_UNAVAILABLE,
]);

export const getBestSupportedMimeType = (
  isTypeSupported: (type: string) => boolean = (type) =>
    typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type),
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
) => {
  const types = [
    'audio/ogg;codecs=opus',
    'audio/ogg',
    'audio/wav',
    'audio/webm',
    'audio/webm;codecs=opus',
    'audio/mp4',
  ];

  for (const type of types) {
    if (isTypeSupported(type)) {
      return type;
    }
  }

  const ua = userAgent.toLowerCase();
  if (ua.indexOf('safari') !== -1 && ua.indexOf('chrome') === -1) {
    return 'audio/mp4';
  } else if (ua.indexOf('firefox') !== -1) {
    return 'audio/ogg';
  }

  return 'audio/webm';
};

const useSpeechToTextExternal = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  autoSendText: number,
) => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const audioStream = useRef<MediaStream | null>(null);
  const animationFrameIdRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  /** Live analyser for the take, read by the mic button's voice bars and the composer glow. */
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);

  const audioChunksRef = useRef<Blob[]>([]);
  /** What the silence monitor heard during the take; `null` until it has looked. */
  const soundRef = useRef<boolean | null>(null);
  /** Read by the recorder's `stop` handler, which fires a tick after the call
   *  that ended capture and cannot otherwise tell an abort from a stop. */
  const abortedRef = useRef(false);
  /** Cleared on unmount so a queued auto-send cannot fire into a gone composer. */
  const autoSendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Guards the async permission request: a stream that resolves after unmount
   *  would otherwise hold the microphone open with nothing left to stop it. */
  const isMountedRef = useRef(true);
  /** The type the recorder was actually constructed with. `handleStop` runs
   *  from a listener registered at start, so state read there is a render
   *  behind and could pack the blob as a format the audio is not in. */
  const audioMimeTypeRef = useRef<string>('');
  const recordingTakeIdRef = useRef<number | undefined>(undefined);
  /** The app opened the microphone for this take, so nobody may be there to speak. */
  const unattendedRef = useRef(false);
  /** A microphone request is in flight. A start that arrives meanwhile rides on it:
   *  a second request would resolve into a second capture that nothing owns. */
  const startingRef = useRef(false);
  /** Whether the latest start still stands. An abort clears it and a start sets it, so
   *  a request that outlives its take is released when it lands instead of recorded. */
  const wantedRef = useRef(false);
  /** The last take that failed to transcribe, kept so "Try again" can resend it unspoken. */
  const failedRecordingRef = useRef<{
    formData: FormData;
    takeId?: number;
    autoSend: boolean;
  } | null>(null);
  const startRecordingRef = useRef<() => void>(() => undefined);
  const retryTranscriptionRef = useRef<() => void>(() => undefined);
  const self = useRef({}).current;
  const [isListening, setIsListening] = useState(false);
  const [isRequestBeingMade, setIsRequestBeingMade] = useState(false);

  const minDecibels = useAtomValue(decibelValueAtom);
  const [languageSTT] = useRecoilState<string>(store.languageSTT);
  const [speechToText] = useRecoilState<boolean>(store.speechToText);
  const [autoTranscribeAudio] = useRecoilState<boolean>(store.autoTranscribeAudio);

  const { mutate: processAudio, isLoading: isProcessing } = useSpeechToTextMutation();

  /** A calm warning with a button to try again, instead of a red error bar. */
  const showRetryWarning = (
    message: string,
    retry: () => void,
    actionKey: TranslationKeys = 'com_ui_try_again',
  ) => {
    showToast({
      message,
      status: 'warning',
      tone: 'soft',
      duration: 6000,
      action: { label: localize(actionKey), onClick: retry },
    });
  };

  const getFileExtension = (mimeType: string) => {
    if (mimeType.includes('mp4')) {
      return 'm4a';
    } else if (mimeType.includes('ogg')) {
      return 'ogg';
    } else if (mimeType.includes('wav')) {
      return 'wav';
    } else {
      return 'webm';
    }
  };

  const cleanup = () => {
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current = null;
    }
  };

  /**
   * Ends everything a take holds open apart from the recorder: the microphone, the
   * silence monitor's frame loop and its audio graph. The one place they are let go,
   * for a stop, an abort, a failed start and an unmount alike, so none of them can
   * leave behind a piece the others remember. Safe to call more than once.
   */
  const releaseCapture = useCallback(() => {
    releaseMicrophone(self);
    audioStream.current?.getTracks().forEach((track) => track.stop());
    audioStream.current = null;

    if (animationFrameIdRef.current !== null) {
      window.cancelAnimationFrame(animationFrameIdRef.current);
      animationFrameIdRef.current = null;
    }

    analyserRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context != null && context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
  }, [self]);

  const getMicrophonePermission = async () => {
    try {
      const streamData = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
      audioStream.current = streamData ?? null;
    } catch {
      audioStream.current = null;
    }
  };

  const transcribe = (audioBlob: Blob, takeId?: number, autoSend = true) => {
    const formData = new FormData();
    formData.append('audio', audioBlob, `audio.${getFileExtension(audioBlob.type)}`);
    if (languageSTT) {
      formData.append('language', languageSTT);
    }
    sendRecording(formData, takeId, autoSend);
  };

  const sendRecording = (formData: FormData, takeId?: number, autoSend = true) => {
    setIsRequestBeingMade(true);
    processAudio(formData, {
      onSuccess: (data) => {
        if (!isMountedRef.current) {
          return;
        }
        failedRecordingRef.current = null;
        const extractedText = data.text;
        setText(extractedText, takeId);
        setIsRequestBeingMade(false);
        onTranscriptionSettled(takeId);
        if (autoSend && autoSendText > -1 && speechToText && extractedText.length > 0) {
          if (autoSendTimerRef.current != null) {
            clearTimeout(autoSendTimerRef.current);
            autoSendTimerRef.current = null;
          }
          autoSendTimerRef.current = setTimeout(() => {
            autoSendTimerRef.current = null;
            onTranscriptionComplete(extractedText, takeId);
          }, autoSendText * 1000);
        }
      },
      /* The server's friendly error text names the cause when it has one; the
         recording is kept so "Try again" resends it without speaking again. */
      onError: (error: unknown) => {
        if (!isMountedRef.current) {
          return;
        }
        failedRecordingRef.current = { formData, takeId, autoSend };
        const info = getErrorInfo(error);
        recordError(info);
        const message = voiceUnavailableCodes.has(info.code)
          ? localize('com_nav_stt_unavailable')
          : getErrorMessage(error, localize, 'com_ui_speech_transcription_failed');
        showRetryWarning(message, () => retryTranscriptionRef.current());
        setIsRequestBeingMade(false);
        onTranscriptionSettled(takeId);
      },
    });
  };

  const handleStop = (recorder: MediaRecorder) => {
    if (abortedRef.current) {
      abortedRef.current = false;
      audioChunksRef.current = [];
      cleanup();
      return;
    }

    /* The browser ends a recorder by itself when every track of its stream ends (a headset
       disconnects, the permission is revoked) and fires `stop` though nothing asked for it.
       Nothing else tells the hook the take is over then; after a Stop this only repeats a
       release that already happened. A recorder that was replaced meanwhile is not the current
       one, and its late event must not end the take that replaced it. */
    if (recorder === mediaRecorderRef.current) {
      releaseCapture();
      setIsListening(false);
    }

    if (audioChunksRef.current.length > 0) {
      const audioBlob = new Blob(audioChunksRef.current, { type: audioMimeTypeRef.current });
      audioChunksRef.current = [];
      setIsRequestBeingMade(true);
      cleanup();

      const takeId = recordingTakeIdRef.current;
      const unattended = unattendedRef.current;
      if (soundRef.current !== false) {
        transcribe(audioBlob, takeId);
        return;
      }

      /* The monitor's threshold sits above soft speech, so hearing nothing is only grounds
         to look: the recording itself decides whether there is anything to transcribe. */
      void isSilent(audioBlob).then((silent) => {
        /* Dropped, or the composer left, while the recording was being read. */
        if (abortedRef.current) {
          setIsRequestBeingMade(false);
          return;
        }
        if (!silent) {
          /* Soft speech or a noisy room. With nobody known to be there, the words wait in the
             composer: sent by themselves, a room's noise could keep a conversation going. */
          transcribe(audioBlob, takeId, !unattended);
          return;
        }
        showRetryWarning(
          localize('com_ui_speech_no_speech'),
          () => startRecordingRef.current(),
          'com_nav_stt_record_again',
        );
        setIsRequestBeingMade(false);
        onTranscriptionSettled(takeId);
      });
    } else {
      showRetryWarning(
        localize('com_ui_speech_too_short'),
        () => startRecordingRef.current(),
        'com_nav_stt_record_again',
      );
      onTranscriptionSettled(recordingTakeIdRef.current);
    }
  };

  /** Resends the take that failed, so the user does not have to speak again. */
  const retryTranscription = () => {
    const failed = failedRecordingRef.current;
    if (!failed || isRequestBeingMade) {
      return;
    }
    failedRecordingRef.current = null;
    sendRecording(failed.formData, failed.takeId, failed.autoSend);
  };

  /**
   * Opens the take's one audio graph. Every take gets one, so the mic button can
   * draw the live voice bars; the silence monitor reads the same analyser. Held on
   * the refs so `releaseCapture` closes it again. When the silence monitor needs it
   * (`required`), a failure ends the take; otherwise the take records without bars.
   */
  const openAnalyser = (stream: MediaStream, required: boolean): AnalyserNode | null => {
    if (typeof AudioContext === 'undefined' && !required) {
      return null;
    }
    try {
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      /* A floor at or above the ceiling (-30 dB unless moved) throws, ending the take. */
      if (minDecibels >= analyser.maxDecibels) {
        analyser.maxDecibels = minDecibels + 1;
      }
      analyser.minDecibels = minDecibels;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      analyserRef.current = analyser;
      return analyser;
    } catch (error) {
      if (required) {
        throw error;
      }
      logger.error('Failed to open the audio analyser:', error);
      return null;
    }
  };

  const monitorSilence = (analyser: AnalyserNode, stopRecording: () => void) => {
    const bufferLength = analyser.frequencyBinCount;
    const domainData = new Uint8Array(bufferLength);
    let lastSoundTime = Date.now();

    const detectSound = () => {
      analyser.getByteFrequencyData(domainData);
      const isSoundDetected = domainData.some((value) => value > 0);
      soundRef.current = soundRef.current === true || isSoundDetected;

      if (isSoundDetected) {
        lastSoundTime = Date.now();
      }

      const timeSinceLastSound = Date.now() - lastSoundTime;
      const patience = soundRef.current ? END_SILENCE_MS : START_SILENCE_MS;
      const isOverSilenceThreshold = timeSinceLastSound > patience;

      if (isOverSilenceThreshold) {
        stopRecording();
        return;
      }

      animationFrameIdRef.current = window.requestAnimationFrame(detectSound);
    };

    animationFrameIdRef.current = window.requestAnimationFrame(detectSound);
  };

  const startRecording = async (takeId?: number, unattended = false) => {
    recordingTakeIdRef.current = takeId;
    if (isRequestBeingMade) {
      showToast({ message: localize('com_ui_speech_transcription_pending'), status: 'warning' });
      return;
    }

    /* Checked before the microphone is requested, and here rather than in
       `externalStartRecording`, so every caller — the mic button, the dictation
       shortcut, an auto-start — is covered. A webview that exposes
       `getUserMedia` without `MediaRecorder` would otherwise hold a live
       capture that no Stop control can reach: construction throws after
       permission is granted, `isListening` stays false, and the tracks run
       until the composer unmounts. */
    if (typeof MediaRecorder === 'undefined') {
      showToast({
        message: localize('com_ui_speech_recording_not_supported'),
        status: 'error',
      });
      return;
    }

    /** Another field is recording. Its take is not this one's to share or to end. */
    if (!claimMicrophone(self)) {
      showToast({ message: localize('com_ui_speech_in_use'), status: 'warning' });
      return;
    }

    /* The browser can take seconds to answer (a permission prompt, a headset
       switching profile) and nothing is listening yet for a Stop to reach, so a
       second start would open a second capture whose recorder overwrote the
       first and left it running with no way to stop it. Keep the take id the
       caller just moved to, and let the request already open serve it. */
    wantedRef.current = true;
    unattendedRef.current = unattended;
    if (startingRef.current || mediaRecorderRef.current?.state === 'recording') {
      return;
    }

    if (!audioStream.current) {
      startingRef.current = true;
      await getMicrophonePermission();
      startingRef.current = false;
      /* Abandoned while the browser was asking: the composer left, or the take
         was dropped. The capture it granted has no owner to release it. */
      if (!isMountedRef.current || !wantedRef.current) {
        releaseCapture();
        return;
      }
    }

    if (audioStream.current) {
      try {
        audioChunksRef.current = [];
        abortedRef.current = false;
        soundRef.current = null;
        const bestMimeType = getBestSupportedMimeType();
        audioMimeTypeRef.current = bestMimeType;

        const recorder = new MediaRecorder(audioStream.current, { mimeType: bestMimeType });
        mediaRecorderRef.current = recorder;
        recorder.addEventListener('dataavailable', (event: BlobEvent) => {
          audioChunksRef.current.push(event.data);
        });
        recorder.addEventListener('stop', () => handleStop(recorder));
        recorder.start(100);
        const monitorsSilence = autoTranscribeAudio && speechToText;
        const analyser = audioContextRef.current
          ? analyserRef.current
          : openAnalyser(audioStream.current, monitorsSilence);
        if (analyser && monitorsSilence) {
          monitorSilence(analyser, stopRecording);
        }
        setIsListening(true);
      } catch (error) {
        /* Nothing is listening for a Stop to reach, so nothing else will end the
           take: `stopRecording` returns early without a recorder and unmount
           cleanup is the only other path. Leaving the microphone open keeps its
           light on behind a UI that offers no way to stop it, and a recorder that
           did start would upload what it heard after the failure toast. */
        externalAbortRecording();
        cleanup();
        logger.error('Failed to start recording:', error);
        showRetryWarning(localize('com_ui_speech_recording_start_error'), () =>
          startRecordingRef.current(),
        );
      }
    } else {
      releaseMicrophone(self);
      showRetryWarning(localize('com_ui_microphone_unavailable'), () =>
        startRecordingRef.current(),
      );
    }
  };

  const stopRecording = () => {
    if (!mediaRecorderRef.current) {
      return;
    }

    if (mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      releaseCapture();
      setIsListening(false);
    } else {
      showToast({ message: localize('com_ui_speech_not_recording'), status: 'error' });
    }
  };
  const externalStartRecording = (takeId?: number, unattended?: boolean) => {
    if (isListening) {
      showToast({ message: localize('com_ui_speech_already_recording'), status: 'warning' });
      return;
    }

    void startRecording(takeId, unattended);
  };

  const externalStopRecording = () => {
    if (!isListening) {
      showToast({ message: localize('com_ui_speech_not_recording'), status: 'warning' });
      return;
    }

    stopRecording();
  };

  /**
   * Drops the take without transcribing it. `handleStop` is where the audio is
   * packed into a FormData and uploaded, so an abort has to reach it: the flag
   * is what stops a discarded take from spending a transcription request.
   */
  const externalAbortRecording = () => {
    abortedRef.current = true;
    /* A start still waiting on the browser must not record once it lands. */
    wantedRef.current = false;
    audioChunksRef.current = [];

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }

    releaseCapture();
    setIsListening(false);
  };

  startRecordingRef.current = () => externalStartRecording(recordingTakeIdRef.current);
  retryTranscriptionRef.current = retryTranscription;

  /* Navigating away mid-take ends neither path above: the recorder keeps
     running, the microphone tracks stay live, the silence monitor keeps
     scheduling frames, and the audio graph outlives the page that opened it.
     The release is a stable callback over refs, so this runs once. */
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      wantedRef.current = false;

      if (autoSendTimerRef.current) {
        clearTimeout(autoSendTimerRef.current);
        autoSendTimerRef.current = null;
      }

      abortedRef.current = true;
      audioChunksRef.current = [];

      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
      mediaRecorderRef.current = null;

      releaseCapture();
    };
  }, [releaseCapture]);

  return {
    isListening,
    analyserRef,
    externalStopRecording,
    externalAbortRecording,
    externalStartRecording,
    /* Also covers the read of a recording before it is uploaded. */
    isLoading: isProcessing || isRequestBeingMade,
  };
};

export default useSpeechToTextExternal;
