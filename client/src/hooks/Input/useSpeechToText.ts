import type { RefObject } from 'react';
import useSpeechToTextExternal from './useSpeechToTextExternal';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';
import useSpeechToTextDevice from './useSpeechToTextDevice';
import useGetAudioSettings from './useGetAudioSettings';
import { STTEndpoints } from '~/common';

const useSpeechToText = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  /** Host-owned Auto Send Text preference. */
  autoSendText: number,
): {
  isLoading?: boolean;
  isListening?: boolean;
  /** Live analyser for the take; the browser's own engine has no stream to measure. */
  analyserRef?: RefObject<AnalyserNode | null>;
  stopRecording: () => void | Promise<void>;
  startRecording: (takeId?: number) => void | Promise<void>;
  /** Ends capture without producing a transcript. */
  abortRecording: () => void;
  /** Why the selected engine cannot start a take in this browser, when it cannot. */
  unavailable?: string | null;
} => {
  const { speechToTextEndpoint } = useGetAudioSettings();
  const externalSpeechToText = speechToTextEndpoint === 'external';

  const {
    isListening: speechIsListeningBrowser,
    isLoading: speechIsLoadingBrowser,
    unavailable,
    startRecording: startSpeechRecordingBrowser,
    stopRecording: stopSpeechRecordingBrowser,
    abortRecording: abortSpeechRecordingBrowser,
  } = useSpeechToTextBrowser(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const {
    isListening: speechIsListeningExternal,
    isLoading: speechIsLoadingExternal,
    analyserRef: externalAnalyserRef,
    externalStartRecording: startSpeechRecordingExternal,
    externalStopRecording: stopSpeechRecordingExternal,
    externalAbortRecording: abortSpeechRecordingExternal,
  } = useSpeechToTextExternal(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const device = useSpeechToTextDevice(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const isListening = externalSpeechToText ? speechIsListeningExternal : speechIsListeningBrowser;
  const isLoading = externalSpeechToText ? speechIsLoadingExternal : speechIsLoadingBrowser;

  const startRecording = externalSpeechToText
    ? startSpeechRecordingExternal
    : startSpeechRecordingBrowser;
  const stopRecording = externalSpeechToText
    ? stopSpeechRecordingExternal
    : stopSpeechRecordingBrowser;

  const abortRecording = externalSpeechToText
    ? abortSpeechRecordingExternal
    : abortSpeechRecordingBrowser;

  if (speechToTextEndpoint === STTEndpoints.device) {
    return device;
  }

  return {
    isLoading,
    isListening,
    analyserRef: externalSpeechToText ? externalAnalyserRef : undefined,
    stopRecording,
    startRecording,
    abortRecording,
    unavailable: externalSpeechToText ? null : unavailable,
  };
};

export default useSpeechToText;
