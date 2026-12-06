import { useState, useRef } from 'react';
import { useRecoilState } from 'recoil';
import { useToastContext } from '@librechat/client';
import { PublicErrorCodes } from 'librechat-data-provider';
import { useSpeechToTextMutation } from '~/data-provider';
import { getErrorInfo, getErrorMessage, recordError } from '~/utils/errors';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';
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
  setText: (text: string) => void,
  onTranscriptionComplete: (text: string) => void,
) => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const audioStream = useRef<MediaStream | null>(null);
  const animationFrameIdRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);

  const audioChunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  /** Set when the user stops with the send button: the text is sent as soon as it arrives */
  const sendWhenTranscribedRef = useRef(false);
  const pendingRequestRef = useRef<FormData | null>(null);
  const cancelledRequestsRef = useRef(new WeakSet<FormData>());
  /** The last recording that failed to transcribe, kept so "Try again" can resend it */
  const failedRecordingRef = useRef<{ formData: FormData; send: boolean } | null>(null);
  const startRecordingRef = useRef<() => void>(() => undefined);
  const retryTranscriptionRef = useRef<() => void>(() => undefined);
  const [isListening, setIsListening] = useState(false);
  const [isRequestBeingMade, setIsRequestBeingMade] = useState(false);
  const [audioMimeType, setAudioMimeType] = useState<string>(() => getBestSupportedMimeType());

  const [minDecibels] = useRecoilState(store.decibelValue);
  const [autoSendText] = useRecoilState(store.autoSendText);
  const [languageSTT] = useRecoilState<string>(store.languageSTT);
  const [speechToText] = useRecoilState<boolean>(store.speechToText);
  const [autoTranscribeAudio] = useRecoilState<boolean>(store.autoTranscribeAudio);

  /** A calm warning with a button to try again, instead of a red error bar */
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

  const { mutate: processAudio, isLoading: isProcessing } = useSpeechToTextMutation({
    onSuccess: (data, formData) => {
      if (cancelledRequestsRef.current.has(formData)) {
        return;
      }
      pendingRequestRef.current = null;
      failedRecordingRef.current = null;
      const extractedText = data.text;
      const sendNow = sendWhenTranscribedRef.current;
      sendWhenTranscribedRef.current = false;
      setText(extractedText);
      setIsRequestBeingMade(false);

      if ((sendNow || autoSendText > -1) && speechToText && extractedText.length > 0) {
        setTimeout(
          () => {
            onTranscriptionComplete(extractedText);
          },
          sendNow ? 0 : autoSendText * 1000,
        );
      }
    },
    onError: (error: unknown, formData) => {
      if (cancelledRequestsRef.current.has(formData)) {
        return;
      }
      pendingRequestRef.current = null;
      failedRecordingRef.current = { formData, send: sendWhenTranscribedRef.current };
      sendWhenTranscribedRef.current = false;
      const info = getErrorInfo(error);
      recordError(info);
      const message = voiceUnavailableCodes.has(info.code)
        ? localize('com_nav_stt_unavailable')
        : getErrorMessage(error, localize, 'com_nav_stt_process_error');
      showRetryWarning(message, () => retryTranscriptionRef.current());
      setIsRequestBeingMade(false);
    },
  });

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

  const handleStop = () => {
    if (discardRecordingRef.current) {
      discardRecordingRef.current = false;
      audioChunksRef.current = [];
      cleanup();
      return;
    }
    if (audioChunksRef.current.length > 0) {
      const audioBlob = new Blob(audioChunksRef.current, { type: audioMimeType });
      const fileExtension = getFileExtension(audioMimeType);

      audioChunksRef.current = [];

      const formData = new FormData();
      formData.append('audio', audioBlob, `audio.${fileExtension}`);
      if (languageSTT) {
        formData.append('language', languageSTT);
      }
      setIsRequestBeingMade(true);
      cleanup();
      pendingRequestRef.current = formData;
      processAudio(formData);
    } else {
      showRetryWarning(
        localize('com_nav_stt_too_short'),
        () => startRecordingRef.current(),
        'com_nav_stt_record_again',
      );
    }
  };

  const openAnalyser = (stream: MediaStream): AnalyserNode | null => {
    if (typeof AudioContext === 'undefined') {
      return null;
    }
    try {
      const audioContext = new AudioContext();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.minDecibels = minDecibels;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      audioContextRef.current = audioContext;
      analyserRef.current = analyser;
      return analyser;
    } catch (error) {
      console.error('[useSpeechToTextExternal] Failed to open the audio analyser', error);
      return null;
    }
  };

  const closeAnalyser = () => {
    analyserRef.current = null;
    audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
  };

  const monitorSilence = (analyser: AnalyserNode, stopRecording: () => void) => {
    const bufferLength = analyser.frequencyBinCount;
    const domainData = new Uint8Array(bufferLength);
    let lastSoundTime = Date.now();

    const detectSound = () => {
      analyser.getByteFrequencyData(domainData);
      const isSoundDetected = domainData.some((value) => value > 0);

      if (isSoundDetected) {
        lastSoundTime = Date.now();
      }

      const timeSinceLastSound = Date.now() - lastSoundTime;
      const isOverSilenceThreshold = timeSinceLastSound > 3000;

      if (isOverSilenceThreshold) {
        stopRecording();
        return;
      }

      animationFrameIdRef.current = window.requestAnimationFrame(detectSound);
    };

    animationFrameIdRef.current = window.requestAnimationFrame(detectSound);
  };

  const startRecording = async () => {
    if (isRequestBeingMade) {
      showToast({ message: localize('com_nav_stt_request_pending'), status: 'warning' });
      return;
    }

    if (!audioStream.current) {
      await getMicrophonePermission();
    }

    if (audioStream.current) {
      try {
        audioChunksRef.current = [];
        const bestMimeType = getBestSupportedMimeType();
        setAudioMimeType(bestMimeType);

        mediaRecorderRef.current = new MediaRecorder(audioStream.current, {
          mimeType: bestMimeType,
        });
        mediaRecorderRef.current.addEventListener('dataavailable', (event: BlobEvent) => {
          audioChunksRef.current.push(event.data);
        });
        mediaRecorderRef.current.addEventListener('stop', handleStop);
        mediaRecorderRef.current.start(100);
        const analyser = openAnalyser(audioStream.current);
        if (analyser && autoTranscribeAudio && speechToText) {
          monitorSilence(analyser, stopRecording);
        }
        setIsListening(true);
      } catch (error) {
        console.error('[useSpeechToTextExternal] Failed to start recording', error);
        audioStream.current?.getTracks().forEach((track) => track.stop());
        audioStream.current = null;
        showRetryWarning(localize('com_nav_stt_start_error'), () => startRecordingRef.current());
      }
    } else {
      showRetryWarning(localize('com_nav_stt_permission_denied'), () =>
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

      audioStream.current?.getTracks().forEach((track) => track.stop());
      audioStream.current = null;

      if (animationFrameIdRef.current !== null) {
        window.cancelAnimationFrame(animationFrameIdRef.current);
        animationFrameIdRef.current = null;
      }

      closeAnalyser();
      setIsListening(false);
    } else {
      showToast({ message: localize('com_nav_stt_not_recording'), status: 'error' });
    }
  };

  const externalStartRecording = () => {
    if (typeof MediaRecorder === 'undefined') {
      showToast({ message: localize('com_nav_stt_not_supported'), status: 'error' });
      return;
    }

    if (isListening) {
      showToast({ message: localize('com_nav_stt_already_listening'), status: 'warning' });
      return;
    }

    startRecording();
  };

  /** `send` stops the recording and sends the message once the text arrives */
  const externalStopRecording = ({ send = false }: { send?: boolean } = {}) => {
    if (!isListening) {
      showToast({ message: localize('com_nav_stt_not_listening'), status: 'warning' });
      return;
    }

    sendWhenTranscribedRef.current = send;
    stopRecording();
  };

  /** Throws the recording away, or ignores the transcription already on its way. Nothing is sent. */
  const cancelRecording = () => {
    sendWhenTranscribedRef.current = false;
    failedRecordingRef.current = null;
    if (isListening) {
      discardRecordingRef.current = true;
      stopRecording();
      return;
    }
    const pending = pendingRequestRef.current;
    if (!pending) {
      return;
    }
    cancelledRequestsRef.current.add(pending);
    pendingRequestRef.current = null;
    setIsRequestBeingMade(false);
  };

  /** Resends the recording that failed, so the user does not have to speak again */
  const retryTranscription = () => {
    const failed = failedRecordingRef.current;
    if (!failed || pendingRequestRef.current) {
      return;
    }
    failedRecordingRef.current = null;
    sendWhenTranscribedRef.current = failed.send;
    pendingRequestRef.current = failed.formData;
    setIsRequestBeingMade(true);
    processAudio(failed.formData);
  };

  startRecordingRef.current = externalStartRecording;
  retryTranscriptionRef.current = retryTranscription;

  return {
    isListening,
    analyserRef,
    cancelRecording,
    externalStopRecording,
    externalStartRecording,
    isLoading: isProcessing && isRequestBeingMade,
  };
};

export default useSpeechToTextExternal;
